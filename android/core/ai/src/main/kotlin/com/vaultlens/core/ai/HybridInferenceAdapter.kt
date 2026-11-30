@file:OptIn(PublicPreviewAPI::class)

package com.vaultlens.core.ai

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import com.google.firebase.Firebase
import com.google.firebase.ai.GenerativeModel
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.InferenceSource
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.content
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
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.buffer
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicReference

data class HybridInferenceRequest(
    val context: OperationContext,
    val requestedMode: RequestedSdkMode,
    val modelId: String,
    val prompt: String,
    val inputPolicy: RecordPolicy,
    val isSecret: Boolean = false,
    val imageInput: LocalImageInput? = null,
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

    suspend fun generateWithImage(
        mode: RequestedSdkMode,
        modelId: String,
        prompt: String,
        imageInput: LocalImageInput,
    ): Pair<String, ObservedInferenceSource> = generate(mode, modelId, prompt)

    fun streamWithImage(
        mode: RequestedSdkMode,
        modelId: String,
        prompt: String,
        imageInput: LocalImageInput,
    ): Flow<HybridStreamChunk> = stream(mode, modelId, prompt)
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

    private fun buildModel(mode: RequestedSdkMode, modelId: String): GenerativeModel {
        val ai = Firebase.ai(
            backend = GenerativeBackend.googleAI(),
            useLimitedUseAppCheckTokens = true,
        )
        return ai.generativeModel(
            modelName = modelId,
            onDeviceConfig = OnDeviceConfig(mode = toSdkMode(mode)),
        )
    }

    internal fun decodeValidatedBitmap(imageInput: LocalImageInput): Bitmap {
        if (!imageInput.validateBounds()) {
            throw IllegalArgumentException("INVALID_INPUT")
        }
        val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        runCatching {
            BitmapFactory.decodeByteArray(imageInput.bytes, 0, imageInput.bytes.size, opts)
        }.onFailure {
            throw IllegalArgumentException("INVALID_IMAGE_DECODE", it)
        }
        if (opts.outWidth !in 1..4096 || opts.outHeight !in 1..4096) {
            throw IllegalArgumentException("INVALID_IMAGE_DECODE")
        }
        val decoded = runCatching {
            BitmapFactory.decodeByteArray(imageInput.bytes, 0, imageInput.bytes.size)
        }.getOrNull() ?: throw IllegalArgumentException("INVALID_IMAGE_DECODE")
        if (decoded.width !in 1..4096 || decoded.height !in 1..4096) {
            decoded.recycle()
            throw IllegalArgumentException("INVALID_IMAGE_DECODE")
        }
        return decoded
    }

    override suspend fun generate(
        mode: RequestedSdkMode,
        modelId: String,
        prompt: String,
    ): Pair<String, ObservedInferenceSource> {
        val model = buildModel(mode, modelId)
        val response = model.generateContent(prompt)
        return (response.text ?: "") to mapSource(response.inferenceSource)
    }

    override suspend fun generateWithImage(
        mode: RequestedSdkMode,
        modelId: String,
        prompt: String,
        imageInput: LocalImageInput,
    ): Pair<String, ObservedInferenceSource> {
        val bitmap = withContext(Dispatchers.Default) { decodeValidatedBitmap(imageInput) }
        try {
            val model = buildModel(mode, modelId)
            val multimodalContent = content {
                image(bitmap)
                text(prompt)
            }
            val response = model.generateContent(multimodalContent)
            return (response.text ?: "") to mapSource(response.inferenceSource)
        } finally {
            bitmap.recycle()
        }
    }

    override fun stream(
        mode: RequestedSdkMode,
        modelId: String,
        prompt: String,
    ): Flow<HybridStreamChunk> = flow {
        val model = buildModel(mode, modelId)
        model.generateContentStream(prompt).collect { chunk ->
            emit(
                HybridStreamChunk(
                    textDelta = chunk.text ?: "",
                    observedSource = mapSource(chunk.inferenceSource),
                    isFinal = false,
                )
            )
        }
    }

    override fun streamWithImage(
        mode: RequestedSdkMode,
        modelId: String,
        prompt: String,
        imageInput: LocalImageInput,
    ): Flow<HybridStreamChunk> = flow {
        val bitmap = withContext(Dispatchers.Default) { decodeValidatedBitmap(imageInput) }
        try {
            val model = buildModel(mode, modelId)
            val multimodalContent = content {
                image(bitmap)
                text(prompt)
            }
            model.generateContentStream(multimodalContent).collect { chunk ->
                emit(
                    HybridStreamChunk(
                        textDelta = chunk.text ?: "",
                        observedSource = mapSource(chunk.inferenceSource),
                        isFinal = false,
                    )
                )
            }
        } finally {
            bitmap.recycle()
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
            val img = request.imageInput
            if (img != null) {
                transport.generateWithImage(request.requestedMode, request.modelId, request.prompt, img)
            } else {
                transport.generate(request.requestedMode, request.modelId, request.prompt)
            }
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
    ): Flow<HybridStreamChunk> {
        if (request.requestedMode == RequestedSdkMode.ONLY_ON_DEVICE) {
            return flow {
                validateRequest(request)
                if (nanoReadinessManager.state.value !is NanoReadinessState.Ready) {
                    throw PolicyDeniedException("CAPABILITY_UNAVAILABLE")
                }
                val upstream = request.imageInput?.let { img ->
                    transport.streamWithImage(request.requestedMode, request.modelId, request.prompt, img)
                } ?: transport.stream(request.requestedMode, request.modelId, request.prompt)
                upstream.collect { chunk ->
                    checkContextCurrent(request.context)
                    if (chunk.observedSource == ObservedInferenceSource.UNKNOWN && chunk.textDelta.isEmpty()) {
                        return@collect
                    }
                    enforceObservedSource(request.requestedMode, chunk.observedSource)
                    emit(chunk)
                }
            }
        }

        return channelFlow {
            validateRequest(request)
            val activeGrant = grant ?: throw PolicyDeniedException("POLICY_DENIED")
            val effect = buildCloudEffect(request)
            val holder = object {
                @Volatile
                var activeBrokerJob: Job? = null
            }
            val cancellationCause = AtomicReference<CancellationException?>(null)
            val completionHandle = currentCoroutineContext()[Job]?.invokeOnCompletion { cause ->
                if (cause != null) {
                    val ce = cause as? CancellationException
                        ?: CancellationException("Stream collector cancelled", cause)
                    cancellationCause.set(ce)
                    holder.activeBrokerJob?.cancel(ce)
                }
            }
            try {
                broker.executeEffect(activeGrant, effect) {
                    val brokerJob = currentCoroutineContext()[Job]
                    holder.activeBrokerJob = brokerJob
                    cancellationCause.get()?.let { brokerJob?.cancel(it) }
                    val upstream = request.imageInput?.let { img ->
                        transport.streamWithImage(request.requestedMode, request.modelId, request.prompt, img)
                    } ?: transport.stream(request.requestedMode, request.modelId, request.prompt)
                    upstream.collect { chunk ->
                        checkContextCurrent(request.context)
                        enforceObservedSource(request.requestedMode, chunk.observedSource)
                        send(chunk)
                    }
                }
            } catch (ce: CancellationException) {
                holder.activeBrokerJob?.cancel(ce)
                throw ce
            } finally {
                completionHandle?.dispose()
            }
        }.buffer(Channel.RENDEZVOUS)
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
            val effect = buildCloudEffect(request)
            val holder = object {
                @Volatile
                var activeBrokerJob: Job? = null
            }
            val cancellationCause = AtomicReference<CancellationException?>(null)
            val completionHandle = currentCoroutineContext()[Job]?.invokeOnCompletion { cause ->
                if (cause != null) {
                    val ce = cause as? CancellationException
                        ?: CancellationException("Inference caller cancelled", cause)
                    cancellationCause.set(ce)
                    holder.activeBrokerJob?.cancel(ce)
                }
            }
            try {
                broker.executeEffect(activeGrant, effect) {
                    val brokerJob = currentCoroutineContext()[Job]
                    holder.activeBrokerJob = brokerJob
                    cancellationCause.get()?.let { brokerJob?.cancel(it) }
                    block()
                }
            } catch (ce: CancellationException) {
                holder.activeBrokerJob?.cancel(ce)
                throw ce
            } finally {
                completionHandle?.dispose()
            }
        }
    }

    private fun buildCloudEffect(request: HybridInferenceRequest): ScopedEffect.CloudAi {
        val payloadDescriptor = request.imageInput?.let { img ->
            "${request.prompt}\n[image:${img.mime}:${img.width}x${img.height}:${img.bytes.size}]"
        } ?: request.prompt
        return ScopedEffect.CloudAi(
            modelId = request.modelId,
            payloadJson = payloadDescriptor,
        )
    }

    private fun validateRequest(request: HybridInferenceRequest) {
        if (request.isSecret) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
        if (request.modelId !in ALLOWED_CLOUD_MODELS) {
            throw PolicyDeniedException("INVALID_INPUT")
        }
        request.imageInput?.let { img ->
            if (!img.validateBounds()) {
                throw PolicyDeniedException("INVALID_INPUT")
            }
            if (request.requestedMode != RequestedSdkMode.ONLY_ON_DEVICE && img.isPrivateOrVault) {
                throw PolicyDeniedException("POLICY_DENIED")
            }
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
            "gemini-4-hydrogen",
            "gemini-4-neon",
            "gemini-4-carbon",
            "gemini-4-argon",
            "gemini-3.8-flash",
            "gemini-3.5-flash-lite",
            "gemini-3-flash-preview",
            "gemini-3.1-pro-preview",
            "gemini-3.1-flash-lite-preview",
        )
    }
}
