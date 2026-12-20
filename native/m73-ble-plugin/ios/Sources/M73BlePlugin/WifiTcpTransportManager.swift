import Foundation
import Network

struct WifiDeviceInfo {
    let id: String
    let name: String
    let host: String
    let port: Int
}

/// Нативный транспорт Wi-Fi ELM327 (TCP, по умолчанию 192.168.0.10:35000) для iOS на базе Apple Network.framework.
public final class WifiTcpTransportManager: ElmTransport {

    private static let maxRxBufferBytes = 65536
    private static let timeoutResyncDelayMs = 200

    private let queue = DispatchQueue(label: "io.github.weissvv.carlab.wifi.tcp", qos: .userInitiated)
    private let callbackQueue = DispatchQueue(label: "io.github.weissvv.carlab.wifi.callback", qos: .userInitiated)
    private let stateLock = NSLock()

    private var connection: NWConnection?
    private var activeConnectTimer: DispatchWorkItem?
    private var pendingConnectCompletion: ((Result<WifiDeviceInfo, Error>) -> Void)?
    private var lastWaitingReason: String?

    private var _connected = false
    private var _connectedInfo: WifiDeviceInfo?
    private var _zeroRxTimeouts = 0

    private var onLog: ((String, String) -> Void)?
    private var onDisconnect: ((Bool) -> Void)?

    private var rxBuffer = Data()
    private var pendingCommand: PendingWifiCommand?
    private var commandQueue: [PendingWifiCommand] = []
    private var resyncWorkItem: DispatchWorkItem?
    private var needsResync = false
    private var backgroundSessionActive = false
    private var drainingBgTransition = false
    private var bgDrainWorkItem: DispatchWorkItem?

    private final class PendingWifiCommand {
        let command: String
        let timeoutMs: Int
        let fromBackground: Bool
        var startTime: DispatchTime = .now()
        let completion: (ElmCommandResult) -> Void
        var timeoutWorkItem: DispatchWorkItem?
        var receivedAnyBytes = false
        var settled = false

        init(
            command: String,
            timeoutMs: Int,
            fromBackground: Bool,
            completion: @escaping (ElmCommandResult) -> Void
        ) {
            self.command = command
            self.timeoutMs = timeoutMs
            self.fromBackground = fromBackground
            self.completion = completion
        }
    }

    deinit {
        teardownConnection(explicit: true, notify: false)
    }

    public var isConnected: Bool {
        stateLock.lock()
        let v = _connected
        stateLock.unlock()
        return v
    }

    var connectedDeviceInfo: WifiDeviceInfo? {
        stateLock.lock()
        let v = _connectedInfo
        stateLock.unlock()
        return v
    }

    public var consecutiveZeroRxTimeouts: Int {
        stateLock.lock()
        let v = _zeroRxTimeouts
        stateLock.unlock()
        return v
    }

    func configureCallbacks(
        onLog: @escaping (String, String) -> Void,
        onDisconnect: @escaping (Bool) -> Void
    ) {
        queue.async {
            self.onLog = onLog
            self.onDisconnect = onDisconnect
        }
    }

    private func emitLog(_ level: String, _ msg: String) {
        let cb = onLog
        callbackQueue.async { cb?(level, msg) }
    }

    private func settlePendingConnect(_ result: Result<WifiDeviceInfo, Error>) {
        activeConnectTimer?.cancel()
        activeConnectTimer = nil
        lastWaitingReason = nil
        guard let cb = pendingConnectCompletion else { return }
        pendingConnectCompletion = nil
        callbackQueue.async { cb(result) }
    }

    func connect(host: String, port: Int, timeoutMs: Int, completion: @escaping (Result<WifiDeviceInfo, Error>) -> Void) {
        let trimmedHost = host.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanHost = trimmedHost.isEmpty ? "192.168.0.10" : trimmedHost
        let clampedPort = max(1, min(65535, port))
        let safeTimeout = max(1500, min(20000, timeoutMs))

        queue.async {
            self.teardownConnection(explicit: true, notify: false)

            guard let nwPort = NWEndpoint.Port(rawValue: UInt16(clampedPort)) else {
                self.callbackQueue.async {
                    completion(.failure(M73BleError.portDiscoveryFailed("Некорректный TCP порт: \(clampedPort)")))
                }
                return
            }

            let tcpOptions = NWProtocolTCP.Options()
            tcpOptions.noDelay = true
            tcpOptions.connectionTimeout = max(2, safeTimeout / 1000)
            tcpOptions.enableKeepalive = true
            tcpOptions.keepaliveIdle = 10
            tcpOptions.keepaliveInterval = 5
            tcpOptions.keepaliveCount = 3
            let params = NWParameters(tls: nil, tcp: tcpOptions)
            let nwHost = NWEndpoint.Host(cleanHost)
            let conn = NWConnection(host: nwHost, port: nwPort, using: params)

            self.connection = conn
            self.pendingConnectCompletion = completion
            self.lastWaitingReason = nil
            self.emitLog("info", "Подключение Wi-Fi ELM327 TCP \(cleanHost):\(clampedPort)...")

            let connectTimer = DispatchWorkItem { [weak self, weak conn] in
                guard let self = self, let conn = conn, self.connection === conn else { return }
                let detail = self.lastWaitingReason.map { " (\($0))" } ?? ""
                self.teardownConnection(
                    explicit: true,
                    notify: false,
                    connectCancelError: M73BleError.portDiscoveryFailed("Таймаут подключения Wi-Fi TCP \(cleanHost):\(clampedPort)\(detail)")
                )
            }
            self.activeConnectTimer = connectTimer
            self.queue.asyncAfter(deadline: .now() + .milliseconds(safeTimeout), execute: connectTimer)

            conn.stateUpdateHandler = { [weak self, weak conn] state in
                guard let self = self, let conn = conn, self.connection === conn else { return }
                switch state {
                case .ready:
                    let info = WifiDeviceInfo(
                        id: "wifi:\(cleanHost):\(clampedPort)",
                        name: "Wi-Fi ELM327 (\(cleanHost):\(clampedPort))",
                        host: cleanHost,
                        port: clampedPort
                    )
                    self.stateLock.lock()
                    self._connected = true
                    self._connectedInfo = info
                    self._zeroRxTimeouts = 0
                    self.stateLock.unlock()
                    self.rxBuffer.removeAll(keepingCapacity: true)
                    self.needsResync = false
                    self.startReceiveLoop(on: conn)
                    self.emitLog("info", "Wi-Fi ELM327 подключён: \(cleanHost):\(clampedPort)")
                    self.settlePendingConnect(.success(info))

                case .waiting(let err):
                    let desc = err.localizedDescription
                    self.lastWaitingReason = desc
                    self.emitLog("warn", "Wi-Fi TCP ожидание сети/доступа к локальной сети: \(desc)")

                case .failed(let err):
                    let wasConnected = self.isConnected
                    let failErr = M73BleError.portDiscoveryFailed("Ошибка Wi-Fi TCP: \(err.localizedDescription)")
                    self.teardownConnection(explicit: false, notify: wasConnected, connectCancelError: failErr)

                case .cancelled:
                    self.settlePendingConnect(.failure(M73BleError.portDiscoveryFailed("Подключение Wi-Fi TCP отменено")))

                default:
                    break
                }
            }

            conn.start(queue: self.queue)
        }
    }

    private func startReceiveLoop(on conn: NWConnection) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 1024) { [weak self, weak conn] data, _, isComplete, error in
            guard let self = self, let conn = conn, self.connection === conn else { return }
            if let data = data, !data.isEmpty {
                self.handleIncomingData(data)
            }
            if isComplete || error != nil {
                self.teardownConnection(explicit: false, notify: true)
                return
            }
            self.startReceiveLoop(on: conn)
        }
    }

    private func handleIncomingData(_ chunk: Data) {
        if let active = pendingCommand {
            active.receivedAnyBytes = true
        }
        var shouldDrainAfterLoop = false
        for byte in chunk {
            if byte == 0x00 { continue }
            if byte == 0x3E { // '>' prompt
                if drainingBgTransition {
                    bgDrainWorkItem?.cancel()
                    bgDrainWorkItem = nil
                    drainingBgTransition = false
                    rxBuffer.removeAll(keepingCapacity: true)
                    shouldDrainAfterLoop = true
                    break
                }
                if let active = pendingCommand, !active.settled {
                    active.settled = true
                    active.timeoutWorkItem?.cancel()
                    active.timeoutWorkItem = nil
                    pendingCommand = nil

                    let nowNs = DispatchTime.now().uptimeNanoseconds
                    let startNs = active.startTime.uptimeNanoseconds
                    let elapsedNs = nowNs >= startNs ? (nowNs &- startNs) : 0
                    let rttMs = max(1, Int(elapsedNs / 1_000_000))
                    let text = (String(data: rxBuffer, encoding: .isoLatin1) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                    rxBuffer.removeAll(keepingCapacity: true)

                    stateLock.lock()
                    _zeroRxTimeouts = 0
                    stateLock.unlock()

                    let res = (response: text, rttMs: rttMs, zeroRxTimeouts: 0)
                    callbackQueue.async { active.completion(.success(res)) }
                    shouldDrainAfterLoop = true
                    // Хвостовые байты после '>' в том же TCP-сегменте не должны попадать в следующую команду
                    break
                } else {
                    rxBuffer.removeAll(keepingCapacity: true)
                }
            } else if pendingCommand != nil && !drainingBgTransition && rxBuffer.count < Self.maxRxBufferBytes {
                rxBuffer.append(byte)
            }
        }
        if shouldDrainAfterLoop {
            drainNextCommand()
        }
    }

    func send(
        command: String,
        timeoutMs: Int,
        fromBackground: Bool = false,
        completion: @escaping (ElmCommandResult) -> Void
    ) {
        queue.async {
            if !fromBackground && self.backgroundSessionActive {
                self.callbackQueue.async {
                    completion(.failure(M73BleError.bgHandoff))
                }
                return
            }
            if fromBackground && !self.backgroundSessionActive {
                self.callbackQueue.async {
                    completion(.failure(M73BleError.bgHandoff))
                }
                return
            }
            guard self.isConnected, self.connection != nil else {
                self.callbackQueue.async {
                    completion(.failure(M73BleError.notConnected))
                }
                return
            }
            let item = PendingWifiCommand(
                command: command,
                timeoutMs: max(200, min(15000, timeoutMs)),
                fromBackground: fromBackground,
                completion: completion
            )
            self.commandQueue.append(item)
            if self.pendingCommand == nil && self.resyncWorkItem == nil && !self.drainingBgTransition {
                self.drainNextCommand()
            }
        }
    }

    public func sendSync(
        command: String,
        timeoutMs: Int = 1200,
        fromBackground: Bool = true
    ) -> ElmCommandResult {
        let sem = DispatchSemaphore(value: 0)
        var out: ElmCommandResult = .failure(M73BleError.notConnected)
        send(command: command, timeoutMs: timeoutMs, fromBackground: fromBackground) { res in
            out = res
            sem.signal()
        }
        let waitResult = sem.wait(timeout: .now() + .milliseconds(max(2000, timeoutMs + 2500)))
        if waitResult == .timedOut {
            return .failure(M73BleError.timeout(command))
        }
        return out
    }

    public func setBackgroundSessionActive(_ active: Bool) {
        queue.sync {
            let wasActive = self.backgroundSessionActive
            self.backgroundSessionActive = active
            if !active && wasActive {
                self.drainingBgTransition = false
                self.bgDrainWorkItem?.cancel()
                self.bgDrainWorkItem = nil
                self.rxBuffer.removeAll(keepingCapacity: true)
                self.drainNextCommand()
            }
        }
    }

    private func startTransitionDrainLocked(timeoutMs: Int) {
        bgDrainWorkItem?.cancel()
        bgDrainWorkItem = nil
        drainingBgTransition = true
        rxBuffer.removeAll(keepingCapacity: true)
        let work = DispatchWorkItem { [weak self] in
            guard let self = self, self.drainingBgTransition else { return }
            self.drainingBgTransition = false
            self.bgDrainWorkItem = nil
            self.rxBuffer.removeAll(keepingCapacity: true)
            self.drainNextCommand()
        }
        bgDrainWorkItem = work
        queue.asyncAfter(deadline: .now() + .milliseconds(max(150, timeoutMs)), execute: work)
    }

    public func interruptForegroundPendingForBackground(needsDrainDelay: Bool = true) {
        queue.sync {
            self.backgroundSessionActive = true
            var interruptedInFlight = false
            if let active = self.pendingCommand, !active.fromBackground, !active.settled {
                interruptedInFlight = true
                active.settled = true
                active.timeoutWorkItem?.cancel()
                active.timeoutWorkItem = nil
                self.pendingCommand = nil
                self.rxBuffer.removeAll(keepingCapacity: true)
                self.callbackQueue.async {
                    active.completion(.failure(M73BleError.bgHandoff))
                }
            }
            if !self.commandQueue.isEmpty {
                var remaining: [PendingWifiCommand] = []
                for item in self.commandQueue {
                    if !item.fromBackground && !item.settled {
                        item.settled = true
                        self.callbackQueue.async {
                            item.completion(.failure(M73BleError.bgHandoff))
                        }
                    } else {
                        remaining.append(item)
                    }
                }
                self.commandQueue = remaining
            }
            if interruptedInFlight && needsDrainDelay {
                self.resyncWorkItem?.cancel()
                self.resyncWorkItem = nil
                self.needsResync = false
                self.startTransitionDrainLocked(timeoutMs: 450)
            }
        }
    }

    public func interruptBackgroundPendingForForeground() {
        queue.sync {
            self.backgroundSessionActive = false
            var interruptedBg = false
            if let active = self.pendingCommand, active.fromBackground, !active.settled {
                interruptedBg = true
                active.settled = true
                active.timeoutWorkItem?.cancel()
                active.timeoutWorkItem = nil
                self.pendingCommand = nil
                self.rxBuffer.removeAll(keepingCapacity: true)
                self.callbackQueue.async {
                    active.completion(.failure(M73BleError.bgHandoff))
                }
            }
            if !self.commandQueue.isEmpty {
                var remaining: [PendingWifiCommand] = []
                for item in self.commandQueue {
                    if item.fromBackground && !item.settled {
                        item.settled = true
                        self.callbackQueue.async {
                            item.completion(.failure(M73BleError.bgHandoff))
                        }
                    } else {
                        remaining.append(item)
                    }
                }
                self.commandQueue = remaining
            }
            if interruptedBg {
                self.needsResync = false
                self.resyncWorkItem?.cancel()
                self.resyncWorkItem = nil
                self.startTransitionDrainLocked(timeoutMs: 450)
            } else if !self.drainingBgTransition {
                self.drainNextCommand()
            }
        }
    }

    private func scheduleResyncDrain() {
        resyncWorkItem?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self = self else { return }
            self.resyncWorkItem = nil
            self.needsResync = false
            self.rxBuffer.removeAll(keepingCapacity: true)
            self.drainNextCommand()
        }
        resyncWorkItem = work
        queue.asyncAfter(deadline: .now() + .milliseconds(Self.timeoutResyncDelayMs), execute: work)
    }

    private func drainNextCommand() {
        guard pendingCommand == nil, resyncWorkItem == nil, !drainingBgTransition, !commandQueue.isEmpty, let conn = connection, isConnected else { return }
        if needsResync {
            scheduleResyncDrain()
            return
        }
        let next = commandQueue.removeFirst()
        if next.fromBackground != backgroundSessionActive {
            if !next.settled {
                next.settled = true
                callbackQueue.async { next.completion(.failure(M73BleError.bgHandoff)) }
            }
            drainNextCommand()
            return
        }
        next.startTime = .now()
        pendingCommand = next
        rxBuffer.removeAll(keepingCapacity: true)

        let timer = DispatchWorkItem { [weak self] in
            guard let self = self, self.pendingCommand === next, !next.settled else { return }
            next.settled = true
            self.pendingCommand = nil
            self.rxBuffer.removeAll(keepingCapacity: true)
            self.needsResync = true

            self.stateLock.lock()
            if !next.receivedAnyBytes {
                self._zeroRxTimeouts += 1
            } else {
                self._zeroRxTimeouts = 0
            }
            let zCount = self._zeroRxTimeouts
            self.stateLock.unlock()

            let err = M73BleError.timeout(next.command, zCount)
            self.callbackQueue.async { next.completion(.failure(err)) }
            if !self.commandQueue.isEmpty {
                self.scheduleResyncDrain()
            }
        }
        next.timeoutWorkItem = timer
        queue.asyncAfter(deadline: .now() + .milliseconds(next.timeoutMs), execute: timer)

        let wire = (next.command + "\r").data(using: .utf8) ?? Data([0x0D])
        conn.send(content: wire, completion: .contentProcessed { [weak self, weak conn] sendErr in
            guard let self = self, let conn = conn, self.connection === conn else { return }
            if let sendErr = sendErr {
                self.emitLog("err", "Ошибка отправки Wi-Fi TCP: \(sendErr.localizedDescription)")
                self.teardownConnection(explicit: false, notify: true)
            }
        })
    }

    func disconnect(completion: (() -> Void)? = nil) {
        queue.async {
            // При явном disconnect не эмитим disconnected (как и BLE), чтобы не сорвать следующее подключение
            self.teardownConnection(explicit: true, notify: false)
            if let cb = completion {
                self.callbackQueue.async { cb() }
            }
        }
    }

    private func teardownConnection(explicit: Bool, notify: Bool, connectCancelError: Error? = nil) {
        let wasConnected = isConnected
        resyncWorkItem?.cancel()
        resyncWorkItem = nil
        needsResync = false
        bgDrainWorkItem?.cancel()
        bgDrainWorkItem = nil
        drainingBgTransition = false
        backgroundSessionActive = false

        stateLock.lock()
        _connected = false
        _connectedInfo = nil
        _zeroRxTimeouts = 0
        stateLock.unlock()

        if let conn = connection {
            connection = nil
            conn.stateUpdateHandler = nil
            conn.cancel()
        }

        let cancelErr = connectCancelError ?? M73BleError.portDiscoveryFailed("Подключение Wi-Fi TCP отменено")
        settlePendingConnect(.failure(cancelErr))

        let err = M73BleError.notConnected
        if let active = pendingCommand {
            active.settled = true
            active.timeoutWorkItem?.cancel()
            active.timeoutWorkItem = nil
            pendingCommand = nil
            callbackQueue.async { active.completion(.failure(err)) }
        }
        if !commandQueue.isEmpty {
            let dropped = commandQueue
            commandQueue.removeAll()
            for item in dropped {
                if !item.settled {
                    item.settled = true
                    callbackQueue.async { item.completion(.failure(err)) }
                }
            }
        }
        rxBuffer.removeAll(keepingCapacity: false)

        if notify && wasConnected {
            let cb = onDisconnect
            callbackQueue.async { cb?(explicit) }
        }
    }
}
