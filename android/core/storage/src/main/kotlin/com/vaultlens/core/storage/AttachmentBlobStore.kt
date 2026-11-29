package com.vaultlens.core.storage

import android.content.Context
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.crypto.CiphertextEnvelope
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.EnvelopeIdentity
import com.vaultlens.core.crypto.EnvelopePurpose
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultCipher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
import java.io.FileNotFoundException
import java.io.RandomAccessFile
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID

data class StoredBlobResult(
    val blobId: String,
    val checksumSha256: String,
    val bytes: Long,
    val chunkCount: Int,
    val storageTier: StorageTier,
)

/**
 * Content-addressed attachment blob store strictly inside app-private `filesDir/vaultlens_blobs/`.
 * Never writes VAULT plaintext bytes to external cache or Downloads.
 * VAULT blobs are sealed chunk-by-chunk using VaultCipher (`blob-chunk` AAD) with per-(recordId, revision)
 * chunk isolation so repeated edits or shared attachments across records never overwrite each other's AAD envelopes.
 */
class AttachmentBlobStore(
    private val context: Context,
) {
    private val fileLock = Any()
    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }

    private fun rootDir(tier: StorageTier): File {
        val dir = File(context.filesDir, "vaultlens_blobs/${tier.name.lowercase()}")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    private fun stagingDir(): File {
        val dir = File(context.filesDir, "vaultlens_blobs/.staging")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    private fun vaultScopePrefix(recordId: String, revision: Long): String =
        sha256Hex("$recordId:$revision".toByteArray(Charsets.UTF_8)).take(24)

    private fun vaultRecordTagPrefix(recordId: String): String =
        sha256Hex("record:$recordId".toByteArray(Charsets.UTF_8)).take(16)

    private fun chunkFilename(recordId: String, revision: Long, index: Int): String =
        "chunk_${vaultRecordTagPrefix(recordId)}_${vaultScopePrefix(recordId, revision)}_$index.json"

    suspend fun storeNormalBlob(bytes: ByteArray): StoredBlobResult = withContext(Dispatchers.IO) {
        require(bytes.size <= MAX_IMPORT_BYTES) { "QUOTA" }
        val checksum = sha256Hex(bytes)
        synchronized(fileLock) {
            val root = rootDir(StorageTier.NORMAL)
            val file = File(root, checksum)
            require(file.canonicalPath.startsWith(root.canonicalPath)) { "POLICY_DENIED" }
            val existingValid = file.exists() &&
                file.isFile &&
                file.length() == bytes.size.toLong() &&
                runCatching { sha256Hex(file.readBytes()) == checksum }.getOrDefault(false)
            if (!existingValid) {
                writeAtomically(file, bytes)
            }
        }
        StoredBlobResult(
            blobId = UUID.nameUUIDFromBytes(checksum.toByteArray()).toString(),
            checksumSha256 = checksum,
            bytes = bytes.size.toLong(),
            chunkCount = 1,
            storageTier = StorageTier.NORMAL,
        )
    }

    fun hasNormalBlob(checksumSha256: String): Boolean {
        if (!SHA256_REGEX.matches(checksumSha256)) return false
        synchronized(fileLock) {
            val root = rootDir(StorageTier.NORMAL)
            val file = File(root, checksumSha256)
            if (!file.canonicalPath.startsWith(root.canonicalPath)) return false
            return file.exists() && file.isFile
        }
    }

    fun readNormalBlob(checksumSha256: String): ByteArray {
        require(SHA256_REGEX.matches(checksumSha256)) { "INVALID_INPUT" }
        synchronized(fileLock) {
            val root = rootDir(StorageTier.NORMAL)
            val file = File(root, checksumSha256)
            require(file.canonicalPath.startsWith(root.canonicalPath)) { "POLICY_DENIED" }
            if (!file.exists() || !file.isFile) {
                throw FileNotFoundException("BLOB_MISSING")
            }
            val data = file.readBytes()
            check(sha256Hex(data) == checksumSha256) { "CORRUPT_BLOB" }
            return data
        }
    }

    /**
     * Idempotent physical deletion for a NORMAL blob. Repeated calls return `false` cleanly.
     */
    fun deleteNormalBlob(checksumSha256: String): Boolean {
        require(SHA256_REGEX.matches(checksumSha256)) { "INVALID_INPUT" }
        synchronized(fileLock) {
            val root = rootDir(StorageTier.NORMAL)
            val file = File(root, checksumSha256)
            require(file.canonicalPath.startsWith(root.canonicalPath)) { "POLICY_DENIED" }
            if (!file.exists()) return false
            return scrubAndDeleteFile(file)
        }
    }

    suspend fun storeVaultBlob(
        bytes: ByteArray,
        recordId: String,
        revision: Long,
        access: VaultAccessScope,
        cipher: VaultCipher,
    ): StoredBlobResult = withContext(Dispatchers.IO) {
        if (access.job.isCancelled) throw CryptoPolicyException("STALE_OPERATION")
        if (bytes.size > MAX_IMPORT_BYTES) throw CryptoPolicyException("QUOTA")
        val checksum = sha256Hex(bytes)
        val manifestId = UUID.nameUUIDFromBytes("manifest:$checksum".toByteArray()).toString()
        val chunkCount = maxOf(1, (bytes.size + CHUNK_BYTES - 1) / CHUNK_BYTES)
        if (chunkCount > MAX_CHUNKS) throw CryptoPolicyException("QUOTA")

        val encodedChunks = ArrayList<ByteArray>(chunkCount)
        for (index in 0 until chunkCount) {
            if (access.job.isCancelled) throw CryptoPolicyException("STALE_OPERATION")
            val start = index * CHUNK_BYTES
            val end = minOf(bytes.size, start + CHUNK_BYTES)
            val slice = bytes.copyOfRange(start, end)
            try {
                val identity = EnvelopeIdentity(
                    version = 1,
                    purpose = EnvelopePurpose.BLOB_CHUNK,
                    namespace = access.namespace,
                    tier = StorageTier.VAULT,
                    id = recordId,
                    revision = revision,
                    schemaVersion = 1,
                    keyId = access.keyId,
                    manifestId = manifestId,
                    chunkIndex = index,
                    chunkCount = chunkCount,
                )
                val sealed = access.sealWithAccess(cipher, identity, slice)
                encodedChunks.add(json.encodeToString(sealed).toByteArray(Charsets.UTF_8))
            } finally {
                slice.fill(0)
            }
        }

        synchronized(fileLock) {
            val root = rootDir(StorageTier.VAULT)
            val dir = File(root, checksum)
            if (!dir.canonicalPath.startsWith(root.canonicalPath)) {
                throw CryptoPolicyException("POLICY_DENIED")
            }
            if (!dir.exists()) dir.mkdirs()

            val prefix = "chunk_${vaultRecordTagPrefix(recordId)}_${vaultScopePrefix(recordId, revision)}_"
            // Remove any prior chunks for this exact (recordId, revision) before writing fresh set
            dir.listFiles()?.forEach { existing ->
                if (existing.isFile && existing.name.startsWith(prefix)) {
                    scrubAndDeleteFile(existing)
                }
            }
            for (index in 0 until chunkCount) {
                val target = File(dir, chunkFilename(recordId, revision, index))
                writeAtomically(target, encodedChunks[index])
            }
        }

        StoredBlobResult(
            blobId = manifestId,
            checksumSha256 = checksum,
            bytes = bytes.size.toLong(),
            chunkCount = chunkCount,
            storageTier = StorageTier.VAULT,
        )
    }

    fun readVaultBlob(
        checksumSha256: String,
        recordId: String,
        revision: Long,
        chunkCount: Int,
        access: VaultAccessScope,
    ): ByteArray {
        require(SHA256_REGEX.matches(checksumSha256)) { "INVALID_INPUT" }
        require(chunkCount in 1..MAX_CHUNKS) { "INVALID_INPUT" }
        if (access.job.isCancelled) throw CryptoPolicyException("STALE_OPERATION")

        val manifestId = UUID.nameUUIDFromBytes("manifest:$checksumSha256".toByteArray()).toString()
        val envelopeTexts: List<String> = synchronized(fileLock) {
            val root = rootDir(StorageTier.VAULT)
            val dir = File(root, checksumSha256)
            require(dir.canonicalPath.startsWith(root.canonicalPath)) { "POLICY_DENIED" }
            if (!dir.exists() || !dir.isDirectory) {
                throw FileNotFoundException("BLOB_MISSING")
            }
            (0 until chunkCount).map { index ->
                val scopedFile = File(dir, chunkFilename(recordId, revision, index))
                val legacyFile = File(dir, "chunk_$index.json")
                val resolved = when {
                    scopedFile.exists() && scopedFile.isFile -> scopedFile
                    legacyFile.exists() && legacyFile.isFile -> legacyFile
                    else -> throw FileNotFoundException("BLOB_MISSING")
                }
                resolved.readText(Charsets.UTF_8)
            }
        }

        val parts = mutableListOf<ByteArray>()
        try {
            var total = 0
            for (index in 0 until chunkCount) {
                val envelope = json.decodeFromString(CiphertextEnvelope.serializer(), envelopeTexts[index])
                val expected = EnvelopeIdentity(
                    version = 1,
                    purpose = EnvelopePurpose.BLOB_CHUNK,
                    namespace = access.namespace,
                    tier = StorageTier.VAULT,
                    id = recordId,
                    revision = revision,
                    schemaVersion = 1,
                    keyId = access.keyId,
                    manifestId = manifestId,
                    chunkIndex = index,
                    chunkCount = chunkCount,
                )
                val plain = access.openWithAccess(expected, envelope)
                parts.add(plain)
                total += plain.size
            }
            val combined = ByteArray(total)
            var offset = 0
            for (p in parts) {
                System.arraycopy(p, 0, combined, offset, p.size)
                offset += p.size
            }
            return combined
        } finally {
            for (p in parts) {
                p.fill(0)
            }
        }
    }

    /**
     * Idempotent deletion of VAULT ciphertext chunks.
     * When [recordId] and [revision] are supplied, deletes only that revision's chunks
     * (cleaning up the checksum directory once empty); when omitted, wipes the entire checksum directory.
     */
    fun deleteVaultBlob(
        checksumSha256: String,
        recordId: String? = null,
        revision: Long? = null,
    ): Boolean {
        require(SHA256_REGEX.matches(checksumSha256)) { "INVALID_INPUT" }
        synchronized(fileLock) {
            val root = rootDir(StorageTier.VAULT)
            val dir = File(root, checksumSha256)
            require(dir.canonicalPath.startsWith(root.canonicalPath)) { "POLICY_DENIED" }
            if (!dir.exists() || !dir.isDirectory) return false

            var deletedAny = false
            val files = dir.listFiles().orEmpty()
            when {
                recordId != null && revision != null -> {
                    val scopedPrefix = "chunk_${vaultRecordTagPrefix(recordId)}_${vaultScopePrefix(recordId, revision)}_"
                    for (f in files) {
                        if (f.isFile && f.name.startsWith(scopedPrefix)) {
                            if (scrubAndDeleteFile(f)) deletedAny = true
                        }
                    }
                }
                recordId != null -> {
                    val recordPrefix = "chunk_${vaultRecordTagPrefix(recordId)}_"
                    for (f in files) {
                        if (f.isFile && f.name.startsWith(recordPrefix)) {
                            if (scrubAndDeleteFile(f)) deletedAny = true
                        }
                    }
                }
                else -> {
                    for (f in files) {
                        if (f.isFile && scrubAndDeleteFile(f)) {
                            deletedAny = true
                        }
                    }
                }
            }
            if (dir.listFiles().isNullOrEmpty()) {
                if (dir.delete()) deletedAny = true
            }
            return deletedAny
        }
    }

    /**
     * Sweeps all VAULT checksum directories and scrubs every chunk belonging to [recordId].
     */
    fun deleteAllVaultBlobsForRecord(recordId: String): Int {
        if (recordId.isBlank()) return 0
        synchronized(fileLock) {
            val root = rootDir(StorageTier.VAULT)
            val recordPrefix = "chunk_${vaultRecordTagPrefix(recordId)}_"
            var deletedCount = 0
            for (checksumDir in root.listFiles().orEmpty()) {
                if (!checksumDir.isDirectory) continue
                for (f in checksumDir.listFiles().orEmpty()) {
                    if (f.isFile && f.name.startsWith(recordPrefix)) {
                        if (scrubAndDeleteFile(f)) deletedCount++
                    }
                }
                if (checksumDir.listFiles().isNullOrEmpty()) {
                    checksumDir.delete()
                }
            }
            return deletedCount
        }
    }

    private fun writeAtomically(target: File, bytes: ByteArray) {
        val temp = File(stagingDir(), "tmp_${UUID.randomUUID()}")
        try {
            temp.writeBytes(bytes)
            try {
                Files.move(
                    temp.toPath(),
                    target.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE,
                )
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(
                    temp.toPath(),
                    target.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                )
            }
        } finally {
            if (temp.exists()) {
                temp.delete()
            }
        }
    }

    private fun scrubAndDeleteFile(file: File): Boolean {
        if (!file.exists()) return false
        runCatching {
            val targetBytes = minOf(file.length(), MAX_IMPORT_BYTES.toLong())
            if (targetBytes > 0L) {
                RandomAccessFile(file, "rw").use { raf ->
                    raf.seek(0L)
                    val zeroBuf = ByteArray(8 * 1024)
                    var remaining = targetBytes
                    while (remaining > 0L) {
                        val step = minOf(remaining, zeroBuf.size.toLong()).toInt()
                        raf.write(zeroBuf, 0, step)
                        remaining -= step.toLong()
                    }
                    raf.fd.sync()
                }
            }
        }
        return file.delete()
    }

    companion object {
        const val MAX_IMPORT_BYTES = 15 * 1024 * 1024
        const val CHUNK_BYTES = 256 * 1024
        const val MAX_CHUNKS = 64
        private val SHA256_REGEX = Regex("""^[a-f0-9]{64}$""")
    }
}
