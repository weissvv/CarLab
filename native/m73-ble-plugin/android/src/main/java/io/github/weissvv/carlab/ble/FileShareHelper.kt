package io.github.weissvv.carlab.ble

import android.app.Activity
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.UUID

class M73FileProvider : FileProvider()

data class SaveAndShareResult(
    val privatePath: String,
    val publicPath: String?,
    val savedToDownloads: Boolean
)

object FileShareHelper {

    private const val PUBLIC_SUBDIR = "CarLab"
    private const val MAX_CACHED_SHARE_FILES = 12
    private const val STREAM_BUFFER_SIZE = 64 * 1024
    private val INVALID_FILENAME_CHARS = Regex("[/\\\\:?*\"<>|\\u0000-\\u001F]")

    private class ExportSession(
        val handle: String,
        val exportDir: File,
        val tempFile: File,
        val targetFile: File,
        val safeName: String,
        val resolvedMime: String,
        var outputStream: FileOutputStream?
    ) {
        fun closeQuietly() {
            val fos = outputStream
            outputStream = null
            if (fos != null) {
                try {
                    fos.close()
                } catch (_: Exception) {
                }
            }
        }

        fun closeAndDeleteTemp() {
            closeQuietly()
            try {
                if (tempFile.exists()) {
                    tempFile.delete()
                }
            } catch (_: Exception) {
            }
        }
    }

    private val sessionsLock = Any()
    private val activeExports = HashMap<String, ExportSession>()

    private fun hasPathTraversal(raw: String): Boolean {
        if (raw.isBlank()) return true
        return raw.contains("..") || raw.contains('/') || raw.contains('\\') || raw.contains('\u0000')
    }

    private fun resolveMimeType(safeName: String, mimeType: String?): String = when {
        !mimeType.isNullOrBlank() -> mimeType
        safeName.endsWith(".csv", ignoreCase = true) -> "text/csv"
        safeName.endsWith(".txt", ignoreCase = true) -> "text/plain"
        else -> "application/octet-stream"
    }

    private fun sanitizeFileName(raw: String): String {
        val base = File(raw).name
        val cleaned = base.replace(INVALID_FILENAME_CHARS, "").trim(' ', '.')
        return if (cleaned.isEmpty() || cleaned == "." || cleaned == "..") {
            "CarLab_Export_${System.currentTimeMillis() / 1000L}.txt"
        } else {
            cleaned
        }
    }

    private fun pruneOldShareCache(exportDir: File, keepFileName: String) {
        try {
            val files = exportDir.listFiles { f ->
                f.isFile && f.name != keepFileName && !f.name.endsWith(".part")
            } ?: return
            if (files.size < MAX_CACHED_SHARE_FILES) return
            files.sortedByDescending { it.lastModified() }
                .drop(MAX_CACHED_SHARE_FILES - 1)
                .forEach { it.delete() }
        } catch (_: Exception) {
        }
    }

    fun beginExport(
        context: Context,
        fileName: String,
        mimeType: String?
    ): Result<String> {
        if (hasPathTraversal(fileName)) {
            return Result.failure(IllegalArgumentException("Недопустимое имя файла для экспорта"))
        }
        var tempFile: File? = null
        var fos: FileOutputStream? = null
        return try {
            val exportDir = File(context.cacheDir, "CarLab_Exports")
            if (!exportDir.exists()) {
                exportDir.mkdirs()
            }
            val safeName = sanitizeFileName(fileName)
            val targetFile = File(exportDir, safeName)
            val exportCanonicalPrefix = exportDir.canonicalPath + File.separator
            if (!targetFile.canonicalPath.startsWith(exportCanonicalPrefix)) {
                return Result.failure(IllegalArgumentException("Недопустимое имя файла для экспорта"))
            }
            val handle = UUID.randomUUID().toString()
            tempFile = File(exportDir, ".export_${handle}.part")
            if (!tempFile.canonicalPath.startsWith(exportCanonicalPrefix)) {
                return Result.failure(IllegalArgumentException("Недопустимое имя файла для экспорта"))
            }
            fos = FileOutputStream(tempFile, false)
            val resolvedMime = resolveMimeType(safeName, mimeType)
            val session = ExportSession(
                handle = handle,
                exportDir = exportDir,
                tempFile = tempFile,
                targetFile = targetFile,
                safeName = safeName,
                resolvedMime = resolvedMime,
                outputStream = fos
            )
            synchronized(sessionsLock) {
                activeExports[handle] = session
            }
            Result.success(handle)
        } catch (e: Exception) {
            try { fos?.close() } catch (_: Exception) {}
            try { tempFile?.delete() } catch (_: Exception) {}
            Result.failure(e)
        }
    }

    fun appendChunk(handle: String, base64Chunk: String): Result<Unit> {
        val session = synchronized(sessionsLock) { activeExports[handle] }
            ?: return Result.failure(IllegalArgumentException("Неизвестный или уже закрытый handle экспорта"))

        if (base64Chunk.isEmpty()) {
            return Result.success(Unit)
        }

        val rawBytes = try {
            Base64.decode(base64Chunk, Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            synchronized(sessionsLock) { activeExports.remove(handle) }
            session.closeAndDeleteTemp()
            return Result.failure(IllegalArgumentException("Некорректные данные чанка (base64)"))
        }

        return try {
            val fos = session.outputStream
                ?: throw IllegalStateException("Поток экспорта уже закрыт")
            fos.write(rawBytes)
            Result.success(Unit)
        } catch (e: Exception) {
            synchronized(sessionsLock) { activeExports.remove(handle) }
            session.closeAndDeleteTemp()
            Result.failure(e)
        }
    }

    fun finishExport(
        context: Context,
        activity: Activity?,
        handle: String,
        completion: (Result<SaveAndShareResult>) -> Unit
    ) {
        val session = synchronized(sessionsLock) { activeExports.remove(handle) }
        if (session == null) {
            completion(Result.failure(IllegalArgumentException("Неизвестный или уже закрытый handle экспорта")))
            return
        }

        try {
            val fos = session.outputStream
            session.outputStream = null
            if (fos != null) {
                fos.use { out ->
                    out.flush()
                }
            }

            if (session.targetFile.exists()) {
                session.targetFile.delete()
            }
            if (!session.tempFile.renameTo(session.targetFile)) {
                FileInputStream(session.tempFile).use { input ->
                    FileOutputStream(session.targetFile, false).use { output ->
                        input.copyTo(output, STREAM_BUFFER_SIZE)
                        output.flush()
                    }
                }
                session.tempFile.delete()
            }

            pruneOldShareCache(session.exportDir, session.safeName)
            finalizeAndShare(
                context = context,
                activity = activity,
                targetFile = session.targetFile,
                safeName = session.safeName,
                resolvedMime = session.resolvedMime,
                completion = completion
            )
        } catch (e: Exception) {
            session.closeAndDeleteTemp()
            completion(Result.failure(e))
        }
    }

    fun abortExport(handle: String) {
        val session = synchronized(sessionsLock) { activeExports.remove(handle) }
        session?.closeAndDeleteTemp()
    }

    fun abortAllExports() {
        val sessions = synchronized(sessionsLock) {
            val copy = activeExports.values.toList()
            activeExports.clear()
            copy
        }
        sessions.forEach { it.closeAndDeleteTemp() }
    }

    fun saveAndShare(
        context: Context,
        activity: Activity?,
        fileName: String,
        base64Data: String,
        mimeType: String?,
        completion: (Result<SaveAndShareResult>) -> Unit
    ) {
        val rawBytes = try {
            Base64.decode(base64Data, Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            completion(Result.failure(IllegalArgumentException("Некорректные данные файла (base64)")))
            return
        }

        try {
            val exportDir = File(context.cacheDir, "CarLab_Exports")
            if (!exportDir.exists()) {
                exportDir.mkdirs()
            }
            val safeName = sanitizeFileName(fileName)
            val targetFile = File(exportDir, safeName)
            if (!targetFile.canonicalPath.startsWith(exportDir.canonicalPath + File.separator)) {
                completion(Result.failure(IllegalArgumentException("Недопустимое имя файла для экспорта")))
                return
            }
            FileOutputStream(targetFile).use { fos ->
                fos.write(rawBytes)
                fos.flush()
            }
            pruneOldShareCache(exportDir, safeName)

            val resolvedMime = resolveMimeType(safeName, mimeType)
            finalizeAndShare(
                context = context,
                activity = activity,
                targetFile = targetFile,
                safeName = safeName,
                resolvedMime = resolvedMime,
                completion = completion
            )
        } catch (e: Exception) {
            completion(Result.failure(e))
        }
    }

    private fun finalizeAndShare(
        context: Context,
        activity: Activity?,
        targetFile: File,
        safeName: String,
        resolvedMime: String,
        completion: (Result<SaveAndShareResult>) -> Unit
    ) {
        try {
            // Сохраняем публичную копию в Загрузки/CarLab/, чтобы файл сразу был виден в «Файлах» телефона
            val publicPath = saveToPublicDownloads(context, safeName, resolvedMime, targetFile)
            val result = SaveAndShareResult(
                privatePath = targetFile.absolutePath,
                publicPath = publicPath,
                savedToDownloads = publicPath != null
            )

            val authority = "${context.packageName}.carlabfileprovider"
            val contentUri = FileProvider.getUriForFile(context, authority, targetFile)

            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = resolvedMime
                putExtra(Intent.EXTRA_STREAM, contentUri)
                putExtra(Intent.EXTRA_SUBJECT, safeName)
                clipData = ClipData.newRawUri(safeName, contentUri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(shareIntent, "Экспорт $safeName").apply {
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }

            val host = activity
            if (host != null && !host.isFinishing && !host.isDestroyed) {
                host.runOnUiThread {
                    var shareErr: Exception? = null
                    try {
                        host.startActivity(chooser)
                    } catch (e: Exception) {
                        shareErr = e
                    }
                    if (shareErr != null && !result.savedToDownloads) {
                        completion(Result.failure(shareErr!!))
                    } else {
                        completion(Result.success(result))
                    }
                }
            } else {
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                var shareErr: Exception? = null
                try {
                    context.startActivity(chooser)
                } catch (e: Exception) {
                    shareErr = e
                }
                if (shareErr != null && !result.savedToDownloads) {
                    completion(Result.failure(shareErr!!))
                } else {
                    completion(Result.success(result))
                }
            }
        } catch (e: Exception) {
            completion(Result.failure(e))
        }
    }

    private fun saveToPublicDownloads(
        context: Context,
        safeName: String,
        resolvedMime: String,
        sourceFile: File
    ): String? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            saveViaMediaStoreDownloads(context, safeName, resolvedMime, sourceFile)
        } else {
            saveViaLegacyDownloads(safeName, sourceFile)
        }
    }

    private fun saveViaMediaStoreDownloads(
        context: Context,
        safeName: String,
        resolvedMime: String,
        sourceFile: File
    ): String? {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return null
        val resolver = context.contentResolver
        val relPath = "${Environment.DIRECTORY_DOWNLOADS}/$PUBLIC_SUBDIR"
        val relPathWithSlash = "$relPath/"
        val collection = MediaStore.Downloads.EXTERNAL_CONTENT_URI

        try {
            val selection = "${MediaStore.MediaColumns.DISPLAY_NAME} = ? AND (${MediaStore.MediaColumns.RELATIVE_PATH} = ? OR ${MediaStore.MediaColumns.RELATIVE_PATH} = ?)"
            val args = arrayOf(safeName, relPath, relPathWithSlash)
            resolver.delete(collection, selection, args)
        } catch (_: Exception) {
        }

        val values = ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, safeName)
            put(MediaStore.MediaColumns.MIME_TYPE, resolvedMime)
            put(MediaStore.MediaColumns.RELATIVE_PATH, relPath)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }

        val itemUri = try {
            resolver.insert(collection, values)
        } catch (_: Exception) {
            null
        } ?: return null

        return try {
            val os = resolver.openOutputStream(itemUri)
                ?: throw IllegalStateException("openOutputStream returned null")
            os.use { out ->
                FileInputStream(sourceFile).use { input ->
                    input.copyTo(out, STREAM_BUFFER_SIZE)
                }
                out.flush()
            }
            val ready = ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }
            resolver.update(itemUri, ready, null, null)
            val actualName = try {
                resolver.query(itemUri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                    if (c.moveToFirst()) c.getString(0)?.takeIf { it.isNotBlank() } else null
                }
            } catch (_: Exception) {
                null
            } ?: safeName
            "Загрузки/$PUBLIC_SUBDIR/$actualName"
        } catch (_: Exception) {
            try {
                resolver.delete(itemUri, null, null)
            } catch (_: Exception) {
            }
            null
        }
    }

    @Suppress("DEPRECATION")
    private fun saveViaLegacyDownloads(safeName: String, sourceFile: File): String? {
        return try {
            val root = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                ?: return null
            val dir = File(root, PUBLIC_SUBDIR)
            if (!dir.exists() && !dir.mkdirs()) {
                return null
            }
            val outFile = File(dir, safeName)
            FileOutputStream(outFile).use { fos ->
                FileInputStream(sourceFile).use { input ->
                    input.copyTo(fos, STREAM_BUFFER_SIZE)
                }
                fos.flush()
            }
            "Загрузки/$PUBLIC_SUBDIR/$safeName"
        } catch (_: Exception) {
            null
        }
    }
}
