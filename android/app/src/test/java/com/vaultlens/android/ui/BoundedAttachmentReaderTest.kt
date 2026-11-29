package com.vaultlens.android.ui

import android.net.Uri
import com.vaultlens.core.contracts.SafeErrorCode
import com.vaultlens.core.storage.AttachmentBlobStore
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class BoundedAttachmentReaderTest {

    @Test
    fun `declared size exceeding 15 MiB rejects before opening or reading stream`() = runBlocking {
        val streamOpened = AtomicBoolean(false)
        val opener = object : AttachmentStreamOpener {
            override fun queryMetadata(uri: Uri) = AttachmentMetadata(
                displayName = "../../private_tax_2025.pdf",
                declaredSizeBytes = AttachmentBlobStore.MAX_IMPORT_BYTES.toLong() + 1L,
                mimeType = "application/pdf",
            )

            override fun openInputStream(uri: Uri): InputStream? {
                streamOpened.set(true)
                return ByteArrayInputStream(byteArrayOf(1, 2, 3))
            }
        }
        val reader = BoundedAttachmentReader(opener, ioDispatcher = Dispatchers.IO)

        val outcome = reader.read(Uri.parse("content://test/oversized"))

        assertFalse("Stream must not be opened when declared size exceeds cap", streamOpened.get())
        assertTrue("Expected QuotaExceeded but was $outcome", outcome is BoundedReadOutcome.QuotaExceeded)
        val quota = outcome as BoundedReadOutcome.QuotaExceeded
        assertEquals(SafeErrorCode.QUOTA, quota.errorCode)
        assertFalse(quota.message.contains("private_tax_2025"))
        assertEquals(AttachmentIngressStage.FAILED, reader.ingressStatus.value.stage)
        assertEquals(SafeErrorCode.QUOTA, reader.ingressStatus.value.errorCode)
        assertFalse(reader.ingressStatus.value.message.contains("private_tax_2025"))
    }

    @Test
    fun `negative declared size rejects before opening or reading stream`() = runBlocking {
        val streamOpened = AtomicBoolean(false)
        val opener = object : AttachmentStreamOpener {
            override fun queryMetadata(uri: Uri) = AttachmentMetadata(
                displayName = "secret_file.txt",
                declaredSizeBytes = -5L,
                mimeType = "text/plain",
            )

            override fun openInputStream(uri: Uri): InputStream? {
                streamOpened.set(true)
                return ByteArrayInputStream(byteArrayOf(1, 2, 3))
            }
        }
        val reader = BoundedAttachmentReader(opener, ioDispatcher = Dispatchers.IO)

        val outcome = reader.read(Uri.parse("content://test/negative"))

        assertFalse("Stream must not be opened when declared size is negative", streamOpened.get())
        assertTrue(outcome is BoundedReadOutcome.InvalidInput)
        val invalid = outcome as BoundedReadOutcome.InvalidInput
        assertEquals(SafeErrorCode.INVALID_INPUT, invalid.errorCode)
        assertFalse(invalid.message.contains("secret_file"))
    }

    @Test
    fun `lying stream declaring 100 bytes but streaming 15 MiB plus 1 aborts at cap without reading remainder`() = runBlocking {
        val maxBytes = AttachmentBlobStore.MAX_IMPORT_BYTES
        val totalStreamSize = maxBytes + (5 * 1024 * 1024) // 20 MiB total if fully drained
        val bytesServed = AtomicInteger(0)
        val streamClosed = AtomicBoolean(false)

        val lyingStream = object : InputStream() {
            override fun read(): Int {
                val b = ByteArray(1)
                val n = read(b, 0, 1)
                return if (n == -1) -1 else b[0].toInt() and 0xFF
            }

            override fun read(b: ByteArray, off: Int, len: Int): Int {
                val alreadyRead = bytesServed.get()
                if (alreadyRead >= totalStreamSize) return -1
                val toGive = minOf(len, totalStreamSize - alreadyRead)
                b.fill(0x2A, off, off + toGive)
                bytesServed.addAndGet(toGive)
                return toGive
            }

            override fun close() {
                streamClosed.set(true)
            }
        }

        val opener = object : AttachmentStreamOpener {
            override fun queryMetadata(uri: Uri) = AttachmentMetadata(
                displayName = "lying_payload.bin",
                declaredSizeBytes = 100L,
                mimeType = "application/octet-stream",
            )

            override fun openInputStream(uri: Uri): InputStream = lyingStream
        }
        val reader = BoundedAttachmentReader(opener, ioDispatcher = Dispatchers.IO)

        val outcome = reader.read(Uri.parse("content://test/lying"))

        assertTrue("Expected QuotaExceeded but was $outcome", outcome is BoundedReadOutcome.QuotaExceeded)
        assertTrue("Stream must be closed after quota abort", streamClosed.get())
        assertTrue(
            "Reader must abort immediately at maxBytes + 1 without draining stream; read=${bytesServed.get()}",
            bytesServed.get() <= maxBytes + 1,
        )
        assertFalse((outcome as BoundedReadOutcome.QuotaExceeded).message.contains("lying_payload"))
    }

    @Test
    fun `stream with unknown null declared size exceeding cap aborts cleanly`() = runBlocking {
        val cap = 64 * 1024
        val bytesServed = AtomicInteger(0)
        val streamClosed = AtomicBoolean(false)

        val oversizedStream = object : InputStream() {
            override fun read(): Int = -1
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                val alreadyRead = bytesServed.get()
                if (alreadyRead >= cap * 4) return -1
                val toGive = minOf(len, cap * 4 - alreadyRead)
                b.fill(0x41, off, off + toGive)
                bytesServed.addAndGet(toGive)
                return toGive
            }

            override fun close() {
                streamClosed.set(true)
            }
        }

        val opener = object : AttachmentStreamOpener {
            override fun queryMetadata(uri: Uri) = AttachmentMetadata(
                displayName = "unknown_size.txt",
                declaredSizeBytes = null,
                mimeType = "text/plain",
            )

            override fun openInputStream(uri: Uri): InputStream = oversizedStream
        }
        val reader = BoundedAttachmentReader(opener, ioDispatcher = Dispatchers.IO)

        val outcome = reader.read(Uri.parse("content://test/unknown"), maxBytes = cap)

        assertTrue(outcome is BoundedReadOutcome.QuotaExceeded)
        assertTrue(streamClosed.get())
        assertTrue(bytesServed.get() <= cap + 1)
    }

    @Test
    fun `exact 15 MiB payload succeeds and closes stream`() = runBlocking {
        val exactBytes = ByteArray(AttachmentBlobStore.MAX_IMPORT_BYTES) { 0x5A }
        val streamClosed = AtomicBoolean(false)
        val trackedStream = object : ByteArrayInputStream(exactBytes) {
            override fun close() {
                streamClosed.set(true)
                super.close()
            }
        }
        val opener = object : AttachmentStreamOpener {
            override fun queryMetadata(uri: Uri) = AttachmentMetadata(
                displayName = "exact_15mib.bin",
                declaredSizeBytes = exactBytes.size.toLong(),
                mimeType = "application/octet-stream",
            )

            override fun openInputStream(uri: Uri): InputStream = trackedStream
        }
        val reader = BoundedAttachmentReader(opener, ioDispatcher = Dispatchers.IO)

        val outcome = reader.read(Uri.parse("content://test/exact15mib"))

        assertTrue("Expected Success but was $outcome", outcome is BoundedReadOutcome.Success)
        val success = outcome as BoundedReadOutcome.Success
        assertEquals(AttachmentBlobStore.MAX_IMPORT_BYTES, success.bytes.size)
        assertEquals("exact_15mib.bin", success.displayName)
        assertTrue(streamClosed.get())
        assertEquals(AttachmentIngressStage.READY, reader.ingressStatus.value.stage)
    }

    @Test
    fun `mid-read coroutine cancellation closes underlying InputStream promptly`() = runBlocking {
        val firstChunkReadLatch = CountDownLatch(1)
        val releaseReadLatch = CountDownLatch(1)
        val streamClosed = AtomicBoolean(false)
        val chunkCount = AtomicInteger(0)

        val blockingStream = object : InputStream() {
            override fun read(): Int = -1
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                val n = chunkCount.incrementAndGet()
                if (n == 1) {
                    b.fill(0x11, off, off + minOf(len, 1024))
                    firstChunkReadLatch.countDown()
                    return minOf(len, 1024)
                }
                releaseReadLatch.await(5, TimeUnit.SECONDS)
                if (streamClosed.get()) throw IOException("Stream closed")
                return -1
            }

            override fun close() {
                streamClosed.set(true)
                releaseReadLatch.countDown()
            }
        }

        val opener = object : AttachmentStreamOpener {
            override fun queryMetadata(uri: Uri) = AttachmentMetadata(
                displayName = "slow_stream.pdf",
                declaredSizeBytes = null,
                mimeType = "application/pdf",
            )

            override fun openInputStream(uri: Uri): InputStream = blockingStream
        }
        val reader = BoundedAttachmentReader(opener, ioDispatcher = Dispatchers.IO)

        var outcome: BoundedReadOutcome? = null
        val job = launch(Dispatchers.Default) {
            outcome = reader.read(Uri.parse("content://test/slow"))
        }

        assertTrue("First chunk should be read", firstChunkReadLatch.await(3, TimeUnit.SECONDS))
        job.cancel()
        job.join()

        assertTrue("InputStream must be closed promptly on cancellation", streamClosed.get())
        assertTrue("Expected Cancelled outcome when cancelled mid-read, was $outcome", outcome is BoundedReadOutcome.Cancelled)
        assertFalse((outcome as BoundedReadOutcome.Cancelled).message.contains("slow_stream"))
    }

    @Test
    fun `unsafe display name with path traversal is sanitized and errors never leak filenames`() = runBlocking {
        val opener = object : AttachmentStreamOpener {
            override fun queryMetadata(uri: Uri) = AttachmentMetadata(
                displayName = "../../vault/secret\u0000doc.txt",
                declaredSizeBytes = 5L,
                mimeType = "text/plain",
            )

            override fun openInputStream(uri: Uri): InputStream = ByteArrayInputStream("hello".toByteArray())
        }
        val reader = BoundedAttachmentReader(opener, ioDispatcher = Dispatchers.IO)

        val successOutcome = reader.read(Uri.parse("content://test/traversal"))
        assertTrue(successOutcome is BoundedReadOutcome.Success)
        val safeName = (successOutcome as BoundedReadOutcome.Success).displayName
        assertFalse(safeName.contains(".."))
        assertFalse(safeName.contains('/'))
        assertFalse(safeName.contains('\\'))
        assertFalse(safeName.contains('\u0000'))
        assertFalse(reader.ingressStatus.value.message.contains("secret"))

        val ioErrorOpener = object : AttachmentStreamOpener {
            override fun queryMetadata(uri: Uri) = AttachmentMetadata(
                displayName = "private_salary_ledger.csv",
                declaredSizeBytes = 128L,
                mimeType = "text/csv",
            )

            override fun openInputStream(uri: Uri): InputStream = object : InputStream() {
                override fun read(): Int = throw IOException("Disk read failed for private_salary_ledger.csv")
                override fun read(b: ByteArray, off: Int, len: Int): Int =
                    throw IOException("Disk read failed for private_salary_ledger.csv")
            }
        }
        val errorReader = BoundedAttachmentReader(ioErrorOpener, ioDispatcher = Dispatchers.IO)
        val errOutcome = errorReader.read(Uri.parse("content://test/ioerr"))
        assertTrue(errOutcome is BoundedReadOutcome.IoFailure)
        val ioFailure = errOutcome as BoundedReadOutcome.IoFailure
        assertEquals(SafeErrorCode.STORAGE_UNAVAILABLE, ioFailure.errorCode)
        assertFalse(ioFailure.message.contains("private_salary_ledger"))
        assertFalse(errorReader.ingressStatus.value.message.contains("private_salary_ledger"))
    }

    @Test
    fun `image bounds decode runs off calling thread and enforces dimension caps`() = runBlocking {
        val callerThread = Thread.currentThread()
        var decoderThread: Thread? = null
        val opener = object : AttachmentStreamOpener {
            override fun queryMetadata(uri: Uri) = AttachmentMetadata(
                displayName = "receipt_photo.png",
                declaredSizeBytes = 16L,
                mimeType = "image/png",
            )

            override fun openInputStream(uri: Uri): InputStream =
                ByteArrayInputStream(byteArrayOf(1, 2, 3, 4))
        }
        val validReader = BoundedAttachmentReader(
            streamOpener = opener,
            imageBoundsDecoder = ImageBoundsDecoder {
                decoderThread = Thread.currentThread()
                ImageBounds(width = 800, height = 600)
            },
            ioDispatcher = Dispatchers.IO,
        )

        val ok = validReader.read(
            uri = Uri.parse("content://test/photo"),
            decodeImageBounds = true,
        )
        assertTrue(ok is BoundedReadOutcome.Success)
        val success = ok as BoundedReadOutcome.Success
        assertEquals(800, success.imageWidth)
        assertEquals(600, success.imageHeight)
        assertTrue(
            "ImageBoundsDecoder must execute off caller main thread",
            decoderThread != null && decoderThread !== callerThread,
        )

        val oversizedImageReader = BoundedAttachmentReader(
            streamOpener = opener,
            imageBoundsDecoder = ImageBoundsDecoder { ImageBounds(width = 5000, height = 5000) },
            ioDispatcher = Dispatchers.IO,
        )
        val rejected = oversizedImageReader.read(
            uri = Uri.parse("content://test/bomb"),
            decodeImageBounds = true,
        )
        assertTrue(rejected is BoundedReadOutcome.QuotaExceeded)
        assertEquals(AttachmentIngressStage.FAILED, oversizedImageReader.ingressStatus.value.stage)
    }

    @Test
    fun `document indexing stage transitions cleanly to Ready without echoing filename`() = runBlocking {
        val opener = object : AttachmentStreamOpener {
            override fun queryMetadata(uri: Uri) = AttachmentMetadata(
                displayName = "confidential_contract.pdf",
                declaredSizeBytes = 5L,
                mimeType = "application/pdf",
            )

            override fun openInputStream(uri: Uri): InputStream =
                ByteArrayInputStream("hello".toByteArray())
        }
        val reader = BoundedAttachmentReader(opener, ioDispatcher = Dispatchers.IO)

        val outcome = reader.read(
            uri = Uri.parse("content://test/doc"),
            markIndexingOnSuccess = true,
        )
        assertTrue(outcome is BoundedReadOutcome.Success)
        assertEquals(AttachmentIngressStage.INDEXING, reader.ingressStatus.value.stage)
        assertFalse(reader.ingressStatus.value.message.contains("confidential_contract"))

        reader.markReady()
        assertEquals(AttachmentIngressStage.READY, reader.ingressStatus.value.stage)
        assertFalse(reader.ingressStatus.value.message.contains("confidential_contract"))
    }
}
