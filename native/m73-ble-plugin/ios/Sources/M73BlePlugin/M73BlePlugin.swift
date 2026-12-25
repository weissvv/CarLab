import Foundation
import UIKit
@preconcurrency import Capacitor

/// Изолированное состояние плагина (замена `NSLock` для `activeTransportKind` и `audioEnabled`).
private actor PluginState {
    private(set) var activeTransportKind: String = "ble" // "ble" | "wifi"
    private(set) var audioEnabled: Bool = true
    private(set) var switchingTransport: Bool = false

    func setActiveTransportKind(_ kind: String) {
        activeTransportKind = (kind == "wifi") ? "wifi" : "ble"
    }

    func setAudioEnabled(_ enabled: Bool) {
        audioEnabled = enabled
    }

    func setSwitchingTransport(_ switching: Bool) {
        switchingTransport = switching
    }

    func activeKindIfNotSwitching() -> String? {
        guard !switchingTransport else { return nil }
        return activeTransportKind
    }
}

/// Синхронный координатор отмены активного подключения без блокировки `sessionExecutor`.
private final class ConnectCancellationGate: @unchecked Sendable {
    private let lock = NSLock()
    private var opGen: UInt64 = 0
    private var inFlight = false

    func beginRequest(abortInFlight: () -> Void) -> UInt64 {
        lock.lock()
        opGen &+= 1
        let gen = opGen
        let shouldAbort = inFlight
        lock.unlock()
        if shouldAbort {
            abortInFlight()
        }
        return gen
    }

    func tryStartConnect(expectedGen: UInt64, start: () -> Void) -> Bool {
        lock.lock()
        guard opGen == expectedGen else {
            lock.unlock()
            return false
        }
        inFlight = true
        lock.unlock()
        start()
        return true
    }

    func finishConnect() {
        lock.lock()
        inFlight = false
        lock.unlock()
    }

    func isCurrent(_ gen: UInt64) -> Bool {
        lock.lock()
        let ok = (opGen == gen)
        lock.unlock()
        return ok
    }
}

/// Строгий FIFO-сериализатор асинхронных операций сессии без `DispatchQueue` и без actor reentrancy.
/// `enqueue` является синхронным и потокобезопасным (`AsyncStream.Continuation.yield`),
/// поэтому порядок вызовов из `@objc`-методов Capacitor сохраняется детерминированно.
private final class SerialTaskExecutor: Sendable {
    private let continuation: AsyncStream<@Sendable () async -> Void>.Continuation
    private let workerTask: Task<Void, Never>

    init() {
        var capturedContinuation: AsyncStream<@Sendable () async -> Void>.Continuation!
        let stream = AsyncStream<@Sendable () async -> Void>(bufferingPolicy: .unbounded) { cont in
            capturedContinuation = cont
        }
        self.continuation = capturedContinuation
        self.workerTask = Task(priority: .userInitiated) {
            for await work in stream {
                await work()
            }
        }
    }

    deinit {
        continuation.finish()
        workerTask.cancel()
    }

    func enqueue(_ operation: @escaping @Sendable () async -> Void) {
        continuation.yield(operation)
    }

    func run<T: Sendable>(_ operation: @escaping @Sendable () async -> T) async -> T {
        await withCheckedContinuation { resultContinuation in
            let yieldResult = continuation.yield {
                let value = await operation()
                resultContinuation.resume(returning: value)
            }
            if case .terminated = yieldResult {
                Task(priority: .userInitiated) {
                    let value = await operation()
                    resultContinuation.resume(returning: value)
                }
            }
        }
    }
}

@objc(M73BlePlugin)
public class M73BlePlugin: CAPPlugin, CAPBridgedPlugin {

    public let identifier = "M73BlePlugin"
    public let jsName = "M73Ble"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "startScan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopScan", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "listBondedSppDevices", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connectSpp", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "connectWifi", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "disconnect", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "send", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startPollingStream", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopPollingStream", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "isConnected", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setKeepScreenOn", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setAudioKeepAlive", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "configureBackgroundPolling", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "startBackgroundPolling", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopBackgroundPolling", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getPendingBackgroundLog", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearPendingBackgroundLog", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "beginFileExport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "appendFileChunk", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finishFileExport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "abortFileExport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveAndShareFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getAppInfo", returnType: CAPPluginReturnPromise)
    ]

    private final class PluginCore {
        let transport: BleTransportManager
        let wifiTransport: WifiTcpTransportManager
        let logStore: BackgroundLogStore
        let audioKeeper: SilentAudioKeeper
        let bgPoller: BackgroundPoller

        init() {
            let transport = BleTransportManager()
            let wifiTransport = WifiTcpTransportManager()
            let logStore = BackgroundLogStore()
            self.transport = transport
            self.wifiTransport = wifiTransport
            self.logStore = logStore
            self.audioKeeper = SilentAudioKeeper()
            self.bgPoller = BackgroundPoller(
                transportBox: SendableBox<ElmTransport>(transport),
                logStoreBox: SendableBox(logStore),
                initialTransportKind: "ble"
            )
        }
    }

    private let core = PluginCore()
    private var transport: BleTransportManager { core.transport }
    private var wifiTransport: WifiTcpTransportManager { core.wifiTransport }
    private var logStore: BackgroundLogStore { core.logStore }
    private var audioKeeper: SilentAudioKeeper { core.audioKeeper }
    private var bgPoller: BackgroundPoller { core.bgPoller }

    private let state = PluginState()
    private let sessionExecutor = SerialTaskExecutor()
    private let connectGate = ConnectCancellationGate()

    private static func prepareTransportSwitch(
        kind: String,
        state: PluginState,
        poller: BackgroundPoller,
        bleBox: SendableBox<BleTransportManager>,
        wifiBox: SendableBox<WifiTcpTransportManager>
    ) async {
        let currentKind = await state.activeTransportKind
        if currentKind == kind {
            await poller.stopWithoutCollect()
        } else {
            let nextBox: SendableBox<ElmTransport> = (kind == "wifi")
                ? SendableBox<ElmTransport>(wifiBox.value)
                : SendableBox<ElmTransport>(bleBox.value)
            await poller.setActiveTransport(nextBox, transportKind: kind)
            await state.setActiveTransportKind(kind)
        }
    }

    private static func disconnectWifiAsync(_ wifiBox: SendableBox<WifiTcpTransportManager>) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            wifiBox.value.disconnect {
                continuation.resume()
            }
        }
    }

    private static func disconnectBleAsync(_ bleBox: SendableBox<BleTransportManager>) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            bleBox.value.disconnect {
                continuation.resume()
            }
        }
    }

    private func getInt64Compat(_ call: CAPPluginCall, key: String, defaultValue: Int64 = 0) -> Int64 {
        if let num = call.getDouble(key), num.isFinite {
            return Int64(num)
        }
        if let intVal = call.getInt(key) {
            return Int64(intVal)
        }
        if let str = call.getString(key)?.trimmingCharacters(in: .whitespacesAndNewlines), !str.isEmpty {
            if let parsed = Int64(str) {
                return parsed
            }
            if let parsedDouble = Double(str), parsedDouble.isFinite {
                return Int64(parsedDouble)
            }
        }
        return defaultValue
    }

    private func getStringListCompat(_ call: CAPPluginCall, key: String) -> [String] {
        guard let rawArray = call.getArray(key) else {
            return []
        }
        return rawArray.compactMap { item -> String? in
            guard let s = item as? String else { return nil }
            let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmed.isEmpty ? nil : trimmed
        }
    }

    @MainActor
    private func notifyListenersOnMain(_ eventName: String, data: [String: Any]) {
        notifyListeners(eventName, data: data)
    }

    private static func emitEventOnMain(
        to weakPlugin: WeakSendableBox<M73BlePlugin>,
        eventName: String,
        data: SendableBox<[String: Any]>
    ) {
        Task { @MainActor in
            weakPlugin.value?.notifyListenersOnMain(eventName, data: data.value)
        }
    }

    @MainActor
    private static func emitEventOnMainAsync(
        to weakPlugin: WeakSendableBox<M73BlePlugin>,
        eventName: String,
        data: SendableBox<[String: Any]>
    ) {
        weakPlugin.value?.notifyListenersOnMain(eventName, data: data.value)
    }

    public override func load() {
        super.load()

        let weakSelf = WeakSendableBox(self)
        let state = self.state
        let audioBox = SendableBox(audioKeeper)

        transport.configureCallbacks(
            onDeviceFound: { id, name, rssi, matchedService in
                let data = SendableBox<[String: Any]>([
                    "id": id,
                    "name": name,
                    "rssi": rssi,
                    "matchedService": matchedService
                ])
                Self.emitEventOnMain(to: weakSelf, eventName: "scanResult", data: data)
            },
            onLog: { level, message in
                let data = SendableBox<[String: Any]>([
                    "type": level,
                    "msg": message
                ])
                Self.emitEventOnMain(to: weakSelf, eventName: "log", data: data)
            },
            onDisconnect: { explicit in
                Task {
                    let activeKind = await state.activeTransportKind
                    guard activeKind == "ble" else { return }
                    // Останавливаем фоновый аудио-keepalive при разрыве BLE (в том числе в фоне, когда WebView приостановлен)
                    audioBox.value.stop()
                    let data = SendableBox<[String: Any]>([
                        "explicit": explicit,
                        "transport": "ble"
                    ])
                    await Self.emitEventOnMainAsync(to: weakSelf, eventName: "disconnected", data: data)
                }
            },
            onStreamFrame: { target, response, rttMs, timestampMs in
                let data = SendableBox<[String: Any]>([
                    "target": target,
                    "response": response,
                    "rttMs": rttMs,
                    "timestampMs": Double(timestampMs)
                ])
                Task { @MainActor in
                    weakSelf.value?.notifyListeners("pollFrame", data: data.value)
                }
            },
            onStreamError: { target, message, code, rawResponse, rttMs, zeroRxTimeouts in
                let data = SendableBox<[String: Any]>([
                    "target": target,
                    "message": message,
                    "code": code,
                    "rawResponse": rawResponse,
                    "rttMs": rttMs,
                    "zeroRxTimeouts": zeroRxTimeouts
                ])
                Self.emitEventOnMain(to: weakSelf, eventName: "pollError", data: data)
            }
        )

        wifiTransport.configureCallbacks(
            onLog: { level, message in
                let data = SendableBox<[String: Any]>([
                    "type": level,
                    "msg": message
                ])
                Self.emitEventOnMain(to: weakSelf, eventName: "log", data: data)
            },
            onDisconnect: { explicit in
                Task {
                    let activeKind = await state.activeTransportKind
                    guard activeKind == "wifi" else { return }
                    audioBox.value.stop()
                    let data = SendableBox<[String: Any]>([
                        "explicit": explicit,
                        "transport": "wifi"
                    ])
                    await Self.emitEventOnMainAsync(to: weakSelf, eventName: "disconnected", data: data)
                }
            }
        )

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleDidEnterBackground),
            name: UIApplication.didEnterBackgroundNotification,
            object: nil
        )

        NotificationCenter.default.addObserver(
            self,
            selector: #selector(handleWillEnterForeground),
            name: UIApplication.willEnterForegroundNotification,
            object: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        FileShareHelper.abortAllExports()
    }

    @objc private func handleDidEnterBackground() {
        let weakSelf = WeakSendableBox(self)
        let poller = bgPoller
        let executor = sessionExecutor
        Task { @MainActor in
            let running = await executor.run {
                await poller.startIfArmed(reason: "didEnterBackground")
            }
            weakSelf.value?.notifyListenersOnMain("appBackground", data: [
                "bgPollerRunning": running
            ])
        }
    }

    @objc private func handleWillEnterForeground() {
        let weakSelf = WeakSendableBox(self)
        let poller = bgPoller
        let state = self.state
        let bleBox = SendableBox(transport)
        let wifiBox = SendableBox(wifiTransport)
        Task { @MainActor in
            let kind = await state.activeTransportKind
            let isConn = kind == "wifi" ? wifiBox.value.isConnected : bleBox.value.isConnected
            let running = await poller.isRunning
            weakSelf.value?.notifyListenersOnMain("appForeground", data: [
                "bgPollerRunning": running,
                "connected": isConn,
                "transport": kind
            ])
        }
    }

    @objc func startScan(_ call: CAPPluginCall) {
        let showAll = call.getBool("showAll") ?? false
        let callBox = SendableBox(call)
        transport.startScan(showAll: showAll) { result in
            switch result {
            case .success:
                callBox.value.resolve()
            case .failure(let err):
                callBox.value.reject(err.localizedDescription)
            }
        }
    }

    @objc func stopScan(_ call: CAPPluginCall) {
        transport.stopScan()
        call.resolve()
    }

    @objc func connect(_ call: CAPPluginCall) {
        guard let deviceId = call.getString("deviceId"), !deviceId.isEmpty else {
            call.reject("Не передан deviceId")
            return
        }
        let timeoutMs = call.getInt("timeoutMs") ?? 12000
        let callBox = SendableBox(call)
        let weakSelf = WeakSendableBox(self)
        let state = self.state
        let poller = bgPoller
        let bleBox = SendableBox(transport)
        let wifiBox = SendableBox(wifiTransport)
        let gate = connectGate

        let myGen = gate.beginRequest {
            bleBox.value.disconnect(completion: nil)
            wifiBox.value.disconnect(completion: nil)
        }

        sessionExecutor.enqueue {
            guard weakSelf.value != nil else {
                callBox.value.reject("Плагин недоступен")
                return
            }
            guard gate.isCurrent(myGen) else {
                callBox.value.reject("Подключение отменено")
                return
            }
            await state.setSwitchingTransport(true)
            await Self.prepareTransportSwitch(
                kind: "ble",
                state: state,
                poller: poller,
                bleBox: bleBox,
                wifiBox: wifiBox
            )
            let wifiDiscTask = Task {
                await Self.disconnectWifiAsync(wifiBox)
            }
            await BackgroundPoller.waitForTask(wifiDiscTask, timeoutMs: 1500)
            await state.setSwitchingTransport(false)

            let result: Result<(id: String, name: String), Error> = await withCheckedContinuation { continuation in
                let started = gate.tryStartConnect(expectedGen: myGen) {
                    bleBox.value.connect(deviceId: deviceId, timeoutMs: timeoutMs) { res in
                        gate.finishConnect()
                        continuation.resume(returning: res)
                    }
                }
                if !started {
                    continuation.resume(returning: .failure(M73BleError.scanError("Подключение отменено")))
                } else if !gate.isCurrent(myGen) {
                    bleBox.value.disconnect(completion: nil)
                }
            }
            switch result {
            case .success(let info):
                callBox.value.resolve([
                    "id": info.id,
                    "name": info.name,
                    "transport": "ble"
                ])
            case .failure(let err):
                callBox.value.reject(err.localizedDescription)
            }
        }
    }

    @objc func listBondedSppDevices(_ call: CAPPluginCall) {
        call.resolve([
            "supported": false,
            "devices": []
        ])
    }

    @objc func connectSpp(_ call: CAPPluginCall) {
        call.reject("Bluetooth Classic SPP недоступен на iOS без MFi-чипа. Используйте BLE или Wi-Fi ELM327.")
    }

    @objc func connectWifi(_ call: CAPPluginCall) {
        let host = call.getString("host") ?? "192.168.0.10"
        let port = call.getInt("port") ?? 35000
        let timeoutMs = call.getInt("timeoutMs") ?? 8000
        let callBox = SendableBox(call)
        let weakSelf = WeakSendableBox(self)
        let state = self.state
        let poller = bgPoller
        let bleBox = SendableBox(transport)
        let wifiBox = SendableBox(wifiTransport)
        let gate = connectGate

        let myGen = gate.beginRequest {
            bleBox.value.disconnect(completion: nil)
            wifiBox.value.disconnect(completion: nil)
        }

        sessionExecutor.enqueue {
            guard weakSelf.value != nil else {
                callBox.value.reject("Плагин недоступен")
                return
            }
            guard gate.isCurrent(myGen) else {
                callBox.value.reject("Подключение Wi-Fi TCP отменено")
                return
            }
            await state.setSwitchingTransport(true)
            await Self.prepareTransportSwitch(
                kind: "wifi",
                state: state,
                poller: poller,
                bleBox: bleBox,
                wifiBox: wifiBox
            )
            bleBox.value.stopPollingStream(completion: nil)
            let bleDiscTask = Task {
                await Self.disconnectBleAsync(bleBox)
            }
            await BackgroundPoller.waitForTask(bleDiscTask, timeoutMs: 1500)
            await state.setSwitchingTransport(false)

            let boxedResult: SendableBox<Result<WifiDeviceInfo, Error>> = await withCheckedContinuation { continuation in
                let started = gate.tryStartConnect(expectedGen: myGen) {
                    wifiBox.value.connect(host: host, port: port, timeoutMs: timeoutMs) { res in
                        gate.finishConnect()
                        continuation.resume(returning: SendableBox(res))
                    }
                }
                if !started {
                    continuation.resume(returning: SendableBox(.failure(M73BleError.portDiscoveryFailed("Подключение Wi-Fi TCP отменено"))))
                } else if !gate.isCurrent(myGen) {
                    wifiBox.value.disconnect(completion: nil)
                }
            }
            switch boxedResult.value {
            case .success(let info):
                callBox.value.resolve([
                    "id": info.id,
                    "name": info.name,
                    "host": info.host,
                    "port": info.port,
                    "transport": "wifi"
                ])
            case .failure(let err):
                callBox.value.reject(err.localizedDescription)
            }
        }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        self.audioKeeper.stop()
        let callBox = SendableBox(call)
        let weakSelf = WeakSendableBox(self)
        let poller = bgPoller
        let bleBox = SendableBox(transport)
        let wifiBox = SendableBox(wifiTransport)
        let audioBox = SendableBox(audioKeeper)
        let gate = connectGate

        _ = gate.beginRequest {
            bleBox.value.disconnect(completion: nil)
            wifiBox.value.disconnect(completion: nil)
        }

        sessionExecutor.enqueue {
            audioBox.value.stop()
            await poller.configure(BackgroundConfig())
            guard weakSelf.value != nil else {
                callBox.value.resolve()
                return
            }
            await poller.stopWithoutCollect()
            bleBox.value.stopPollingStream(completion: nil)
            let disconnectTask = Task {
                async let wifiDone: Void = Self.disconnectWifiAsync(wifiBox)
                async let bleDone: Void = Self.disconnectBleAsync(bleBox)
                _ = await (wifiDone, bleDone)
            }
            await BackgroundPoller.waitForTask(disconnectTask, timeoutMs: 1500)
            callBox.value.resolve()
        }
    }

    @objc func startPollingStream(_ call: CAPPluginCall) {
        let primaryCmd = call.getString("primaryCmd") ?? "21011"
        let primaryTarget = call.getString("primaryTarget") ?? "2101"
        let expectedHeader = call.getString("expectedHeader") ?? (primaryTarget == "2103" ? "6103" : "6101")
        let rawMinHexLen = call.getInt("minHexLen") ?? (primaryTarget == "2103" ? 34 : 148)
        let minHexLen = max(rawMinHexLen, expectedHeader.count)
        let syncCmd = call.getString("syncCmd")
        let syncTarget = call.getString("syncTarget")
        let syncHeader = call.getString("syncHeader")
        let rawSyncMinHexLen = call.getInt("syncMinHexLen") ?? 148
        let syncMinHexLen = max(rawSyncMinHexLen, syncHeader?.count ?? 0)
        let syncIntervalMs = UInt64(max(0, call.getInt("syncIntervalMs") ?? 0))
        let timeoutMs = call.getInt("timeoutMs") ?? 1200
        let allowCrRepeat = call.getBool("allowCrRepeat") ?? true

        let cfg = PollingStreamConfig(
            primaryCmd: primaryCmd,
            primaryTarget: primaryTarget,
            expectedHeader: expectedHeader,
            minHexLen: minHexLen,
            syncCmd: (syncCmd?.isEmpty == false) ? syncCmd : nil,
            syncTarget: (syncTarget?.isEmpty == false) ? syncTarget : nil,
            syncHeader: (syncHeader?.isEmpty == false) ? syncHeader : nil,
            syncMinHexLen: syncMinHexLen,
            syncIntervalMs: syncIntervalMs,
            timeoutMs: timeoutMs,
            allowCrRepeat: allowCrRepeat
        )

        let cfgBox = SendableBox(cfg)
        let callBox = SendableBox(call)
        let state = self.state
        let bleBox = SendableBox(transport)

        Task(priority: .userInitiated) {
            guard await state.activeKindIfNotSwitching() == "ble" else {
                callBox.value.resolve(["started": false])
                return
            }
            let started = bleBox.value.startPollingStream(config: cfgBox.value)
            callBox.value.resolve(["started": started])
        }
    }

    @objc func stopPollingStream(_ call: CAPPluginCall) {
        let callBox = SendableBox(call)
        transport.stopPollingStream {
            callBox.value.resolve()
        }
    }

    @objc func send(_ call: CAPPluginCall) {
        guard let cmd = call.getString("cmd") else {
            call.reject("Не передана команда cmd")
            return
        }
        let timeoutMs = call.getInt("timeoutMs") ?? 1200
        let callBox = SendableBox(call)
        let state = self.state
        let bleBox = SendableBox(transport)
        let wifiBox = SendableBox(wifiTransport)

        let handleSend: @Sendable (ElmCommandResult) -> Void = { result in
            switch result {
            case .success(let value):
                callBox.value.resolve([
                    "response": value.response,
                    "rttMs": value.rttMs,
                    "zeroRxTimeouts": value.zeroRxTimeouts
                ])
            case .failure(let err):
                if let bleErr = err as? M73BleError {
                    if bleErr.isBgHandoff {
                        callBox.value.reject("BG_HANDOFF", "BG_HANDOFF")
                    } else if let zeroRx = bleErr.timeoutZeroRxCount {
                        callBox.value.reject(err.localizedDescription, "TIMEOUT_\(zeroRx)", err)
                    } else {
                        callBox.value.reject(err.localizedDescription, nil, err)
                    }
                } else {
                    callBox.value.reject(err.localizedDescription, nil, err)
                }
            }
        }

        Task(priority: .userInitiated) {
            guard let kind = await state.activeKindIfNotSwitching() else {
                handleSend(.failure(M73BleError.notConnected))
                return
            }
            if kind == "wifi" {
                wifiBox.value.send(command: cmd, timeoutMs: timeoutMs, fromBackground: false, completion: handleSend)
            } else {
                bleBox.value.send(command: cmd, timeoutMs: timeoutMs, fromBackground: false, completion: handleSend)
            }
        }
    }

    @objc func isConnected(_ call: CAPPluginCall) {
        let callBox = SendableBox(call)
        let state = self.state
        let bleBox = SendableBox(transport)
        let wifiBox = SendableBox(wifiTransport)

        Task(priority: .userInitiated) {
            let kind = await state.activeTransportKind
            if kind == "wifi" {
                let info = wifiBox.value.connectedDeviceInfo
                callBox.value.resolve([
                    "connected": wifiBox.value.isConnected,
                    "id": info?.id ?? "",
                    "name": info?.name ?? "",
                    "transport": "wifi",
                    "zeroRxTimeouts": wifiBox.value.consecutiveZeroRxTimeouts
                ])
            } else {
                let info = bleBox.value.connectedDeviceInfo
                callBox.value.resolve([
                    "connected": bleBox.value.isConnected,
                    "id": info?.id ?? "",
                    "name": info?.name ?? "",
                    "transport": "ble",
                    "zeroRxTimeouts": bleBox.value.consecutiveZeroRxTimeouts
                ])
            }
        }
    }

    @objc func setKeepScreenOn(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        let callBox = SendableBox(call)
        Task { @MainActor in
            UIApplication.shared.isIdleTimerDisabled = enabled
            callBox.value.resolve(["enabled": enabled])
        }
    }

    @objc func setAudioKeepAlive(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        let callBox = SendableBox(call)
        let state = self.state
        let audioBox = SendableBox(audioKeeper)

        sessionExecutor.enqueue {
            await state.setAudioEnabled(enabled)
            if enabled {
                audioBox.value.start()
            } else {
                audioBox.value.stop()
            }
            callBox.value.resolve(["enabled": enabled])
        }
    }

    @objc func configureBackgroundPolling(_ call: CAPPluginCall) {
        let armed = call.getBool("armed") ?? false
        let tripId = getInt64Compat(call, key: "tripId", defaultValue: 0)
        let tripStartedAt = getInt64Compat(call, key: "tripStartedAt", defaultValue: 0)
        let rawPollCmd = call.getString("pollCmd")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let pollCmd = rawPollCmd.isEmpty ? BackgroundConfig.defaultPollCmd : rawPollCmd
        let rawExpectedHeader = call.getString("expectedHeader")?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() ?? ""
        let expectedHeader = rawExpectedHeader.isEmpty ? BackgroundConfig.defaultExpectedHeader : rawExpectedHeader
        let rawMinHexLen = call.getInt("minHexLen") ?? BackgroundConfig.defaultMinHexLen
        let minHexLen = max(rawMinHexLen > 0 ? rawMinHexLen : BackgroundConfig.defaultMinHexLen, expectedHeader.count)
        let rawRegId = call.getString("activeRegulatorId")?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let explicitAudioKeepAlive = call.getBool("audioKeepAlive")
        let useStableSuffixTiming = call.getBool("useStableSuffixTiming") ?? false
        let releaseCommands = getStringListCompat(call, key: "releaseCommands")
        let reinitCommands = getStringListCompat(call, key: "reinitCommands")
        let restoreBusCommands = getStringListCompat(call, key: "restoreBusCommands")

        let callBox = SendableBox(call)
        let state = self.state
        let poller = bgPoller

        sessionExecutor.enqueue {
            let resolvedAudioKeepAlive: Bool
            if let explicit = explicitAudioKeepAlive {
                resolvedAudioKeepAlive = explicit
            } else {
                resolvedAudioKeepAlive = await state.audioEnabled
            }
            let cfg = BackgroundConfig(
                armed: armed,
                pollCmd: pollCmd,
                expectedHeader: expectedHeader,
                minHexLen: minHexLen,
                activeRegulatorId: rawRegId.isEmpty ? nil : rawRegId,
                tripId: tripId,
                tripStartedAt: tripStartedAt,
                audioKeepAlive: resolvedAudioKeepAlive,
                useStableSuffixTiming: useStableSuffixTiming,
                releaseCommands: releaseCommands,
                reinitCommands: reinitCommands,
                restoreBusCommands: restoreBusCommands
            )
            await poller.configure(cfg)
            callBox.value.resolve()
        }
    }

    @objc func startBackgroundPolling(_ call: CAPPluginCall) {
        let callBox = SendableBox(call)
        let poller = bgPoller
        sessionExecutor.enqueue {
            _ = await poller.startIfArmed(reason: "jsVisibilityHidden")
            callBox.value.resolve()
        }
    }

    @objc func stopBackgroundPolling(_ call: CAPPluginCall) {
        let callBox = SendableBox(call)
        let weakSelf = WeakSendableBox(self)
        let state = self.state
        let poller = bgPoller
        let bleBox = SendableBox(transport)
        let wifiBox = SendableBox(wifiTransport)

        sessionExecutor.enqueue {
            guard weakSelf.value != nil else {
                callBox.value.resolve([:])
                return
            }
            let stopResult = await poller.stopAndCollect()
            var result = stopResult.toDictionary()
            let kind = await state.activeTransportKind
            let isConn = kind == "wifi" ? wifiBox.value.isConnected : bleBox.value.isConnected
            result["transport"] = kind
            result["transportConnected"] = isConn
            // Для Wi-Fi TCP не отдаём bleConnected = false, чтобы JS не разрывал живое соединение
            if kind != "ble" {
                result["bleConnected"] = isConn
            }
            callBox.value.resolve(result)
        }
    }

    @objc func getPendingBackgroundLog(_ call: CAPPluginCall) {
        let callBox = SendableBox(call)
        let weakSelf = WeakSendableBox(self)
        let logStoreBox = SendableBox(logStore)

        sessionExecutor.enqueue {
            guard weakSelf.value != nil else {
                callBox.value.resolve(["hasPending": false])
                return
            }
            guard let payload = logStoreBox.value.findPendingSession(), !payload.frames.isEmpty else {
                callBox.value.resolve(["hasPending": false])
                return
            }
            callBox.value.resolve([
                "hasPending": true,
                "sessionFile": payload.sessionFile,
                "tripId": Double(payload.tripId),
                "tripStartedAt": Double(payload.tripStartedAt),
                "pollCmd": payload.pollCmd,
                "frames": payload.frames.map { $0.toDictionary() },
                "events": payload.events.map { $0.toDictionary() }
            ])
        }
    }

    @objc func clearPendingBackgroundLog(_ call: CAPPluginCall) {
        let sessionFile = call.getString("sessionFile")
        let callBox = SendableBox(call)
        let weakSelf = WeakSendableBox(self)
        let logStoreBox = SendableBox(logStore)

        sessionExecutor.enqueue {
            guard weakSelf.value != nil else {
                callBox.value.resolve()
                return
            }
            logStoreBox.value.deleteSession(fileName: sessionFile)
            callBox.value.resolve()
        }
    }

    @objc func beginFileExport(_ call: CAPPluginCall) {
        guard let fileName = call.getString("fileName"),
              !fileName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("Не передан fileName")
            return
        }
        let mimeType = call.getString("mimeType")
        let callBox = SendableBox(call)
        FileShareHelper.beginExport(fileName: fileName, mimeType: mimeType) { result in
            switch result {
            case .success(let handle):
                callBox.value.resolve(["handle": handle])
            case .failure(let err):
                callBox.value.reject(err.localizedDescription)
            }
        }
    }

    @objc func appendFileChunk(_ call: CAPPluginCall) {
        guard let handle = call.getString("handle"),
              !handle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let base64Chunk = call.getString("base64Chunk") else {
            call.reject("Не переданы handle или base64Chunk")
            return
        }
        let callBox = SendableBox(call)
        FileShareHelper.appendChunk(handle: handle, base64Chunk: base64Chunk) { result in
            switch result {
            case .success:
                callBox.value.resolve()
            case .failure(let err):
                callBox.value.reject(err.localizedDescription)
            }
        }
    }

    @objc func finishFileExport(_ call: CAPPluginCall) {
        guard let handle = call.getString("handle"),
              !handle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.reject("Не передан handle")
            return
        }
        let callBox = SendableBox(call)
        FileShareHelper.finishExport(
            handle: handle,
            viewControllerProvider: { [weak self] in self?.bridge?.viewController }
        ) { result in
            switch result {
            case .success(let path):
                callBox.value.resolve(["path": path])
            case .failure(let err):
                callBox.value.reject(err.localizedDescription)
            }
        }
    }

    @objc func abortFileExport(_ call: CAPPluginCall) {
        guard let handle = call.getString("handle"),
              !handle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            call.resolve()
            return
        }
        let callBox = SendableBox(call)
        FileShareHelper.abortExport(handle: handle) {
            callBox.value.resolve()
        }
    }

    @objc func saveAndShareFile(_ call: CAPPluginCall) {
        guard let fileName = call.getString("fileName"),
              let base64Data = call.getString("base64Data") else {
            call.reject("Не переданы fileName или base64Data")
            return
        }
        let callBox = SendableBox(call)
        FileShareHelper.saveAndShare(
            fileName: fileName,
            base64Data: base64Data,
            viewControllerProvider: { [weak self] in self?.bridge?.viewController }
        ) { result in
            switch result {
            case .success(let path):
                callBox.value.resolve(["path": path])
            case .failure(let err):
                callBox.value.reject(err.localizedDescription)
            }
        }
    }

    @objc func getAppInfo(_ call: CAPPluginCall) {
        let info = Bundle.main.infoDictionary ?? [:]
        let version = (info["CFBundleShortVersionString"] as? String) ?? "0.0.0"
        let build = (info["CFBundleVersion"] as? String) ?? "1"
        let bundleId = Bundle.main.bundleIdentifier ?? "io.github.weissvv.carlab"
        let callBox = SendableBox(call)
        let state = self.state

        Task(priority: .userInitiated) {
            let audio = await state.audioEnabled
            callBox.value.resolve([
                "platform": "ios",
                "version": version,
                "build": build,
                "bundleId": bundleId,
                "audioKeepAlive": audio
            ])
        }
    }
}
