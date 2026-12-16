import Foundation
import UIKit
import Capacitor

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
            self.bgPoller = BackgroundPoller(transport: transport, logStore: logStore)
        }
    }

    private let core = PluginCore()
    private var transport: BleTransportManager { core.transport }
    private var wifiTransport: WifiTcpTransportManager { core.wifiTransport }
    private var logStore: BackgroundLogStore { core.logStore }
    private var audioKeeper: SilentAudioKeeper { core.audioKeeper }
    private var bgPoller: BackgroundPoller { core.bgPoller }

    private let sessionQueue = DispatchQueue(label: "io.github.weissvv.carlab.plugin.session", qos: .userInitiated)
    private let transportKindLock = NSLock()
    private var _activeTransportKind = "ble" // "ble" | "wifi"
    private var activeTransportKind: String {
        get {
            transportKindLock.lock()
            let v = _activeTransportKind
            transportKindLock.unlock()
            return v
        }
        set {
            transportKindLock.lock()
            _activeTransportKind = newValue
            transportKindLock.unlock()
        }
    }

    private let audioLock = NSLock()
    private var _audioEnabled = true

    private var audioEnabled: Bool {
        get {
            audioLock.lock()
            let v = _audioEnabled
            audioLock.unlock()
            return v
        }
        set {
            audioLock.lock()
            _audioEnabled = newValue
            audioLock.unlock()
        }
    }

    private func emitEventOnMain(_ eventName: String, data: [String: Any]) {
        if Thread.isMainThread {
            notifyListeners(eventName, data: data)
        } else {
            DispatchQueue.main.async { [weak self] in
                self?.notifyListeners(eventName, data: data)
            }
        }
    }

    public override func load() {
        super.load()

        transport.configureCallbacks(
            onDeviceFound: { [weak self] id, name, rssi, matchedService in
                self?.emitEventOnMain("scanResult", data: [
                    "id": id,
                    "name": name,
                    "rssi": rssi,
                    "matchedService": matchedService
                ])
            },
            onLog: { [weak self] level, message in
                self?.emitEventOnMain("log", data: [
                    "type": level,
                    "msg": message
                ])
            },
            onDisconnect: { [weak self] explicit in
                guard let self = self else { return }
                guard self.activeTransportKind == "ble" else { return }
                // Останавливаем фоновый аудио-keepalive при разрыве BLE (в том числе в фоне, когда WebView приостановлен)
                self.audioKeeper.stop()
                self.emitEventOnMain("disconnected", data: [
                    "explicit": explicit,
                    "transport": "ble"
                ])
            },
            onStreamFrame: { [weak self] target, response, rttMs, timestampMs in
                let payload: [String: Any] = [
                    "target": target,
                    "response": response,
                    "rttMs": rttMs,
                    "timestampMs": Double(timestampMs)
                ]
                DispatchQueue.main.async {
                    self?.notifyListeners("pollFrame", data: payload)
                }
            },
            onStreamError: { [weak self] target, message, code, rawResponse, rttMs, zeroRxTimeouts in
                self?.emitEventOnMain("pollError", data: [
                    "target": target,
                    "message": message,
                    "code": code,
                    "rawResponse": rawResponse,
                    "rttMs": rttMs,
                    "zeroRxTimeouts": zeroRxTimeouts
                ])
            }
        )

        wifiTransport.configureCallbacks(
            onLog: { [weak self] level, message in
                self?.emitEventOnMain("log", data: [
                    "type": level,
                    "msg": message
                ])
            },
            onDisconnect: { [weak self] explicit in
                guard let self = self else { return }
                guard self.activeTransportKind == "wifi" else { return }
                self.audioKeeper.stop()
                self.emitEventOnMain("disconnected", data: [
                    "explicit": explicit,
                    "transport": "wifi"
                ])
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
    }

    @objc private func handleDidEnterBackground() {
        bgPoller.startIfArmed(reason: "didEnterBackground")
        notifyListeners("appBackground", data: [
            "bgPollerRunning": bgPoller.isRunning
        ])
    }

    @objc private func handleWillEnterForeground() {
        let isConn = activeTransportKind == "wifi" ? wifiTransport.isConnected : transport.isConnected
        notifyListeners("appForeground", data: [
            "bgPollerRunning": bgPoller.isRunning,
            "connected": isConn,
            "transport": activeTransportKind
        ])
    }

    @objc func startScan(_ call: CAPPluginCall) {
        let showAll = call.getBool("showAll") ?? false
        transport.startScan(showAll: showAll) { result in
            switch result {
            case .success:
                call.resolve()
            case .failure(let err):
                call.reject(err.localizedDescription)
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
        sessionQueue.async { [weak self] in
            guard let self = self else {
                call.reject("Плагин недоступен")
                return
            }
            self.wifiTransport.disconnect(completion: nil)
            self.activeTransportKind = "ble"
            self.transport.connect(deviceId: deviceId, timeoutMs: timeoutMs) { result in
                switch result {
                case .success(let info):
                    call.resolve([
                        "id": info.id,
                        "name": info.name,
                        "transport": "ble"
                    ])
                case .failure(let err):
                    call.reject(err.localizedDescription)
                }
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
        sessionQueue.async { [weak self] in
            guard let self = self else {
                call.reject("Плагин недоступен")
                return
            }
            self.transport.stopPollingStream(completion: nil)
            self.transport.disconnect(completion: nil)
            self.activeTransportKind = "wifi"
            self.wifiTransport.connect(host: host, port: port, timeoutMs: timeoutMs) { result in
                switch result {
                case .success(let info):
                    call.resolve([
                        "id": info.id,
                        "name": info.name,
                        "host": info.host,
                        "port": info.port,
                        "transport": "wifi"
                    ])
                case .failure(let err):
                    call.reject(err.localizedDescription)
                }
            }
        }
    }

    @objc func disconnect(_ call: CAPPluginCall) {
        let resetConfig = BackgroundConfig()
        bgPoller.configure(resetConfig)
        audioKeeper.stop()
        sessionQueue.async { [weak self] in
            guard let self = self else {
                call.resolve()
                return
            }
            self.bgPoller.stopWithoutCollect()
            self.transport.stopPollingStream(completion: nil)
            let group = DispatchGroup()
            group.enter()
            self.wifiTransport.disconnect {
                group.leave()
            }
            group.enter()
            self.transport.disconnect {
                group.leave()
            }
            _ = group.wait(timeout: .now() + .milliseconds(1500))
            call.resolve()
        }
    }

    @objc func startPollingStream(_ call: CAPPluginCall) {
        guard activeTransportKind == "ble" else {
            call.resolve()
            return
        }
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
        transport.startPollingStream(config: cfg)
        call.resolve()
    }

    @objc func stopPollingStream(_ call: CAPPluginCall) {
        transport.stopPollingStream {
            call.resolve()
        }
    }

    @objc func send(_ call: CAPPluginCall) {
        guard let cmd = call.getString("cmd") else {
            call.reject("Не передана команда cmd")
            return
        }
        let timeoutMs = call.getInt("timeoutMs") ?? 1200
        let handleSend: (Result<(response: String, rttMs: Int, zeroRxTimeouts: Int), Error>) -> Void = { result in
            switch result {
            case .success(let value):
                call.resolve([
                    "response": value.response,
                    "rttMs": value.rttMs,
                    "zeroRxTimeouts": value.zeroRxTimeouts
                ])
            case .failure(let err):
                if let bleErr = err as? M73BleError {
                    if bleErr.isBgHandoff {
                        call.reject("BG_HANDOFF", "BG_HANDOFF")
                    } else if let zeroRx = bleErr.timeoutZeroRxCount {
                        call.reject(err.localizedDescription, "TIMEOUT_\(zeroRx)", err)
                    } else {
                        call.reject(err.localizedDescription, nil, err)
                    }
                } else {
                    call.reject(err.localizedDescription, nil, err)
                }
            }
        }
        if activeTransportKind == "wifi" {
            wifiTransport.send(command: cmd, timeoutMs: timeoutMs, completion: handleSend)
        } else {
            transport.send(command: cmd, timeoutMs: timeoutMs, fromBackground: false, completion: handleSend)
        }
    }

    @objc func isConnected(_ call: CAPPluginCall) {
        if activeTransportKind == "wifi" {
            let info = wifiTransport.connectedDeviceInfo
            call.resolve([
                "connected": wifiTransport.isConnected,
                "id": info?.id ?? "",
                "name": info?.name ?? "",
                "transport": "wifi",
                "zeroRxTimeouts": wifiTransport.consecutiveZeroRxTimeouts
            ])
        } else {
            let info = transport.connectedDeviceInfo
            call.resolve([
                "connected": transport.isConnected,
                "id": info?.id ?? "",
                "name": info?.name ?? "",
                "transport": "ble",
                "zeroRxTimeouts": transport.consecutiveZeroRxTimeouts
            ])
        }
    }

    @objc func setKeepScreenOn(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        DispatchQueue.main.async {
            UIApplication.shared.isIdleTimerDisabled = enabled
            call.resolve(["enabled": enabled])
        }
    }

    @objc func setAudioKeepAlive(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        audioEnabled = enabled
        if enabled {
            audioKeeper.start()
        } else {
            audioKeeper.stop()
        }
        call.resolve(["enabled": enabled])
    }

    @objc func configureBackgroundPolling(_ call: CAPPluginCall) {
        var cfg = BackgroundConfig()
        cfg.armed = call.getBool("armed") ?? false
        cfg.pollCmd = call.getString("pollCmd") ?? "21011"
        if let regId = call.getString("activeRegulatorId"), !regId.isEmpty {
            cfg.activeRegulatorId = regId
        }
        if let tid = call.getDouble("tripId") {
            cfg.tripId = Int64(tid)
        }
        if let tStart = call.getDouble("tripStartedAt") {
            cfg.tripStartedAt = Int64(tStart)
        }
        cfg.audioKeepAlive = call.getBool("audioKeepAlive") ?? audioEnabled
        cfg.useStableSuffixTiming = call.getBool("useStableSuffixTiming") ?? false
        bgPoller.configure(cfg)
        call.resolve()
    }

    @objc func startBackgroundPolling(_ call: CAPPluginCall) {
        bgPoller.startIfArmed(reason: "jsVisibilityHidden")
        call.resolve()
    }

    @objc func stopBackgroundPolling(_ call: CAPPluginCall) {
        sessionQueue.async { [weak self] in
            guard let self = self else {
                call.resolve([:])
                return
            }
            var result = self.bgPoller.stopAndCollect()
            let kind = self.activeTransportKind
            let isConn = kind == "wifi" ? self.wifiTransport.isConnected : self.transport.isConnected
            result["transport"] = kind
            result["transportConnected"] = isConn
            // Для Wi-Fi TCP не отдаём bleConnected = false, чтобы JS не разрывал живое соединение
            if kind != "ble" {
                result["bleConnected"] = isConn
            }
            call.resolve(result)
        }
    }

    @objc func getPendingBackgroundLog(_ call: CAPPluginCall) {
        DispatchQueue.global(qos: .utility).async {
            guard let payload = self.logStore.findPendingSession(), !payload.frames.isEmpty else {
                call.resolve(["hasPending": false])
                return
            }
            call.resolve([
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
        DispatchQueue.global(qos: .utility).async {
            self.logStore.deleteSession(fileName: sessionFile)
            call.resolve()
        }
    }

    @objc func saveAndShareFile(_ call: CAPPluginCall) {
        guard let fileName = call.getString("fileName"),
              let base64Data = call.getString("base64Data") else {
            call.reject("Не переданы fileName или base64Data")
            return
        }
        FileShareHelper.saveAndShare(
            fileName: fileName,
            base64Data: base64Data,
            viewControllerProvider: { [weak self] in self?.bridge?.viewController }
        ) { result in
            switch result {
            case .success(let path):
                call.resolve(["path": path])
            case .failure(let err):
                call.reject(err.localizedDescription)
            }
        }
    }

    @objc func getAppInfo(_ call: CAPPluginCall) {
        let info = Bundle.main.infoDictionary ?? [:]
        let version = (info["CFBundleShortVersionString"] as? String) ?? "60.1.0"
        let build = (info["CFBundleVersion"] as? String) ?? "1"
        let bundleId = Bundle.main.bundleIdentifier ?? "io.github.weissvv.carlab"
        call.resolve([
            "platform": "ios",
            "version": version,
            "build": build,
            "bundleId": bundleId,
            "audioKeepAlive": audioEnabled
        ])
    }
}
