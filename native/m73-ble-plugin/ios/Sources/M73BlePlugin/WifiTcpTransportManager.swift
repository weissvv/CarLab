import Foundation
import Network

struct WifiDeviceInfo {
    let id: String
    let name: String
    let host: String
    let port: Int
}

/// Нативный транспорт Wi-Fi ELM327 (TCP, по умолчанию 192.168.0.10:35000) для iOS на базе Apple Network.framework.
final class WifiTcpTransportManager {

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

    private final class PendingWifiCommand {
        let command: String
        let timeoutMs: Int
        var startTime: DispatchTime = .now()
        let completion: (Result<(response: String, rttMs: Int, zeroRxTimeouts: Int), Error>) -> Void
        var timeoutWorkItem: DispatchWorkItem?
        var receivedAnyBytes = false

        init(command: String, timeoutMs: Int, completion: @escaping (Result<(response: String, rttMs: Int, zeroRxTimeouts: Int), Error>) -> Void) {
            self.command = command
            self.timeoutMs = timeoutMs
            self.completion = completion
        }
    }

    deinit {
        teardownConnection(explicit: true, notify: false)
    }

    var isConnected: Bool {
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

    var consecutiveZeroRxTimeouts: Int {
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
                if let active = pendingCommand {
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
            } else if pendingCommand != nil && rxBuffer.count < Self.maxRxBufferBytes {
                rxBuffer.append(byte)
            }
        }
        if shouldDrainAfterLoop {
            drainNextCommand()
        }
    }

    func send(command: String, timeoutMs: Int, completion: @escaping (Result<(response: String, rttMs: Int, zeroRxTimeouts: Int), Error>) -> Void) {
        queue.async {
            guard self.isConnected, self.connection != nil else {
                self.callbackQueue.async {
                    completion(.failure(M73BleError.notConnected))
                }
                return
            }
            let item = PendingWifiCommand(command: command, timeoutMs: max(200, min(15000, timeoutMs)), completion: completion)
            self.commandQueue.append(item)
            if self.pendingCommand == nil && self.resyncWorkItem == nil {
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
        guard pendingCommand == nil, resyncWorkItem == nil, !commandQueue.isEmpty, let conn = connection, isConnected else { return }
        if needsResync {
            scheduleResyncDrain()
            return
        }
        let next = commandQueue.removeFirst()
        next.startTime = .now()
        pendingCommand = next
        rxBuffer.removeAll(keepingCapacity: true)

        let timer = DispatchWorkItem { [weak self] in
            guard let self = self, self.pendingCommand === next else { return }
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
            active.timeoutWorkItem?.cancel()
            active.timeoutWorkItem = nil
            pendingCommand = nil
            callbackQueue.async { active.completion(.failure(err)) }
        }
        if !commandQueue.isEmpty {
            let dropped = commandQueue
            commandQueue.removeAll()
            for item in dropped {
                callbackQueue.async { item.completion(.failure(err)) }
            }
        }
        rxBuffer.removeAll(keepingCapacity: false)

        if notify && wasConnected {
            let cb = onDisconnect
            callbackQueue.async { cb?(explicit) }
        }
    }
}
