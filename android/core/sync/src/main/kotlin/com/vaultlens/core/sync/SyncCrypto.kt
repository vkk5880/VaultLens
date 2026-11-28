package com.vaultlens.core.sync

import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.crypto.Base64UrlCodec
import com.vaultlens.core.crypto.CiphertextEnvelope
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.EnvelopeAad
import com.vaultlens.core.crypto.EnvelopeIdentity
import com.vaultlens.core.crypto.EnvelopePurpose
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.crypto.VaultDek
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

data class SyncEncryptionAccess(
    val profileId: String,
    val keyId: String,
    val namespace: String,
    val policyEpoch: Long,
    val dek: VaultDek,
    val isCurrent: () -> Boolean,
)

data class SyncRecordPayloadInput(
    val metadata: RecordMetadata,
    val title: String,
    val mime: String? = null,
    val hash: String? = null,
    val canonicalRecordJson: String,
)

data class PreparedSyncOperation(
    val wire: String,
    val operation: SyncOperation,
    val digestHex: String,
    val supersedes: String? = null,
)

object SyncCrypto {
    private const val IV_BYTES = 12
    private const val GCM_TAG_BITS = 128
    private val random = SecureRandom()

    fun pointerIdentity(header: SyncHeader, keyId: String): EnvelopeIdentity =
        EnvelopeIdentity(
            version = 1,
            purpose = EnvelopePurpose.SYNC,
            namespace = header.namespace,
            tier = header.tier,
            id = header.recordId,
            revision = header.localRevision,
            schemaVersion = 1,
            keyId = keyId,
        )

    fun syncAad(header: SyncHeader, keyId: String): ByteArray {
        val base = EnvelopeAad.authenticatedData(pointerIdentity(header, keyId)).toString(Charsets.UTF_8)
        val escapedBase = base.replace("\\", "\\\\").replace("\"", "\\\"")
        val baseRevJson = header.baseRevision?.let { "\"$it\"" } ?: "null"
        val jsonArray =
            """["$escapedBase","${header.uid}","${header.operationId}","${header.deviceId}",${header.generation},$baseRevJson,"${header.targetRevision}",${header.tombstone}]"""
        return jsonArray.toByteArray(Charsets.UTF_8)
    }

    suspend fun prepareNormalSync(
        budget: KeyUsageBudget,
        access: SyncEncryptionAccess,
        header: SyncHeader,
        record: SyncRecordPayloadInput,
        supersedes: String? = null,
    ): PreparedSyncOperation = prepareRecordSync(budget, access, header, record, StorageTier.NORMAL, supersedes)

    suspend fun prepareVaultSync(
        budget: KeyUsageBudget,
        access: SyncEncryptionAccess,
        header: SyncHeader,
        record: SyncRecordPayloadInput,
        supersedes: String? = null,
    ): PreparedSyncOperation = prepareRecordSync(budget, access, header, record, StorageTier.VAULT, supersedes)

    private suspend fun prepareRecordSync(
        budget: KeyUsageBudget,
        access: SyncEncryptionAccess,
        header: SyncHeader,
        record: SyncRecordPayloadInput,
        expectedTier: StorageTier,
        supersedes: String?,
    ): PreparedSyncOperation {
        val m = record.metadata
        if (!access.dek.canEncrypt ||
            !access.isCurrent() ||
            header.tier != expectedTier ||
            m.policy.storage != expectedTier ||
            header.tombstone ||
            header.namespace != access.namespace ||
            header.policyEpoch != access.policyEpoch + 1L ||
            m.profileId != access.profileId ||
            m.id != header.recordId ||
            m.revision != header.localRevision ||
            m.state != RecordState.ACTIVE ||
            m.policy.egress == EgressPolicy.NEVER ||
            m.policy.sync != SyncPolicy.CIPHERTEXT_OPT_IN ||
            m.lineage.isNotEmpty() ||
            m.origin != RecordOrigin.CAPTURED ||
            m.kind !in setOf(RecordKind.NOTE, RecordKind.CHAT) ||
            record.mime != null ||
            record.hash != null
        ) {
            throw CryptoPolicyException("POLICY_DENIED")
        }

        val bytes = record.canonicalRecordJson.toByteArray(Charsets.UTF_8)
        try {
            if (bytes.size > SyncWireCodec.MAX_PLAINTEXT_BYTES) {
                throw CryptoPolicyException("QUOTA")
            }
            budget.reserve(
                profileId = access.profileId,
                namespace = access.namespace,
                keyId = access.keyId,
                policyEpoch = access.policyEpoch,
                isCancelled = { !access.isCurrent() },
            )
            if (!access.isCurrent()) {
                throw CryptoPolicyException("STALE_OPERATION")
            }
            val iv = ByteArray(IV_BYTES)
            random.nextBytes(iv)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, access.dek.key, GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.updateAAD(syncAad(header, access.keyId))
            val encrypted = cipher.doFinal(bytes)
            if (!access.isCurrent()) {
                throw CryptoPolicyException("STALE_OPERATION")
            }
            val op = SyncOperation(
                version = header.version,
                operationId = header.operationId,
                uid = header.uid,
                namespace = header.namespace,
                tier = header.tier,
                deviceId = header.deviceId,
                generation = header.generation,
                policyEpoch = header.policyEpoch,
                recordId = header.recordId,
                localRevision = header.localRevision,
                baseRevision = header.baseRevision,
                targetRevision = header.targetRevision,
                tombstone = header.tombstone,
                sealed = CiphertextEnvelope(
                    identity = pointerIdentity(header, access.keyId),
                    iv = Base64UrlCodec.encode(iv),
                    ciphertext = Base64UrlCodec.encode(encrypted),
                ),
            )
            val wire = SyncWireCodec.canonicalOperation(op)
            return PreparedSyncOperation(
                wire = wire,
                operation = op,
                digestHex = SyncWireCodec.operationDigest(wire),
                supersedes = supersedes,
            )
        } finally {
            bytes.fill(0)
        }
    }

    fun openSyncOperation(
        dek: VaultDek,
        expectedHeader: SyncHeader,
        expectedKeyId: String,
        wire: String,
        isCancelled: () -> Boolean,
    ): ByteArray {
        val op = SyncWireCodec.parseOperation(wire)
        if (op.toHeader() != expectedHeader || op.sealed.identity.keyId != expectedKeyId || isCancelled()) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        return try {
            val iv = Base64UrlCodec.decode(op.sealed.iv, IV_BYTES, IV_BYTES)
            val ct = Base64UrlCodec.decode(op.sealed.ciphertext, 16, SyncWireCodec.MAX_SYNC_WIRE_BYTES)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, dek.key, GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.updateAAD(syncAad(expectedHeader, expectedKeyId))
            val plain = cipher.doFinal(ct)
            if (isCancelled()) {
                plain.fill(0)
                throw CryptoPolicyException("STALE_OPERATION")
            }
            plain
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
    }
}
