package io.github.weissvv.carlab.ble

import android.content.Context
import android.os.SystemClock
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

data class BackgroundConfig(
    var armed: Boolean = false,
    var pollCmd: String = "21011",
    var activeRegulatorId: String? = null,
    var tripId: Long = 0L,
    var tripStartedAt: Long = 0L,
    var audioKeepAlive: Boolean = true,
    var useStableSuffixTiming: Boolean = false
)

class BackgroundPoller(
    private val context: Context,
    private val transport: BleTransportManager,
    private val logStore: BackgroundLogStore
) {
    private val pollerExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "M73BgPoller").apply { isDaemon = true }
    }
    private val stateLock = Any()

    private var config = BackgroundConfig()
    private var running = false
    private var stopRequested = false
    private var sessionToken = 0L
    private var releasedRegulatorId: String? = null
    private var busDirty = false
    private var sessionFileName: String? = null
    private var lastMonitorFrame: BackgroundFrameRecord? = null
    private val inMemoryEvents = ArrayList<BackgroundEventRecord>()
    private var stopLatch: CountDownLatch? = null

    fun configure(newConfig: BackgroundConfig) {
        synchronized(stateLock) {
            config = newConfig
        }
    }

    val isRunning: Boolean
        get() = synchronized(stateLock) { running }

    fun startIfArmed(reason: String) {
        if (pollerExecutor.isShutdown) return
        val cfg: BackgroundConfig
        val myToken: Long
        val latch: CountDownLatch

        synchronized(stateLock) {
            if (!config.armed || running || !transport.isConnected) {
                return
            }
            running = true
            stopRequested = false
            sessionToken += 1L
            myToken = sessionToken
            releasedRegulatorId = null
            lastMonitorFrame = null
            inMemoryEvents.clear()
            cfg = config.copy()
            latch = CountDownLatch(1)
            stopLatch = latch
        }

        val persistTrip = cfg.tripId > 0L
        M73ForegroundService.start(context, persistTrip)

        // Все блокирующие переходы (interruptForegroundPendingForBackground, openOrAppendSession, runLoop)
        // выполняются последовательно на pollerExecutor без блокировки Main Thread и без гонки с stopAndCollect()
        try {
            pollerExecutor.execute {
                try {
                    if (shouldStop() || !isCurrentToken(myToken) || !transport.isConnected) {
                        return@execute
                    }
                    transport.interruptForegroundPendingForBackground(needsDrainDelay = true)
                    if (shouldStop() || !isCurrentToken(myToken) || !transport.isConnected) {
                        transport.setBackgroundSessionActive(false)
                        return@execute
                    }

                    if (persistTrip) {
                        val openedFile = logStore.openOrAppendSession(cfg.tripId, cfg.tripStartedAt, cfg.pollCmd)
                        synchronized(stateLock) {
                            if (myToken == sessionToken) {
                                sessionFileName = openedFile
                            }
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
                        msg = "NATIVE_BG_POLL_START reason=$reason cmd=${cfg.pollCmd} tripId=${cfg.tripId} persist=${if (persistTrip) 1 else 0} fgs=(${M73ForegroundService.statusSummary()}) reg=${cfg.activeRegulatorId ?: "none"}"
                    )

                    runLoop(cfg, myToken)
                } finally {
                    var isCurrentSession = false
                    var keepServiceAlive = false
                    synchronized(stateLock) {
                        if (myToken == sessionToken) {
                            running = false
                            isCurrentSession = true
                            keepServiceAlive = config.armed && transport.isConnected
                        }
                    }
                    if (isCurrentSession && !keepServiceAlive) {
                        M73ForegroundService.stop(context)
                    }
                    latch.countDown()
                }
            }
        } catch (_: Exception) {
            var shouldStopFgs = false
            synchronized(stateLock) {
                if (myToken == sessionToken) {
                    running = false
                    stopLatch = null
                    shouldStopFgs = !(config.armed && transport.isConnected)
                }
            }
            if (shouldStopFgs) {
                M73ForegroundService.stop(context)
            }
            latch.countDown()
        }
    }

    fun stopWithoutCollect(waitMs: Long = 2500L) {
        val wasRunning: Boolean
        val stoppedToken: Long
        val latch: CountDownLatch?
        synchronized(stateLock) {
            wasRunning = running
            stopRequested = true
            stoppedToken = sessionToken
            latch = stopLatch
        }

        transport.interruptBackgroundPendingForForeground()

        if (wasRunning && latch != null && waitMs > 0L) {
            try {
                latch.await(waitMs, TimeUnit.MILLISECONDS)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }

        val isStillSameSession: Boolean
        synchronized(stateLock) {
            isStillSameSession = (sessionToken == stoppedToken)
            if (isStillSameSession) {
                sessionToken += 1L
                running = false
                stopLatch = null
                releasedRegulatorId = null
                busDirty = false
                sessionFileName = null
                lastMonitorFrame = null
                inMemoryEvents.clear()
            }
        }

        if (isStillSameSession) {
            transport.setBackgroundSessionActive(false)
            logStore.closeActiveSession()
            val keepServiceAlive = synchronized(stateLock) { config.armed } && transport.isConnected
            if (!keepServiceAlive) {
                M73ForegroundService.stop(context)
            }
        }
    }

    fun shutdown() {
        stopWithoutCollect(waitMs = 400L)
        pollerExecutor.shutdownNow()
    }

    fun stopAndCollect(): JSObject {
        val wasRunning: Boolean
        val stoppedToken: Long
        val latch: CountDownLatch?
        synchronized(stateLock) {
            wasRunning = running
            stopRequested = true
            stoppedToken = sessionToken
            latch = stopLatch
        }

        transport.interruptBackgroundPendingForForeground()

        if (wasRunning && latch != null) {
            try {
                latch.await(2500L, TimeUnit.MILLISECONDS)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }

        val isStillSameSession: Boolean
        val fallbackFile: String?
        val relReg: String?
        val dirty: Boolean
        val monitorFrame: BackgroundFrameRecord?
        val memEvents: List<BackgroundEventRecord>
        synchronized(stateLock) {
            isStillSameSession = (sessionToken == stoppedToken)
            fallbackFile = if (isStillSameSession) sessionFileName else null
            relReg = if (isStillSameSession) releasedRegulatorId else null
            dirty = if (isStillSameSession) busDirty else false
            monitorFrame = if (isStillSameSession) lastMonitorFrame else null
            memEvents = if (isStillSameSession) ArrayList(inMemoryEvents) else emptyList()
            if (isStillSameSession) {
                sessionToken += 1L
                running = false
                stopLatch = null
                releasedRegulatorId = null
                busDirty = false
                sessionFileName = null
                lastMonitorFrame = null
                inMemoryEvents.clear()
            }
        }

        var closedName = fallbackFile
        if (isStillSameSession) {
            transport.setBackgroundSessionActive(false)
            closedName = logStore.closeActiveSession() ?: fallbackFile
            val keepServiceAlive = synchronized(stateLock) { config.armed } && transport.isConnected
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

        return JSObject().apply {
            put("sessionFile", closedName ?: "")
            put("tripId", (payload?.tripId ?: 0L).toDouble())
            put("tripStartedAt", (payload?.tripStartedAt ?: 0L).toDouble())
            put("pollCmd", payload?.pollCmd ?: "21011")
            put("frames", framesArr)
            put("events", eventsArr)
            put("releasedRegulatorId", relReg ?: "")
            put("busDirty", dirty)
            put("bleConnected", transport.isConnected)
        }
    }

    private fun isCurrentToken(token: Long): Boolean = synchronized(stateLock) { token == sessionToken }

    private fun runLoop(initialCfg: BackgroundConfig, token: Long) {
        val regId = initialCfg.activeRegulatorId
        if (!regId.isNullOrEmpty()) {
            releaseRegulatorInBackground(regId)
        } else {
            val dirty = synchronized(stateLock) { busDirty }
            if (dirty) {
                restoreStandardBus()
            }
        }

        var failures = 0
        var recoveryAttempts = 0
        var nextRecoveryAtMs = 0L
        val backoffScheduleMs = longArrayOf(2000L, 5000L, 10000L, 15000L)

        while (!shouldStop() && isCurrentToken(token) && transport.isConnected) {
            val pollCmd = currentPollCmd()
            val res = transport.sendSync(pollCmd, timeoutMs = 1200, fromBackground = true)
            if (shouldStop() || !isCurrentToken(token)) break

            res.fold(
                onSuccess = { value ->
                    val cleanFrame = extractCleanFrameHex(value.response, expectedHeader = "6101", minHexLen = 148)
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
                            failures,
                            recoveryAttempts,
                            nextRecoveryAtMs,
                            backoffScheduleMs,
                            persistTrip = initialCfg.tripId > 0L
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
                        failures,
                        recoveryAttempts,
                        nextRecoveryAtMs,
                        backoffScheduleMs,
                        persistTrip = initialCfg.tripId > 0L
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

    private fun handleFailure(
        failures: Int,
        recoveryAttempts: Int,
        nextRecoveryAtMs: Long,
        backoffScheduleMs: LongArray,
        persistTrip: Boolean
    ): FailureState {
        var f = failures
        var attempts = recoveryAttempts
        var nextAt = nextRecoveryAtMs
        val now = SystemClock.elapsedRealtime()

        if (f >= 3 && now >= nextAt && !shouldStop() && transport.isConnected) {
            val backoffMs = backoffScheduleMs[minOf(attempts, backoffScheduleMs.size - 1)]
            val recovered = tryFastKlineReinit(attempts + 1, persistTrip)
            if (recovered) {
                recordEvent("sys", "NATIVE_BG_KLINE_REINIT_OK attempt=${attempts + 1}")
                return FailureState(0, 0, 0L)
            } else {
                attempts += 1
                nextAt = SystemClock.elapsedRealtime() + backoffMs
            }
        }

        val sleepMs = if (f < 3) 120 else 500
        sleepInterruptible(sleepMs)
        return FailureState(f, attempts, nextAt)
    }

    private fun releaseRegulatorInBackground(idHex: String) {
        synchronized(stateLock) { busDirty = true }

        if (shouldStop() || !transport.isConnected) return
        transport.sendSync("AT AT 0", 500, true)
        if (shouldStop() || !transport.isConnected) return
        transport.sendSync("AT ST 40", 500, true)
        if (shouldStop() || !transport.isConnected) return
        transport.sendSync("AT SH 83 10 F1", 800, true)
        if (shouldStop() || !transport.isConnected) return

        val idUpper = idHex.uppercase(Locale.US)
        var confirmedReleased = false
        val res3 = transport.sendSync("30${idUpper}00", 1200, true)
        res3.onSuccess { val3 ->
            val stripped = stripPending78(cleanHex(val3.response), "30")
            if (stripped.startsWith("70") || stripped.contains("70$idUpper")) {
                confirmedReleased = true
            } else if (stripped.startsWith("7F") || stripped.contains("7F30")) {
                if (!shouldStop() && transport.isConnected) {
                    transport.sendSync("AT SH 84 10 F1", 800, true)
                    if (!shouldStop() && transport.isConnected) {
                        val res4 = transport.sendSync("30${idUpper}0000", 1200, true)
                        res4.onSuccess { val4 ->
                            val stripped4 = stripPending78(cleanHex(val4.response), "30")
                            if (stripped4.startsWith("70") || stripped4.contains("70$idUpper")) {
                                confirmedReleased = true
                            }
                        }
                    }
                }
            }
        }

        if (confirmedReleased) {
            synchronized(stateLock) { releasedRegulatorId = idUpper }
            recordEvent("info", "NATIVE_BG_REG_RELEASED id=$idUpper")
        } else {
            recordEvent("warn", "NATIVE_BG_REG_RELEASE_UNCONFIRMED id=$idUpper")
        }
        restoreStandardBus()
    }

    private fun restoreStandardBus() {
        if (shouldStop() || !transport.isConnected) return
        val useStable = isStableSuffixTimingEnabled()
        val atCmd = if (useStable) "AT AT 0" else "AT AT 2"
        val stCmd = if (useStable) "AT ST 19" else "AT ST 10"
        val sh = transport.sendSync("AT SH 81 10 F1", 800, true)
        if (shouldStop() || !transport.isConnected) return
        val atRes = transport.sendSync(atCmd, 500, true)
        if (shouldStop() || !transport.isConnected) return
        val st = transport.sendSync(stCmd, 500, true)
        if (isAtOk(sh) && isAtOk(atRes) && isAtOk(st)) {
            synchronized(stateLock) { busDirty = false }
        }
    }

    private fun tryFastKlineReinit(attemptNumber: Int, persistTrip: Boolean): Boolean {
        if (transport.consecutiveZeroRxTimeouts >= 3) {
            recordEvent("warn", "NATIVE_BG_SKIP_REINIT_BLE_SILENT zeroRx=${transport.consecutiveZeroRxTimeouts}")
            return false
        }
        synchronized(stateLock) { busDirty = true }
        recordEvent("info", "NATIVE_BG_ATFI attempt=$attemptNumber")

        if (shouldStop() || !transport.isConnected) return false
        transport.sendSync("AT AT 0", 500, true)
        if (transport.consecutiveZeroRxTimeouts >= 3) return false
        if (shouldStop() || !transport.isConnected) return false
        transport.sendSync("AT ST 40", 500, true)
        if (transport.consecutiveZeroRxTimeouts >= 3) return false
        if (shouldStop() || !transport.isConnected) return false
        transport.sendSync("AT SH 81 10 F1", 500, true)
        if (transport.consecutiveZeroRxTimeouts >= 3) return false
        sleepInterruptible(220)

        var fiOk = false
        for (fiTry in 1..2) {
            if (shouldStop() || !transport.isConnected || transport.consecutiveZeroRxTimeouts >= 3) break
            val resp = transport.sendSync("ATFI", 2200, true)
            if (resp.isSuccess && isFastInitOk(resp.getOrNull()?.response ?: "")) {
                fiOk = true
                break
            }
            if (fiTry == 1 && !shouldStop() && transport.isConnected && transport.consecutiveZeroRxTimeouts < 3) {
                transport.sendSync("AT SP 5", 500, true)
                if (shouldStop() || !transport.isConnected || transport.consecutiveZeroRxTimeouts >= 3) break
                transport.sendSync("AT IIA 10", 500, true)
                if (shouldStop() || !transport.isConnected || transport.consecutiveZeroRxTimeouts >= 3) break
                transport.sendSync("AT SH 81 10 F1", 500, true)
                sleepInterruptible(300)
            }
        }

        if (!fiOk) {
            restoreStandardBus()
            return false
        }

        val useStable = isStableSuffixTimingEnabled()
        val atCmd = if (useStable) "AT AT 0" else "AT AT 2"
        val stCmd = if (useStable) "AT ST 19" else "AT ST 10"
        val coreCmds = listOf("AT E0", "AT L0", "AT AL", atCmd, "AT S0", "AT SW 00", stCmd, "AT H0", "AT SH 81 10 F1")
        var allOk = true
        for (cmd in coreCmds) {
            if (shouldStop() || !transport.isConnected || transport.consecutiveZeroRxTimeouts >= 3) return false
            val r = transport.sendSync(cmd, 800, true)
            if (!isAtOk(r)) {
                allOk = false
            }
        }
        if (allOk) {
            synchronized(stateLock) { busDirty = false }
        }
        if (!allOk || shouldStop() || !transport.isConnected) {
            return false
        }

        val verifyCmd = currentPollCmd()
        val verifyRes = transport.sendSync(verifyCmd, 1200, true)
        if (shouldStop()) return false
        return verifyRes.fold(
            onSuccess = { valOk ->
                val cleanFrame = extractCleanFrameHex(valOk.response, expectedHeader = "6101", minHexLen = 148)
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

    private fun sleepInterruptible(totalMs: Int) {
        var remaining = totalMs
        while (remaining > 0 && !shouldStop() && transport.isConnected) {
            val step = minOf(25, remaining)
            try {
                Thread.sleep(step.toLong())
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return
            }
            remaining -= step
        }
    }

    private fun stripPending78(hex: String, serviceHex: String): String {
        val prefix = "7F${serviceHex.uppercase(Locale.US)}78"
        var out = hex
        while (out.startsWith(prefix)) {
            out = out.substring(prefix.length)
        }
        return out
    }

    /**
     * Однопроходный разбор непрерывного hex-кадра начиная с expectedHeader (6101) без аллокации Regex.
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

    private fun currentPollCmd(): String = synchronized(stateLock) {
        config.pollCmd.ifEmpty { "21011" }
    }

    private fun isStableSuffixTimingEnabled(): Boolean = synchronized(stateLock) {
        config.useStableSuffixTiming
    }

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
            clean.contains("BUSBUSY") || clean.contains("FBERROR") || clean.contains("DATAERROR")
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
