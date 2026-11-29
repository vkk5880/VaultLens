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
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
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

data class UnsealedSyncRecord(
    val recordId: String,
    val targetRevision: String,
    val localRevision: Long,
    val baseRevision: String?,
    val tombstone: Boolean,
    val tier: StorageTier,
    val kind: RecordKind,
    val title: String,
    val body: String,
    val canonicalJson: String,
    val operation: SyncOperation,
)

object SyncCrypto {
    private const val IV_BYTES = 12
    private const val GCM_TAG_BITS = 128
    private val random = SecureRandom()
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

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

    /**
     * Builds a deterministic, Web-compatible `NormalRecord` JSON payload suitable for
     * sealing inside a [SyncOperation].
     */
    fun buildCanonicalNormalRecordJson(
        metadata: RecordMetadata,
        title: String,
        body: String,
        tags: List<String> = emptyList(),
        capturedAt: String = metadata.createdAt,
    ): String {
        val kindSerial = metadata.kind.name.lowercase()
        val stateSerial = metadata.state.name.lowercase()
        val originSerial = metadata.origin.name.lowercase()

        val obj = buildJsonObject {
            put(
                "metadata",
                buildJsonObject {
                    put("schemaVersion", metadata.schemaVersion)
                    put("id", metadata.id)
                    put("profileId", metadata.profileId)
                    put("revision", metadata.revision)
                    put("kind", kindSerial)
                    put(
                        "policy",
                        buildJsonObject {
                            put("storage", metadata.policy.storage.name)
                            put("egress", metadata.policy.egress.name)
                            put("sync", metadata.policy.sync.name)
                            put("version", metadata.policy.version)
                        },
                    )
                    put("createdAt", metadata.createdAt)
                    put("updatedAt", metadata.updatedAt)
                    put("state", stateSerial)
                    put("lineage", JsonArray(emptyList()))
                    put("origin", originSerial)
                },
            )
            put(
                "payload",
                buildJsonObject {
                    put("title", title)
                    put(
                        "tags",
                        buildJsonArray {
                            for (tag in tags) add(JsonPrimitive(tag))
                        },
                    )
                    put("capturedAt", capturedAt)
                    put("mime", JsonNull)
                    put("hash", JsonNull)
                    put(
                        "fields",
                        when (metadata.kind) {
                            RecordKind.CHAT -> buildJsonObject {
                                put("text", body)
                                put("turns", JsonArray(emptyList()))
                            }
                            else -> buildJsonObject {
                                put("text", body)
                            }
                        },
                    )
                },
            )
        }
        return json.encodeToString(JsonObject.serializer(), obj)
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

    suspend fun prepareNormalTombstone(
        budget: KeyUsageBudget,
        access: SyncEncryptionAccess,
        header: SyncHeader,
        supersedes: String? = null,
    ): PreparedSyncOperation = prepareTombstoneSync(budget, access, header, StorageTier.NORMAL, supersedes)

    suspend fun prepareTombstoneSync(
        budget: KeyUsageBudget,
        access: SyncEncryptionAccess,
        header: SyncHeader,
        expectedTier: StorageTier = StorageTier.NORMAL,
        supersedes: String? = null,
    ): PreparedSyncOperation {
        if (!access.dek.canEncrypt ||
            !access.isCurrent() ||
            header.tier != expectedTier ||
            !header.tombstone ||
            header.namespace != access.namespace ||
            header.policyEpoch != access.policyEpoch + 1L
        ) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        val tombstoneJson = buildJsonObject {
            put(
                "metadata",
                buildJsonObject {
                    put("id", header.recordId)
                    put("profileId", access.profileId)
                    put("revision", header.localRevision)
                    put("state", "deleted")
                },
            )
            put("tombstone", true)
        }
        val plain = json.encodeToString(JsonObject.serializer(), tombstoneJson).toByteArray(Charsets.UTF_8)
        return sealWithBudget(budget, access, header, plain, supersedes)
    }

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
        return sealWithBudget(budget, access, header, bytes, supersedes)
    }

    private suspend fun sealWithBudget(
        budget: KeyUsageBudget,
        access: SyncEncryptionAccess,
        header: SyncHeader,
        bytes: ByteArray,
        supersedes: String?,
    ): PreparedSyncOperation {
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
        } catch (e: CryptoPolicyException) {
            throw e
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
    }

    /**
     * Fail-closed verification & decryption of a pulled [RemoteRecordSnapshot] into
     * verified plaintext metadata and content.
     */
    fun unsealRemoteRecord(
        dek: VaultDek,
        snapshot: RemoteRecordSnapshot,
        expectedUid: String,
        expectedNamespace: String,
        expectedKeyId: String,
        isCancelled: () -> Boolean = { false },
    ): UnsealedSyncRecord {
        val wire = snapshot.wire ?: throw CryptoPolicyException("INVALID_INPUT")
        val op = runCatching { SyncWireCodec.parseOperation(wire) }
            .getOrElse { throw CryptoPolicyException("INVALID_INPUT") }
        if (op.uid != expectedUid ||
            op.namespace != expectedNamespace ||
            op.sealed.identity.keyId != expectedKeyId ||
            op.recordId != snapshot.recordId ||
            op.targetRevision != snapshot.revision ||
            op.tombstone != snapshot.tombstone ||
            isCancelled()
        ) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        if (snapshot.digestHex != null && SyncWireCodec.operationDigest(wire) != snapshot.digestHex) {
            throw CryptoPolicyException("POLICY_DENIED")
        }

        val plainBytes = openSyncOperation(dek, op.toHeader(), expectedKeyId, wire, isCancelled)
        val canonicalJson = try {
            plainBytes.toString(Charsets.UTF_8)
        } finally {
            plainBytes.fill(0)
        }

        val root = runCatching { json.parseToJsonElement(canonicalJson).jsonObject }.getOrNull()
        val metaObj = root?.get("metadata") as? JsonObject
        val payloadObj = root?.get("payload") as? JsonObject
        val fieldsObj = payloadObj?.get("fields") as? JsonObject

        val metaId = (metaObj?.get("id") as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (metaId != null && metaId != op.recordId) {
            throw CryptoPolicyException("POLICY_DENIED")
        }

        val kindRaw = (metaObj?.get("kind") as? JsonPrimitive)?.takeIf { it.isString }?.content
        val kind = RecordKind.entries.firstOrNull {
            it.name.equals(kindRaw, ignoreCase = true)
        } ?: RecordKind.NOTE

        val title = (payloadObj?.get("title") as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: (root?.get("title") as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: ""

        val body = if (op.tombstone) {
            ""
        } else {
            (fieldsObj?.get("text") as? JsonPrimitive)?.takeIf { it.isString }?.content
                ?: (payloadObj?.get("text") as? JsonPrimitive)?.takeIf { it.isString }?.content
                ?: (root?.get("text") as? JsonPrimitive)?.takeIf { it.isString }?.content
                ?: (root?.get("body") as? JsonPrimitive)?.takeIf { it.isString }?.content
                ?: canonicalJson
        }

        return UnsealedSyncRecord(
            recordId = op.recordId,
            targetRevision = op.targetRevision,
            localRevision = op.localRevision,
            baseRevision = op.baseRevision,
            tombstone = op.tombstone,
            tier = op.tier,
            kind = kind,
            title = title,
            body = body,
            canonicalJson = canonicalJson,
            operation = op,
        )
    }
}
