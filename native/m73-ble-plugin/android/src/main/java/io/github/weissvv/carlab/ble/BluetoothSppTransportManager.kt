package io.github.weissvv.carlab.ble

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Context
import android.os.SystemClock
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

data class SppDeviceInfo(
    val id: String,
    val name: String,
    val bonded: Boolean = true
)

/**
 * Нативный транспорт Bluetooth Classic SPP (RFCOMM UUID 00001101-0000-1000-8000-00805F9B34FB)
 * для ELM327 v1.5 / OBDLink / vLinker Classic на Android.
 * Использует выделенный блокирующий reader-поток для мгновенной детекции EOF / обрыва RFCOMM
 * без холостого polling через available() + Thread.sleep().
 */
class BluetoothSppTransportManager(private val appContext: Context) : ElmTransport {

    companion object {
        val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
        private val OBD_NAME_REGEX = Regex("OBD|ELM|V-?LINK|VGATE|KONNWEI|VEEPEAK|IOS|CAR|ECU|DIAG|STN|SCAN|BT", RegexOption.IGNORE_CASE)
        private const val MAX_RX_BUFFER_BYTES = 65536
        private const val MAX_WRITE_CHUNK_BYTES = 17
        private const val INTER_CHUNK_DELAY_MS = 6L
        private const val RESPONSE_PENDING_TIMEOUT_MS = 5000L
        private const val MAX_PENDING78_EXTENSIONS = 4
        private const val TIMEOUT_RESYNC_DELAY_MS = 220L
    }

    @Volatile
    var onLog: ((level: String, message: String) -> Unit)? = null

    @Volatile
    var onDisconnect: ((explicit: Boolean) -> Unit)? = null

    private val ioExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "M73SppIO").apply { isDaemon = true }
    }
    private val callbackExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "M73SppCallback").apply { isDaemon = true }
    }

    private val stateLock = Any()
    private var socket: BluetoothSocket? = null
    private var connectingSocket: BluetoothSocket? = null
    private var inputStream: InputStream? = null
    private var outputStream: OutputStream? = null
    private var readerThread: Thread? = null
    private var connectedInfo: SppDeviceInfo? = null

    // Синхронизированный RX-буфер, наполняемый блокирующим reader-потоком
    private val rxLock = Object()
    private val rxRing = ArrayDeque<Byte>(512)
    private var rxEof = false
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

    val connectedDeviceInfo: SppDeviceInfo?
        get() = synchronized(stateLock) { connectedInfo }

    override val consecutiveZeroRxTimeouts: Int
        get() = zeroRxCounter.get()

    private fun getBluetoothAdapter(): BluetoothAdapter? {
        val mgr = appContext.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
        return mgr?.adapter
    }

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

    @SuppressLint("MissingPermission")
    fun listBondedDevicesAsync(completion: (Result<List<SppDeviceInfo>>) -> Unit) {
        val scheduled = safeExecuteIo {
            val adapter = getBluetoothAdapter()
            if (adapter == null) {
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Bluetooth-адаптер недоступен на устройстве")))
                return@safeExecuteIo
            }
            if (!adapter.isEnabled) {
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Bluetooth выключен. Включите Bluetooth в настройках Android.")))
                return@safeExecuteIo
            }
            val bonded = try {
                adapter.bondedDevices ?: emptySet()
            } catch (_: SecurityException) {
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Нет разрешения BLUETOOTH_CONNECT для чтения сопряжённых устройств.")))
                return@safeExecuteIo
            }
            val list = bonded
                .map { dev ->
                    val name = try { dev.name } catch (_: SecurityException) { null }
                    SppDeviceInfo(
                        id = dev.address,
                        name = name?.takeIf { it.isNotBlank() } ?: dev.address,
                        bonded = true
                    )
                }
                .sortedWith(
                    compareByDescending<SppDeviceInfo> { OBD_NAME_REGEX.containsMatchIn(it.name) }
                        .thenBy { it.name.lowercase(Locale.US) }
                )
            dispatchResult(completion, Result.success(list))
        }
        if (!scheduled) {
            dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("BT Classic SPP транспорт остановлен")))
        }
    }

    private fun abortPendingConnectSocket() {
        val pending: BluetoothSocket?
        synchronized(stateLock) {
            pending = connectingSocket
            connectingSocket = null
        }
        try { pending?.close() } catch (_: Exception) {}
    }

    private fun startReaderThread(inSt: InputStream, myGen: Long) {
        synchronized(rxLock) {
            rxRing.clear()
            rxEof = false
        }
        val t = Thread({
            val buf = ByteArray(256)
            try {
                while (!Thread.currentThread().isInterrupted && connGen.get() == myGen && connectedFlag.get()) {
                    val n = inSt.read(buf)
                    if (n < 0) {
                        break
                    }
                    if (n > 0) {
                        synchronized(rxLock) {
                            for (i in 0 until n) {
                                val b = buf[i]
                                if (rxRing.size < MAX_RX_BUFFER_BYTES) {
                                    rxRing.addLast(b)
                                } else if (b == 0x3E.toByte() && rxRing.isNotEmpty()) {
                                    // Сохраняем промпт '>' даже при переполнении буфера, чтобы команда не зависла до timeoutMs
                                    rxRing.removeLast()
                                    rxRing.addLast(b)
                                }
                            }
                            rxLock.notifyAll()
                        }
                    }
                }
            } catch (_: IOException) {
                // Обрыв RFCOMM или явное закрытие сокета
            } catch (_: Exception) {
            } finally {
                synchronized(rxLock) {
                    rxEof = true
                    rxLock.notifyAll()
                }
                // Если обрыв произошёл неожиданно (connGen не сменился, и флаг ещё активен)
                if (connGen.get() == myGen && connectedFlag.get() && !destroyedFlag.get()) {
                    closeResources(explicit = false, notify = true)
                }
            }
        }, "M73SppReader-$myGen").apply { isDaemon = true }
        synchronized(stateLock) {
            readerThread = t
        }
        t.start()
    }

    @SuppressLint("MissingPermission")
    fun connect(address: String, timeoutMs: Int, completion: (Result<SppDeviceInfo>) -> Unit) {
        val normalizedAddr = address.trim().uppercase(Locale.US)
        val myGen = connGen.incrementAndGet()
        abortPendingConnectSocket()

        val scheduled = safeExecuteIo {
            if (connGen.get() != myGen || destroyedFlag.get()) {
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Подключение BT Classic SPP отменено")))
                return@safeExecuteIo
            }
            closeResources(explicit = true, notify = false)
            val adapter = getBluetoothAdapter()
            if (adapter == null) {
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Bluetooth-адаптер недоступен на устройстве")))
                return@safeExecuteIo
            }
            if (!adapter.isEnabled) {
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Bluetooth выключен. Включите Bluetooth в настройках Android.")))
                return@safeExecuteIo
            }
            if (!BluetoothAdapter.checkBluetoothAddress(normalizedAddr)) {
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Некорректный MAC-адрес BT Classic: $address")))
                return@safeExecuteIo
            }
            val device: BluetoothDevice = try {
                adapter.getRemoteDevice(normalizedAddr)
            } catch (_: IllegalArgumentException) {
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Некорректный MAC-адрес BT Classic: $address")))
                return@safeExecuteIo
            }

            try {
                try {
                    if (adapter.isDiscovering) adapter.cancelDiscovery()
                } catch (_: SecurityException) {
                }

                val devName = try { device.name } catch (_: SecurityException) { null } ?: normalizedAddr
                emitLog("info", "Подключение BT Classic SPP к \"$devName\" ($normalizedAddr)...")

                val totalTimeoutMs = timeoutMs.coerceIn(3000, 25000)
                val deadlineMono = SystemClock.elapsedRealtime() + totalTimeoutMs
                val primaryAttemptTimeoutMs = (totalTimeoutMs / 2).coerceAtLeast(2500)
                var connectedSocket: BluetoothSocket? = null
                var lastErr: Exception? = null

                fun remainingAttemptTimeout(capMs: Int): Int {
                    val left = (deadlineMono - SystemClock.elapsedRealtime()).toInt()
                    if (left <= 0) return 0
                    return left.coerceAtMost(capMs.coerceAtLeast(1000)).coerceAtLeast(800)
                }

                // 1) Стандартный защищённый RFCOMM SPP канал
                if (connGen.get() == myGen && !destroyedFlag.get()) {
                    val t = remainingAttemptTimeout(primaryAttemptTimeoutMs)
                    if (t > 0) {
                        try {
                            val s = device.createRfcommSocketToServiceRecord(SPP_UUID)
                            connectSocketWithTimeout(s, t, myGen)
                            connectedSocket = s
                        } catch (e: Exception) {
                            lastErr = e
                        }
                    }
                }

                // 2) Fallback: незащищённый RFCOMM SPP (часто требуется клонам ELM327 v1.5)
                if (connectedSocket == null && connGen.get() == myGen && !destroyedFlag.get()) {
                    val t = remainingAttemptTimeout(primaryAttemptTimeoutMs)
                    if (t > 0) {
                        try {
                            val s = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID)
                            connectSocketWithTimeout(s, t, myGen)
                            connectedSocket = s
                        } catch (e: Exception) {
                            lastErr = e
                        }
                    }
                }

                // 3) Fallback: прямой RFCOMM канал 1 (защищённый), если SDP-поиск UUID не сработал
                if (connectedSocket == null && connGen.get() == myGen && !destroyedFlag.get()) {
                    val t = remainingAttemptTimeout(3500)
                    if (t > 0) {
                        val s = createDirectRfcommSocket(device, channel = 1, insecure = false)
                        if (s != null) {
                            try {
                                connectSocketWithTimeout(s, t, myGen)
                                connectedSocket = s
                            } catch (e: Exception) {
                                lastErr = e
                            }
                        }
                    }
                }

                // 4) Fallback: прямой RFCOMM канал 1 (незащищённый) для бюджетных SPP-адаптеров
                if (connectedSocket == null && connGen.get() == myGen && !destroyedFlag.get()) {
                    val t = remainingAttemptTimeout(3500)
                    if (t > 0) {
                        val s = createDirectRfcommSocket(device, channel = 1, insecure = true)
                        if (s != null) {
                            try {
                                connectSocketWithTimeout(s, t, myGen)
                                connectedSocket = s
                            } catch (e: Exception) {
                                lastErr = e
                            }
                        }
                    }
                }

                if (connGen.get() != myGen || destroyedFlag.get()) {
                    try { connectedSocket?.close() } catch (_: Exception) {}
                    throw IOException("Подключение BT Classic SPP отменено")
                }

                if (connectedSocket == null) {
                    throw lastErr ?: IOException("Не удалось открыть RFCOMM SPP-канал")
                }

                val inStream = connectedSocket.inputStream
                val outStream = connectedSocket.outputStream
                val info = SppDeviceInfo(id = normalizedAddr, name = devName, bonded = true)
                synchronized(stateLock) {
                    connectingSocket = null
                    socket = connectedSocket
                    inputStream = inStream
                    outputStream = outStream
                    connectedInfo = info
                }
                zeroRxCounter.set(0)
                connectedFlag.set(true)
                startReaderThread(inStream, myGen)
                emitLog("info", "BT Classic SPP подключён: $devName")
                dispatchResult(completion, Result.success(info))
            } catch (e: Exception) {
                closeResources(explicit = true, notify = false)
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Ошибка подключения BT Classic SPP: ${e.message ?: e}")))
            }
        }
        if (!scheduled) {
            dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("BT Classic SPP транспорт остановлен")))
        }
    }

    private fun createDirectRfcommSocket(
        device: BluetoothDevice,
        channel: Int,
        insecure: Boolean
    ): BluetoothSocket? {
        return try {
            val methodName = if (insecure) "createInsecureRfcommSocket" else "createRfcommSocket"
            val method = device.javaClass.getMethod(methodName, Int::class.javaPrimitiveType)
            method.invoke(device, channel) as? BluetoothSocket
        } catch (_: Exception) {
            null
        }
    }

    @Throws(IOException::class)
    private fun writePayloadChunked(outSt: OutputStream, payload: ByteArray) {
        if (payload.size <= MAX_WRITE_CHUNK_BYTES) {
            outSt.write(payload)
            outSt.flush()
            return
        }
        var offset = 0
        while (offset < payload.size) {
            if (!connectedFlag.get()) {
                throw IOException("BT Classic SPP поток закрыт адаптером")
            }
            val chunkLen = minOf(MAX_WRITE_CHUNK_BYTES, payload.size - offset)
            outSt.write(payload, offset, chunkLen)
            outSt.flush()
            offset += chunkLen
            if (offset < payload.size) {
                try {
                    Thread.sleep(INTER_CHUNK_DELAY_MS)
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                    throw IOException("Передача команды BT Classic SPP прервана")
                }
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun connectSocketWithTimeout(sock: BluetoothSocket, timeoutMs: Int, myGen: Long) {
        val safeTimeout = timeoutMs.coerceIn(2000, 15000).toLong()
        synchronized(stateLock) {
            if (connGen.get() != myGen || destroyedFlag.get()) {
                try { sock.close() } catch (_: Exception) {}
                throw IOException("Подключение BT Classic SPP отменено")
            }
            connectingSocket = sock
        }
        val connectExec = Executors.newSingleThreadExecutor { r ->
            Thread(r, "M73SppConnect").apply { isDaemon = true }
        }
        val future = connectExec.submit {
            sock.connect()
        }
        try {
            future.get(safeTimeout, TimeUnit.MILLISECONDS)
        } catch (e: Exception) {
            try { sock.close() } catch (_: Exception) {}
            future.cancel(true)
            throw e
        } finally {
            synchronized(stateLock) {
                if (connectingSocket === sock) connectingSocket = null
            }
            connectExec.shutdownNow()
        }
    }

    override fun setBackgroundSessionActive(active: Boolean) {
        synchronized(rxLock) {
            val wasActive = backgroundSessionActive
            backgroundSessionActive = active
            if (!active && wasActive) {
                drainUntilMonoMs = 0L
                rxRing.clear()
            }
            rxLock.notifyAll()
        }
    }

    override fun interruptForegroundPendingForBackground(needsDrainDelay: Boolean) {
        synchronized(rxLock) {
            backgroundSessionActive = true
            handoffGen += 1L
            if (inFlightFromBackground == false && needsDrainDelay) {
                drainUntilMonoMs = SystemClock.elapsedRealtime() + 450L
            }
            rxLock.notifyAll()
        }
    }

    override fun interruptBackgroundPendingForForeground() {
        synchronized(rxLock) {
            backgroundSessionActive = false
            handoffGen += 1L
            if (inFlightFromBackground == true) {
                drainUntilMonoMs = SystemClock.elapsedRealtime() + 450L
            }
            rxLock.notifyAll()
        }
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
            synchronized(rxLock) {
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

            val outSt: OutputStream?
            synchronized(stateLock) {
                outSt = outputStream
            }
            if (!connectedFlag.get() || outSt == null) {
                dispatchResult(completion, Result.failure(M73BleError.NotConnected()))
                return@safeExecuteIo
            }

            val payload = (command + "\r").toByteArray(StandardCharsets.UTF_8)
            var markedInFlight = false

            try {
                // Ожидание дренажа при смене FG↔BG и очистка остаточного мусора из RX-буфера
                var handoffCancelled = false
                synchronized(rxLock) {
                    if (rxEof || !connectedFlag.get()) {
                        throw IOException("BT Classic SPP поток закрыт адаптером")
                    }
                    if (fromBackground != backgroundSessionActive || handoffGen != myHandoffGen) {
                        handoffCancelled = true
                    } else if (drainUntilMonoMs > 0L) {
                        while (true) {
                            var sawPrompt = false
                            while (rxRing.isNotEmpty()) {
                                if (rxRing.removeFirst() == 0x3E.toByte()) {
                                    sawPrompt = true
                                }
                            }
                            if (sawPrompt) {
                                drainUntilMonoMs = 0L
                                break
                            }
                            if (rxEof || !connectedFlag.get()) {
                                throw IOException("BT Classic SPP поток закрыт адаптером")
                            }
                            if (fromBackground != backgroundSessionActive || handoffGen != myHandoffGen) {
                                handoffCancelled = true
                                break
                            }
                            val remainDrain = drainUntilMonoMs - SystemClock.elapsedRealtime()
                            if (remainDrain <= 0L) {
                                drainUntilMonoMs = 0L
                                break
                            }
                            try {
                                rxLock.wait(remainDrain.coerceAtMost(100L))
                            } catch (_: InterruptedException) {
                                Thread.currentThread().interrupt()
                                handoffCancelled = true
                                break
                            }
                        }
                    }
                    if (!handoffCancelled) {
                        if (rxEof || !connectedFlag.get()) {
                            throw IOException("BT Classic SPP поток закрыт адаптером")
                        }
                        rxRing.clear()
                        inFlightFromBackground = fromBackground
                        markedInFlight = true
                    }
                }
                if (handoffCancelled) {
                    dispatchResult(completion, Result.failure(M73BleError.BgHandoff()))
                    return@safeExecuteIo
                }

                val startMono = SystemClock.elapsedRealtime()
                var deadline = startMono + timeoutMs.coerceIn(200, 15000).toLong()

                writePayloadChunked(outSt, payload)

                val acc = ByteArrayOutputStream(256)
                var gotPrompt = false
                var receivedAny = false
                var pending78Count = 0
                var pending78Extended = false
                var pending78SeenLen = 0
                var finalResponse = ""

                synchronized(rxLock) {
                    while (true) {
                        if (rxEof || !connectedFlag.get()) {
                            throw IOException("BT Classic SPP поток закрыт адаптером")
                        }
                        if (fromBackground != backgroundSessionActive || handoffGen != myHandoffGen) {
                            rxRing.clear()
                            handoffCancelled = true
                            break
                        }
                        while (rxRing.isNotEmpty()) {
                            val b = rxRing.removeFirst()
                            receivedAny = true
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
                        if (rxEof || !connectedFlag.get()) {
                            throw IOException("BT Classic SPP поток закрыт адаптером")
                        }
                        val remain = deadline - SystemClock.elapsedRealtime()
                        if (remain <= 0L) break
                        try {
                            rxLock.wait(remain.coerceAtMost(100L))
                        } catch (_: InterruptedException) {
                            Thread.currentThread().interrupt()
                            break
                        }
                    }
                }

                if (handoffCancelled) {
                    dispatchResult(completion, Result.failure(M73BleError.BgHandoff()))
                    return@safeExecuteIo
                }

                val rtt = (SystemClock.elapsedRealtime() - startMono).toInt().coerceAtLeast(1)
                if (!gotPrompt) {
                    synchronized(rxLock) {
                        rxRing.clear()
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
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Ошибка обмена BT Classic SPP: ${e.message ?: e}")))
            } finally {
                if (markedInFlight) {
                    synchronized(rxLock) {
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
        val oldIn: InputStream?
        val oldOut: OutputStream?
        val oldSock: BluetoothSocket?
        val oldReader: Thread?
        synchronized(stateLock) {
            oldIn = inputStream
            oldOut = outputStream
            oldSock = socket
            oldReader = readerThread
            inputStream = null
            outputStream = null
            socket = null
            readerThread = null
            connectedInfo = null
        }
        synchronized(rxLock) {
            rxEof = true
            rxRing.clear()
            backgroundSessionActive = false
            inFlightFromBackground = null
            drainUntilMonoMs = 0L
            handoffGen += 1L
            rxLock.notifyAll()
        }
        try { oldReader?.interrupt() } catch (_: Exception) {}
        try { oldIn?.close() } catch (_: Exception) {}
        try { oldOut?.close() } catch (_: Exception) {}
        try { oldSock?.close() } catch (_: Exception) {}
        if (notify && wasConnected && !destroyedFlag.get()) {
            safeExecuteCallback { onDisconnect?.invoke(explicit) }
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
