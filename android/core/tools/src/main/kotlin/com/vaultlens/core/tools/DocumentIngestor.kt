package com.vaultlens.core.tools

import android.content.Context
import android.graphics.BitmapFactory
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.tom_roush.pdfbox.pdmodel.PDDocument
import com.tom_roush.pdfbox.text.PDFTextStripper
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.storage.AttachmentBlobStore
import com.vaultlens.core.storage.StoredBlobResult
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.ByteArrayInputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.text.Normalizer

data class PageLocator(
    val page: Int,
    val start: Long,
    val end: Long,
) {
    init {
        require(page in 1..DocumentIngestor.MAX_PDF_PAGES) { "INVALID_INPUT" }
        require(start in 0..end) { "INVALID_INPUT" }
    }
}

data class TextChunk(
    val index: Int,
    val text: String,
    val start: Long,
    val end: Long,
    val page: Int? = null,
)

data class IngestedDocument(
    val sanitizedFilename: String,
    val detectedMime: String,
    val blob: StoredBlobResult,
    val normalizedText: String,
    val pageLocators: List<PageLocator>,
    val originalPdfPages: Int? = null,
    val partial: Boolean = false,
    val chunks: List<TextChunk>,
)

class IngestionRejectedException(message: String) : RuntimeException(message)

/**
 * Bounded document & image ingestion pipeline with magic-byte MIME verification,
 * real-world Android `ContentResolver` MIME + extension normalization (`.pdf`, `.md`,
 * `.txt`, `.json`, `.csv`, `.tsv`), image decompression-bomb protection
 * (`<= 4096x4096` / `<= 25 MiB` decoded ARGB), NFC UTF-8 normalization,
 * 1-based PDF page locators, and SHA-256 content addressing.
 */
class DocumentIngestor(
    context: Context,
    private val blobStore: AttachmentBlobStore,
) {
    private val appContext: Context = context.applicationContext ?: context

    init {
        ensurePdfBoxInitialized(appContext)
    }

    suspend fun ingest(
        rawFilename: String,
        claimedMime: String,
        bytes: ByteArray,
        tier: StorageTier,
        recordId: String,
        revision: Long,
        vaultAccess: VaultAccessScope? = null,
        vaultCipher: VaultCipher? = null,
    ): IngestedDocument = withContext(Dispatchers.IO) {
        if (bytes.isEmpty() || bytes.size > AttachmentBlobStore.MAX_IMPORT_BYTES) {
            throw IngestionRejectedException("QUOTA")
        }
        val safeName = sanitizeFilename(rawFilename)
        if (claimedMime.contains('\u0000')) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        val detectedMime = detectMagicMime(bytes, safeName, claimedMime)
        var decodedText: String? = null
        var extractedPdf: ExtractedPdfContent? = null
        when (detectedMime) {
            "image/jpeg", "image/png" -> validateImageBounds(bytes)
            "application/pdf" -> extractedPdf = extractPdfContent(bytes)
            in SUPPORTED_TEXT_MIMES -> decodedText = decodeStrictUtf8(bytes)
            else -> throw IngestionRejectedException("INVALID_INPUT")
        }

        val blob = when (tier) {
            StorageTier.NORMAL -> blobStore.storeNormalBlob(bytes)
            StorageTier.VAULT -> {
                val access = vaultAccess ?: throw IngestionRejectedException("POLICY_DENIED")
                val cipher = vaultCipher ?: throw IngestionRejectedException("POLICY_DENIED")
                blobStore.storeVaultBlob(bytes, recordId, revision, access, cipher)
            }
        }

        when (detectedMime) {
            "application/pdf" -> {
                val pdf = extractedPdf!!
                IngestedDocument(
                    sanitizedFilename = safeName,
                    detectedMime = detectedMime,
                    blob = blob,
                    normalizedText = pdf.normalizedText,
                    pageLocators = pdf.pageLocators,
                    originalPdfPages = pdf.originalPdfPages,
                    partial = pdf.partial,
                    chunks = pdf.chunks,
                )
            }
            "image/jpeg", "image/png" -> IngestedDocument(
                sanitizedFilename = safeName,
                detectedMime = detectedMime,
                blob = blob,
                normalizedText = "",
                pageLocators = emptyList(),
                chunks = emptyList(),
            )
            else -> {
                val rawText = (decodedText ?: decodeStrictUtf8(bytes)).removePrefix("\uFEFF")
                val normalized = Normalizer.normalize(rawText, Normalizer.Form.NFC)
                    .replace("\r\n", "\n")
                    .replace('\r', '\n')
                val (chunks, chunkPartial) = chunkTextWithTruncation(normalized)
                IngestedDocument(
                    sanitizedFilename = safeName,
                    detectedMime = detectedMime,
                    blob = blob,
                    normalizedText = normalized,
                    pageLocators = emptyList(),
                    partial = chunkPartial,
                    chunks = chunks,
                )
            }
        }
    }

    private fun sanitizeFilename(raw: String): String {
        if (raw.contains('\u0000') || raw.contains("..") || raw.contains('/') || raw.contains('\\')) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        val trimmed = raw.trim()
        if (trimmed.isEmpty() || trimmed.length > 255) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        return trimmed
    }

    private fun detectMagicMime(bytes: ByteArray, safeName: String, claimedMime: String): String {
        if (bytes.size >= 3 &&
            bytes[0] == 0xFF.toByte() &&
            bytes[1] == 0xD8.toByte() &&
            bytes[2] == 0xFF.toByte()
        ) {
            return "image/jpeg"
        }
        if (bytes.size >= 8 &&
            bytes[0] == 0x89.toByte() &&
            bytes[1] == 0x50.toByte() &&
            bytes[2] == 0x4E.toByte() &&
            bytes[3] == 0x47.toByte() &&
            bytes[4] == 0x0D.toByte() &&
            bytes[5] == 0x0A.toByte() &&
            bytes[6] == 0x1A.toByte() &&
            bytes[7] == 0x0A.toByte()
        ) {
            return "image/png"
        }
        if (hasPdfMagicHeader(bytes)) {
            return "application/pdf"
        }

        val baseMime = claimedMime.substringBefore(';').trim().lowercase()
        val ext = safeName.substringAfterLast('.', missingDelimiterValue = "").lowercase()
        if (ext in KNOWN_BINARY_EXTENSIONS) {
            throw IngestionRejectedException("INVALID_INPUT")
        }

        val extMime = when (ext) {
            "md", "markdown" -> "text/markdown"
            "txt", "text", "log" -> "text/plain"
            "json" -> "application/json"
            "csv" -> "text/csv"
            "tsv" -> "text/tab-separated-values"
            else -> null
        }

        val claimMime = when (baseMime) {
            "text/plain" -> "text/plain"
            "text/markdown", "text/x-markdown", "application/markdown" -> "text/markdown"
            "application/json", "text/json" -> "application/json"
            "text/csv", "text/comma-separated-values", "application/csv", "application/x-csv" -> "text/csv"
            "text/tab-separated-values", "text/tsv", "application/tab-separated-values", "application/tsv" ->
                "text/tab-separated-values"
            "application/octet-stream", "", "*/*" ->
                extMime ?: throw IngestionRejectedException("INVALID_INPUT")
            "application/vnd.ms-excel" ->
                if (extMime == "text/csv" || extMime == "text/tab-separated-values") {
                    extMime
                } else {
                    throw IngestionRejectedException("INVALID_INPUT")
                }
            else -> throw IngestionRejectedException("INVALID_INPUT")
        }

        // Upgrade generic text/plain Android provider claims when the filename extension is more specific
        return if (claimMime == "text/plain" && extMime != null) extMime else claimMime
    }

    private fun hasPdfMagicHeader(bytes: ByteArray): Boolean {
        if (bytes.size < 5) return false
        var offset = 0
        if (bytes.size >= 8 &&
            bytes[0] == 0xEF.toByte() &&
            bytes[1] == 0xBB.toByte() &&
            bytes[2] == 0xBF.toByte()
        ) {
            offset = 3
        }
        while (offset < minOf(bytes.size - 5, 16) &&
            (bytes[offset] == ' '.code.toByte() ||
                bytes[offset] == '\t'.code.toByte() ||
                bytes[offset] == '\r'.code.toByte() ||
                bytes[offset] == '\n'.code.toByte())
        ) {
            offset++
        }
        return offset + 5 <= bytes.size &&
            bytes[offset] == '%'.code.toByte() &&
            bytes[offset + 1] == 'P'.code.toByte() &&
            bytes[offset + 2] == 'D'.code.toByte() &&
            bytes[offset + 3] == 'F'.code.toByte() &&
            bytes[offset + 4] == '-'.code.toByte()
    }

    private fun validateImageBounds(bytes: ByteArray) {
        // Parse PNG IHDR width/height directly before invoking native decoders
        if (bytes.size >= 24 &&
            bytes[0] == 0x89.toByte() &&
            bytes[1] == 0x50.toByte() &&
            bytes[12] == 'I'.code.toByte() &&
            bytes[13] == 'H'.code.toByte() &&
            bytes[14] == 'D'.code.toByte() &&
            bytes[15] == 'R'.code.toByte()
        ) {
            val w = ((bytes[16].toInt() and 0xFF) shl 24) or
                ((bytes[17].toInt() and 0xFF) shl 16) or
                ((bytes[18].toInt() and 0xFF) shl 8) or
                (bytes[19].toInt() and 0xFF)
            val h = ((bytes[20].toInt() and 0xFF) shl 24) or
                ((bytes[21].toInt() and 0xFF) shl 16) or
                ((bytes[22].toInt() and 0xFF) shl 8) or
                (bytes[23].toInt() and 0xFF)
            checkDimensions(w, h)
        }
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        runCatching {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
        }.onFailure {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        checkDimensions(opts.outWidth, opts.outHeight)
    }

    private fun checkDimensions(w: Int, h: Int) {
        if (w <= 0 || h <= 0) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        if (w > MAX_IMAGE_DIMENSION || h > MAX_IMAGE_DIMENSION) {
            throw IngestionRejectedException("QUOTA")
        }
        val decodedArgbBytes = w.toLong() * h.toLong() * 4L
        if (decodedArgbBytes > MAX_DECODED_IMAGE_BYTES) {
            throw IngestionRejectedException("QUOTA")
        }
    }

    private fun decodeStrictUtf8(bytes: ByteArray): String {
        for (b in bytes) {
            if (b == 0.toByte()) {
                throw IngestionRejectedException("INVALID_INPUT")
            }
        }
        val decoder = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        return try {
            decoder.decode(ByteBuffer.wrap(bytes)).toString()
        } catch (_: CharacterCodingException) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
    }

    private data class ExtractedPdfContent(
        val normalizedText: String,
        val pageLocators: List<PageLocator>,
        val originalPdfPages: Int,
        val partial: Boolean,
        val chunks: List<TextChunk>,
    )

    private fun extractPdfContent(bytes: ByteArray): ExtractedPdfContent {
        ensurePdfBoxInitialized(appContext)
        val doc = try {
            PDDocument.load(ByteArrayInputStream(bytes))
        } catch (_: Exception) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        return doc.use { pdf ->
            val totalPages = pdf.numberOfPages
            if (totalPages <= 0) throw IngestionRejectedException("INVALID_INPUT")
            val cappedPages = minOf(totalPages, MAX_PDF_PAGES)
            var partial = totalPages > MAX_PDF_PAGES
            val stripper = PDFTextStripper().apply {
                sortByPosition = true
            }

            val sb = StringBuilder()
            val locators = mutableListOf<PageLocator>()
            val chunks = mutableListOf<TextChunk>()

            for (pageNum in 1..cappedPages) {
                stripper.startPage = pageNum
                stripper.endPage = pageNum
                val rawPage = runCatching { stripper.getText(pdf) }.getOrElse {
                    throw IngestionRejectedException("INVALID_INPUT")
                } ?: ""
                val normPage = Normalizer.normalize(rawPage.removePrefix("\uFEFF"), Normalizer.Form.NFC)
                    .replace("\r\n", "\n")
                    .replace('\r', '\n')
                    .trim()
                if (sb.isNotEmpty() && normPage.isNotEmpty()) {
                    sb.append('\n')
                }
                val pageStart = sb.length.toLong()
                sb.append(normPage)
                val pageEnd = sb.length.toLong()
                locators.add(PageLocator(page = pageNum, start = pageStart, end = pageEnd))

                var pageOffset = 0
                while (pageOffset < normPage.length) {
                    if (chunks.size >= MAX_CHUNKS) {
                        partial = true
                        break
                    }
                    val sliceEnd = minOf(normPage.length, pageOffset + CHUNK_CHAR_SIZE)
                    val sliceText = normPage.substring(pageOffset, sliceEnd)
                    if (sliceText.isNotEmpty()) {
                        chunks.add(
                            TextChunk(
                                index = chunks.size,
                                text = sliceText,
                                start = pageStart + pageOffset.toLong(),
                                end = pageStart + sliceEnd.toLong(),
                                page = pageNum,
                            )
                        )
                    }
                    pageOffset = sliceEnd
                }
            }

            ExtractedPdfContent(
                normalizedText = sb.toString(),
                pageLocators = locators,
                originalPdfPages = totalPages,
                partial = partial,
                chunks = chunks,
            )
        }
    }

    private fun chunkTextWithTruncation(normalized: String): Pair<List<TextChunk>, Boolean> {
        if (normalized.isEmpty()) return emptyList<TextChunk>() to false
        val chunks = mutableListOf<TextChunk>()
        var offset = 0
        while (offset < normalized.length && chunks.size < MAX_CHUNKS) {
            val end = minOf(normalized.length, offset + CHUNK_CHAR_SIZE)
            chunks.add(
                TextChunk(
                    index = chunks.size,
                    text = normalized.substring(offset, end),
                    start = offset.toLong(),
                    end = end.toLong(),
                    page = null,
                )
            )
            offset = end
        }
        val hitLimit = offset < normalized.length
        return chunks to hitLimit
    }

    companion object {
        const val MAX_PDF_PAGES = 100
        const val MAX_CHUNKS = 256
        const val CHUNK_CHAR_SIZE = 2000
        const val MAX_IMAGE_DIMENSION = 4096
        const val MAX_DECODED_IMAGE_BYTES = 25L * 1024L * 1024L

        private val pdfBoxInitLock = Any()

        private val SUPPORTED_TEXT_MIMES = setOf(
            "text/plain",
            "text/markdown",
            "application/json",
            "text/csv",
            "text/tab-separated-values",
        )

        private val KNOWN_BINARY_EXTENSIONS = setOf(
            "png", "jpg", "jpeg", "pdf", "gif", "webp", "bmp", "heic", "heif",
            "zip", "gz", "tar", "7z", "rar", "apk", "aab", "dex", "exe", "dll",
            "so", "bin", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "mp3",
            "mp4", "m4a", "wav", "ogg", "flac", "mov", "avi", "mkv", "sqlite", "db",
        )

        internal fun ensurePdfBoxInitialized(context: Context) {
            if (!PDFBoxResourceLoader.isReady()) {
                synchronized(pdfBoxInitLock) {
                    if (!PDFBoxResourceLoader.isReady()) {
                        PDFBoxResourceLoader.init(context.applicationContext ?: context)
                    }
                }
            }
        }
    }
}
