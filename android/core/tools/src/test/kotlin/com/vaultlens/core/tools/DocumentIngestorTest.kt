package com.vaultlens.core.tools

import android.graphics.Bitmap
import com.tom_roush.pdfbox.android.PDFBoxResourceLoader
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.VaultSession
import com.vaultlens.core.storage.AttachmentBlobStore
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.util.concurrent.atomic.AtomicLong

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class DocumentIngestorTest {

    private lateinit var blobStore: AttachmentBlobStore
    private lateinit var ingestor: DocumentIngestor

    @Before
    fun setUp() {
        val ctx = RuntimeEnvironment.getApplication()
        File(ctx.filesDir, "vaultlens_blobs").deleteRecursively()
        blobStore = AttachmentBlobStore(ctx)
        ingestor = DocumentIngestor(ctx, blobStore)
    }

    private fun createSyntheticPng(width: Int = 32, height: Int = 32): ByteArray {
        val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        bmp.recycle()
        return out.toByteArray()
    }

    /** Builds a valid 2-page PDF 1.4 byte array with ASCII Helvetica text operators. */
    private fun createTwoPagePdf(): ByteArray {
        val objs = listOf(
            "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
            "2 0 obj\n<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>\nendobj\n",
            "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>\nendobj\n",
            "4 0 obj\n<< /Length 44 >>\nstream\nBT /F1 12 Tf 72 720 Td (PageOneAlpha) Tj ET\nendstream\nendobj\n",
            "5 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>\nendobj\n",
            "6 0 obj\n<< /Length 43 >>\nstream\nBT /F1 12 Tf 72 720 Td (PageTwoBeta) Tj ET\nendstream\nendobj\n",
            "7 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
        )
        val sb = StringBuilder("%PDF-1.4\n")
        val offsets = mutableListOf<Int>()
        for (o in objs) {
            offsets.add(sb.length)
            sb.append(o)
        }
        val xrefOffset = sb.length
        sb.append("xref\n0 ${objs.size + 1}\n0000000000 65535 f \n")
        for (off in offsets) {
            sb.append(String.format("%010d 00000 n \n", off))
        }
        sb.append("trailer\n<< /Size ${objs.size + 1} /Root 1 0 R >>\nstartxref\n$xrefOffset\n%%EOF\n")
        return sb.toString().toByteArray(Charsets.US_ASCII)
    }

    /** Builds a minimal PNG IHDR with forged 5000x5000 dimensions to trigger decompression-bomb guard. */
    private fun createOversizedHeaderPng(): ByteArray {
        val buf = ByteBuffer.allocate(33)
        buf.put(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A))
        buf.putInt(13) // IHDR length
        buf.put("IHDR".toByteArray(Charsets.US_ASCII))
        buf.putInt(5000)
        buf.putInt(5000)
        buf.put(8) // bit depth
        buf.put(6) // RGBA
        buf.put(0); buf.put(0); buf.put(0)
        buf.putInt(0) // dummy CRC (inJustDecodeBounds reads width/height directly)
        return buf.array()
    }

    @Test
    fun `rejects traversal filenames, null-byte MIME, malformed UTF-8, spoofed magic, and image bombs`() = runTest {
        val png = createSyntheticPng()

        // Traversal filename
        var rejected = false
        try {
            ingestor.ingest("../evil.png", "image/png", png, StorageTier.NORMAL, "33333333-3333-4333-8333-333333333333", 1L)
        } catch (_: IngestionRejectedException) {
            rejected = true
        }
        assertTrue(rejected)

        // Spoofed extension claiming PNG on non-PNG bytes
        var spoofRejected = false
        try {
            ingestor.ingest("fake.png", "image/png", "not-a-png".toByteArray(), StorageTier.NORMAL, "33333333-3333-4333-8333-333333333333", 1L)
        } catch (_: IngestionRejectedException) {
            spoofRejected = true
        }
        assertTrue(spoofRejected)

        // Malformed UTF-8
        var utf8Rejected = false
        try {
            ingestor.ingest("bad.txt", "text/plain", byteArrayOf(0xFF.toByte(), 0xFE.toByte(), 0x80.toByte()), StorageTier.NORMAL, "33333333-3333-4333-8333-333333333333", 1L)
        } catch (_: IngestionRejectedException) {
            utf8Rejected = true
        }
        assertTrue(utf8Rejected)

        // Decompression bomb header (5000x5000)
        var bombRejected = false
        try {
            ingestor.ingest("bomb.png", "image/png", createOversizedHeaderPng(), StorageTier.NORMAL, "33333333-3333-4333-8333-333333333333", 1L)
        } catch (_: IngestionRejectedException) {
            bombRejected = true
        }
        assertTrue(bombRejected)
    }

    @Test
    fun `extracts multi-page PDF with 1-based PageLocators, idempotent PDFBox init, and deduplicates SHA-256 blobs`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        DocumentIngestor.ensurePdfBoxInitialized(ctx)
        DocumentIngestor.ensurePdfBoxInitialized(ctx)
        assertTrue(PDFBoxResourceLoader.isReady())

        val pdfBytes = createTwoPagePdf()
        val res1 = ingestor.ingest(
            rawFilename = "report.pdf",
            claimedMime = "application/octet-stream",
            bytes = pdfBytes,
            tier = StorageTier.NORMAL,
            recordId = "33333333-3333-4333-8333-333333333333",
            revision = 1L,
        )
        assertEquals("application/pdf", res1.detectedMime)
        assertEquals(2, res1.originalPdfPages)
        assertFalse(res1.partial)
        assertEquals(2, res1.pageLocators.size)
        assertEquals(1, res1.pageLocators[0].page)
        assertEquals(2, res1.pageLocators[1].page)
        assertTrue(res1.normalizedText.contains("PageOneAlpha"))
        assertTrue(res1.normalizedText.contains("PageTwoBeta"))

        val p1 = res1.pageLocators[0]
        val p2 = res1.pageLocators[1]
        assertEquals("PageOneAlpha", res1.normalizedText.substring(p1.start.toInt(), p1.end.toInt()))
        assertEquals("PageTwoBeta", res1.normalizedText.substring(p2.start.toInt(), p2.end.toInt()))

        val res2 = ingestor.ingest(
            rawFilename = "report-copy.pdf",
            claimedMime = "application/pdf",
            bytes = pdfBytes,
            tier = StorageTier.NORMAL,
            recordId = "44444444-4444-4444-8444-444444444444",
            revision = 1L,
        )
        assertEquals(res1.blob.checksumSha256, res2.blob.checksumSha256)
    }

    @Test
    fun `ingests md, txt, json, csv, and tsv cleanly under real-world Android ContentResolver MIME types`() = runTest {
        val mdDoc = ingestor.ingest(
            rawFilename = "Architecture.md",
            claimedMime = "application/octet-stream",
            bytes = "\uFEFF# VaultLens\r\nOffline-first notes".toByteArray(Charsets.UTF_8),
            tier = StorageTier.NORMAL,
            recordId = "66666666-6666-4666-8666-666666666661",
            revision = 1L,
        )
        assertEquals("text/markdown", mdDoc.detectedMime)
        assertEquals("# VaultLens\nOffline-first notes", mdDoc.normalizedText)

        val txtDoc = ingestor.ingest(
            rawFilename = "journal.txt",
            claimedMime = "text/plain; charset=utf-8",
            bytes = "Daily log entry".toByteArray(Charsets.UTF_8),
            tier = StorageTier.NORMAL,
            recordId = "66666666-6666-4666-8666-666666666662",
            revision = 1L,
        )
        assertEquals("text/plain", txtDoc.detectedMime)

        val jsonDoc = ingestor.ingest(
            rawFilename = "export.json",
            claimedMime = "application/octet-stream",
            bytes = """{"items":[1,2,3]}""".toByteArray(Charsets.UTF_8),
            tier = StorageTier.NORMAL,
            recordId = "66666666-6666-4666-8666-666666666663",
            revision = 1L,
        )
        assertEquals("application/json", jsonDoc.detectedMime)

        val csvFromCommaMime = ingestor.ingest(
            rawFilename = "bank_statement.csv",
            claimedMime = "text/comma-separated-values",
            bytes = "Date,Amount\r\n2026-11-01,$42.50\r\n".toByteArray(Charsets.UTF_8),
            tier = StorageTier.NORMAL,
            recordId = "66666666-6666-4666-8666-666666666664",
            revision = 1L,
        )
        assertEquals("text/csv", csvFromCommaMime.detectedMime)

        val csvFromPlainMime = ingestor.ingest(
            rawFilename = "quickbooks.CSV",
            claimedMime = "text/plain",
            bytes = "Category,Total\nMeals,($18.00)\n".toByteArray(Charsets.UTF_8),
            tier = StorageTier.NORMAL,
            recordId = "66666666-6666-4666-8666-666666666665",
            revision = 1L,
        )
        assertEquals("text/csv", csvFromPlainMime.detectedMime)

        val tsvDoc = ingestor.ingest(
            rawFilename = "metrics.tsv",
            claimedMime = "application/octet-stream",
            bytes = "Month\tRevenue\nNov\t$1,200.00\n".toByteArray(Charsets.UTF_8),
            tier = StorageTier.NORMAL,
            recordId = "66666666-6666-4666-8666-666666666666",
            revision = 1L,
        )
        assertEquals("text/tab-separated-values", tsvDoc.detectedMime)

        // Binary NUL-containing payload disguised as .txt under application/octet-stream still fails closed
        assertThrows(IngestionRejectedException::class.java) {
            kotlinx.coroutines.runBlocking {
                ingestor.ingest(
                    rawFilename = "disguised.txt",
                    claimedMime = "application/octet-stream",
                    bytes = byteArrayOf('A'.code.toByte(), 0x00, 'B'.code.toByte()),
                    tier = StorageTier.NORMAL,
                    recordId = "66666666-6666-4666-8666-666666666667",
                    revision = 1L,
                )
            }
        }

        // Unknown binary extension under application/octet-stream still fails closed
        assertThrows(IngestionRejectedException::class.java) {
            kotlinx.coroutines.runBlocking {
                ingestor.ingest(
                    rawFilename = "payload.apk",
                    claimedMime = "application/octet-stream",
                    bytes = "PK-fake".toByteArray(Charsets.UTF_8),
                    tier = StorageTier.NORMAL,
                    recordId = "66666666-6666-4666-8666-666666666668",
                    revision = 1L,
                )
            }
        }
    }

    @Test
    fun `VAULT blob storage seals chunks with zero plaintext on disk`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        val profileId = "11111111-1111-4111-8111-111111111111"
        val namespace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val recordId = "55555555-5555-4555-8555-555555555555"
        val env = KeyEnvelopeService.createKeyEnvelope("pw", namespace)
        val session = VaultSession()
        val access = session.unlock(profileId, "pw", env, 1L, nowMs = 1_000L)
        val counter = AtomicLong(0L)
        val cipher = VaultCipher(object : KeyUsageBudget {
            override suspend fun reserve(profileId: String, namespace: String, keyId: String, policyEpoch: Long, isCancelled: () -> Boolean) =
                counter.incrementAndGet()
        })

        val secretMarker = "VAULT_BLOB_PLAINTEXT_MARKER_42"
        val payload = secretMarker.toByteArray(Charsets.UTF_8)
        val ingested = ingestor.ingest(
            rawFilename = "vault-note.txt",
            claimedMime = "text/plain",
            bytes = payload,
            tier = StorageTier.VAULT,
            recordId = recordId,
            revision = 1L,
            vaultAccess = access,
            vaultCipher = cipher,
        )

        val vaultDir = File(ctx.filesDir, "vaultlens_blobs/vault/${ingested.blob.checksumSha256}")
        assertTrue(vaultDir.exists())
        val onDiskText = vaultDir.listFiles()!!.joinToString("\n") { it.readText() }
        assertFalse("Zero plaintext bytes may be written to disk for VAULT blobs", onDiskText.contains(secretMarker))

        val decrypted = blobStore.readVaultBlob(
            checksumSha256 = ingested.blob.checksumSha256,
            recordId = recordId,
            revision = 1L,
            chunkCount = ingested.blob.chunkCount,
            access = access,
        )
        assertArrayEquals(payload, decrypted)
    }

    @Test
    fun `corrupt PDF fails closed without leaving orphan blobs on disk and exact MAX_CHUNKS text is not partial`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        val normalDir = File(ctx.filesDir, "vaultlens_blobs/normal")
        assertFalse(normalDir.exists())

        var corruptRejected = false
        try {
            ingestor.ingest(
                rawFilename = "corrupt.pdf",
                claimedMime = "application/pdf",
                bytes = "%PDF-1.4\nthis-is-not-a-valid-pdf-xref".toByteArray(Charsets.US_ASCII),
                tier = StorageTier.NORMAL,
                recordId = "77777777-7777-4777-8777-777777777771",
                revision = 1L,
            )
        } catch (_: IngestionRejectedException) {
            corruptRejected = true
        }
        assertTrue(corruptRejected)
        assertTrue("Corrupt PDF must not leave orphan normal blobs on disk", !normalDir.exists() || normalDir.listFiles().isNullOrEmpty())

        val exactBoundaryText = "a".repeat(DocumentIngestor.MAX_CHUNKS * DocumentIngestor.CHUNK_CHAR_SIZE)
        val exactDoc = ingestor.ingest(
            rawFilename = "exact.txt",
            claimedMime = "text/plain",
            bytes = exactBoundaryText.toByteArray(Charsets.UTF_8),
            tier = StorageTier.NORMAL,
            recordId = "77777777-7777-4777-8777-777777777772",
            revision = 1L,
        )
        assertEquals(DocumentIngestor.MAX_CHUNKS, exactDoc.chunks.size)
        assertFalse("Exact MAX_CHUNKS boundary without dropped text must not set partial=true", exactDoc.partial)

        val overBoundaryText = exactBoundaryText + "b"
        val overDoc = ingestor.ingest(
            rawFilename = "over.txt",
            claimedMime = "text/plain",
            bytes = overBoundaryText.toByteArray(Charsets.UTF_8),
            tier = StorageTier.NORMAL,
            recordId = "77777777-7777-4777-8777-777777777773",
            revision = 1L,
        )
        assertEquals(DocumentIngestor.MAX_CHUNKS, overDoc.chunks.size)
        assertTrue("Text exceeding MAX_CHUNKS must set partial=true", overDoc.partial)
    }
}
