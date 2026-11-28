package com.vaultlens.core.storage

import android.content.Context
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.EncryptionContext
import com.vaultlens.core.crypto.EnvelopeIdentity
import com.vaultlens.core.crypto.EnvelopePurpose
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.CiphertextEnvelope
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.io.File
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
 * VAULT blobs are sealed chunk-by-chunk using VaultCipher (`blob-chunk` AAD).
 */
class AttachmentBlobStore(
    private val context: Context,
) {
    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }

    private fun rootDir(tier: StorageTier): File {
        val dir = File(context.filesDir, "vaultlens_blobs/${tier.name.lowercase()}")
        if (!dir.exists()) dir.mkdirs()
        return dir
    }

    fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return digest.joinToString("") { "%02x".format(it) }
    }

    suspend fun storeNormalBlob(bytes: ByteArray): StoredBlobResult {
        require(bytes.size <= MAX_IMPORT_BYTES) { "QUOTA" }
        val checksum = sha256Hex(bytes)
        val file = File(rootDir(StorageTier.NORMAL), checksum)
        if (!file.exists()) {
            file.writeBytes(bytes)
        }
        return StoredBlobResult(
            blobId = UUID.nameUUIDFromBytes(checksum.toByteArray()).toString(),
            checksumSha256 = checksum,
            bytes = bytes.size.toLong(),
            chunkCount = 1,
            storageTier = StorageTier.NORMAL,
        )
    }

    fun readNormalBlob(checksumSha256: String): ByteArray {
        require(SHA256_REGEX.matches(checksumSha256)) { "INVALID_INPUT" }
        val file = File(rootDir(StorageTier.NORMAL), checksumSha256)
        require(file.canonicalPath.startsWith(rootDir(StorageTier.NORMAL).canonicalPath)) { "POLICY_DENIED" }
        return file.readBytes()
    }

    suspend fun storeVaultBlob(
        bytes: ByteArray,
        recordId: String,
        revision: Long,
        access: VaultAccessScope,
        cipher: VaultCipher,
    ): StoredBlobResult {
        if (bytes.size > MAX_IMPORT_BYTES) throw CryptoPolicyException("QUOTA")
        val checksum = sha256Hex(bytes)
        val manifestId = UUID.nameUUIDFromBytes("manifest:$checksum".toByteArray()).toString()
        val chunkCount = maxOf(1, (bytes.size + CHUNK_BYTES - 1) / CHUNK_BYTES)
        if (chunkCount > MAX_CHUNKS) throw CryptoPolicyException("QUOTA")

        val dir = File(rootDir(StorageTier.VAULT), checksum)
        if (!dir.exists()) dir.mkdirs()

        val ctx = EncryptionContext(
            profileId = access.profileId,
            policyEpoch = access.policyEpoch,
            isCancelled = { access.job.isCancelled },
        )
        for (index in 0 until chunkCount) {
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
                File(dir, "chunk_$index.json").writeText(json.encodeToString(sealed))
            } finally {
                slice.fill(0)
            }
        }
        return StoredBlobResult(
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
        val manifestId = UUID.nameUUIDFromBytes("manifest:$checksumSha256".toByteArray()).toString()
        val dir = File(rootDir(StorageTier.VAULT), checksumSha256)
        require(dir.canonicalPath.startsWith(rootDir(StorageTier.VAULT).canonicalPath)) { "POLICY_DENIED" }

        val parts = mutableListOf<ByteArray>()
        var total = 0
        for (index in 0 until chunkCount) {
            val file = File(dir, "chunk_$index.json")
            val envelope = json.decodeFromString(CiphertextEnvelope.serializer(), file.readText())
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
            p.fill(0)
        }
        return combined
    }

    companion object {
        const val MAX_IMPORT_BYTES = 15 * 1024 * 1024
        const val CHUNK_BYTES = 256 * 1024
        const val MAX_CHUNKS = 64
        private val SHA256_REGEX = Regex("""^[a-f0-9]{64}$""")
    }
}
