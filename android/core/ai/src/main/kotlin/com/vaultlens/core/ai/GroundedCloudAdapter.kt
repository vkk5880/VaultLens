package com.vaultlens.core.ai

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
import kotlinx.coroutines.delay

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

    suspend fun queryWithGrounding(
        modelId: String,
        publicPrompt: String,
        includeUrlContext: Boolean,
    ): GroundedQueryResult = queryWithGrounding(modelId, publicPrompt)
}

/**
 * Production Firebase AI Logic Google Search & URL Context grounding port.
 * Uses limited-use App Check tokens and extracts sanitized HTTP/HTTPS attribution metadata
 * from `response.candidates.firstOrNull()?.groundingMetadata`.
 */
object FirebaseGroundedSearchPort : GroundedSearchPort {
    override suspend fun queryWithGrounding(
        modelId: String,
        publicPrompt: String,
    ): GroundedQueryResult = queryWithGrounding(
        modelId = modelId,
        publicPrompt = publicPrompt,
        includeUrlContext = false,
    )

    override suspend fun queryWithGrounding(
        modelId: String,
        publicPrompt: String,
        includeUrlContext: Boolean,
    ): GroundedQueryResult {
        val ai = FirebaseHybridTransportPort.firebaseAi()
        val resolvedModelId = RemoteRoutingConfig.resolveSdkExecutableModelId(modelId)
        val tools = buildList {
            add(Tool.googleSearch())
            if (includeUrlContext) {
                add(Tool.urlContext())
            }
        }
        suspend fun execute(targetModel: String) =
            ai.generativeModel(
                modelName = targetModel,
                tools = tools,
            ).generateContent(publicPrompt)

        val response = try {
            execute(resolvedModelId)
        } catch (t: Throwable) {
            if (FirebaseHybridTransportPort.isTransientUnavailable(t)) {
                delay(FirebaseHybridTransportPort.TRANSIENT_RETRY_BACKOFF_MS)
                try {
                    execute(resolvedModelId)
                } catch (retryError: Throwable) {
                    if (resolvedModelId != RemoteRoutingConfig.DEFAULT_CLOUD_MODEL &&
                        FirebaseHybridTransportPort.isModelUnavailableForFallback(retryError)
                    ) {
                        execute(FirebaseHybridTransportPort.fallbackModelFor(resolvedModelId))
                    } else {
                        throw retryError
                    }
                }
            } else if (resolvedModelId != RemoteRoutingConfig.DEFAULT_CLOUD_MODEL &&
                FirebaseHybridTransportPort.isModelUnavailableForFallback(t)
            ) {
                execute(FirebaseHybridTransportPort.fallbackModelFor(resolvedModelId))
            } else {
                throw t
            }
        }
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
        val combinedQuery = webQueries.joinToString(", ").ifBlank { null }
        val seenUrls = LinkedHashSet<String>()
        val suggestions = buildList {
            for (web in chunks) {
                val safeUri = sanitizeHttpUrl(web.uri?.trim().orEmpty()) ?: continue
                if (!seenUrls.add(safeUri)) continue
                val title = web.title?.trim().orEmpty()
                val domain = web.domain?.trim().orEmpty()
                val queryLabel = combinedQuery
                    ?: title.ifEmpty { domain.ifEmpty { "Web source" } }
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
 * Gated by `groundingGateEnabled` / `urlContextGateEnabled` (`true` by default),
 * `PublicQuestionGuard`, and `NetworkAdmissionBroker`.
 * Blocks local rehydration, FTS indexing, and Vault/private inputs.
 */
class GroundedCloudAdapter(
    private val broker: NetworkAdmissionBroker,
    private val port: GroundedSearchPort = FirebaseGroundedSearchPort,
    @field:Volatile var groundingGateEnabled: Boolean = true,
    @field:Volatile var urlContextGateEnabled: Boolean = groundingGateEnabled,
) {
    suspend fun query(
        modelId: String,
        publicPrompt: String,
        policy: RecordPolicy,
        grant: EffectRequest,
        includeUrlContext: Boolean = urlContextGateEnabled,
    ): GroundedQueryResult {
        val effectiveUrlContext = includeUrlContext && urlContextGateEnabled
        if (!groundingGateEnabled && !effectiveUrlContext) {
            throw PolicyDeniedException("CAPABILITY_UNAVAILABLE")
        }
        if (policy.storage == StorageTier.VAULT || policy.egress != EgressPolicy.APPROVED_CLOUD) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
        if (!HybridInferenceAdapter.isValidCloudModelId(modelId)) {
            throw PolicyDeniedException("INVALID_INPUT")
        }
        if (
            !PublicQuestionGuard.isPublicQuestionValid(
                value = publicPrompt,
                maxUtf8Bytes = PublicQuestionGuard.MAX_CHAT_PROMPT_UTF8_BYTES,
                allowPublicHttpsUrls = true,
            )
        ) {
            throw PolicyDeniedException("INVALID_INPUT")
        }
        val normalizedPrompt = publicPrompt.trim()
        val effect = ScopedEffect.CloudAi(modelId = modelId, payloadJson = normalizedPrompt)
        val raw = broker.executeEffect(grant, effect) {
            port.queryWithGrounding(
                modelId = modelId,
                publicPrompt = normalizedPrompt,
                includeUrlContext = effectiveUrlContext,
            )
        }
        // Strictly block local model rehydration / search indexing unless separate terms allow it
        return raw.copy(allowLocalRehydrationOrIndexing = false)
    }
}
