package com.vaultlens.core.storage

import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.Utf16Offsets
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultSession
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

enum class RetrievalScope {
    LOCAL_READ,
    CLOUD_ELIGIBLE,
}

data class RetrievedEvidence(
    val recordId: String,
    val revision: Long,
    val policyVersion: Long,
    val storageTier: StorageTier,
    val title: String,
    val snippet: String,
    val score: Double,
    val page: Int? = null,
    val offsets: Utf16Offsets? = null,
)

/**
 * Scope-isolated retrieval service enforcing pre-scope policy filtering BEFORE
 * ranking, counts, or snippet extraction. Unknown vs policy-denied records produce
 * indistinguishable absence in cloud-scoped results.
 */
class ScopedRetrieval(
    private val db: VaultLensDatabase,
    private val normalFtsIndex: NormalFtsIndex,
    private val vaultRamIndex: VaultRamSearchIndex,
    private val vaultSession: VaultSession,
) {
    suspend fun search(
        profileId: String,
        query: String,
        scope: RetrievalScope,
        policyEpoch: Long,
        vaultAccess: VaultAccessScope? = null,
        limit: Int = 20,
    ): List<RetrievedEvidence> = withContext(Dispatchers.IO) {
        if (NormalFtsIndex.isHostileFtsSyntax(query)) return@withContext emptyList()
        val boundedLimit = limit.coerceAtLeast(1)
        val cloudOnly = scope == RetrievalScope.CLOUD_ELIGIBLE
        val ftsHits = normalFtsIndex.search(
            profileId = profileId,
            rawQuery = query,
            cloudEligibleOnly = cloudOnly,
            limit = boundedLimit,
        )

        val resultsByRecordId = LinkedHashMap<String, RetrievedEvidence>()
        for (hit in ftsHits) {
            val row = db.normalRecordDao().getById(profileId, hit.recordId) ?: continue
            if (row.storageTier != "NORMAL") continue
            if (cloudOnly && row.egressPolicy != "APPROVED_CLOUD") continue
            if (row.kind.equals("secret", ignoreCase = true)) continue
            val candidate = RetrievedEvidence(
                recordId = row.id,
                revision = row.revision,
                policyVersion = row.policyVersion,
                storageTier = StorageTier.NORMAL,
                title = row.title,
                snippet = hit.snippet,
                score = hit.score,
            )
            val prev = resultsByRecordId[row.id]
            if (prev == null || candidate.score > prev.score) {
                resultsByRecordId[row.id] = candidate
            }
        }

        if (scope == RetrievalScope.LOCAL_READ &&
            vaultAccess != null &&
            vaultAccess.profileId == profileId &&
            vaultSession.isCurrent(vaultAccess, policyEpoch)
        ) {
            val vaultMatches = searchVaultWithNaturalLanguageFallback(
                access = vaultAccess,
                policyEpoch = policyEpoch,
                rawQuery = query,
                limit = boundedLimit,
            )
            for ((v, score) in vaultMatches) {
                resultsByRecordId[v.recordId] = RetrievedEvidence(
                    recordId = v.recordId,
                    revision = v.revision,
                    policyVersion = v.policyVersion,
                    storageTier = StorageTier.VAULT,
                    title = v.title,
                    snippet = v.body.take(240),
                    score = score,
                )
            }
        }

        resultsByRecordId.values
            .sortedByDescending { it.score }
            .take(boundedLimit)
    }

    private fun searchVaultWithNaturalLanguageFallback(
        access: VaultAccessScope,
        policyEpoch: Long,
        rawQuery: String,
        limit: Int,
    ): List<Pair<VaultRamEntry, Double>> {
        val direct = vaultRamIndex.search(access, policyEpoch, rawQuery, limit)
        if (direct.isNotEmpty()) {
            return direct.map { it to 1.0 }
        }
        val keywords = NormalFtsIndex.extractMeaningfulKeywords(rawQuery)
        if (keywords.isEmpty()) return emptyList()

        val joinedKeywords = keywords.joinToString(" ")
        if (!joinedKeywords.equals(rawQuery.trim(), ignoreCase = true)) {
            val allKwHits = vaultRamIndex.search(access, policyEpoch, joinedKeywords, limit)
            if (allKwHits.isNotEmpty()) {
                return allKwHits.map { it to 1.0 }
            }
        }

        if (keywords.size < 2) return emptyList()

        val perKeywordLimit = maxOf(limit * 4, 32)
        val entryById = LinkedHashMap<String, VaultRamEntry>()
        val matchCountById = LinkedHashMap<String, Int>()
        for (kw in keywords) {
            if (!NormalFtsIndex.isIndexableKeyword(kw)) continue
            for (hit in vaultRamIndex.search(access, policyEpoch, kw, perKeywordLimit)) {
                entryById.putIfAbsent(hit.recordId, hit)
                matchCountById[hit.recordId] = (matchCountById[hit.recordId] ?: 0) + 1
            }
        }
        return entryById.values
            .map { entry ->
                val matched = matchCountById[entry.recordId] ?: 1
                entry to (matched.toDouble() / keywords.size.toDouble()).coerceAtLeast(0.1)
            }
            .sortedByDescending { it.second }
            .take(limit)
    }
}
