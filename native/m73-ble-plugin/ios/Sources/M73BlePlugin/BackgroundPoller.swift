import Foundation
import UIKit

/// Внутренняя `@unchecked Sendable`-обёртка для потокобезопасных legacy-типов
/// (`ElmTransport`, `BackgroundLogStore`, `SilentAudioKeeper`, `CAPPluginCall` и т.п.),
/// не помеченных `Sendable` в исходных файлах, при пересечении границ actor / Task в Swift 6.
struct SendableBox<Value>: @unchecked Sendable {
    let value: Value

    init(_ value: Value) {
        self.value = value
    }
}

/// Слабая `@unchecked Sendable`-обёртка для ссылочных типов (например, `M73BlePlugin`),
/// сохраняющая `weak`-семантику в `@Sendable`-замыканиях без циклов удержания.
final class WeakSendableBox<Value: AnyObject>: @unchecked Sendable {
    weak var value: Value?

    init(_ value: Value?) {
        self.value = value
    }
}

public struct BackgroundConfig: Sendable {
    public static let defaultPollCmd = "21011"
    public static let defaultExpectedHeader = "6101"
    public static let defaultMinHexLen = 148
    public static let defaultReinitFastInitCmd = "ATFI"

    public var armed: Bool = false
    public var pollCmd: String = BackgroundConfig.defaultPollCmd
    public var expectedHeader: String = BackgroundConfig.defaultExpectedHeader
    public var minHexLen: Int = BackgroundConfig.defaultMinHexLen
    public var activeRegulatorId: String? = nil
    public var tripId: Int64 = 0
    public var tripStartedAt: Int64 = 0
    public var audioKeepAlive: Bool = true
    public var useStableSuffixTiming: Bool = false
    public var releaseCommands: [String] = []
    public var reinitCommands: [String] = []
    public var restoreBusCommands: [String] = []

    public init(
        armed: Bool = false,
        pollCmd: String = BackgroundConfig.defaultPollCmd,
        expectedHeader: String = BackgroundConfig.defaultExpectedHeader,
        minHexLen: Int = BackgroundConfig.defaultMinHexLen,
        activeRegulatorId: String? = nil,
        tripId: Int64 = 0,
        tripStartedAt: Int64 = 0,
        audioKeepAlive: Bool = true,
        useStableSuffixTiming: Bool = false,
        releaseCommands: [String] = [],
        reinitCommands: [String] = [],
        restoreBusCommands: [String] = []
    ) {
        self.armed = armed
        self.pollCmd = pollCmd
        self.expectedHeader = expectedHeader
        self.minHexLen = minHexLen
        self.activeRegulatorId = activeRegulatorId
        self.tripId = tripId
        self.tripStartedAt = tripStartedAt
        self.audioKeepAlive = audioKeepAlive
        self.useStableSuffixTiming = useStableSuffixTiming
        self.releaseCommands = releaseCommands
        self.reinitCommands = reinitCommands
        self.restoreBusCommands = restoreBusCommands
    }

    public static func defaultRestoreBusCommands(useStableSuffixTiming: Bool) -> [String] {
        let atCmd = useStableSuffixTiming ? "AT AT 0" : "AT AT 2"
        let stCmd = useStableSuffixTiming ? "AT ST 19" : "AT ST 10"
        return ["AT SH 81 10 F1", atCmd, stCmd]
    }

    public static func defaultReleasePreCommands() -> [String] {
        return ["AT AT 0", "AT ST 40", "AT SH 83 10 F1"]
    }

    public static func defaultReleasePrimaryCommand(idUpper: String) -> String {
        return "30\(idUpper)00"
    }

    public static func defaultReleaseFallbackHeaderCommand() -> String {
        return "AT SH 84 10 F1"
    }

    public static func defaultReleaseFallbackCommand(idUpper: String) -> String {
        return "30\(idUpper)0000"
    }

    public static func defaultReinitPreCommands() -> [String] {
        return ["AT AT 0", "AT ST 40", "AT SH 81 10 F1"]
    }

    public static func defaultReinitRetryCommands() -> [String] {
        return ["AT SP 5", "AT IIA 10", "AT SH 81 10 F1"]
    }

    public static func defaultReinitPostCommands(useStableSuffixTiming: Bool) -> [String] {
        let atCmd = useStableSuffixTiming ? "AT AT 0" : "AT AT 2"
        let stCmd = useStableSuffixTiming ? "AT ST 19" : "AT ST 10"
        return ["AT E0", "AT L0", "AT AL", atCmd, "AT S0", "AT SW 00", stCmd, "AT H0", "AT SH 81 10 F1"]
    }

    public func resolvedPollCmd() -> String {
        let trimmed = pollCmd.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? Self.defaultPollCmd : trimmed
    }

    public func resolvedExpectedHeader() -> String {
        let trimmed = expectedHeader.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        return trimmed.isEmpty ? Self.defaultExpectedHeader : trimmed
    }

    public func resolvedMinHexLen() -> Int {
        let header = resolvedExpectedHeader()
        let base = minHexLen > 0 ? minHexLen : Self.defaultMinHexLen
        return max(base, header.count)
    }

    public func resolvedRestoreBusCommands() -> [String] {
        return restoreBusCommands.isEmpty ? Self.defaultRestoreBusCommands(useStableSuffixTiming: useStableSuffixTiming) : restoreBusCommands
    }
}

public struct BackgroundFrameSnapshot: Sendable {
    public let timestampMs: Int64
    public let rttMs: Int
    public let hex: String

    public init(timestampMs: Int64, rttMs: Int, hex: String) {
        self.timestampMs = timestampMs
        self.rttMs = rttMs
        self.hex = hex
    }

    public func toDictionary() -> [String: Any] {
        return [
            "timestampMs": Double(timestampMs),
            "rttMs": rttMs,
            "hex": hex
        ]
    }
}

public struct BackgroundEventSnapshot: Sendable {
    public let timestampMs: Int64
    public let level: String
    public let message: String

    public init(timestampMs: Int64, level: String, message: String) {
        self.timestampMs = timestampMs
        self.level = level
        self.message = message
    }

    public func toDictionary() -> [String: Any] {
        return [
            "timestampMs": Double(timestampMs),
            "level": level,
            "msg": message
        ]
    }
}

public struct BackgroundStopResult: Sendable {
    public let sessionFile: String
    public let tripId: Double
    public let tripStartedAt: Double
    public let pollCmd: String
    public let frames: [BackgroundFrameSnapshot]
    public let events: [BackgroundEventSnapshot]
    public let releasedRegulatorId: String
    public let busDirty: Bool
    public let bleConnected: Bool

    public func toDictionary() -> [String: Any] {
        return [
            "sessionFile": sessionFile,
            "tripId": tripId,
            "tripStartedAt": tripStartedAt,
            "pollCmd": pollCmd,
            "frames": frames.map { $0.toDictionary() },
            "events": events.map { $0.toDictionary() },
            "releasedRegulatorId": releasedRegulatorId,
            "busDirty": busDirty,
            "bleConnected": bleConnected
        ]
    }
}

/// Изолированный на `@MainActor` владелец `UIBackgroundTaskIdentifier`.
/// Привязывает задачу к монотонно растущему `ownerToken`, чтобы запоздавшее завершение
/// старой сессии не могло закрыть `UIBackgroundTask`, открытый более новой сессией.
@MainActor
private final class BackgroundTaskKeeper {
    private var bgTaskId: UIBackgroundTaskIdentifier = .invalid
    private var ownerToken: UInt64 = 0

    init() {}

    func begin(for token: UInt64) {
        if bgTaskId != .invalid {
            if token >= ownerToken {
                ownerToken = token
            }
            return
        }
        ownerToken = token
        bgTaskId = UIApplication.shared.beginBackgroundTask(withName: "M73BleBackgroundHandoff") { [weak self] in
            if Thread.isMainThread {
                MainActor.assumeIsolated {
                    self?.endAny()
                }
            } else {
                Task { @MainActor [weak self] in
                    self?.endAny()
                }
            }
        }
    }

    func end(for token: UInt64) {
        guard bgTaskId != .invalid, ownerToken <= token else { return }
        endAny()
    }

    func endAny() {
        guard bgTaskId != .invalid else { return }
        let id = bgTaskId
        bgTaskId = .invalid
        ownerToken = 0
        UIApplication.shared.endBackgroundTask(id)
    }
}

/// Одноразовый координатор ожидания завершения `Task` с ограничением по времени,
/// без блокирования потоков cooperative pool и без `DispatchGroup.wait` / `NSLock`.
private actor BoundedTaskWaiter {
    private var continuation: CheckedContinuation<Void, Never>?
    private var resolved = false

    func install(_ continuation: CheckedContinuation<Void, Never>) {
        if resolved {
            continuation.resume()
        } else {
            self.continuation = continuation
        }
    }

    func resolve() {
        guard !resolved else { return }
        resolved = true
        let cont = continuation
        continuation = nil
        cont?.resume()
    }
}

public actor BackgroundPoller {

    private var activeTransportBox: SendableBox<ElmTransport>
    private var activeTransportKind: String
    private var sessionTransportBox: SendableBox<ElmTransport>?
    private var transportSwitchCount = 0
    private var transportSwitchGeneration: UInt64 = 0
    private var stopCount = 0

    private let logStoreBox: SendableBox<BackgroundLogStore>

    private var config = BackgroundConfig()
    private var running = false
    private var stopRequested = false
    private var sessionToken: UInt64 = 0
    private var releasedRegulatorId: String?
    private var busDirty = false
    private var sessionFileName: String?
    private var lastMonitorFrame: BackgroundFrameSnapshot?
    private var inMemoryEvents: [BackgroundEventSnapshot] = []
    private var pollTask: Task<Void, Never>?
    private var bgTaskKeeper: BackgroundTaskKeeper?

    init(
        transportBox: SendableBox<ElmTransport>,
        logStoreBox: SendableBox<BackgroundLogStore>,
        initialTransportKind: String = "ble"
    ) {
        self.activeTransportBox = transportBox
        self.activeTransportKind = Self.normalizeTransportKind(initialTransportKind)
        self.logStoreBox = logStoreBox
    }

    deinit {
        pollTask?.cancel()
        if let keeper = bgTaskKeeper {
            Task { @MainActor in
                keeper.endAny()
            }
        }
    }

    static func waitForTask(_ target: Task<Void, Never>, timeoutMs: UInt64) async {
        let waiter = BoundedTaskWaiter()
        let joinTask = Task {
            await target.value
            await waiter.resolve()
        }
        let timerTask = Task {
            try? await Task.sleep(nanoseconds: timeoutMs * 1_000_000)
            await waiter.resolve()
        }
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            Task {
                await waiter.install(continuation)
            }
        }
        joinTask.cancel()
        timerTask.cancel()
    }

    private static func normalizeTransportKind(_ kind: String) -> String {
        switch kind {
        case "wifi":
            return "wifi"
        default:
            return "ble"
        }
    }

    func setActiveTransport(_ transportBox: SendableBox<ElmTransport>, transportKind: String) async {
        let cleanKind = Self.normalizeTransportKind(transportKind)
        if transportSwitchCount == 0,
           activeTransportBox.value === transportBox.value,
           activeTransportKind == cleanKind {
            return
        }

        transportSwitchCount += 1
        transportSwitchGeneration &+= 1
        let mySwitchGen = transportSwitchGeneration
        defer {
            transportSwitchCount -= 1
        }

        let needsStop = running || sessionTransportBox != nil || pollTask != nil
        let previousTransportBox = activeTransportBox

        if needsStop {
            await stopWithoutCollect()
        } else {
            previousTransportBox.value.setBackgroundSessionActive(false)
        }

        // Проверка reentrancy после await: применяем только самый свежий запрос переключения
        guard mySwitchGen == transportSwitchGeneration else { return }
        activeTransportBox = transportBox
        activeTransportKind = cleanKind
        busDirty = false
    }

    public func configure(_ newConfig: BackgroundConfig) {
        config = newConfig
    }

    public var isRunning: Bool {
        running
    }

    @discardableResult
    public func startIfArmed(reason: String) async -> Bool {
        guard transportSwitchCount == 0,
              stopCount == 0,
              config.armed,
              !running,
              activeTransportBox.value.isConnected else {
            return running
        }

        running = true
        stopRequested = false
        sessionToken &+= 1
        let myToken = sessionToken
        let boundTransportBox = activeTransportBox
        let boundTransportKind = activeTransportKind
        sessionTransportBox = boundTransportBox
        releasedRegulatorId = nil
        lastMonitorFrame = nil
        inMemoryEvents.removeAll()
        let cfg = config
        let persistTrip = cfg.tripId > 0
        let resolvedCmd = cfg.resolvedPollCmd()

        let task = Task(priority: .userInitiated) { [weak self] in
            guard let self = self else { return }
            await self.executeSession(
                transportBox: boundTransportBox,
                transportKind: boundTransportKind,
                cfg: cfg,
                persistTrip: persistTrip,
                resolvedCmd: resolvedCmd,
                reason: reason,
                token: myToken
            )
        }
        pollTask = task

        await beginBackgroundTaskIfNeeded(for: myToken)

        // Проверка reentrancy после await: если сессию успели остановить/отменить,
        // пока открывался UIBackgroundTask, немедленно освобождаем его.
        if Task.isCancelled || stopRequested || myToken != sessionToken || !running {
            await endBackgroundTaskIfNeeded(for: myToken)
            return running
        }

        return true
    }

    public func stopWithoutCollect() async {
        stopCount += 1
        defer {
            stopCount -= 1
        }

        let wasRunning = running
        stopRequested = true
        let stoppedToken = sessionToken
        let taskToAwait = pollTask
        let targetTransportBox = sessionTransportBox ?? activeTransportBox

        taskToAwait?.cancel()
        targetTransportBox.value.interruptBackgroundPendingForForeground()

        if wasRunning, let task = taskToAwait {
            await Self.waitForTask(task, timeoutMs: 2500)
        }

        let isStillSameSession = (sessionToken == stoppedToken)
        if isStillSameSession {
            sessionToken &+= 1
            running = false
            pollTask = nil
            sessionTransportBox = nil
            releasedRegulatorId = nil
            busDirty = false
            sessionFileName = nil
            lastMonitorFrame = nil
            inMemoryEvents.removeAll()

            targetTransportBox.value.setBackgroundSessionActive(false)
            _ = logStoreBox.value.closeActiveSession()
            await endBackgroundTaskIfNeeded(for: stoppedToken)
        }
    }

    public func stopAndCollect() async -> BackgroundStopResult {
        stopCount += 1
        defer {
            stopCount -= 1
        }

        let wasRunning = running
        stopRequested = true
        let stoppedToken = sessionToken
        let taskToAwait = pollTask
        let targetTransportBox = sessionTransportBox ?? activeTransportBox

        taskToAwait?.cancel()

        // Прерываем активные фоновые команды в активном транспорте ДО ожидания taskToAwait,
        // чтобы runLoop вышел за миллисекунды и не пересекался с возобновлённым foreground-опросом.
        targetTransportBox.value.interruptBackgroundPendingForForeground()

        if wasRunning, let task = taskToAwait {
            await Self.waitForTask(task, timeoutMs: 2500)
        }

        let isStillSameSession = (sessionToken == stoppedToken)
        let fallbackFile = isStillSameSession ? sessionFileName : nil
        let relReg = isStillSameSession ? releasedRegulatorId : nil
        let dirty = isStillSameSession ? busDirty : false
        let monitorFrame = isStillSameSession ? lastMonitorFrame : nil
        let memEvents = isStillSameSession ? inMemoryEvents : []
        let fallbackPollCmd = config.resolvedPollCmd()

        if isStillSameSession {
            sessionToken &+= 1
            running = false
            pollTask = nil
            sessionTransportBox = nil
            releasedRegulatorId = nil
            busDirty = false
            sessionFileName = nil
            lastMonitorFrame = nil
            inMemoryEvents.removeAll()
        }

        var closedName: String? = fallbackFile
        if isStillSameSession {
            targetTransportBox.value.setBackgroundSessionActive(false)
            closedName = logStoreBox.value.closeActiveSession() ?? fallbackFile
        }

        var payload: BackgroundSessionPayload?
        if let name = closedName, !name.isEmpty {
            payload = logStoreBox.value.readSession(fileName: name)
        }

        if isStillSameSession {
            await endBackgroundTaskIfNeeded(for: stoppedToken)
        }

        let frames: [BackgroundFrameSnapshot]
        if let p = payload {
            frames = p.frames.map {
                BackgroundFrameSnapshot(timestampMs: $0.timestampMs, rttMs: $0.rttMs, hex: $0.hex)
            }
        } else if let mf = monitorFrame {
            frames = [mf]
        } else {
            frames = []
        }

        let events: [BackgroundEventSnapshot]
        if let p = payload, !p.events.isEmpty {
            events = p.events.map {
                BackgroundEventSnapshot(timestampMs: $0.timestampMs, level: $0.level, message: $0.message)
            }
        } else {
            events = memEvents
        }

        let connectedNow = activeTransportBox.value.isConnected

        return BackgroundStopResult(
            sessionFile: closedName ?? "",
            tripId: Double(payload?.tripId ?? 0),
            tripStartedAt: Double(payload?.tripStartedAt ?? 0),
            pollCmd: payload?.pollCmd ?? fallbackPollCmd,
            frames: frames,
            events: events,
            releasedRegulatorId: relReg ?? "",
            busDirty: dirty,
            bleConnected: connectedNow
        )
    }

    private func executeSession(
        transportBox: SendableBox<ElmTransport>,
        transportKind: String,
        cfg: BackgroundConfig,
        persistTrip: Bool,
        resolvedCmd: String,
        reason: String,
        token: UInt64
    ) async {
        await runSessionBody(
            transportBox: transportBox,
            transportKind: transportKind,
            cfg: cfg,
            persistTrip: persistTrip,
            resolvedCmd: resolvedCmd,
            reason: reason,
            token: token
        )
        await finishSessionIfCurrent(token: token, transportBox: transportBox)
    }

    private func runSessionBody(
        transportBox: SendableBox<ElmTransport>,
        transportKind: String,
        cfg: BackgroundConfig,
        persistTrip: Bool,
        resolvedCmd: String,
        reason: String,
        token: UInt64
    ) async {
        guard canContinue(token: token, transport: transportBox.value) else {
            return
        }

        transportBox.value.interruptForegroundPendingForBackground(needsDrainDelay: true)

        guard canContinue(token: token, transport: transportBox.value) else {
            transportBox.value.setBackgroundSessionActive(false)
            return
        }

        if persistTrip {
            let openedFile = logStoreBox.value.openOrAppendSession(
                tripId: cfg.tripId,
                tripStartedAt: cfg.tripStartedAt,
                pollCmd: resolvedCmd
            )
            if token == sessionToken && !stopRequested && !Task.isCancelled {
                sessionFileName = openedFile
            } else {
                _ = logStoreBox.value.closeActiveSession()
                return
            }
        } else {
            if token == sessionToken {
                sessionFileName = nil
            }
        }

        recordEvent(
            level: "sys",
            msg: "NATIVE_BG_POLL_START reason=\(reason) transport=\(transportKind) cmd=\(resolvedCmd) tripId=\(cfg.tripId) persist=\(persistTrip ? 1 : 0) reg=\(cfg.activeRegulatorId ?? "none")",
            token: token
        )

        await runLoop(transportBox: transportBox, initialCfg: cfg, token: token)
    }

    private func finishSessionIfCurrent(token: UInt64, transportBox: SendableBox<ElmTransport>) async {
        guard token == sessionToken else { return }
        running = false
        pollTask = nil
        sessionTransportBox = nil
        transportBox.value.setBackgroundSessionActive(false)
        _ = logStoreBox.value.closeActiveSession()
        await endBackgroundTaskIfNeeded(for: token)
    }

    private func isSessionAlive(token: UInt64) -> Bool {
        return !Task.isCancelled && !stopRequested && token == sessionToken
    }

    private func canContinue(token: UInt64, transport: ElmTransport) -> Bool {
        return isSessionAlive(token: token) && transport.isConnected
    }

    private nonisolated func sendAsync(
        transportBox: SendableBox<ElmTransport>,
        command: String,
        timeoutMs: Int,
        fromBackground: Bool
    ) async -> ElmCommandResult {
        let transport = transportBox.value
        if let ble = transport as? BleTransportManager {
            return await withCheckedContinuation { continuation in
                ble.send(command: command, timeoutMs: timeoutMs, fromBackground: fromBackground) { result in
                    continuation.resume(returning: result)
                }
            }
        }
        if let wifi = transport as? WifiTcpTransportManager {
            return await withCheckedContinuation { continuation in
                wifi.send(command: command, timeoutMs: timeoutMs, fromBackground: fromBackground) { result in
                    continuation.resume(returning: result)
                }
            }
        }
        return await Task.detached(priority: .userInitiated) {
            transportBox.value.sendSync(command: command, timeoutMs: timeoutMs, fromBackground: fromBackground)
        }.value
    }

    private func runLoop(transportBox: SendableBox<ElmTransport>, initialCfg: BackgroundConfig, token: UInt64) async {
        let regId = initialCfg.activeRegulatorId
        if (regId != nil && !regId!.isEmpty) || !initialCfg.releaseCommands.isEmpty {
            await releaseRegulatorInBackground(transportBox: transportBox, cfg: initialCfg, idHex: regId, token: token)
        } else if busDirty {
            await restoreStandardBus(transportBox: transportBox, cfg: config, token: token)
        }

        var failures = 0
        var recoveryAttempts = 0
        var nextRecoveryAt = Date.distantPast
        let backoffSchedule: [TimeInterval] = [2.0, 5.0, 10.0, 15.0]

        while canContinue(token: token, transport: transportBox.value) {
            let liveCfg = config
            let pollCmd = liveCfg.resolvedPollCmd()
            let expectedHeader = liveCfg.resolvedExpectedHeader()
            let minHexLen = liveCfg.resolvedMinHexLen()

            let res = await sendAsync(transportBox: transportBox, command: pollCmd, timeoutMs: 1200, fromBackground: true)

            guard isSessionAlive(token: token) else { break }

            switch res {
            case .success(let value):
                if let cleanFrame = extractCleanFrameHex(value.response, expectedHeader: expectedHeader, minHexLen: minHexLen) {
                    if failures > 0 {
                        recordEvent(level: "sys", msg: "NATIVE_BG_RECOVERED after=\(failures)", token: token)
                    }
                    failures = 0
                    recoveryAttempts = 0
                    nextRecoveryAt = Date.distantPast
                    let ts = nowMs()
                    if initialCfg.tripId > 0 {
                        logStoreBox.value.appendFrame(timestampMs: ts, rttMs: value.rttMs, hex: cleanFrame)
                    } else {
                        lastMonitorFrame = BackgroundFrameSnapshot(timestampMs: ts, rttMs: value.rttMs, hex: cleanFrame)
                    }
                } else {
                    failures += 1
                    let snippet = sanitizeSnippet(value.response, maxLen: 32)
                    recordEvent(level: "warn", msg: "NATIVE_BG_BAD_FRAME #\(failures) len=\(value.response.count) raw=\(snippet)", token: token)
                    await handleFailure(
                        transportBox: transportBox,
                        &failures,
                        &recoveryAttempts,
                        &nextRecoveryAt,
                        backoffSchedule,
                        persistTrip: initialCfg.tripId > 0,
                        token: token
                    )
                }
            case .failure(let err):
                if let bleErr = err as? M73BleError, bleErr.isBgHandoff {
                    return
                }
                failures += 1
                recordEvent(level: "warn", msg: "NATIVE_BG_POLL_FAIL #\(failures) err=\(err.localizedDescription)", token: token)
                if !transportBox.value.isConnected {
                    recordEvent(level: "err", msg: "NATIVE_BG_BLE_DISCONNECTED", token: token)
                    return
                }
                await handleFailure(
                    transportBox: transportBox,
                    &failures,
                    &recoveryAttempts,
                    &nextRecoveryAt,
                    backoffSchedule,
                    persistTrip: initialCfg.tripId > 0,
                    token: token
                )
            }
        }
    }

    private func handleFailure(
        transportBox: SendableBox<ElmTransport>,
        _ failures: inout Int,
        _ recoveryAttempts: inout Int,
        _ nextRecoveryAt: inout Date,
        _ backoffSchedule: [TimeInterval],
        persistTrip: Bool,
        token: UInt64
    ) async {
        if failures >= 3 && Date() >= nextRecoveryAt && canContinue(token: token, transport: transportBox.value) {
            let backoffSec = backoffSchedule[min(recoveryAttempts, backoffSchedule.count - 1)]
            let recovered = await tryFastKlineReinit(
                transportBox: transportBox,
                attemptNumber: recoveryAttempts + 1,
                persistTrip: persistTrip,
                token: token
            )
            guard isSessionAlive(token: token) else { return }
            if recovered {
                recordEvent(level: "sys", msg: "NATIVE_BG_KLINE_REINIT_OK attempt=\(recoveryAttempts + 1)", token: token)
                failures = 0
                recoveryAttempts = 0
                nextRecoveryAt = Date.distantPast
                return
            } else {
                recoveryAttempts += 1
                nextRecoveryAt = Date().addingTimeInterval(backoffSec)
            }
        }

        guard canContinue(token: token, transport: transportBox.value) else { return }
        let sleepMs: Int = failures < 3 ? 120 : 500
        await sleepInterruptible(transportBox: transportBox, totalMs: sleepMs, token: token)
    }

    private func try4ByteReleaseFallback(
        transportBox: SendableBox<ElmTransport>,
        idUpper: String,
        token: UInt64
    ) async -> Bool {
        guard !idUpper.isEmpty, canContinue(token: token, transport: transportBox.value) else { return false }
        let hdrRes = await sendAsync(
            transportBox: transportBox,
            command: BackgroundConfig.defaultReleaseFallbackHeaderCommand(),
            timeoutMs: 800,
            fromBackground: true
        )
        guard isSessionAlive(token: token), isAtOk(hdrRes), canContinue(token: token, transport: transportBox.value) else {
            return false
        }
        let res4 = await sendAsync(
            transportBox: transportBox,
            command: BackgroundConfig.defaultReleaseFallbackCommand(idUpper: idUpper),
            timeoutMs: 1200,
            fromBackground: true
        )
        guard isSessionAlive(token: token) else { return false }
        if case .success(let val4) = res4 {
            let stripped4 = stripPending78(cleanHex(val4.response), serviceHex: "30")
            if stripped4.hasPrefix("70") || stripped4.contains("70\(idUpper)") {
                return true
            }
        }
        return false
    }

    private func releaseRegulatorInBackground(
        transportBox: SendableBox<ElmTransport>,
        cfg: BackgroundConfig,
        idHex: String?,
        token: UInt64
    ) async {
        guard canContinue(token: token, transport: transportBox.value) else { return }
        busDirty = true

        let idUpper = idHex?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() ?? ""
        var confirmedReleased = false

        if !cfg.releaseCommands.isEmpty {
            var sawEcuCmd = false
            var allAtOk = true
            for rawCmd in cfg.releaseCommands {
                guard canContinue(token: token, transport: transportBox.value) else { return }
                let cmd = idUpper.isEmpty ? rawCmd : rawCmd.replacingOccurrences(of: "{id}", with: idUpper)
                let isAt = isAtCommand(cmd)
                let timeoutMs = isAt ? 800 : 1200
                let res = await sendAsync(transportBox: transportBox, command: cmd, timeoutMs: timeoutMs, fromBackground: true)
                guard isSessionAlive(token: token) else { return }
                if isAt {
                    if !isAtOk(res) {
                        allAtOk = false
                        if compactUpper(cmd).hasPrefix("ATSH") {
                            break
                        }
                    }
                } else {
                    sawEcuCmd = true
                    if case .success(let val) = res {
                        if isPositiveReleaseResponse(cmd: cmd, rawResponse: val.response, idUpper: idUpper) {
                            confirmedReleased = true
                        } else if !confirmedReleased && !idUpper.isEmpty && cleanHex(cmd) == "30\(idUpper)00" {
                            let stripped = stripPending78(cleanHex(val.response), serviceHex: "30")
                            if stripped.hasPrefix("7F") || stripped.contains("7F30") {
                                if await try4ByteReleaseFallback(transportBox: transportBox, idUpper: idUpper, token: token) {
                                    confirmedReleased = true
                                }
                            }
                        }
                    }
                }
            }
            if !sawEcuCmd && allAtOk {
                confirmedReleased = true
            }
        } else if !idUpper.isEmpty {
            var headerReady = true
            for preCmd in BackgroundConfig.defaultReleasePreCommands() {
                guard canContinue(token: token, transport: transportBox.value) else { return }
                let isHeader = compactUpper(preCmd).hasPrefix("ATSH")
                let preTimeout = isHeader ? 800 : 500
                let preRes = await sendAsync(transportBox: transportBox, command: preCmd, timeoutMs: preTimeout, fromBackground: true)
                guard isSessionAlive(token: token) else { return }
                if isHeader && !isAtOk(preRes) {
                    headerReady = false
                    break
                }
            }
            guard canContinue(token: token, transport: transportBox.value) else { return }

            if headerReady {
                let primaryCmd = BackgroundConfig.defaultReleasePrimaryCommand(idUpper: idUpper)
                let res3 = await sendAsync(transportBox: transportBox, command: primaryCmd, timeoutMs: 1200, fromBackground: true)
                guard isSessionAlive(token: token) else { return }
                if case .success(let val) = res3 {
                    let stripped = stripPending78(cleanHex(val.response), serviceHex: "30")
                    if stripped.hasPrefix("70") || stripped.contains("70\(idUpper)") {
                        confirmedReleased = true
                    } else if stripped.hasPrefix("7F") || stripped.contains("7F30") {
                        if await try4ByteReleaseFallback(transportBox: transportBox, idUpper: idUpper, token: token) {
                            confirmedReleased = true
                        }
                    }
                }
            }
        }

        guard isSessionAlive(token: token) else { return }

        let logId = idUpper.isEmpty ? "custom" : idUpper
        if confirmedReleased {
            if !idUpper.isEmpty {
                releasedRegulatorId = idUpper
            }
            recordEvent(level: "info", msg: "NATIVE_BG_REG_RELEASED id=\(logId)", token: token)
        } else {
            recordEvent(level: "warn", msg: "NATIVE_BG_REG_RELEASE_UNCONFIRMED id=\(logId)", token: token)
        }
        await restoreStandardBus(transportBox: transportBox, cfg: config, token: token)
    }

    private func restoreStandardBus(
        transportBox: SendableBox<ElmTransport>,
        cfg: BackgroundConfig,
        token: UInt64
    ) async {
        let cmds = cfg.resolvedRestoreBusCommands()
        if cmds.isEmpty {
            if isSessionAlive(token: token) {
                busDirty = false
            }
            return
        }
        var allOk = true
        for cmd in cmds {
            guard canContinue(token: token, transport: transportBox.value) else { return }
            let isAt = isAtCommand(cmd)
            let timeoutMs = compactUpper(cmd).hasPrefix("ATSH") ? 800 : (isAt ? 500 : 1200)
            let res = await sendAsync(transportBox: transportBox, command: cmd, timeoutMs: timeoutMs, fromBackground: true)
            guard isSessionAlive(token: token) else { return }
            let ok: Bool
            if isAt {
                ok = isAtOk(res)
            } else if case .success = res {
                ok = true
            } else {
                ok = false
            }
            if !ok {
                allOk = false
            }
        }
        if allOk && isSessionAlive(token: token) {
            busDirty = false
        }
    }

    private func tryFastKlineReinit(
        transportBox: SendableBox<ElmTransport>,
        attemptNumber: Int,
        persistTrip: Bool,
        token: UInt64
    ) async -> Bool {
        guard canContinue(token: token, transport: transportBox.value) else { return false }
        if transportBox.value.consecutiveZeroRxTimeouts >= 3 {
            recordEvent(level: "warn", msg: "NATIVE_BG_SKIP_REINIT_BLE_SILENT zeroRx=\(transportBox.value.consecutiveZeroRxTimeouts)", token: token)
            return false
        }
        busDirty = true

        let cfg = config
        let reinitOk: Bool
        if !cfg.reinitCommands.isEmpty {
            reinitOk = await runCustomReinitSequence(
                transportBox: transportBox,
                attemptNumber: attemptNumber,
                commands: cfg.reinitCommands,
                token: token
            )
        } else {
            reinitOk = await runDefaultM73ReinitSequence(
                transportBox: transportBox,
                attemptNumber: attemptNumber,
                cfg: cfg,
                token: token
            )
        }
        guard reinitOk, canContinue(token: token, transport: transportBox.value) else {
            return false
        }

        // Контрольный кадр: подтверждаем живой ответ ЭБУ до сброса backoff
        let verifyCfg = config
        let verifyCmd = verifyCfg.resolvedPollCmd()
        let verifyHeader = verifyCfg.resolvedExpectedHeader()
        let verifyMinHexLen = verifyCfg.resolvedMinHexLen()
        let verifyRes = await sendAsync(transportBox: transportBox, command: verifyCmd, timeoutMs: 1200, fromBackground: true)
        guard isSessionAlive(token: token) else { return false }
        switch verifyRes {
        case .success(let val):
            if let cleanFrame = extractCleanFrameHex(val.response, expectedHeader: verifyHeader, minHexLen: verifyMinHexLen) {
                let ts = nowMs()
                if persistTrip {
                    logStoreBox.value.appendFrame(timestampMs: ts, rttMs: val.rttMs, hex: cleanFrame)
                } else {
                    lastMonitorFrame = BackgroundFrameSnapshot(timestampMs: ts, rttMs: val.rttMs, hex: cleanFrame)
                }
                return true
            } else {
                let snippet = sanitizeSnippet(val.response, maxLen: 32)
                recordEvent(level: "warn", msg: "NATIVE_BG_REINIT_VERIFY_FAIL attempt=\(attemptNumber) len=\(val.response.count) raw=\(snippet)", token: token)
                return false
            }
        case .failure(let err):
            if let bleErr = err as? M73BleError, bleErr.isBgHandoff {
                return false
            }
            recordEvent(level: "warn", msg: "NATIVE_BG_REINIT_VERIFY_FAIL attempt=\(attemptNumber) err=\(err.localizedDescription)", token: token)
            return false
        }
    }

    private func runCustomReinitSequence(
        transportBox: SendableBox<ElmTransport>,
        attemptNumber: Int,
        commands: [String],
        token: UInt64
    ) async -> Bool {
        recordEvent(level: "info", msg: "NATIVE_BG_REINIT attempt=\(attemptNumber) cmds=\(commands.count)", token: token)
        var allOk = true
        for cmd in commands {
            if !canContinue(token: token, transport: transportBox.value) || transportBox.value.consecutiveZeroRxTimeouts >= 3 {
                return false
            }
            let compact = compactUpper(cmd)
            let isFastInit = (compact == "ATFI" || compact == "ATSI" || compact == "81")
            let isReset = (compact == "ATZ" || compact == "ATWS")
            let isAt = isAtCommand(cmd)
            let timeoutMs: Int
            if isFastInit || isReset {
                timeoutMs = 2200
            } else if isAt {
                timeoutMs = 800
            } else {
                timeoutMs = 1500
            }
            let r = await sendAsync(transportBox: transportBox, command: cmd, timeoutMs: timeoutMs, fromBackground: true)
            guard isSessionAlive(token: token) else { return false }
            if isFastInit {
                if case .success(let val) = r, isFastInitOk(val.response) {
                    continue
                }
                await restoreStandardBus(transportBox: transportBox, cfg: config, token: token)
                return false
            } else if isReset {
                if case .success(let val) = r, !val.response.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    continue
                }
                allOk = false
            } else if isAt {
                if !isAtOk(r) {
                    allOk = false
                }
            } else {
                if case .failure = r {
                    allOk = false
                }
            }
        }
        if allOk && isSessionAlive(token: token) {
            busDirty = false
        }
        return allOk
    }

    private func runDefaultM73ReinitSequence(
        transportBox: SendableBox<ElmTransport>,
        attemptNumber: Int,
        cfg: BackgroundConfig,
        token: UInt64
    ) async -> Bool {
        recordEvent(level: "info", msg: "NATIVE_BG_ATFI attempt=\(attemptNumber)", token: token)

        for cmd in BackgroundConfig.defaultReinitPreCommands() {
            if !canContinue(token: token, transport: transportBox.value) || transportBox.value.consecutiveZeroRxTimeouts >= 3 { return false }
            _ = await sendAsync(transportBox: transportBox, command: cmd, timeoutMs: 500, fromBackground: true)
            if !isSessionAlive(token: token) || transportBox.value.consecutiveZeroRxTimeouts >= 3 { return false }
        }
        await sleepInterruptible(transportBox: transportBox, totalMs: 220, token: token)
        guard canContinue(token: token, transport: transportBox.value), transportBox.value.consecutiveZeroRxTimeouts < 3 else {
            return false
        }

        var fiOk = false
        for fiTry in 1...2 {
            if !canContinue(token: token, transport: transportBox.value) || transportBox.value.consecutiveZeroRxTimeouts >= 3 { break }
            let resp = await sendAsync(
                transportBox: transportBox,
                command: BackgroundConfig.defaultReinitFastInitCmd,
                timeoutMs: 2200,
                fromBackground: true
            )
            guard isSessionAlive(token: token) else { return false }
            if case .success(let val) = resp, isFastInitOk(val.response) {
                fiOk = true
                break
            }
            if fiTry == 1 && canContinue(token: token, transport: transportBox.value) && transportBox.value.consecutiveZeroRxTimeouts < 3 {
                for retryCmd in BackgroundConfig.defaultReinitRetryCommands() {
                    if !canContinue(token: token, transport: transportBox.value) || transportBox.value.consecutiveZeroRxTimeouts >= 3 { break }
                    _ = await sendAsync(transportBox: transportBox, command: retryCmd, timeoutMs: 500, fromBackground: true)
                    guard isSessionAlive(token: token) else { return false }
                }
                await sleepInterruptible(transportBox: transportBox, totalMs: 300, token: token)
                guard isSessionAlive(token: token) else { return false }
            }
        }

        guard fiOk else {
            await restoreStandardBus(transportBox: transportBox, cfg: config, token: token)
            return false
        }

        let coreCmds = BackgroundConfig.defaultReinitPostCommands(useStableSuffixTiming: cfg.useStableSuffixTiming)
        var allOk = true
        for cmd in coreCmds {
            if !canContinue(token: token, transport: transportBox.value) || transportBox.value.consecutiveZeroRxTimeouts >= 3 { return false }
            let r = await sendAsync(transportBox: transportBox, command: cmd, timeoutMs: 800, fromBackground: true)
            guard isSessionAlive(token: token) else { return false }
            if !isAtOk(r) {
                allOk = false
            }
        }
        if allOk && isSessionAlive(token: token) {
            busDirty = false
        }
        return allOk
    }

    private func sanitizeSnippet(_ raw: String, maxLen: Int = 32) -> String {
        var out = ""
        out.reserveCapacity(min(raw.count, maxLen + 4))
        var prevSpace = true
        for ch in raw {
            let isWs = ch == " " || ch == "\t" || ch == "\r" || ch == "\n"
            if isWs {
                if !prevSpace {
                    out.append(" ")
                    prevSpace = true
                }
            } else {
                out.append(ch)
                prevSpace = false
            }
            if out.count > maxLen + 1 { break }
        }
        let compact = out.trimmingCharacters(in: .whitespacesAndNewlines)
        if compact.isEmpty { return "<empty>" }
        if compact.count <= maxLen { return compact }
        return String(compact.prefix(maxLen)) + "..."
    }

    private func recordEvent(level: String, msg: String, token: UInt64) {
        guard isSessionAlive(token: token) else { return }
        let ts = nowMs()
        if sessionFileName == nil {
            inMemoryEvents.append(BackgroundEventSnapshot(timestampMs: ts, level: level, message: msg))
            if inMemoryEvents.count > 200 {
                inMemoryEvents.removeFirst(inMemoryEvents.count - 200)
            }
        } else {
            logStoreBox.value.appendEvent(timestampMs: ts, level: level, msg: msg)
        }
    }

    private func sleepInterruptible(transportBox: SendableBox<ElmTransport>, totalMs: Int, token: UInt64) async {
        var remaining = totalMs
        while remaining > 0 && canContinue(token: token, transport: transportBox.value) {
            let step = min(50, remaining)
            do {
                try await Task.sleep(nanoseconds: UInt64(step) * 1_000_000)
            } catch {
                return
            }
            remaining -= step
        }
    }

    private func stripPending78(_ hex: String, serviceHex: String) -> String {
        let prefix = "7F\(serviceHex.uppercased())78"
        var out = hex
        while out.hasPrefix(prefix) {
            out = String(out.dropFirst(prefix.count))
        }
        return out
    }

    private func isAtCommand(_ cmd: String) -> Bool {
        return cmd.trimmingCharacters(in: .whitespacesAndNewlines).uppercased().hasPrefix("AT")
    }

    private func isPositiveReleaseResponse(cmd: String, rawResponse: String?, idUpper: String) -> Bool {
        guard let raw = rawResponse, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return false }
        let cmdHex = cleanHex(cmd)
        guard cmdHex.count >= 2 else { return false }
        let svcHex = String(cmdHex.prefix(2))
        guard let svcByte = Int(svcHex, radix: 16) else { return false }
        let posHex = String(format: "%02X", (svcByte + 0x40) & 0xFF)
        let stripped = stripPending78(cleanHex(raw), serviceHex: svcHex)
        if stripped.hasPrefix("7F") { return false }
        if stripped.hasPrefix(posHex) { return true }
        return !idUpper.isEmpty && stripped.contains("\(posHex)\(idUpper)")
    }

    /// Извлекает строго непрерывный hex-кадр начиная с expectedHeader, останавливаясь на первом не-hex символе,
    /// чтобы буквы A-F из текстовых ошибок адаптера (DATA ERROR / STOPPED / SEARCHING...) не вклеивались в полезную нагрузку.
    /// Однопроходный UTF-8 разбор без аллокации NSRegularExpression на каждом кадре.
    private func extractCleanFrameHex(_ raw: String, expectedHeader: String, minHexLen: Int) -> String? {
        let headerBytes = Array(expectedHeader.uppercased().utf8)
        guard !headerBytes.isEmpty else { return nil }
        var clean: [UInt8] = []
        clean.reserveCapacity(raw.utf8.count)
        for b in raw.utf8 {
            if b == 0x20 || b == 0x09 || b == 0x0A || b == 0x0D || b == 0x3E {
                continue
            }
            if b >= 0x61 && b <= 0x66 {
                clean.append(b - 32)
            } else {
                clean.append(b)
            }
        }
        guard clean.count >= minHexLen else { return nil }
        let hLen = headerBytes.count
        let maxStart = clean.count - minHexLen
        var startIdx = -1
        var i = 0
        while i <= maxStart {
            var match = true
            for j in 0..<hLen {
                if clean[i + j] != headerBytes[j] {
                    match = false
                    break
                }
            }
            if match {
                startIdx = i
                break
            }
            i += 1
        }
        guard startIdx != -1 else { return nil }
        var outBytes: [UInt8] = []
        outBytes.reserveCapacity(minHexLen + 16)
        var k = startIdx
        while k < clean.count {
            let b = clean[k]
            if (b >= 0x30 && b <= 0x39) || (b >= 0x41 && b <= 0x46) {
                outBytes.append(b)
                k += 1
            } else {
                break
            }
        }
        guard outBytes.count >= minHexLen else { return nil }
        return String(decoding: outBytes, as: UTF8.self)
    }

    private func compactUpper(_ raw: String) -> String {
        return String(raw.unicodeScalars.filter { !CharacterSet.whitespacesAndNewlines.contains($0) }).uppercased()
    }

    private func isAtOk(_ res: ElmCommandResult) -> Bool {
        guard case .success(let val) = res else { return false }
        let clean = compactUpper(val.response)
        return clean.contains("OK") && !clean.contains("ERROR") && !clean.contains("?")
    }

    private func isFastInitOk(_ raw: String) -> Bool {
        let clean = compactUpper(raw)
        if clean.isEmpty { return false }
        if clean.contains("ERROR") || clean.contains("NODATA") || clean.contains("UNABLE") ||
           clean.contains("FAILED") || clean.contains("?") || clean.contains("CANBUS") ||
           clean.contains("BUSBUSY") || clean.contains("FBERROR") || clean.contains("DATAERROR") ||
           clean.contains("STOPPED") {
            return false
        }
        return clean.contains("BUSINIT:OK") || clean.contains("BUSINITOK") || clean.contains("C1") || clean.contains("8110F1") || clean.contains("OK")
    }

    private func cleanHex(_ raw: String) -> String {
        return raw.uppercased().filter { ($0 >= "0" && $0 <= "9") || ($0 >= "A" && $0 <= "F") }
    }

    private func nowMs() -> Int64 {
        return Int64(Date().timeIntervalSince1970 * 1000.0)
    }

    private func beginBackgroundTaskIfNeeded(for token: UInt64) async {
        let keeper: BackgroundTaskKeeper
        if let existing = bgTaskKeeper {
            keeper = existing
        } else {
            let created = await MainActor.run { BackgroundTaskKeeper() }
            if let existing = bgTaskKeeper {
                keeper = existing
            } else {
                bgTaskKeeper = created
                keeper = created
            }
        }
        await keeper.begin(for: token)
    }

    private func endBackgroundTaskIfNeeded(for token: UInt64) async {
        guard let keeper = bgTaskKeeper else { return }
        await keeper.end(for: token)
    }
}
