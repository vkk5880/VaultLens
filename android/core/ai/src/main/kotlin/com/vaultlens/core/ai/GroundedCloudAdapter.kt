package com.vaultlens.core.ai

import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.ScopedEffect
import kotlinx.coroutines.flow.Flow

data class GroundedSuggestion(
    val queryText: String,
    val attributionUrl: String,
)

data class GroundedQueryResult(
    val answerText: String,
    val suggestions: List<GroundedSuggestion>,
    val allowLocalRehydrationOrIndexing: Boolean = false,
)

interface GroundedSearchPort {
    suspend fun queryWithGrounding(modelId: String, publicPrompt: String): GroundedQueryResult
}

/**
 * P1 Grounded Search / URL Context adapter.
 * Strictly gated by `groundingGateEnabled` (`false` by default) and `NetworkAdmissionBroker`.
 * Blocks local rehydration, FTS indexing, and Vault/private inputs.
 */
class GroundedCloudAdapter(
    private val broker: NetworkAdmissionBroker,
    private val port: GroundedSearchPort,
    val groundingGateEnabled: Boolean = false,
) {
    suspend fun query(
        modelId: String,
        publicPrompt: String,
        policy: RecordPolicy,
        grant: EffectRequest,
    ): GroundedQueryResult {
        if (!groundingGateEnabled) {
            throw PolicyDeniedException("CAPABILITY_UNAVAILABLE")
        }
        if (policy.storage == StorageTier.VAULT || policy.egress != EgressPolicy.APPROVED_CLOUD) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
        if (modelId !in HybridInferenceAdapter.ALLOWED_CLOUD_MODELS) {
            throw PolicyDeniedException("INVALID_INPUT")
        }
        val effect = ScopedEffect.CloudAi(modelId = modelId, payloadJson = publicPrompt)
        val raw = broker.executeEffect(grant, effect) {
            port.queryWithGrounding(modelId, publicPrompt)
        }
        // Strictly block local model rehydration / search indexing unless separate terms allow it
        return raw.copy(allowLocalRehydrationOrIndexing = false)
    }
}
