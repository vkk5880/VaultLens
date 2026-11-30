@file:OptIn(PublicPreviewAPI::class)

package com.vaultlens.core.ai

import android.annotation.SuppressLint
import com.google.firebase.ai.FirebaseAI
import com.google.firebase.ai.type.FunctionResponsePart
import com.google.firebase.ai.type.LiveSession
import com.google.firebase.ai.type.PublicPreviewAPI
import com.google.firebase.ai.type.ResponseModality
import com.google.firebase.ai.type.liveAudioConversationConfig
import com.google.firebase.ai.type.liveGenerationConfig
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.OnlineAdapterHandle
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.ScopedEffect
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

enum class LiveSessionState {
    IDLE,
    CONSENT,
    CONNECTING,
    ACTIVE,
    STOPPING,
    CLOSED,
}

interface LiveTransportHandle {
    suspend fun connect(publicOnlyDisclosureAccepted: Boolean)
    suspend fun sendToolResult(callId: String, payload: String)
    suspend fun sendToolResult(
        callId: String,
        payload: String,
        functionName: String,
    ) = sendToolResult(callId, payload)
    suspend fun closeMicAndSocket()
}

/**
 * Production Firebase AI Logic Live API transport adapter using Gemini 3+ models
 * and limited-use App Check tokens.
 */
class FirebaseLiveTransportHandle(
    internal val modelId: String = DEFAULT_LIVE_MODEL_ID,
) : LiveTransportHandle {
    private val mutex = Mutex()
    private val audioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var activeSession: LiveSession? = null
    private var audioJob: Job? = null

    override suspend fun connect(publicOnlyDisclosureAccepted: Boolean) {
        if (!publicOnlyDisclosureAccepted) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
        val ai = FirebaseHybridTransportPort.firebaseAi()
        val session = connectFirstAvailableLiveSession(ai)
        val newAudioJob = audioScope.launch {
            runCatching { startAudioConversationCompat(session) }
        }
        val (previousSession, previousJob) = mutex.withLock {
            val oldSession = activeSession
            val oldJob = audioJob
            activeSession = session
            audioJob = newAudioJob
            oldSession to oldJob
        }
        previousJob?.cancel()
        if (previousSession != null) {
            runCatching { previousSession.stopAudioConversation() }
            runCatching { previousSession.close() }
        }
    }

    private suspend fun connectFirstAvailableLiveSession(ai: FirebaseAI): LiveSession {
        val candidates = listOf(
            modelId,
            DEFAULT_LIVE_MODEL_ID,
            "gemini-live-2.5-flash-preview",
            "gemini-2.0-flash-live-preview-04-09",
        ).distinct()
        var lastError: Throwable? = null
        for (candidate in candidates) {
            try {
                val liveModel = ai.liveModel(
                    modelName = candidate,
                    generationConfig = liveGenerationConfig {
                        responseModality = ResponseModality.AUDIO
                    },
                )
                return liveModel.connect()
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                lastError = t
            }
        }
        throw lastError ?: IllegalStateException("LIVE_MODEL_UNAVAILABLE")
    }

    @SuppressLint("MissingPermission")
    private suspend fun startAudioConversationCompat(session: LiveSession) {
        session.startAudioConversation(
            liveAudioConversationConfig {
                enableInterruptions = true
            }
        )
    }

    override suspend fun sendToolResult(callId: String, payload: String) {
        sendToolResult(callId = callId, payload = payload, functionName = callId)
    }

    override suspend fun sendToolResult(
        callId: String,
        payload: String,
        functionName: String,
    ) {
        val session = mutex.withLock { activeSession }
            ?: throw PolicyDeniedException("POLICY_DENIED")
        val jsonPayload = parseJsonObjectOrWrap(payload)
        val resolvedName = functionName.trim().ifBlank { callId }
        session.sendFunctionResponse(
            listOf(
                FunctionResponsePart(
                    name = resolvedName,
                    response = jsonPayload,
                    id = callId,
                )
            )
        )
    }

    override suspend fun closeMicAndSocket() {
        val (session, jobToCancel) = mutex.withLock {
            val current = activeSession
            val currentJob = audioJob
            activeSession = null
            audioJob = null
            current to currentJob
        }
        jobToCancel?.cancel()
        if (session == null) return
        runCatching { session.stopAudioConversation() }
        runCatching { session.close() }
    }

    private fun parseJsonObjectOrWrap(payload: String): JsonObject {
        val parsed = runCatching { Json.parseToJsonElement(payload) as? JsonObject }.getOrNull()
        return parsed ?: buildJsonObject { put("result", payload) }
    }

    companion object {
        const val DEFAULT_LIVE_MODEL_ID = "gemini-2.5-flash-native-audio-preview-12-2025"
    }
}

/**
 * P1 Live Voice API controller (`liveGateEnabled = true` by default).
 * Explicit state machine `IDLE -> CONSENT -> CONNECTING -> ACTIVE -> STOPPING -> CLOSED`.
 * Capped at 5 minutes and <= 8 read-only public tool calls; cancels and discards late
 * tool callbacks immediately on Stop, DeviceOnly toggle, Vault lock, or backgrounding.
 */
class LiveVoiceSessionController(
    private val broker: NetworkAdmissionBroker,
    private val transport: LiveTransportHandle = FirebaseLiveTransportHandle(),
    @field:Volatile var liveGateEnabled: Boolean = true,
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000L },
    private val modelId: String = (transport as? FirebaseLiveTransportHandle)?.modelId
        ?: FirebaseLiveTransportHandle.DEFAULT_LIVE_MODEL_ID,
) : OnlineAdapterHandle {

    private val _state = MutableStateFlow(LiveSessionState.IDLE)
    val state: StateFlow<LiveSessionState> = _state.asStateFlow()

    private val lifecycleMutex = Mutex()
    private val sessionGeneration = AtomicLong(0L)
    @Volatile
    private var sessionStartMs: Long = 0L
    private val toolCallsUsed = AtomicInteger(0)
    private val cancelledCallIds = ConcurrentHashMap.newKeySet<String>()

    init {
        broker.registerAdapter(this)
    }

    fun requestConsent() {
        if (!liveGateEnabled) throw PolicyDeniedException("CAPABILITY_UNAVAILABLE")
        val current = _state.value
        if (current == LiveSessionState.CONNECTING || current == LiveSessionState.ACTIVE || current == LiveSessionState.STOPPING) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
        _state.value = LiveSessionState.CONSENT
    }

    suspend fun startSession(
        publicOnlyConsentConfirmed: Boolean,
        vaultActive: Boolean,
        grant: EffectRequest,
    ) {
        if (!liveGateEnabled) throw PolicyDeniedException("CAPABILITY_UNAVAILABLE")
        if (!HybridInferenceAdapter.isValidCloudModelId(modelId)) {
            throw PolicyDeniedException("INVALID_INPUT")
        }
        if (!publicOnlyConsentConfirmed || vaultActive || _state.value != LiveSessionState.CONSENT) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
        val gen = lifecycleMutex.withLock {
            if (_state.value != LiveSessionState.CONSENT) {
                throw PolicyDeniedException("POLICY_DENIED")
            }
            _state.value = LiveSessionState.CONNECTING
            sessionGeneration.incrementAndGet()
        }
        try {
            broker.executeEffect(grant, ScopedEffect.CloudAi(modelId, "live-voice-session")) {
                transport.connect(publicOnlyDisclosureAccepted = true)
            }
            lifecycleMutex.withLock {
                if (_state.value != LiveSessionState.CONNECTING || sessionGeneration.get() != gen) {
                    throw PolicyDeniedException("STALE_OPERATION")
                }
                sessionStartMs = nowMs()
                toolCallsUsed.set(0)
                cancelledCallIds.clear()
                _state.value = LiveSessionState.ACTIVE
            }
        } catch (t: Throwable) {
            withContext(NonCancellable) {
                runCatching { transport.closeMicAndSocket() }
                lifecycleMutex.withLock {
                    val abortedWhileConnecting =
                        _state.value != LiveSessionState.CONNECTING || sessionGeneration.get() != gen
                    if (_state.value == LiveSessionState.CONNECTING || _state.value == LiveSessionState.STOPPING) {
                        _state.value = LiveSessionState.CLOSED
                    }
                    if (abortedWhileConnecting) {
                        throw PolicyDeniedException("STALE_OPERATION")
                    }
                }
            }
            throw t
        }
    }

    suspend fun dispatchPublicToolCall(
        callId: String,
        recordPolicy: RecordPolicy,
        isSecret: Boolean,
        resultPayload: String,
        functionName: String = callId,
    ): Boolean {
        if (callId.isBlank()) return false
        if (_state.value != LiveSessionState.ACTIVE) return false
        if (callId in cancelledCallIds) return false
        if (nowMs() - sessionStartMs > MAX_SESSION_DURATION_MS) {
            stop()
            return false
        }
        if (isSecret || recordPolicy.storage == StorageTier.VAULT || recordPolicy.egress != EgressPolicy.APPROVED_CLOUD) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
        if (resultPayload.toByteArray(Charsets.UTF_8).size > MAX_TOOL_PAYLOAD_BYTES) {
            throw PolicyDeniedException("QUOTA")
        }
        if (toolCallsUsed.incrementAndGet() > MAX_TOOL_CALLS_PER_SESSION) {
            throw PolicyDeniedException("QUOTA")
        }
        if (_state.value != LiveSessionState.ACTIVE || callId in cancelledCallIds) {
            return false
        }
        if (functionName == callId) {
            transport.sendToolResult(callId, resultPayload)
        } else {
            transport.sendToolResult(callId, resultPayload, functionName)
        }
        return true
    }

    fun cancelPendingTool(callId: String) {
        if (callId.isNotBlank()) {
            cancelledCallIds.add(callId)
        }
    }

    suspend fun stop() {
        lifecycleMutex.withLock {
            val current = _state.value
            if (current == LiveSessionState.CLOSED || current == LiveSessionState.IDLE) return
            sessionGeneration.incrementAndGet()
            _state.value = LiveSessionState.STOPPING
            runCatching { transport.closeMicAndSocket() }
            _state.value = LiveSessionState.CLOSED
        }
    }

    override suspend fun closeAndDrain() {
        stop()
    }

    companion object {
        const val MAX_SESSION_DURATION_MS = 5L * 60_000L
        const val MAX_TOOL_CALLS_PER_SESSION = 8
        const val MAX_TOOL_PAYLOAD_BYTES = 16 * 1024
    }
}
