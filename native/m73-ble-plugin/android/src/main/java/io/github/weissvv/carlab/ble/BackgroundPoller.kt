package io.github.weissvv.carlab.ble

import android.content.Context
import android.os.SystemClock
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import java.nio.charset.StandardCharsets
import java.util.Locale
import kotlinx.coroutines.CoroutineName
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

data class BackgroundConfig(
    val armed: Boolean = false,
    val pollCmd: String = DEFAULT_POLL_CMD,
    val expectedHeader: String = DEFAULT_EXPECTED_HEADER,
    val minHexLen: Int = DEFAULT_MIN_HEX_LEN,
    val activeRegulatorId: String? = null,
    val tripId: Long = 0L,
    val tripStartedAt: Long = 0L,
    val audioKeepAlive: Boolean = true,
    val useStableSuffixTiming: Boolean = false,
    val releaseCommands: List<String> = emptyList(),
    val reinitCommands: List<String> = emptyList(),
    val restoreBusCommands: List<String> = emptyList()
) {
    companion object {
        const val DEFAULT_POLL_CMD = "21011"
        const val DEFAULT_EXPECTED_HEADER = "6101"
        const val DEFAULT_MIN_HEX_LEN = 148
        const val DEFAULT_REINIT_FAST_INIT_CMD = "ATFI"

        fun defaultRestoreBusCommands(useStableSuffixTiming: Boolean): List<String> {
            val atCmd = if (useStableSuffixTiming) "AT AT 0" else "AT AT 2"
            val stCmd = if (useStableSuffixTiming) "AT ST 19" else "AT ST 10"
            return listOf("AT SH 81 10 F1", atCmd, stCmd)
        }

        fun defaultReleasePreCommands(): List<String> = listOf(
            "AT AT 0",
            "AT ST 40",
            "AT SH 83 10 F1"
        )

        fun defaultReleasePrimaryCommand(idUpper: String): String = "30${idUpper}00"

        fun defaultReleaseFallbackHeaderCommand(): String = "AT SH 84 10 F1"

        fun defaultReleaseFallbackCommand(idUpper: String): String = "30${idUpper}0000"

        fun defaultReinitPreCommands(): List<String> = listOf(
            "AT AT 0",
            "AT ST 40",
            "AT SH 81 10 F1"
        )

        fun defaultReinitRetryCommands(): List<String> = listOf(
            "AT SP 5",
            "AT IIA 10",
            "AT SH 81 10 F1"
        )

        fun defaultReinitPostCommands(useStableSuffixTiming: Boolean): List<String> {
            val atCmd = if (useStableSuffixTiming) "AT AT 0" else "AT AT 2"
            val stCmd = if (useStableSuffixTiming) "AT ST 19" else "AT ST 10"
            return listOf("AT E0", "AT L0", "AT AL", atCmd, "AT S0", "AT SW 00", stCmd, "AT H0", "AT SH 81 10 F1")
        }
    }

    fun resolvedPollCmd(): String = pollCmd.trim().ifEmpty { DEFAULT_POLL_CMD }

    fun resolvedExpectedHeader(): String = expectedHeader.trim().uppercase(Locale.US).ifEmpty { DEFAULT_EXPECTED_HEADER }

    fun resolvedMinHexLen(): Int {
        val header = resolvedExpectedHeader()
        val base = if (minHexLen > 0) minHexLen else DEFAULT_MIN_HEX_LEN
        return maxOf(base, header.length)
    }

    fun resolvedRestoreBusCommands(): List<String> =
        restoreBusCommands.ifEmpty { defaultRestoreBusCommands(useStableSuffixTiming) }
}

class BackgroundPoller(
    private val context: Context,
    initialTransport: ElmTransport,
    private val logStore: BackgroundLogStore,
    initialTransportKind: String = "ble"
) {
    private val pollerScope = CoroutineScope(SupervisorJob() + Dispatchers.IO + CoroutineName("M73BgPoller"))
    private val runMutex = Mutex()
    private val stateLock = Any()

    private var activeTransport: ElmTransport = initialTransport
    private var activeTransportKind: String = normalizeTransportKind(initialTransportKind)
    private var sessionTransport: ElmTransport? = null
    private var transportSwitchInProgress = false

    private var config = BackgroundConfig()
    private var running = false
    private var stopRequested = false
    private var isShutDown = false
    private var sessionToken = 0L
    private var releasedRegulatorId: String? = null
    private var busDirty = false
    private var sessionFileName: String? = null
    private var lastMonitorFrame: BackgroundFrameRecord? = null
    private val inMemoryEvents = ArrayList<BackgroundEventRecord>()
    private var activeJob: Job? = null

    private fun normalizeTransportKind(kind: String): String = when (kind) {
        "spp", "wifi" -> kind
        else -> "ble"
    }

    suspend fun setActiveTransport(transport: ElmTransport, transportKind: String) = withContext(Dispatchers.IO) {
        val cleanKind = normalizeTransportKind(transportKind)
        val needsStop: Boolean
        val previousTransport: ElmTransport
        var shouldStopFgs = false
        synchronized(stateLock) {
            if (activeTransport === transport && activeTransportKind == cleanKind) {
                return@withContext
            }
            transportSwitchInProgress = true
            needsStop = running || sessionTransport != null
            previousTransport = activeTransport
            if (!needsStop) {
                activeTransport = transport
                activeTransportKind = cleanKind
                busDirty = false
                transportSwitchInProgress = false
                shouldStopFgs = !(config.armed && activeTransport.isConnected)
            }
        }
        if (needsStop) {
            try {
                stopWithoutCollect()
            } finally {
                synchronized(stateLock) {
                    activeTransport = transport
                    activeTransportKind = cleanKind
                    busDirty = false
                    transportSwitchInProgress = false
                    shouldStopFgs = !(config.armed && activeTransport.isConnected)
                }
            }
        } else {
            previousTransport.setBackgroundSessionActive(false)
        }
        if (shouldStopFgs) {
            M73ForegroundService.stop(context)
        }
    }

    fun configure(newConfig: BackgroundConfig) {
        synchronized(stateLock) {
            config = newConfig
        }
    }

    val isRunning: Boolean
        get() = synchronized(stateLock) { running }

    fun startIfArmed(reason: String) {
        val cfg: BackgroundConfig
        val myToken: Long
        val boundTransport: ElmTransport
        val boundTransportKind: String
        val job: Job

        synchronized(stateLock) {
            if (isShutDown || !pollerScope.isActive || transportSwitchInProgress || !config.armed || running || !activeTransport.isConnected) {
                return
            }
            running = true
            stopRequested = false
            sessionToken += 1L
            myToken = sessionToken
            boundTransport = activeTransport
            boundTransportKind = activeTransportKind
            sessionTransport = boundTransport
            releasedRegulatorId = null
            lastMonitorFrame = null
            inMemoryEvents.clear()
            cfg = config.copy()

            val persistTrip = cfg.tripId > 0L
            val resolvedCmd = cfg.resolvedPollCmd()

            // Все блокирующие переходы (interruptForegroundPendingForBackground, openOrAppendSession, runLoop)
            // выполняются последовательно под runMutex на Dispatchers.IO без блокировки Main Thread и без гонки с stopAndCollect()
            job = pollerScope.launch(start = CoroutineStart.LAZY) {
                try {
                    runMutex.withLock {
                        if (!currentCoroutineContext().isActive || shouldStop() || !isCurrentToken(myToken) || !boundTransport.isConnected) {
                            return@withLock
                        }
                        boundTransport.interruptForegroundPendingForBackground(needsDrainDelay = true)
                        if (!currentCoroutineContext().isActive || shouldStop() || !isCurrentToken(myToken) || !boundTransport.isConnected) {
                            boundTransport.setBackgroundSessionActive(false)
                            return@withLock
                        }

                        if (persistTrip) {
                            val openedFile = logStore.openOrAppendSession(cfg.tripId, cfg.tripStartedAt, resolvedCmd)
                            var shouldCloseOrphan = false
                            synchronized(stateLock) {
                                if (myToken == sessionToken && !stopRequested) {
                                    sessionFileName = openedFile
                                } else {
                                    shouldCloseOrphan = true
                                }
                            }
                            if (shouldCloseOrphan) {
                                logStore.closeActiveSession()
                                return@withLock
                            }
                        } else {
                            synchronized(stateLock) {
                                if (myToken == sessionToken) {
                                    sessionFileName = null
                                }
                            }
                        }

                        recordEvent(
                            level = "sys",
                            msg = "NATIVE_BG_POLL_START reason=$reason transport=$boundTransportKind cmd=$resolvedCmd tripId=${cfg.tripId} persist=${if (persistTrip) 1 else 0} fgs=(${M73ForegroundService.statusSummary()}) reg=${cfg.activeRegulatorId ?: "none"}"
                        )

                        runLoop(boundTransport, cfg, myToken)
                    }
                } finally {
                    var isCurrentSession = false
                    var keepServiceAlive = false
                    synchronized(stateLock) {
                        if (myToken == sessionToken) {
                            running = false
                            activeJob = null
                            sessionTransport = null
                            isCurrentSession = true
                            keepServiceAlive = config.armed && activeTransport.isConnected
                        }
                    }
                    if (isCurrentSession) {
                        boundTransport.setBackgroundSessionActive(false)
                        if (!keepServiceAlive) {
                            M73ForegroundService.stop(context)
                        }
                    }
                }
            }
            activeJob = job
        }

        val persistTrip = cfg.tripId > 0L
        M73ForegroundService.start(
            context,
            persistTrip,
            boundTransportKind,
            allowBackgroundStart = (reason != "app_background")
        )

        if (!job.start() && job.isCancelled) {
            var shouldStopFgs = false
            synchronized(stateLock) {
                if (myToken == sessionToken) {
                    running = false
                    activeJob = null
                    sessionTransport = null
                }
                shouldStopFgs = !(config.armed && activeTransport.isConnected)
            }
            if (shouldStopFgs) {
                M73ForegroundService.stop(context)
            }
        }
    }

    suspend fun stopWithoutCollect(waitMs: Long = 2500L) = withContext(Dispatchers.IO) {
        val wasRunning: Boolean
        val stoppedToken: Long
        val job: Job?
        val targetTransport: ElmTransport
        synchronized(stateLock) {
            wasRunning = running
            stopRequested = true
            stoppedToken = sessionToken
            job = activeJob
            targetTransport = sessionTransport ?: activeTransport
        }

        targetTransport.interruptBackgroundPendingForForeground()
        job?.cancel()

        if (wasRunning && job != null && waitMs > 0L) {
            withTimeoutOrNull(waitMs) {
                job.join()
            }
        }

        val isStillSameSession: Boolean
        synchronized(stateLock) {
            isStillSameSession = (sessionToken == stoppedToken)
            if (isStillSameSession) {
                sessionToken += 1L
                running = false
                activeJob = null
                sessionTransport = null
                releasedRegulatorId = null
                busDirty = false
                sessionFileName = null
                lastMonitorFrame = null
                inMemoryEvents.clear()
            }
        }

        if (isStillSameSession) {
            targetTransport.setBackgroundSessionActive(false)
            logStore.closeActiveSession()
            val keepServiceAlive = synchronized(stateLock) { config.armed && activeTransport.isConnected }
            if (!keepServiceAlive) {
                M73ForegroundService.stop(context)
            }
        }
    }

    suspend fun shutdown() {
        synchronized(stateLock) {
            isShutDown = true
        }
        try {
            stopWithoutCollect(waitMs = 400L)
        } finally {
            pollerScope.cancel()
        }
    }

    suspend fun stopAndCollect(): JSObject = withContext(Dispatchers.IO) {
        val wasRunning: Boolean
        val stoppedToken: Long
        val job: Job?
        val targetTransport: ElmTransport
        synchronized(stateLock) {
            wasRunning = running
            stopRequested = true
            stoppedToken = sessionToken
            job = activeJob
            targetTransport = sessionTransport ?: activeTransport
        }

        targetTransport.interruptBackgroundPendingForForeground()
        job?.cancel()

        if (wasRunning && job != null) {
            withTimeoutOrNull(2500L) {
                job.join()
            }
        }

        val isStillSameSession: Boolean
        val fallbackFile: String?
        val relReg: String?
        val dirty: Boolean
        val monitorFrame: BackgroundFrameRecord?
        val memEvents: List<BackgroundEventRecord>
        val fallbackPollCmd: String
        synchronized(stateLock) {
            isStillSameSession = (sessionToken == stoppedToken)
            fallbackFile = if (isStillSameSession) sessionFileName else null
            relReg = if (isStillSameSession) releasedRegulatorId else null
            dirty = if (isStillSameSession) busDirty else false
            monitorFrame = if (isStillSameSession) lastMonitorFrame else null
            memEvents = if (isStillSameSession) ArrayList(inMemoryEvents) else emptyList()
            fallbackPollCmd = config.resolvedPollCmd()
            if (isStillSameSession) {
                sessionToken += 1L
                running = false
                activeJob = null
                sessionTransport = null
                releasedRegulatorId = null
                busDirty = false
                sessionFileName = null
                lastMonitorFrame = null
                inMemoryEvents.clear()
            }
        }

        var closedName = fallbackFile
        if (isStillSameSession) {
            targetTransport.setBackgroundSessionActive(false)
            closedName = logStore.closeActiveSession() ?: fallbackFile
            val keepServiceAlive = synchronized(stateLock) { config.armed && activeTransport.isConnected }
            if (!keepServiceAlive) {
                M73ForegroundService.stop(context)
            }
        }
        val payload = if (!closedName.isNullOrEmpty()) logStore.readSession(closedName) else null

        val framesArr = JSArray()
        when {
            payload != null -> payload.frames.forEach { framesArr.put(it.toJSObject()) }
            monitorFrame != null -> framesArr.put(monitorFrame.toJSObject())
        }

        val eventsArr = JSArray()
        if (payload != null && payload.events.isNotEmpty()) {
            payload.events.forEach { eventsArr.put(it.toJSObject()) }
        } else {
            memEvents.forEach { eventsArr.put(it.toJSObject()) }
        }

        val connectedNow = synchronized(stateLock) { activeTransport.isConnected }

        JSObject().apply {
            put("sessionFile", closedName ?: "")
            put("tripId", (payload?.tripId ?: 0L).toDouble())
            put("tripStartedAt", (payload?.tripStartedAt ?: 0L).toDouble())
            put("pollCmd", payload?.pollCmd ?: fallbackPollCmd)
            put("frames", framesArr)
            put("events", eventsArr)
            put("releasedRegulatorId", relReg ?: "")
            put("busDirty", dirty)
            put("bleConnected", connectedNow)
        }
    }

    private fun isCurrentToken(token: Long): Boolean = synchronized(stateLock) { token == sessionToken }

    private suspend fun canContinue(token: Long, transport: ElmTransport): Boolean =
        currentCoroutineContext().isActive && !shouldStop() && isCurrentToken(token) && transport.isConnected

    private suspend fun runLoop(transport: ElmTransport, initialCfg: BackgroundConfig, token: Long) {
        val regId = initialCfg.activeRegulatorId
        if (!regId.isNullOrEmpty() || initialCfg.releaseCommands.isNotEmpty()) {
            releaseRegulatorInBackground(transport, initialCfg, regId, token)
        } else {
            val dirty = synchronized(stateLock) { busDirty }
            if (dirty) {
                restoreStandardBus(transport, currentConfig(), token)
            }
        }

        var failures = 0
        var recoveryAttempts = 0
        var nextRecoveryAtMs = 0L
        val backoffScheduleMs = longArrayOf(2000L, 5000L, 10000L, 15000L)

        while (currentCoroutineContext().isActive && !shouldStop() && isCurrentToken(token) && transport.isConnected) {
            val liveCfg = currentConfig()
            val pollCmd = liveCfg.resolvedPollCmd()
            val expectedHeader = liveCfg.resolvedExpectedHeader()
            val minHexLen = liveCfg.resolvedMinHexLen()

            val res = transport.sendSync(pollCmd, timeoutMs = 1200, fromBackground = true)
            if (!currentCoroutineContext().isActive || shouldStop() || !isCurrentToken(token)) break

            res.fold(
                onSuccess = { value ->
                    val cleanFrame = extractCleanFrameHex(
                        value.response,
                        expectedHeader = expectedHeader,
                        minHexLen = minHexLen
                    )
                    if (cleanFrame != null) {
                        if (failures > 0) {
                            recordEvent("sys", "NATIVE_BG_RECOVERED after=$failures")
                        }
                        failures = 0
                        recoveryAttempts = 0
                        nextRecoveryAtMs = 0L
                        val ts = System.currentTimeMillis()
                        if (initialCfg.tripId > 0L) {
                            logStore.appendFrame(ts, value.rttMs, cleanFrame)
                        } else {
                            synchronized(stateLock) {
                                lastMonitorFrame = BackgroundFrameRecord(ts, value.rttMs, cleanFrame)
                            }
                        }
                    } else {
                        failures += 1
                        val snippet = sanitizeSnippet(value.response, maxLen = 32)
                        recordEvent("warn", "NATIVE_BG_BAD_FRAME #$failures len=${value.response.length} raw=$snippet")
                        val resState = handleFailure(
                            transport,
                            failures,
                            recoveryAttempts,
                            nextRecoveryAtMs,
                            backoffScheduleMs,
                            persistTrip = initialCfg.tripId > 0L,
                            token = token
                        )
                        failures = resState.failures
                        recoveryAttempts = resState.recoveryAttempts
                        nextRecoveryAtMs = resState.nextRecoveryAtMs
                    }
                },
                onFailure = { err ->
                    if ((err as? M73BleError)?.isBgHandoff == true) {
                        return
                    }
                    failures += 1
                    recordEvent("warn", "NATIVE_BG_POLL_FAIL #$failures err=${err.message ?: "error"}")
                    if (!transport.isConnected) {
                        recordEvent("err", "NATIVE_BG_BLE_DISCONNECTED")
                        return
                    }
                    val resState = handleFailure(
                        transport,
                        failures,
                        recoveryAttempts,
                        nextRecoveryAtMs,
                        backoffScheduleMs,
                        persistTrip = initialCfg.tripId > 0L,
                        token = token
                    )
                    failures = resState.failures
                    recoveryAttempts = resState.recoveryAttempts
                    nextRecoveryAtMs = resState.nextRecoveryAtMs
                }
            )
        }
    }

    private data class FailureState(
        val failures: Int,
        val recoveryAttempts: Int,
        val nextRecoveryAtMs: Long
    )

    private suspend fun handleFailure(
        transport: ElmTransport,
        failures: Int,
        recoveryAttempts: Int,
        nextRecoveryAtMs: Long,
        backoffScheduleMs: LongArray,
        persistTrip: Boolean,
        token: Long
    ): FailureState {
        var f = failures
        var attempts = recoveryAttempts
        var nextAt = nextRecoveryAtMs
        val now = SystemClock.elapsedRealtime()

        if (f >= 3 && now >= nextAt && canContinue(token, transport)) {
            val backoffMs = backoffScheduleMs[minOf(attempts, backoffScheduleMs.size - 1)]
            val recovered = tryFastKlineReinit(transport, attempts + 1, persistTrip, token)
            if (recovered) {
                recordEvent("sys", "NATIVE_BG_KLINE_REINIT_OK attempt=${attempts + 1}")
                return FailureState(0, 0, 0L)
            } else {
                attempts += 1
                nextAt = SystemClock.elapsedRealtime() + backoffMs
            }
        }

        val delayMs = if (f < 3) 120L else 500L
        delayInterruptible(transport, delayMs)
        return FailureState(f, attempts, nextAt)
    }

    private suspend fun releaseRegulatorInBackground(
        transport: ElmTransport,
        cfg: BackgroundConfig,
        idHex: String?,
        token: Long
    ) {
        synchronized(stateLock) { busDirty = true }

        val idUpper = idHex?.trim()?.uppercase(Locale.US).orEmpty()
        var confirmedReleased = false

        suspend fun try4ByteReleaseFallback(): Boolean {
            if (idUpper.isEmpty() || !canContinue(token, transport)) return false
            val hdrRes = transport.sendSync(BackgroundConfig.defaultReleaseFallbackHeaderCommand(), 800, true)
            if (!isAtOk(hdrRes) || !canContinue(token, transport)) return false
            val res4 = transport.sendSync(BackgroundConfig.defaultReleaseFallbackCommand(idUpper), 1200, true)
            val val4 = res4.getOrNull() ?: return false
            val stripped4 = stripPending78(cleanHex(val4.response), "30")
            return stripped4.startsWith("70") || stripped4.contains("70$idUpper")
        }

        if (cfg.releaseCommands.isNotEmpty()) {
            var sawEcuCmd = false
            var allAtOk = true
            for (rawCmd in cfg.releaseCommands) {
                if (!canContinue(token, transport)) return
                val cmd = if (idUpper.isNotEmpty()) rawCmd.replace("{id}", idUpper) else rawCmd
                val isAt = isAtCommand(cmd)
                val compactCmd = cmd.filterNot { it.isWhitespace() }.uppercase(Locale.US)
                val timeoutMs = if (isAt) 800 else 1200
                val res = transport.sendSync(cmd, timeoutMs, true)
                if (isAt) {
                    if (!isAtOk(res)) {
                        allAtOk = false
                        if (compactCmd.startsWith("ATSH")) {
                            break
                        }
                    }
                } else {
                    sawEcuCmd = true
                    val respText = res.getOrNull()?.response
                    if (isPositiveReleaseResponse(cmd, respText, idUpper)) {
                        confirmedReleased = true
                    } else if (!confirmedReleased && idUpper.isNotEmpty() && cleanHex(cmd) == "30${idUpper}00" && respText != null) {
                        val stripped = stripPending78(cleanHex(respText), "30")
                        if (stripped.startsWith("7F") || stripped.contains("7F30")) {
                            if (try4ByteReleaseFallback()) {
                                confirmedReleased = true
                            }
                        }
                    }
                }
            }
            if (!sawEcuCmd && allAtOk) {
                confirmedReleased = true
            }
        } else if (idUpper.isNotEmpty()) {
            var headerReady = true
            for (preCmd in BackgroundConfig.defaultReleasePreCommands()) {
                if (!canContinue(token, transport)) return
                val isHeader = preCmd.filterNot { it.isWhitespace() }.uppercase(Locale.US).startsWith("ATSH")
                val preTimeout = if (isHeader) 800 else 500
                val preRes = transport.sendSync(preCmd, preTimeout, true)
                if (isHeader && !isAtOk(preRes)) {
                    headerReady = false
                    break
                }
            }
            if (!canContinue(token, transport)) return

            if (headerReady) {
                val primaryCmd = BackgroundConfig.defaultReleasePrimaryCommand(idUpper)
                val res3 = transport.sendSync(primaryCmd, 1200, true)
                res3.onSuccess { val3 ->
                    val stripped = stripPending78(cleanHex(val3.response), "30")
                    if (stripped.startsWith("70") || stripped.contains("70$idUpper")) {
                        confirmedReleased = true
                    } else if (stripped.startsWith("7F") || stripped.contains("7F30")) {
                        if (try4ByteReleaseFallback()) {
                            confirmedReleased = true
                        }
                    }
                }
            }
        }

        val logId = idUpper.ifEmpty { "custom" }
        if (confirmedReleased) {
            if (idUpper.isNotEmpty()) {
                synchronized(stateLock) { releasedRegulatorId = idUpper }
            }
            recordEvent("info", "NATIVE_BG_REG_RELEASED id=$logId")
        } else {
            recordEvent("warn", "NATIVE_BG_REG_RELEASE_UNCONFIRMED id=$logId")
        }
        restoreStandardBus(transport, currentConfig(), token)
    }

    private suspend fun restoreStandardBus(transport: ElmTransport, cfg: BackgroundConfig, token: Long) {
        val cmds = cfg.resolvedRestoreBusCommands()
        if (cmds.isEmpty()) {
            synchronized(stateLock) { busDirty = false }
            return
        }
        var allOk = true
        for (cmd in cmds) {
            if (!canContinue(token, transport)) return
            val isAt = isAtCommand(cmd)
            val compactCmd = cmd.filterNot { it.isWhitespace() }.uppercase(Locale.US)
            val timeoutMs = if (compactCmd.startsWith("ATSH")) 800 else if (isAt) 500 else 1200
            val res = transport.sendSync(cmd, timeoutMs, true)
            val ok = if (isAt) isAtOk(res) else res.isSuccess
            if (!ok) {
                allOk = false
            }
        }
        if (allOk) {
            synchronized(stateLock) { busDirty = false }
        }
    }

    private suspend fun tryFastKlineReinit(
        transport: ElmTransport,
        attemptNumber: Int,
        persistTrip: Boolean,
        token: Long
    ): Boolean {
        if (transport.consecutiveZeroRxTimeouts >= 3) {
            recordEvent("warn", "NATIVE_BG_SKIP_REINIT_BLE_SILENT zeroRx=${transport.consecutiveZeroRxTimeouts}")
            return false
        }
        synchronized(stateLock) { busDirty = true }

        val cfg = currentConfig()
        val reinitOk = if (cfg.reinitCommands.isNotEmpty()) {
            runCustomReinitSequence(transport, attemptNumber, cfg.reinitCommands, token)
        } else {
            runDefaultM73ReinitSequence(transport, attemptNumber, cfg, token)
        }
        if (!reinitOk || !canContinue(token, transport)) {
            return false
        }

        val verifyCfg = currentConfig()
        val verifyCmd = verifyCfg.resolvedPollCmd()
        val verifyHeader = verifyCfg.resolvedExpectedHeader()
        val verifyMinHexLen = verifyCfg.resolvedMinHexLen()
        val verifyRes = transport.sendSync(verifyCmd, 1200, true)
        if (!canContinue(token, transport)) return false
        return verifyRes.fold(
            onSuccess = { valOk ->
                val cleanFrame = extractCleanFrameHex(
                    valOk.response,
                    expectedHeader = verifyHeader,
                    minHexLen = verifyMinHexLen
                )
                if (cleanFrame != null) {
                    val ts = System.currentTimeMillis()
                    if (persistTrip) {
                        logStore.appendFrame(ts, valOk.rttMs, cleanFrame)
                    } else {
                        synchronized(stateLock) {
                            lastMonitorFrame = BackgroundFrameRecord(ts, valOk.rttMs, cleanFrame)
                        }
                    }
                    true
                } else {
                    val snippet = sanitizeSnippet(valOk.response, maxLen = 32)
                    recordEvent("warn", "NATIVE_BG_REINIT_VERIFY_FAIL attempt=$attemptNumber len=${valOk.response.length} raw=$snippet")
                    false
                }
            },
            onFailure = { err ->
                if ((err as? M73BleError)?.isBgHandoff == true) return false
                recordEvent("warn", "NATIVE_BG_REINIT_VERIFY_FAIL attempt=$attemptNumber err=${err.message ?: "error"}")
                false
            }
        )
    }

    private suspend fun runCustomReinitSequence(
        transport: ElmTransport,
        attemptNumber: Int,
        commands: List<String>,
        token: Long
    ): Boolean {
        recordEvent("info", "NATIVE_BG_REINIT attempt=$attemptNumber cmds=${commands.size}")
        var allOk = true
        for (cmd in commands) {
            if (!canContinue(token, transport) || transport.consecutiveZeroRxTimeouts >= 3) {
                return false
            }
            val compact = cmd.filterNot { it.isWhitespace() }.uppercase(Locale.US)
            val isFastInit = compact == "ATFI" || compact == "ATSI" || compact == "81"
            val isReset = compact == "ATZ" || compact == "ATWS"
            val isAt = isAtCommand(cmd)
            val timeoutMs = when {
                isFastInit || isReset -> 2200
                isAt -> 800
                else -> 1500
            }
            val r = transport.sendSync(cmd, timeoutMs, true)
            when {
                isFastInit -> {
                    if (!r.isSuccess || !isFastInitOk(r.getOrNull()?.response ?: "")) {
                        restoreStandardBus(transport, currentConfig(), token)
                        return false
                    }
                }
                isReset -> {
                    if (!r.isSuccess || r.getOrNull()?.response.isNullOrBlank()) {
                        allOk = false
                    }
                }
                isAt -> {
                    if (!isAtOk(r)) {
                        allOk = false
                    }
                }
                else -> {
                    if (!r.isSuccess) {
                        allOk = false
                    }
                }
            }
        }
        if (allOk) {
            synchronized(stateLock) { busDirty = false }
        }
        return allOk
    }

    private suspend fun runDefaultM73ReinitSequence(
        transport: ElmTransport,
        attemptNumber: Int,
        cfg: BackgroundConfig,
        token: Long
    ): Boolean {
        recordEvent("info", "NATIVE_BG_ATFI attempt=$attemptNumber")

        for (cmd in BackgroundConfig.defaultReinitPreCommands()) {
            if (!canContinue(token, transport) || transport.consecutiveZeroRxTimeouts >= 3) return false
            transport.sendSync(cmd, 500, true)
            if (transport.consecutiveZeroRxTimeouts >= 3) return false
        }
        delayInterruptible(transport, 220L)

        var fiOk = false
        for (fiTry in 1..2) {
            if (!canContinue(token, transport) || transport.consecutiveZeroRxTimeouts >= 3) break
            val resp = transport.sendSync(BackgroundConfig.DEFAULT_REINIT_FAST_INIT_CMD, 2200, true)
            if (resp.isSuccess && isFastInitOk(resp.getOrNull()?.response ?: "")) {
                fiOk = true
                break
            }
            if (fiTry == 1 && canContinue(token, transport) && transport.consecutiveZeroRxTimeouts < 3) {
                for (retryCmd in BackgroundConfig.defaultReinitRetryCommands()) {
                    if (!canContinue(token, transport) || transport.consecutiveZeroRxTimeouts >= 3) break
                    transport.sendSync(retryCmd, 500, true)
                }
                delayInterruptible(transport, 300L)
            }
        }

        if (!fiOk) {
            restoreStandardBus(transport, currentConfig(), token)
            return false
        }

        val coreCmds = BackgroundConfig.defaultReinitPostCommands(cfg.useStableSuffixTiming)
        var allOk = true
        for (cmd in coreCmds) {
            if (!canContinue(token, transport) || transport.consecutiveZeroRxTimeouts >= 3) return false
            val r = transport.sendSync(cmd, 800, true)
            if (!isAtOk(r)) {
                allOk = false
            }
        }
        if (allOk) {
            synchronized(stateLock) { busDirty = false }
        }
        return allOk
    }

    private fun sanitizeSnippet(raw: String, maxLen: Int = 32): String {
        val sb = StringBuilder(minOf(raw.length, maxLen + 4))
        var prevSpace = true
        for (ch in raw) {
            val isWs = ch == ' ' || ch == '\t' || ch == '\r' || ch == '\n'
            if (isWs) {
                if (!prevSpace) {
                    sb.append(' ')
                    prevSpace = true
                }
            } else {
                sb.append(ch)
                prevSpace = false
            }
            if (sb.length > maxLen + 1) break
        }
        val compact = sb.toString().trim()
        if (compact.isEmpty()) return "<empty>"
        if (compact.length <= maxLen) return compact
        return compact.substring(0, maxLen) + "..."
    }

    private fun recordEvent(level: String, msg: String) {
        val ts = System.currentTimeMillis()
        val hasFile: Boolean
        synchronized(stateLock) {
            hasFile = (sessionFileName != null)
            if (!hasFile) {
                inMemoryEvents.add(BackgroundEventRecord(ts, level, msg))
                if (inMemoryEvents.size > 200) {
                    inMemoryEvents.subList(0, inMemoryEvents.size - 200).clear()
                }
            }
        }
        if (hasFile) {
            logStore.appendEvent(ts, level, msg)
        }
    }

    private suspend fun delayInterruptible(transport: ElmTransport, totalMs: Long) {
        if (totalMs <= 0L || !currentCoroutineContext().isActive || shouldStop() || !transport.isConnected) return
        delay(totalMs)
    }

    private fun stripPending78(hex: String, serviceHex: String): String {
        val prefix = "7F${serviceHex.uppercase(Locale.US)}78"
        var out = hex
        while (out.startsWith(prefix)) {
            out = out.substring(prefix.length)
        }
        return out
    }

    private fun isAtCommand(cmd: String): Boolean {
        val upper = cmd.trim().uppercase(Locale.US)
        return upper.startsWith("AT")
    }

    private fun isPositiveReleaseResponse(cmd: String, rawResponse: String?, idUpper: String): Boolean {
        if (rawResponse.isNullOrBlank()) return false
        val cmdHex = cleanHex(cmd)
        if (cmdHex.length < 2) return false
        val svcHex = cmdHex.substring(0, 2)
        val svcByte = svcHex.toIntOrNull(16) ?: return false
        val posHex = String.format(Locale.US, "%02X", (svcByte + 0x40) and 0xFF)
        val stripped = stripPending78(cleanHex(rawResponse), svcHex)
        if (stripped.startsWith("7F")) return false
        if (stripped.startsWith(posHex)) return true
        return idUpper.isNotEmpty() && stripped.contains("$posHex$idUpper")
    }

    /**
     * Однопроходный разбор непрерывного hex-кадра начиная с expectedHeader без аллокации Regex.
     */
    private fun extractCleanFrameHex(raw: String, expectedHeader: String, minHexLen: Int): String? {
        val headerBytes = expectedHeader.uppercase(Locale.US).toByteArray(StandardCharsets.US_ASCII)
        if (headerBytes.isEmpty()) return null
        val rawBytes = raw.toByteArray(StandardCharsets.UTF_8)
        val clean = ByteArray(rawBytes.size)
        var cleanLen = 0
        for (b in rawBytes) {
            val ub = b.toInt() and 0xFF
            if (ub == 0x20 || ub == 0x09 || ub == 0x0A || ub == 0x0D || ub == 0x3E) {
                continue
            }
            clean[cleanLen++] = if (ub in 0x61..0x66) (ub - 32).toByte() else b
        }
        if (cleanLen < minHexLen) return null
        val hLen = headerBytes.size
        val maxStart = cleanLen - minHexLen
        var startIdx = -1
        var i = 0
        while (i <= maxStart) {
            var match = true
            for (j in 0 until hLen) {
                if (clean[i + j] != headerBytes[j]) {
                    match = false
                    break
                }
            }
            if (match) {
                startIdx = i
                break
            }
            i += 1
        }
        if (startIdx == -1) return null

        val outBytes = ByteArray(cleanLen - startIdx)
        var outLen = 0
        var k = startIdx
        while (k < cleanLen) {
            val ub = clean[k].toInt() and 0xFF
            if ((ub in 0x30..0x39) || (ub in 0x41..0x46)) {
                outBytes[outLen++] = clean[k]
                k += 1
            } else {
                break
            }
        }
        if (outLen < minHexLen) return null
        return String(outBytes, 0, outLen, StandardCharsets.US_ASCII)
    }

    private fun currentConfig(): BackgroundConfig = synchronized(stateLock) { config }

    private fun shouldStop(): Boolean = synchronized(stateLock) { stopRequested }

    private fun isAtOk(res: Result<CommandResponse>): Boolean {
        val resp = res.getOrNull()?.response ?: return false
        val clean = resp.filterNot { it.isWhitespace() }.uppercase(Locale.US)
        return clean.contains("OK") && !clean.contains("ERROR") && !clean.contains("?")
    }

    private fun isFastInitOk(raw: String): Boolean {
        val clean = raw.filterNot { it.isWhitespace() }.uppercase(Locale.US)
        if (clean.isEmpty()) return false
        if (clean.contains("ERROR") || clean.contains("NODATA") || clean.contains("UNABLE") ||
            clean.contains("FAILED") || clean.contains("?") || clean.contains("CANBUS") ||
            clean.contains("BUSBUSY") || clean.contains("FBERROR") || clean.contains("DATAERROR") ||
            clean.contains("STOPPED")
        ) {
            return false
        }
        return clean.contains("BUSINIT:OK") || clean.contains("BUSINITOK") || clean.contains("C1") || clean.contains("8110F1") || clean.contains("OK")
    }

    private fun cleanHex(raw: String): String {
        val sb = StringBuilder(raw.length)
        for (ch in raw.uppercase(Locale.US)) {
            if ((ch in '0'..'9') || (ch in 'A'..'F')) {
                sb.append(ch)
            }
        }
        return sb.toString()
    }
}
