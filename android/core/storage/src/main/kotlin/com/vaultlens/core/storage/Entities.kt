package com.vaultlens.core.storage

import androidx.room.Entity
import androidx.room.Index
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

@Entity(tableName = "normal_records", primaryKeys = ["profileId", "id"])
data class NormalRecordEntity(
    val profileId: String,
    val id: String,
    val revision: Long,
    val kind: String,
    val title: String,
    val storageTier: String,
    val egressPolicy: String,
    val syncPolicy: String,
    val policyVersion: Long,
    val policyEpoch: Long,
    val recordJson: String,
    val payloadBytes: Long,
    val updatedAt: String,
)

@Entity(tableName = "revisions", primaryKeys = ["profileId", "id", "revision"])
data class RevisionEntity(
    val profileId: String,
    val id: String,
    val revision: Long,
    val recordJson: String,
)

@Entity(tableName = "dirty_records", primaryKeys = ["profileId", "id"])
data class DirtyEntity(
    val profileId: String,
    val id: String,
    val revision: Long,
    val sequence: Long,
    val policyEpoch: Long,
)

@Entity(tableName = "lineage_edges", primaryKeys = ["profileId", "sourceId", "sourceRevision", "targetId"])
data class LineageEntity(
    val profileId: String,
    val sourceId: String,
    val sourceRevision: Long,
    val targetId: String,
)

@Entity(tableName = "transition_journal", primaryKeys = ["profileId", "operationId"])
data class JournalEntity(
    val profileId: String,
    val operationId: String,
    val recordId: String,
    val state: String,
    val kind: String,
    val revision: Long,
    val backupTier: String? = null,
)

@Entity(tableName = "settings", primaryKeys = ["key"])
data class SettingEntity(
    val key: String,
    val valueType: String,
    val stringValue: String? = null,
    val longValue: Long? = null,
    val booleanValue: Boolean? = null,
)

@Entity(tableName = "chunks", primaryKeys = ["profileId", "id"])
data class ChunkEntity(
    val profileId: String,
    val id: String,
    val recordId: String,
    val revision: Long,
    val parserVersion: Int,
    val text: String,
    val startOffset: Long,
    val endOffset: Long,
    val page: Int? = null,
)

@Entity(tableName = "blob_manifests", primaryKeys = ["profileId", "id"])
data class BlobManifestEntity(
    val profileId: String,
    val id: String,
    val recordId: String,
    val revision: Long,
    val backend: String,
    val bytes: Long,
    val checksum: String,
    val state: String,
    val partition: String,
)

/**
 * Sealed Vault envelope persistence. Intentionally contains ZERO plaintext title,
 * kind, tags, or preview columns.
 */
@Entity(tableName = "vault_envelopes", primaryKeys = ["profileId", "id"])
data class VaultEnvelopeEntity(
    val profileId: String,
    val id: String,
    val revision: Long,
    val envelopeVersion: Int,
    val ciphertext: ByteArray,
) {
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (other !is VaultEnvelopeEntity) return false
        return profileId == other.profileId &&
            id == other.id &&
            revision == other.revision &&
            envelopeVersion == other.envelopeVersion &&
            ciphertext.contentEquals(other.ciphertext)
    }

    override fun hashCode(): Int {
        var result = profileId.hashCode()
        result = 31 * result + id.hashCode()
        result = 31 * result + revision.hashCode()
        result = 31 * result + envelopeVersion
        result = 31 * result + ciphertext.contentHashCode()
        return result
    }
}

@Entity(tableName = "drafts", primaryKeys = ["profileId", "id"])
data class DraftEntity(
    val profileId: String,
    val id: String,
    val kind: String,
    val recordId: String,
    val revision: Long,
    val policyEpoch: Long,
    val text: String,
    val updatedAt: String,
)

@Entity(tableName = "proposals", primaryKeys = ["profileId", "id"])
data class ProposalEntity(
    val profileId: String,
    val id: String,
    val recordId: String,
    val revision: Long,
    val policyEpoch: Long,
    val valueJson: String,
)

@Entity(tableName = "sync_outbox", primaryKeys = ["profileId", "operationId"])
data class OutboxEntity(
    val profileId: String,
    val operationId: String,
    val recordId: String,
    val tier: String,
    val state: String,
    val attempts: Int,
    val retryAtMs: Long? = null,
    val wireJson: String,
)

@Entity(tableName = "audit_log", primaryKeys = ["profileId", "id"])
data class AuditEntity(
    val profileId: String,
    val id: String,
    val category: String,
    val outcome: String,
    val timestampMs: Long,
    val policyEpoch: Long,
    val reason: String,
)

@Entity(tableName = "key_usage_ledger", primaryKeys = ["namespace", "keyId"])
data class KeyUsageEntity(
    val namespace: String,
    val keyId: String,
    val usedCount: Long,
    val capLimit: Long,
)

/**
 * Persistent metadata for NORMAL (non-Vault) chat threads.
 * Vault-scoped conversations must NEVER be written to this table so the Vault
 * zero-plaintext-on-disk invariant holds 100%.
 */
@Entity(tableName = "chat_threads", primaryKeys = ["profileId", "chatId"])
data class ChatThreadEntity(
    val profileId: String,
    val chatId: String,
    val title: String,
    val createdAt: String,
    val updatedAt: String,
    val selectedModeId: String = "AUTO",
    val isPinned: Boolean = false,
)

/**
 * Persistent conversation turn for NORMAL (non-Vault) chat threads.
 * Strictly excluded for Vault-active chats so zero plaintext Vault prompts, responses,
 * or citations are ever persisted in SQLite.
 */
@Entity(
    tableName = "chat_turns",
    primaryKeys = ["profileId", "turnId"],
    indices = [
        Index(
            name = "index_chat_turns_profileId_chatId_sequenceIndex",
            value = ["profileId", "chatId", "sequenceIndex"],
        ),
    ],
)
data class ChatTurnEntity(
    val profileId: String,
    val turnId: String,
    val chatId: String,
    val sequenceIndex: Int,
    val isUser: Boolean,
    val markdownBody: String,
    val observedSource: String = "UNKNOWN",
    val durationLabel: String? = null,
    val requestedModeLabel: String? = null,
    val routeFallbackReason: String? = null,
    val attachedImageLabel: String? = null,
    val citationsJson: String = "[]",
    val createdAt: String = "",
)

@Serializable
data class PersistedChatCitation(
    val handle: String,
    val label: String,
    val isStaleOrRestricted: Boolean = false,
)

object ChatCitationCodec {
    private val json = Json {
        ignoreUnknownKeys = true
        encodeDefaults = true
    }

    fun encode(citations: List<PersistedChatCitation>): String =
        if (citations.isEmpty()) "[]" else json.encodeToString(citations)

    fun decode(rawJson: String?): List<PersistedChatCitation> {
        val trimmed = rawJson?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed == "[]") return emptyList()
        return runCatching {
            json.decodeFromString<List<PersistedChatCitation>>(trimmed)
        }.getOrDefault(emptyList())
    }
}
