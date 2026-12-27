package io.github.weissvv.carlab.ble

import android.annotation.SuppressLint
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.le.BluetoothLeScanner
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import androidx.core.location.LocationManagerCompat
import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit

data class M73BleProfile(
    val name: String,
    val serviceUUID: UUID,
    val txUUID: UUID,
    val rxUUID: UUID
)

data class PollingStreamConfig(
    val primaryCmd: String,
    val primaryTarget: String = "2101",
    val expectedHeader: String = "6101",
    val minHexLen: Int = 148,
    val syncCmd: String? = null,
    val syncTarget: String? = null,
    val syncHeader: String? = null,
    val syncMinHexLen: Int = 148,
    val syncIntervalMs: Long = 0L,
    val timeoutMs: Int = 1200,
    val allowCrRepeat: Boolean = true
)

data class CommandResponse(
    val response: String,
    val rttMs: Int,
    val zeroRxTimeouts: Int
)

data class ConnectedDeviceInfo(
    val id: String,
    val name: String
)

class BleTransportManager(private val context: Context) : ElmTransport {

    companion object {
        private val CCCD_UUID: UUID = UUID.fromString("00002902-0000-1000-8000-00805F9B34FB")
        private const val GATT_WRITE_SUCCESS = 0
        private const val GATT_WRITE_BUSY = 201
        private const val GATT_ERROR_133 = 133
        private const val SAFE_WRITE_CHUNK_BYTES = 17
        private const val MAX_RX_BUFFER_BYTES = 65_536
        private const val SCAN_EMIT_THROTTLE_MS = 600L
        private const val RESPONSE_PENDING_TIMEOUT_MS = 5000
        private const val MAX_PENDING78_EXTENSIONS = 4

        private fun isHexString(str: String): Boolean {
            if (str.isEmpty()) return false
            for (ch in str) {
                val ok = (ch in '0'..'9') || (ch in 'A'..'F')
                if (!ok) return false
            }
            return true
        }

        private fun isSinglePending78Line(compactHex: String): Boolean {
            var clean = compactHex
            while (clean.length > 6 && clean.startsWith("FF")) {
                clean = clean.substring(2)
            }
            if (!isHexString(clean)) return false
            val len = clean.length
            if (len >= 6 && len % 6 == 0) {
                var allPlain = true
                var i = 0
                while (i < len) {
                    if (clean[i] != '7' || clean[i + 1] != 'F' || clean[i + 4] != '7' || clean[i + 5] != '8') {
                        allPlain = false
                        break
                    }
                    i += 6
                }
                if (allPlain) return true
            }
            if (len == 14 && clean.startsWith("83") && clean.substring(6, 8) == "7F" && clean.substring(10, 12) == "78") {
                return true
            }
            if (len == 16 && clean.startsWith("80") && clean.substring(6, 10) == "037F" && clean.substring(12, 14) == "78") {
                return true
            }
            if (len in 11..19 && len % 2 == 1 && clean[0] in '0'..'7' && clean.substring(3, 7) == "037F" && clean.substring(9, 11) == "78") {
                return true
            }
            if (len in 16..24 && len % 2 == 0 && (clean[0] == '0' || clean[0] == '1') && clean.substring(8, 12) == "037F" && clean.substring(14, 16) == "78") {
                return true
            }
            if (len in 8..16 && len % 2 == 0 && clean.startsWith("037F") && clean.substring(6, 8) == "78") {
                return true
            }
            return false
        }

        internal fun isOnlyPending78Response(raw: String): Boolean {
            if (raw.isEmpty()) return false
            val upper = raw.replace(">", "").uppercase(Locale.US)
            if (!upper.contains("7F") || !upper.contains("78")) return false
            val lines = upper.split('\r', '\n')
            var matchedAny = false
            for (rawLine in lines) {
                val line = rawLine.trim()
                if (line.isEmpty()) continue
                val compact = line.filterNot { it.isWhitespace() }
                if (compact.isEmpty()) continue
                if ((compact.startsWith("SEARCHING") && compact.removePrefix("SEARCHING").all { it == '.' }) ||
                    (compact.startsWith("BUSINIT") && compact.endsWith("OK"))
                ) {
                    continue
                }
                if (!isSinglePending78Line(compact)) {
                    return false
                }
                matchedAny = true
            }
            return matchedAny
        }

        val candidateProfiles: List<M73BleProfile> = listOf(
            M73BleProfile(
                name = "FFF0 (Стандартный SPP BLE)",
                serviceUUID = UUID.fromString("0000FFF0-0000-1000-8000-00805F9B34FB"),
                txUUID = UUID.fromString("0000FFF2-0000-1000-8000-00805F9B34FB"),
                rxUUID = UUID.fromString("0000FFF1-0000-1000-8000-00805F9B34FB")
            ),
            M73BleProfile(
                name = "FFE0 (HM-10 / CC2541)",
                serviceUUID = UUID.fromString("0000FFE0-0000-1000-8000-00805F9B34FB"),
                txUUID = UUID.fromString("0000FFE1-0000-1000-8000-00805F9B34FB"),
                rxUUID = UUID.fromString("0000FFE1-0000-1000-8000-00805F9B34FB")
            ),
            M73BleProfile(
                name = "Nordic UART",
                serviceUUID = UUID.fromString("6E400001-B5A3-F393-E0A9-E50E24DCCA9E"),
                txUUID = UUID.fromString("6E400002-B5A3-F393-E0A9-E50E24DCCA9E"),
                rxUUID = UUID.fromString("6E400003-B5A3-F393-E0A9-E50E24DCCA9E")
            ),
            M73BleProfile(
                name = "18F0 (OBDLink)",
                serviceUUID = UUID.fromString("000018F0-0000-1000-8000-00805F9B34FB"),
                txUUID = UUID.fromString("00002AF0-0000-1000-8000-00805F9B34FB"),
                rxUUID = UUID.fromString("00002AF1-0000-1000-8000-00805F9B34FB")
            )
        )

        private val candidateServiceUuidSet: Set<UUID> = candidateProfiles.map { it.serviceUUID }.toSet()

        private val diagnosticNamePrefixes = listOf(
            "OBD", "OBDII", "IOS", "VIECAR", "V-LINK", "VLINKER", "VEEPEAK",
            "VGATE", "ELM", "ICAR", "KONNWEI", "CARISTA", "ANDROID", "K-LINE",
            "BT05", "MLT-BT05", "JDY-", "AT-09", "BLE", "V1.5", "M73"
        )

        private val ignoredServicePrefixes = listOf("00001800", "00001801", "0000180A", "0000180F", "1800", "1801", "180A", "180F")
    }

    private enum class CrRepeatState {
        DISABLED,
        UNTESTED,
        SUPPORTED
    }

    private class QueuedCommand(
        val command: String,
        val timeoutMs: Int,
        val fromBackground: Boolean,
        val gen: Int,
        val isStream: Boolean = false,
        val streamGen: Long = 0L,
        val streamTarget: String = "",
        val expectedHeader: String = "",
        val minHexLen: Int = 0,
        val isCrProbe: Boolean = false,
        val completion: ((Result<CommandResponse>) -> Unit)? = null
    ) {
        var timeoutRunnable: Runnable? = null
        var startMonoMs: Long = 0L
        var rxAtStart: Long = 0L
        var pending78Count: Int = 0
        var pending78Extended: Boolean = false
        var pending78SeenLen: Int = 0
        var settled: Boolean = false
    }

    private data class ChunkWriteState(
        val payload: ByteArray,
        var offset: Int,
        val chunkSize: Int,
        val writeType: Int,
        val commandRef: QueuedCommand,
        var awaitingCallback: Boolean = false,
        var chunkSeq: Int = 0,
        var fallbackRunnable: Runnable? = null,
        var retryRunnable: Runnable? = null
    )

    private data class ScanEmitRecord(
        val atMonoMs: Long,
        val rssi: Int,
        val name: String
    )

    private val bleThread = HandlerThread("M73BleThread").apply { start() }
    private val bleHandler = Handler(bleThread.looper)
    private val mainHandler = Handler(Looper.getMainLooper())
    // Однопоточный executor гарантирует строгий FIFO-порядок для pollFrame / pollError / send / streamStopWaiters
    private val callbackExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "M73BleCb").apply { isDaemon = true }
    }
    private val stateSnapshotLock = Any()

    private val bluetoothManager: BluetoothManager? =
        context.getSystemService(Context.BLUETOOTH_SERVICE) as? BluetoothManager
    private val bluetoothAdapter: BluetoothAdapter?
        get() = bluetoothManager?.adapter

    private val discoveredDevices = HashMap<String, BluetoothDevice>()
    private val discoveredDeviceNames = HashMap<String, String>()
    private val lastScanEmitByMac = HashMap<String, ScanEmitRecord>()
    private var scanShowAll = false
    private var isScanning = false
    private var activeScanner: BluetoothLeScanner? = null

    private var connGen = 0
    private var activeGatt: BluetoothGatt? = null
    private var activeDeviceId: String? = null
    private var activeDeviceName: String? = null
    private var txCharacteristic: BluetoothGattCharacteristic? = null
    private var rxCharacteristic: BluetoothGattCharacteristic? = null
    private var gattConnected = false
    private var portReady = false
    private var portBoundForDiscovery = false

    private var forceWriteWithResponse = false
    private var maxWritePayload = 20
    private val encodedCmdCache = HashMap<String, ByteArray>()
    private var activeChunkWrite: ChunkWriteState? = null
    private var inFlightWriteCmdRef: QueuedCommand? = null
    private var inFlightWriteChunkSeq: Int = 0
    private var inFlightWriteType: Int = BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
    private var observedNoResponseWriteCallback: Boolean = false
    private var staleNoResponseCallbacksExpected: Int = 0

    private var connectTimeoutRunnable: Runnable? = null
    private var connectDelayRunnable: Runnable? = null
    private var mtuFallbackRunnable: Runnable? = null
    private var connectCompletion: ((Result<ConnectedDeviceInfo>) -> Unit)? = null
    private var connectTargetGatt: BluetoothGatt? = null
    private var connectTargetId: String? = null
    private var connectTargetName: String? = null
    private var connectTargetDevice: BluetoothDevice? = null
    private var connectGatt133Retried = false
    private var servicesDiscoveryStarted = false
    private var isUserDisconnecting = false

    private val pendingCommands = ArrayDeque<QueuedCommand>()
    private var activeCommand: QueuedCommand? = null
    private val rxData = ByteArrayOutputStream(256)
    private var needsResync = false
    private var resyncRunnable: Runnable? = null
    private var backgroundSessionActive = false
    private var drainingBgTransition = false
    private var bgDrainRunnable: Runnable? = null
    private var lastUnsolicitedRxMonoMs = 0L

    // 0-hop native polling stream (dispatched directly on bleHandler inside onCharacteristicChanged)
    private var streamActive = false
    private var streamConfig: PollingStreamConfig? = null
    private var streamGen = 0L
    private var streamLastSyncMonoMs = 0L
    private val streamStopWaiters = ArrayList<() -> Unit>()
    private var crRepeatState = CrRepeatState.DISABLED
    private var lastSentWireCmd: String? = null

    private var _consecutiveZeroRxTimeouts = 0
    private var _isConnectedSnapshot = false
    private var _connectedInfoSnapshot: ConnectedDeviceInfo? = null
    private var _zeroRxSnapshot = 0

    @Volatile
    var onDeviceFound: ((id: String, name: String, rssi: Int, matchedService: Boolean) -> Unit)? = null

    @Volatile
    var onLog: ((level: String, message: String) -> Unit)? = null

    @Volatile
    var onDisconnect: ((explicit: Boolean) -> Unit)? = null

    @Volatile
    var onStreamFrame: ((target: String, response: String, rttMs: Int, timestampMs: Long) -> Unit)? = null

    @Volatile
    var onStreamError: ((target: String, message: String, code: String, rawResponse: String, rttMs: Int, zeroRxTimeouts: Int) -> Unit)? = null

    private var btReceiverRegistered = false
    private val btStateReceiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
            if (intent?.action != BluetoothAdapter.ACTION_STATE_CHANGED) return
            val state = intent.getIntExtra(BluetoothAdapter.EXTRA_STATE, BluetoothAdapter.ERROR)
            if (state == BluetoothAdapter.STATE_OFF || state == BluetoothAdapter.STATE_TURNING_OFF) {
                bleHandler.post {
                    if (isScanning) {
                        stopScanLocked()
                    }
                    if (activeGatt != null || connectTargetGatt != null || connectCompletion != null) {
                        val wasConnected = (activeGatt != null && portReady)
                        connGen += 1
                        resetInternalStateLocked(
                            rejectMessage = "Bluetooth выключен",
                            clearPeripheral = true,
                            disconnectExisting = true
                        )
                        if (wasConnected) {
                            val cb = onDisconnect
                            mainHandler.post { cb?.invoke(false) }
                        }
                    }
                }
            }
        }
    }

    init {
        registerBluetoothStateReceiver()
    }

    override val consecutiveZeroRxTimeouts: Int
        get() = synchronized(stateSnapshotLock) { _zeroRxSnapshot }

    override val isConnected: Boolean
        get() = synchronized(stateSnapshotLock) { _isConnectedSnapshot }

    val connectedDeviceInfo: ConnectedDeviceInfo?
        get() = synchronized(stateSnapshotLock) { _connectedInfoSnapshot }

    private fun dispatchCallback(block: () -> Unit) {
        if (callbackExecutor.isShutdown) return
        try {
            callbackExecutor.execute(block)
        } catch (_: RejectedExecutionException) {
        }
    }

    private fun monotonicNowMs(): Long = SystemClock.elapsedRealtime()

    private fun syncSnapshotsLocked() {
        val connected = portReady && activeGatt != null && gattConnected && txCharacteristic != null && rxCharacteristic != null
        val info = if (connected && !activeDeviceId.isNullOrEmpty()) {
            ConnectedDeviceInfo(activeDeviceId!!, activeDeviceName ?: "ELM327 BLE")
        } else {
            null
        }
        val zeroRx = _consecutiveZeroRxTimeouts
        synchronized(stateSnapshotLock) {
            _isConnectedSnapshot = connected
            _connectedInfoSnapshot = info
            _zeroRxSnapshot = zeroRx
        }
    }

    private fun emitLog(level: String, message: String) {
        val cb = onLog ?: return
        mainHandler.post { cb(level, message) }
    }

    private fun registerBluetoothStateReceiver() {
        if (btReceiverRegistered) return
        try {
            val filter = IntentFilter(BluetoothAdapter.ACTION_STATE_CHANGED)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.registerReceiver(btStateReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
            } else {
                context.registerReceiver(btStateReceiver, filter)
            }
            btReceiverRegistered = true
        } catch (_: Exception) {
        }
    }

    fun destroy() {
        if (btReceiverRegistered) {
            try {
                context.unregisterReceiver(btStateReceiver)
            } catch (_: Exception) {
            }
            btReceiverRegistered = false
        }
        runOnBleSync {
            stopScanLocked()
            resetInternalStateLocked("Приложение закрыто", clearPeripheral = true, disconnectExisting = true)
        }
        try {
            bleThread.quitSafely()
        } catch (_: Exception) {
        }
        callbackExecutor.shutdownNow()
    }

    private fun checkBluetoothReadyError(): String? {
        val adapter = bluetoothAdapter
            ?: return "Bluetooth LE не поддерживается на этом устройстве."
        if (!adapter.isEnabled) {
            return "Bluetooth выключен. Включите Bluetooth в настройках Android."
        }
        return null
    }

    // MARK: - Scan

    private val leScanCallback = object : ScanCallback() {
        @SuppressLint("MissingPermission")
        override fun onScanResult(callbackType: Int, result: ScanResult?) {
            val res = result ?: return
            val device = res.device ?: return
            val rssi = res.rssi
            if (rssi == 127) return

            val recordName = try {
                res.scanRecord?.deviceName
            } catch (_: Exception) {
                null
            }
            val deviceName = try {
                device.name
            } catch (_: SecurityException) {
                null
            }
            val advName = (recordName ?: deviceName ?: "").trim()
            val upperName = advName.uppercase(Locale.US)
            val advServices = res.scanRecord?.serviceUuids?.map { it.uuid } ?: emptyList()
            val hasKnownService = advServices.any { candidateServiceUuidSet.contains(it) }
            val hasKnownPrefix = diagnosticNamePrefixes.any { upperName.startsWith(it) || upperName.contains(it) }
            val matched = hasKnownService || hasKnownPrefix

            bleHandler.post {
                if (!isScanning) return@post
                discoveredDevices[device.address] = device
                if (advName.isNotEmpty()) {
                    discoveredDeviceNames[device.address] = advName
                }
                if (!scanShowAll && !matched) return@post
                val displayName = (discoveredDeviceNames[device.address] ?: advName).ifEmpty { "BLE-устройство" }
                val id = device.address
                val nowMono = monotonicNowMs()
                val prev = lastScanEmitByMac[id]
                if (prev != null &&
                    (nowMono - prev.atMonoMs) < SCAN_EMIT_THROTTLE_MS &&
                    kotlin.math.abs(prev.rssi - rssi) < 3 &&
                    prev.name == displayName
                ) {
                    return@post
                }
                lastScanEmitByMac[id] = ScanEmitRecord(nowMono, rssi, displayName)
                val cb = onDeviceFound
                mainHandler.post { cb?.invoke(id, displayName, rssi, matched) }
            }
        }

        override fun onScanFailed(errorCode: Int) {
            bleHandler.post {
                isScanning = false
                emitLog("err", "Ошибка сканирования Android BLE (код $errorCode)")
            }
        }
    }

    @SuppressLint("MissingPermission")
    fun startScan(showAll: Boolean, completion: (Result<Unit>) -> Unit) {
        bleHandler.post {
            val errMsg = checkBluetoothReadyError()
            if (errMsg != null) {
                dispatchCallback { completion(Result.failure(M73BleError.ScanError(errMsg))) }
                return@post
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
                val lm = context.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
                if (lm != null && !LocationManagerCompat.isLocationEnabled(lm)) {
                    dispatchCallback {
                        completion(Result.failure(M73BleError.ScanError("Для поиска BLE на Android 6–11 включите системную Геолокацию (GPS) в шторке Android.")))
                    }
                    return@post
                }
            }
            val scanner = bluetoothAdapter?.bluetoothLeScanner
            if (scanner == null) {
                dispatchCallback {
                    completion(Result.failure(M73BleError.ScanError("BLE-сканер Android недоступен. Проверьте включение Bluetooth.")))
                }
                return@post
            }

            stopScanLocked()
            scanShowAll = showAll
            discoveredDevices.clear()
            lastScanEmitByMac.clear()
            activeScanner = scanner
            isScanning = true

            val settings = ScanSettings.Builder()
                .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
                .build()

            try {
                // Сканируем без жёсткого фильтра сервисов: многие ELM327 BLE не кладут FFF0 в advertisement
                scanner.startScan(null, settings, leScanCallback)
                dispatchCallback { completion(Result.success(Unit)) }
            } catch (se: SecurityException) {
                isScanning = false
                activeScanner = null
                dispatchCallback {
                    completion(Result.failure(M73BleError.ScanError("Нет разрешения Bluetooth для поиска адаптеров.")))
                }
            } catch (e: Exception) {
                isScanning = false
                activeScanner = null
                dispatchCallback {
                    completion(Result.failure(M73BleError.ScanError("Не удалось запустить поиск BLE: ${e.message ?: "ошибка"}")))
                }
            }
        }
    }

    fun stopScan() {
        bleHandler.post {
            stopScanLocked()
        }
    }

    @SuppressLint("MissingPermission")
    private fun stopScanLocked() {
        if (!isScanning && activeScanner == null) return
        isScanning = false
        val scanner = activeScanner
        activeScanner = null
        if (scanner != null && bluetoothAdapter?.isEnabled == true) {
            try {
                scanner.stopScan(leScanCallback)
            } catch (_: Exception) {
            }
        }
    }

    // MARK: - Connect / Disconnect

    @SuppressLint("MissingPermission")
    fun connect(deviceId: String, timeoutMs: Int = 12000, completion: (Result<ConnectedDeviceInfo>) -> Unit) {
        bleHandler.post {
            val errMsg = checkBluetoothReadyError()
            if (errMsg != null) {
                dispatchCallback { completion(Result.failure(M73BleError.ScanError(errMsg))) }
                return@post
            }
            val normalizedId = deviceId.trim().uppercase(Locale.US)
            if (!BluetoothAdapter.checkBluetoothAddress(normalizedId)) {
                dispatchCallback {
                    completion(Result.failure(M73BleError.ScanError("Некорректный MAC-адрес устройства: $deviceId")))
                }
                return@post
            }

            val wasScanning = isScanning
            stopScanLocked()
            isUserDisconnecting = false

            val hadExisting = activeGatt != null || connectTargetGatt != null
            resetInternalStateLocked(
                rejectMessage = "Переподключение",
                clearPeripheral = true,
                disconnectExisting = true
            )
            connGen += 1
            val myGen = connGen

            // Сохраняем connectCompletion ДО отложенного запуска, чтобы отмена/новый connect в 250-мс окне не повесила Promise
            connectCompletion = completion
            connectTargetId = normalizedId
            connectGatt133Retried = false

            val proceedConnect = Runnable {
                connectDelayRunnable = null
                if (myGen != connGen || connectCompletion !== completion) {
                    return@Runnable
                }
                val adapter = bluetoothAdapter
                val device = discoveredDevices[normalizedId] ?: try {
                    adapter?.getRemoteDevice(normalizedId)
                } catch (_: Exception) {
                    null
                }

                if (device == null) {
                    failConnectLocked(M73BleError.ScanError("Адаптер не найден. Выберите устройство из списка заново."))
                } else {
                    discoveredDevices[normalizedId] = device
                    val cachedName = discoveredDeviceNames[normalizedId]
                    val resolvedName = cachedName?.takeIf { it.isNotBlank() } ?: try {
                        device.name?.takeIf { it.isNotBlank() } ?: "ELM327 BLE"
                    } catch (_: SecurityException) {
                        "ELM327 BLE"
                    }
                    connectTargetDevice = device
                    connectTargetName = resolvedName
                    servicesDiscoveryStarted = false
                    portBoundForDiscovery = false
                    maxWritePayload = 20

                    val timeoutRun = Runnable {
                        if (myGen != connGen || connectCompletion == null) return@Runnable
                        failConnectLocked(M73BleError.Timeout("подключение GATT", 0))
                    }
                    connectTimeoutRunnable = timeoutRun
                    bleHandler.postDelayed(timeoutRun, maxOf(4000, timeoutMs).toLong())

                    openGattConnectionLocked(device)
                }
            }

            val delayMs = when {
                hadExisting -> 250L
                wasScanning -> 120L
                else -> 0L
            }
            if (delayMs > 0L) {
                connectDelayRunnable = proceedConnect
                bleHandler.postDelayed(proceedConnect, delayMs)
            } else {
                proceedConnect.run()
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun openGattConnectionLocked(device: BluetoothDevice) {
        try {
            val gatt = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                device.connectGatt(context, false, gattCallback, BluetoothDevice.TRANSPORT_LE)
            } else {
                device.connectGatt(context, false, gattCallback)
            }
            if (gatt == null) {
                failConnectLocked(M73BleError.ScanError("Android не смог открыть GATT-соединение"))
            } else {
                connectTargetGatt = gatt
            }
        } catch (se: SecurityException) {
            failConnectLocked(M73BleError.ScanError("Нет разрешения BLUETOOTH_CONNECT для подключения."))
        } catch (e: Exception) {
            failConnectLocked(M73BleError.ScanError("Ошибка GATT connect: ${e.message ?: "неизвестная ошибка"}"))
        }
    }

    fun disconnect(completion: (() -> Unit)? = null) {
        bleHandler.post {
            isUserDisconnecting = true
            connGen += 1
            resetInternalStateLocked(
                rejectMessage = "Отключено пользователем",
                clearPeripheral = true,
                disconnectExisting = true
            )
            completion?.let { cb -> dispatchCallback { cb() } }
        }
    }

    // MARK: - Command Queue

    fun send(
        command: String,
        timeoutMs: Int = 1200,
        fromBackground: Boolean = false,
        completion: (Result<CommandResponse>) -> Unit
    ) {
        bleHandler.post {
            if (!fromBackground && backgroundSessionActive) {
                dispatchCallback { completion(Result.failure(M73BleError.BgHandoff())) }
                return@post
            }
            if (fromBackground && !backgroundSessionActive) {
                dispatchCallback { completion(Result.failure(M73BleError.BgHandoff())) }
                return@post
            }

            if (!portReady || activeGatt == null || !gattConnected || txCharacteristic == null || rxCharacteristic == null) {
                dispatchCallback { completion(Result.failure(M73BleError.NotConnected())) }
                return@post
            }

            val item = QueuedCommand(
                command = command,
                timeoutMs = maxOf(150, timeoutMs),
                fromBackground = fromBackground,
                gen = connGen,
                completion = completion
            )
            pendingCommands.addLast(item)
            processQueueIfNeededLocked()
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
            timeoutMs.coerceAtLeast(200).toLong() + MAX_PENDING78_EXTENSIONS.toLong() * RESPONSE_PENDING_TIMEOUT_MS.toLong() + 3000L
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

    // MARK: - 0-Hop Native Polling Stream

    fun startPollingStream(config: PollingStreamConfig): Boolean {
        var started = false
        runOnBleSync {
            if (backgroundSessionActive || !portReady || !isConnected || activeGatt == null || !gattConnected || txCharacteristic == null || rxCharacteristic == null) {
                return@runOnBleSync
            }
            streamGen += 1L
            streamConfig = config
            streamActive = true
            streamLastSyncMonoMs = monotonicNowMs()
            crRepeatState = if (config.allowCrRepeat) CrRepeatState.UNTESTED else CrRepeatState.DISABLED
            lastSentWireCmd = null
            started = true
            processQueueIfNeededLocked()
        }
        return started
    }

    fun stopPollingStream(completion: (() -> Unit)? = null) {
        bleHandler.post {
            streamActive = false
            streamConfig = null
            lastSentWireCmd = null
            val active = activeCommand
            if (active != null && active.isStream && !active.settled) {
                if (completion != null) {
                    streamStopWaiters.add(completion)
                }
                return@post
            }
            if (completion != null) {
                dispatchCallback { completion() }
            }
        }
    }

    private fun flushStreamStopWaitersLocked() {
        if (streamStopWaiters.isEmpty()) return
        val waiters = ArrayList(streamStopWaiters)
        streamStopWaiters.clear()
        dispatchCallback {
            for (cb in waiters) cb()
        }
    }

    override fun setBackgroundSessionActive(active: Boolean) {
        runOnBleSync {
            val wasActive = backgroundSessionActive
            backgroundSessionActive = active
            if (!active && wasActive) {
                drainingBgTransition = false
                bgDrainRunnable?.let { bleHandler.removeCallbacks(it) }
                bgDrainRunnable = null
                rxData.reset()
                processQueueIfNeededLocked()
            }
        }
    }

    private fun startTransitionDrainLocked(timeoutMs: Int) {
        bgDrainRunnable?.let { bleHandler.removeCallbacks(it) }
        bgDrainRunnable = null
        drainingBgTransition = true
        rxData.reset()
        val run = Runnable {
            if (!drainingBgTransition) return@Runnable
            drainingBgTransition = false
            bgDrainRunnable = null
            rxData.reset()
            processQueueIfNeededLocked()
        }
        bgDrainRunnable = run
        bleHandler.postDelayed(run, maxOf(150, timeoutMs).toLong())
    }

    override fun interruptBackgroundPendingForForeground() {
        runOnBleSync {
            backgroundSessionActive = false
            lastSentWireCmd = null

            var interruptedBg = false
            val active = activeCommand
            if (active != null && active.fromBackground && !active.settled) {
                interruptedBg = true
                active.settled = true
                active.timeoutRunnable?.let { bleHandler.removeCallbacks(it) }
                active.timeoutRunnable = null
                activeCommand = null
                clearActiveChunkWriteLocked()
                rxData.reset()
                active.completion?.let { comp ->
                    dispatchCallback { comp(Result.failure(M73BleError.BgHandoff())) }
                }
            }

            if (pendingCommands.isNotEmpty()) {
                val remaining = ArrayDeque<QueuedCommand>()
                while (pendingCommands.isNotEmpty()) {
                    val cmd = pendingCommands.removeFirst()
                    if (cmd.fromBackground && !cmd.settled) {
                        cmd.settled = true
                        cmd.completion?.let { comp ->
                            dispatchCallback { comp(Result.failure(M73BleError.BgHandoff())) }
                        }
                    } else {
                        remaining.addLast(cmd)
                    }
                }
                pendingCommands.addAll(remaining)
            }

            if (interruptedBg) {
                needsResync = false
                resyncRunnable?.let { bleHandler.removeCallbacks(it) }
                resyncRunnable = null
                startTransitionDrainLocked(450)
            } else if (!drainingBgTransition) {
                processQueueIfNeededLocked()
            }
        }
    }

    override fun interruptForegroundPendingForBackground(needsDrainDelay: Boolean) {
        runOnBleSync {
            backgroundSessionActive = true
            streamActive = false
            streamConfig = null
            lastSentWireCmd = null
            var interruptedInFlight = false

            val active = activeCommand
            if (active != null && !active.fromBackground && !active.settled) {
                interruptedInFlight = true
                active.settled = true
                active.timeoutRunnable?.let { bleHandler.removeCallbacks(it) }
                active.timeoutRunnable = null
                activeCommand = null
                clearActiveChunkWriteLocked()
                rxData.reset()
                active.completion?.let { comp ->
                    dispatchCallback { comp(Result.failure(M73BleError.BgHandoff())) }
                }
            }

            if (pendingCommands.isNotEmpty()) {
                val remaining = ArrayDeque<QueuedCommand>()
                while (pendingCommands.isNotEmpty()) {
                    val cmd = pendingCommands.removeFirst()
                    if (!cmd.fromBackground && !cmd.settled) {
                        cmd.settled = true
                        cmd.completion?.let { comp ->
                            dispatchCallback { comp(Result.failure(M73BleError.BgHandoff())) }
                        }
                    } else {
                        remaining.addLast(cmd)
                    }
                }
                pendingCommands.addAll(remaining)
            }

            flushStreamStopWaitersLocked()

            if (interruptedInFlight && needsDrainDelay) {
                startTransitionDrainLocked(450)
            }
        }
    }

    private fun runOnBleSync(block: () -> Unit) {
        if (Looper.myLooper() == bleThread.looper) {
            block()
            return
        }
        val latch = CountDownLatch(1)
        val posted = bleHandler.post {
            try {
                block()
            } finally {
                latch.countDown()
            }
        }
        if (!posted) return
        try {
            latch.await(2500L, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
    }

    private fun scheduleAdaptiveResyncLocked(startedAtMonoMs: Long, delayMs: Long) {
        resyncRunnable?.let { bleHandler.removeCallbacks(it) }
        val run = Runnable {
            val nowMono = monotonicNowMs()
            val lastRx = lastUnsolicitedRxMonoMs
            if (lastRx > startedAtMonoMs &&
                nowMono >= lastRx &&
                (nowMono - lastRx) < 100L &&
                nowMono >= startedAtMonoMs &&
                (nowMono - startedAtMonoMs) < 450L
            ) {
                scheduleAdaptiveResyncLocked(startedAtMonoMs, 60L)
                return@Runnable
            }
            resyncRunnable = null
            rxData.reset()
            processQueueIfNeededLocked()
        }
        resyncRunnable = run
        bleHandler.postDelayed(run, delayMs)
    }

    private fun dispatchNextStreamCommandLocked() {
        val cfg = streamConfig
        val gatt = activeGatt
        val txChar = txCharacteristic
        if (!streamActive ||
            backgroundSessionActive ||
            drainingBgTransition ||
            activeCommand != null ||
            resyncRunnable != null ||
            pendingCommands.isNotEmpty() ||
            cfg == null ||
            gatt == null ||
            !gattConnected ||
            txChar == null
        ) {
            return
        }

        if (needsResync) {
            needsResync = false
            rxData.reset()
            scheduleAdaptiveResyncLocked(monotonicNowMs(), 220L)
            return
        }

        val nowMono = monotonicNowMs()
        val wantSync = cfg.syncCmd != null &&
            cfg.syncTarget != null &&
            cfg.syncIntervalMs > 0L &&
            nowMono >= streamLastSyncMonoMs &&
            (nowMono - streamLastSyncMonoMs) >= cfg.syncIntervalMs

        val fullCmd = if (wantSync) (cfg.syncCmd ?: cfg.primaryCmd) else cfg.primaryCmd
        val target = if (wantSync) (cfg.syncTarget ?: cfg.primaryTarget) else cfg.primaryTarget
        val expectedHeader = if (wantSync) (cfg.syncHeader ?: cfg.expectedHeader) else cfg.expectedHeader
        val minHexLen = if (wantSync) cfg.syncMinHexLen else cfg.minHexLen

        var wireCmd = fullCmd
        var isCrProbe = false
        if (cfg.allowCrRepeat && lastSentWireCmd == fullCmd) {
            when (crRepeatState) {
                CrRepeatState.SUPPORTED -> wireCmd = ""
                CrRepeatState.UNTESTED -> {
                    wireCmd = ""
                    isCrProbe = true
                }
                CrRepeatState.DISABLED -> {}
            }
        }

        val item = QueuedCommand(
            command = wireCmd,
            timeoutMs = maxOf(150, cfg.timeoutMs),
            fromBackground = false,
            gen = connGen,
            isStream = true,
            streamGen = streamGen,
            streamTarget = target,
            expectedHeader = expectedHeader,
            minHexLen = minHexLen,
            isCrProbe = isCrProbe,
            completion = null
        )
        if (wireCmd.isNotEmpty()) {
            lastSentWireCmd = fullCmd
        }
        startCommandLocked(item, gatt, txChar)
    }

    private fun scheduleCommandTimeoutLocked(next: QueuedCommand, timeoutMs: Int) {
        next.timeoutRunnable?.let { bleHandler.removeCallbacks(it) }
        val timeoutRun = Runnable {
            if (activeCommand !== next || next.settled) return@Runnable
            next.settled = true
            next.timeoutRunnable = null
            activeCommand = null
            clearActiveChunkWriteLocked()

            val rxDelta = rxData.size()
            if (rxDelta == 0 && next.pending78Count == 0 && lastUnsolicitedRxMonoMs == next.rxAtStart) {
                _consecutiveZeroRxTimeouts += 1
            } else {
                _consecutiveZeroRxTimeouts = 0
            }
            syncSnapshotsLocked()
            rxData.reset()
            needsResync = true
            lastSentWireCmd = null

            val cmdName = next.command.ifEmpty { streamConfig?.primaryCmd ?: "CR" }
            val zeroRxCount = _consecutiveZeroRxTimeouts
            val rttMs = (monotonicNowMs() - next.startMonoMs).toInt()

            if (next.isStream) {
                if (next.isCrProbe) {
                    crRepeatState = CrRepeatState.DISABLED
                }
                if (next.streamGen == streamGen) {
                    streamActive = false
                    flushStreamStopWaitersLocked()
                    val errCb = onStreamError
                    val target = next.streamTarget
                    val msg = "Таймаут ответа от ELM327 на команду: $cmdName"
                    dispatchCallback {
                        errCb?.invoke(target, msg, "TIMEOUT_$zeroRxCount", "", rttMs, zeroRxCount)
                    }
                }
            } else {
                next.completion?.let { comp ->
                    dispatchCallback {
                        comp(Result.failure(M73BleError.Timeout(cmdName, zeroRxCount)))
                    }
                }
            }
            processQueueIfNeededLocked()
        }
        next.timeoutRunnable = timeoutRun
        bleHandler.postDelayed(timeoutRun, maxOf(150, timeoutMs).toLong())
    }

    private fun startCommandLocked(next: QueuedCommand, gatt: BluetoothGatt, txChar: BluetoothGattCharacteristic) {
        activeCommand = next
        rxData.reset()
        next.rxAtStart = lastUnsolicitedRxMonoMs
        next.pending78Count = 0
        next.pending78Extended = false
        next.pending78SeenLen = 0
        next.startMonoMs = monotonicNowMs()
        scheduleCommandTimeoutLocked(next, next.timeoutMs)
        writeCommandPayloadLocked(next.command, gatt, txChar, next)
    }

    private fun processQueueIfNeededLocked() {
        if (activeCommand != null || resyncRunnable != null || drainingBgTransition) return
        if (pendingCommands.isEmpty()) {
            if (streamActive && !backgroundSessionActive) {
                dispatchNextStreamCommandLocked()
            }
            return
        }

        if (needsResync) {
            needsResync = false
            rxData.reset()
            scheduleAdaptiveResyncLocked(monotonicNowMs(), 220L)
            return
        }

        val next = pendingCommands.removeFirst()
        val gatt = activeGatt
        val txChar = txCharacteristic
        if (next.gen != connGen || gatt == null || !gattConnected || txChar == null) {
            next.settled = true
            next.completion?.let { comp ->
                dispatchCallback { comp(Result.failure(M73BleError.NotConnected())) }
            }
            processQueueIfNeededLocked()
            return
        }

        // Любая сторонняя команда сбрасывает контекст <CR>-повтора
        lastSentWireCmd = null
        startCommandLocked(next, gatt, txChar)
    }

    private fun encodeCommandPayloadLocked(command: String): ByteArray {
        if (command.isEmpty()) {
            return encodedCmdCache.getOrPut("\r") { byteArrayOf(0x0D) }
        }
        encodedCmdCache[command]?.let { return it }
        val payload = (command.trim() + "\r").toByteArray(StandardCharsets.UTF_8)
        if (encodedCmdCache.size < 32) {
            encodedCmdCache[command] = payload
        }
        return payload
    }

    private fun clearActiveChunkWriteLocked(
        expectStaleNoResp: Boolean = false,
        resetStaleTracking: Boolean = false
    ) {
        if (resetStaleTracking) {
            observedNoResponseWriteCallback = false
            staleNoResponseCallbacksExpected = 0
        } else if (
            expectStaleNoResp &&
            observedNoResponseWriteCallback &&
            inFlightWriteCmdRef != null &&
            inFlightWriteType == BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
        ) {
            staleNoResponseCallbacksExpected = (staleNoResponseCallbacksExpected + 1).coerceAtMost(8)
        }
        activeChunkWrite?.fallbackRunnable?.let { bleHandler.removeCallbacks(it) }
        activeChunkWrite?.retryRunnable?.let { bleHandler.removeCallbacks(it) }
        activeChunkWrite = null
        inFlightWriteCmdRef = null
        inFlightWriteChunkSeq = 0
    }

    @SuppressLint("MissingPermission")
    private fun writeCommandPayloadLocked(
        command: String,
        gatt: BluetoothGatt,
        txChar: BluetoothGattCharacteristic,
        commandRef: QueuedCommand
    ) {
        val payload = encodeCommandPayloadLocked(command)
        val props = txChar.properties
        val supportsNoResp = (props and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0
        val supportsWithResp = (props and BluetoothGattCharacteristic.PROPERTY_WRITE) != 0
        val useWithResponse = (!supportsNoResp || forceWriteWithResponse) && supportsWithResp
        val writeType = if (useWithResponse) {
            BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
        } else {
            BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
        }

        val safeMaxChunk = minOf(SAFE_WRITE_CHUNK_BYTES, maxWritePayload.coerceAtLeast(1))
        val chunkSize = minOf(payload.size, safeMaxChunk)
        clearActiveChunkWriteLocked()
        val state = ChunkWriteState(
            payload = payload,
            offset = 0,
            chunkSize = chunkSize,
            writeType = writeType,
            commandRef = commandRef
        )
        activeChunkWrite = state
        writeNextChunkLocked(gatt, txChar, state, retryBusyCount = 0)
    }

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun writeNextChunkLocked(
        gatt: BluetoothGatt,
        txChar: BluetoothGattCharacteristic,
        state: ChunkWriteState,
        retryBusyCount: Int
    ) {
        if (activeCommand !== state.commandRef || state.commandRef.settled || !gattConnected || activeGatt !== gatt) {
            clearActiveChunkWriteLocked()
            return
        }
        if (state.offset >= state.payload.size || state.awaitingCallback) {
            if (state.offset >= state.payload.size) clearActiveChunkWriteLocked()
            return
        }

        val end = minOf(state.offset + state.chunkSize, state.payload.size)
        val chunk = if (state.offset == 0 && end == state.payload.size) {
            state.payload
        } else {
            state.payload.copyOfRange(state.offset, end)
        }

        val writeStatus: Int = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                gatt.writeCharacteristic(txChar, chunk, state.writeType)
            } else {
                txChar.writeType = state.writeType
                txChar.value = chunk
                if (gatt.writeCharacteristic(txChar)) GATT_WRITE_SUCCESS else -1
            }
        } catch (se: SecurityException) {
            failActiveWriteLocked(state.commandRef, "Нет разрешения BLE для записи")
            return
        } catch (e: Exception) {
            failActiveWriteLocked(state.commandRef, "Ошибка записи BLE: ${e.message ?: "исключение"}")
            return
        }

        val isBusyStatus = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && writeStatus == GATT_WRITE_BUSY) ||
            (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU && writeStatus == -1)
        if (isBusyStatus && retryBusyCount < 4) {
            state.retryRunnable?.let { bleHandler.removeCallbacks(it) }
            val retryRun = Runnable {
                state.retryRunnable = null
                if (activeChunkWrite === state) {
                    writeNextChunkLocked(gatt, txChar, state, retryBusyCount + 1)
                }
            }
            state.retryRunnable = retryRun
            bleHandler.postDelayed(retryRun, 14L)
            return
        }

        if (writeStatus != GATT_WRITE_SUCCESS) {
            failActiveWriteLocked(state.commandRef, "Ошибка записи BLE (status=$writeStatus)")
            return
        }

        inFlightWriteCmdRef = state.commandRef
        inFlightWriteType = state.writeType
        state.offset = end
        state.chunkSeq += 1
        inFlightWriteChunkSeq = state.chunkSeq
        val expectedSeq = state.chunkSeq
        if (state.offset >= state.payload.size) {
            state.awaitingCallback = false
            state.fallbackRunnable?.let { bleHandler.removeCallbacks(it) }
            state.retryRunnable?.let { bleHandler.removeCallbacks(it) }
            activeChunkWrite = null
        } else {
            state.awaitingCallback = true
            if (state.writeType == BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE) {
                // Ждём onCharacteristicWrite, но страхуемся 70 мс таймером для старых стеков без callback на NO_RESPONSE
                state.fallbackRunnable?.let { bleHandler.removeCallbacks(it) }
                val fb = Runnable {
                    if (activeChunkWrite === state && state.awaitingCallback && state.chunkSeq == expectedSeq && state.offset < state.payload.size) {
                        state.fallbackRunnable = null
                        state.awaitingCallback = false
                        staleNoResponseCallbacksExpected = (staleNoResponseCallbacksExpected + 1).coerceAtMost(8)
                        writeNextChunkLocked(gatt, txChar, state, retryBusyCount = 0)
                    }
                }
                state.fallbackRunnable = fb
                bleHandler.postDelayed(fb, 70L)
            }
        }
    }

    private fun failActiveWriteLocked(current: QueuedCommand, errMsg: String) {
        if (activeCommand !== current || current.settled) return
        current.settled = true
        current.timeoutRunnable?.let { bleHandler.removeCallbacks(it) }
        current.timeoutRunnable = null
        activeCommand = null
        clearActiveChunkWriteLocked()
        rxData.reset()
        needsResync = true
        lastSentWireCmd = null
        emitLog("warn", errMsg)

        if (current.isStream) {
            if (current.streamGen == streamGen) {
                streamActive = false
                flushStreamStopWaitersLocked()
                val errCb = onStreamError
                val target = current.streamTarget
                val rttMs = (monotonicNowMs() - current.startMonoMs).toInt()
                val zeroRx = _consecutiveZeroRxTimeouts
                dispatchCallback {
                    errCb?.invoke(target, errMsg, "WRITE_ERR", "", rttMs, zeroRx)
                }
            }
        } else {
            current.completion?.let { comp ->
                dispatchCallback { comp(Result.failure(M73BleError.ScanError(errMsg))) }
            }
        }
        processQueueIfNeededLocked()
    }

    @SuppressLint("MissingPermission")
    private fun closeGattQuietly(gatt: BluetoothGatt?) {
        if (gatt == null) return
        try {
            gatt.disconnect()
        } catch (_: Exception) {
        }
        try {
            gatt.close()
        } catch (_: Exception) {
        }
    }

    private fun resetInternalStateLocked(
        rejectMessage: String,
        clearPeripheral: Boolean,
        disconnectExisting: Boolean
    ) {
        connectTimeoutRunnable?.let { bleHandler.removeCallbacks(it) }
        connectTimeoutRunnable = null
        connectDelayRunnable?.let { bleHandler.removeCallbacks(it) }
        connectDelayRunnable = null
        mtuFallbackRunnable?.let { bleHandler.removeCallbacks(it) }
        mtuFallbackRunnable = null
        servicesDiscoveryStarted = false
        portBoundForDiscovery = false
        portReady = false
        connectTargetDevice = null
        connectGatt133Retried = false

        val pendingConnect = connectCompletion
        if (pendingConnect != null) {
            connectCompletion = null
            dispatchCallback { pendingConnect(Result.failure(M73BleError.ScanError(rejectMessage))) }
        }
        val targetGatt = connectTargetGatt
        connectTargetGatt = null
        connectTargetId = null
        connectTargetName = null
        if (targetGatt != null && targetGatt !== activeGatt && disconnectExisting) {
            closeGattQuietly(targetGatt)
        }

        resyncRunnable?.let { bleHandler.removeCallbacks(it) }
        resyncRunnable = null
        bgDrainRunnable?.let { bleHandler.removeCallbacks(it) }
        bgDrainRunnable = null
        backgroundSessionActive = false
        drainingBgTransition = false
        streamActive = false
        streamConfig = null
        lastSentWireCmd = null
        crRepeatState = CrRepeatState.DISABLED
        clearActiveChunkWriteLocked(resetStaleTracking = true)

        val active = activeCommand
        if (active != null && !active.settled) {
            active.settled = true
            active.timeoutRunnable?.let { bleHandler.removeCallbacks(it) }
            active.timeoutRunnable = null
            activeCommand = null
            active.completion?.let { comp ->
                dispatchCallback { comp(Result.failure(M73BleError.ScanError(rejectMessage))) }
            }
        }
        while (pendingCommands.isNotEmpty()) {
            val pending = pendingCommands.removeFirst()
            if (!pending.settled) {
                pending.settled = true
                pending.timeoutRunnable?.let { bleHandler.removeCallbacks(it) }
                pending.timeoutRunnable = null
                pending.completion?.let { comp ->
                    dispatchCallback { comp(Result.failure(M73BleError.ScanError(rejectMessage))) }
                }
            }
        }
        flushStreamStopWaitersLocked()

        rxData.reset()
        needsResync = false
        _consecutiveZeroRxTimeouts = 0
        forceWriteWithResponse = false
        maxWritePayload = 20

        val prevGatt = activeGatt
        if (prevGatt != null && disconnectExisting) {
            closeGattQuietly(prevGatt)
        }
        if (clearPeripheral) {
            activeGatt = null
            activeDeviceId = null
            activeDeviceName = null
            txCharacteristic = null
            rxCharacteristic = null
            gattConnected = false
        }
        syncSnapshotsLocked()
    }

    // MARK: - BluetoothGattCallback

    private val gattCallback = object : BluetoothGattCallback() {

        @SuppressLint("MissingPermission")
        override fun onConnectionStateChange(gatt: BluetoothGatt, status: Int, newState: Int) {
            bleHandler.post {
                val isTarget = (connectTargetGatt === gatt)
                val isActive = (activeGatt === gatt)

                if (!isTarget && !isActive) {
                    closeGattQuietly(gatt)
                    return@post
                }

                if (status != BluetoothGatt.GATT_SUCCESS) {
                    if (isTarget && connectCompletion != null) {
                        val retryDev = connectTargetDevice
                        if (status == GATT_ERROR_133 && !connectGatt133Retried && retryDev != null) {
                            connectGatt133Retried = true
                            val myGen = connGen
                            connectTargetGatt = null
                            portBoundForDiscovery = false
                            portReady = false
                            if (activeGatt === gatt) {
                                activeGatt = null
                                txCharacteristic = null
                                rxCharacteristic = null
                            }
                            closeGattQuietly(gatt)
                            emitLog("warn", "Android GATT 133 при подключении, автоповтор через 300 мс...")
                            val retryRun = Runnable {
                                connectDelayRunnable = null
                                if (myGen == connGen && connectCompletion != null) {
                                    openGattConnectionLocked(retryDev)
                                }
                            }
                            connectDelayRunnable = retryRun
                            bleHandler.postDelayed(retryRun, 300L)
                            return@post
                        }
                        failConnectLocked(M73BleError.ScanError("Ошибка подключения GATT (status=$status)"))
                    } else if (isActive) {
                        handleUnexpectedDisconnectLocked(gatt)
                    } else {
                        closeGattQuietly(gatt)
                    }
                    return@post
                }

                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    if (!isTarget || connectCompletion == null) {
                        if (!isActive) closeGattQuietly(gatt)
                        return@post
                    }
                    gattConnected = true
                    emitLog("info", "GATT подключен, поиск BLE-порта...")

                    // Сначала запрашиваем MTU 185 (с fallback 1200 мс на discoverServices под Android 14+ MTU 517 и медленные клоны)
                    servicesDiscoveryStarted = false
                    val fallback = Runnable {
                        if (connectTargetGatt === gatt && !servicesDiscoveryStarted) {
                            startServicesDiscoveryLocked(gatt)
                        }
                    }
                    mtuFallbackRunnable = fallback
                    bleHandler.postDelayed(fallback, 1200L)

                    val mtuRequested = try {
                        gatt.requestMtu(185)
                    } catch (_: Exception) {
                        false
                    }
                    if (!mtuRequested) {
                        bleHandler.removeCallbacks(fallback)
                        mtuFallbackRunnable = null
                        startServicesDiscoveryLocked(gatt)
                    }
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    if (isTarget && connectCompletion != null) {
                        failConnectLocked(M73BleError.ScanError("Соединение разорвано при подключении"))
                    } else if (isActive) {
                        handleUnexpectedDisconnectLocked(gatt)
                    } else {
                        closeGattQuietly(gatt)
                    }
                }
            }
        }

        override fun onMtuChanged(gatt: BluetoothGatt, mtu: Int, status: Int) {
            bleHandler.post {
                if (connectTargetGatt !== gatt && activeGatt !== gatt) return@post
                mtuFallbackRunnable?.let { bleHandler.removeCallbacks(it) }
                mtuFallbackRunnable = null
                if (status == BluetoothGatt.GATT_SUCCESS && mtu > 23) {
                    maxWritePayload = (mtu - 3).coerceIn(20, 185)
                }
                if (connectTargetGatt === gatt && !servicesDiscoveryStarted) {
                    startServicesDiscoveryLocked(gatt)
                }
            }
        }

        @SuppressLint("MissingPermission")
        override fun onServicesDiscovered(gatt: BluetoothGatt, status: Int) {
            bleHandler.post {
                if (connectTargetGatt !== gatt || connectCompletion == null) return@post
                if (portBoundForDiscovery) return@post
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    failConnectLocked(M73BleError.PortDiscoveryFailed("Ошибка поиска GATT-сервисов (status=$status)"))
                    return@post
                }

                // Высокий приоритет соединения (~11-15 мс интервал) для максимальной частоты опроса K-Line
                try {
                    gatt.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
                } catch (_: Exception) {
                }

                val services = gatt.services ?: emptyList()
                if (services.isEmpty()) {
                    failConnectLocked(M73BleError.PortDiscoveryFailed("На адаптере не найдены GATT-сервисы"))
                    return@post
                }

                // 1. Точное совпадение среди приоритетных профилей (FFF0 / FFE0 / Nordic UART / 18F0)
                for (profile in candidateProfiles) {
                    val svc = services.firstOrNull { it.uuid == profile.serviceUUID } ?: continue
                    val chars = svc.characteristics ?: continue
                    val tx = chars.firstOrNull { it.uuid == profile.txUUID }
                    val rx = chars.firstOrNull { it.uuid == profile.rxUUID }
                    if (tx != null && rx != null) {
                        bindPortAndEnableNotifyLocked(gatt, tx, rx, profile.name)
                        return@post
                    }
                }

                // 2. Fallback UART среди неслужебных сервисов
                for (svc in services) {
                    val upper = svc.uuid.toString().uppercase(Locale.US)
                    if (ignoredServicePrefixes.any { upper.startsWith(it) }) continue
                    val chars = svc.characteristics ?: continue
                    val rx = chars.firstOrNull {
                        (it.properties and BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0 ||
                            (it.properties and BluetoothGattCharacteristic.PROPERTY_INDICATE) != 0
                    }
                    val tx = chars.firstOrNull {
                        (it.properties and BluetoothGattCharacteristic.PROPERTY_WRITE_NO_RESPONSE) != 0 ||
                            (it.properties and BluetoothGattCharacteristic.PROPERTY_WRITE) != 0
                    }
                    if (tx != null && rx != null) {
                        bindPortAndEnableNotifyLocked(gatt, tx, rx, "UART ${svc.uuid}")
                        return@post
                    }
                }

                failConnectLocked(M73BleError.PortDiscoveryFailed("На адаптере не найден совместимый BLE UART порт"))
            }
        }

        override fun onDescriptorWrite(gatt: BluetoothGatt, descriptor: BluetoothGattDescriptor, status: Int) {
            bleHandler.post {
                if (connectTargetGatt !== gatt || connectCompletion == null) return@post
                if (descriptor.uuid != CCCD_UUID) return@post
                if (descriptor.characteristic?.uuid != rxCharacteristic?.uuid) return@post
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    failConnectLocked(M73BleError.PortDiscoveryFailed("Ошибка включения уведомлений BLE (status=$status)"))
                    return@post
                }
                completeConnectSuccessLocked(gatt)
            }
        }

        override fun onCharacteristicWrite(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            status: Int
        ) {
            bleHandler.post {
                if (activeGatt !== gatt) return@post
                if (staleNoResponseCallbacksExpected > 0) {
                    staleNoResponseCallbacksExpected -= 1
                    return@post
                }
                val writeCmdRef = inFlightWriteCmdRef
                val writeChunkSeq = inFlightWriteChunkSeq
                val writeType = inFlightWriteType
                inFlightWriteCmdRef = null
                inFlightWriteChunkSeq = 0
                if (writeType == BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE) {
                    observedNoResponseWriteCallback = true
                }
                if (status != BluetoothGatt.GATT_SUCCESS) {
                    val current = activeCommand
                    if (current != null && !current.settled && writeCmdRef != null && writeCmdRef === current) {
                        failActiveWriteLocked(current, "Ошибка записи BLE (status=$status)")
                    }
                    return@post
                }
                val chunkState = activeChunkWrite
                if (chunkState != null &&
                    chunkState.awaitingCallback &&
                    writeCmdRef != null &&
                    writeCmdRef === chunkState.commandRef &&
                    writeChunkSeq == chunkState.chunkSeq &&
                    chunkState.offset < chunkState.payload.size
                ) {
                    chunkState.awaitingCallback = false
                    chunkState.fallbackRunnable?.let { bleHandler.removeCallbacks(it) }
                    chunkState.fallbackRunnable = null
                    chunkState.retryRunnable?.let { bleHandler.removeCallbacks(it) }
                    chunkState.retryRunnable = null
                    val tx = txCharacteristic
                    if (tx != null) {
                        writeNextChunkLocked(gatt, tx, chunkState, retryBusyCount = 0)
                    }
                }
            }
        }

        // Android 13+ (API 33+) callback
        override fun onCharacteristicChanged(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray
        ) {
            if (value.isEmpty()) return
            val copy = value.copyOf()
            bleHandler.post {
                handleRxBytesLocked(gatt, characteristic, copy)
            }
        }

        // Android 6-12 (API 23-32) callback
        @Deprecated("Deprecated in API 33")
        @Suppress("DEPRECATION")
        override fun onCharacteristicChanged(
            gatt: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic
        ) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) return
            val raw = characteristic.value ?: return
            if (raw.isEmpty()) return
            val copy = raw.copyOf()
            bleHandler.post {
                handleRxBytesLocked(gatt, characteristic, copy)
            }
        }
    }

    @SuppressLint("MissingPermission")
    private fun startServicesDiscoveryLocked(gatt: BluetoothGatt) {
        if (servicesDiscoveryStarted || connectTargetGatt !== gatt) return
        servicesDiscoveryStarted = true
        val ok = try {
            gatt.discoverServices()
        } catch (se: SecurityException) {
            failConnectLocked(M73BleError.ScanError("Нет разрешения BLUETOOTH_CONNECT при поиске сервисов"))
            return
        } catch (_: Exception) {
            false
        }
        if (!ok) {
            failConnectLocked(M73BleError.PortDiscoveryFailed("Не удалось запустить поиск GATT-сервисов"))
        }
    }

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun bindPortAndEnableNotifyLocked(
        gatt: BluetoothGatt,
        tx: BluetoothGattCharacteristic,
        rx: BluetoothGattCharacteristic,
        profileName: String
    ) {
        portBoundForDiscovery = true
        portReady = false
        activeGatt = gatt
        activeDeviceId = connectTargetId ?: gatt.device?.address
        activeDeviceName = connectTargetName ?: try {
            gatt.device?.name?.takeIf { it.isNotBlank() } ?: "ELM327 BLE"
        } catch (_: SecurityException) {
            "ELM327 BLE"
        }
        txCharacteristic = tx
        rxCharacteristic = rx
        // НЕ публикуем isConnected = true до подтверждения CCCD в completeConnectSuccessLocked()

        emitLog("info", "Определен тип порта: $profileName")

        val notifyLocalOk = try {
            gatt.setCharacteristicNotification(rx, true)
        } catch (_: Exception) {
            false
        }
        if (!notifyLocalOk) {
            failConnectLocked(M73BleError.PortDiscoveryFailed("Не удалось включить локальные уведомления BLE"))
            return
        }

        val cccd = rx.getDescriptor(CCCD_UUID)
        if (cccd == null) {
            completeConnectSuccessLocked(gatt)
            return
        }

        val cccdValue = if ((rx.properties and BluetoothGattCharacteristic.PROPERTY_NOTIFY) != 0) {
            BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
        } else {
            BluetoothGattDescriptor.ENABLE_INDICATION_VALUE
        }

        val writeOk = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                gatt.writeDescriptor(cccd, cccdValue) == GATT_WRITE_SUCCESS
            } else {
                cccd.value = cccdValue
                gatt.writeDescriptor(cccd)
            }
        } catch (_: Exception) {
            false
        }

        if (!writeOk) {
            failConnectLocked(M73BleError.PortDiscoveryFailed("Не удалось записать CCCD дескриптор уведомлений BLE"))
        }
    }

    private fun completeConnectSuccessLocked(gatt: BluetoothGatt) {
        connectTimeoutRunnable?.let { bleHandler.removeCallbacks(it) }
        connectTimeoutRunnable = null
        connectDelayRunnable?.let { bleHandler.removeCallbacks(it) }
        connectDelayRunnable = null
        mtuFallbackRunnable?.let { bleHandler.removeCallbacks(it) }
        mtuFallbackRunnable = null
        connectTargetGatt = null
        connectTargetDevice = null
        servicesDiscoveryStarted = false
        portBoundForDiscovery = false
        portReady = true
        syncSnapshotsLocked()

        val pending = connectCompletion ?: return
        connectCompletion = null

        val id = activeDeviceId ?: gatt.device?.address ?: ""
        val name = activeDeviceName ?: "ELM327 BLE"
        emitLog("info", "Порт BLE успешно открыт и готов к работе!")
        dispatchCallback {
            pending(Result.success(ConnectedDeviceInfo(id, name)))
        }
    }

    private fun failConnectLocked(error: Throwable) {
        connectTimeoutRunnable?.let { bleHandler.removeCallbacks(it) }
        connectTimeoutRunnable = null
        connectDelayRunnable?.let { bleHandler.removeCallbacks(it) }
        connectDelayRunnable = null
        mtuFallbackRunnable?.let { bleHandler.removeCallbacks(it) }
        mtuFallbackRunnable = null
        servicesDiscoveryStarted = false
        portBoundForDiscovery = false
        portReady = false
        connectTargetDevice = null

        val target = connectTargetGatt
        connectTargetGatt = null
        connectTargetId = null
        connectTargetName = null
        if (target != null) {
            closeGattQuietly(target)
        }
        if (activeGatt === target || activeGatt == null) {
            activeGatt = null
            activeDeviceId = null
            activeDeviceName = null
            txCharacteristic = null
            rxCharacteristic = null
            gattConnected = false
            syncSnapshotsLocked()
        }

        val pending = connectCompletion ?: return
        connectCompletion = null
        dispatchCallback { pending(Result.failure(error)) }
    }

    private fun handleUnexpectedDisconnectLocked(gatt: BluetoothGatt) {
        val explicit = isUserDisconnecting
        isUserDisconnecting = false
        connGen += 1
        resetInternalStateLocked(
            rejectMessage = "Связь с адаптером потеряна",
            clearPeripheral = true,
            disconnectExisting = false
        )
        closeGattQuietly(gatt)
        if (!explicit) {
            emitLog("err", "Связь с Bluetooth адаптером разорвана")
        }
        val cb = onDisconnect
        mainHandler.post { cb?.invoke(explicit) }
    }

    // MARK: - RX Processing & 0-Hop Stream Validation

    private fun isValidStreamFrame(raw: String, expectedHeader: String, minHexLen: Int): Boolean {
        val headerBytes = expectedHeader.uppercase(Locale.US).toByteArray(StandardCharsets.US_ASCII)
        if (headerBytes.isEmpty()) return false
        val rawBytes = raw.toByteArray(StandardCharsets.UTF_8)
        val cleanBytes = ByteArray(rawBytes.size)
        var cleanLen = 0
        for (b in rawBytes) {
            val ub = b.toInt() and 0xFF
            if (ub == 0x20 || ub == 0x09 || ub == 0x0A || ub == 0x0D || ub == 0x3E) {
                continue
            }
            cleanBytes[cleanLen++] = if (ub in 0x61..0x66) (ub - 32).toByte() else b
        }
        val hLen = headerBytes.size
        val effectiveMinLen = maxOf(minHexLen, hLen)
        if (cleanLen < effectiveMinLen) return false
        val maxStart = cleanLen - effectiveMinLen
        var matchStart = -1
        var i = 0
        while (i <= maxStart) {
            var ok = true
            for (j in 0 until hLen) {
                if (cleanBytes[i + j] != headerBytes[j]) {
                    ok = false
                    break
                }
            }
            if (ok) {
                matchStart = i
                break
            }
            i += 1
        }
        if (matchStart == -1) return false
        var hexCount = 0
        var k = matchStart
        while (k < cleanLen && hexCount < minHexLen) {
            val ub = cleanBytes[k].toInt() and 0xFF
            val isHex = (ub in 0x30..0x39) || (ub in 0x41..0x46)
            if (!isHex) return false
            hexCount += 1
            k += 1
        }
        return hexCount >= minHexLen
    }

    private fun handleRxBytesLocked(
        gatt: BluetoothGatt,
        characteristic: BluetoothGattCharacteristic,
        data: ByteArray
    ) {
        if (activeGatt !== gatt || rxCharacteristic?.uuid != characteristic.uuid || data.isEmpty()) {
            return
        }

        if (_consecutiveZeroRxTimeouts != 0) {
            _consecutiveZeroRxTimeouts = 0
            syncSnapshotsLocked()
        }

        var hasPrompt = false
        for (b in data) {
            if (b == 0x3E.toByte()) {
                hasPrompt = true
                break
            }
        }

        val current = activeCommand
        if (current == null || current.settled) {
            if (drainingBgTransition) {
                if (hasPrompt) {
                    drainingBgTransition = false
                    bgDrainRunnable?.let { bleHandler.removeCallbacks(it) }
                    bgDrainRunnable = null
                    rxData.reset()
                    processQueueIfNeededLocked()
                }
                return
            }
            lastUnsolicitedRxMonoMs = monotonicNowMs()
            rxData.reset()
            val cleaned = String(data, StandardCharsets.UTF_8)
                .replace('\r', ' ')
                .replace('\n', ' ')
                .trim()
            if (cleaned.isNotEmpty()) {
                emitLog("warn", "UNSOLICITED_RX: $cleaned")
            }
            return
        }

        val remainingCap = MAX_RX_BUFFER_BYTES - rxData.size()
        if (remainingCap > 0) {
            val take = minOf(data.size, remainingCap)
            rxData.write(data, 0, take)
            if (hasPrompt && take < data.size) {
                rxData.write(0x3E)
            }
        } else if (hasPrompt) {
            rxData.write(0x3E)
        }

        if (!hasPrompt) {
            if (!current.isStream && rxData.size() <= 256 && current.pending78Count < MAX_PENDING78_EXTENSIONS) {
                val partial = String(rxData.toByteArray(), StandardCharsets.UTF_8).trim()
                val compactLen = partial.count { !it.isWhitespace() }
                if (compactLen > current.pending78SeenLen && isOnlyPending78Response(partial)) {
                    current.pending78Count += 1
                    current.pending78Extended = true
                    current.pending78SeenLen = compactLen
                    scheduleCommandTimeoutLocked(current, RESPONSE_PENDING_TIMEOUT_MS)
                    emitLog("info", "ЭБУ принял запрос (7F xx 78) и выполняет, ожидание до ${RESPONSE_PENDING_TIMEOUT_MS} мс...")
                }
            }
            return
        }

        var buffered = rxData.toByteArray()
        while (true) {
            var promptIdx = -1
            for (idx in buffered.indices) {
                if (buffered[idx] == 0x3E.toByte()) {
                    promptIdx = idx
                    break
                }
            }
            if (promptIdx == -1) {
                rxData.reset()
                if (buffered.isNotEmpty()) rxData.write(buffered)
                return
            }

            val fullResponse = String(buffered, 0, promptIdx, StandardCharsets.UTF_8).trim()
            val remStart = promptIdx + 1
            val remainder = if (remStart < buffered.size) {
                buffered.copyOfRange(remStart, buffered.size)
            } else {
                ByteArray(0)
            }

            if (!current.isStream && isOnlyPending78Response(fullResponse)) {
                val canExtend = current.pending78Extended || current.pending78Count < MAX_PENDING78_EXTENSIONS
                if (canExtend) {
                    if (!current.pending78Extended) {
                        current.pending78Count += 1
                        scheduleCommandTimeoutLocked(current, RESPONSE_PENDING_TIMEOUT_MS)
                        emitLog("info", "ЭБУ принял запрос (7F xx 78) и выполняет, ожидание до ${RESPONSE_PENDING_TIMEOUT_MS} мс...")
                    }
                    current.pending78Extended = false
                    current.pending78SeenLen = 0
                    buffered = remainder
                    continue
                }
            }

            current.settled = true
            current.timeoutRunnable?.let { bleHandler.removeCallbacks(it) }
            current.timeoutRunnable = null
            activeCommand = null
            clearActiveChunkWriteLocked(expectStaleNoResp = true)
            rxData.reset()

            val nowMono = monotonicNowMs()
            val rttMs = (nowMono - current.startMonoMs).toInt()

            if (current.isStream) {
                val valid = isValidStreamFrame(fullResponse, current.expectedHeader, current.minHexLen)
                if (current.isCrProbe) {
                    if (valid) {
                        crRepeatState = CrRepeatState.SUPPORTED
                    } else {
                        crRepeatState = CrRepeatState.DISABLED
                        lastSentWireCmd = null
                        if (current.streamGen == streamGen && streamActive && !backgroundSessionActive && pendingCommands.isEmpty() && !drainingBgTransition) {
                            dispatchNextStreamCommandLocked()
                        } else {
                            flushStreamStopWaitersLocked()
                            processQueueIfNeededLocked()
                        }
                        return
                    }
                }

                if (valid) {
                    if (streamConfig?.syncTarget == current.streamTarget) {
                        streamLastSyncMonoMs = nowMono
                    }
                    val wallMs = System.currentTimeMillis()
                    val target = current.streamTarget
                    val frameCb = onStreamFrame

                    // 0-HOP: немедленно ставим следующий BLE TX прямо на bleHandler ДО передачи результата в JS
                    if (current.streamGen == streamGen && streamActive && !backgroundSessionActive && pendingCommands.isEmpty() && !drainingBgTransition) {
                        dispatchNextStreamCommandLocked()
                    } else {
                        flushStreamStopWaitersLocked()
                        processQueueIfNeededLocked()
                    }

                    dispatchCallback {
                        frameCb?.invoke(target, fullResponse, rttMs, wallMs)
                    }
                } else {
                    lastSentWireCmd = null
                    if (current.streamGen == streamGen) {
                        val wasStreamActive = streamActive
                        streamActive = false
                        flushStreamStopWaitersLocked()
                        if (wasStreamActive) {
                            val errCb = onStreamError
                            val target = current.streamTarget
                            dispatchCallback {
                                errCb?.invoke(target, "Пустой кадр $target", "BAD_FRAME", fullResponse, rttMs, 0)
                            }
                        }
                    }
                    processQueueIfNeededLocked()
                }
                return
            }

            val comp = current.completion
            dispatchCallback {
                comp?.invoke(Result.success(CommandResponse(fullResponse, rttMs, 0)))
            }
            processQueueIfNeededLocked()
            return
        }
    }
}
