package io.github.weissvv.carlab.ble

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Build
import android.view.WindowManager
import androidx.activity.OnBackPressedCallback
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.pm.PackageInfoCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.util.Locale
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.cancel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull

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

    private val pluginScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    // Последовательная сериализация операций управления сессией (FIFO без гонок disconnect/stopBackgroundPolling)
    private val sessionDispatcher = Dispatchers.IO.limitedParallelism(1)
    private val sessionMutex = Mutex()
    // Отдельная сериализация для файлового экспорта (не блокирует сессионные команды)
    private val ioDispatcher = Dispatchers.IO.limitedParallelism(1)
    private val ioMutex = Mutex()
    @Volatile
    private var isDestroyed = false
    @Volatile
    private var switchingTransport = false
    @Volatile
    private var activityStopped = false
    private val lifecycleGen = AtomicLong(0L)
    private val lifecycleEmitLock = Any()
    private val connectStateLock = Any()
    private val sessionOpGen = AtomicLong(0L)
    private var inFlightConnect = false
    private val audioLock = Any()
    private var _audioEnabled = true
    private var backPressedCallback: OnBackPressedCallback? = null
    @Volatile
    private var notificationsRequestedOnce = false

    private fun beginSessionOpAndAbortInFlightConnect(): Long {
        synchronized(connectStateLock) {
            val gen = sessionOpGen.incrementAndGet()
            if (inFlightConnect) {
                if (::transport.isInitialized) transport.disconnect(null)
                if (::sppTransport.isInitialized) sppTransport.disconnect(null)
                if (::wifiTransport.isInitialized) wifiTransport.disconnect(null)
            }
            return gen
        }
    }

    private fun launchSession(call: PluginCall? = null, block: suspend () -> Unit) {
        if (isDestroyed || !pluginScope.isActive) {
            call?.reject("Плагин остановлен")
            return
        }
        pluginScope.launch(sessionDispatcher) {
            sessionMutex.withLock {
                try {
                    block()
                } catch (ce: CancellationException) {
                    throw ce
                } catch (e: Exception) {
                    call?.reject(e.message ?: "Внутренняя ошибка плагина", e)
                }
            }
        }
    }

    private fun launchIo(call: PluginCall? = null, block: suspend () -> Unit) {
        if (isDestroyed || !pluginScope.isActive) {
            call?.reject("Плагин остановлен")
            return
        }
        pluginScope.launch(ioDispatcher) {
            ioMutex.withLock {
                try {
                    block()
                } catch (ce: CancellationException) {
                    throw ce
                } catch (e: Exception) {
                    call?.reject(e.message ?: "Внутренняя ошибка экспорта", e)
                }
            }
        }
    }

    private inline fun runCleanupSafely(action: () -> Unit) {
        try {
            action()
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: Exception) {
        }
    }

    private fun requestPostNotificationsIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || notificationsRequestedOnce) return
        val act = activity ?: return
        if (act.isFinishing || act.isDestroyed) return
        if (ContextCompat.checkSelfPermission(act, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) {
            notificationsRequestedOnce = true
            return
        }
        notificationsRequestedOnce = true
        act.runOnUiThread {
            if (act.isFinishing || act.isDestroyed) return@runOnUiThread
            try {
                ActivityCompat.requestPermissions(act, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 7302)
            } catch (_: Exception) {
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
        bgPoller = BackgroundPoller(appCtx, activeTransport(), logStore, activeTransportKind)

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
        configureEdgeToEdgeWindow()
    }

    /**
     * Включает edge-to-edge на Android ≤ 14 (единообразно с Android 15/16 и iOS):
     * WebView рисуется от y=0 под прозрачным статус-баром, поэтому env(safe-area-inset-top)
     * от Capacitor 8 SystemBars даёт ровно один отступ без пустой полосы в шапке.
     */
    private fun configureEdgeToEdgeWindow() {
        val act = activity ?: return
        act.runOnUiThread {
            if (act.isFinishing || act.isDestroyed) return@runOnUiThread
            val win = act.window ?: return@runOnUiThread
            WindowCompat.setDecorFitsSystemWindows(win, false)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                win.attributes = win.attributes.apply {
                    layoutInDisplayCutoutMode =
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                            WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                        } else {
                            WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
                        }
                }
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                @Suppress("DEPRECATION")
                run {
                    win.statusBarColor = Color.TRANSPARENT
                    win.navigationBarColor = Color.TRANSPARENT
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                win.isStatusBarContrastEnforced = false
                win.isNavigationBarContrastEnforced = false
            }
            val controller = WindowCompat.getInsetsController(win, win.decorView)
            controller.isAppearanceLightStatusBars = false
            controller.isAppearanceLightNavigationBars = false
            ViewCompat.requestApplyInsets(win.decorView)
        }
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

    private fun getStringListCompat(call: PluginCall, key: String): List<String> {
        val arr = call.getArray(key) ?: return emptyList()
        val out = ArrayList<String>(arr.length())
        for (i in 0 until arr.length()) {
            val item = arr.opt(i)
            if (item is String) {
                val trimmed = item.trim()
                if (trimmed.isNotEmpty()) {
                    out.add(trimmed)
                }
            }
        }
        return out
    }

    private fun transportForKind(kind: String): ElmTransport {
        return when (kind) {
            "spp" -> sppTransport
            "wifi" -> wifiTransport
            else -> transport
        }
    }

    private fun activeTransport(): ElmTransport = transportForKind(activeTransportKind)

    private suspend fun prepareTransportSwitchOnSession(kind: String) {
        val next = transportForKind(kind)
        if (activeTransportKind == kind) {
            bgPoller.stopWithoutCollect()
        } else {
            bgPoller.setActiveTransport(next, kind)
            activeTransportKind = kind
        }
    }

    override fun handleOnStop() {
        super.handleOnStop()
        val myGen = synchronized(lifecycleEmitLock) {
            activityStopped = true
            lifecycleGen.incrementAndGet()
        }
        launchSession {
            val stillStoppedBeforeStart = synchronized(lifecycleEmitLock) {
                activityStopped && lifecycleGen.get() == myGen
            }
            if (!stillStoppedBeforeStart) {
                return@launchSession
            }
            bgPoller.startIfArmed("didEnterBackground")
            val shouldEmitBackground = synchronized(lifecycleEmitLock) {
                activityStopped && lifecycleGen.get() == myGen
            }
            if (shouldEmitBackground) {
                val data = JSObject().apply {
                    put("bgPollerRunning", bgPoller.isRunning)
                }
                notifyListeners("appBackground", data)
            }
        }
    }

    override fun handleOnStart() {
        super.handleOnStart()
        val myGen = synchronized(lifecycleEmitLock) {
            activityStopped = false
            lifecycleGen.incrementAndGet()
        }
        launchSession {
            val stillForeground = synchronized(lifecycleEmitLock) {
                !activityStopped && lifecycleGen.get() == myGen
            }
            if (!stillForeground) {
                return@launchSession
            }
            val kind = activeTransportKind
            val data = JSObject().apply {
                put("bgPollerRunning", bgPoller.isRunning)
                put("connected", transportForKind(kind).isConnected)
                put("transport", kind)
            }
            notifyListeners("appForeground", data)
        }
    }

    private fun isAnyTransportConnected(): Boolean = activeTransport().isConnected

    override fun handleOnDestroy() {
        isDestroyed = true
        backPressedCallback?.remove()
        backPressedCallback = null
        val appCtx = context?.applicationContext
        if (::bgPoller.isInitialized) {
            runCleanupSafely { bgPoller.configure(BackgroundConfig()) }
        }
        runCleanupSafely {
            appCtx?.let { M73ForegroundService.stop(it) }
        }
        pluginScope.cancel()
        // Освобождение нативных транспортов, сокетов и fsync логов выполняем на Dispatchers.IO,
        // чтобы гарантированно избежать ANR на Main Thread при закрытии Activity.
        val cleanupScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        cleanupScope.launch {
            try {
                runCleanupSafely {
                    val lockedDone = withTimeoutOrNull(1500L) {
                        ioMutex.withLock {
                            FileShareHelper.abortAllExports()
                        }
                        true
                    }
                    if (lockedDone != true) {
                        FileShareHelper.abortAllExports()
                    }
                }
                if (::bgPoller.isInitialized) {
                    runCleanupSafely { bgPoller.shutdown() }
                }
                if (::logStore.isInitialized) {
                    runCleanupSafely { logStore.shutdown() }
                }
                if (::transport.isInitialized) {
                    runCleanupSafely { transport.destroy() }
                }
                if (::sppTransport.isInitialized) {
                    runCleanupSafely { sppTransport.destroy() }
                }
                if (::wifiTransport.isInitialized) {
                    runCleanupSafely { wifiTransport.destroy() }
                }
            } finally {
                cleanupScope.cancel()
            }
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

    private suspend fun disconnectTransports(ble: Boolean, spp: Boolean, wifi: Boolean) {
        val waiters = ArrayList<CompletableDeferred<Unit>>(3)
        if (ble) {
            transport.stopPollingStream(null)
            val d = CompletableDeferred<Unit>()
            waiters.add(d)
            transport.disconnect { d.complete(Unit) }
        }
        if (spp) {
            val d = CompletableDeferred<Unit>()
            waiters.add(d)
            sppTransport.disconnect { d.complete(Unit) }
        }
        if (wifi) {
            val d = CompletableDeferred<Unit>()
            waiters.add(d)
            wifiTransport.disconnect { d.complete(Unit) }
        }
        if (waiters.isNotEmpty()) {
            withTimeoutOrNull(1500L) {
                waiters.awaitAll()
            }
        }
    }

    private suspend fun disconnectAllTransports() {
        disconnectTransports(ble = true, spp = true, wifi = true)
    }

    private fun executeConnect(call: PluginCall) {
        val deviceId = call.getString("deviceId") ?: ""
        val timeoutMs = call.getInt("timeoutMs", 12000) ?: 12000
        val myGen = beginSessionOpAndAbortInFlightConnect()
        launchSession(call) {
            if (sessionOpGen.get() != myGen) {
                call.reject("Подключение BLE отменено")
                return@launchSession
            }
            switchingTransport = true
            try {
                prepareTransportSwitchOnSession("ble")
                disconnectTransports(ble = false, spp = true, wifi = true)
            } finally {
                switchingTransport = false
            }

            val deferred = CompletableDeferred<Result<ConnectedDeviceInfo>>()
            val started = synchronized(connectStateLock) {
                if (sessionOpGen.get() != myGen) {
                    false
                } else {
                    inFlightConnect = true
                    transport.connect(deviceId, timeoutMs) { res ->
                        deferred.complete(res)
                    }
                    true
                }
            }
            if (!started) {
                call.reject("Подключение BLE отменено")
                return@launchSession
            }

            val res = try {
                deferred.await()
            } finally {
                synchronized(connectStateLock) {
                    inFlightConnect = false
                }
            }
            if (sessionOpGen.get() != myGen) {
                if (res.isSuccess) {
                    transport.disconnect(null)
                }
                call.reject("Подключение BLE отменено")
                return@launchSession
            }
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
        val myGen = beginSessionOpAndAbortInFlightConnect()
        launchSession(call) {
            if (sessionOpGen.get() != myGen) {
                call.reject("Подключение BT Classic SPP отменено")
                return@launchSession
            }
            switchingTransport = true
            try {
                prepareTransportSwitchOnSession("spp")
                disconnectTransports(ble = true, spp = false, wifi = true)
            } finally {
                switchingTransport = false
            }

            val deferred = CompletableDeferred<Result<SppDeviceInfo>>()
            val started = synchronized(connectStateLock) {
                if (sessionOpGen.get() != myGen) {
                    false
                } else {
                    inFlightConnect = true
                    sppTransport.connect(address, timeoutMs) { res ->
                        deferred.complete(res)
                    }
                    true
                }
            }
            if (!started) {
                call.reject("Подключение BT Classic SPP отменено")
                return@launchSession
            }

            val res = try {
                deferred.await()
            } finally {
                synchronized(connectStateLock) {
                    inFlightConnect = false
                }
            }
            if (sessionOpGen.get() != myGen) {
                if (res.isSuccess) {
                    sppTransport.disconnect(null)
                }
                call.reject("Подключение BT Classic SPP отменено")
                return@launchSession
            }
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

    @PluginMethod
    fun connectWifi(call: PluginCall) {
        val host = call.getString("host", "192.168.0.10") ?: "192.168.0.10"
        val port = call.getInt("port", 35000) ?: 35000
        val timeoutMs = call.getInt("timeoutMs", 8000) ?: 8000
        val myGen = beginSessionOpAndAbortInFlightConnect()
        launchSession(call) {
            if (sessionOpGen.get() != myGen) {
                call.reject("Подключение Wi-Fi ELM327 отменено")
                return@launchSession
            }
            switchingTransport = true
            try {
                prepareTransportSwitchOnSession("wifi")
                disconnectTransports(ble = true, spp = true, wifi = false)
            } finally {
                switchingTransport = false
            }

            val deferred = CompletableDeferred<Result<WifiDeviceInfo>>()
            val started = synchronized(connectStateLock) {
                if (sessionOpGen.get() != myGen) {
                    false
                } else {
                    inFlightConnect = true
                    wifiTransport.connect(host, port, timeoutMs) { res ->
                        deferred.complete(res)
                    }
                    true
                }
            }
            if (!started) {
                call.reject("Подключение Wi-Fi ELM327 отменено")
                return@launchSession
            }

            val res = try {
                deferred.await()
            } finally {
                synchronized(connectStateLock) {
                    inFlightConnect = false
                }
            }
            if (sessionOpGen.get() != myGen) {
                if (res.isSuccess) {
                    wifiTransport.disconnect(null)
                }
                call.reject("Подключение Wi-Fi ELM327 отменено")
                return@launchSession
            }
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

    @PluginMethod
    fun disconnect(call: PluginCall) {
        val appCtx = context.applicationContext
        beginSessionOpAndAbortInFlightConnect()
        launchSession(call) {
            bgPoller.configure(BackgroundConfig())
            bgPoller.stopWithoutCollect()
            M73ForegroundService.stop(appCtx)
            disconnectAllTransports()
            call.resolve()
        }
    }

    @PluginMethod
    fun startPollingStream(call: PluginCall) {
        if (switchingTransport || activeTransportKind != "ble") {
            call.resolve(JSObject().apply { put("started", false) })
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
        val started = transport.startPollingStream(cfg)
        call.resolve(JSObject().apply { put("started", started) })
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
        if (switchingTransport) {
            call.reject(M73BleError.NotConnected().message ?: "Адаптер не подключен")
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
            "spp" -> sppTransport.send(cmd, timeoutMs, fromBackground = false, handleSendResult)
            "wifi" -> wifiTransport.send(cmd, timeoutMs, fromBackground = false, handleSendResult)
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
        val pollCmd = call.getString("pollCmd")
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: BackgroundConfig.DEFAULT_POLL_CMD
        val expectedHeader = call.getString("expectedHeader")
            ?.trim()
            ?.uppercase(Locale.US)
            ?.takeIf { it.isNotEmpty() }
            ?: BackgroundConfig.DEFAULT_EXPECTED_HEADER
        val rawMinHexLen = call.getInt("minHexLen", BackgroundConfig.DEFAULT_MIN_HEX_LEN)
            ?: BackgroundConfig.DEFAULT_MIN_HEX_LEN
        val minHexLen = maxOf(
            if (rawMinHexLen > 0) rawMinHexLen else BackgroundConfig.DEFAULT_MIN_HEX_LEN,
            expectedHeader.length
        )
        val cfg = BackgroundConfig(
            armed = armed,
            pollCmd = pollCmd,
            expectedHeader = expectedHeader,
            minHexLen = minHexLen,
            activeRegulatorId = call.getString("activeRegulatorId")?.trim()?.takeIf { it.isNotEmpty() },
            tripId = tripId,
            tripStartedAt = tripStartedAt,
            audioKeepAlive = call.getBoolean("audioKeepAlive", audioEnabled) ?: audioEnabled,
            useStableSuffixTiming = call.getBoolean("useStableSuffixTiming", false) ?: false,
            releaseCommands = getStringListCompat(call, "releaseCommands"),
            reinitCommands = getStringListCompat(call, "reinitCommands"),
            restoreBusCommands = getStringListCompat(call, "restoreBusCommands")
        )
        val appCtx = context.applicationContext
        launchSession(call) {
            bgPoller.configure(cfg)
            // Запускаем Foreground Service заранее, пока приложение на переднем плане (до onStop и сна экрана)
            val kind = activeTransportKind
            val shouldRequestNotifications = armed && transportForKind(kind).isConnected
            if (shouldRequestNotifications) {
                M73ForegroundService.start(appCtx, tripId > 0L, kind)
            } else if (!armed && !bgPoller.isRunning) {
                M73ForegroundService.stop(appCtx)
            }
            call.resolve()
            if (shouldRequestNotifications) {
                requestPostNotificationsIfNeeded()
            }
        }
    }

    @PluginMethod
    fun startBackgroundPolling(call: PluginCall) {
        launchSession(call) {
            bgPoller.startIfArmed("jsVisibilityHidden")
            call.resolve()
        }
    }

    @PluginMethod
    fun stopBackgroundPolling(call: PluginCall) {
        val maxInlineFrames = call.getInt("maxInlineFrames", 0) ?: 0
        launchSession(call) {
            val result = bgPoller.stopAndCollect()
            if (maxInlineFrames > 0) {
                val sessionFile = result.optString("sessionFile", "")
                val framesArr = result.optJSONArray("frames")
                if (sessionFile.isNotEmpty() && framesArr != null) {
                    val total = framesArr.length()
                    result.put("totalFrames", total)
                    if (total > maxInlineFrames) {
                        val sliced = JSArray()
                        for (i in 0 until maxInlineFrames) {
                            sliced.put(framesArr.get(i))
                        }
                        result.put("frames", sliced)
                        result.put("hasMore", true)
                        result.put("nextOffset", maxInlineFrames)
                    } else {
                        result.put("hasMore", false)
                        result.put("nextOffset", total)
                    }
                }
            }
            val kind = activeTransportKind
            val connectedNow = transportForKind(kind).isConnected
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
        val requestedFile = call.getString("sessionFile")?.trim()
        val offset = (call.getInt("offset", 0) ?: 0).coerceAtLeast(0)
        val limit = (call.getInt("limit", 0) ?: 0).coerceAtLeast(0)
        launchIo(call) {
            val payload = if (!requestedFile.isNullOrEmpty()) {
                logStore.readSessionPage(requestedFile, offset, limit)
            } else {
                val pending = logStore.findPendingSession()
                if (pending != null && (limit > 0 || offset > 0)) {
                    val safeOffset = offset.coerceIn(0, pending.frames.size)
                    val safeLimit = if (limit > 0) limit else pending.frames.size
                    val end = (safeOffset + safeLimit).coerceAtMost(pending.frames.size)
                    val slice = if (safeOffset < end) pending.frames.subList(safeOffset, end).toList() else emptyList()
                    BackgroundSessionPayload(
                        sessionFile = pending.sessionFile,
                        tripId = pending.tripId,
                        tripStartedAt = pending.tripStartedAt,
                        pollCmd = pending.pollCmd,
                        frames = slice,
                        events = if (safeOffset == 0) pending.events else emptyList(),
                        totalFrames = pending.frames.size,
                        hasMore = end < pending.frames.size,
                        nextOffset = end
                    )
                } else {
                    pending
                }
            }
            if (payload == null || payload.totalFrames == 0) {
                call.resolve(JSObject().put("hasPending", false))
                return@launchIo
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
                put("totalFrames", payload.totalFrames)
                put("hasMore", payload.hasMore)
                put("nextOffset", payload.nextOffset)
            }
            call.resolve(out)
        }
    }

    @PluginMethod
    fun clearPendingBackgroundLog(call: PluginCall) {
        val sessionFile = call.getString("sessionFile")
        launchIo(call) {
            logStore.deleteSession(sessionFile)
            call.resolve()
        }
    }

    @PluginMethod
    fun beginFileExport(call: PluginCall) {
        val fileName = call.getString("fileName")
        if (fileName.isNullOrBlank()) {
            call.reject("Не передан fileName")
            return
        }
        val mimeType = call.getString("mimeType")
        launchIo(call) {
            FileShareHelper.beginExport(
                context = context.applicationContext,
                fileName = fileName,
                mimeType = mimeType
            ).fold(
                onSuccess = { handle -> call.resolve(JSObject().put("handle", handle)) },
                onFailure = { err -> call.reject(err.message ?: "Ошибка инициализации экспорта") }
            )
        }
    }

    @PluginMethod
    fun appendFileChunk(call: PluginCall) {
        val handle = call.getString("handle")
        val base64Chunk = call.getString("base64Chunk")
        if (handle.isNullOrBlank() || base64Chunk == null) {
            call.reject("Не переданы handle или base64Chunk")
            return
        }
        launchIo(call) {
            FileShareHelper.appendChunk(handle, base64Chunk).fold(
                onSuccess = { call.resolve() },
                onFailure = { err -> call.reject(err.message ?: "Ошибка записи чанка экспорта") }
            )
        }
    }

    @PluginMethod
    fun finishFileExport(call: PluginCall) {
        val handle = call.getString("handle")
        if (handle.isNullOrBlank()) {
            call.reject("Не передан handle")
            return
        }
        launchIo(call) {
            FileShareHelper.finishExport(
                context = context.applicationContext,
                activity = activity,
                handle = handle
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
                    onFailure = { err -> call.reject(err.message ?: "Ошибка завершения экспорта") }
                )
            }
        }
    }

    @PluginMethod
    fun abortFileExport(call: PluginCall) {
        val handle = call.getString("handle")
        if (handle.isNullOrBlank()) {
            call.resolve()
            return
        }
        launchIo(call) {
            FileShareHelper.abortExport(handle)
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
        launchIo(call) {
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
        var version = "0.0.0"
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
