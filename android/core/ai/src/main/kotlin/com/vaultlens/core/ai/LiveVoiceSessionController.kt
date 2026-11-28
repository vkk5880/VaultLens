package com.vaultlens.core.ai

import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.OnlineAdapterHandle
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.ScopedEffect
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.util.concurrent.atomic.AtomicInteger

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
    suspend fun closeMicAndSocket()
}

/**
 * P1 Live Voice API controller (`liveGateEnabled = false` by default).
 * Explicit state machine `IDLE -> CONSENT -> CONNECTING -> ACTIVE -> STOPPING -> CLOSED`.
 * Capped at 5 minutes and <= 8 read-only public tool calls; cancels and discards late
 * tool callbacks immediately on Stop, DeviceOnly toggle, Vault lock, or backgrounding.
 */
class LiveVoiceSessionController(
    private val broker: NetworkAdmissionBroker,
    private val transport: LiveTransportHandle,
    val liveGateEnabled: Boolean = false,
    private val nowMs: () -> Long = { System.nanoTime() / 1_000_000L },
) : OnlineAdapterHandle {

    private val _state = MutableStateFlow(LiveSessionState.IDLE)
    val state: StateFlow<LiveSessionState> = _state.asStateFlow()

    private var sessionStartMs: Long = 0L
    private val toolCallsUsed = AtomicInteger(0)
    private val cancelledCallIds = mutableSetOf<String>()

    init {
        broker.registerAdapter(this)
    }

    fun requestConsent() {
        if (!liveGateEnabled) throw PolicyDeniedException("CAPABILITY_UNAVAILABLE")
        _state.value = LiveSessionState.CONSENT
    }

    suspend fun startSession(
        publicOnlyConsentConfirmed: Boolean,
        vaultActive: Boolean,
        grant: EffectRequest,
    ) {
        if (!liveGateEnabled) throw PolicyDeniedException("CAPABILITY_UNAVAILABLE")
        if (!publicOnlyConsentConfirmed || vaultActive || _state.value != LiveSessionState.CONSENT) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
        _state.value = LiveSessionState.CONNECTING
        broker.executeEffect(grant, ScopedEffect.CloudAi("gemini-live", "live-voice-session")) {
            transport.connect(publicOnlyDisclosureAccepted = true)
        }
        sessionStartMs = nowMs()
        toolCallsUsed.set(0)
        cancelledCallIds.clear()
        _state.value = LiveSessionState.ACTIVE
    }

    suspend fun dispatchPublicToolCall(
        callId: String,
        recordPolicy: RecordPolicy,
        isSecret: Boolean,
        resultPayload: String,
    ): Boolean {
        if (_state.value != LiveSessionState.ACTIVE) return false
        if (callId in cancelledCallIds) return false
        if (nowMs() - sessionStartMs > MAX_SESSION_DURATION_MS) {
            stop()
            return false
        }
        if (isSecret || recordPolicy.storage == StorageTier.VAULT || recordPolicy.egress != EgressPolicy.APPROVED_CLOUD) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
        if (toolCallsUsed.incrementAndGet() > MAX_TOOL_CALLS_PER_SESSION) {
            throw PolicyDeniedException("QUOTA")
        }
        if (_state.value != LiveSessionState.ACTIVE || callId in cancelledCallIds) {
            return false
        }
        transport.sendToolResult(callId, resultPayload)
        return true
    }

    fun cancelPendingTool(callId: String) {
        cancelledCallIds.add(callId)
    }

    suspend fun stop() {
        if (_state.value == LiveSessionState.CLOSED || _state.value == LiveSessionState.IDLE) return
        _state.value = LiveSessionState.STOPPING
        runCatching { transport.closeMicAndSocket() }
        _state.value = LiveSessionState.CLOSED
    }

    override suspend fun closeAndDrain() {
        stop()
    }

    companion object {
        const val MAX_SESSION_DURATION_MS = 5L * 60_000L
        const val MAX_TOOL_CALLS_PER_SESSION = 8
    }
}
