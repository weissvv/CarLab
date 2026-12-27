package io.github.weissvv.carlab.ble

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

class M73ForegroundService : Service() {

    companion object {
        private const val CHANNEL_ID = "carlab_ble_bg_channel"
        private const val NOTIFICATION_ID = 7301
        private const val ACTION_START = "io.github.weissvv.carlab.ble.ACTION_START_BG"
        private const val ACTION_STOP = "io.github.weissvv.carlab.ble.ACTION_STOP_BG"
        private const val EXTRA_IS_RECORDING = "isRecording"
        private const val EXTRA_TRANSPORT_KIND = "transportKind"
        private const val WAKE_LOCK_TIMEOUT_MS = 6L * 60L * 60L * 1000L

        private val stateLock = Any()
        private val wakeLockLock = Any()

        @Volatile
        private var activeInstance: M73ForegroundService? = null

        @Volatile
        var isServiceRunning: Boolean = false
            private set

        val isWakeLockHeld: Boolean
            get() = activeInstance?.wakeLock?.isHeld == true

        @Volatile
        var lastStartError: String? = null
            private set

        @Volatile
        private var currentRecordingState: Boolean? = null

        @Volatile
        private var currentTransportKind: String = "ble"

        @Volatile
        private var desiredRecordingState: Boolean = false

        @Volatile
        private var desiredTransportKind: String = "ble"

        @Volatile
        private var startRequested: Boolean = false

        private var serviceGen: Long = 0L

        fun statusSummary(): String {
            val errPart = lastStartError?.takeIf { it.isNotEmpty() }?.let { " err=$it" } ?: ""
            return "run=${if (isServiceRunning) 1 else 0} wl=${if (isWakeLockHeld) 1 else 0}$errPart"
        }

        private fun hasConnectedDevicePermission(context: Context, transportKind: String = "ble"): Boolean {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return true
            if (transportKind == "wifi") {
                val hasNet = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.CHANGE_NETWORK_STATE
                ) == PackageManager.PERMISSION_GRANTED
                if (hasNet) return true
            }
            return ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.BLUETOOTH_CONNECT
            ) == PackageManager.PERMISSION_GRANTED
        }

        fun start(
            context: Context,
            isRecording: Boolean,
            transportKind: String = "ble",
            allowBackgroundStart: Boolean = true
        ) {
            val cleanTransport = when (transportKind) {
                "spp", "wifi" -> transportKind
                else -> "ble"
            }
            if (!hasConnectedDevicePermission(context, cleanTransport)) {
                lastStartError = if (cleanTransport == "wifi") "MissingConnectedDevicePerm" else "MissingBluetoothConnect"
                return
            }
            val existing: M73ForegroundService?
            synchronized(stateLock) {
                existing = if (isServiceRunning) activeInstance else null
                if (existing == null && !allowBackgroundStart && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    lastStartError = "SkippedBgStart"
                    return
                }
                startRequested = true
                desiredRecordingState = isRecording
                desiredTransportKind = cleanTransport
                if (existing != null && existing.wakeLock?.isHeld == true && currentRecordingState == isRecording && currentTransportKind == cleanTransport) {
                    return
                }
            }
            if (existing != null) {
                existing.updateRunningState(isRecording, cleanTransport)
                return
            }
            val intent = Intent(context, M73ForegroundService::class.java).apply {
                action = ACTION_START
                putExtra(EXTRA_IS_RECORDING, isRecording)
                putExtra(EXTRA_TRANSPORT_KIND, cleanTransport)
            }
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (e: Exception) {
                synchronized(stateLock) {
                    if (!isServiceRunning) {
                        startRequested = false
                    }
                }
                lastStartError = "${e.javaClass.simpleName}:${e.message ?: "startFailed"}"
            }
        }

        fun stop(context: Context) {
            val shouldCallStopService: Boolean
            synchronized(stateLock) {
                val wasRequested = startRequested
                startRequested = false
                serviceGen += 1L
                currentRecordingState = null
                // Если startForegroundService() уже вызван, но onStartCommand ещё не пришёл — НЕ вызываем stopService()
                // в гонке (риск ForegroundServiceDidNotStartInTimeException на Android 8-11): onStartCommand сам
                // вызовет обязательный startForeground() и немедленно завершится через stopSelf(startId).
                shouldCallStopService = isServiceRunning
                if (isServiceRunning) {
                    // Снимаем флаги ДО stopService(), чтобы немедленный start() всегда вызвал startForegroundService()
                    // и не опирался на умирающий экземпляр службы
                    isServiceRunning = false
                    activeInstance = null
                }
                if (!shouldCallStopService && !wasRequested) {
                    return
                }
            }
            if (shouldCallStopService) {
                val intent = Intent(context, M73ForegroundService::class.java).apply {
                    action = ACTION_STOP
                }
                try {
                    context.stopService(intent)
                } catch (_: Exception) {
                }
            }
            val stillStopped = synchronized(stateLock) { !startRequested && !isServiceRunning }
            if (stillStopped) {
                try {
                    val nm = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                    nm?.cancel(NOTIFICATION_ID)
                } catch (_: Exception) {
                }
            }
        }
    }

    @Volatile
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    private fun updateRunningState(isRecording: Boolean, transportKind: String = "ble") {
        val myGen = synchronized(stateLock) {
            if (!startRequested || !isServiceRunning || activeInstance !== this) return
            currentRecordingState = isRecording
            currentTransportKind = transportKind
            serviceGen
        }
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        try {
            ensureChannel()
            nm?.notify(NOTIFICATION_ID, buildNotification(isRecording, transportKind))
        } catch (_: Exception) {
        }
        val stillActive = synchronized(stateLock) {
            startRequested && isServiceRunning && activeInstance === this && serviceGen == myGen
        }
        if (!stillActive) {
            try {
                nm?.cancel(NOTIFICATION_ID)
            } catch (_: Exception) {
            }
            releaseWakeLock()
            return
        }
        acquireWakeLock()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val isStopAction = (intent?.action == ACTION_STOP)
        val (isRecording, transportKind) = synchronized(stateLock) {
            if (startRequested && !isStopAction) {
                Pair(desiredRecordingState, desiredTransportKind)
            } else {
                Pair(
                    intent?.getBooleanExtra(EXTRA_IS_RECORDING, false) ?: false,
                    intent?.getStringExtra(EXTRA_TRANSPORT_KIND) ?: currentTransportKind
                )
            }
        }
        ensureChannel()
        val notification = buildNotification(isRecording, transportKind)
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
            val shouldStopNow = synchronized(stateLock) {
                if (isStopAction || !startRequested) {
                    isServiceRunning = false
                    currentRecordingState = null
                    if (activeInstance === this) activeInstance = null
                    true
                } else {
                    activeInstance = this
                    isServiceRunning = true
                    currentRecordingState = isRecording
                    currentTransportKind = transportKind
                    lastStartError = null
                    false
                }
            }
            if (shouldStopNow) {
                // stop() успел прийти до onStartCommand — после обязательного startForeground сразу гасим конкретный startId
                releaseWakeLock()
                stopForegroundCompat()
                stopSelf(startId)
                return START_NOT_STICKY
            }
        } catch (e: Exception) {
            lastStartError = "${e.javaClass.simpleName}:${e.message ?: "fgFailed"}"
            synchronized(stateLock) {
                isServiceRunning = false
                currentRecordingState = null
                startRequested = false
                if (activeInstance === this) activeInstance = null
            }
            releaseWakeLock()
            stopSelf(startId)
            return START_NOT_STICKY
        }

        acquireWakeLock()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        val shouldCancelNotification: Boolean
        synchronized(stateLock) {
            val wasActiveInstance = activeInstance === this
            if (wasActiveInstance) {
                activeInstance = null
                isServiceRunning = false
                currentRecordingState = null
                startRequested = false
            }
            shouldCancelNotification = wasActiveInstance && !startRequested && !isServiceRunning
        }
        releaseWakeLock()
        stopForegroundCompat(cancelNotification = shouldCancelNotification)
        super.onDestroy()
    }

    private fun stopForegroundCompat(cancelNotification: Boolean = true) {
        try {
            ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        } catch (_: Exception) {
        }
        if (!cancelNotification) return
        try {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            nm?.cancel(NOTIFICATION_ID)
        } catch (_: Exception) {
        }
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
        if (nm.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(
            CHANNEL_ID,
            "Фоновая диагностика CarLab",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Удержание BLE-соединения с ELM327 и запись телеметрии в фоне"
            setShowBadge(false)
        }
        nm.createNotificationChannel(channel)
    }

    private fun buildNotification(isRecording: Boolean, transportKind: String = "ble"): Notification {
        val launchIntent = packageManager.getLaunchIntentForPackage(packageName)?.apply {
            addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        val piFlags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        } else {
            PendingIntent.FLAG_UPDATE_CURRENT
        }
        val contentIntent = launchIntent?.let {
            PendingIntent.getActivity(this, 0, it, piFlags)
        }

        val transportLabel = when (transportKind) {
            "spp" -> "BT Classic"
            "wifi" -> "Wi-Fi"
            else -> "BLE"
        }
        val text = if (isRecording) {
            "Идёт фоновая запись поездки ($transportLabel)"
        } else {
            "Поддерживается связь с адаптером ELM327 ($transportLabel)"
        }

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("CarLab")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setOngoing(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .apply {
                if (contentIntent != null) setContentIntent(contentIntent)
            }
            .build()
    }

    private fun acquireWakeLock() {
        synchronized(wakeLockLock) {
            val stillActive = synchronized(stateLock) { isServiceRunning && startRequested && activeInstance === this }
            if (!stillActive) return
            if (wakeLock?.isHeld == true) {
                return
            }
            try {
                val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "CarLab:BleBackgroundPoll").apply {
                    setReferenceCounted(false)
                    acquire(WAKE_LOCK_TIMEOUT_MS)
                }
            } catch (e: Exception) {
                lastStartError = "WakeLock:${e.javaClass.simpleName}:${e.message ?: "err"}"
            }
        }
    }

    private fun releaseWakeLock() {
        synchronized(wakeLockLock) {
            try {
                wakeLock?.let {
                    if (it.isHeld) it.release()
                }
            } catch (_: Exception) {
            }
            wakeLock = null
        }
    }
}
