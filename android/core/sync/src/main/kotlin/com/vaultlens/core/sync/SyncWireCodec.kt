package com.vaultlens.core.sync

import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.requireUuid
import com.vaultlens.core.crypto.Base64UrlCodec
import com.vaultlens.core.crypto.CiphertextEnvelope
import com.vaultlens.core.crypto.EnvelopeIdentity
import com.vaultlens.core.crypto.EnvelopePurpose
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.security.MessageDigest
import java.util.Base64

@Serializable
data class SyncHeader(
    val version: Int = 1,
    val operationId: String,
    val uid: String,
    val namespace: String,
    val tier: StorageTier,
    val deviceId: String,
    val generation: Long,
    val policyEpoch: Long,
    val recordId: String,
    val localRevision: Long,
    val baseRevision: String? = null,
    val targetRevision: String,
    val tombstone: Boolean,
) {
    init {
        require(version == 1) { "INVALID_INPUT" }
        requireUuid(operationId, "operationId")
        require(UID_REGEX.matches(uid)) { "INVALID_INPUT" }
        requireUuid(namespace, "namespace")
        requireUuid(deviceId, "deviceId")
        require(generation >= 1L) { "INVALID_INPUT" }
        require(policyEpoch >= 0L) { "INVALID_INPUT" }
        requireUuid(recordId, "recordId")
        require(localRevision >= 1L) { "INVALID_INPUT" }
        if (baseRevision != null) requireUuid(baseRevision, "baseRevision")
        requireUuid(targetRevision, "targetRevision")
        require(targetRevision != baseRevision) { "Invalid sync revision target" }
    }

    companion object {
        private val UID_REGEX = Regex("""^[A-Za-z0-9_-]{1,128}$""")
    }
}

@Serializable
data class SyncOperation(
    val version: Int = 1,
    val operationId: String,
    val uid: String,
    val namespace: String,
    val tier: StorageTier,
    val deviceId: String,
    val generation: Long,
    val policyEpoch: Long,
    val recordId: String,
    val localRevision: Long,
    val baseRevision: String? = null,
    val targetRevision: String,
    val tombstone: Boolean,
    val sealed: CiphertextEnvelope,
) {
    init {
        val header = toHeader()
        val s = sealed.identity
        require(
            s.purpose == EnvelopePurpose.SYNC &&
                s.namespace == header.namespace &&
                s.tier == header.tier &&
                s.id == header.recordId &&
                s.revision == header.localRevision
        ) { "Invalid sync binding" }
    }

    fun toHeader(): SyncHeader = SyncHeader(
        version = version,
        operationId = operationId,
        uid = uid,
        namespace = namespace,
        tier = tier,
        deviceId = deviceId,
        generation = generation,
        policyEpoch = policyEpoch,
        recordId = recordId,
        localRevision = localRevision,
        baseRevision = baseRevision,
        targetRevision = targetRevision,
        tombstone = tombstone,
    )
}

/**
 * Byte-for-byte compatible wire codec matching Web `/src/core/sync/sync-envelope.ts`.
 * Explicitly serializes fields in exact TypeScript insertion order so `operationDigest`
 * computes the identical 64-char hex SHA-256 across Web and Android.
 */
object SyncWireCodec {
    const val MAX_PLAINTEXT_BYTES = 90 * 1024
    const val MAX_SYNC_WIRE_BYTES = 128 * 1024
    const val MAX_BROKER_ENVELOPE_CHARS = 180_000

    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }
    private val stdB64Encoder = Base64.getEncoder()
    private val stdB64Decoder = Base64.getDecoder()
    private val B64_STD_REGEX = Regex("""^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$""")

    fun canonicalOperation(op: SyncOperation): String {
        // Validate strict IV and ciphertext lengths
        Base64UrlCodec.decode(op.sealed.iv, 12, 12)
        Base64UrlCodec.decode(op.sealed.ciphertext, 16, MAX_SYNC_WIRE_BYTES)

        val s = op.sealed
        val id = s.identity
        val tierStr = when (op.tier) {
            StorageTier.NORMAL -> "NORMAL"
            StorageTier.VAULT -> "VAULT"
        }
        val idTierStr = when (id.tier) {
            StorageTier.NORMAL -> "NORMAL"
            StorageTier.VAULT -> "VAULT"
        }
        val baseRevJson = op.baseRevision?.let { "\"$it\"" } ?: "null"
        val manifestJson = id.manifestId?.let { "\"$it\"" } ?: "null"
        val chunkIdxJson = id.chunkIndex?.toString() ?: "null"
        val chunkCntJson = id.chunkCount?.toString() ?: "null"

        val identityJson =
            """{"version":${id.version},"purpose":"sync","namespace":"${id.namespace}","tier":"$idTierStr","id":"${id.id}","revision":${id.revision},"schemaVersion":${id.schemaVersion},"keyId":"${id.keyId}","manifestId":$manifestJson,"chunkIndex":$chunkIdxJson,"chunkCount":$chunkCntJson}"""
        val sealedJson =
            """{"identity":$identityJson,"iv":"${s.iv}","ciphertext":"${s.ciphertext}"}"""
        val wire =
            """{"version":${op.version},"operationId":"${op.operationId}","uid":"${op.uid}","namespace":"${op.namespace}","tier":"$tierStr","deviceId":"${op.deviceId}","generation":${op.generation},"policyEpoch":${op.policyEpoch},"recordId":"${op.recordId}","localRevision":${op.localRevision},"baseRevision":$baseRevJson,"targetRevision":"${op.targetRevision}","tombstone":${op.tombstone},"sealed":$sealedJson}"""

        val byteLen = wire.toByteArray(Charsets.UTF_8).size
        if (byteLen > MAX_SYNC_WIRE_BYTES) {
            throw IllegalStateException("QUOTA")
        }
        return wire
    }

    fun parseOperation(wire: String): SyncOperation {
        if (wire.toByteArray(Charsets.UTF_8).size > MAX_SYNC_WIRE_BYTES) {
            throw IllegalStateException("QUOTA")
        }
        val parsed = json.decodeFromString(SyncOperation.serializer(), wire)
        require(canonicalOperation(parsed) == wire) { "INVALID_INPUT" }
        return parsed
    }

    fun operationDigest(wire: String): String {
        val op = parseOperation(wire)
        val zeroEpochWire = canonicalOperation(op.copy(policyEpoch = 0L))
        val hash = MessageDigest.getInstance("SHA-256").digest(zeroEpochWire.toByteArray(Charsets.UTF_8))
        return hash.joinToString("") { "%02x".format(it) }
    }

    fun brokerEnvelope(wire: String): String {
        parseOperation(wire)
        val encoded = stdB64Encoder.encodeToString(wire.toByteArray(Charsets.UTF_8))
        require(encoded.length <= MAX_BROKER_ENVELOPE_CHARS) { "QUOTA" }
        return encoded
    }

    fun parseBrokerEnvelope(value: String): SyncOperation {
        require(value.length <= MAX_BROKER_ENVELOPE_CHARS && B64_STD_REGEX.matches(value)) { "INVALID_INPUT" }
        val bytes = stdB64Decoder.decode(value)
        require(bytes.size in 1..MAX_SYNC_WIRE_BYTES) { "INVALID_INPUT" }
        val wire = bytes.toString(Charsets.UTF_8)
        require(brokerEnvelope(wire) == value) { "INVALID_INPUT" }
        return parseOperation(wire)
    }

    /**
     * Reconstructs canonical SyncOperation wire JSON from split Firestore record fields
     * (matching Web `remoteOperation` in `remote-transaction.ts`) and verifies the digest
     * when provided.
     */
    fun reconstructFromRemoteFields(
        uid: String,
        recordId: String,
        namespace: String,
        tier: StorageTier,
        revision: String,
        operationId: String,
        deviceId: String,
        generation: Long,
        keyId: String,
        localRevision: Long,
        baseRevision: String?,
        tombstone: Boolean,
        iv: String,
        ciphertext: String,
        expectedDigestHex: String? = null,
    ): String {
        val op = SyncOperation(
            version = 1,
            operationId = operationId,
            uid = uid,
            namespace = namespace,
            tier = tier,
            deviceId = deviceId,
            generation = generation,
            policyEpoch = 0L,
            recordId = recordId,
            localRevision = localRevision,
            baseRevision = baseRevision,
            targetRevision = revision,
            tombstone = tombstone,
            sealed = CiphertextEnvelope(
                identity = EnvelopeIdentity(
                    version = 1,
                    purpose = EnvelopePurpose.SYNC,
                    namespace = namespace,
                    tier = tier,
                    id = recordId,
                    revision = localRevision,
                    schemaVersion = 1,
                    keyId = keyId,
                ),
                iv = iv,
                ciphertext = ciphertext,
            ),
        )
        val wire = canonicalOperation(op)
        if (expectedDigestHex != null && operationDigest(wire) != expectedDigestHex) {
            throw IllegalStateException("CONFLICT")
        }
        return wire
    }
}
