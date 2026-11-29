package com.vaultlens.core.crypto

import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.parseUtcInstant
import com.vaultlens.core.contracts.requireUuid
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.time.Instant
import java.util.Base64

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
        val envelope = try {
            json.decodeFromString(
                CiphertextEnvelope.serializer(),
                sealedBytes.toString(Charsets.UTF_8),
            )
        } catch (_: SerializationException) {
            throw CryptoPolicyException("INVALID_INPUT")
        } catch (_: IllegalArgumentException) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
        val plain = VaultCipher.openEnvelope(
            dek = access.dek,
            expected = recordPointer(access, id, revision),
            envelope = envelope,
            isCancelled = { access.job.isCancelled },
        )
        return try {
            val pkg = try {
                json.decodeFromString(VaultPackage.serializer(), plain.toString(Charsets.UTF_8))
            } catch (_: SerializationException) {
                throw CryptoPolicyException("INVALID_INPUT")
            } catch (_: IllegalArgumentException) {
                throw CryptoPolicyException("INVALID_INPUT")
            }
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

/**
 * Portable encrypted representation of a single sealed Vault envelope inside an
 * [EncryptedVaultBackupArchive]. Contains zero plaintext title, tags, or body.
 */
@Serializable
data class SerializedVaultEnvelopeItem(
    val id: String,
    val revision: Long,
    val envelopeVersion: Int = 1,
    val ciphertextBase64: String,
) {
    init {
        requireUuid(id, "id")
        require(revision >= 1L) { "INVALID_INPUT" }
        require(envelopeVersion == 1) { "INVALID_INPUT" }
        require(ciphertextBase64.isNotBlank() && ciphertextBase64.length <= MAX_ITEM_B64_CHARS) { "INVALID_INPUT" }
    }

    companion object {
        const val MAX_ITEM_B64_CHARS = ((CiphertextEnvelope.MAX_CIPHERTEXT_B64_CHARS + 2048) * 4 + 2) / 3 + 16
    }
}

/**
 * Self-contained `.vaultlens.json` encrypted Vault backup archive.
 * Bundles the Vault's [KeyEnvelope] (wrapped DEK + canary, zero plaintext passphrase)
 * alongside sealed [SerializedVaultEnvelopeItem] entries so users can export, wipe or
 * switch phones, verify with their archive passphrase, and re-seal into an active session.
 */
@Serializable
data class EncryptedVaultBackupArchive(
    val formatVersion: Int = 1,
    val exportedAt: String,
    val namespace: String,
    val keyEnvelope: KeyEnvelope,
    val envelopes: List<SerializedVaultEnvelopeItem>,
) {
    init {
        require(formatVersion == 1) { "INVALID_INPUT" }
        parseUtcInstant(exportedAt)
        requireUuid(namespace, "namespace")
        require(keyEnvelope.namespace == namespace) { "INVALID_INPUT" }
        require(envelopes.size <= MAX_ARCHIVE_ENVELOPES) { "INVALID_INPUT" }
        require(envelopes.mapTo(HashSet(envelopes.size)) { it.id }.size == envelopes.size) { "INVALID_INPUT" }
    }

    companion object {
        const val MAX_ARCHIVE_ENVELOPES = 2_000
    }
}

object VaultBackupArchiveCodec {
    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }
    const val FILE_EXTENSION = ".vaultlens.json"
    const val MAX_ARCHIVE_JSON_CHARS = 64 * 1024 * 1024

    fun toSerializedItem(
        id: String,
        revision: Long,
        sealedEnvelopeBytes: ByteArray,
        envelopeVersion: Int = 1,
    ): SerializedVaultEnvelopeItem {
        val maxJsonLen = CiphertextEnvelope.MAX_CIPHERTEXT_B64_CHARS + 2048
        if (sealedEnvelopeBytes.isEmpty() || sealedEnvelopeBytes.size > maxJsonLen || envelopeVersion != 1) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
        return SerializedVaultEnvelopeItem(
            id = id,
            revision = revision,
            envelopeVersion = envelopeVersion,
            ciphertextBase64 = Base64UrlCodec.encode(sealedEnvelopeBytes),
        )
    }

    fun encodeArchive(archive: EncryptedVaultBackupArchive): String =
        json.encodeToString(archive)

    fun encodeArchive(
        namespace: String,
        keyEnvelope: KeyEnvelope,
        envelopes: List<SerializedVaultEnvelopeItem>,
        exportedAt: String = Instant.now().toString(),
    ): String = encodeArchive(
        EncryptedVaultBackupArchive(
            formatVersion = 1,
            exportedAt = exportedAt,
            namespace = namespace,
            keyEnvelope = keyEnvelope,
            envelopes = envelopes,
        )
    )

    fun encodeRawEnvelopes(
        namespace: String,
        keyEnvelope: KeyEnvelope,
        rawEnvelopes: List<Pair<Pair<String, Long>, ByteArray>>,
        exportedAt: String = Instant.now().toString(),
    ): String = encodeArchive(
        namespace = namespace,
        keyEnvelope = keyEnvelope,
        envelopes = rawEnvelopes.map { (idRev, bytes) ->
            toSerializedItem(id = idRev.first, revision = idRev.second, sealedEnvelopeBytes = bytes)
        },
        exportedAt = exportedAt,
    )

    fun decodeAndVerifyArchive(
        jsonString: String,
        passphrase: String,
        profileId: String,
    ): List<VaultPackageEntry> =
        decodeAndVerifyPackages(jsonString = jsonString, passphrase = passphrase, profileId = profileId)
            .map { it.value }

    fun decodeAndVerifyPackages(
        jsonString: String,
        passphrase: String,
        profileId: String,
    ): List<VaultPackage> {
        try {
            requireUuid(profileId, "profileId")
        } catch (_: Exception) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
        if (jsonString.length > MAX_ARCHIVE_JSON_CHARS + 16) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
        val cleaned = jsonString.removePrefix("\uFEFF").trim()
        if (cleaned.isEmpty() || cleaned.length > MAX_ARCHIVE_JSON_CHARS) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
        if (passphrase.isEmpty()) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        val archive = try {
            json.decodeFromString(EncryptedVaultBackupArchive.serializer(), cleaned)
        } catch (_: Exception) {
            throw CryptoPolicyException("INVALID_INPUT")
        }

        val readOnlyDek = KeyEnvelopeService.unlockReadOnlyKey(
            password = passphrase,
            envelope = archive.keyEnvelope,
            namespace = archive.namespace,
            keyId = archive.keyEnvelope.keyId,
        )
        return try {
            archive.envelopes.map { item ->
                val sealedBytes = decodeSerializedItemBytes(item)
                val envelope = try {
                    json.decodeFromString(
                        CiphertextEnvelope.serializer(),
                        sealedBytes.toString(Charsets.UTF_8),
                    )
                } catch (_: Exception) {
                    throw CryptoPolicyException("INVALID_INPUT")
                } finally {
                    sealedBytes.fill(0)
                }
                val expectedIdentity = EnvelopeIdentity(
                    version = 1,
                    purpose = EnvelopePurpose.RECORD,
                    namespace = archive.namespace,
                    tier = StorageTier.VAULT,
                    id = item.id,
                    revision = item.revision,
                    schemaVersion = 1,
                    keyId = archive.keyEnvelope.keyId,
                )
                val plain = VaultCipher.openEnvelope(
                    dek = readOnlyDek,
                    expected = expectedIdentity,
                    envelope = envelope,
                    isCancelled = { false },
                )
                try {
                    val pkg = try {
                        json.decodeFromString(VaultPackage.serializer(), plain.toString(Charsets.UTF_8))
                    } catch (_: Exception) {
                        throw CryptoPolicyException("INVALID_INPUT")
                    }
                    val m = pkg.value.metadata
                    if (m.id != item.id || m.revision != item.revision) {
                        throw CryptoPolicyException("POLICY_DENIED")
                    }
                    rebindPackage(pkg, profileId)
                } finally {
                    plain.fill(0)
                }
            }
        } finally {
            runCatching { readOnlyDek.key.destroy() }
        }
    }

    /**
     * Verifies and decrypts an archive with [passphrase], rebinds all entries to [access]'s
     * profileId, and re-seals every package under the active [access] session key.
     */
    suspend fun restoreArchiveIntoSession(
        cipher: VaultCipher,
        access: VaultAccessScope,
        jsonString: String,
        passphrase: String,
    ): List<Pair<VaultPackage, ByteArray>> = withContext(Dispatchers.Default) {
        val packages = decodeAndVerifyPackages(
            jsonString = jsonString,
            passphrase = passphrase,
            profileId = access.profileId,
        )
        packages.map { pkg ->
            val sealedBytes = VaultPackageCodec.sealPackage(cipher, access, pkg)
            pkg to sealedBytes
        }
    }

    fun rebindPackage(pkg: VaultPackage, targetProfileId: String): VaultPackage {
        val reboundValue = rebindEntryProfile(pkg.value, targetProfileId)
        val reboundHistory = pkg.history.map { rebindEntryProfile(it, targetProfileId) }
        return if (reboundValue === pkg.value && reboundHistory == pkg.history) {
            pkg
        } else {
            pkg.copy(value = reboundValue, history = reboundHistory)
        }
    }

    private fun rebindEntryProfile(entry: VaultPackageEntry, targetProfileId: String): VaultPackageEntry {
        if (entry.metadata.profileId == targetProfileId &&
            entry.metadata.lineage.all { it.profileId == targetProfileId }
        ) {
            return entry
        }
        val reboundLineage = entry.metadata.lineage.map { it.copy(profileId = targetProfileId) }
        return entry.copy(
            metadata = entry.metadata.copy(
                profileId = targetProfileId,
                lineage = reboundLineage,
            )
        )
    }

    private fun decodeSerializedItemBytes(item: SerializedVaultEnvelopeItem): ByteArray {
        val maxJsonLen = CiphertextEnvelope.MAX_CIPHERTEXT_B64_CHARS + 2048
        val encoded = item.ciphertextBase64
        return try {
            if (encoded.contains('+') || encoded.contains('/') || encoded.contains('=')) {
                val decoded = Base64.getDecoder().decode(encoded)
                if (decoded.isEmpty() || decoded.size > maxJsonLen) {
                    decoded.fill(0)
                    throw CryptoPolicyException("INVALID_INPUT")
                }
                decoded
            } else {
                Base64UrlCodec.decode(encoded, 1, maxJsonLen)
            }
        } catch (e: CryptoPolicyException) {
            throw e
        } catch (_: Exception) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
    }
}
