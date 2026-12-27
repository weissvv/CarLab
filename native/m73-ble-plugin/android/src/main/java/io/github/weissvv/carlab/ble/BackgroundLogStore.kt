package io.github.weissvv.carlab.ble

import android.content.Context
import com.getcapacitor.JSObject
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.util.concurrent.Executors

data class BackgroundFrameRecord(
    val timestampMs: Long,
    val rttMs: Int,
    val hex: String
) {
    fun toJSObject(): JSObject {
        val obj = JSObject()
        obj.put("timestampMs", timestampMs.toDouble())
        obj.put("rttMs", rttMs)
        obj.put("hex", hex)
        return obj
    }
}

data class BackgroundEventRecord(
    val timestampMs: Long,
    val level: String,
    val message: String
) {
    fun toJSObject(): JSObject {
        val obj = JSObject()
        obj.put("timestampMs", timestampMs.toDouble())
        obj.put("level", level)
        obj.put("msg", message)
        return obj
    }
}

data class BackgroundSessionPayload(
    val sessionFile: String,
    val tripId: Long,
    val tripStartedAt: Long,
    val pollCmd: String,
    val frames: List<BackgroundFrameRecord>,
    val events: List<BackgroundEventRecord>,
    val totalFrames: Int = frames.size,
    val hasMore: Boolean = false,
    val nextOffset: Int = frames.size
)

class BackgroundLogStore(private val context: Context) {

    companion object {
        private const val MAX_FRAMES_PER_SESSION = 45_000
        private const val MAX_EVENTS_PER_SESSION = 500
        private const val MAX_SESSION_FILE_BYTES = 20L * 1024L * 1024L
        private const val MAX_STORED_SESSION_FILES = 10
        private const val MAX_TOTAL_SESSION_BYTES = 60L * 1024L * 1024L
        private val SAFE_SESSION_NAME_REGEX = Regex("^bg_[A-Za-z0-9_-]+\\.jsonl$")
    }

    private val ioExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "M73BgStore").apply { isDaemon = true }
    }

    private var activeStream: FileOutputStream? = null
    private var activeFileName: String? = null
    private var framesSinceSync = 0
    private var eventsSinceSync = 0
    private var activeFrameCount = 0
    private var activeEventCount = 0
    private var activeFileBytes = 0L
    private var limitReachedLogged = false

    private fun sessionsDirectory(): File? {
        val dir = File(context.filesDir, "M73_BgSessions")
        if (!dir.exists()) {
            dir.mkdirs()
        }
        return if (dir.exists() && dir.isDirectory) dir else null
    }

    private fun isSafeSessionFileName(name: String): Boolean = SAFE_SESSION_NAME_REGEX.matches(name)

    private fun resolveSessionFile(dir: File, fileName: String): File? {
        val base = File(fileName).name
        if (!isSafeSessionFileName(base)) return null
        val target = File(dir, base)
        return try {
            val dirCanon = dir.canonicalPath
            val fileCanon = target.canonicalPath
            if (fileCanon.startsWith(dirCanon + File.separator)) target else null
        } catch (_: Exception) {
            null
        }
    }

    fun shutdown() {
        try {
            if (!ioExecutor.isShutdown) {
                ioExecutor.submit { closeActiveHandleInternal() }.get()
            }
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        } catch (_: Exception) {
        }
        ioExecutor.shutdownNow()
    }

    fun openOrAppendSession(tripId: Long, tripStartedAt: Long, pollCmd: String): String? {
        if (ioExecutor.isShutdown) return null
        return try {
            ioExecutor.submit<String?> {
                val dir = sessionsDirectory() ?: return@submit null
                val suffix = if (tripId > 0L) tripId else System.currentTimeMillis()
                val fileName = "bg_$suffix.jsonl"
                val file = resolveSessionFile(dir, fileName) ?: return@submit null

                if (activeFileName == fileName && activeStream != null) {
                    return@submit fileName
                }

                closeActiveHandleInternal()
                pruneOldSessionsLocked(dir, keepFileName = fileName)

                val isNew = !file.exists() || file.length() == 0L
                val needsLeadingNewline = if (!isNew && file.length() > 0L) {
                    try {
                        java.io.RandomAccessFile(file, "r").use { raf ->
                            raf.seek(file.length() - 1L)
                            raf.read() != 0x0A
                        }
                    } catch (_: Exception) {
                        false
                    }
                } else {
                    false
                }
                val fos = FileOutputStream(file, true)
                try {
                    if (isNew) {
                        val header = JSONObject().apply {
                            put("type", "header")
                            put("tripId", tripId)
                            put("tripStartedAt", tripStartedAt)
                            put("pollCmd", pollCmd)
                            put("startedAt", System.currentTimeMillis())
                        }
                        val headerBytes = (header.toString() + "\n").toByteArray(StandardCharsets.UTF_8)
                        fos.write(headerBytes)
                        fos.flush()
                        try {
                            fos.fd.sync()
                        } catch (_: Exception) {
                        }
                    } else if (needsLeadingNewline) {
                        fos.write(byteArrayOf(0x0A))
                        fos.flush()
                    }
                } catch (writeErr: Exception) {
                    try {
                        fos.close()
                    } catch (_: Exception) {
                    }
                    throw writeErr
                }
                var existingFrames = 0
                var existingEvents = 0
                if (!isNew) {
                    try {
                        file.bufferedReader(StandardCharsets.UTF_8).useLines { lines ->
                            lines.forEach { line ->
                                if (line.contains("\"type\":\"frame\"")) existingFrames += 1
                                else if (line.contains("\"type\":\"event\"")) existingEvents += 1
                            }
                        }
                    } catch (_: Exception) {
                    }
                }
                activeStream = fos
                activeFileName = fileName
                framesSinceSync = 0
                eventsSinceSync = 0
                activeFrameCount = existingFrames
                activeEventCount = existingEvents
                activeFileBytes = file.length()
                limitReachedLogged = existingFrames >= MAX_FRAMES_PER_SESSION || activeFileBytes >= MAX_SESSION_FILE_BYTES
                fileName
            }.get()
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            null
        } catch (_: Exception) {
            null
        }
    }

    fun appendFrame(timestampMs: Long, rttMs: Int, hex: String) {
        if (ioExecutor.isShutdown) return
        try {
            ioExecutor.execute {
                val fos = activeStream ?: return@execute
                try {
                    if (activeFrameCount >= MAX_FRAMES_PER_SESSION || activeFileBytes >= MAX_SESSION_FILE_BYTES) {
                        if (!limitReachedLogged) {
                            limitReachedLogged = true
                            val evt = JSONObject().apply {
                                put("type", "event")
                                put("t", timestampMs)
                                put("lvl", "warn")
                                put("msg", "NATIVE_BG_STORE_LIMIT_REACHED frames=$activeFrameCount bytes=$activeFileBytes")
                            }
                            fos.write((evt.toString() + "\n").toByteArray(StandardCharsets.UTF_8))
                            fos.flush()
                            try { fos.fd.sync() } catch (_: Exception) {}
                        }
                        return@execute
                    }
                    val obj = JSONObject().apply {
                        put("type", "frame")
                        put("t", timestampMs)
                        put("rtt", rttMs)
                        put("hex", hex)
                    }
                    val bytes = (obj.toString() + "\n").toByteArray(StandardCharsets.UTF_8)
                    fos.write(bytes)
                    activeFrameCount += 1
                    activeFileBytes += bytes.size.toLong()
                    framesSinceSync += 1
                    if (framesSinceSync >= 10) {
                        framesSinceSync = 0
                        fos.flush()
                        try {
                            fos.fd.sync()
                        } catch (_: Exception) {
                        }
                    }
                } catch (_: Exception) {
                }
            }
        } catch (_: Exception) {
        }
    }

    fun appendEvent(timestampMs: Long, level: String, msg: String) {
        if (ioExecutor.isShutdown) return
        try {
            ioExecutor.execute {
                val fos = activeStream ?: return@execute
                try {
                    if (activeEventCount >= MAX_EVENTS_PER_SESSION || activeFileBytes >= MAX_SESSION_FILE_BYTES) {
                        return@execute
                    }
                    val obj = JSONObject().apply {
                        put("type", "event")
                        put("t", timestampMs)
                        put("lvl", level)
                        put("msg", msg)
                    }
                    val bytes = (obj.toString() + "\n").toByteArray(StandardCharsets.UTF_8)
                    fos.write(bytes)
                    activeEventCount += 1
                    activeFileBytes += bytes.size.toLong()
                    eventsSinceSync += 1
                    if (eventsSinceSync >= 5 || level == "error" || level == "err") {
                        eventsSinceSync = 0
                        fos.flush()
                        try {
                            fos.fd.sync()
                        } catch (_: Exception) {
                        }
                    }
                } catch (_: Exception) {
                }
            }
        } catch (_: Exception) {
        }
    }

    fun closeActiveSession(): String? {
        if (ioExecutor.isShutdown) return null
        return try {
            ioExecutor.submit<String?> {
                val name = activeFileName
                closeActiveHandleInternal()
                name
            }.get()
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            null
        } catch (_: Exception) {
            null
        }
    }

    fun readSession(fileName: String): BackgroundSessionPayload? {
        if (ioExecutor.isShutdown) return null
        return try {
            ioExecutor.submit<BackgroundSessionPayload?> {
                readSessionLocked(fileName)
            }.get()
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            null
        } catch (_: Exception) {
            null
        }
    }

    fun readSessionPage(fileName: String, offset: Int, limit: Int): BackgroundSessionPayload? {
        if (ioExecutor.isShutdown) return null
        return try {
            ioExecutor.submit<BackgroundSessionPayload?> {
                val safeOffset = offset.coerceAtLeast(0)
                val effectiveLimit = if (limit > 0) limit else null
                readSessionLocked(fileName, offset = safeOffset, limit = effectiveLimit)
            }.get()
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            null
        } catch (_: Exception) {
            null
        }
    }

    private fun pruneOldSessionsLocked(dir: File, keepFileName: String) {
        val keepSize = resolveSessionFile(dir, keepFileName)?.takeIf { it.isFile }?.length()?.coerceAtLeast(0L) ?: 0L
        val files = dir.listFiles { f ->
            f.isFile && f.name != keepFileName && f.name != activeFileName && isSafeSessionFileName(f.name)
        } ?: return
        val sorted = files.sortedByDescending { it.lastModified() }
        var keptCount = 1
        var totalBytes = keepSize
        for (file in sorted) {
            val size = file.length().coerceAtLeast(0L)
            if (keptCount >= MAX_STORED_SESSION_FILES || totalBytes + size > MAX_TOTAL_SESSION_BYTES) {
                file.delete()
            } else {
                keptCount += 1
                totalBytes += size
            }
        }
    }

    private fun readSessionLocked(
        fileName: String,
        offset: Int = 0,
        limit: Int? = null
    ): BackgroundSessionPayload? {
        val dir = sessionsDirectory() ?: return null
        val file = resolveSessionFile(dir, fileName) ?: return null
        if (!file.exists() || !file.isFile) return null

        val safeOffset = offset.coerceAtLeast(0)
        val pageEnd = limit?.let { safeOffset + it.coerceAtLeast(0) }
        var tripId = 0L
        var tripStartedAt = 0L
        var pollCmd = "21011"
        val frames = ArrayList<BackgroundFrameRecord>()
        val events = ArrayList<BackgroundEventRecord>()
        var totalFramesSeen = 0

        file.bufferedReader(StandardCharsets.UTF_8).useLines { lines ->
            lines.forEach { rawLine ->
                val line = rawLine.trim()
                if (line.isEmpty()) return@forEach
                // Быстрый пропуск JSONObject для кадров вне запрошенного окна [safeOffset, pageEnd)
                if (line.contains("\"type\":\"frame\"")) {
                    if (totalFramesSeen < MAX_FRAMES_PER_SESSION) {
                        val inWindow = totalFramesSeen >= safeOffset && (pageEnd == null || totalFramesSeen < pageEnd)
                        if (inWindow) {
                            val json = try {
                                JSONObject(line)
                            } catch (_: Exception) {
                                return@forEach
                            }
                            val t = json.optLong("t", 0L)
                            val rtt = json.optInt("rtt", 0)
                            val hex = json.optString("hex", "")
                            if (t > 0L && hex.isNotEmpty()) {
                                frames.add(BackgroundFrameRecord(t, rtt, hex))
                                totalFramesSeen += 1
                            }
                        } else {
                            totalFramesSeen += 1
                        }
                    }
                    return@forEach
                }
                if (safeOffset > 0 && line.contains("\"type\":\"event\"")) {
                    return@forEach
                }
                val json = try {
                    JSONObject(line)
                } catch (_: Exception) {
                    return@forEach
                }
                when (json.optString("type", "")) {
                    "header" -> {
                        tripId = json.optLong("tripId", 0L)
                        tripStartedAt = json.optLong("tripStartedAt", 0L)
                        val cmd = json.optString("pollCmd", "")
                        if (cmd.isNotEmpty()) pollCmd = cmd
                    }
                    "frame" -> {
                        val t = json.optLong("t", 0L)
                        val rtt = json.optInt("rtt", 0)
                        val hex = json.optString("hex", "")
                        if (t > 0L && hex.isNotEmpty() && totalFramesSeen < MAX_FRAMES_PER_SESSION) {
                            if (totalFramesSeen >= safeOffset && (pageEnd == null || totalFramesSeen < pageEnd)) {
                                frames.add(BackgroundFrameRecord(t, rtt, hex))
                            }
                            totalFramesSeen += 1
                        }
                    }
                    "event" -> {
                        if (safeOffset == 0) {
                            val t = json.optLong("t", 0L)
                            val lvl = json.optString("lvl", "info")
                            val msg = json.optString("msg", "")
                            if (msg.isNotEmpty() && events.size < MAX_EVENTS_PER_SESSION) {
                                events.add(BackgroundEventRecord(t, lvl, msg))
                            }
                        }
                    }
                }
            }
        }

        val clampedStart = safeOffset.coerceAtMost(totalFramesSeen)
        val nextOffset = (clampedStart + frames.size).coerceAtMost(totalFramesSeen)
        return BackgroundSessionPayload(
            sessionFile = file.name,
            tripId = tripId,
            tripStartedAt = tripStartedAt,
            pollCmd = pollCmd,
            frames = frames,
            events = events,
            totalFrames = totalFramesSeen,
            hasMore = nextOffset < totalFramesSeen,
            nextOffset = nextOffset
        )
    }

    fun findPendingSession(): BackgroundSessionPayload? {
        if (ioExecutor.isShutdown) return null
        return try {
            ioExecutor.submit<BackgroundSessionPayload?> {
                val dir = sessionsDirectory() ?: return@submit null
                val files = dir.listFiles { f ->
                    f.isFile && isSafeSessionFileName(f.name)
                } ?: return@submit null
                val sorted = files.sortedByDescending { it.lastModified() }
                for (file in sorted) {
                    if (file.name == activeFileName) continue
                    val payload = readSessionLocked(file.name) ?: continue
                    if (payload.frames.isNotEmpty()) {
                        return@submit payload
                    }
                    // Атомарно удаляем пустой файл внутри того же ioExecutor (без TOCTOU)
                    file.delete()
                }
                null
            }.get()
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            null
        } catch (_: Exception) {
            null
        }
    }

    fun deleteSession(fileName: String?) {
        if (ioExecutor.isShutdown) return
        try {
            ioExecutor.submit {
                val dir = sessionsDirectory() ?: return@submit
                if (!fileName.isNullOrEmpty()) {
                    val file = resolveSessionFile(dir, fileName) ?: return@submit
                    if (activeFileName == file.name) {
                        closeActiveHandleInternal()
                    }
                    file.delete()
                } else {
                    closeActiveHandleInternal()
                    dir.listFiles { f -> f.isFile && isSafeSessionFileName(f.name) }?.forEach { it.delete() }
                }
            }.get()
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        } catch (_: Exception) {
        }
    }

    private fun closeActiveHandleInternal() {
        activeStream?.let { fos ->
            try {
                fos.flush()
            } catch (_: Exception) {
            }
            try {
                fos.fd.sync()
            } catch (_: Exception) {
            }
            try {
                fos.close()
            } catch (_: Exception) {
            }
        }
        activeStream = null
        activeFileName = null
        framesSinceSync = 0
        eventsSinceSync = 0
        activeFrameCount = 0
        activeEventCount = 0
        activeFileBytes = 0L
        limitReachedLogged = false
    }
}
