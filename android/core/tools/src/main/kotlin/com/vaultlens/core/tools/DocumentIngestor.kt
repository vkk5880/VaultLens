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
 * image decompression-bomb protection (`<= 4096x4096` / `<= 25 MiB` decoded ARGB),
 * NFC UTF-8 normalization, 1-based PDF page locators, and SHA-256 content addressing.
 */
class DocumentIngestor(
    private val context: Context,
    private val blobStore: AttachmentBlobStore,
) {
    init {
        PDFBoxResourceLoader.init(context.applicationContext ?: context)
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
    ): IngestedDocument {
        if (bytes.isEmpty() || bytes.size > AttachmentBlobStore.MAX_IMPORT_BYTES) {
            throw IngestionRejectedException("QUOTA")
        }
        val safeName = sanitizeFilename(rawFilename)
        if (claimedMime.contains('\u0000')) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        val detectedMime = detectMagicMime(bytes, claimedMime.lowercase().trim())

        when (detectedMime) {
            "image/jpeg", "image/png" -> validateImageBounds(bytes)
            "application/pdf" -> Unit
            "text/plain", "text/markdown", "application/json", "text/csv" -> decodeStrictUtf8(bytes)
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

        return when (detectedMime) {
            "application/pdf" -> extractPdf(safeName, detectedMime, blob, bytes)
            "image/jpeg", "image/png" -> IngestedDocument(
                sanitizedFilename = safeName,
                detectedMime = detectedMime,
                blob = blob,
                normalizedText = "",
                pageLocators = emptyList(),
                chunks = emptyList(),
            )
            else -> {
                val normalized = Normalizer.normalize(decodeStrictUtf8(bytes), Normalizer.Form.NFC)
                    .replace("\r\n", "\n")
                    .replace('\r', '\n')
                IngestedDocument(
                    sanitizedFilename = safeName,
                    detectedMime = detectedMime,
                    blob = blob,
                    normalizedText = normalized,
                    pageLocators = emptyList(),
                    chunks = chunkText(normalized),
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

    private fun detectMagicMime(bytes: ByteArray, claimedMime: String): String {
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
        if (bytes.size >= 5 &&
            bytes[0] == '%'.code.toByte() &&
            bytes[1] == 'P'.code.toByte() &&
            bytes[2] == 'D'.code.toByte() &&
            bytes[3] == 'F'.code.toByte() &&
            bytes[4] == '-'.code.toByte()
        ) {
            return "application/pdf"
        }
        return when (claimedMime) {
            "text/plain", "text/markdown", "application/json", "text/csv" -> claimedMime
            else -> throw IngestionRejectedException("INVALID_INPUT")
        }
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
        if (w <= 0 || h <= 0 || w > MAX_IMAGE_DIMENSION || h > MAX_IMAGE_DIMENSION) {
            throw IngestionRejectedException("QUOTA")
        }
        val decodedArgbBytes = w.toLong() * h.toLong() * 4L
        if (decodedArgbBytes > MAX_DECODED_IMAGE_BYTES) {
            throw IngestionRejectedException("QUOTA")
        }
    }

    private fun decodeStrictUtf8(bytes: ByteArray): String {
        val decoder = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        return try {
            decoder.decode(ByteBuffer.wrap(bytes)).toString()
        } catch (e: CharacterCodingException) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
    }

    private fun extractPdf(
        safeName: String,
        detectedMime: String,
        blob: StoredBlobResult,
        bytes: ByteArray,
    ): IngestedDocument {
        val doc = try {
            PDDocument.load(ByteArrayInputStream(bytes))
        } catch (_: Exception) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        return doc.use { pdf ->
            val totalPages = pdf.numberOfPages
            if (totalPages <= 0) throw IngestionRejectedException("INVALID_INPUT")
            val cappedPages = minOf(totalPages, MAX_PDF_PAGES)
            val partial = totalPages > MAX_PDF_PAGES
            val stripper = PDFTextStripper()

            val sb = StringBuilder()
            val locators = mutableListOf<PageLocator>()
            val chunks = mutableListOf<TextChunk>()

            for (pageNum in 1..cappedPages) {
                stripper.startPage = pageNum
                stripper.endPage = pageNum
                val rawPage = stripper.getText(pdf) ?: ""
                val normPage = Normalizer.normalize(rawPage, Normalizer.Form.NFC)
                    .replace("\r\n", "\n")
                    .replace('\r', '\n')
                    .trim()
                if (sb.isNotEmpty() && normPage.isNotEmpty()) {
                    sb.append('\n')
                }
                val start = sb.length.toLong()
                sb.append(normPage)
                val end = sb.length.toLong()
                locators.add(PageLocator(page = pageNum, start = start, end = end))
                if (normPage.isNotEmpty() && chunks.size < MAX_CHUNKS) {
                    chunks.add(
                        TextChunk(
                            index = chunks.size,
                            text = normPage,
                            start = start,
                            end = end,
                            page = pageNum,
                        )
                    )
                }
            }

            IngestedDocument(
                sanitizedFilename = safeName,
                detectedMime = detectedMime,
                blob = blob,
                normalizedText = sb.toString(),
                pageLocators = locators,
                originalPdfPages = totalPages,
                partial = partial,
                chunks = chunks,
            )
        }
    }

    private fun chunkText(normalized: String): List<TextChunk> {
        if (normalized.isEmpty()) return emptyList()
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
        return chunks
    }

    companion object {
        const val MAX_PDF_PAGES = 100
        const val MAX_CHUNKS = 256
        const val CHUNK_CHAR_SIZE = 2000
        const val MAX_IMAGE_DIMENSION = 4096
        const val MAX_DECODED_IMAGE_BYTES = 25L * 1024L * 1024L
    }
}
