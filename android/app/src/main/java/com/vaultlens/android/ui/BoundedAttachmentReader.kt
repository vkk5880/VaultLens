package com.vaultlens.android.ui

import android.content.ContentResolver
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import androidx.compose.runtime.Immutable
import com.vaultlens.core.contracts.SafeErrorCode
import com.vaultlens.core.storage.AttachmentBlobStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import java.io.FileNotFoundException
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.util.Locale
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.coroutineContext

/**
 * Sanitized metadata snapshot queried from a document/media provider before opening streams.
 */
data class AttachmentMetadata(
    val displayName: String?,
    val declaredSizeBytes: Long?,
    val mimeType: String?,
)

/**
 * Abstraction over [ContentResolver] metadata queries and stream opening for pure JVM/Robolectric testing.
 */
interface AttachmentStreamOpener {
    fun queryMetadata(uri: Uri): AttachmentMetadata
    fun openInputStream(uri: Uri): InputStream?
}

/**
 * Production [AttachmentStreamOpener] backed by Android [ContentResolver] and [AssetFileDescriptor]
 * with guaranteed cursor and file descriptor closure.
 */
class ContentResolverAttachmentStreamOpener(
    private val resolver: ContentResolver,
) : AttachmentStreamOpener {

    override fun queryMetadata(uri: Uri): AttachmentMetadata {
        val mime = runCatching { resolver.getType(uri) }.getOrNull()
        var displayName: String? = null
        var declaredSizeBytes: Long? = null
        try {
            resolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0 && !cursor.isNull(nameIdx)) {
                        displayName = cursor.getString(nameIdx)
                    }
                    val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                    if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) {
                        declaredSizeBytes = cursor.getLong(sizeIdx)
                    }
                }
            }
        } catch (_: IllegalArgumentException) {
            // Fall back to URI path segment when provider rejects projection or query URI
        } catch (_: UnsupportedOperationException) {
            // Fall back to URI path segment when provider does not support query()
        }
        if (displayName.isNullOrBlank()) {
            displayName = BoundedAttachmentReader.extractFilenameFromUriIfPresent(uri)
        }
        return AttachmentMetadata(
            displayName = displayName,
            declaredSizeBytes = declaredSizeBytes,
            mimeType = mime,
        )
    }

    override fun openInputStream(uri: Uri): InputStream? {
        val afd = try {
            resolver.openAssetFileDescriptor(uri, "r")
        } catch (_: FileNotFoundException) {
            null
        } catch (_: UnsupportedOperationException) {
            null
        }
        if (afd != null) {
            val afdLength = afd.length
            if (afdLength > AttachmentBlobStore.MAX_IMPORT_BYTES.toLong()) {
                runCatching { afd.close() }
                throw AttachmentQuotaExceededException()
            }
            val inner = try {
                afd.createInputStream()
            } catch (t: Throwable) {
                runCatching { afd.close() }
                throw t
            }
            return object : FilterInputStream(inner) {
                override fun close() {
                    try {
                        super.close()
                    } finally {
                        afd.close()
                    }
                }
            }
        }
        return resolver.openInputStream(uri)
    }
}

private class AttachmentQuotaExceededException : IOException("QUOTA")

/**
 * Image dimensions extracted via bounds-only decoding.
 */
data class ImageBounds(
    val width: Int,
    val height: Int,
)

/**
 * Off-main-thread decoder for image dimensions without full pixel allocation.
 */
fun interface ImageBoundsDecoder {
    fun decodeBounds(bytes: ByteArray): ImageBounds?
}

object BitmapFactoryImageBoundsDecoder : ImageBoundsDecoder {
    override fun decodeBounds(bytes: ByteArray): ImageBounds? {
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
        if (opts.outWidth <= 0 || opts.outHeight <= 0) return null
        return ImageBounds(width = opts.outWidth, height = opts.outHeight)
    }
}

enum class AttachmentIngressStage {
    IDLE,
    READING,
    VALIDATING,
    INDEXING,
    READY,
    FAILED,
}

@Immutable
data class AttachmentIngressStatus(
    val stage: AttachmentIngressStage = AttachmentIngressStage.IDLE,
    val errorCode: SafeErrorCode? = null,
    val message: String = "",
)

sealed interface BoundedReadOutcome {
    data class Success(
        val displayName: String,
        val mimeType: String,
        val bytes: ByteArray,
        val imageWidth: Int? = null,
        val imageHeight: Int? = null,
    ) : BoundedReadOutcome {
        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is Success) return false
            return displayName == other.displayName &&
                mimeType == other.mimeType &&
                bytes.contentEquals(other.bytes) &&
                imageWidth == other.imageWidth &&
                imageHeight == other.imageHeight
        }

        override fun hashCode(): Int {
            var result = displayName.hashCode()
            result = 31 * result + mimeType.hashCode()
            result = 31 * result + bytes.contentHashCode()
            result = 31 * result + (imageWidth ?: 0)
            result = 31 * result + (imageHeight ?: 0)
            return result
        }
    }

    data class QuotaExceeded(
        val errorCode: SafeErrorCode = SafeErrorCode.QUOTA,
        val maxBytes: Int,
        val message: String = "Attachment rejected (${SafeErrorCode.QUOTA.name}): exceeds $maxBytes byte limit.",
    ) : BoundedReadOutcome

    data class InvalidInput(
        val errorCode: SafeErrorCode = SafeErrorCode.INVALID_INPUT,
        val message: String = "Attachment rejected (${SafeErrorCode.INVALID_INPUT.name}): invalid attachment.",
    ) : BoundedReadOutcome

    data class Cancelled(
        val errorCode: SafeErrorCode = SafeErrorCode.CANCELLED,
        val message: String = "Attachment cancelled (${SafeErrorCode.CANCELLED.name}).",
    ) : BoundedReadOutcome

    data class IoFailure(
        val errorCode: SafeErrorCode = SafeErrorCode.STORAGE_UNAVAILABLE,
        val message: String = "Attachment failed (${SafeErrorCode.STORAGE_UNAVAILABLE.name}): unable to read stream.",
    ) : BoundedReadOutcome
}

/**
 * Cancellable, off-main-thread URI attachment reader enforcing pre-allocation and streaming byte
 * budgets (`<= AttachmentBlobStore.MAX_IMPORT_BYTES`), safe filename sanitization, and sanitized
 * ingress stage reporting.
 */
class BoundedAttachmentReader(
    private val streamOpener: AttachmentStreamOpener,
    private val imageBoundsDecoder: ImageBoundsDecoder = BitmapFactoryImageBoundsDecoder,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val chunkSizeBytes: Int = DEFAULT_CHUNK_BYTES,
) {
    init {
        require(chunkSizeBytes in MIN_CHUNK_BYTES..MAX_CHUNK_BYTES) {
            "chunkSizeBytes must be in $MIN_CHUNK_BYTES..$MAX_CHUNK_BYTES"
        }
    }

    private val _ingressStatus = MutableStateFlow(AttachmentIngressStatus())
    val ingressStatus: StateFlow<AttachmentIngressStatus> = _ingressStatus.asStateFlow()

    suspend fun read(
        uri: Uri,
        maxBytes: Int = MAX_IMPORT_BYTES,
        decodeImageBounds: Boolean = false,
        markIndexingOnSuccess: Boolean = false,
    ): BoundedReadOutcome {
        if (maxBytes <= 0) {
            updateStatus(AttachmentIngressStage.FAILED, SafeErrorCode.INVALID_INPUT, "Attachment rejected: invalid or empty file.")
            return BoundedReadOutcome.InvalidInput()
        }
        val cap = minOf(maxBytes, MAX_IMPORT_BYTES)

        return try {
            withContext(ioDispatcher) {
                coroutineContext.ensureActive()
                updateStatus(AttachmentIngressStage.READING, null, "Reading attachment...")

                val metadata = streamOpener.queryMetadata(uri)
                val declaredSize = metadata.declaredSizeBytes
                if (declaredSize != null) {
                    if (declaredSize < 0L) {
                        updateStatus(
                            AttachmentIngressStage.FAILED,
                            SafeErrorCode.INVALID_INPUT,
                            "Attachment rejected: invalid file metadata.",
                        )
                        return@withContext BoundedReadOutcome.InvalidInput()
                    }
                    if (declaredSize > cap.toLong()) {
                        updateStatus(
                            AttachmentIngressStage.FAILED,
                            SafeErrorCode.QUOTA,
                            "Attachment rejected: exceeds maximum supported size.",
                        )
                        return@withContext BoundedReadOutcome.QuotaExceeded(maxBytes = cap)
                    }
                }

                coroutineContext.ensureActive()
                val stream = streamOpener.openInputStream(uri)
                if (stream == null) {
                    updateStatus(
                        AttachmentIngressStage.FAILED,
                        SafeErrorCode.STORAGE_UNAVAILABLE,
                        "Attachment failed: selected file could not be opened.",
                    )
                    return@withContext BoundedReadOutcome.IoFailure()
                }

                val bytes = readBoundedStream(stream, cap, declaredSize)
                if (bytes == null) {
                    updateStatus(
                        AttachmentIngressStage.FAILED,
                        SafeErrorCode.QUOTA,
                        "Attachment rejected: exceeds maximum supported size.",
                    )
                    return@withContext BoundedReadOutcome.QuotaExceeded(maxBytes = cap)
                }

                updateStatus(AttachmentIngressStage.VALIDATING, null, "Validating attachment...")
                if (bytes.isEmpty()) {
                    updateStatus(
                        AttachmentIngressStage.FAILED,
                        SafeErrorCode.INVALID_INPUT,
                        "Attachment rejected: file is empty.",
                    )
                    return@withContext BoundedReadOutcome.InvalidInput()
                }

                val bounds = if (decodeImageBounds) {
                    val decoded = imageBoundsDecoder.decodeBounds(bytes)
                    if (decoded == null || decoded.width <= 0 || decoded.height <= 0) {
                        updateStatus(
                            AttachmentIngressStage.FAILED,
                            SafeErrorCode.INVALID_INPUT,
                            "Attachment rejected: invalid image data.",
                        )
                        return@withContext BoundedReadOutcome.InvalidInput()
                    }
                    val decodedBytes = decoded.width.toLong() * decoded.height.toLong() * 4L
                    if (decoded.width > MAX_IMAGE_DIMENSION ||
                        decoded.height > MAX_IMAGE_DIMENSION ||
                        decodedBytes > MAX_DECODED_IMAGE_BYTES
                    ) {
                        updateStatus(
                            AttachmentIngressStage.FAILED,
                            SafeErrorCode.QUOTA,
                            "Attachment rejected: image exceeds dimension or memory limits.",
                        )
                        return@withContext BoundedReadOutcome.QuotaExceeded(maxBytes = cap)
                    }
                    decoded
                } else {
                    null
                }

                val rawName = metadata.displayName?.takeIf { it.isNotBlank() }
                    ?: extractFilenameFromUriIfPresent(uri)
                val safeName = sanitizeDisplayName(rawName)
                val safeMime = resolveAccurateMimeType(
                    rawMime = metadata.mimeType,
                    safeFileName = safeName,
                    bytes = bytes,
                )
                if (decodeImageBounds && safeMime != "image/jpeg" && safeMime != "image/png") {
                    updateStatus(
                        AttachmentIngressStage.FAILED,
                        SafeErrorCode.INVALID_INPUT,
                        "Only JPEG and PNG images are supported.",
                    )
                    return@withContext BoundedReadOutcome.InvalidInput()
                }
                if (markIndexingOnSuccess) {
                    updateStatus(AttachmentIngressStage.INDEXING, null, "Indexing attachment...")
                } else {
                    updateStatus(AttachmentIngressStage.READY, null, "Attachment ready")
                }

                BoundedReadOutcome.Success(
                    displayName = safeName,
                    mimeType = safeMime,
                    bytes = bytes,
                    imageWidth = bounds?.width,
                    imageHeight = bounds?.height,
                )
            }
        } catch (_: CancellationException) {
            updateStatus(
                AttachmentIngressStage.FAILED,
                SafeErrorCode.CANCELLED,
                "Attachment read cancelled.",
            )
            BoundedReadOutcome.Cancelled()
        } catch (_: AttachmentQuotaExceededException) {
            updateStatus(
                AttachmentIngressStage.FAILED,
                SafeErrorCode.QUOTA,
                "Attachment rejected: exceeds maximum supported size.",
            )
            BoundedReadOutcome.QuotaExceeded(maxBytes = cap)
        } catch (_: SecurityException) {
            updateStatus(
                AttachmentIngressStage.FAILED,
                SafeErrorCode.POLICY_DENIED,
                "Attachment rejected: permission denied.",
            )
            BoundedReadOutcome.IoFailure(
                errorCode = SafeErrorCode.POLICY_DENIED,
                message = "Attachment rejected: permission denied.",
            )
        } catch (_: IllegalArgumentException) {
            updateStatus(
                AttachmentIngressStage.FAILED,
                SafeErrorCode.INVALID_INPUT,
                "Attachment rejected: invalid file.",
            )
            BoundedReadOutcome.InvalidInput()
        } catch (_: UnsupportedOperationException) {
            updateStatus(
                AttachmentIngressStage.FAILED,
                SafeErrorCode.INVALID_INPUT,
                "Attachment rejected: unsupported file provider.",
            )
            BoundedReadOutcome.InvalidInput()
        } catch (_: IOException) {
            if (!coroutineContext.isActive) {
                updateStatus(
                    AttachmentIngressStage.FAILED,
                    SafeErrorCode.CANCELLED,
                    "Attachment read cancelled.",
                )
                BoundedReadOutcome.Cancelled()
            } else {
                updateStatus(
                    AttachmentIngressStage.FAILED,
                    SafeErrorCode.STORAGE_UNAVAILABLE,
                    "Attachment failed: unable to read file.",
                )
                BoundedReadOutcome.IoFailure()
            }
        }
    }

    private suspend fun readBoundedStream(
        stream: InputStream,
        cap: Int,
        declaredSize: Long?,
    ): ByteArray? = coroutineScope {
        val closingInFinally = AtomicBoolean(false)
        val closeOnCancel = launch(Dispatchers.Unconfined) {
            try {
                awaitCancellation()
            } finally {
                if (!closingInFinally.get()) {
                    runCatching { stream.close() }
                }
            }
        }
        try {
            stream.use { input ->
                val chunk = ByteArray(chunkSizeBytes)
                val initialCapacity = minOf(
                    (declaredSize ?: chunkSizeBytes.toLong()).coerceAtLeast(chunkSizeBytes.toLong()),
                    MAX_INITIAL_BUFFER_BYTES.toLong(),
                ).toInt()
                val output = ByteArrayOutputStream(initialCapacity)
                var totalRead = 0L

                while (true) {
                    coroutineContext.ensureActive()
                    val remainingPlusOne = (cap.toLong() + 1L) - totalRead
                    val toRead = minOf(chunk.size.toLong(), remainingPlusOne).toInt()
                    val readCount = input.read(chunk, 0, toRead)
                    coroutineContext.ensureActive()
                    if (readCount == -1) break
                    if (readCount == 0) continue

                    totalRead += readCount
                    if (totalRead > cap.toLong()) {
                        return@coroutineScope null
                    }
                    output.write(chunk, 0, readCount)
                }
                output.toByteArray()
            }
        } finally {
            closingInFinally.set(true)
            closeOnCancel.cancel()
        }
    }

    fun markReady() {
        updateStatus(AttachmentIngressStage.READY, null, "Attachment ready")
    }

    fun markFailed(message: String) {
        updateStatus(
            AttachmentIngressStage.FAILED,
            SafeErrorCode.INVALID_INPUT,
            message.ifBlank { "Attachment rejected." },
        )
    }

    fun clearStatus() {
        updateStatus(AttachmentIngressStage.IDLE, null, "")
    }

    private fun updateStatus(
        stage: AttachmentIngressStage,
        errorCode: SafeErrorCode?,
        message: String,
    ) {
        _ingressStatus.value = AttachmentIngressStatus(
            stage = stage,
            errorCode = errorCode,
            message = message,
        )
    }

    companion object {
        const val MIN_CHUNK_BYTES = 8 * 1024
        const val DEFAULT_CHUNK_BYTES = 16 * 1024
        const val MAX_CHUNK_BYTES = 32 * 1024
        const val MAX_INITIAL_BUFFER_BYTES = 64 * 1024
        const val MAX_IMPORT_BYTES = AttachmentBlobStore.MAX_IMPORT_BYTES
        const val MAX_IMAGE_DIMENSION = 4096
        const val MAX_DECODED_IMAGE_BYTES = 25L * 1024L * 1024L
        private const val FALLBACK_FILENAME = "imported_file"
        private const val FALLBACK_MIME = "application/octet-stream"

        fun sanitizeDisplayName(raw: String?): String {
            val trimmed = raw?.trim().orEmpty()
            if (trimmed.isEmpty() ||
                trimmed.contains('\u0000') ||
                trimmed.contains("..") ||
                trimmed.contains('/') ||
                trimmed.contains('\\')
            ) {
                return FALLBACK_FILENAME
            }
            val cleaned = trimmed.filterNot { it.isISOControl() }.take(255)
            return cleaned.ifEmpty { FALLBACK_FILENAME }
        }

        fun sanitizeMimeType(raw: String?): String {
            val trimmed = raw?.trim().orEmpty()
            if (trimmed.isEmpty() || trimmed.contains('\u0000')) {
                return FALLBACK_MIME
            }
            return trimmed.filterNot { it.isISOControl() }.ifEmpty { FALLBACK_MIME }
        }

        internal fun extractFilenameFromUriIfPresent(uri: Uri): String? {
            val segment = runCatching { uri.lastPathSegment }.getOrNull()
                ?.substringAfterLast('/')
                ?.substringAfterLast(':')
                ?.trim()
                ?: return null
            return segment.takeIf { it.isNotEmpty() && it.contains('.') }
        }

        /**
         * Resolves an accurate canonical MIME type (`text/csv`, `text/markdown`, `application/json`,
         * `application/pdf`, `text/plain`, `image/jpeg`, `image/png`) when Android's [ContentResolver]
         * returns generic `application/octet-stream`, wildcard text MIME, vendor aliases, or `text/plain`
         * for structured files picked from Downloads/Files.
         */
        fun resolveAccurateMimeType(
            rawMime: String?,
            safeFileName: String,
            bytes: ByteArray,
        ): String {
            if (hasJpegMagic(bytes)) return "image/jpeg"
            if (hasPngMagic(bytes)) return "image/png"
            if (hasPdfMagic(bytes)) return "application/pdf"

            val sanitizedRaw = sanitizeMimeType(rawMime)
            val baseMime = sanitizedRaw.substringBefore(';').trim().lowercase(Locale.ROOT)
            val ext = if (safeFileName != FALLBACK_FILENAME && safeFileName.contains('.')) {
                safeFileName.substringAfterLast('.', "").trim().lowercase(Locale.ROOT)
            } else {
                ""
            }

            when (baseMime) {
                "image/jpg", "image/pjpeg" -> return "image/jpeg"
                "image/x-png" -> return "image/png"
                "application/x-pdf" -> return "application/pdf"
                "text/comma-separated-values",
                "application/csv",
                "application/x-csv",
                "text/x-csv",
                "text/tab-separated-values",
                "application/tab-separated-values",
                "text/tsv",
                -> if (isPlausibleUtf8Text(bytes)) return "text/csv"
                "text/markdown",
                "text/x-markdown",
                "application/markdown",
                "application/x-markdown",
                -> if (isPlausibleUtf8Text(bytes)) return "text/markdown"
                "application/json",
                "text/json",
                "application/ld+json",
                "application/x-ndjson",
                "application/jsonl",
                -> if (isPlausibleUtf8Text(bytes)) return "application/json"
                "application/vnd.ms-excel" -> {
                    if (ext in setOf("csv", "tsv") && isPlausibleUtf8Text(bytes)) {
                        return "text/csv"
                    }
                }
            }

            val isGenericOrPlainText = baseMime in GENERIC_MIME_TYPES || baseMime == "text/plain"
            if (isGenericOrPlainText && ext.isNotEmpty()) {
                when (ext) {
                    "csv", "tsv" -> if (isPlausibleUtf8Text(bytes)) return "text/csv"
                    "md", "markdown", "mdown", "mkd" -> if (isPlausibleUtf8Text(bytes)) return "text/markdown"
                    "json", "jsonl", "geojson" -> if (isPlausibleUtf8Text(bytes)) return "application/json"
                    "txt", "text", "log", "yaml", "yml", "xml", "toml", "ini", "cfg", "conf" -> {
                        if (isPlausibleUtf8Text(bytes)) return "text/plain"
                    }
                    "pdf" -> if (baseMime in GENERIC_MIME_TYPES) return "application/pdf"
                    "jpg", "jpeg" -> if (baseMime in GENERIC_MIME_TYPES) return "image/jpeg"
                    "png" -> if (baseMime in GENERIC_MIME_TYPES) return "image/png"
                }
            }

            if (baseMime in GENERIC_MIME_TYPES && ext.isEmpty() && isPlausibleUtf8Text(bytes)) {
                val sample = decodeUtf8PrefixSample(bytes)
                val trimmed = sample.removePrefix("\uFEFF").trim()
                if ((trimmed.startsWith("{") && (trimmed.contains("\":") || trimmed.endsWith("}"))) ||
                    (trimmed.startsWith("[") && (trimmed.contains("{") || trimmed.endsWith("]")))
                ) {
                    return "application/json"
                }
                if (baseMime == "text/*") {
                    return "text/plain"
                }
            }

            if (baseMime == "text/*" && isPlausibleUtf8Text(bytes)) {
                return "text/plain"
            }

            return baseMime.ifEmpty { FALLBACK_MIME }
        }

        private val GENERIC_MIME_TYPES = setOf(
            "",
            FALLBACK_MIME,
            "binary/octet-stream",
            "*/*",
            "text/*",
            "application/unknown",
            "content/unknown",
        )

        private fun hasJpegMagic(bytes: ByteArray): Boolean =
            bytes.size >= 3 &&
                bytes[0] == 0xFF.toByte() &&
                bytes[1] == 0xD8.toByte() &&
                bytes[2] == 0xFF.toByte()

        private fun hasPngMagic(bytes: ByteArray): Boolean =
            bytes.size >= 8 &&
                bytes[0] == 0x89.toByte() &&
                bytes[1] == 0x50.toByte() &&
                bytes[2] == 0x4E.toByte() &&
                bytes[3] == 0x47.toByte() &&
                bytes[4] == 0x0D.toByte() &&
                bytes[5] == 0x0A.toByte() &&
                bytes[6] == 0x1A.toByte() &&
                bytes[7] == 0x0A.toByte()

        private fun hasPdfMagic(bytes: ByteArray): Boolean =
            bytes.size >= 5 &&
                bytes[0] == '%'.code.toByte() &&
                bytes[1] == 'P'.code.toByte() &&
                bytes[2] == 'D'.code.toByte() &&
                bytes[3] == 'F'.code.toByte() &&
                bytes[4] == '-'.code.toByte()

        private fun hasKnownBinaryArchiveMagic(bytes: ByteArray): Boolean {
            if (bytes.size >= 4) {
                // ZIP / XLSX / DOCX / APK (PK\x03\x04)
                if (bytes[0] == 0x50.toByte() &&
                    bytes[1] == 0x4B.toByte() &&
                    bytes[2] == 0x03.toByte() &&
                    bytes[3] == 0x04.toByte()
                ) return true
                // Legacy OLE2 XLS / DOC (D0 CF 11 E0)
                if (bytes[0] == 0xD0.toByte() &&
                    bytes[1] == 0xCF.toByte() &&
                    bytes[2] == 0x11.toByte() &&
                    bytes[3] == 0xE0.toByte()
                ) return true
                // ELF binary (7F 45 4C 46)
                if (bytes[0] == 0x7F.toByte() &&
                    bytes[1] == 0x45.toByte() &&
                    bytes[2] == 0x4C.toByte() &&
                    bytes[3] == 0x46.toByte()
                ) return true
            }
            return false
        }

        private fun safeUtf8SampleLength(bytes: ByteArray, maxSampleBytes: Int = 8192): Int {
            if (bytes.size <= maxSampleBytes) return bytes.size
            var end = maxSampleBytes
            // Walk back across any trailing UTF-8 continuation bytes (10xxxxxx) at the sample cut
            var continuations = 0
            while (end > 0 && continuations < 4 && (bytes[end - 1].toInt() and 0xC0) == 0x80) {
                end--
                continuations++
            }
            if (end > 0) {
                val lead = bytes[end - 1].toInt() and 0xFF
                val expectedLen = when {
                    lead < 0x80 -> 1
                    (lead and 0xE0) == 0xC0 -> 2
                    (lead and 0xF0) == 0xE0 -> 3
                    (lead and 0xF8) == 0xF0 -> 4
                    else -> 1
                }
                if (1 + continuations < expectedLen) {
                    end--
                }
            }
            return end.coerceAtLeast(0)
        }

        private fun isPlausibleUtf8Text(bytes: ByteArray): Boolean {
            if (bytes.isEmpty() || hasKnownBinaryArchiveMagic(bytes)) return false
            val sampleLen = safeUtf8SampleLength(bytes)
            for (i in 0 until sampleLen) {
                if (bytes[i] == 0.toByte()) return false
            }
            val decoded = runCatching {
                Charsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes, 0, sampleLen))
                    .toString()
            }.getOrNull() ?: return false

            return decoded.none { ch ->
                ch.code < 0x20 && ch != '\n' && ch != '\r' && ch != '\t' && ch != '\u000C'
            }
        }

        private fun decodeUtf8PrefixSample(bytes: ByteArray): String {
            val sampleLen = safeUtf8SampleLength(bytes, maxSampleBytes = 4096)
            return runCatching {
                Charsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes, 0, sampleLen))
                    .toString()
            }.getOrDefault("")
        }
    }
}
