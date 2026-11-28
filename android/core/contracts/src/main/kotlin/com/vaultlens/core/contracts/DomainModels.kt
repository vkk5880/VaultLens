package com.vaultlens.core.contracts

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.UUID

@Serializable
enum class RecordKind {
    @SerialName("note") NOTE,
    @SerialName("fact") FACT,
    @SerialName("contact") CONTACT,
    @SerialName("event") EVENT,
    @SerialName("task") TASK,
    @SerialName("receipt") RECEIPT,
    @SerialName("project") PROJECT,
    @SerialName("document") DOCUMENT,
    @SerialName("dataset") DATASET,
    @SerialName("chat") CHAT,
    @SerialName("secret") SECRET,
}

@Serializable
enum class RecordState {
    @SerialName("active") ACTIVE,
    @SerialName("superseded") SUPERSEDED,
    @SerialName("deleted") DELETED,
}

@Serializable
enum class RecordOrigin {
    @SerialName("captured") CAPTURED,
    @SerialName("derived") DERIVED,
}

@Serializable
enum class StorageTier {
    @SerialName("NORMAL") NORMAL,
    @SerialName("VAULT") VAULT,
}

@Serializable
enum class EgressPolicy {
    @SerialName("NEVER") NEVER,
    @SerialName("CIPHERTEXT_ONLY") CIPHERTEXT_ONLY,
    @SerialName("APPROVED_CLOUD") APPROVED_CLOUD,
}

@Serializable
enum class SyncPolicy {
    @SerialName("NEVER") NEVER,
    @SerialName("CIPHERTEXT_OPT_IN") CIPHERTEXT_OPT_IN,
}

@Serializable
data class RecordPolicy(
    val storage: StorageTier,
    val egress: EgressPolicy,
    val sync: SyncPolicy,
    val version: Long,
) {
    init {
        require(version >= 1L) { "Policy version must be >= 1" }
        require(!(storage == StorageTier.VAULT && egress == EgressPolicy.APPROVED_CLOUD)) {
            "VAULT storage cannot use APPROVED_CLOUD egress"
        }
        require(!(egress == EgressPolicy.NEVER && sync != SyncPolicy.NEVER)) {
            "NEVER egress requires NEVER sync"
        }
    }
}

@Serializable
data class DateOnly(
    val date: String,
    val zone: String,
) {
    init {
        require(DATE_REGEX.matches(date)) { "Invalid ISO calendar date: $date" }
        runCatching { LocalDate.parse(date) }
            .getOrElse { throw IllegalArgumentException("Invalid calendar date: $date", it) }
        require(zone.length in 1..128 && ZONE_REGEX.matches(zone)) { "Invalid time zone format: $zone" }
        require(ZoneId.getAvailableZoneIds().contains(zone)) { "Unknown IANA ZoneId: $zone" }
    }

    companion object {
        private val DATE_REGEX = Regex("""^\d{4}-\d{2}-\d{2}$""")
        private val ZONE_REGEX = Regex("""^[A-Za-z][A-Za-z0-9_+/-]*$""")
    }
}

@Serializable
data class Utf16Offsets(
    val start: Long,
    val end: Long,
) {
    init {
        require(start >= 0L) { "Offset start must be >= 0" }
        require(start < end) { "Offset range must satisfy start < end" }
    }

    fun isValidFor(text: String): Boolean {
        if (end > text.length) return false
        val s = start.toInt()
        val e = end.toInt()
        return !splitsSurrogatePair(text, s) && !splitsSurrogatePair(text, e)
    }

    private fun splitsSurrogatePair(text: String, index: Int): Boolean {
        if (index <= 0 || index >= text.length) return false
        return Character.isHighSurrogate(text[index - 1]) && Character.isLowSurrogate(text[index])
    }
}

@Serializable
data class EffectiveWindow(
    val from: String,
    val to: String? = null,
) {
    init {
        val fromInstant = parseUtcInstant(from)
        if (to != null) {
            val toInstant = parseUtcInstant(to)
            require(fromInstant.isBefore(toInstant)) { "Effective window must satisfy from < to" }
        }
    }
}

@Serializable
data class SourceRef(
    val id: String,
    val profileId: String,
    val revision: Long,
    val policyVersion: Long,
    val extractionVersion: Long? = null,
    val chunkVersion: Long? = null,
    val contentHash: String? = null,
    val page: Int? = null,
    val offsets: Utf16Offsets? = null,
) {
    init {
        requireUuid(id, "id")
        requireUuid(profileId, "profileId")
        require(revision >= 1L) { "revision must be >= 1" }
        require(policyVersion >= 1L) { "policyVersion must be >= 1" }
        if (extractionVersion != null) require(extractionVersion >= 1L) { "extractionVersion must be >= 1" }
        if (chunkVersion != null) require(chunkVersion >= 1L) { "chunkVersion must be >= 1" }
        if (contentHash != null) require(SHA256_HEX_REGEX.matches(contentHash)) { "Invalid SHA-256 hex hash" }
        if (page != null) require(page in 1..100_000) { "page must be in 1..100000" }
    }

    fun matches(other: SourceRef): Boolean =
        id == other.id &&
            profileId == other.profileId &&
            revision == other.revision &&
            policyVersion == other.policyVersion &&
            extractionVersion == other.extractionVersion &&
            chunkVersion == other.chunkVersion &&
            contentHash == other.contentHash &&
            page == other.page &&
            offsets == other.offsets
}

@Serializable
data class RecordMetadata(
    val schemaVersion: Int = 1,
    val id: String,
    val profileId: String,
    val revision: Long,
    val kind: RecordKind,
    val policy: RecordPolicy,
    val createdAt: String,
    val updatedAt: String,
    val state: RecordState,
    val effective: EffectiveWindow? = null,
    val lineage: List<SourceRef> = emptyList(),
    val origin: RecordOrigin,
) {
    init {
        require(schemaVersion == 1) { "Unsupported schemaVersion: $schemaVersion" }
        requireUuid(id, "id")
        requireUuid(profileId, "profileId")
        require(revision >= 1L) { "revision must be >= 1" }
        val created = parseUtcInstant(createdAt)
        val updated = parseUtcInstant(updatedAt)
        require(!created.isAfter(updated)) { "createdAt must be <= updatedAt" }
        require(lineage.size <= MAX_LINEAGE_ENTRIES) { "lineage exceeds $MAX_LINEAGE_ENTRIES entries" }
        if (kind == RecordKind.SECRET) {
            require(
                policy.storage == StorageTier.VAULT &&
                    policy.egress != EgressPolicy.APPROVED_CLOUD &&
                    policy.sync == SyncPolicy.NEVER
            ) { "Invalid secret policy" }
        }
        if (origin == RecordOrigin.DERIVED) {
            require(lineage.isNotEmpty()) { "Derived records require non-empty lineage" }
        }
        require(lineage.none { it.profileId != profileId || it.id == id }) {
            "Invalid source scope in lineage"
        }
        val uniqueHandles = lineage.mapTo(HashSet(lineage.size)) {
            listOf(
                it.id,
                it.revision,
                it.policyVersion,
                it.extractionVersion,
                it.chunkVersion,
                it.contentHash,
                it.page,
                it.offsets?.start,
                it.offsets?.end
            )
        }
        require(uniqueHandles.size == lineage.size) { "Duplicate source handle in lineage" }
    }

    companion object {
        const val MAX_LINEAGE_ENTRIES = 128
    }
}

private val SHA256_HEX_REGEX = Regex("""^[a-f0-9]{64}$""")
private val UTC_INSTANT_REGEX = Regex("""^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$""")

fun requireUuid(value: String, fieldName: String = "id"): String {
    val parsed = runCatching { UUID.fromString(value) }
        .getOrElse { throw IllegalArgumentException("Invalid UUID for $fieldName: $value", it) }
    require(parsed.toString().equals(value, ignoreCase = true)) {
        "Non-canonical UUID for $fieldName: $value"
    }
    return value
}

fun parseUtcInstant(value: String): Instant {
    require(UTC_INSTANT_REGEX.matches(value)) { "Instant must be UTC ISO-8601 ending in Z: $value" }
    return runCatching { Instant.parse(value) }
        .getOrElse { throw IllegalArgumentException("Invalid UTC instant: $value", it) }
}
