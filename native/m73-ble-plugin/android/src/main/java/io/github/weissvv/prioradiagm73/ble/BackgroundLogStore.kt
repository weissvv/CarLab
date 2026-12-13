package io.github.weissvv.prioradiagm73.ble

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
    val events: List<BackgroundEventRecord>
)

class BackgroundLogStore(private val context: Context) {

    private val ioExecutor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "M73BgStore").apply { isDaemon = true }
    }

    private var activeStream: FileOutputStream? = null
    private var activeFileName: String? = null
    private var framesSinceSync = 0

    private fun sessionsDirectory(): File? {
        val dir = File(context.filesDir, "M73_BgSessions")
        if (!dir.exists()) {
            dir.mkdirs()
        }
        return if (dir.exists() && dir.isDirectory) dir else null
    }

    fun openOrAppendSession(tripId: Long, tripStartedAt: Long, pollCmd: String): String? {
        return try {
            ioExecutor.submit<String?> {
                val dir = sessionsDirectory() ?: return@submit null
                val suffix = if (tripId > 0L) tripId else System.currentTimeMillis()
                val fileName = "bg_$suffix.jsonl"
                val file = File(dir, fileName)

                if (activeFileName == fileName && activeStream != null) {
                    return@submit fileName
                }

                closeActiveHandleInternal()

                val isNew = !file.exists()
                val fos = FileOutputStream(file, true)
                if (isNew) {
                    val header = JSONObject().apply {
                        put("type", "header")
                        put("tripId", tripId)
                        put("tripStartedAt", tripStartedAt)
                        put("pollCmd", pollCmd)
                        put("startedAt", System.currentTimeMillis())
                    }
                    fos.write((header.toString() + "\n").toByteArray(StandardCharsets.UTF_8))
                    fos.fd.sync()
                }
                activeStream = fos
                activeFileName = fileName
                framesSinceSync = 0
                fileName
            }.get()
        } catch (_: Exception) {
            null
        }
    }

    fun appendFrame(timestampMs: Long, rttMs: Int, hex: String) {
        ioExecutor.execute {
            val fos = activeStream ?: return@execute
            try {
                val obj = JSONObject().apply {
                    put("type", "frame")
                    put("t", timestampMs)
                    put("rtt", rttMs)
                    put("hex", hex)
                }
                fos.write((obj.toString() + "\n").toByteArray(StandardCharsets.UTF_8))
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
    }

    fun appendEvent(timestampMs: Long, level: String, msg: String) {
        ioExecutor.execute {
            val fos = activeStream ?: return@execute
            try {
                val obj = JSONObject().apply {
                    put("type", "event")
                    put("t", timestampMs)
                    put("lvl", level)
                    put("msg", msg)
                }
                fos.write((obj.toString() + "\n").toByteArray(StandardCharsets.UTF_8))
                fos.flush()
                try {
                    fos.fd.sync()
                } catch (_: Exception) {
                }
            } catch (_: Exception) {
            }
        }
    }

    fun closeActiveSession(): String? {
        return try {
            ioExecutor.submit<String?> {
                val name = activeFileName
                closeActiveHandleInternal()
                name
            }.get()
        } catch (_: Exception) {
            null
        }
    }

    fun readSession(fileName: String): BackgroundSessionPayload? {
        return try {
            ioExecutor.submit<BackgroundSessionPayload?> {
                val dir = sessionsDirectory() ?: return@submit null
                val safeName = File(fileName).name
                val file = File(dir, safeName)
                if (!file.exists() || !file.isFile) return@submit null
                val content = file.readText(StandardCharsets.UTF_8)

                var tripId = 0L
                var tripStartedAt = 0L
                var pollCmd = "21011"
                val frames = ArrayList<BackgroundFrameRecord>()
                val events = ArrayList<BackgroundEventRecord>()

                content.lineSequence().forEach { rawLine ->
                    val line = rawLine.trim()
                    if (line.isEmpty()) return@forEach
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
                            if (t > 0L && hex.isNotEmpty()) {
                                frames.add(BackgroundFrameRecord(t, rtt, hex))
                            }
                        }
                        "event" -> {
                            val t = json.optLong("t", 0L)
                            val lvl = json.optString("lvl", "info")
                            val msg = json.optString("msg", "")
                            if (msg.isNotEmpty()) {
                                events.add(BackgroundEventRecord(t, lvl, msg))
                            }
                        }
                    }
                }

                BackgroundSessionPayload(
                    sessionFile = safeName,
                    tripId = tripId,
                    tripStartedAt = tripStartedAt,
                    pollCmd = pollCmd,
                    frames = frames,
                    events = events
                )
            }.get()
        } catch (_: Exception) {
            null
        }
    }

    fun findPendingSession(): BackgroundSessionPayload? {
        val candidates: List<Pair<String, Boolean>> = try {
            ioExecutor.submit<List<Pair<String, Boolean>>> {
                val dir = sessionsDirectory() ?: return@submit emptyList()
                val files = dir.listFiles { f ->
                    f.isFile && f.name.startsWith("bg_") && f.name.endsWith(".jsonl")
                } ?: return@submit emptyList()
                files.sortedByDescending { it.lastModified() }
                    .map { it.name to (it.name == activeFileName) }
            }.get()
        } catch (_: Exception) {
            emptyList()
        }

        for ((name, isActive) in candidates) {
            if (isActive) continue
            val payload = readSession(name) ?: continue
            if (payload.frames.isNotEmpty()) {
                return payload
            }
            deleteSession(name)
        }
        return null
    }

    fun deleteSession(fileName: String?) {
        try {
            ioExecutor.submit {
                val dir = sessionsDirectory() ?: return@submit
                if (!fileName.isNullOrEmpty()) {
                    val safeName = File(fileName).name
                    if (activeFileName == safeName) {
                        closeActiveHandleInternal()
                    }
                    File(dir, safeName).delete()
                } else {
                    closeActiveHandleInternal()
                    dir.listFiles { f -> f.isFile && f.name.endsWith(".jsonl") }?.forEach { it.delete() }
                }
            }.get()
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
    }
}
