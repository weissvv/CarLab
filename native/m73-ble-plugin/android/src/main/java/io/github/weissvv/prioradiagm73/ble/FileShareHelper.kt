package io.github.weissvv.prioradiagm73.ble

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.util.Base64
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream

class M73FileProvider : FileProvider()

object FileShareHelper {

    fun saveAndShare(
        context: Context,
        activity: Activity?,
        fileName: String,
        base64Data: String,
        mimeType: String?,
        completion: (Result<String>) -> Unit
    ) {
        val rawBytes = try {
            val cleaned = base64Data.replace("\\s+".toRegex(), "")
            Base64.decode(cleaned, Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            completion(Result.failure(IllegalArgumentException("Некорректные данные файла (base64)")))
            return
        }

        try {
            val exportDir = File(context.filesDir, "M73_Exports")
            if (!exportDir.exists()) {
                exportDir.mkdirs()
            }
            val safeName = File(fileName).name.ifEmpty {
                "M73_Export_${System.currentTimeMillis() / 1000L}.txt"
            }
            val targetFile = File(exportDir, safeName)
            FileOutputStream(targetFile).use { fos ->
                fos.write(rawBytes)
                fos.flush()
            }

            val authority = "${context.packageName}.m73fileprovider"
            val contentUri = FileProvider.getUriForFile(context, authority, targetFile)
            val resolvedMime = when {
                !mimeType.isNullOrBlank() -> mimeType
                safeName.endsWith(".csv", ignoreCase = true) -> "text/csv"
                safeName.endsWith(".xlsx", ignoreCase = true) ->
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                safeName.endsWith(".txt", ignoreCase = true) -> "text/plain"
                else -> "application/octet-stream"
            }

            val shareIntent = Intent(Intent.ACTION_SEND).apply {
                type = resolvedMime
                putExtra(Intent.EXTRA_STREAM, contentUri)
                putExtra(Intent.EXTRA_SUBJECT, safeName)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(shareIntent, "Экспорт $safeName")

            val host = activity
            if (host != null && !host.isFinishing && !host.isDestroyed) {
                host.runOnUiThread {
                    try {
                        host.startActivity(chooser)
                    } catch (_: Exception) {
                    }
                    completion(Result.success(targetFile.absolutePath))
                }
            } else {
                chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                try {
                    context.startActivity(chooser)
                } catch (_: Exception) {
                }
                completion(Result.success(targetFile.absolutePath))
            }
        } catch (e: Exception) {
            completion(Result.failure(e))
        }
    }
}
