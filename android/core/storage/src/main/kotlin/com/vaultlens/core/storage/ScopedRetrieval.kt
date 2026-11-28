package com.vaultlens.core.storage

import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.Utf16Offsets
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultSession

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
    ): List<RetrievedEvidence> {
        val cloudOnly = scope == RetrievalScope.CLOUD_ELIGIBLE
        val ftsHits = normalFtsIndex.search(
            profileId = profileId,
            rawQuery = query,
            cloudEligibleOnly = cloudOnly,
            limit = limit,
        )

        val results = mutableListOf<RetrievedEvidence>()
        for (hit in ftsHits) {
            val row = db.normalRecordDao().getById(profileId, hit.recordId) ?: continue
            if (row.storageTier != "NORMAL") continue
            if (cloudOnly && row.egressPolicy != "APPROVED_CLOUD") continue
            if (row.kind == "secret") continue
            results.add(
                RetrievedEvidence(
                    recordId = row.id,
                    revision = row.revision,
                    policyVersion = row.policyVersion,
                    storageTier = StorageTier.NORMAL,
                    title = row.title,
                    snippet = hit.snippet,
                    score = hit.score,
                )
            )
        }

        if (scope == RetrievalScope.LOCAL_READ &&
            vaultAccess != null &&
            vaultSession.isCurrent(vaultAccess, policyEpoch)
        ) {
            val vaultHits = vaultRamIndex.search(vaultAccess, policyEpoch, query, limit)
            for (v in vaultHits) {
                results.add(
                    RetrievedEvidence(
                        recordId = v.recordId,
                        revision = v.revision,
                        policyVersion = v.policyVersion,
                        storageTier = StorageTier.VAULT,
                        title = v.title,
                        snippet = v.body.take(240),
                        score = 1.0,
                    )
                )
            }
        }

        return results.sortedByDescending { it.score }.take(limit)
    }
}
