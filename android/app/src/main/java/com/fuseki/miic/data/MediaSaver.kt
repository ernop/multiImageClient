package com.fuseki.miic.data

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.IOException

object MediaSaver {
    suspend fun readUriAsUploadPart(context: Context, uri: Uri): UploadImagePart = withContext(Dispatchers.IO) {
        val resolver = context.contentResolver
        val mime = resolver.getType(uri)?.takeIf { it.startsWith("image/") } ?: "image/png"
        val ext = when {
            mime.contains("jpeg") || mime.contains("jpg") -> "jpg"
            mime.contains("webp") -> "webp"
            mime.contains("gif") -> "gif"
            else -> "png"
        }
        var filename = "image.$ext"
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) {
                    cursor.getString(idx)?.takeIf { it.isNotBlank() }?.let { filename = it }
                }
            }
        }
        val bytes = resolver.openInputStream(uri)?.use { it.readBytes() }
            ?: throw IOException("Could not read image from device.")
        if (bytes.isEmpty()) throw IOException("Selected image file is empty.")
        UploadImagePart(filename = filename, mimeType = mime, bytes = bytes)
    }

    suspend fun saveImageToGallery(
        context: Context,
        bytes: ByteArray,
        mimeType: String,
        filenameBase: String,
    ): String = withContext(Dispatchers.IO) {
        val cleanMime = mimeType.substringBefore(';').trim().ifBlank { "image/png" }
        val ext = when {
            cleanMime.contains("jpeg") || cleanMime.contains("jpg") -> "jpg"
            cleanMime.contains("webp") -> "webp"
            cleanMime.contains("gif") -> "gif"
            else -> "png"
        }
        val safeBase = filenameBase.replace(Regex("[^A-Za-z0-9_-]"), "_").take(80).ifBlank { "miic" }
        val displayName = "${safeBase}_${System.currentTimeMillis()}.$ext"
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, displayName)
            put(MediaStore.Images.Media.MIME_TYPE, cleanMime)
            put(MediaStore.Images.Media.RELATIVE_PATH, "${Environment.DIRECTORY_PICTURES}/MIIC")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val resolver = context.contentResolver
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
            ?: throw IOException("Could not create MediaStore gallery entry.")
        try {
            resolver.openOutputStream(uri)?.use { it.write(bytes) }
                ?: throw IOException("Could not write image bytes to gallery.")
            values.clear()
            values.put(MediaStore.Images.Media.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            displayName
        } catch (ex: Exception) {
            resolver.delete(uri, null, null)
            throw ex
        }
    }

    suspend fun buildShareIntent(
        context: Context,
        bytes: ByteArray,
        mimeType: String,
        filenameBase: String,
        caption: String = "",
    ): Intent = withContext(Dispatchers.IO) {
        val cleanMime = mimeType.substringBefore(';').trim().ifBlank { "image/png" }
        val ext = when {
            cleanMime.contains("jpeg") || cleanMime.contains("jpg") -> "jpg"
            cleanMime.contains("webp") -> "webp"
            cleanMime.contains("mp4") -> "mp4"
            else -> "png"
        }
        val dir = File(context.cacheDir, "shared_images").apply { mkdirs() }
        // Clean stale temp shares older than 1 hour so cache stays bounded
        val cutoff = System.currentTimeMillis() - 3600_000L
        dir.listFiles()?.forEach { f -> if (f.lastModified() < cutoff) f.delete() }
        val safeBase = filenameBase.replace(Regex("[^A-Za-z0-9_-]"), "_").take(60).ifBlank { "miic" }
        val file = File(dir, "${safeBase}_${System.currentTimeMillis()}.$ext")
        file.writeBytes(bytes)
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", file)
        Intent(Intent.ACTION_SEND).apply {
            type = cleanMime
            putExtra(Intent.EXTRA_STREAM, uri)
            if (caption.isNotBlank()) putExtra(Intent.EXTRA_TEXT, caption)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
    }
}
