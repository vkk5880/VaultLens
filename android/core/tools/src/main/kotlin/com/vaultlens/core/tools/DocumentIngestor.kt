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
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStreamReader
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.text.Normalizer
import java.time.LocalDate
import java.util.Locale
import java.util.zip.ZipInputStream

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
 * Bounded document, image & audio ingestion pipeline with magic-byte MIME verification,
 * real-world Android `ContentResolver` MIME + extension normalization (`.pdf`, `.xlsx`,
 * `.docx`, `.md`, `.txt`, `.json`, `.csv`, `.tsv`, `.jpg`, `.png`, `.webp`, `.heic`,
 * `.gif`, `.bmp`, `.m4a`, `.mp3`, `.wav`, `.ogg`), ZIP-bomb & image decompression-bomb
 * protection (`<= 16384x16384` container headers with power-of-two `inSampleSize` verification
 * into `<= 4096x4096` / `<= 25 MiB` decoded ARGB), NFC UTF-8 normalization, structure-aware
 * overlapping text chunking, 1-based PDF page locators, and SHA-256 content addressing.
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

        val zipEntries: Map<String, ByteArray>? = if (hasZipMagicHeader(bytes)) {
            val ext = safeName.substringAfterLast('.', missingDelimiterValue = "").lowercase(Locale.ROOT)
            if (ext in KNOWN_BINARY_EXTENSIONS || ext in SUPPORTED_AUDIO_EXTENSIONS) {
                throw IngestionRejectedException("INVALID_INPUT")
            }
            readBoundedZipXmlEntries(bytes)
        } else {
            null
        }

        val rawDetectedMime = detectMagicMime(bytes, safeName, claimedMime, zipEntries)
        var effectiveMime = rawDetectedMime
        var decodedText: String? = null
        var extractedPdf: ExtractedPdfContent? = null

        when {
            rawDetectedMime in SUPPORTED_IMAGE_MIMES -> validateImageBounds(bytes, rawDetectedMime)
            rawDetectedMime.startsWith("audio/") -> {
                decodedText = "[Audio Attachment: $safeName, ${bytes.size} bytes]"
            }
            rawDetectedMime == "application/pdf" -> extractedPdf = extractPdfContent(bytes)
            rawDetectedMime == MIME_XLSX -> {
                val entries = zipEntries ?: throw IngestionRejectedException("INVALID_INPUT")
                decodedText = extractXlsxAsCsv(entries)
                // Emit canonical text/csv so downstream CsvDatasetParser, DeterministicAnalyticsEngine,
                // and SheetResultExplorer chart & aggregate .xlsx workbooks automatically.
                effectiveMime = "text/csv"
            }
            rawDetectedMime == MIME_DOCX -> {
                val entries = zipEntries ?: throw IngestionRejectedException("INVALID_INPUT")
                val docXml = entries["word/document.xml"] ?: throw IngestionRejectedException("INVALID_INPUT")
                decodedText = extractDocxAsMarkdown(docXml)
            }
            rawDetectedMime in SUPPORTED_TEXT_MIMES -> decodedText = decodeStrictUtf8(bytes)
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

        when {
            effectiveMime == "application/pdf" -> {
                val pdf = extractedPdf!!
                IngestedDocument(
                    sanitizedFilename = safeName,
                    detectedMime = effectiveMime,
                    blob = blob,
                    normalizedText = pdf.normalizedText,
                    pageLocators = pdf.pageLocators,
                    originalPdfPages = pdf.originalPdfPages,
                    partial = pdf.partial,
                    chunks = pdf.chunks,
                )
            }
            effectiveMime in SUPPORTED_IMAGE_MIMES -> IngestedDocument(
                sanitizedFilename = safeName,
                detectedMime = effectiveMime,
                blob = blob,
                normalizedText = "",
                pageLocators = emptyList(),
                chunks = emptyList(),
            )
            effectiveMime.startsWith("audio/") -> {
                val metadataText = decodedText ?: "[Audio Attachment: $safeName, ${bytes.size} bytes]"
                val (chunks, chunkPartial) = chunkTextWithTruncation(metadataText, effectiveMime)
                IngestedDocument(
                    sanitizedFilename = safeName,
                    detectedMime = effectiveMime,
                    blob = blob,
                    normalizedText = metadataText,
                    pageLocators = emptyList(),
                    partial = chunkPartial,
                    chunks = chunks,
                )
            }
            else -> {
                val rawText = (decodedText ?: decodeStrictUtf8(bytes)).removePrefix("\uFEFF")
                val normalized = Normalizer.normalize(rawText, Normalizer.Form.NFC)
                    .replace("\r\n", "\n")
                    .replace('\r', '\n')
                val (chunks, chunkPartial) = chunkTextWithTruncation(normalized, effectiveMime)
                IngestedDocument(
                    sanitizedFilename = safeName,
                    detectedMime = effectiveMime,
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

    private fun detectMagicMime(
        bytes: ByteArray,
        safeName: String,
        claimedMime: String,
        zipEntries: Map<String, ByteArray>?,
    ): String {
        if (hasJpegMagicHeader(bytes)) return "image/jpeg"
        if (hasPngMagicHeader(bytes)) return "image/png"
        if (hasWebpMagicHeader(bytes)) return "image/webp"
        if (hasGifMagicHeader(bytes)) return "image/gif"
        if (hasBmpMagicHeader(bytes)) return "image/bmp"
        if (hasHeicMagicHeader(bytes)) return "image/heic"
        if (hasPdfMagicHeader(bytes)) return "application/pdf"

        val baseMime = claimedMime.substringBefore(';').trim().lowercase(Locale.ROOT)
        val ext = safeName.substringAfterLast('.', missingDelimiterValue = "").lowercase(Locale.ROOT)

        if (zipEntries != null) {
            val hasXlsxStructure = zipEntries.containsKey("xl/workbook.xml") ||
                zipEntries.keys.any { it.startsWith("xl/worksheets/sheet") && it.endsWith(".xml") }
            if (hasXlsxStructure) {
                return MIME_XLSX
            }
            if (zipEntries.containsKey("word/document.xml")) {
                return MIME_DOCX
            }
            throw IngestionRejectedException("INVALID_INPUT")
        }

        if (ext in KNOWN_BINARY_EXTENSIONS) {
            throw IngestionRejectedException("INVALID_INPUT")
        }

        // Reject OOXML extensions/claims that did not carry valid PK\x03\x04 ZIP magic above
        if (ext == "xlsx" || ext == "docx" || baseMime == MIME_XLSX || baseMime == MIME_DOCX) {
            throw IngestionRejectedException("INVALID_INPUT")
        }

        // Accept valid modern image/* claims only when backed by genuine image bytes (never spoofed PNG/JPEG)
        if (baseMime.startsWith("image/") && baseMime !in setOf("image/png", "image/x-png", "image/jpeg", "image/jpg", "image/pjpeg")) {
            val mappedImageMime = when (baseMime) {
                "image/webp" -> "image/webp"
                "image/heic", "image/heif", "image/heic-sequence", "image/heif-sequence" -> "image/heic"
                "image/gif" -> "image/gif"
                "image/bmp", "image/x-ms-bmp" -> "image/bmp"
                else -> null
            }
            if (mappedImageMime != null && canDecodeRealImageBounds(bytes)) {
                return mappedImageMime
            }
        }

        // Support audio memo attachments (.m4a, .mp3, .wav, .ogg and audio/* MIME types)
        val audioExtMime = when (ext) {
            "m4a" -> "audio/mp4"
            "mp3" -> "audio/mpeg"
            "wav" -> "audio/wav"
            "ogg" -> "audio/ogg"
            else -> null
        }
        if (audioExtMime != null && (baseMime.isEmpty() || baseMime == "*/*" || baseMime == "application/octet-stream" || baseMime.startsWith("audio/"))) {
            return audioExtMime
        }
        if (baseMime.startsWith("audio/") && baseMime != "audio/*") {
            return when (baseMime) {
                "audio/m4a", "audio/x-m4a", "audio/mp4", "audio/aac" -> "audio/mp4"
                "audio/mpeg", "audio/mp3" -> "audio/mpeg"
                "audio/wav", "audio/x-wav", "audio/wave" -> "audio/wav"
                "audio/ogg", "audio/opus" -> "audio/ogg"
                else -> baseMime
            }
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

    private fun hasJpegMagicHeader(bytes: ByteArray): Boolean =
        bytes.size >= 3 &&
            bytes[0] == 0xFF.toByte() &&
            bytes[1] == 0xD8.toByte() &&
            bytes[2] == 0xFF.toByte()

    private fun hasPngMagicHeader(bytes: ByteArray): Boolean =
        bytes.size >= 8 &&
            bytes[0] == 0x89.toByte() &&
            bytes[1] == 0x50.toByte() &&
            bytes[2] == 0x4E.toByte() &&
            bytes[3] == 0x47.toByte() &&
            bytes[4] == 0x0D.toByte() &&
            bytes[5] == 0x0A.toByte() &&
            bytes[6] == 0x1A.toByte() &&
            bytes[7] == 0x0A.toByte()

    private fun hasWebpMagicHeader(bytes: ByteArray): Boolean =
        bytes.size >= 12 &&
            bytes[0] == 'R'.code.toByte() &&
            bytes[1] == 'I'.code.toByte() &&
            bytes[2] == 'F'.code.toByte() &&
            bytes[3] == 'F'.code.toByte() &&
            bytes[8] == 'W'.code.toByte() &&
            bytes[9] == 'E'.code.toByte() &&
            bytes[10] == 'B'.code.toByte() &&
            bytes[11] == 'P'.code.toByte()

    private fun hasGifMagicHeader(bytes: ByteArray): Boolean =
        bytes.size >= 6 &&
            bytes[0] == 'G'.code.toByte() &&
            bytes[1] == 'I'.code.toByte() &&
            bytes[2] == 'F'.code.toByte() &&
            bytes[3] == '8'.code.toByte() &&
            (bytes[4] == '7'.code.toByte() || bytes[4] == '9'.code.toByte()) &&
            bytes[5] == 'a'.code.toByte()

    private fun hasBmpMagicHeader(bytes: ByteArray): Boolean {
        if (bytes.size < 26 || bytes[0] != 'B'.code.toByte() || bytes[1] != 'M'.code.toByte()) {
            return false
        }
        val dibHeaderSize = readInt32LE(bytes, 14)
        return dibHeaderSize in VALID_BMP_DIB_HEADER_SIZES
    }

    private fun hasHeicMagicHeader(bytes: ByteArray): Boolean {
        if (bytes.size < 12) return false
        if (bytes[4] != 'f'.code.toByte() ||
            bytes[5] != 't'.code.toByte() ||
            bytes[6] != 'y'.code.toByte() ||
            bytes[7] != 'p'.code.toByte()
        ) {
            return false
        }
        val brand = String(bytes, 8, 4, Charsets.US_ASCII).lowercase(Locale.ROOT)
        return brand in HEIF_FTYP_BRANDS
    }

    private fun hasZipMagicHeader(bytes: ByteArray): Boolean =
        bytes.size >= 4 &&
            bytes[0] == 0x50.toByte() &&
            bytes[1] == 0x4B.toByte() &&
            bytes[2] == 0x03.toByte() &&
            bytes[3] == 0x04.toByte()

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

    private fun canDecodeRealImageBounds(bytes: ByteArray): Boolean {
        if (bytes.size < 8) return false
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        return runCatching {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
            opts.outWidth > 0 && opts.outHeight > 0 && !opts.outMimeType.isNullOrBlank()
        }.getOrDefault(false)
    }

    private fun validateImageBounds(bytes: ByteArray, detectedMime: String) {
        val headerBounds = parseStructuralImageBounds(bytes, detectedMime)
        if (headerBounds != null) {
            checkDimensions(headerBounds.first, headerBounds.second)
        }
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        runCatching {
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
        }.onFailure {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        if (opts.outWidth > 0 && opts.outHeight > 0) {
            val sampleSize = checkDimensions(opts.outWidth, opts.outHeight)
            if (sampleSize > 1) {
                val sampledOpts = BitmapFactory.Options().apply {
                    inJustDecodeBounds = true
                    inSampleSize = sampleSize
                }
                runCatching {
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, sampledOpts)
                }.onFailure {
                    throw IngestionRejectedException("INVALID_INPUT")
                }
            }
        } else if (headerBounds != null) {
            // JVM/Robolectric ImageIO may lack native WebP/HEIC codecs; structural header already verified
            checkDimensions(headerBounds.first, headerBounds.second)
        } else {
            throw IngestionRejectedException("INVALID_INPUT")
        }
    }

    /**
     * Parses container dimensions directly from PNG, GIF, BMP, WebP, or HEIC/ISOBMFF headers
     * before invoking native decoders so forged decompression-bomb headers fail closed early.
     */
    private fun parseStructuralImageBounds(bytes: ByteArray, detectedMime: String): Pair<Int, Int>? {
        if (bytes.size >= 24 &&
            bytes[0] == 0x89.toByte() &&
            bytes[1] == 0x50.toByte() &&
            bytes[12] == 'I'.code.toByte() &&
            bytes[13] == 'H'.code.toByte() &&
            bytes[14] == 'D'.code.toByte() &&
            bytes[15] == 'R'.code.toByte()
        ) {
            return readInt32BE(bytes, 16) to readInt32BE(bytes, 20)
        }
        if (detectedMime == "image/gif" && bytes.size >= 10) {
            val w = (bytes[6].toInt() and 0xFF) or ((bytes[7].toInt() and 0xFF) shl 8)
            val h = (bytes[8].toInt() and 0xFF) or ((bytes[9].toInt() and 0xFF) shl 8)
            return w to h
        }
        if (detectedMime == "image/bmp" && bytes.size >= 26) {
            val dibSize = readInt32LE(bytes, 14)
            if (dibSize == 12 && bytes.size >= 22) {
                val w = (bytes[18].toInt() and 0xFF) or ((bytes[19].toInt() and 0xFF) shl 8)
                val h = (bytes[20].toInt() and 0xFF) or ((bytes[21].toInt() and 0xFF) shl 8)
                return w to h
            } else if (dibSize >= 40) {
                val w = readInt32LE(bytes, 18)
                val rawH = readInt32LE(bytes, 22)
                val h = if (rawH == Int.MIN_VALUE) -1 else kotlin.math.abs(rawH)
                return w to h
            }
        }
        if (detectedMime == "image/webp" && bytes.size >= 30) {
            val chunkFourCc = String(bytes, 12, 4, Charsets.US_ASCII)
            when (chunkFourCc) {
                "VP8X" -> {
                    val w = 1 + ((bytes[24].toInt() and 0xFF) or
                        ((bytes[25].toInt() and 0xFF) shl 8) or
                        ((bytes[26].toInt() and 0xFF) shl 16))
                    val h = 1 + ((bytes[27].toInt() and 0xFF) or
                        ((bytes[28].toInt() and 0xFF) shl 8) or
                        ((bytes[29].toInt() and 0xFF) shl 16))
                    return w to h
                }
                "VP8L" -> if (bytes[20] == 0x2F.toByte()) {
                    val bits = readInt32LE(bytes, 21)
                    val w = (bits and 0x3FFF) + 1
                    val h = ((bits ushr 14) and 0x3FFF) + 1
                    return w to h
                }
                "VP8 " -> if (
                    bytes[23] == 0x9D.toByte() &&
                    bytes[24] == 0x01.toByte() &&
                    bytes[25] == 0x2A.toByte()
                ) {
                    val w = ((bytes[26].toInt() and 0xFF) or ((bytes[27].toInt() and 0xFF) shl 8)) and 0x3FFF
                    val h = ((bytes[28].toInt() and 0xFF) or ((bytes[29].toInt() and 0xFF) shl 8)) and 0x3FFF
                    return w to h
                }
            }
        }
        if ((detectedMime == "image/heic" || detectedMime == "image/heif") && bytes.size >= 32) {
            // Locate ISOBMFF 'ispe' (ImageSpatialExtentsProperty) box: [size:4]['ispe'][version/flags:4][width:4][height:4]
            val scanLimit = minOf(bytes.size - 16, 65536)
            var idx = 12
            while (idx <= scanLimit) {
                if (bytes[idx] == 'i'.code.toByte() &&
                    bytes[idx + 1] == 's'.code.toByte() &&
                    bytes[idx + 2] == 'p'.code.toByte() &&
                    bytes[idx + 3] == 'e'.code.toByte() &&
                    idx >= 4
                ) {
                    val boxSize = readInt32BE(bytes, idx - 4)
                    val version = bytes[idx + 4].toInt() and 0xFF
                    if (boxSize >= 20 && version == 0) {
                        val w = readInt32BE(bytes, idx + 8)
                        val h = readInt32BE(bytes, idx + 12)
                        if (w > 0 && h > 0) return w to h
                    }
                }
                idx++
            }
        }
        return null
    }

    private fun readInt32BE(bytes: ByteArray, offset: Int): Int =
        ((bytes[offset].toInt() and 0xFF) shl 24) or
            ((bytes[offset + 1].toInt() and 0xFF) shl 16) or
            ((bytes[offset + 2].toInt() and 0xFF) shl 8) or
            (bytes[offset + 3].toInt() and 0xFF)

    private fun readInt32LE(bytes: ByteArray, offset: Int): Int =
        (bytes[offset].toInt() and 0xFF) or
            ((bytes[offset + 1].toInt() and 0xFF) shl 8) or
            ((bytes[offset + 2].toInt() and 0xFF) shl 16) or
            ((bytes[offset + 3].toInt() and 0xFF) shl 24)

    private fun checkDimensions(w: Int, h: Int): Int {
        if (w <= 0 || h <= 0) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        if (w > MAX_CONTAINER_IMAGE_DIMENSION || h > MAX_CONTAINER_IMAGE_DIMENSION) {
            throw IngestionRejectedException("QUOTA")
        }
        val sampleSize = calculateSafeInSampleSize(w, h)
        val sampledW = maxOf(1, w / sampleSize)
        val sampledH = maxOf(1, h / sampleSize)
        val decodedArgbBytes = sampledW.toLong() * sampledH.toLong() * 4L
        if (sampledW > MAX_IMAGE_DIMENSION || sampledH > MAX_IMAGE_DIMENSION || decodedArgbBytes > MAX_DECODED_IMAGE_BYTES) {
            throw IngestionRejectedException("QUOTA")
        }
        return sampleSize
    }

    internal fun calculateSafeInSampleSize(width: Int, height: Int): Int {
        var sampleSize = 1
        var sampledW = width
        var sampledH = height
        while (
            sampledW > MAX_IMAGE_DIMENSION ||
            sampledH > MAX_IMAGE_DIMENSION ||
            (sampledW.toLong() * sampledH.toLong() * 4L) > MAX_DECODED_IMAGE_BYTES
        ) {
            sampleSize *= 2
            sampledW = maxOf(1, width / sampleSize)
            sampledH = maxOf(1, height / sampleSize)
        }
        return sampleSize
    }

    /**
     * Reads OOXML ZIP entries safely while enforcing strict zip-bomb guards
     * (`<= 256` entries and `<= 16 MiB` total uncompressed bytes across all entries).
     */
    private fun readBoundedZipXmlEntries(bytes: ByteArray): Map<String, ByteArray> {
        val xmlEntries = linkedMapOf<String, ByteArray>()
        var entryCount = 0
        var totalUncompressedBytes = 0L
        val buffer = ByteArray(8192)

        try {
            ZipInputStream(ByteArrayInputStream(bytes)).use { zis ->
                while (true) {
                    val entry = zis.nextEntry ?: break
                    entryCount++
                    if (entryCount > MAX_ZIP_ENTRIES) {
                        throw IngestionRejectedException("QUOTA")
                    }
                    val rawName = entry.name ?: ""
                    if (rawName.contains('\u0000') || rawName.contains("..") || rawName.contains('\\')) {
                        throw IngestionRejectedException("INVALID_INPUT")
                    }
                    val normalizedName = rawName.trimStart('/')
                    if (!entry.isDirectory) {
                        val isRelevantXml = (normalizedName.endsWith(".xml") || normalizedName.endsWith(".rels")) &&
                            (normalizedName.startsWith("xl/") ||
                                normalizedName.startsWith("word/") ||
                                normalizedName == "[Content_Types].xml")
                        val entryOut = if (isRelevantXml) ByteArrayOutputStream() else null
                        while (true) {
                            val read = zis.read(buffer)
                            if (read == -1) break
                            if (read == 0) continue
                            totalUncompressedBytes += read
                            if (totalUncompressedBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
                                throw IngestionRejectedException("QUOTA")
                            }
                            entryOut?.write(buffer, 0, read)
                        }
                        if (entryOut != null) {
                            xmlEntries[normalizedName] = entryOut.toByteArray()
                        }
                    }
                    zis.closeEntry()
                }
            }
        } catch (rejected: IngestionRejectedException) {
            throw rejected
        } catch (_: Exception) {
            throw IngestionRejectedException("INVALID_INPUT")
        }

        if (entryCount == 0) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        return xmlEntries
    }

    private data class SheetDescriptor(
        val name: String,
        val entryPath: String,
    )

    private fun extractXlsxAsCsv(zipEntries: Map<String, ByteArray>): String {
        val sharedStrings = zipEntries["xl/sharedStrings.xml"]?.let(::parseXlsxSharedStrings).orEmpty()
        val dateStyleIndices = zipEntries["xl/styles.xml"]?.let(::parseXlsxDateStyleIndices).orEmpty()
        val sheets = resolveWorkbookSheets(zipEntries)
        if (sheets.isEmpty()) {
            throw IngestionRejectedException("INVALID_INPUT")
        }

        val parsedSheets = mutableListOf<Pair<String, List<List<String>>>>()
        for (sheet in sheets) {
            val sheetBytes = zipEntries[sheet.entryPath] ?: continue
            val rows = parseXlsxWorksheetRows(sheetBytes, sharedStrings, dateStyleIndices)
            if (rows.isNotEmpty()) {
                parsedSheets.add(sheet.name to rows)
            }
        }

        if (parsedSheets.isEmpty()) {
            return ""
        }

        if (parsedSheets.size == 1) {
            return formatRowsAsRfc4180Csv(parsedSheets[0].second)
        }

        // Multiple populated sheets: if headers align, prepend a Sheet column for unified analytics;
        // otherwise preserve all sheet rows cleanly with a Sheet identifier column.
        val firstHeader = parsedSheets[0].second.first()
        val sameHeader = parsedSheets.all { (_, rows) -> rows.first() == firstHeader }
        val combinedRows = mutableListOf<List<String>>()
        if (sameHeader) {
            combinedRows.add(listOf("Sheet") + firstHeader)
            for ((sheetName, rows) in parsedSheets) {
                for (row in rows.drop(1)) {
                    combinedRows.add(listOf(sheetName) + row)
                }
            }
        } else {
            val maxCols = parsedSheets.maxOf { (_, rows) -> rows.maxOf { it.size } }
            for ((sheetIndex, pair) in parsedSheets.withIndex()) {
                val (sheetName, rows) = pair
                for ((rowIndex, row) in rows.withIndex()) {
                    val padded = if (row.size < maxCols) row + List(maxCols - row.size) { "" } else row
                    val prefix = if (sheetIndex == 0 && rowIndex == 0) "Sheet" else sheetName
                    combinedRows.add(listOf(prefix) + padded)
                }
            }
        }
        return formatRowsAsRfc4180Csv(combinedRows)
    }

    private fun resolveWorkbookSheets(zipEntries: Map<String, ByteArray>): List<SheetDescriptor> {
        val relTargetsById = mutableMapOf<String, String>()
        zipEntries["xl/_rels/workbook.xml.rels"]?.let { relsBytes ->
            val parser = newSafeXmlPullParser(relsBytes)
            var event = parser.eventType
            while (event != XmlPullParser.END_DOCUMENT) {
                if (event == XmlPullParser.START_TAG && localTagName(parser) == "Relationship") {
                    val id = getAttrByLocalName(parser, "Id")
                    val target = getAttrByLocalName(parser, "Target")
                    if (!id.isNullOrBlank() && !target.isNullOrBlank()) {
                        val cleanTarget = target.trimStart('/')
                        val resolved = if (cleanTarget.startsWith("xl/")) cleanTarget else "xl/$cleanTarget"
                        relTargetsById[id] = resolved
                    }
                }
                event = parser.next()
            }
        }

        val ordered = mutableListOf<SheetDescriptor>()
        zipEntries["xl/workbook.xml"]?.let { wbBytes ->
            val parser = newSafeXmlPullParser(wbBytes)
            var event = parser.eventType
            while (event != XmlPullParser.END_DOCUMENT) {
                if (event == XmlPullParser.START_TAG && localTagName(parser) == "sheet") {
                    val state = getAttrByLocalName(parser, "state")
                    if (state != "veryHidden") {
                        val name = getAttrByLocalName(parser, "name")?.ifBlank { null }
                            ?: "Sheet${ordered.size + 1}"
                        val rId = getAttrByLocalName(parser, "id")
                        val path = (rId?.let { relTargetsById[it] })
                            ?: "xl/worksheets/sheet${ordered.size + 1}.xml"
                        if (zipEntries.containsKey(path)) {
                            ordered.add(SheetDescriptor(name = name, entryPath = path))
                        }
                    }
                }
                event = parser.next()
            }
        }

        if (ordered.isNotEmpty()) return ordered

        return zipEntries.keys
            .filter { it.startsWith("xl/worksheets/sheet") && it.endsWith(".xml") }
            .sortedWith(
                compareBy(
                    { path ->
                        path.removePrefix("xl/worksheets/sheet")
                            .removeSuffix(".xml")
                            .toIntOrNull() ?: Int.MAX_VALUE
                    },
                    { it },
                )
            )
            .mapIndexed { idx, path -> SheetDescriptor(name = "Sheet${idx + 1}", entryPath = path) }
    }

    private fun parseXlsxSharedStrings(xmlBytes: ByteArray): List<String> {
        val strings = mutableListOf<String>()
        try {
            val parser = newSafeXmlPullParser(xmlBytes)
            var event = parser.eventType
            var inSi = false
            var phoneticDepth = 0
            val sb = StringBuilder()

            while (event != XmlPullParser.END_DOCUMENT) {
                when (event) {
                    XmlPullParser.START_TAG -> {
                        when (localTagName(parser)) {
                            "si" -> {
                                inSi = true
                                phoneticDepth = 0
                                sb.setLength(0)
                            }
                            "rPh" -> if (inSi) phoneticDepth++
                            "t" -> if (inSi && phoneticDepth == 0) {
                                sb.append(readElementTextContent(parser))
                                event = parser.eventType
                                continue
                            }
                        }
                    }
                    XmlPullParser.END_TAG -> {
                        when (localTagName(parser)) {
                            "rPh" -> if (phoneticDepth > 0) phoneticDepth--
                            "si" -> if (inSi) {
                                strings.add(sb.toString())
                                inSi = false
                            }
                        }
                    }
                }
                event = parser.next()
            }
        } catch (_: Exception) {
            throw IngestionRejectedException("INVALID_INPUT")
        }
        return strings
    }

    private fun parseXlsxDateStyleIndices(stylesBytes: ByteArray): Set<Int> {
        return runCatching {
            val customDateFmtIds = mutableSetOf<Int>()
            val xfDateIndices = mutableSetOf<Int>()
            val parser = newSafeXmlPullParser(stylesBytes)
            var event = parser.eventType
            var inCellXfs = false
            var xfIndex = 0

            while (event != XmlPullParser.END_DOCUMENT) {
                when (event) {
                    XmlPullParser.START_TAG -> {
                        when (localTagName(parser)) {
                            "numFmt" -> {
                                val id = getAttrByLocalName(parser, "numFmtId")?.toIntOrNull()
                                val code = getAttrByLocalName(parser, "formatCode").orEmpty()
                                if (id != null && isExcelDateFormatCode(code)) {
                                    customDateFmtIds.add(id)
                                }
                            }
                            "cellXfs" -> {
                                inCellXfs = true
                                xfIndex = 0
                            }
                            "xf" -> if (inCellXfs) {
                                val numFmtId = getAttrByLocalName(parser, "numFmtId")?.toIntOrNull() ?: 0
                                if (numFmtId in BUILTIN_EXCEL_DATE_FMT_IDS || numFmtId in customDateFmtIds) {
                                    xfDateIndices.add(xfIndex)
                                }
                                xfIndex++
                            }
                        }
                    }
                    XmlPullParser.END_TAG -> {
                        if (localTagName(parser) == "cellXfs") {
                            inCellXfs = false
                        }
                    }
                }
                event = parser.next()
            }
            xfDateIndices
        }.getOrDefault(emptySet())
    }

    private fun isExcelDateFormatCode(rawCode: String): Boolean {
        if (rawCode.isBlank()) return false
        val cleaned = rawCode
            .replace(Regex("\"[^\"]*\""), "")
            .replace(Regex("\\[[^]]*]"), "")
            .lowercase(Locale.ROOT)
        if (cleaned.contains('#') || cleaned.contains('0')) return false
        return cleaned.contains('y') && (cleaned.contains('m') || cleaned.contains('d'))
    }

    private fun parseXlsxWorksheetRows(
        sheetBytes: ByteArray,
        sharedStrings: List<String>,
        dateStyleIndices: Set<Int>,
    ): List<List<String>> {
        val rawRows = mutableListOf<List<String>>()
        var maxPopulatedCols = 0

        try {
            val parser = newSafeXmlPullParser(sheetBytes)
            var event = parser.eventType
            var currentRow: MutableList<String>? = null
            var inCell = false
            var inInlineStr = false
            var cellColIndex = 0
            var nextFallbackColIndex = 0
            var cellType: String? = null
            var cellStyleIdx: Int? = null
            var cellValueText: String? = null
            val inlineStrBuilder = StringBuilder()

            while (event != XmlPullParser.END_DOCUMENT) {
                when (event) {
                    XmlPullParser.START_TAG -> {
                        when (localTagName(parser)) {
                            "row" -> {
                                currentRow = mutableListOf()
                                nextFallbackColIndex = 0
                            }
                            "c" -> if (currentRow != null) {
                                inCell = true
                                inInlineStr = false
                                inlineStrBuilder.setLength(0)
                                cellValueText = null
                                val ref = getAttrByLocalName(parser, "r")
                                val parsedCol = ref?.let(::parseSpreadsheetColumnIndex)
                                cellColIndex = (parsedCol ?: nextFallbackColIndex).coerceIn(0, MAX_XLSX_COLUMNS - 1)
                                nextFallbackColIndex = (cellColIndex + 1).coerceAtMost(MAX_XLSX_COLUMNS)
                                cellType = getAttrByLocalName(parser, "t")
                                cellStyleIdx = getAttrByLocalName(parser, "s")?.toIntOrNull()
                            }
                            "is" -> if (inCell) {
                                inInlineStr = true
                            }
                            "v" -> if (inCell) {
                                cellValueText = readElementTextContent(parser)
                                event = parser.eventType
                                continue
                            }
                            "t" -> if (inCell && (inInlineStr || cellType == "inlineStr")) {
                                inlineStrBuilder.append(readElementTextContent(parser))
                                event = parser.eventType
                                continue
                            }
                        }
                    }
                    XmlPullParser.END_TAG -> {
                        when (localTagName(parser)) {
                            "is" -> inInlineStr = false
                            "c" -> if (inCell && currentRow != null) {
                                val resolved = resolveXlsxCellValue(
                                    cellType = cellType,
                                    cellStyleIdx = cellStyleIdx,
                                    rawValue = cellValueText,
                                    inlineStr = inlineStrBuilder.toString(),
                                    sharedStrings = sharedStrings,
                                    dateStyleIndices = dateStyleIndices,
                                )
                                while (currentRow.size <= cellColIndex) {
                                    currentRow.add("")
                                }
                                currentRow[cellColIndex] = resolved
                                inCell = false
                            }
                            "row" -> {
                                val row = currentRow
                                currentRow = null
                                if (row != null) {
                                    while (row.isNotEmpty() && row.last().isBlank()) {
                                        row.removeAt(row.lastIndex)
                                    }
                                    if (row.size > maxPopulatedCols) {
                                        maxPopulatedCols = row.size
                                    }
                                    rawRows.add(row)
                                }
                            }
                        }
                    }
                }
                event = parser.next()
            }
        } catch (_: Exception) {
            throw IngestionRejectedException("INVALID_INPUT")
        }

        while (rawRows.isNotEmpty() && rawRows.last().all { it.isBlank() }) {
            rawRows.removeAt(rawRows.lastIndex)
        }
        while (rawRows.isNotEmpty() && rawRows.first().all { it.isBlank() }) {
            rawRows.removeAt(0)
        }
        if (rawRows.isEmpty() || maxPopulatedCols == 0) {
            return emptyList()
        }
        return rawRows.map { row ->
            if (row.size < maxPopulatedCols) row + List(maxPopulatedCols - row.size) { "" } else row
        }
    }

    private fun resolveXlsxCellValue(
        cellType: String?,
        cellStyleIdx: Int?,
        rawValue: String?,
        inlineStr: String,
        sharedStrings: List<String>,
        dateStyleIndices: Set<Int>,
    ): String {
        return when (cellType) {
            "s" -> {
                val idx = rawValue?.trim()?.toIntOrNull()
                if (idx != null && idx in sharedStrings.indices) sharedStrings[idx] else ""
            }
            "inlineStr" -> inlineStr
            "b" -> when (rawValue?.trim()) {
                "1", "true", "TRUE" -> "true"
                "0", "false", "FALSE" -> "false"
                else -> rawValue.orEmpty()
            }
            "str", "e" -> rawValue ?: inlineStr
            else -> {
                val value = rawValue?.trim().orEmpty()
                if (value.isNotEmpty() && cellStyleIdx != null && cellStyleIdx in dateStyleIndices) {
                    val serial = value.toDoubleOrNull()
                    if (serial != null && serial in 1.0..2958465.0) {
                        return formatExcelSerialDate(serial)
                    }
                }
                value
            }
        }
    }

    private fun formatExcelSerialDate(serial: Double): String {
        val wholeDays = serial.toLong()
        // Excel 1900 leap-year compatibility offset (1899-12-30 epoch for serial >= 60)
        val adjustedDays = if (wholeDays < 60L) wholeDays - 1L else wholeDays
        val epochBase = if (wholeDays < 60L) LocalDate.of(1899, 12, 31) else LocalDate.of(1899, 12, 30)
        return runCatching { epochBase.plusDays(adjustedDays).toString() }.getOrDefault(serial.toString())
    }

    private fun parseSpreadsheetColumnIndex(cellRef: String): Int? {
        var col = 0
        var hasLetters = false
        for (ch in cellRef) {
            val upper = ch.uppercaseChar()
            if (upper in 'A'..'Z') {
                hasLetters = true
                col = col * 26 + (upper - 'A' + 1)
                if (col > MAX_XLSX_COLUMNS) return MAX_XLSX_COLUMNS - 1
            } else {
                break
            }
        }
        return if (hasLetters) col - 1 else null
    }

    private fun formatRowsAsRfc4180Csv(rows: List<List<String>>): String {
        val sb = StringBuilder()
        for ((rowIdx, row) in rows.withIndex()) {
            if (rowIdx > 0) sb.append('\n')
            for ((colIdx, cell) in row.withIndex()) {
                if (colIdx > 0) sb.append(',')
                val normalizedCell = cell.replace("\r\n", "\n").replace('\r', '\n')
                val needsQuotes = normalizedCell.contains(',') ||
                    normalizedCell.contains('"') ||
                    normalizedCell.contains('\n')
                if (needsQuotes) {
                    sb.append('"')
                    for (ch in normalizedCell) {
                        if (ch == '"') sb.append("\"\"") else sb.append(ch)
                    }
                    sb.append('"')
                } else {
                    sb.append(normalizedCell)
                }
            }
        }
        return sb.toString()
    }

    private fun extractDocxAsMarkdown(docXmlBytes: ByteArray): String {
        val blocks = mutableListOf<String>()
        try {
            val parser = newSafeXmlPullParser(docXmlBytes)
            var event = parser.eventType

            var tableDepth = 0
            var currentRowCells: MutableList<String>? = null
            var currentCellParagraphs: MutableList<String>? = null
            var inParagraph = false
            val paragraphBuffer = StringBuilder()
            var headingLevel = 0
            var isListItem = false

            while (event != XmlPullParser.END_DOCUMENT) {
                when (event) {
                    XmlPullParser.START_TAG -> {
                        when (localTagName(parser)) {
                            "tbl" -> {
                                tableDepth++
                            }
                            "tr" -> if (tableDepth == 1) {
                                currentRowCells = mutableListOf()
                            }
                            "tc" -> if (tableDepth == 1 && currentRowCells != null) {
                                currentCellParagraphs = mutableListOf()
                            }
                            "p" -> {
                                inParagraph = true
                                paragraphBuffer.setLength(0)
                                headingLevel = 0
                                isListItem = false
                            }
                            "pStyle" -> if (inParagraph) {
                                val styleVal = getAttrByLocalName(parser, "val").orEmpty().lowercase(Locale.ROOT)
                                headingLevel = when {
                                    styleVal == "title" || styleVal == "heading1" || styleVal == "heading 1" -> 1
                                    styleVal == "subtitle" || styleVal == "heading2" || styleVal == "heading 2" -> 2
                                    styleVal == "heading3" || styleVal == "heading 3" -> 3
                                    styleVal == "heading4" || styleVal == "heading 4" -> 4
                                    else -> headingLevel
                                }
                            }
                            "numPr" -> if (inParagraph) {
                                isListItem = true
                            }
                            "t" -> if (inParagraph) {
                                paragraphBuffer.append(readElementTextContent(parser))
                                event = parser.eventType
                                continue
                            }
                            "tab" -> if (inParagraph) {
                                paragraphBuffer.append('\t')
                            }
                            "br", "cr" -> if (inParagraph) {
                                paragraphBuffer.append('\n')
                            }
                        }
                    }
                    XmlPullParser.END_TAG -> {
                        when (localTagName(parser)) {
                            "p" -> if (inParagraph) {
                                val text = paragraphBuffer.toString().trimEnd()
                                if (tableDepth == 1 && currentCellParagraphs != null) {
                                    if (text.isNotBlank()) {
                                        currentCellParagraphs.add(text.trim())
                                    }
                                } else if (text.isNotBlank()) {
                                    val formatted = when {
                                        headingLevel > 0 -> "${"#".repeat(headingLevel)} ${text.trim()}"
                                        isListItem -> "- ${text.trim()}"
                                        else -> text
                                    }
                                    blocks.add(formatted)
                                }
                                inParagraph = false
                            }
                            "tc" -> if (tableDepth == 1 && currentRowCells != null && currentCellParagraphs != null) {
                                val cellText = currentCellParagraphs.joinToString(" ")
                                    .replace('\n', ' ')
                                    .replace("|", "\\|")
                                    .trim()
                                currentRowCells.add(cellText)
                                currentCellParagraphs = null
                            }
                            "tr" -> if (tableDepth == 1 && currentRowCells != null) {
                                if (currentRowCells.any { it.isNotEmpty() }) {
                                    blocks.add(currentRowCells.joinToString(separator = " | ", prefix = "| ", postfix = " |"))
                                }
                                currentRowCells = null
                            }
                            "tbl" -> if (tableDepth > 0) {
                                tableDepth--
                            }
                        }
                    }
                }
                event = parser.next()
            }
        } catch (_: Exception) {
            throw IngestionRejectedException("INVALID_INPUT")
        }

        return blocks.joinToString("\n\n").trim()
    }

    private fun newSafeXmlPullParser(xmlBytes: ByteArray): XmlPullParser {
        val factory = XmlPullParserFactory.newInstance().apply {
            isNamespaceAware = true
            runCatching { setFeature(XmlPullParser.FEATURE_PROCESS_DOCDECL, false) }
        }
        return factory.newPullParser().apply {
            setInput(InputStreamReader(ByteArrayInputStream(xmlBytes), Charsets.UTF_8))
        }
    }

    private fun localTagName(parser: XmlPullParser): String =
        parser.name?.substringAfterLast(':').orEmpty()

    private fun getAttrByLocalName(parser: XmlPullParser, localName: String): String? {
        val count = parser.attributeCount
        for (i in 0 until count) {
            val attrName = parser.getAttributeName(i)?.substringAfterLast(':')
            if (attrName == localName) {
                return parser.getAttributeValue(i)
            }
        }
        return null
    }

    private fun readElementTextContent(parser: XmlPullParser): String {
        val sb = StringBuilder()
        var depth = 1
        while (depth > 0) {
            when (parser.next()) {
                XmlPullParser.END_DOCUMENT -> break
                XmlPullParser.START_TAG -> depth++
                XmlPullParser.END_TAG -> depth--
                XmlPullParser.TEXT, XmlPullParser.CDSECT -> {
                    parser.text?.let { sb.append(it) }
                }
            }
        }
        return sb.toString()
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
                    val targetEnd = minOf(normPage.length, pageOffset + CHUNK_CHAR_SIZE)
                    val sliceEnd = if (targetEnd < normPage.length) {
                        findCleanSplitEnd(normPage, pageOffset, targetEnd, preferLineBreakOnly = false)
                    } else {
                        targetEnd
                    }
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
                    if (sliceEnd >= normPage.length) break
                    pageOffset = computeNextOverlapOffset(normPage, pageOffset, sliceEnd, preferLineStart = false)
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

    private fun chunkTextWithTruncation(
        normalized: String,
        mimeType: String = "text/plain",
    ): Pair<List<TextChunk>, Boolean> {
        if (normalized.isEmpty()) return emptyList<TextChunk>() to false
        val isTabular = mimeType == "text/csv" || mimeType == "text/tab-separated-values"
        val csvHeaderPrefix: String? = if (isTabular) {
            val firstNewline = normalized.indexOf('\n')
            if (firstNewline > 0) {
                val candidate = normalized.substring(0, firstNewline + 1)
                if (candidate.length < CHUNK_CHAR_SIZE / 2) candidate else null
            } else {
                null
            }
        } else {
            null
        }

        val chunks = mutableListOf<TextChunk>()
        var offset = 0
        var hitLimit = false
        while (offset < normalized.length) {
            if (chunks.size >= MAX_CHUNKS) {
                hitLimit = true
                break
            }
            val prependHeader = csvHeaderPrefix != null && chunks.isNotEmpty()
            val bodyBudget = if (prependHeader) {
                (CHUNK_CHAR_SIZE - csvHeaderPrefix!!.length).coerceAtLeast(200)
            } else {
                CHUNK_CHAR_SIZE
            }
            val targetEnd = minOf(normalized.length, offset + bodyBudget)
            val splitEnd = if (targetEnd < normalized.length) {
                findCleanSplitEnd(normalized, offset, targetEnd, preferLineBreakOnly = isTabular)
            } else {
                targetEnd
            }
            val slice = normalized.substring(offset, splitEnd)
            val chunkText = if (prependHeader) csvHeaderPrefix + slice else slice
            chunks.add(
                TextChunk(
                    index = chunks.size,
                    text = chunkText,
                    start = offset.toLong(),
                    end = splitEnd.toLong(),
                    page = null,
                )
            )
            if (splitEnd >= normalized.length) {
                break
            }
            offset = computeNextOverlapOffset(normalized, offset, splitEnd, preferLineStart = isTabular)
        }
        return chunks to hitLimit
    }

    private fun findCleanSplitEnd(
        text: String,
        start: Int,
        targetEnd: Int,
        preferLineBreakOnly: Boolean,
    ): Int {
        val minEnd = start + ((targetEnd - start) / 2).coerceAtLeast(1)
        // 1. Prefer paragraph break
        if (!preferLineBreakOnly) {
            val paraBreak = text.lastIndexOf("\n\n", targetEnd - 1)
            if (paraBreak >= minEnd) {
                return paraBreak + 1
            }
        }
        // 2. Prefer newline boundary
        val lineBreak = text.lastIndexOf('\n', targetEnd - 1)
        if (lineBreak >= minEnd) {
            return lineBreak + 1
        }
        if (!preferLineBreakOnly) {
            // 3. Prefer sentence boundary
            for (i in (targetEnd - 1) downTo minEnd) {
                val ch = text[i]
                if ((ch == '.' || ch == '!' || ch == '?') &&
                    (i + 1 < text.length && text[i + 1].isWhitespace())
                ) {
                    return i + 1
                }
            }
            // 4. Prefer word boundary
            for (i in (targetEnd - 1) downTo minEnd) {
                if (text[i].isWhitespace()) {
                    return i + 1
                }
            }
        }
        return targetEnd
    }

    private fun computeNextOverlapOffset(
        text: String,
        currentStart: Int,
        splitEnd: Int,
        preferLineStart: Boolean,
    ): Int {
        val rawOverlapStart = (splitEnd - CHUNK_OVERLAP_CHARS).coerceAtLeast(currentStart + 1)
        if (rawOverlapStart >= splitEnd) {
            return splitEnd
        }
        // Snap forward to a clean line start if available within the overlap region
        val nextNewline = text.indexOf('\n', rawOverlapStart)
        if (nextNewline in rawOverlapStart until (splitEnd - 1)) {
            return nextNewline + 1
        }
        if (!preferLineStart) {
            // Snap forward to a word boundary so we don't start mid-word
            for (i in rawOverlapStart until (splitEnd - 1)) {
                if (text[i].isWhitespace() && !text[i + 1].isWhitespace()) {
                    return i + 1
                }
            }
        }
        return if (preferLineStart) splitEnd else rawOverlapStart
    }

    companion object {
        const val MAX_PDF_PAGES = 100
        const val MAX_CHUNKS = 256
        const val CHUNK_CHAR_SIZE = 2000
        const val CHUNK_OVERLAP_CHARS = 200
        const val MAX_IMAGE_DIMENSION = 4096
        const val MAX_CONTAINER_IMAGE_DIMENSION = 16384
        const val MAX_DECODED_IMAGE_BYTES = 25L * 1024L * 1024L
        const val MAX_ZIP_ENTRIES = 256
        const val MAX_ZIP_UNCOMPRESSED_BYTES = 16L * 1024L * 1024L
        private const val MAX_XLSX_COLUMNS = 512

        const val MIME_XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        const val MIME_DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"

        private val pdfBoxInitLock = Any()

        private val SUPPORTED_IMAGE_MIMES = setOf(
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/heic",
            "image/heif",
            "image/gif",
            "image/bmp",
        )

        private val SUPPORTED_AUDIO_EXTENSIONS = setOf(
            "m4a", "mp3", "wav", "ogg",
        )

        private val SUPPORTED_TEXT_MIMES = setOf(
            "text/plain",
            "text/markdown",
            "application/json",
            "text/csv",
            "text/tab-separated-values",
        )

        private val HEIF_FTYP_BRANDS = setOf(
            "heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1",
        )

        private val VALID_BMP_DIB_HEADER_SIZES = setOf(12, 40, 52, 56, 108, 124)

        private val BUILTIN_EXCEL_DATE_FMT_IDS = setOf(
            14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 57, 58,
        )

        private val KNOWN_BINARY_EXTENSIONS = setOf(
            "png", "jpg", "jpeg", "pdf",
            "zip", "gz", "tar", "7z", "rar", "apk", "aab", "dex", "exe", "dll",
            "so", "bin", "doc", "xls", "ppt", "pptx",
            "mp4", "flac", "mov", "avi", "mkv", "sqlite", "db",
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
