package com.vaultlens.android.chat

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.vaultlens.core.ai.ChatRunEvent
import com.vaultlens.core.ai.ChatTurnRequest
import com.vaultlens.core.ai.ComposerMode
import com.vaultlens.core.ai.HybridChatOrchestrator
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.policy.DeviceOnlyStore
import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.policy.StrictState
import com.vaultlens.core.ui.chat.ChatThreadSummaryUi
import com.vaultlens.core.ui.chat.ChatTurnUi
import com.vaultlens.core.ui.chat.ChatUiState
import com.vaultlens.core.ui.chat.CitationChipUi
import com.vaultlens.core.ui.chat.ComposerModeOptionUi
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.UUID

class ChatViewModel(
    private val profileId: String,
    private val orchestrator: HybridChatOrchestrator,
    private val deviceOnlyStore: DeviceOnlyStore,
    private val epochStore: PolicyEpochStore,
) : ViewModel() {

    private val _uiState = MutableStateFlow(
        buildInitialState(
            isDeviceOnly = deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED,
            policyEpoch = epochStore.epoch.value,
        )
    )
    val uiState: StateFlow<ChatUiState> = _uiState.asStateFlow()

    private var lastTurnRequest: ChatTurnRequest? = null

    init {
        viewModelScope.launch {
            orchestrator.events.collect { event ->
                event?.let { applyOrchestratorEvent(it) }
            }
        }
    }

    fun onDraftChanged(text: String) {
        _uiState.value = _uiState.value.copy(draftText = text)
    }

    fun onSelectMode(modeId: String) {
        val option = _uiState.value.composerModes.firstOrNull { it.id == modeId } ?: return
        if (option.isLocked) {
            _uiState.value = _uiState.value.copy(
                lockedModeExplanation = option.lockReason ?: "Blocked while Device Only mode is active."
            )
            return
        }
        _uiState.value = _uiState.value.copy(
            selectedModeId = modeId,
            lockedModeExplanation = null,
        )
    }

    fun dismissModeExplanation() {
        _uiState.value = _uiState.value.copy(lockedModeExplanation = null)
    }

    fun onToggleDeviceOnly(enabled: Boolean) {
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                deviceOnlyStore.setDeviceOnlyEnabled(enabled, epochStore, profileId)
            }
            val strict = deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED
            _uiState.value = _uiState.value.copy(
                isDeviceOnly = strict,
                policyEpoch = epochStore.epoch.value,
                composerModes = buildComposerModes(strict, _uiState.value.isVaultUnlocked),
                selectedModeId = if (strict) ComposerMode.AUTO.name else _uiState.value.selectedModeId,
            )
        }
    }

    fun onSend() {
        val current = _uiState.value
        val prompt = current.draftText.trim()
        if (prompt.isEmpty() || current.isGenerating) return

        val userTurn = ChatTurnUi(
            turnId = UUID.randomUUID().toString(),
            isUser = true,
            markdownBody = prompt,
            isStreaming = false,
            observedSource = ObservedInferenceSource.UNKNOWN,
            durationLabel = null,
            citations = emptyList(),
        )
        val mode = ComposerMode.entries.firstOrNull { it.name == current.selectedModeId } ?: ComposerMode.AUTO
        val req = ChatTurnRequest(
            profileId = profileId,
            chatId = current.activeChatId.ifBlank { UUID.randomUUID().toString() },
            prompt = prompt,
            mode = mode,
            strictDeviceOnly = current.isDeviceOnly,
            chatLocalOnly = current.isDeviceOnly,
            vaultActive = current.isVaultUnlocked,
            publicEligible = !current.isDeviceOnly && !current.isVaultUnlocked,
            exactApproval = false,
            fallbackVerified = false,
            cloudReady = !current.isDeviceOnly,
        )
        lastTurnRequest = req
        _uiState.value = current.copy(
            draftText = "",
            turns = current.turns + userTurn,
            isGenerating = true,
            statusAnnouncement = "Generating response",
        )
        viewModelScope.launch {
            withContext(Dispatchers.IO) {
                orchestrator.runTurn(req)
            }
        }
    }

    fun onStop() {
        viewModelScope.launch {
            orchestrator.stop()
        }
    }

    fun onRegenerate() {
        val prev = lastTurnRequest ?: return
        viewModelScope.launch {
            _uiState.value = _uiState.value.copy(isGenerating = true, statusAnnouncement = "Regenerating response")
            withContext(Dispatchers.IO) {
                orchestrator.regenerate(prev)
            }
        }
    }

    private fun applyOrchestratorEvent(event: ChatRunEvent) {
        val current = _uiState.value
        when (event) {
            is ChatRunEvent.Generating -> {
                val updatedTurns = upsertAssistantTurn(
                    current.turns,
                    turnId = event.key.turnId,
                    body = event.previewText,
                    streaming = true,
                    source = event.observedSource,
                    durationLabel = null,
                    citations = emptyList(),
                )
                _uiState.value = current.copy(turns = updatedTurns, isGenerating = true)
            }
            is ChatRunEvent.Completed -> {
                val citations = event.citations.map {
                    CitationChipUi(it.handle, it.evidence.title, isStaleOrRestricted = false)
                }
                val updatedTurns = upsertAssistantTurn(
                    current.turns,
                    turnId = event.key.turnId,
                    body = event.finalText,
                    streaming = false,
                    source = event.trace.observedSource,
                    durationLabel = "${event.trace.totalDurationMs} ms",
                    citations = citations,
                )
                _uiState.value = current.copy(
                    turns = updatedTurns,
                    isGenerating = false,
                    statusAnnouncement = "Response complete via ${event.trace.observedSource.name}",
                )
            }
            is ChatRunEvent.Cancelled -> {
                val updatedTurns = upsertAssistantTurn(
                    current.turns,
                    turnId = event.key.turnId,
                    body = event.partialText.ifBlank { "[Generation stopped]" },
                    streaming = false,
                    source = event.trace.observedSource,
                    durationLabel = null,
                    citations = emptyList(),
                )
                _uiState.value = current.copy(
                    turns = updatedTurns,
                    isGenerating = false,
                    statusAnnouncement = "Generation stopped",
                )
            }
            is ChatRunEvent.Blocked -> {
                _uiState.value = current.copy(
                    isGenerating = false,
                    lockedModeExplanation = "Blocked: ${event.reason}",
                    statusAnnouncement = "Request blocked: ${event.reason}",
                )
            }
            is ChatRunEvent.AwaitingApproval -> {
                _uiState.value = current.copy(
                    isGenerating = false,
                    statusAnnouncement = "Approval required: ${event.reason}",
                )
            }
            is ChatRunEvent.Failed -> {
                _uiState.value = current.copy(
                    isGenerating = false,
                    statusAnnouncement = HybridChatOrchestrator.describeUserFacingError(event.errorCode),
                )
            }
            is ChatRunEvent.Planning,
            is ChatRunEvent.Retrieving -> Unit
        }
    }

    private fun upsertAssistantTurn(
        turns: List<ChatTurnUi>,
        turnId: String,
        body: String,
        streaming: Boolean,
        source: ObservedInferenceSource,
        durationLabel: String?,
        citations: List<CitationChipUi>,
    ): List<ChatTurnUi> {
        val nextTurn = ChatTurnUi(
            turnId = turnId,
            isUser = false,
            markdownBody = body,
            isStreaming = streaming,
            observedSource = source,
            durationLabel = durationLabel,
            citations = citations,
        )
        val idx = turns.indexOfFirst { it.turnId == turnId }
        return if (idx >= 0) {
            turns.toMutableList().apply { set(idx, nextTurn) }
        } else {
            turns + nextTurn
        }
    }

    companion object {
        fun buildComposerModes(isDeviceOnly: Boolean, isVaultUnlocked: Boolean): List<ComposerModeOptionUi> {
            val cloudLockedReason = when {
                isDeviceOnly -> "Locked while Device Only shield is active."
                isVaultUnlocked -> "Cloud modes are disabled while Vault is unlocked."
                else -> null
            }
            val cloudLocked = cloudLockedReason != null
            return listOf(
                ComposerModeOptionUi("AUTO", "Auto", false, false, null),
                ComposerModeOptionUi("PREFER_DEVICE", "Prefer Device", false, false, null),
                ComposerModeOptionUi("SANITIZE_CLOUD", "Sanitize & Cloud", true, cloudLocked, cloudLockedReason),
                ComposerModeOptionUi("PREFER_CLOUD", "Prefer Cloud", true, cloudLocked, cloudLockedReason),
                ComposerModeOptionUi("CLOUD_ONLY", "Cloud Only", true, cloudLocked, cloudLockedReason),
            )
        }

        fun buildInitialState(isDeviceOnly: Boolean, policyEpoch: Long): ChatUiState {
            val defaultChatId = UUID.randomUUID().toString()
            return ChatUiState(
                isDeviceOnly = isDeviceOnly,
                policyEpoch = policyEpoch,
                threads = listOf(ChatThreadSummaryUi(defaultChatId, "Current Field Chat", false, "Now")),
                activeChatId = defaultChatId,
                composerModes = buildComposerModes(isDeviceOnly, isVaultUnlocked = false),
            )
        }
    }
}
