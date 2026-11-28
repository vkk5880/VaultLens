package com.vaultlens.core.crypto

import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.requireUuid
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Serializable
data class VaultAttachmentRef(
    val id: String,
    val sourceId: String,
    val revision: Long,
    val mime: String,
    val checksumSha256: String,
    val bytes: Long,
    val chunkCount: Int,
) {
    init {
        requireUuid(id, "id")
        requireUuid(sourceId, "sourceId")
        require(revision >= 1L) { "INVALID_INPUT" }
        require(mime.isNotBlank() && mime.length <= 128) { "INVALID_INPUT" }
        require(SHA256_REGEX.matches(checksumSha256)) { "INVALID_INPUT" }
        require(bytes >= 0L) { "INVALID_INPUT" }
        require(chunkCount in 1..64) { "INVALID_INPUT" }
    }

    companion object {
        private val SHA256_REGEX = Regex("""^[a-f0-9]{64}$""")
    }
}

@Serializable
data class VaultPackageEntry(
    val metadata: RecordMetadata,
    val title: String,
    val tags: List<String> = emptyList(),
    val capturedAt: String,
    val mime: String? = null,
    val hash: String? = null,
    val text: String,
    val attachmentIds: List<String> = emptyList(),
) {
    init {
        require(title.length <= 256) { "INVALID_INPUT" }
        require(tags.size <= 32 && tags.all { it.length <= 64 }) { "INVALID_INPUT" }
        require(text.length <= 131_072) { "INVALID_INPUT" }
        if (metadata.kind == RecordKind.SECRET) {
            require(
                metadata.lineage.isEmpty() &&
                    metadata.origin == RecordOrigin.CAPTURED &&
                    mime == null &&
                    hash == null &&
                    attachmentIds.isEmpty()
            ) { "INVALID_INPUT" }
        }
    }
}

@Serializable
data class DeferredCloudIntent(
    val tier: StorageTier,
    val selectedTurnIds: List<String>,
) {
    init {
        require(tier == StorageTier.VAULT) { "INVALID_INPUT" }
    }
}

@Serializable
data class VaultPackage(
    val version: Int = 1,
    val value: VaultPackageEntry,
    val history: List<VaultPackageEntry> = emptyList(),
    val attachments: List<VaultAttachmentRef> = emptyList(),
    val deferredCloudIntent: DeferredCloudIntent? = null,
) {
    init {
        require(version == 1) { "INVALID_INPUT" }
        val m = value.metadata
        require(
            m.policy.storage == StorageTier.VAULT &&
                m.policy.egress != EgressPolicy.APPROVED_CLOUD &&
                m.state == RecordState.ACTIVE
        ) { "Unsupported protected record" }
        require(history.size <= 256) { "INVALID_INPUT" }
        require(attachments.size <= 10) { "INVALID_INPUT" }
        require(history.all {
            it.metadata.id == m.id &&
                it.metadata.profileId == m.profileId &&
                it.metadata.revision < m.revision &&
                it.metadata.kind == m.kind
        }) { "Invalid protected history" }
        require(history.mapTo(HashSet()) { it.metadata.revision }.size == history.size) {
            "Duplicate history revision"
        }
        require(attachments.mapTo(HashSet()) { it.id }.size == attachments.size) { "Duplicate attachment id" }
        require(attachments.mapTo(HashSet()) { it.sourceId }.size == attachments.size) { "Duplicate attachment sourceId" }
        require(attachments.all { it.revision <= m.revision }) { "Attachment revision exceeds value" }

        when (m.kind) {
            RecordKind.DOCUMENT, RecordKind.DATASET -> {
                val allEntries = listOf(value) + history
                require(allEntries.all { entry ->
                    entry.attachmentIds.all { attId -> attachments.any { it.sourceId == attId } }
                }) { "Missing protected attachment" }
            }
            else -> require(attachments.isEmpty()) { "Unexpected protected attachment" }
        }
    }
}

object VaultPackageCodec {
    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }
    const val MAX_VAULT_BYTES_PER_PROFILE = 128L * 1024L * 1024L

    fun recordPointer(access: VaultAccessScope, id: String, revision: Long): EnvelopeIdentity =
        EnvelopeIdentity(
            version = 1,
            purpose = EnvelopePurpose.RECORD,
            namespace = access.namespace,
            tier = StorageTier.VAULT,
            id = id,
            revision = revision,
            schemaVersion = 1,
            keyId = access.keyId,
        )

    suspend fun sealPackage(
        cipher: VaultCipher,
        access: VaultAccessScope,
        pkg: VaultPackage,
    ): ByteArray {
        val m = pkg.value.metadata
        if (m.profileId != access.profileId) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        val plain = json.encodeToString(pkg).toByteArray(Charsets.UTF_8)
        return try {
            val ctx = EncryptionContext(
                profileId = access.profileId,
                policyEpoch = access.policyEpoch,
                isCancelled = { access.job.isCancelled },
            )
            val sealed = cipher.seal(ctx, access.dek, recordPointer(access, m.id, m.revision), plain)
            json.encodeToString(sealed).toByteArray(Charsets.UTF_8)
        } finally {
            plain.fill(0)
        }
    }

    fun openPackage(
        access: VaultAccessScope,
        id: String,
        revision: Long,
        sealedBytes: ByteArray,
    ): VaultPackage {
        val maxJsonLen = CiphertextEnvelope.MAX_CIPHERTEXT_B64_CHARS + 2048
        if (sealedBytes.size > maxJsonLen) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
        val envelope = json.decodeFromString(
            CiphertextEnvelope.serializer(),
            sealedBytes.toString(Charsets.UTF_8),
        )
        val plain = VaultCipher.openEnvelope(
            dek = access.dek,
            expected = recordPointer(access, id, revision),
            envelope = envelope,
            isCancelled = { access.job.isCancelled },
        )
        return try {
            val pkg = json.decodeFromString(VaultPackage.serializer(), plain.toString(Charsets.UTF_8))
            val m = pkg.value.metadata
            if (m.profileId != access.profileId || m.id != id || m.revision != revision) {
                throw CryptoPolicyException("POLICY_DENIED")
            }
            pkg
        } finally {
            plain.fill(0)
        }
    }
}
