@file:OptIn(PublicPreviewAPI::class)

package com.vaultlens.core.ai

import com.google.firebase.Firebase
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.InferenceSource
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.PublicPreviewAPI
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.OperationContext
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.ScopedEffect
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.map

data class HybridInferenceRequest(
    val context: OperationContext,
    val requestedMode: RequestedSdkMode,
    val modelId: String,
    val prompt: String,
    val inputPolicy: RecordPolicy,
    val isSecret: Boolean = false,
)

data class HybridStreamChunk(
    val textDelta: String,
    val observedSource: ObservedInferenceSource,
    val isFinal: Boolean,
)

data class HybridInferenceResponse(
    val text: String,
    val observedSource: ObservedInferenceSource,
    val requestedMode: RequestedSdkMode,
    val configVersion: Long,
)

interface HybridTransportPort {
    suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String): Pair<String, ObservedInferenceSource>
    fun stream(mode: RequestedSdkMode, modelId: String, prompt: String): Flow<HybridStreamChunk>
}

object FirebaseHybridTransportPort : HybridTransportPort {
    private fun toSdkMode(mode: RequestedSdkMode): InferenceMode = when (mode) {
        RequestedSdkMode.ONLY_ON_DEVICE -> InferenceMode.ONLY_ON_DEVICE
        RequestedSdkMode.ONLY_IN_CLOUD -> InferenceMode.ONLY_IN_CLOUD
        RequestedSdkMode.PREFER_ON_DEVICE -> InferenceMode.PREFER_ON_DEVICE
        RequestedSdkMode.PREFER_IN_CLOUD -> InferenceMode.PREFER_IN_CLOUD
    }

    private fun mapSource(source: InferenceSource?): ObservedInferenceSource = when (source) {
        InferenceSource.ON_DEVICE -> ObservedInferenceSource.ON_DEVICE
        InferenceSource.IN_CLOUD -> ObservedInferenceSource.IN_CLOUD
        else -> ObservedInferenceSource.UNKNOWN
    }

    override suspend fun generate(
        mode: RequestedSdkMode,
        modelId: String,
        prompt: String,
    ): Pair<String, ObservedInferenceSource> {
        val ai = Firebase.ai(
            backend = GenerativeBackend.googleAI(),
            useLimitedUseAppCheckTokens = true,
        )
        val model = ai.generativeModel(
            modelName = modelId,
            onDeviceConfig = OnDeviceConfig(mode = toSdkMode(mode)),
        )
        val response = model.generateContent(prompt)
        return (response.text ?: "") to mapSource(response.inferenceSource)
    }

    override fun stream(
        mode: RequestedSdkMode,
        modelId: String,
        prompt: String,
    ): Flow<HybridStreamChunk> {
        val ai = Firebase.ai(
            backend = GenerativeBackend.googleAI(),
            useLimitedUseAppCheckTokens = true,
        )
        val model = ai.generativeModel(
            modelName = modelId,
            onDeviceConfig = OnDeviceConfig(mode = toSdkMode(mode)),
        )
        return model.generateContentStream(prompt).map { chunk ->
            HybridStreamChunk(
                textDelta = chunk.text ?: "",
                observedSource = mapSource(chunk.inferenceSource),
                isFinal = false,
            )
        }
    }
}

class HybridInferenceAdapter(
    private val broker: NetworkAdmissionBroker,
    private val nanoReadinessManager: NanoReadinessManager,
    private val transport: HybridTransportPort = FirebaseHybridTransportPort,
    private val activeEpochProvider: () -> Long,
    private val nowElapsedMs: () -> Long = { System.nanoTime() / 1_000_000L },
    private val isCancelledProvider: () -> Boolean = { false },
) {
    suspend fun generate(
        request: HybridInferenceRequest,
        grant: EffectRequest? = null,
    ): HybridInferenceResponse {
        validateRequest(request)
        val (text, observed) = executeModeGuarded(request, grant) {
            transport.generate(request.requestedMode, request.modelId, request.prompt)
        }
        enforceObservedSource(request.requestedMode, observed)
        checkContextCurrent(request.context)
        return HybridInferenceResponse(
            text = text,
            observedSource = observed,
            requestedMode = request.requestedMode,
            configVersion = request.context.configVersion,
        )
    }

    fun stream(
        request: HybridInferenceRequest,
        grant: EffectRequest? = null,
    ): Flow<HybridStreamChunk> = flow {
        validateRequest(request)
        if (request.requestedMode == RequestedSdkMode.ONLY_ON_DEVICE) {
            if (nanoReadinessManager.state.value !is NanoReadinessState.Ready) {
                throw PolicyDeniedException("CAPABILITY_UNAVAILABLE")
            }
            transport.stream(request.requestedMode, request.modelId, request.prompt).collect { chunk ->
                checkContextCurrent(request.context)
                enforceObservedSource(request.requestedMode, chunk.observedSource)
                emit(chunk)
            }
        } else {
            val activeGrant = grant ?: throw PolicyDeniedException("POLICY_DENIED")
            val effect = ScopedEffect.CloudAi(modelId = request.modelId, payloadJson = request.prompt)
            val collected = broker.executeEffect(activeGrant, effect) {
                val out = mutableListOf<HybridStreamChunk>()
                transport.stream(request.requestedMode, request.modelId, request.prompt).collect { chunk ->
                    checkContextCurrent(request.context)
                    out.add(chunk)
                }
                out
            }
            for (chunk in collected) {
                checkContextCurrent(request.context)
                emit(chunk)
            }
        }
    }

    private suspend fun <T> executeModeGuarded(
        request: HybridInferenceRequest,
        grant: EffectRequest?,
        block: suspend () -> T,
    ): T {
        return if (request.requestedMode == RequestedSdkMode.ONLY_ON_DEVICE) {
            if (nanoReadinessManager.state.value !is NanoReadinessState.Ready) {
                throw PolicyDeniedException("CAPABILITY_UNAVAILABLE")
            }
            block()
        } else {
            val activeGrant = grant ?: throw PolicyDeniedException("POLICY_DENIED")
            val effect = ScopedEffect.CloudAi(modelId = request.modelId, payloadJson = request.prompt)
            broker.executeEffect(activeGrant, effect) {
                block()
            }
        }
    }

    private fun validateRequest(request: HybridInferenceRequest) {
        if (request.isSecret) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
        if (request.modelId !in ALLOWED_CLOUD_MODELS) {
            throw PolicyDeniedException("INVALID_INPUT")
        }
        checkContextCurrent(request.context)
        if (request.requestedMode != RequestedSdkMode.ONLY_ON_DEVICE) {
            if (request.inputPolicy.storage == StorageTier.VAULT || request.inputPolicy.egress != EgressPolicy.APPROVED_CLOUD) {
                throw PolicyDeniedException("POLICY_DENIED")
            }
        }
    }

    private fun enforceObservedSource(
        requestedMode: RequestedSdkMode,
        observedSource: ObservedInferenceSource,
    ) {
        if (requestedMode == RequestedSdkMode.ONLY_ON_DEVICE && observedSource != ObservedInferenceSource.ON_DEVICE) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
    }

    private fun checkContextCurrent(ctx: OperationContext) {
        if (!ctx.isCurrent(
                activeEpoch = activeEpochProvider(),
                activeProfileId = ctx.profileId,
                nowElapsedMs = nowElapsedMs(),
                cancelled = isCancelledProvider(),
            )
        ) {
            throw CancellationException("STALE_OPERATION")
        }
    }

    companion object {
        val ALLOWED_CLOUD_MODELS = setOf(
            "gemini-3-flash-preview",
            "gemini-3.1-pro-preview",
            "gemini-3.1-flash-lite-preview",
        )
    }
}
