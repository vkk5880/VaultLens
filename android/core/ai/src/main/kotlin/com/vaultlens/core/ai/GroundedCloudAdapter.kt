package com.vaultlens.core.ai

import com.google.firebase.Firebase
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.GroundingMetadata
import com.google.firebase.ai.type.Tool
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.PublicQuestionGuard
import com.vaultlens.core.policy.ScopedEffect

data class GroundedSuggestion(
    val queryText: String,
    val attributionUrl: String,
    val title: String = "",
    val domain: String = "",
)

data class GroundedQueryResult(
    val answerText: String,
    val suggestions: List<GroundedSuggestion>,
    val allowLocalRehydrationOrIndexing: Boolean = false,
    val webSearchQueries: List<String> = emptyList(),
    val searchEntryPointHtml: String? = null,
)

interface GroundedSearchPort {
    suspend fun queryWithGrounding(modelId: String, publicPrompt: String): GroundedQueryResult
}

/**
 * Production Firebase AI Logic Google Search grounding port.
 * Uses limited-use App Check tokens and extracts sanitized HTTP/HTTPS attribution metadata
 * from `response.candidates.firstOrNull()?.groundingMetadata`.
 */
object FirebaseGroundedSearchPort : GroundedSearchPort {
    override suspend fun queryWithGrounding(
        modelId: String,
        publicPrompt: String,
    ): GroundedQueryResult {
        val ai = Firebase.ai(
            backend = GenerativeBackend.googleAI(),
            useLimitedUseAppCheckTokens = true,
        )
        val model = ai.generativeModel(
            modelName = modelId,
            tools = listOf(Tool.googleSearch()),
        )
        val response = model.generateContent(publicPrompt)
        val metadata = response.candidates.firstOrNull()?.groundingMetadata
        return extractGroundedResult(
            answerText = response.text.orEmpty(),
            metadata = metadata,
        )
    }

    internal data class RawWebChunk(
        val uri: String?,
        val title: String?,
        val domain: String?,
    )

    internal fun extractGroundedResult(
        answerText: String,
        metadata: GroundingMetadata?,
    ): GroundedQueryResult = buildGroundedResult(
        answerText = answerText,
        webSearchQueries = metadata?.webSearchQueries.orEmpty(),
        chunks = metadata?.groundingChunks.orEmpty().mapNotNull { chunk ->
            chunk.web?.let { web ->
                RawWebChunk(
                    uri = web.uri,
                    title = web.title,
                    domain = web.domain,
                )
            }
        },
        searchEntryPointHtml = metadata?.searchEntryPoint?.renderedContent,
    )

    internal fun buildGroundedResult(
        answerText: String,
        webSearchQueries: List<String>,
        chunks: List<RawWebChunk>,
        searchEntryPointHtml: String?,
    ): GroundedQueryResult {
        val webQueries = webSearchQueries
            .map { it.trim() }
            .filter { it.isNotEmpty() }
        val defaultQuery = webQueries.firstOrNull().orEmpty()
        val seenUrls = LinkedHashSet<String>()
        val suggestions = buildList {
            chunks.forEachIndexed { index, web ->
                val safeUri = sanitizeHttpUrl(web.uri?.trim().orEmpty()) ?: return@forEachIndexed
                if (!seenUrls.add(safeUri)) return@forEachIndexed
                val title = web.title?.trim().orEmpty()
                val domain = web.domain?.trim().orEmpty()
                val queryLabel = webQueries.getOrNull(index)
                    ?: title.ifEmpty { domain.ifEmpty { defaultQuery.ifEmpty { "Web source" } } }
                add(
                    GroundedSuggestion(
                        queryText = queryLabel,
                        attributionUrl = safeUri,
                        title = title,
                        domain = domain,
                    )
                )
            }
        }
        return GroundedQueryResult(
            answerText = answerText,
            suggestions = suggestions,
            allowLocalRehydrationOrIndexing = false,
            webSearchQueries = webQueries,
            searchEntryPointHtml = searchEntryPointHtml?.takeIf { it.isNotBlank() },
        )
    }

    private fun sanitizeHttpUrl(url: String): String? {
        if (url.isBlank()) return null
        val lower = url.lowercase()
        return if (lower.startsWith("https://") || lower.startsWith("http://")) url else null
    }
}

/**
 * P1 Grounded Search / URL Context adapter.
 * Strictly gated by `groundingGateEnabled` (`false` by default), `PublicQuestionGuard`,
 * and `NetworkAdmissionBroker`.
 * Blocks local rehydration, FTS indexing, and Vault/private inputs.
 */
class GroundedCloudAdapter(
    private val broker: NetworkAdmissionBroker,
    private val port: GroundedSearchPort = FirebaseGroundedSearchPort,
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
        if (!PublicQuestionGuard.isPublicQuestionValid(publicPrompt)) {
            throw PolicyDeniedException("INVALID_INPUT")
        }
        val normalizedPrompt = publicPrompt.trim()
        val effect = ScopedEffect.CloudAi(modelId = modelId, payloadJson = normalizedPrompt)
        val raw = broker.executeEffect(grant, effect) {
            port.queryWithGrounding(modelId, normalizedPrompt)
        }
        // Strictly block local model rehydration / search indexing unless separate terms allow it
        return raw.copy(allowLocalRehydrationOrIndexing = false)
    }
}
