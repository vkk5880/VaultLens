package com.vaultlens.core.crypto

import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.requireUuid
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable

@Serializable
enum class EnvelopePurpose {
    @SerialName("record") RECORD,
    @SerialName("blob-manifest") BLOB_MANIFEST,
    @SerialName("blob-chunk") BLOB_CHUNK,
    @SerialName("backup") BACKUP,
    @SerialName("sync") SYNC,
}

@Serializable
data class EnvelopeIdentity(
    val version: Int = 1,
    val purpose: EnvelopePurpose,
    val namespace: String,
    val tier: StorageTier,
    val id: String,
    val revision: Long,
    val schemaVersion: Int = 1,
    val keyId: String,
    val manifestId: String? = null,
    val chunkIndex: Int? = null,
    val chunkCount: Int? = null,
) {
    init {
        require(version == 1) { "INVALID_INPUT" }
        require(schemaVersion == 1) { "INVALID_INPUT" }
        requireUuid(namespace, "namespace")
        requireUuid(id, "id")
        requireUuid(keyId, "keyId")
        require(revision >= 1L) { "INVALID_INPUT" }
        if (manifestId != null) requireUuid(manifestId, "manifestId")
        if (chunkIndex != null) require(chunkIndex in 0..63) { "INVALID_INPUT" }
        if (chunkCount != null) require(chunkCount in 1..64) { "INVALID_INPUT" }

        val valid = when (purpose) {
            EnvelopePurpose.BLOB_CHUNK ->
                manifestId != null && chunkCount != null && chunkIndex != null && chunkIndex < chunkCount
            EnvelopePurpose.BLOB_MANIFEST ->
                manifestId != null && chunkCount != null && chunkIndex == null
            EnvelopePurpose.RECORD, EnvelopePurpose.BACKUP, EnvelopePurpose.SYNC ->
                manifestId == null && chunkCount == null && chunkIndex == null
        }
        require(valid) { "Invalid envelope identity" }
    }
}

object EnvelopeAad {
    fun authenticatedData(identity: EnvelopeIdentity): ByteArray {
        val purposeJson = when (identity.purpose) {
            EnvelopePurpose.RECORD -> "\"record\""
            EnvelopePurpose.BLOB_MANIFEST -> "\"blob-manifest\""
            EnvelopePurpose.BLOB_CHUNK -> "\"blob-chunk\""
            EnvelopePurpose.BACKUP -> "\"backup\""
            EnvelopePurpose.SYNC -> "\"sync\""
        }
        val tierJson = when (identity.tier) {
            StorageTier.NORMAL -> "\"NORMAL\""
            StorageTier.VAULT -> "\"VAULT\""
        }
        val manifestJson = identity.manifestId?.let { "\"$it\"" } ?: "null"
        val chunkIdxJson = identity.chunkIndex?.toString() ?: "null"
        val chunkCntJson = identity.chunkCount?.toString() ?: "null"
        val jsonArray = "[${identity.version},$purposeJson,\"${identity.namespace}\",$tierJson,\"${identity.id}\",${identity.revision},${identity.schemaVersion},\"${identity.keyId}\",$manifestJson,$chunkIdxJson,$chunkCntJson]"
        return jsonArray.toByteArray(Charsets.UTF_8)
    }
}
