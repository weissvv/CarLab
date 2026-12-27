package io.github.weissvv.carlab.ble

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.os.Build
import android.os.SystemClock
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.SocketTimeoutException
import java.nio.charset.StandardCharsets
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

data class WifiDeviceInfo(
    val id: String,
    val name: String,
    val host: String,
    val port: Int
)

/**
 * Нативный транспорт Wi-Fi ELM327 (TCP, по умолчанию 192.168.0.10:35000) для Android.
 * Привязывает TCP-сокет к активной Wi-Fi сети (ConnectivityManager), чтобы обойти
 * маршрутизацию через сотовую сеть (LTE/5G) при подключении к Wi-Fi ELM327 без интернета.
 */
class WifiTcpTransportManager(private val appContext: Context) : ElmTransport {

    companion object {
        private const val MAX_RX_BUFFER_BYTES = 65536
        private const val MAX_DRAIN_BYTES = 4096
        private const val MAX_DRAIN_MS = 120L
        private const val RESPONSE_PENDING_TIMEOUT_MS = 5000L
        private const val MAX_PENDING78_EXTENSIONS = 4
        private const val TIMEOUT_RESYNC_DELAY_MS = 220L
    }

    @Volatile
    var onLog: ((level: String, message: String) -> Unit)? = null

    @Volatile
    var onDisconnect: ((explicit: Boolean) -> Unit)? = null

    private val ioExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "M73WifiIO").apply { isDaemon = true }
    }
    private val callbackExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "M73WifiCallback").apply { isDaemon = true }
    }

    private val stateLock = Any()
    private val handoffLock = Any()
    private var socket: Socket? = null
    private var connectingSocket: Socket? = null
    private var inputStream: InputStream? = null
    private var outputStream: OutputStream? = null
    private var connectedInfo: WifiDeviceInfo? = null
    private var boundWifiNetwork: Network? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var backgroundSessionActive = false
    private var inFlightFromBackground: Boolean? = null
    private var handoffGen = 0L
    private var drainUntilMonoMs = 0L

    private val connectedFlag = AtomicBoolean(false)
    private val destroyedFlag = AtomicBoolean(false)
    private val zeroRxCounter = AtomicInteger(0)
    private val connGen = AtomicLong(0L)

    override val isConnected: Boolean
        get() = connectedFlag.get()

    val connectedDeviceInfo: WifiDeviceInfo?
        get() = synchronized(stateLock) { connectedInfo }

    override val consecutiveZeroRxTimeouts: Int
        get() = zeroRxCounter.get()

    private fun safeExecuteIo(block: () -> Unit): Boolean {
        if (destroyedFlag.get() || ioExecutor.isShutdown) return false
        return try {
            ioExecutor.execute(block)
            true
        } catch (_: RejectedExecutionException) {
            false
        }
    }

    private fun safeExecuteCallback(block: () -> Unit) {
        if (destroyedFlag.get() || callbackExecutor.isShutdown) return
        try {
            callbackExecutor.execute(block)
        } catch (_: RejectedExecutionException) {
        }
    }

    private fun emitLog(level: String, msg: String) {
        safeExecuteCallback { onLog?.invoke(level, msg) }
    }

    @Suppress("DEPRECATION")
    private fun findWifiNetworks(): List<Network> {
        return try {
            val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return emptyList()
            val primaryLocal = ArrayList<Network>()
            val primaryOther = ArrayList<Network>()
            val fallbackVpnWifi = ArrayList<Network>()
            val seen = HashSet<Network>()

            fun consider(net: Network?) {
                if (net == null || !seen.add(net)) return
                val caps = cm.getNetworkCapabilities(net) ?: return
                if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return
                if (caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    fallbackVpnWifi.add(net)
                    return
                }
                // Адаптер Wi-Fi ELM327 обычно работает как локальная точка доступа без выхода в интернет
                val hasValidatedInternet = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
                if (!hasValidatedInternet) {
                    primaryLocal.add(net)
                } else {
                    primaryOther.add(net)
                }
            }

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                consider(cm.activeNetwork)
            }
            for (net in cm.allNetworks) {
                consider(net)
            }

            ArrayList<Network>(primaryLocal.size + primaryOther.size + fallbackVpnWifi.size).apply {
                addAll(primaryLocal)
                addAll(primaryOther)
                addAll(fallbackVpnWifi)
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    private fun createAndBindSocket(targetNetwork: Network?): Pair<Socket, Boolean> {
        val sock = Socket()
        sock.tcpNoDelay = true
        try { sock.keepAlive = true } catch (_: Exception) {}
        if (targetNetwork != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            return try {
                targetNetwork.bindSocket(sock)
                sock to true
            } catch (e: Exception) {
                emitLog("warn", "Не удалось привязать TCP-сокет к Wi-Fi сети, используется системный маршрут: ${e.message ?: e}")
                sock to false
            }
        }
        return sock to false
    }

    private fun registerWifiLossWatcher(targetNetwork: Network?, expectedGen: Long) {
        unregisterWifiLossWatcher()
        if (targetNetwork == null) return
        try {
            val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
            val req = NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build()
            val cb = object : ConnectivityManager.NetworkCallback() {
                override fun onLost(network: Network) {
                    if (network == targetNetwork && connGen.get() == expectedGen && connectedFlag.get()) {
                        emitLog("warn", "Wi-Fi сеть ELM327 потеряна")
                        closeResources(explicit = false, notify = true)
                    }
                }
            }
            cm.registerNetworkCallback(req, cb)
            synchronized(stateLock) {
                if (connGen.get() == expectedGen && connectedFlag.get()) {
                    boundWifiNetwork = targetNetwork
                    networkCallback = cb
                } else {
                    try { cm.unregisterNetworkCallback(cb) } catch (_: Exception) {}
                }
            }
        } catch (_: Exception) {
        }
    }

    private fun unregisterWifiLossWatcher() {
        val cb: ConnectivityManager.NetworkCallback?
        synchronized(stateLock) {
            cb = networkCallback
            networkCallback = null
            boundWifiNetwork = null
        }
        if (cb != null) {
            try {
                val cm = appContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                cm?.unregisterNetworkCallback(cb)
            } catch (_: Exception) {
            }
        }
    }

    private fun abortPendingConnectSocket() {
        val pending: Socket?
        synchronized(stateLock) {
            pending = connectingSocket
            connectingSocket = null
        }
        try { pending?.close() } catch (_: Exception) {}
    }

    fun connect(host: String, port: Int, timeoutMs: Int, completion: (Result<WifiDeviceInfo>) -> Unit) {
        val cleanHost = host.trim().ifEmpty { "192.168.0.10" }
        val cleanPort = port.coerceIn(1, 65535)
        val safeTimeout = timeoutMs.coerceIn(1500, 20000)
        val myGen = connGen.incrementAndGet()
        abortPendingConnectSocket()

        val scheduled = safeExecuteIo {
            if (connGen.get() != myGen || destroyedFlag.get()) {
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Подключение Wi-Fi TCP отменено")))
                return@safeExecuteIo
            }
            closeResources(explicit = true, notify = false)
            emitLog("info", "Подключение Wi-Fi ELM327 TCP $cleanHost:$cleanPort...")
            val connectStartMono = SystemClock.elapsedRealtime()
            val wifiNetworks = findWifiNetworks()
            val attemptPlan = ArrayList<Network?>()
            if (wifiNetworks.isNotEmpty()) {
                attemptPlan.add(wifiNetworks.first())
                if (wifiNetworks.size > 1) {
                    attemptPlan.add(wifiNetworks[1])
                }
                // Безопасный fallback на системную маршрутизацию, если привязанный Wi-Fi сокет не смог подключиться
                attemptPlan.add(null)
            } else {
                emitLog("info", "Активная Wi-Fi сеть не обнаружена через ConnectivityManager, используется системный маршрут")
                attemptPlan.add(null)
            }

            var connectedSock: Socket? = null
            var connectedNetwork: Network? = null
            var connectedBound = false
            var triedUnbound = false
            var lastError: Exception? = null

            for ((idx, targetNetwork) in attemptPlan.withIndex()) {
                if (connGen.get() != myGen || destroyedFlag.get()) {
                    lastError = IOException("Подключение Wi-Fi TCP отменено")
                    break
                }
                if (targetNetwork == null && triedUnbound) {
                    continue
                }
                val elapsed = SystemClock.elapsedRealtime() - connectStartMono
                val remaining = (safeTimeout - elapsed).toInt()
                if (idx > 0 && remaining < 500) {
                    break
                }
                val hasMoreAttempts = idx < attemptPlan.lastIndex
                val attemptTimeout = if (idx == 0 && hasMoreAttempts) {
                    (safeTimeout / 2).coerceIn(1500, safeTimeout)
                } else {
                    remaining.coerceIn(500, safeTimeout)
                }

                var localSock: Socket? = null
                try {
                    val (sock, wasBound) = createAndBindSocket(targetNetwork)
                    localSock = sock
                    if (!wasBound) {
                        triedUnbound = true
                    }

                    synchronized(stateLock) {
                        if (connGen.get() != myGen || destroyedFlag.get()) {
                            throw IOException("Подключение Wi-Fi TCP отменено")
                        }
                        connectingSocket = sock
                    }

                    val numericIpv4 = parseNumericIpv4(cleanHost)
                    val endpoint = if (numericIpv4 != null) {
                        InetSocketAddress(numericIpv4, cleanPort)
                    } else if (
                        targetNetwork != null &&
                        wasBound &&
                        android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.M
                    ) {
                        InetSocketAddress(targetNetwork.getByName(cleanHost), cleanPort)
                    } else {
                        InetSocketAddress(cleanHost, cleanPort)
                    }
                    sock.connect(endpoint, attemptTimeout)
                    sock.soTimeout = 150

                    if (connGen.get() != myGen || destroyedFlag.get()) {
                        throw IOException("Подключение Wi-Fi TCP отменено")
                    }

                    connectedSock = sock
                    connectedNetwork = if (wasBound) targetNetwork else null
                    connectedBound = wasBound
                    localSock = null // владение передано в connectedSock
                    break
                } catch (e: Exception) {
                    lastError = e
                    synchronized(stateLock) {
                        if (connectingSocket === localSock) connectingSocket = null
                    }
                    try { localSock?.close() } catch (_: Exception) {}
                    if (connGen.get() != myGen || destroyedFlag.get()) {
                        break
                    }
                    if (hasMoreAttempts) {
                        emitLog("warn", "Попытка Wi-Fi TCP #${idx + 1} не удалась (${e.message ?: e}), пробуем резервный маршрут...")
                    }
                }
            }

            val sock = connectedSock
            if (sock == null) {
                closeResources(explicit = true, notify = false)
                val err = lastError
                dispatchResult(
                    completion,
                    Result.failure(M73BleError.PortDiscoveryFailed("Ошибка подключения Wi-Fi TCP ($cleanHost:$cleanPort): ${err?.message ?: err ?: "неизвестная ошибка"}"))
                )
                return@safeExecuteIo
            }

            try {
                val inSt = sock.getInputStream()
                val outSt = sock.getOutputStream()
                val info = WifiDeviceInfo(
                    id = "wifi:$cleanHost:$cleanPort",
                    name = "Wi-Fi ELM327 ($cleanHost:$cleanPort)",
                    host = cleanHost,
                    port = cleanPort
                )
                synchronized(stateLock) {
                    connectingSocket = null
                    socket = sock
                    inputStream = inSt
                    outputStream = outSt
                    connectedInfo = info
                }
                zeroRxCounter.set(0)
                connectedFlag.set(true)
                registerWifiLossWatcher(connectedNetwork, myGen)
                val netHint = if (connectedBound) " (Wi-Fi bound)" else " (fallback route)"
                emitLog("info", "Wi-Fi ELM327 подключён: $cleanHost:$cleanPort$netHint")
                dispatchResult(completion, Result.success(info))
            } catch (e: Exception) {
                try { sock.close() } catch (_: Exception) {}
                closeResources(explicit = true, notify = false)
                dispatchResult(
                    completion,
                    Result.failure(M73BleError.PortDiscoveryFailed("Ошибка подключения Wi-Fi TCP ($cleanHost:$cleanPort): ${e.message ?: e}"))
                )
            }
        }
        if (!scheduled) {
            dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Wi-Fi транспорт остановлен")))
        }
    }

    override fun setBackgroundSessionActive(active: Boolean) {
        synchronized(handoffLock) {
            val wasActive = backgroundSessionActive
            backgroundSessionActive = active
            if (!active && wasActive) {
                drainUntilMonoMs = 0L
            }
        }
    }

    override fun interruptForegroundPendingForBackground(needsDrainDelay: Boolean) {
        synchronized(handoffLock) {
            backgroundSessionActive = true
            handoffGen += 1L
            if (inFlightFromBackground == false && needsDrainDelay) {
                drainUntilMonoMs = SystemClock.elapsedRealtime() + 450L
            }
        }
    }

    override fun interruptBackgroundPendingForForeground() {
        synchronized(handoffLock) {
            backgroundSessionActive = false
            handoffGen += 1L
            if (inFlightFromBackground == true) {
                drainUntilMonoMs = SystemClock.elapsedRealtime() + 450L
            }
        }
    }

    private fun isHandoffCancelled(fromBackground: Boolean, expectedGen: Long): Boolean =
        synchronized(handoffLock) {
            fromBackground != backgroundSessionActive || handoffGen != expectedGen
        }

    override fun sendSync(
        command: String,
        timeoutMs: Int,
        fromBackground: Boolean
    ): Result<CommandResponse> {
        val latch = CountDownLatch(1)
        var out: Result<CommandResponse> = Result.failure(M73BleError.NotConnected())
        send(command, timeoutMs, fromBackground) { res ->
            out = res
            latch.countDown()
        }
        val waitMs = maxOf(
            2000L,
            timeoutMs.coerceAtLeast(200).toLong() + MAX_PENDING78_EXTENSIONS.toLong() * RESPONSE_PENDING_TIMEOUT_MS + 3000L
        )
        val ok = try {
            latch.await(waitMs, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            false
        }
        if (!ok) {
            return Result.failure(M73BleError.Timeout(command))
        }
        return out
    }

    fun send(
        command: String,
        timeoutMs: Int,
        fromBackground: Boolean = false,
        completion: (Result<CommandResponse>) -> Unit
    ) {
        val scheduled = safeExecuteIo {
            var handoffRejected = false
            var myHandoffGen = 0L
            synchronized(handoffLock) {
                if (fromBackground != backgroundSessionActive) {
                    handoffRejected = true
                } else {
                    myHandoffGen = handoffGen
                }
            }
            if (handoffRejected) {
                dispatchResult(completion, Result.failure(M73BleError.BgHandoff()))
                return@safeExecuteIo
            }

            val sock: Socket?
            val inSt: InputStream?
            val outSt: OutputStream?
            synchronized(stateLock) {
                sock = socket
                inSt = inputStream
                outSt = outputStream
            }
            if (!connectedFlag.get() || sock == null || inSt == null || outSt == null) {
                dispatchResult(completion, Result.failure(M73BleError.NotConnected()))
                return@safeExecuteIo
            }

            val payload = (command + "\r").toByteArray(StandardCharsets.UTF_8)
            var markedInFlight = false

            try {
                // Ожидание дренажа при смене FG↔BG до промпта '>' или таймаута
                val targetDrainUntil = synchronized(handoffLock) { drainUntilMonoMs }
                if (targetDrainUntil > 0L) {
                    val trashBuf = ByteArray(256)
                    var sawPrompt = false
                    while (SystemClock.elapsedRealtime() < targetDrainUntil) {
                        if (!connectedFlag.get()) {
                            throw IOException("Wi-Fi TCP соединение закрыто адаптером")
                        }
                        if (isHandoffCancelled(fromBackground, myHandoffGen)) {
                            dispatchResult(completion, Result.failure(M73BleError.BgHandoff()))
                            return@safeExecuteIo
                        }
                        val remainDrain = (targetDrainUntil - SystemClock.elapsedRealtime()).toInt().coerceIn(20, 80)
                        sock.soTimeout = remainDrain
                        try {
                            val r = inSt.read(trashBuf)
                            if (r < 0) {
                                throw IOException("Wi-Fi TCP соединение закрыто адаптером")
                            }
                            for (i in 0 until r) {
                                if (trashBuf[i] == 0x3E.toByte()) {
                                    sawPrompt = true
                                    break
                                }
                            }
                            if (sawPrompt) break
                        } catch (_: SocketTimeoutException) {
                        }
                    }
                    synchronized(handoffLock) {
                        if (drainUntilMonoMs == targetDrainUntil) {
                            drainUntilMonoMs = 0L
                        }
                    }
                }

                if (!connectedFlag.get()) {
                    throw IOException("Wi-Fi TCP соединение закрыто адаптером")
                }
                if (isHandoffCancelled(fromBackground, myHandoffGen)) {
                    dispatchResult(completion, Result.failure(M73BleError.BgHandoff()))
                    return@safeExecuteIo
                }

                // Ограниченный сброс непрочитанного остатка перед новой командой
                val drainDeadline = SystemClock.elapsedRealtime() + MAX_DRAIN_MS
                var drained = 0
                while (inSt.available() > 0 && drained < MAX_DRAIN_BYTES && SystemClock.elapsedRealtime() < drainDeadline) {
                    val toSkip = inSt.available().coerceAtMost(256).coerceAtMost(MAX_DRAIN_BYTES - drained)
                    val trash = ByteArray(toSkip)
                    val r = inSt.read(trash)
                    if (r <= 0) break
                    drained += r
                }

                var cancelledBeforeWrite = false
                synchronized(handoffLock) {
                    if (!connectedFlag.get()) {
                        throw IOException("Wi-Fi TCP соединение закрыто адаптером")
                    }
                    if (fromBackground != backgroundSessionActive || handoffGen != myHandoffGen) {
                        cancelledBeforeWrite = true
                    } else {
                        inFlightFromBackground = fromBackground
                        markedInFlight = true
                    }
                }
                if (cancelledBeforeWrite) {
                    dispatchResult(completion, Result.failure(M73BleError.BgHandoff()))
                    return@safeExecuteIo
                }

                val startMono = SystemClock.elapsedRealtime()
                var deadline = startMono + timeoutMs.coerceIn(200, 15000).toLong()

                outSt.write(payload)
                outSt.flush()

                val acc = ByteArrayOutputStream(256)
                val buf = ByteArray(256)
                var gotPrompt = false
                var receivedAny = false
                var pending78Count = 0
                var pending78Extended = false
                var pending78SeenLen = 0
                var finalResponse = ""

                while (SystemClock.elapsedRealtime() < deadline) {
                    if (!connectedFlag.get()) {
                        throw IOException("Wi-Fi TCP соединение закрыто адаптером")
                    }
                    if (isHandoffCancelled(fromBackground, myHandoffGen)) {
                        dispatchResult(completion, Result.failure(M73BleError.BgHandoff()))
                        return@safeExecuteIo
                    }
                    val remain = (deadline - SystemClock.elapsedRealtime()).toInt().coerceIn(20, 80)
                    sock.soTimeout = remain
                    try {
                        val n = inSt.read(buf)
                        if (n < 0) {
                            throw IOException("Wi-Fi TCP соединение закрыто адаптером")
                        }
                        if (!connectedFlag.get()) {
                            throw IOException("Wi-Fi TCP соединение закрыто адаптером")
                        }
                        if (isHandoffCancelled(fromBackground, myHandoffGen)) {
                            dispatchResult(completion, Result.failure(M73BleError.BgHandoff()))
                            return@safeExecuteIo
                        }
                        if (n > 0) {
                            receivedAny = true
                            for (i in 0 until n) {
                                val b = buf[i]
                                if (b == 0x3E.toByte()) {
                                    val candidate = acc.toString("ISO-8859-1").trim()
                                    acc.reset()
                                    if (BleTransportManager.isOnlyPending78Response(candidate)) {
                                        val canExtend = pending78Extended || pending78Count < MAX_PENDING78_EXTENSIONS
                                        if (canExtend) {
                                            if (!pending78Extended) {
                                                pending78Count += 1
                                                deadline = SystemClock.elapsedRealtime() + RESPONSE_PENDING_TIMEOUT_MS
                                                emitLog("info", "ЭБУ принял запрос (7F xx 78) и выполняет, ожидание до ${RESPONSE_PENDING_TIMEOUT_MS} мс...")
                                            }
                                            pending78Extended = false
                                            pending78SeenLen = 0
                                            continue
                                        }
                                    }
                                    finalResponse = candidate
                                    gotPrompt = true
                                    break
                                }
                                if (b != 0x00.toByte() && acc.size() < MAX_RX_BUFFER_BYTES) {
                                    acc.write(b.toInt())
                                }
                            }
                            if (gotPrompt) break
                            if (acc.size() in 6..256 && pending78Count < MAX_PENDING78_EXTENSIONS) {
                                val partial = acc.toString("ISO-8859-1").trim()
                                val compactLen = partial.count { !it.isWhitespace() }
                                if (compactLen > pending78SeenLen && BleTransportManager.isOnlyPending78Response(partial)) {
                                    pending78Count += 1
                                    pending78Extended = true
                                    pending78SeenLen = compactLen
                                    deadline = SystemClock.elapsedRealtime() + RESPONSE_PENDING_TIMEOUT_MS
                                    emitLog("info", "ЭБУ принял запрос (7F xx 78) и выполняет, ожидание до ${RESPONSE_PENDING_TIMEOUT_MS} мс...")
                                }
                            }
                        }
                    } catch (_: SocketTimeoutException) {
                        if (!connectedFlag.get()) {
                            throw IOException("Wi-Fi TCP соединение закрыто адаптером")
                        }
                        if (isHandoffCancelled(fromBackground, myHandoffGen)) {
                            dispatchResult(completion, Result.failure(M73BleError.BgHandoff()))
                            return@safeExecuteIo
                        }
                        // Проверяем deadline и продолжаем ожидание промпта '>'
                    }
                }

                if (!connectedFlag.get()) {
                    throw IOException("Wi-Fi TCP соединение закрыто адаптером")
                }
                if (isHandoffCancelled(fromBackground, myHandoffGen)) {
                    dispatchResult(completion, Result.failure(M73BleError.BgHandoff()))
                    return@safeExecuteIo
                }

                val rtt = (SystemClock.elapsedRealtime() - startMono).toInt().coerceAtLeast(1)
                if (!gotPrompt) {
                    synchronized(handoffLock) {
                        drainUntilMonoMs = maxOf(
                            drainUntilMonoMs,
                            SystemClock.elapsedRealtime() + TIMEOUT_RESYNC_DELAY_MS
                        )
                    }
                    val zCount = if (!receivedAny && pending78Count == 0) {
                        zeroRxCounter.incrementAndGet()
                    } else {
                        zeroRxCounter.set(0)
                        0
                    }
                    dispatchResult(completion, Result.failure(M73BleError.Timeout(command, zCount)))
                    return@safeExecuteIo
                }

                zeroRxCounter.set(0)
                dispatchResult(completion, Result.success(CommandResponse(response = finalResponse, rttMs = rtt, zeroRxTimeouts = 0)))
            } catch (e: IOException) {
                closeResources(explicit = false, notify = true)
                dispatchResult(completion, Result.failure(M73BleError.Disconnected()))
            } catch (e: Exception) {
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Ошибка Wi-Fi TCP: ${e.message ?: e}")))
            } finally {
                if (markedInFlight) {
                    synchronized(handoffLock) {
                        if (inFlightFromBackground == fromBackground) {
                            inFlightFromBackground = null
                        }
                    }
                }
            }
        }
        if (!scheduled) {
            dispatchResult(completion, Result.failure(M73BleError.NotConnected()))
        }
    }

    fun disconnect(completion: (() -> Unit)? = null) {
        connGen.incrementAndGet()
        abortPendingConnectSocket()
        // Закрываем сокет немедленно, чтобы прервать возможный блокирующий read/connect
        closeResources(explicit = true, notify = false)
        val scheduled = safeExecuteIo {
            closeResources(explicit = true, notify = false)
            completion?.let { cb -> safeExecuteCallback(cb) }
        }
        if (!scheduled) {
            completion?.invoke()
        }
    }

    fun destroy() {
        destroyedFlag.set(true)
        connGen.incrementAndGet()
        abortPendingConnectSocket()
        closeResources(explicit = true, notify = false)
        ioExecutor.shutdownNow()
        callbackExecutor.shutdownNow()
    }

    private fun closeResources(explicit: Boolean, notify: Boolean) {
        val wasConnected = connectedFlag.getAndSet(false)
        unregisterWifiLossWatcher()
        val oldIn: InputStream?
        val oldOut: OutputStream?
        val oldSock: Socket?
        synchronized(stateLock) {
            oldIn = inputStream
            oldOut = outputStream
            oldSock = socket
            inputStream = null
            outputStream = null
            socket = null
            connectedInfo = null
        }
        synchronized(handoffLock) {
            backgroundSessionActive = false
            inFlightFromBackground = null
            drainUntilMonoMs = 0L
            handoffGen += 1L
        }
        try { oldIn?.close() } catch (_: Exception) {}
        try { oldOut?.close() } catch (_: Exception) {}
        try { oldSock?.close() } catch (_: Exception) {}
        if (notify && wasConnected && !destroyedFlag.get()) {
            safeExecuteCallback { onDisconnect?.invoke(explicit) }
        }
    }

    private fun parseNumericIpv4(host: String): InetAddress? {
        val parts = host.split('.')
        if (parts.size != 4) return null
        val bytes = ByteArray(4)
        for (i in 0 until 4) {
            val part = parts[i]
            if (part.isEmpty() || part.length > 3 || !part.all { it in '0'..'9' }) return null
            val num = part.toIntOrNull() ?: return null
            if (num !in 0..255) return null
            bytes[i] = num.toByte()
        }
        return try {
            InetAddress.getByAddress(host, bytes)
        } catch (_: Exception) {
            null
        }
    }

    private fun <T> dispatchResult(cb: (Result<T>) -> Unit, value: Result<T>) {
        if (destroyedFlag.get() || callbackExecutor.isShutdown) {
            try { cb(value) } catch (_: Exception) {}
            return
        }
        try {
            callbackExecutor.execute { cb(value) }
        } catch (_: RejectedExecutionException) {
            try { cb(value) } catch (_: Exception) {}
        }
    }
}
