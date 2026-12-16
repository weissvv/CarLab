package io.github.weissvv.carlab.ble

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.view.WindowManager
import androidx.activity.OnBackPressedCallback
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.pm.PackageInfoCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit

@CapacitorPlugin(
    name = "M73Ble",
    permissions = [
        Permission(
            alias = "bluetoothScan",
            strings = [Manifest.permission.BLUETOOTH_SCAN]
        ),
        Permission(
            alias = "bluetoothConnect",
            strings = [Manifest.permission.BLUETOOTH_CONNECT]
        ),
        Permission(
            alias = "location",
            strings = [Manifest.permission.ACCESS_FINE_LOCATION]
        ),
        Permission(
            alias = "notifications",
            strings = [Manifest.permission.POST_NOTIFICATIONS]
        )
    ]
)
class M73BlePlugin : Plugin() {

    private lateinit var transport: BleTransportManager
    private lateinit var sppTransport: BluetoothSppTransportManager
    private lateinit var wifiTransport: WifiTcpTransportManager
    private lateinit var logStore: BackgroundLogStore
    private lateinit var bgPoller: BackgroundPoller

    @Volatile
    private var activeTransportKind: String = "ble" // "ble" | "spp" | "wifi"

    // Последовательная очередь для операций управления сессией (FIFO без гонок disconnect/stopBackgroundPolling)
    private val sessionExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "M73PluginSession").apply { isDaemon = true }
    }
    // Отдельная очередь для файлового экспорта (не блокирует сессионные команды)
    private val ioExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "M73PluginIO").apply { isDaemon = true }
    }
    private val audioLock = Any()
    private var _audioEnabled = true
    private var backPressedCallback: OnBackPressedCallback? = null
    @Volatile
    private var notificationsRequestedOnce = false

    private fun runOnSessionExecutor(call: PluginCall? = null, block: () -> Unit) {
        if (sessionExecutor.isShutdown) {
            call?.reject("Плагин остановлен")
            return
        }
        try {
            sessionExecutor.execute(block)
        } catch (_: RejectedExecutionException) {
            call?.reject("Плагин остановлен")
        }
    }

    private fun runOnIoExecutor(call: PluginCall? = null, block: () -> Unit) {
        if (ioExecutor.isShutdown) {
            call?.reject("Плагин остановлен")
            return
        }
        try {
            ioExecutor.execute(block)
        } catch (_: RejectedExecutionException) {
            call?.reject("Плагин остановлен")
        }
    }

    private fun requestPostNotificationsIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || notificationsRequestedOnce) return
        val act = activity ?: return
        if (ContextCompat.checkSelfPermission(act, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            notificationsRequestedOnce = true
            return
        }
        notificationsRequestedOnce = true
        act.runOnUiThread {
            if (!act.isFinishing && !act.isDestroyed) {
                try {
                    ActivityCompat.requestPermissions(act, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7309)
                } catch (_: Exception) {
                }
            }
        }
    }

    private var audioEnabled: Boolean
        get() = synchronized(audioLock) { _audioEnabled }
        set(value) = synchronized(audioLock) { _audioEnabled = value }

    override fun load() {
        super.load()
        val appCtx = context.applicationContext
        transport = BleTransportManager(appCtx)
        sppTransport = BluetoothSppTransportManager(appCtx)
        wifiTransport = WifiTcpTransportManager(appCtx)
        logStore = BackgroundLogStore(appCtx)
        bgPoller = BackgroundPoller(appCtx, transport, logStore)

        val emitLog: (String, String) -> Unit = { level, message ->
            val data = JSObject().apply {
                put("type", level)
                put("msg", message)
            }
            notifyListeners("log", data)
        }
        val emitDisconnect: (String, Boolean) -> Unit = { kind, explicit ->
            if (activeTransportKind == kind) {
                if (!bgPoller.isRunning) {
                    M73ForegroundService.stop(appCtx)
                }
                val data = JSObject().apply {
                    put("explicit", explicit)
                    put("transport", kind)
                }
                notifyListeners("disconnected", data)
            }
        }

        sppTransport.onLog = emitLog
        sppTransport.onDisconnect = { explicit -> emitDisconnect("spp", explicit) }
        wifiTransport.onLog = emitLog
        wifiTransport.onDisconnect = { explicit -> emitDisconnect("wifi", explicit) }

        transport.onDeviceFound = { id, name, rssi, matchedService ->
            val data = JSObject().apply {
                put("id", id)
                put("name", name)
                put("rssi", rssi)
                put("matchedService", matchedService)
            }
            notifyListeners("scanResult", data)
        }

        transport.onLog = { level, message ->
            val data = JSObject().apply {
                put("type", level)
                put("msg", message)
            }
            notifyListeners("log", data)
        }

        transport.onDisconnect = { explicit ->
            if (activeTransportKind == "ble") {
                if (!bgPoller.isRunning) {
                    M73ForegroundService.stop(appCtx)
                }
                val data = JSObject().apply {
                    put("explicit", explicit)
                    put("transport", "ble")
                }
                notifyListeners("disconnected", data)
            }
        }

        transport.onStreamFrame = { target, response, rttMs, timestampMs ->
            val data = JSObject().apply {
                put("target", target)
                put("response", response)
                put("rttMs", rttMs)
                put("timestampMs", timestampMs.toDouble())
            }
            notifyListeners("pollFrame", data)
        }

        transport.onStreamError = { target, message, code, rawResponse, rttMs, zeroRxTimeouts ->
            val data = JSObject().apply {
                put("target", target)
                put("message", message)
                put("code", code)
                put("rawResponse", rawResponse)
                put("rttMs", rttMs)
                put("zeroRxTimeouts", zeroRxTimeouts)
            }
            notifyListeners("pollError", data)
        }

        registerBackPressHandler()
    }

    private fun registerBackPressHandler() {
        val act = activity ?: return
        act.runOnUiThread {
            if (backPressedCallback != null || act.isFinishing || act.isDestroyed) return@runOnUiThread
            val cb = object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    // При активном адаптере или фоновой записи сворачиваем приложение вместо уничтожения Activity
                    if (isAnyTransportConnected() || bgPoller.isRunning) {
                        act.moveTaskToBack(true)
                    } else {
                        isEnabled = false
                        try {
                            act.onBackPressedDispatcher.onBackPressed()
                        } finally {
                            isEnabled = true
                        }
                    }
                }
            }
            act.onBackPressedDispatcher.addCallback(act, cb)
            backPressedCallback = cb
        }
    }

    private fun getLongCompat(call: PluginCall, key: String, defaultValue: Long = 0L): Long {
        val raw = call.data?.opt(key) ?: return defaultValue
        return when (raw) {
            is Long -> raw
            is Int -> raw.toLong()
            is Number -> raw.toLong()
            is String -> raw.toLongOrNull() ?: raw.toDoubleOrNull()?.toLong() ?: defaultValue
            else -> defaultValue
        }
    }

    override fun handleOnStop() {
        super.handleOnStop()
        bgPoller.startIfArmed("didEnterBackground")
        val data = JSObject().apply {
            put("bgPollerRunning", bgPoller.isRunning)
        }
        notifyListeners("appBackground", data)
    }

    override fun handleOnStart() {
        super.handleOnStart()
        val data = JSObject().apply {
            put("bgPollerRunning", bgPoller.isRunning)
            put("connected", isAnyTransportConnected())
            put("transport", activeTransportKind)
        }
        notifyListeners("appForeground", data)
    }

    private fun isAnyTransportConnected(): Boolean {
        return when (activeTransportKind) {
            "spp" -> sppTransport.isConnected
            "wifi" -> wifiTransport.isConnected
            else -> transport.isConnected
        }
    }

    override fun handleOnDestroy() {
        backPressedCallback?.remove()
        backPressedCallback = null
        val appCtx = context?.applicationContext
        try {
            bgPoller.configure(BackgroundConfig())
        } catch (_: Exception) {
        }
        try {
            appCtx?.let { M73ForegroundService.stop(it) }
        } catch (_: Exception) {
        }
        sessionExecutor.shutdownNow()
        ioExecutor.shutdownNow()
        // Освобождение нативных транспортов, сокетов и fsync логов выполняем на daemon-потоке,
        // чтобы гарантированно избежать ANR на Main Thread при закрытии Activity.
        Thread({
            try { bgPoller.shutdown() } catch (_: Exception) {}
            try { logStore.shutdown() } catch (_: Exception) {}
            try { transport.destroy() } catch (_: Exception) {}
            try { sppTransport.destroy() } catch (_: Exception) {}
            try { wifiTransport.destroy() } catch (_: Exception) {}
        }, "M73PluginDestroy").apply {
            isDaemon = true
            start()
        }
        super.handleOnDestroy()
    }

    // MARK: - Runtime Permissions

    private fun requiredBleAliases(forScan: Boolean): Array<String> {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            if (forScan) arrayOf("bluetoothScan", "bluetoothConnect") else arrayOf("bluetoothConnect")
        } else {
            if (forScan) arrayOf("location") else emptyArray()
        }
    }

    private fun hasAllBlePermissions(forScan: Boolean): Boolean {
        val ctx = context ?: return false
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val hasConnect = ContextCompat.checkSelfPermission(
                ctx,
                Manifest.permission.BLUETOOTH_CONNECT
            ) == PackageManager.PERMISSION_GRANTED
            val hasScan = !forScan || ContextCompat.checkSelfPermission(
                ctx,
                Manifest.permission.BLUETOOTH_SCAN
            ) == PackageManager.PERMISSION_GRANTED
            hasConnect && hasScan
        } else {
            !forScan || ContextCompat.checkSelfPermission(
                ctx,
                Manifest.permission.ACCESS_FINE_LOCATION
            ) == PackageManager.PERMISSION_GRANTED
        }
    }

    @PermissionCallback
    private fun scanPermissionsCallback(call: PluginCall) {
        if (!hasAllBlePermissions(forScan = true)) {
            val msg = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                "Нет разрешений Bluetooth (Устройства поблизости). Разрешите доступ в настройках Android."
            } else {
                "Для поиска BLE-адаптеров на Android 6–11 требуется разрешение Геолокация."
            }
            call.reject(msg)
            return
        }
        executeStartScan(call)
    }

    @PermissionCallback
    private fun connectPermissionsCallback(call: PluginCall) {
        if (!hasAllBlePermissions(forScan = false)) {
            call.reject("Нет разрешения BLUETOOTH_CONNECT. Разрешите доступ к устройствам поблизости в настройках Android.")
            return
        }
        executeConnect(call)
    }

    @PermissionCallback
    private fun sppListPermissionsCallback(call: PluginCall) {
        if (!hasAllBlePermissions(forScan = false)) {
            call.reject("Нет разрешения BLUETOOTH_CONNECT для чтения сопряжённых BT Classic устройств.")
            return
        }
        executeListBondedSppDevices(call)
    }

    @PermissionCallback
    private fun sppConnectPermissionsCallback(call: PluginCall) {
        if (!hasAllBlePermissions(forScan = false)) {
            call.reject("Нет разрешения BLUETOOTH_CONNECT для подключения к BT Classic SPP адаптеру.")
            return
        }
        executeConnectSpp(call)
    }

    // MARK: - Plugin Methods

    @PluginMethod
    fun startScan(call: PluginCall) {
        if (!hasAllBlePermissions(forScan = true)) {
            val aliases = requiredBleAliases(forScan = true)
            if (aliases.isNotEmpty()) {
                requestPermissionForAliases(aliases, call, "scanPermissionsCallback")
                return
            }
        }
        executeStartScan(call)
    }

    private fun executeStartScan(call: PluginCall) {
        val showAll = call.getBoolean("showAll", false) ?: false
        transport.startScan(showAll) { res ->
            res.fold(
                onSuccess = { call.resolve() },
                onFailure = { err -> call.reject(err.message ?: "Ошибка сканирования BLE") }
            )
        }
    }

    @PluginMethod
    fun stopScan(call: PluginCall) {
        transport.stopScan()
        call.resolve()
    }

    @PluginMethod
    fun connect(call: PluginCall) {
        val deviceId = call.getString("deviceId")
        if (deviceId.isNullOrEmpty()) {
            call.reject("Не передан deviceId")
            return
        }
        if (!hasAllBlePermissions(forScan = false)) {
            val aliases = requiredBleAliases(forScan = false)
            if (aliases.isNotEmpty()) {
                requestPermissionForAliases(aliases, call, "connectPermissionsCallback")
                return
            }
        }
        executeConnect(call)
    }

    private fun disconnectAllTransportsSync() {
        val latch = CountDownLatch(3)
        transport.stopPollingStream(null)
        sppTransport.disconnect { latch.countDown() }
        wifiTransport.disconnect { latch.countDown() }
        transport.disconnect { latch.countDown() }
        try {
            latch.await(1500L, TimeUnit.MILLISECONDS)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
    }

    private fun executeConnect(call: PluginCall) {
        val deviceId = call.getString("deviceId") ?: ""
        val timeoutMs = call.getInt("timeoutMs", 12000) ?: 12000
        runOnSessionExecutor(call) {
            sppTransport.disconnect(null)
            wifiTransport.disconnect(null)
            activeTransportKind = "ble"
            transport.connect(deviceId, timeoutMs) { res ->
                res.fold(
                    onSuccess = { info ->
                        val out = JSObject().apply {
                            put("id", info.id)
                            put("name", info.name)
                            put("transport", "ble")
                        }
                        call.resolve(out)
                    },
                    onFailure = { err ->
                        call.reject(err.message ?: "Ошибка подключения BLE")
                    }
                )
            }
        }
    }

    @PluginMethod
    fun listBondedSppDevices(call: PluginCall) {
        if (!hasAllBlePermissions(forScan = false)) {
            val aliases = requiredBleAliases(forScan = false)
            if (aliases.isNotEmpty()) {
                requestPermissionForAliases(aliases, call, "sppListPermissionsCallback")
                return
            }
        }
        executeListBondedSppDevices(call)
    }

    private fun executeListBondedSppDevices(call: PluginCall) {
        sppTransport.listBondedDevicesAsync { res ->
            res.fold(
                onSuccess = { list ->
                    val arr = JSArray()
                    for (dev in list) {
                        arr.put(
                            JSObject().apply {
                                put("id", dev.id)
                                put("name", dev.name)
                                put("transport", "spp")
                                put("bonded", dev.bonded)
                            }
                        )
                    }
                    val out = JSObject().apply {
                        put("supported", true)
                        put("devices", arr)
                    }
                    call.resolve(out)
                },
                onFailure = { err ->
                    call.reject(err.message ?: "Ошибка чтения сопряжённых BT Classic устройств")
                }
            )
        }
    }

    @PluginMethod
    fun connectSpp(call: PluginCall) {
        val address = call.getString("address") ?: call.getString("deviceId")
        if (address.isNullOrEmpty()) {
            call.reject("Не передан MAC-адрес BT Classic SPP адаптера")
            return
        }
        if (!hasAllBlePermissions(forScan = false)) {
            val aliases = requiredBleAliases(forScan = false)
            if (aliases.isNotEmpty()) {
                requestPermissionForAliases(aliases, call, "sppConnectPermissionsCallback")
                return
            }
        }
        executeConnectSpp(call)
    }

    private fun executeConnectSpp(call: PluginCall) {
        val address = call.getString("address") ?: call.getString("deviceId") ?: ""
        val timeoutMs = call.getInt("timeoutMs", 12000) ?: 12000
        runOnSessionExecutor(call) {
            transport.stopPollingStream(null)
            transport.disconnect(null)
            wifiTransport.disconnect(null)
            activeTransportKind = "spp"
            sppTransport.connect(address, timeoutMs) { res ->
                res.fold(
                    onSuccess = { info ->
                        val out = JSObject().apply {
                            put("id", info.id)
                            put("name", info.name)
                            put("transport", "spp")
                        }
                        call.resolve(out)
                    },
                    onFailure = { err ->
                        call.reject(err.message ?: "Ошибка подключения BT Classic SPP")
                    }
                )
            }
        }
    }

    @PluginMethod
    fun connectWifi(call: PluginCall) {
        val host = call.getString("host", "192.168.0.10") ?: "192.168.0.10"
        val port = call.getInt("port", 35000) ?: 35000
        val timeoutMs = call.getInt("timeoutMs", 8000) ?: 8000
        runOnSessionExecutor(call) {
            transport.stopPollingStream(null)
            transport.disconnect(null)
            sppTransport.disconnect(null)
            activeTransportKind = "wifi"
            wifiTransport.connect(host, port, timeoutMs) { res ->
                res.fold(
                    onSuccess = { info ->
                        val out = JSObject().apply {
                            put("id", info.id)
                            put("name", info.name)
                            put("host", info.host)
                            put("port", info.port)
                            put("transport", "wifi")
                        }
                        call.resolve(out)
                    },
                    onFailure = { err ->
                        call.reject(err.message ?: "Ошибка подключения Wi-Fi ELM327")
                    }
                )
            }
        }
    }

    @PluginMethod
    fun disconnect(call: PluginCall) {
        val appCtx = context.applicationContext
        runOnSessionExecutor(call) {
            bgPoller.configure(BackgroundConfig())
            bgPoller.stopWithoutCollect()
            M73ForegroundService.stop(appCtx)
            disconnectAllTransportsSync()
            call.resolve()
        }
    }

    @PluginMethod
    fun startPollingStream(call: PluginCall) {
        if (activeTransportKind != "ble") {
            call.resolve()
            return
        }
        val primaryCmd = call.getString("primaryCmd", "21011") ?: "21011"
        val primaryTarget = call.getString("primaryTarget", "2101") ?: "2101"
        val defaultHeader = if (primaryTarget == "2103") "6103" else "6101"
        val defaultMinLen = if (primaryTarget == "2103") 34 else 148
        val expectedHeader = call.getString("expectedHeader", defaultHeader) ?: defaultHeader
        val rawMinHexLen = call.getInt("minHexLen", defaultMinLen) ?: defaultMinLen
        val minHexLen = maxOf(rawMinHexLen, expectedHeader.length)
        val syncCmd = call.getString("syncCmd")?.takeIf { it.isNotEmpty() }
        val syncTarget = call.getString("syncTarget")?.takeIf { it.isNotEmpty() }
        val syncHeader = call.getString("syncHeader")?.takeIf { it.isNotEmpty() }
        val rawSyncMinHexLen = call.getInt("syncMinHexLen", 148) ?: 148
        val syncMinHexLen = maxOf(rawSyncMinHexLen, syncHeader?.length ?: 0)
        val syncIntervalMs = maxOf(0, call.getInt("syncIntervalMs", 0) ?: 0).toLong()
        val timeoutMs = call.getInt("timeoutMs", 1200) ?: 1200
        val allowCrRepeat = call.getBoolean("allowCrRepeat", true) ?: true

        val cfg = PollingStreamConfig(
            primaryCmd = primaryCmd,
            primaryTarget = primaryTarget,
            expectedHeader = expectedHeader,
            minHexLen = minHexLen,
            syncCmd = syncCmd,
            syncTarget = syncTarget,
            syncHeader = syncHeader,
            syncMinHexLen = syncMinHexLen,
            syncIntervalMs = syncIntervalMs,
            timeoutMs = timeoutMs,
            allowCrRepeat = allowCrRepeat
        )
        transport.startPollingStream(cfg)
        call.resolve()
    }

    @PluginMethod
    fun stopPollingStream(call: PluginCall) {
        transport.stopPollingStream {
            call.resolve()
        }
    }

    @PluginMethod
    fun send(call: PluginCall) {
        val cmd = call.getString("cmd")
        if (cmd == null) {
            call.reject("Не передана команда cmd")
            return
        }
        val timeoutMs = call.getInt("timeoutMs", 1200) ?: 1200
        val handleSendResult: (Result<CommandResponse>) -> Unit = { res ->
            res.fold(
                onSuccess = { value ->
                    val out = JSObject().apply {
                        put("response", value.response)
                        put("rttMs", value.rttMs)
                        put("zeroRxTimeouts", value.zeroRxTimeouts)
                    }
                    call.resolve(out)
                },
                onFailure = { err ->
                    val bleErr = err as? M73BleError
                    when {
                        bleErr?.isBgHandoff == true -> call.reject("BG_HANDOFF", "BG_HANDOFF")
                        bleErr?.timeoutZeroRxCount != null ->
                            call.reject(bleErr.message ?: "Таймаут ответа от ELM327", "TIMEOUT_${bleErr.timeoutZeroRxCount}", bleErr)
                        err is Exception -> call.reject(err.message ?: "Ошибка транспорта", err)
                        else -> call.reject(err.message ?: "Ошибка транспорта")
                    }
                }
            )
        }
        when (activeTransportKind) {
            "spp" -> sppTransport.send(cmd, timeoutMs, handleSendResult)
            "wifi" -> wifiTransport.send(cmd, timeoutMs, handleSendResult)
            else -> transport.send(cmd, timeoutMs, fromBackground = false, handleSendResult)
        }
    }

    @PluginMethod
    fun isConnected(call: PluginCall) {
        val out = when (activeTransportKind) {
            "spp" -> {
                val info = sppTransport.connectedDeviceInfo
                JSObject().apply {
                    put("connected", sppTransport.isConnected)
                    put("id", info?.id ?: "")
                    put("name", info?.name ?: "")
                    put("transport", "spp")
                    put("zeroRxTimeouts", sppTransport.consecutiveZeroRxTimeouts)
                }
            }
            "wifi" -> {
                val info = wifiTransport.connectedDeviceInfo
                JSObject().apply {
                    put("connected", wifiTransport.isConnected)
                    put("id", info?.id ?: "")
                    put("name", info?.name ?: "")
                    put("transport", "wifi")
                    put("zeroRxTimeouts", wifiTransport.consecutiveZeroRxTimeouts)
                }
            }
            else -> {
                val info = transport.connectedDeviceInfo
                JSObject().apply {
                    put("connected", transport.isConnected)
                    put("id", info?.id ?: "")
                    put("name", info?.name ?: "")
                    put("transport", "ble")
                    put("zeroRxTimeouts", transport.consecutiveZeroRxTimeouts)
                }
            }
        }
        call.resolve(out)
    }

    @PluginMethod
    fun setKeepScreenOn(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        val act = activity
        if (act == null) {
            call.resolve(JSObject().put("enabled", false))
            return
        }
        act.runOnUiThread {
            if (enabled) {
                act.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            } else {
                act.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            }
            call.resolve(JSObject().put("enabled", enabled))
        }
    }

    @PluginMethod
    fun setAudioKeepAlive(call: PluginCall) {
        // На Android фоновая работа обеспечивается Foreground Service (connectedDevice) + WakeLock
        // без захвата аудиофокуса и без влияния на BT-магнитолу.
        val enabled = call.getBoolean("enabled", false) ?: false
        audioEnabled = enabled
        call.resolve(JSObject().put("enabled", enabled))
    }

    @PluginMethod
    fun configureBackgroundPolling(call: PluginCall) {
        val armed = call.getBoolean("armed", false) ?: false
        val tripId = getLongCompat(call, "tripId", 0L)
        val tripStartedAt = getLongCompat(call, "tripStartedAt", 0L)
        val cfg = BackgroundConfig(
            armed = armed,
            pollCmd = call.getString("pollCmd", "21011") ?: "21011",
            activeRegulatorId = call.getString("activeRegulatorId")?.takeIf { it.isNotEmpty() },
            tripId = tripId,
            tripStartedAt = tripStartedAt,
            audioKeepAlive = call.getBoolean("audioKeepAlive", audioEnabled) ?: audioEnabled,
            useStableSuffixTiming = call.getBoolean("useStableSuffixTiming", false) ?: false
        )
        bgPoller.configure(cfg)
        // Запускаем Foreground Service заранее, пока приложение на переднем плане (до onStop и сна экрана)
        val appCtx = context.applicationContext
        val kind = activeTransportKind
        if (armed && isAnyTransportConnected()) {
            requestPostNotificationsIfNeeded()
            M73ForegroundService.start(appCtx, tripId > 0L, kind)
        } else if (!armed && !bgPoller.isRunning) {
            M73ForegroundService.stop(appCtx)
        }
        call.resolve()
    }

    @PluginMethod
    fun startBackgroundPolling(call: PluginCall) {
        bgPoller.startIfArmed("jsVisibilityHidden")
        call.resolve()
    }

    @PluginMethod
    fun stopBackgroundPolling(call: PluginCall) {
        runOnSessionExecutor(call) {
            val result = bgPoller.stopAndCollect()
            val connectedNow = isAnyTransportConnected()
            val kind = activeTransportKind
            result.put("transport", kind)
            result.put("transportConnected", connectedNow)
            // Для SPP/Wi-Fi не подменяем статус живого транспорта значением BLE=false
            if (kind != "ble") {
                result.put("bleConnected", connectedNow)
            }
            call.resolve(result)
        }
    }

    @PluginMethod
    fun getPendingBackgroundLog(call: PluginCall) {
        runOnSessionExecutor(call) {
            val payload = logStore.findPendingSession()
            if (payload == null || payload.frames.isEmpty()) {
                call.resolve(JSObject().put("hasPending", false))
                return@runOnSessionExecutor
            }
            val framesArr = JSArray()
            payload.frames.forEach { framesArr.put(it.toJSObject()) }
            val eventsArr = JSArray()
            payload.events.forEach { eventsArr.put(it.toJSObject()) }

            val out = JSObject().apply {
                put("hasPending", true)
                put("sessionFile", payload.sessionFile)
                put("tripId", payload.tripId.toDouble())
                put("tripStartedAt", payload.tripStartedAt.toDouble())
                put("pollCmd", payload.pollCmd)
                put("frames", framesArr)
                put("events", eventsArr)
            }
            call.resolve(out)
        }
    }

    @PluginMethod
    fun clearPendingBackgroundLog(call: PluginCall) {
        val sessionFile = call.getString("sessionFile")
        runOnSessionExecutor(call) {
            logStore.deleteSession(sessionFile)
            call.resolve()
        }
    }

    @PluginMethod
    fun saveAndShareFile(call: PluginCall) {
        val fileName = call.getString("fileName")
        val base64Data = call.getString("base64Data")
        if (fileName.isNullOrEmpty() || base64Data.isNullOrEmpty()) {
            call.reject("Не переданы fileName или base64Data")
            return
        }
        val mimeType = call.getString("mimeType")
        runOnIoExecutor(call) {
            FileShareHelper.saveAndShare(
                context = context.applicationContext,
                activity = activity,
                fileName = fileName,
                base64Data = base64Data,
                mimeType = mimeType
            ) { res ->
                res.fold(
                    onSuccess = { info ->
                        val out = JSObject().apply {
                            put("path", info.privatePath)
                            put("publicPath", info.publicPath ?: "")
                            put("savedToDownloads", info.savedToDownloads)
                        }
                        call.resolve(out)
                    },
                    onFailure = { err -> call.reject(err.message ?: "Ошибка экспорта файла") }
                )
            }
        }
    }

    @PluginMethod
    fun getAppInfo(call: PluginCall) {
        val ctx = context
        var version = "60.1.0"
        var build = "1"
        val bundleId = ctx?.packageName ?: "io.github.weissvv.carlab"
        try {
            if (ctx != null) {
                val pkgInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    ctx.packageManager.getPackageInfo(bundleId, PackageManager.PackageInfoFlags.of(0))
                } else {
                    @Suppress("DEPRECATION")
                    ctx.packageManager.getPackageInfo(bundleId, 0)
                }
                version = pkgInfo.versionName ?: version
                build = PackageInfoCompat.getLongVersionCode(pkgInfo).toString()
            }
        } catch (_: Exception) {
        }

        val out = JSObject().apply {
            put("platform", "android")
            put("version", version)
            put("build", build)
            put("bundleId", bundleId)
            put("audioKeepAlive", audioEnabled)
        }
        call.resolve(out)
    }
}
