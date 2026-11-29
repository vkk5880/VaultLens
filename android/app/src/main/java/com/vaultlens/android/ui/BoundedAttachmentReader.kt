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
            updateStatus(AttachmentIngressStage.FAILED, SafeErrorCode.INVALID_INPUT, "Attachment rejected: INVALID_INPUT")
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
                            "Attachment rejected: INVALID_INPUT",
                        )
                        return@withContext BoundedReadOutcome.InvalidInput()
                    }
                    if (declaredSize > cap.toLong()) {
                        updateStatus(
                            AttachmentIngressStage.FAILED,
                            SafeErrorCode.QUOTA,
                            "Attachment rejected: QUOTA",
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
                        "Attachment failed: STORAGE_UNAVAILABLE",
                    )
                    return@withContext BoundedReadOutcome.IoFailure()
                }

                val bytes = readBoundedStream(stream, cap, declaredSize)
                if (bytes == null) {
                    updateStatus(
                        AttachmentIngressStage.FAILED,
                        SafeErrorCode.QUOTA,
                        "Attachment rejected: QUOTA",
                    )
                    return@withContext BoundedReadOutcome.QuotaExceeded(maxBytes = cap)
                }

                updateStatus(AttachmentIngressStage.VALIDATING, null, "Validating attachment...")
                if (bytes.isEmpty()) {
                    updateStatus(
                        AttachmentIngressStage.FAILED,
                        SafeErrorCode.INVALID_INPUT,
                        "Attachment rejected: INVALID_INPUT",
                    )
                    return@withContext BoundedReadOutcome.InvalidInput()
                }

                val bounds = if (decodeImageBounds) {
                    val decoded = imageBoundsDecoder.decodeBounds(bytes)
                    if (decoded == null || decoded.width <= 0 || decoded.height <= 0) {
                        updateStatus(
                            AttachmentIngressStage.FAILED,
                            SafeErrorCode.INVALID_INPUT,
                            "Attachment rejected: INVALID_INPUT",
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
                            "Attachment rejected: QUOTA",
                        )
                        return@withContext BoundedReadOutcome.QuotaExceeded(maxBytes = cap)
                    }
                    decoded
                } else {
                    null
                }

                val safeName = sanitizeDisplayName(metadata.displayName)
                val safeMime = sanitizeMimeType(metadata.mimeType)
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
                "Attachment cancelled: CANCELLED",
            )
            BoundedReadOutcome.Cancelled()
        } catch (_: AttachmentQuotaExceededException) {
            updateStatus(
                AttachmentIngressStage.FAILED,
                SafeErrorCode.QUOTA,
                "Attachment rejected: QUOTA",
            )
            BoundedReadOutcome.QuotaExceeded(maxBytes = cap)
        } catch (_: SecurityException) {
            updateStatus(
                AttachmentIngressStage.FAILED,
                SafeErrorCode.POLICY_DENIED,
                "Attachment rejected: POLICY_DENIED",
            )
            BoundedReadOutcome.IoFailure(
                errorCode = SafeErrorCode.POLICY_DENIED,
                message = "Attachment rejected (${SafeErrorCode.POLICY_DENIED.name}).",
            )
        } catch (_: IOException) {
            if (!coroutineContext.isActive) {
                updateStatus(
                    AttachmentIngressStage.FAILED,
                    SafeErrorCode.CANCELLED,
                    "Attachment cancelled: CANCELLED",
                )
                BoundedReadOutcome.Cancelled()
            } else {
                updateStatus(
                    AttachmentIngressStage.FAILED,
                    SafeErrorCode.STORAGE_UNAVAILABLE,
                    "Attachment failed: STORAGE_UNAVAILABLE",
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
    }
}
