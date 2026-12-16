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
class BluetoothSppTransportManager(private val appContext: Context) {

    companion object {
        val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
        private val OBD_NAME_REGEX = Regex("OBD|ELM|V-?LINK|VGATE|KONNWEI|VEEPEAK|IOS|CAR|ECU|DIAG|STN|SCAN|BT", RegexOption.IGNORE_CASE)
        private const val MAX_RX_BUFFER_BYTES = 65536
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

    private val connectedFlag = AtomicBoolean(false)
    private val destroyedFlag = AtomicBoolean(false)
    private val zeroRxCounter = AtomicInteger(0)
    private val connGen = AtomicLong(0L)

    val isConnected: Boolean
        get() = connectedFlag.get()

    val connectedDeviceInfo: SppDeviceInfo?
        get() = synchronized(stateLock) { connectedInfo }

    val consecutiveZeroRxTimeouts: Int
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
                                if (rxRing.size < MAX_RX_BUFFER_BYTES) {
                                    rxRing.addLast(buf[i])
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
                val attemptTimeoutMs = (totalTimeoutMs / 2).coerceAtLeast(2500)
                var connectedSocket: BluetoothSocket? = null
                var lastErr: Exception? = null

                // 1) Стандартный защищённый RFCOMM SPP канал
                if (connGen.get() == myGen && !destroyedFlag.get()) {
                    try {
                        val s = device.createRfcommSocketToServiceRecord(SPP_UUID)
                        connectSocketWithTimeout(s, attemptTimeoutMs, myGen)
                        connectedSocket = s
                    } catch (e: Exception) {
                        lastErr = e
                    }
                }

                // 2) Fallback: незащищённый RFCOMM SPP (часто требуется клонам ELM327 v1.5)
                if (connectedSocket == null && connGen.get() == myGen && !destroyedFlag.get()) {
                    try {
                        val s = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID)
                        connectSocketWithTimeout(s, attemptTimeoutMs, myGen)
                        connectedSocket = s
                    } catch (e: Exception) {
                        lastErr = e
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

    fun send(command: String, timeoutMs: Int, completion: (Result<CommandResponse>) -> Unit) {
        val scheduled = safeExecuteIo {
            val outSt: OutputStream?
            synchronized(stateLock) {
                outSt = outputStream
            }
            if (!connectedFlag.get() || outSt == null) {
                dispatchResult(completion, Result.failure(M73BleError.NotConnected()))
                return@safeExecuteIo
            }

            val startMono = SystemClock.elapsedRealtime()
            val deadline = startMono + timeoutMs.coerceIn(200, 15000).toLong()
            val payload = (command + "\r").toByteArray(StandardCharsets.UTF_8)

            try {
                // Очищаем остаточный мусор из RX-буфера перед новой командой
                synchronized(rxLock) {
                    if (rxEof) {
                        throw IOException("BT Classic SPP поток закрыт адаптером")
                    }
                    rxRing.clear()
                }

                outSt.write(payload)
                outSt.flush()

                val acc = ByteArrayOutputStream(256)
                var gotPrompt = false
                var receivedAny = false

                synchronized(rxLock) {
                    while (true) {
                        while (rxRing.isNotEmpty()) {
                            val b = rxRing.removeFirst()
                            receivedAny = true
                            if (b == 0x3E.toByte()) {
                                gotPrompt = true
                                break
                            }
                            if (b != 0x00.toByte() && acc.size() < MAX_RX_BUFFER_BYTES) {
                                acc.write(b.toInt())
                            }
                        }
                        if (gotPrompt) break
                        if (rxEof || !connectedFlag.get()) {
                            throw IOException("BT Classic SPP поток закрыт адаптером")
                        }
                        val remain = deadline - SystemClock.elapsedRealtime()
                        if (remain <= 0L) break
                        try {
                            rxLock.wait(remain.coerceAtMost(200L))
                        } catch (_: InterruptedException) {
                            Thread.currentThread().interrupt()
                            break
                        }
                    }
                }

                val rtt = (SystemClock.elapsedRealtime() - startMono).toInt().coerceAtLeast(1)
                if (!gotPrompt) {
                    val zCount = if (!receivedAny) {
                        zeroRxCounter.incrementAndGet()
                    } else {
                        zeroRxCounter.set(0)
                        0
                    }
                    dispatchResult(completion, Result.failure(M73BleError.Timeout(command, zCount)))
                    return@safeExecuteIo
                }

                zeroRxCounter.set(0)
                val text = acc.toString("ISO-8859-1").trim()
                dispatchResult(completion, Result.success(CommandResponse(response = text, rttMs = rtt, zeroRxTimeouts = 0)))
            } catch (e: IOException) {
                closeResources(explicit = false, notify = true)
                dispatchResult(completion, Result.failure(M73BleError.Disconnected()))
            } catch (e: Exception) {
                dispatchResult(completion, Result.failure(M73BleError.PortDiscoveryFailed("Ошибка обмена BT Classic SPP: ${e.message ?: e}")))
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
