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
import java.io.FileOutputStream

class M73FileProvider : FileProvider()

data class SaveAndShareResult(
    val privatePath: String,
    val publicPath: String?,
    val savedToDownloads: Boolean
)

object FileShareHelper {

    private const val PUBLIC_SUBDIR = "CarLab"
    private const val MAX_CACHED_SHARE_FILES = 12
    private val INVALID_FILENAME_CHARS = Regex("[/\\\\:?*\"<>|\\u0000-\\u001F]")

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
            val files = exportDir.listFiles { f -> f.isFile && f.name != keepFileName } ?: return
            if (files.size < MAX_CACHED_SHARE_FILES) return
            files.sortedByDescending { it.lastModified() }
                .drop(MAX_CACHED_SHARE_FILES - 1)
                .forEach { it.delete() }
        } catch (_: Exception) {
        }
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

            val resolvedMime = when {
                !mimeType.isNullOrBlank() -> mimeType
                safeName.endsWith(".csv", ignoreCase = true) -> "text/csv"
                safeName.endsWith(".txt", ignoreCase = true) -> "text/plain"
                else -> "application/octet-stream"
            }

            // Сохраняем публичную копию в Загрузки/CarLab/, чтобы файл сразу был виден в «Файлах» телефона
            val publicPath = saveToPublicDownloads(context, safeName, resolvedMime, rawBytes)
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
        rawBytes: ByteArray
    ): String? {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            saveViaMediaStoreDownloads(context, safeName, resolvedMime, rawBytes)
        } else {
            saveViaLegacyDownloads(safeName, rawBytes)
        }
    }

    private fun saveViaMediaStoreDownloads(
        context: Context,
        safeName: String,
        resolvedMime: String,
        rawBytes: ByteArray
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
                out.write(rawBytes)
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
    private fun saveViaLegacyDownloads(safeName: String, rawBytes: ByteArray): String? {
        return try {
            val root = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS)
                ?: return null
            val dir = File(root, PUBLIC_SUBDIR)
            if (!dir.exists() && !dir.mkdirs()) {
                return null
            }
            val outFile = File(dir, safeName)
            FileOutputStream(outFile).use { fos ->
                fos.write(rawBytes)
                fos.flush()
            }
            "Загрузки/$PUBLIC_SUBDIR/$safeName"
        } catch (_: Exception) {
            null
        }
    }
}
