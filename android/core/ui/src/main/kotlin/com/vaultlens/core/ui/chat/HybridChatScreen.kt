package com.vaultlens.core.ui.chat

import android.graphics.BitmapFactory
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi
import androidx.compose.material3.adaptive.layout.AnimatedPane
import androidx.compose.material3.adaptive.layout.ListDetailPaneScaffold
import androidx.compose.material3.adaptive.layout.ListDetailPaneScaffoldRole
import androidx.compose.material3.adaptive.layout.ThreePaneScaffoldDestinationItem
import androidx.compose.material3.adaptive.navigation.rememberListDetailPaneScaffoldNavigator
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.RichProposalCaps
import com.vaultlens.core.ui.artifact.ArtifactSelectionKey
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import com.vaultlens.core.ui.theme.LocalReducedMotion
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons
import kotlinx.coroutines.launch

@Immutable
data class ChatThreadSummaryUi(
    val chatId: String,
    val title: String,
    val isVault: Boolean,
    val updatedLabel: String,
    val dateBucket: String? = null,
    val isPinned: Boolean = false,
)

@Immutable
data class ComposerModeOptionUi(
    val id: String,
    val label: String,
    val isCloudCapable: Boolean,
    val isLocked: Boolean,
    val lockReason: String? = null,
)

@Immutable
data class CitationChipUi(
    val handle: String,
    val label: String,
    val isStaleOrRestricted: Boolean,
)

@Immutable
data class ChatTurnUi(
    val turnId: String,
    val isUser: Boolean,
    val markdownBody: String,
    val isStreaming: Boolean,
    val observedSource: ObservedInferenceSource,
    val durationLabel: String?,
    val citations: List<CitationChipUi>,
    val requestedModeLabel: String? = null,
    val routeFallbackReason: String? = null,
    val attachedImageLabel: String? = null,
    val attemptId: String = "",
    val richBlocks: List<RichArtifactBlockUi> = emptyList(),
    val attachedThumbnails: List<ByteArray> = emptyList(),
    val attachedLabels: List<String> = emptyList(),
)

@Immutable
data class SentPayloadItemUi(
    val turnId: String,
    val timestampLabel: String,
    val userPrompt: String,
    val sentToModelText: String,
    val modelOrEngineLabel: String,
    val privacyPostureLabel: String,
    val isZeroCloudEgress: Boolean,
    val redactionCount: Int = 0,
    val groundedSources: List<String> = emptyList(),
)

@Immutable
data class CloudModelChoiceUi(
    val modelId: String?,
    val label: String,
    val subtitle: String = "",
    val family: String = "Primary",
)

@Immutable
data class ChatUiState(
    val isDeviceOnly: Boolean = false,
    val isVaultUnlocked: Boolean = false,
    val nanoReady: Boolean = false,
    val policyEpoch: Long = 0L,
    val threads: List<ChatThreadSummaryUi> = emptyList(),
    val activeChatId: String = "",
    val turns: List<ChatTurnUi> = emptyList(),
    val draftText: String = "",
    val selectedModeId: String = "AUTO",
    val composerModes: List<ComposerModeOptionUi> = emptyList(),
    val isGenerating: Boolean = false,
    val statusAnnouncement: String = "",
    val lockedModeExplanation: String? = null,
    val pendingAttachments: List<PendingAttachmentChipUi> = emptyList(),
    val scopedContext: ScopedContextChipUi? = null,
    val speechGateEnabled: Boolean = false,
    val speechDisabledReason: String = "Voice dictation unavailable on this device",
    val isDictating: Boolean = false,
    val isStrictPending: Boolean = false,
    val dictationStatusLabel: String = "Listening on-device — tap mic to stop",
    val sendDisabledReason: String? = null,
    val activeModelShortLabel: String? = null,
    val sentPayloads: List<SentPayloadItemUi> = emptyList(),
    val selectedCloudModelId: String? = null,
    val cloudModelChoices: List<CloudModelChoiceUi> = emptyList(),
    val signedInEmail: String? = null,
    val isGoogleAuthAvailable: Boolean = true,
    val scanBeforeCloudSend: Boolean = false,
    val speakingTurnId: String? = null,
    val isLiveVoiceEnabled: Boolean = true,
    val isLiveVoiceActive: Boolean = false,
    val liveVoiceStatusLabel: String? = null,
    val localAiProtectedAccessEnabled: Boolean = false,
    val localAiProtectedExpiresLabel: String? = null,
    val showProtectedAiPasswordPrompt: Boolean = false,
    val protectedAiPasswordError: String? = null,
    val isVaultInitialized: Boolean = true,
    val thinkingMode: String = "AUTO",
    val ttsSpeedLabel: String = "1.0x",
)

private val SafetyGreen = Color(0xFF10B981)

internal data class ArtifactWorkspaceFocusBridge(
    val isOpen: Boolean = false,
    val activeBlockId: String? = null,
    val activeTurnId: String? = null,
)

private fun artifactFocusKey(turnId: String, blockId: String): String = "${turnId}_$blockId"

internal val LocalArtifactWorkspaceFocusBridge = compositionLocalOf { ArtifactWorkspaceFocusBridge() }

@OptIn(ExperimentalMaterial3AdaptiveApi::class, ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
fun HybridChatScreen(
    state: ChatUiState,
    onSelectThread: (String) -> Unit,
    onDraftChange: (String) -> Unit,
    onSelectMode: (String) -> Unit,
    onToggleDeviceOnly: (Boolean) -> Unit,
    onSend: () -> Unit,
    onStop: () -> Unit,
    onRegenerate: (String) -> Unit,
    onEditAndResend: (String) -> Unit,
    onSaveAsNote: (String) -> Unit,
    onCitationClick: (String) -> Unit,
    onPickPhoto: () -> Unit,
    onPickDocument: () -> Unit,
    onDismissModeExplanation: () -> Unit,
    modifier: Modifier = Modifier,
    onQuickActionAskLocal: (() -> Unit)? = null,
    onQuickActionImportCsv: (() -> Unit)? = null,
    onQuickActionNewNote: (() -> Unit)? = null,
    onExternalLinkConfirmed: (String) -> Unit = {},
    onCopyTurnOrCode: (String) -> Unit = {},
    evaluateUrlPolicy: ((String, Boolean) -> SafeLinkPolicyDecision)? = null,
    evaluateClipboardPolicy: (() -> SafeClipboardPolicyDecision)? = null,
    onNewChat: (() -> Unit)? = null,
    onRemoveAttachment: (String) -> Unit = {},
    onRemoveScopedContext: () -> Unit = {},
    onStartDictation: () -> Unit = {},
    onOpenArtifactWorkspace: (ArtifactSelectionKey) -> Unit = {},
    onOpenNote: ((String) -> Unit)? = null,
    transcriptListState: LazyListState = rememberLazyListState(),
    isArtifactWorkspaceOpen: Boolean = false,
    activeArtifactBlockId: String? = null,
    onStopDictation: () -> Unit = {},
    onDeleteThread: ((String) -> Unit)? = null,
    activeArtifactTurnId: String? = null,
    onGoogleSignInClick: () -> Unit = {},
    onOpenAccountProfile: () -> Unit = {},
    onSelectCloudModel: (String?) -> Unit = {},
    onTakeCameraPhoto: (() -> Unit)? = null,
    onToggleAttachmentScanMode: (Boolean) -> Unit = {},
    onToggleSpeakTurn: (String, String) -> Unit = { _, _ -> },
    onToggleLiveVoiceSession: () -> Unit = {},
    onToggleProtectedLocalAi: () -> Unit = {},
    onConfirmProtectedLocalAiPassword: (passphrase: String, durationMinutes: Int) -> Unit = { _, _ -> },
    onDismissProtectedLocalAiPrompt: () -> Unit = {},
    onTogglePinThread: (String) -> Unit = {},
    onThreadSearchQueryChange: ((String) -> Unit)? = null,
    onSelectThinkingMode: (String) -> Unit = {},
    onCycleTtsSpeed: () -> Unit = {},
) {
    val trust = LocalTrustColors.current
    val density = LocalDensity.current
    val focusManager = LocalFocusManager.current
    val reducedMotion = LocalReducedMotion.current
    val listState = transcriptListState
    val workspaceFocusBridge = LocalArtifactWorkspaceFocusBridge.current
    val effectiveWorkspaceOpen = isArtifactWorkspaceOpen || workspaceFocusBridge.isOpen
    val effectiveActiveBlockId = activeArtifactBlockId ?: workspaceFocusBridge.activeBlockId
    val effectiveActiveTurnId = activeArtifactTurnId ?: workspaceFocusBridge.activeTurnId
    val artifactFocusRequesters = remember { mutableMapOf<String, FocusRequester>() }
    var lastOpenedArtifactBlockId by remember { mutableStateOf<String?>(null) }
    var lastOpenedArtifactTurnId by remember { mutableStateOf<String?>(null) }
    var wasArtifactWorkspaceOpen by remember { mutableStateOf(effectiveWorkspaceOpen) }

    LaunchedEffect(effectiveWorkspaceOpen, effectiveActiveBlockId, effectiveActiveTurnId) {
        if (effectiveWorkspaceOpen && effectiveActiveBlockId != null) {
            lastOpenedArtifactBlockId = effectiveActiveBlockId
            if (effectiveActiveTurnId != null) {
                lastOpenedArtifactTurnId = effectiveActiveTurnId
            }
        } else if (wasArtifactWorkspaceOpen && !effectiveWorkspaceOpen) {
            val targetBlockId = lastOpenedArtifactBlockId
            val targetTurnId = lastOpenedArtifactTurnId
            if (targetBlockId != null) {
                val findRequester: () -> FocusRequester? = {
                    if (targetTurnId != null) {
                        artifactFocusRequesters[artifactFocusKey(targetTurnId, targetBlockId)]
                    } else {
                        artifactFocusRequesters.entries
                            .firstOrNull { it.key.endsWith("_$targetBlockId") }
                            ?.value
                    }
                }
                var requester = findRequester()
                if (requester == null) {
                    val targetTurnIndex = if (targetTurnId != null) {
                        state.turns.indexOfFirst { it.turnId == targetTurnId }
                    } else {
                        state.turns.indexOfFirst { turn ->
                            turn.richBlocks.any { it.blockId == targetBlockId }
                        }
                    }
                    if (targetTurnIndex >= 0) {
                        runCatching {
                            listState.scrollToItem(targetTurnIndex)
                        }
                        withFrameNanos { }
                        requester = findRequester()
                    }
                }
                runCatching {
                    requester?.requestFocus()
                }
            }
        }
        wasArtifactWorkspaceOpen = effectiveWorkspaceOpen
    }
    val navigator = rememberListDetailPaneScaffoldNavigator<String>(
        initialDestinationHistory = if (state.activeChatId.isNotBlank()) {
            listOf(
                ThreePaneScaffoldDestinationItem(ListDetailPaneScaffoldRole.List),
                ThreePaneScaffoldDestinationItem(ListDetailPaneScaffoldRole.Detail, state.activeChatId),
            )
        } else {
            listOf(ThreePaneScaffoldDestinationItem(ListDetailPaneScaffoldRole.List))
        },
    )
    var previousActiveChatId by remember { mutableStateOf(state.activeChatId) }
    LaunchedEffect(state.activeChatId) {
        if (state.activeChatId != previousActiveChatId) {
            focusManager.clearFocus()
            if (state.activeChatId.isNotBlank()) {
                navigator.navigateTo(ListDetailPaneScaffoldRole.Detail, state.activeChatId)
            }
        }
        previousActiveChatId = state.activeChatId
    }
    val scope = rememberCoroutineScope()
    var showTrustSheet by remember { mutableStateOf(false) }
    var showSentPayloadSheet by remember { mutableStateOf(false) }

    if (showSentPayloadSheet) {
        SentPayloadBottomSheet(
            sentPayloads = state.sentPayloads,
            onDismiss = { showSentPayloadSheet = false },
        )
    }

    if (state.showProtectedAiPasswordPrompt) {
        var passphrase by remember(state.showProtectedAiPasswordPrompt) { mutableStateOf("") }
        var selectedDurationMinutes by remember(state.showProtectedAiPasswordPrompt) { mutableIntStateOf(0) }
        val durationOptions = remember {
            listOf(
                0 to "This Session",
                15 to "15 min",
                60 to "60 min",
            )
        }
        AlertDialog(
            onDismissRequest = onDismissProtectedLocalAiPrompt,
            shape = MaterialTheme.shapes.large,
            modifier = Modifier.testTag("protected_ai_password_dialog"),
            title = {
                Text(
                    text = "Enable Protected Docs for Local AI",
                    style = MaterialTheme.typography.titleLarge,
                    color = trust.primaryInk,
                )
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Text(
                        text = if (state.isVaultInitialized) {
                            "Enter your password to let Local AI search and read all password-protected & Vault documents with zero prompts for this session/time. Protected data stays 100% on-device and is never sent to Cloud."
                        } else {
                            "Create a Vault password to enable protected Local AI access. Protected data stays 100% on-device and is never sent to Cloud."
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.secondaryInk,
                    )
                    OutlinedTextField(
                        value = passphrase,
                        onValueChange = { passphrase = it },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Password,
                            imeAction = ImeAction.Done,
                        ),
                        label = {
                            Text(if (state.isVaultInitialized) "Vault password" else "Create Vault password")
                        },
                        isError = state.protectedAiPasswordError != null,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("protected_ai_password_input"),
                    )
                    state.protectedAiPasswordError?.let { errorMsg ->
                        Text(
                            text = errorMsg,
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.blockedCrimson,
                            modifier = Modifier.testTag("protected_ai_password_error"),
                        )
                    }
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        durationOptions.forEach { (minutes, label) ->
                            FilterChip(
                                selected = selectedDurationMinutes == minutes,
                                onClick = { selectedDurationMinutes = minutes },
                                label = { Text(label) },
                                modifier = Modifier.testTag("protected_ai_duration_$minutes"),
                            )
                        }
                    }
                }
            },
            dismissButton = {
                TextButton(
                    onClick = onDismissProtectedLocalAiPrompt,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("protected_ai_cancel_btn"),
                ) {
                    Text("Cancel")
                }
            },
            confirmButton = {
                FilledTonalButton(
                    onClick = { onConfirmProtectedLocalAiPassword(passphrase, selectedDurationMinutes) },
                    enabled = passphrase.isNotEmpty(),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("protected_ai_confirm_btn"),
                ) {
                    Text("Enable Local AI Access")
                }
            },
        )
    }

    if (showTrustSheet) {
        val trustSheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(
            onDismissRequest = { showTrustSheet = false },
            sheetState = trustSheetState,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "Privacy & Engine Trust Controls",
                        style = MaterialTheme.typography.titleMedium,
                        modifier = Modifier.weight(1f),
                    )
                    TextButton(
                        onClick = { showTrustSheet = false },
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("trust_sheet_close_btn"),
                    ) { Text("Close") }
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Device Only Mode", style = MaterialTheme.typography.bodyLarge)
                        Text(
                            text = if (state.isDeviceOnly) "Device Only — Zero cloud egress" else "Hybrid Online — Approval gated",
                            style = MaterialTheme.typography.labelMedium,
                            color = if (state.isDeviceOnly) trust.onDeviceTeal else trust.approvedCloudSky,
                        )
                    }
                    Switch(
                        checked = state.isDeviceOnly,
                        enabled = !state.isStrictPending && (state.nanoReady || state.isDeviceOnly),
                        onCheckedChange = { onToggleDeviceOnly(it) },
                        modifier = Modifier
                            .semantics { contentDescription = "Device Only Mode" }
                            .testTag("trust_sheet_device_only_switch"),
                    )
                }
                if (!state.nanoReady) {
                    Text(
                        text = "On-Device Mode disabled — Gemini Nano 4 is not supported on this device. Routing directly to Cloud.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.deviceOnlyAmber,
                        modifier = Modifier.testTag("trust_sheet_nano_unavailable_helper"),
                    )
                }
                Text("Security Policy v${state.policyEpoch}", style = MaterialTheme.typography.labelMedium)
                Text(
                    text = if (state.nanoReady) "Gemini Nano: Ready Offline" else "Gemini Nano: Unavailable on this device",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (state.nanoReady) trust.onDeviceTeal else trust.mutedMetadata,
                )
                if (state.isDeviceOnly) {
                    AssistChip(
                        onClick = {
                            onToggleDeviceOnly(false)
                            showTrustSheet = false
                        },
                        enabled = !state.isStrictPending,
                        leadingIcon = {
                            Icon(
                                imageVector = VaultIcons.Cloud,
                                contentDescription = null,
                                tint = trust.approvedCloudSky,
                                modifier = Modifier.size(18.dp),
                            )
                        },
                        label = { Text("Switch to Hybrid Online") },
                        modifier = Modifier
                            .sizeIn(minHeight = 48.dp)
                            .testTag("trust_sheet_switch_hybrid_chip"),
                    )
                }
            }
        }
    }

    Column(modifier = modifier.fillMaxSize()) {
        state.lockedModeExplanation?.let { explanation ->
            Card(
                colors = CardDefaults.cardColors(containerColor = trust.deviceOnlyContainer),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(8.dp)
                    .testTag("locked_mode_explanation"),
            ) {
                Row(
                    modifier = Modifier.padding(12.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(explanation, color = trust.primaryInk, modifier = Modifier.weight(1f))
                    TextButton(
                        onClick = onDismissModeExplanation,
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                    ) { Text("OK") }
                }
            }
        }

        ListDetailPaneScaffold(
            directive = navigator.scaffoldDirective,
            value = navigator.scaffoldValue,
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            listPane = {
            AnimatedPane {
                var threadQuery by remember { mutableStateOf("") }
                val visibleThreads = remember(state.threads, state.isVaultUnlocked, threadQuery, onThreadSearchQueryChange) {
                    val q = threadQuery.trim().lowercase()
                    state.threads.filter { thread ->
                        (!thread.isVault || state.isVaultUnlocked) &&
                            (q.isEmpty() || onThreadSearchQueryChange != null || thread.title.lowercase().contains(q))
                    }
                }
                val groupedThreads = remember(visibleThreads) {
                    val bucketOrder = listOf("Pinned", "Today", "Previous 7 Days", "Older", "Saved")
                    val grouped = visibleThreads.groupBy { resolveThreadDateBucket(it) }
                    val ordered = bucketOrder.mapNotNull { bucket ->
                        grouped[bucket]?.takeIf { it.isNotEmpty() }?.let { bucket to it }
                    }
                    val extras = grouped.entries
                        .filter { (bucket, items) -> bucket !in bucketOrder && items.isNotEmpty() }
                        .map { it.key to it.value }
                    ordered + extras
                }

                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    val showBackToChat = state.activeChatId.isNotBlank() &&
                        (navigator.scaffoldDirective.maxHorizontalPartitions == 1 || navigator.canNavigateBack())

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            if (showBackToChat) {
                                IconButton(
                                    onClick = {
                                        focusManager.clearFocus()
                                        scope.launch {
                                            navigator.navigateTo(ListDetailPaneScaffoldRole.Detail, state.activeChatId)
                                        }
                                    },
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("threads_back_to_chat_btn"),
                                ) {
                                    Icon(
                                        imageVector = VaultIcons.Back,
                                        contentDescription = "Back to chat",
                                        tint = trust.primaryInk,
                                    )
                                }
                            }
                            Text("Threads", style = MaterialTheme.typography.titleLarge, color = trust.primaryInk)
                        }
                        FilledTonalButton(
                            onClick = {
                                focusManager.clearFocus()
                                onNewChat?.invoke()
                                scope.launch {
                                    navigator.navigateTo(ListDetailPaneScaffoldRole.Detail)
                                }
                            },
                            enabled = onNewChat != null,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("chat_new_chat_btn"),
                        ) {
                            Icon(
                                imageVector = VaultIcons.Add,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                            Text(" New Chat")
                        }
                    }

                    OutlinedTextField(
                        value = threadQuery,
                        onValueChange = {
                            threadQuery = it
                            onThreadSearchQueryChange?.invoke(it)
                        },
                        singleLine = true,
                        label = { Text("Filter chats") },
                        leadingIcon = {
                            Icon(
                                imageVector = VaultIcons.Search,
                                contentDescription = null,
                                modifier = Modifier.size(18.dp),
                            )
                        },
                        trailingIcon = if (threadQuery.isNotEmpty()) {
                            {
                                IconButton(
                                    onClick = {
                                        threadQuery = ""
                                        onThreadSearchQueryChange?.invoke("")
                                    },
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                                ) {
                                    Icon(
                                        imageVector = VaultIcons.Close,
                                        contentDescription = "Clear thread filter",
                                    )
                                }
                            }
                        } else null,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("chat_thread_search_input"),
                    )

                    if (groupedThreads.isEmpty()) {
                        Text(
                            text = if (threadQuery.isNotBlank()) "No chats match \"$threadQuery\"" else "No conversations yet",
                            style = MaterialTheme.typography.bodyMedium,
                            color = trust.mutedMetadata,
                        )
                    } else {
                        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            groupedThreads.forEach { (bucket, itemsInBucket) ->
                                item(key = "bucket_$bucket") {
                                    Text(
                                        text = bucket,
                                        style = MaterialTheme.typography.labelLarge,
                                        color = trust.mutedMetadata,
                                        modifier = Modifier
                                            .padding(top = 4.dp)
                                            .testTag("thread_bucket_header_$bucket"),
                                    )
                                }
                                items(itemsInBucket, key = { it.chatId }) { thread ->
                                    Card(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .sizeIn(minHeight = 48.dp)
                                            .clickable(role = Role.Button) {
                                                focusManager.clearFocus()
                                                onSelectThread(thread.chatId)
                                                scope.launch {
                                                    navigator.navigateTo(
                                                        ListDetailPaneScaffoldRole.Detail,
                                                        thread.chatId,
                                                    )
                                                }
                                            },
                                        colors = CardDefaults.cardColors(
                                            containerColor = if (thread.chatId == state.activeChatId) trust.responseSurface else trust.surfaceContainer
                                        ),
                                    ) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Column(
                                                modifier = Modifier
                                                    .weight(1f)
                                                    .padding(12.dp),
                                            ) {
                                                Text(thread.title, color = trust.primaryInk)
                                                Text(
                                                    text = "${if (thread.isVault) "VAULT · " else ""}${thread.updatedLabel}",
                                                    style = MaterialTheme.typography.labelMedium,
                                                    color = trust.mutedMetadata,
                                                )
                                            }
                                            IconButton(
                                                onClick = { onTogglePinThread(thread.chatId) },
                                                modifier = Modifier
                                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                    .testTag("pin_thread_${thread.chatId}"),
                                            ) {
                                                Icon(
                                                    imageVector = ThreadPinIcon,
                                                    contentDescription = if (thread.isPinned) "Unpin ${thread.title}" else "Pin ${thread.title}",
                                                    tint = if (thread.isPinned) trust.onDeviceTeal else trust.mutedMetadata,
                                                )
                                            }
                                            if (onDeleteThread != null) {
                                                IconButton(
                                                    onClick = { onDeleteThread(thread.chatId) },
                                                    modifier = Modifier
                                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                        .testTag("delete_thread_${thread.chatId}"),
                                                ) {
                                                    Icon(
                                                        imageVector = VaultIcons.Delete,
                                                        contentDescription = "Delete ${thread.title}",
                                                        tint = trust.mutedMetadata,
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        },
        detailPane = {
            AnimatedPane {
                val bottomThresholdPx = with(density) { 72.dp.roundToPx() }
                val isNearBottom by remember(listState, bottomThresholdPx) {
                    derivedStateOf {
                        val info = listState.layoutInfo
                        val total = info.totalItemsCount
                        if (total == 0 || !listState.canScrollForward) {
                            true
                        } else {
                            val last = info.visibleItemsInfo.lastOrNull()
                            last != null &&
                                last.index == total - 1 &&
                                (last.offset + last.size - info.viewportEndOffset) <= bottomThresholdPx
                        }
                    }
                }

                val lastTurn = state.turns.lastOrNull()
                val lastTurnKey = lastTurn?.let { "${it.turnId}:${it.markdownBody.length}:${it.isStreaming}" }
                LaunchedEffect(state.turns.size, lastTurnKey) {
                    if (state.turns.isNotEmpty() && isNearBottom) {
                        if (lastTurn?.isStreaming == true) {
                            listState.scrollToItem(state.turns.lastIndex, scrollOffset = 100_000)
                        } else if (reducedMotion) {
                            listState.scrollToItem(state.turns.lastIndex)
                        } else {
                            listState.animateScrollToItem(state.turns.lastIndex)
                        }
                    }
                }

                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .imePadding()
                        .padding(12.dp),
                ) {
                    val canBackToThreads = navigator.canNavigateBack()
                    val selectedModeOpt = state.composerModes.firstOrNull { it.id == state.selectedModeId }
                    val isOnDeviceHybridMode = state.selectedModeId == "ON_DEVICE" ||
                        state.selectedModeId == "ONLY_DEVICE" ||
                        state.selectedModeId == "PREFER_DEVICE" ||
                        (selectedModeOpt != null && !selectedModeOpt.isCloudCapable && selectedModeOpt.id != "AUTO")
                    val isSanitizeHybridMode = state.selectedModeId == "SANITIZE_CLOUD"
                    val isGreenTrustPill = state.isDeviceOnly || isOnDeviceHybridMode || isSanitizeHybridMode
                    val selectedCloudChoiceLabel = if (
                        !state.isDeviceOnly &&
                        !state.isVaultUnlocked &&
                        (state.selectedModeId in setOf("PREFER_CLOUD", "CLOUD_ONLY") || (state.selectedModeId == "AUTO" && !state.nanoReady)) &&
                        state.selectedCloudModelId != null
                    ) {
                        state.cloudModelChoices.firstOrNull { it.modelId == state.selectedCloudModelId }?.label
                            ?: when (state.selectedCloudModelId) {
                                "gemini-3-flash-preview" -> "Gemini 3 Flash"
                                "gemini-3.1-pro-preview" -> "Gemini 3.1 Pro"
                                "gemini-3.1-flash-lite-preview" -> "Gemini 3.1 Flash-Lite"
                                "gemini-4-hydrogen" -> "Gemini 4 Hydrogen (Fast)"
                                "gemini-4-neon" -> "Gemini 4 Neon (Balanced)"
                                "gemini-4-carbon" -> "Gemini 4 Carbon (Pro)"
                                else -> state.selectedCloudModelId
                            }
                    } else {
                        null
                    }
                    val primaryTrustLabel = when {
                        state.isDeviceOnly -> "Device Only Shield"
                        isOnDeviceHybridMode -> "Hybrid · On-Device Nano"
                        isSanitizeHybridMode -> state.activeModelShortLabel ?: "Hybrid · Sanitize & Cloud"
                        !state.nanoReady && state.selectedModeId == "AUTO" ->
                            state.activeModelShortLabel ?: selectedCloudChoiceLabel ?: "Auto · Cloud"
                        else -> state.activeModelShortLabel ?: selectedCloudChoiceLabel ?: "Hybrid Online"
                    }

                    // Compact 4-slot Top Header: [Threads] · [Privacy / Model Pill] · [Sent Inspector] · [Google Profile]
                    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                        val isCompactHeader = maxWidth < 420.dp
                        val activeEmail = state.signedInEmail?.trim()?.takeIf { it.isNotEmpty() }
                        val chipHorizontalPadding = if (isCompactHeader) 8.dp else 10.dp

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(if (isCompactHeader) 6.dp else 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (canBackToThreads) {
                                Surface(
                                    onClick = {
                                        focusManager.clearFocus()
                                        scope.launch {
                                            navigator.navigateBack()
                                        }
                                    },
                                    shape = CircleShape,
                                    color = trust.surfaceContainerHigh,
                                    border = BorderStroke(1.dp, trust.outlineSubtle),
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("chat_threads_btn"),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = chipHorizontalPadding, vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        Icon(
                                            imageVector = VaultIcons.Chats,
                                            contentDescription = null,
                                            tint = trust.primaryInk,
                                            modifier = Modifier.size(16.dp),
                                        )
                                        Text(
                                            text = "Threads",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = trust.primaryInk,
                                            maxLines = 1,
                                        )
                                    }
                                }
                            }

                            Box(
                                modifier = Modifier
                                    .weight(1f, fill = false)
                                    .testTag("chat_header_privacy_pill"),
                            ) {
                                val canToggleTrustPill = state.nanoReady || state.isDeviceOnly
                                Surface(
                                    onClick = { if (canToggleTrustPill) showTrustSheet = true },
                                    enabled = canToggleTrustPill,
                                    shape = CircleShape,
                                    color = if (isGreenTrustPill) trust.onDeviceContainer else trust.approvedCloudContainer,
                                    border = BorderStroke(
                                        1.dp,
                                        if (isGreenTrustPill) trust.onDeviceBorder else trust.approvedCloudBorder,
                                    ),
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("trust_pill"),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(
                                            horizontal = if (isCompactHeader) 9.dp else 12.dp,
                                            vertical = if (isCompactHeader) 6.dp else 8.dp,
                                        ),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                                    ) {
                                        if (state.isDeviceOnly) {
                                            Box(
                                                modifier = Modifier
                                                    .size(8.dp)
                                                    .background(SafetyGreen, CircleShape)
                                                    .testTag("trust_pill_safety_dot"),
                                            )
                                            Icon(
                                                imageVector = VaultIcons.Shield,
                                                contentDescription = null,
                                                tint = trust.onDeviceTeal,
                                                modifier = Modifier
                                                    .size(16.dp)
                                                    .testTag("trust_pill_shield_icon"),
                                            )
                                        } else {
                                            val onlineIcon = when {
                                                isOnDeviceHybridMode -> VaultIcons.Shield
                                                isSanitizeHybridMode -> VaultIcons.Sparkle
                                                else -> VaultIcons.Cloud
                                            }
                                            val onlineTint = if (isGreenTrustPill) trust.onDeviceTeal else trust.approvedCloudSky
                                            Icon(
                                                imageVector = onlineIcon,
                                                contentDescription = null,
                                                tint = onlineTint,
                                                modifier = Modifier
                                                    .size(16.dp)
                                                    .testTag("trust_pill_mode_icon"),
                                            )
                                        }

                                        if (isCompactHeader) {
                                            Column(
                                                modifier = Modifier.weight(1f, fill = false),
                                                verticalArrangement = Arrangement.spacedBy(1.dp),
                                            ) {
                                                Text(
                                                    text = primaryTrustLabel,
                                                    color = if (isGreenTrustPill) trust.onDeviceTeal else trust.approvedCloudSky,
                                                    style = MaterialTheme.typography.labelMedium,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                if (state.isDeviceOnly) {
                                                    Text(
                                                        text = if (state.nanoReady) "Nano Ready" else "Local Only",
                                                        color = if (state.nanoReady) trust.onDeviceTeal else trust.mutedMetadata,
                                                        style = MaterialTheme.typography.labelSmall,
                                                        maxLines = 1,
                                                        overflow = TextOverflow.Ellipsis,
                                                    )
                                                }
                                            }
                                        } else {
                                            FlowRow(
                                                modifier = Modifier.weight(1f, fill = false),
                                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                                verticalArrangement = Arrangement.spacedBy(2.dp),
                                            ) {
                                                Text(
                                                    text = primaryTrustLabel,
                                                    color = if (isGreenTrustPill) trust.onDeviceTeal else trust.approvedCloudSky,
                                                    style = MaterialTheme.typography.labelMedium,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                                if (state.isDeviceOnly) {
                                                    Text(
                                                        text = if (state.nanoReady) "Nano Ready" else "Local Only",
                                                        color = if (state.nanoReady) trust.onDeviceTeal else trust.mutedMetadata,
                                                        style = MaterialTheme.typography.labelSmall,
                                                        maxLines = 1,
                                                    )
                                                }
                                            }
                                        }

                                        if (!state.nanoReady && !state.isDeviceOnly) {
                                            Icon(
                                                imageVector = VaultIcons.VaultLocked,
                                                contentDescription = null,
                                                tint = trust.mutedMetadata,
                                                modifier = Modifier.size(14.dp),
                                            )
                                        }
                                    }
                                }
                            }

                            val sentLabel = if (state.sentPayloads.isEmpty()) {
                                "Sent"
                            } else {
                                "Sent (${state.sentPayloads.size})"
                            }
                            Surface(
                                onClick = { showSentPayloadSheet = true },
                                shape = CircleShape,
                                color = if (state.sentPayloads.isNotEmpty()) trust.onDeviceContainer else trust.surfaceContainerHigh,
                                border = BorderStroke(
                                    1.dp,
                                    if (state.sentPayloads.isNotEmpty()) trust.onDeviceBorder else trust.outlineSubtle,
                                ),
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("chat_inspect_sent_btn"),
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = chipHorizontalPadding, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Icon(
                                        imageVector = VaultIcons.Eye,
                                        contentDescription = null,
                                        tint = if (state.sentPayloads.isNotEmpty()) trust.onDeviceTeal else trust.primaryInk,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Text(
                                        text = sentLabel,
                                        style = MaterialTheme.typography.labelMedium,
                                        color = trust.primaryInk,
                                        maxLines = 1,
                                    )
                                }
                            }

                            if (activeEmail == null) {
                                Surface(
                                    onClick = onGoogleSignInClick,
                                    shape = CircleShape,
                                    color = trust.surfaceContainerHigh,
                                    border = BorderStroke(1.dp, trust.outlineSubtle),
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("chat_top_google_profile_btn"),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = chipHorizontalPadding, vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        Icon(
                                            imageVector = HeaderAccountIcon,
                                            contentDescription = null,
                                            tint = if (state.isGoogleAuthAvailable) trust.primaryInk else trust.mutedMetadata,
                                            modifier = Modifier.size(15.dp),
                                        )
                                        Text(
                                            text = "Sign in",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = if (state.isGoogleAuthAvailable) trust.primaryInk else trust.mutedMetadata,
                                            maxLines = 1,
                                        )
                                    }
                                }
                            } else {
                                val initial = activeEmail.first().uppercase()
                                val shortPrefix = activeEmail.substringBefore('@').ifBlank { activeEmail }
                                Surface(
                                    onClick = onOpenAccountProfile,
                                    shape = CircleShape,
                                    color = trust.surfaceContainerHigh,
                                    border = BorderStroke(1.dp, trust.approvedCloudBorder),
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .widthIn(max = if (isCompactHeader) 104.dp else 160.dp)
                                        .testTag("chat_top_google_profile_btn"),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = chipHorizontalPadding, vertical = 8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                                    ) {
                                        Box(
                                            contentAlignment = Alignment.Center,
                                            modifier = Modifier
                                                .size(22.dp)
                                                .background(trust.approvedCloudContainer, CircleShape),
                                        ) {
                                            Text(
                                                text = initial,
                                                style = MaterialTheme.typography.labelSmall,
                                                color = trust.approvedCloudSky,
                                                maxLines = 1,
                                            )
                                        }
                                        Text(
                                            text = shortPrefix,
                                            style = MaterialTheme.typography.labelMedium,
                                            color = trust.primaryInk,
                                            maxLines = 1,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                    }
                                }
                            }
                        }
                    }

                    if (state.isDeviceOnly) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 6.dp),
                            horizontalArrangement = Arrangement.Start,
                        ) {
                            AssistChip(
                                onClick = { onToggleDeviceOnly(false) },
                                enabled = !state.isStrictPending,
                                leadingIcon = {
                                    Icon(
                                        imageVector = VaultIcons.Cloud,
                                        contentDescription = null,
                                        tint = trust.approvedCloudSky,
                                        modifier = Modifier.size(16.dp),
                                    )
                                },
                                label = { Text("Switch to Hybrid Online") },
                                modifier = Modifier
                                    .sizeIn(minHeight = 48.dp)
                                    .testTag("status_switch_hybrid_chip"),
                            )
                        }
                    }

                    if (state.statusAnnouncement.isNotBlank()) {
                        Text(
                            text = state.statusAnnouncement,
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.mutedMetadata,
                            modifier = Modifier
                                .padding(top = 4.dp)
                                .semantics { liveRegion = LiveRegionMode.Polite },
                        )
                    }

                    Spacer(modifier = Modifier.height(8.dp))

                    Box(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth(),
                        contentAlignment = Alignment.TopCenter,
                    ) {
                        if (state.turns.isEmpty()) {
                            ChatWelcomeZeroState(
                                isDeviceOnly = state.isDeviceOnly,
                                onAskLocal = {
                                    if (onQuickActionAskLocal != null) {
                                        onQuickActionAskLocal()
                                    } else {
                                        val localModeId = state.composerModes
                                            .firstOrNull { it.id == "ONLY_DEVICE" || it.id == "PREFER_DEVICE" }
                                            ?.id
                                            ?: "PREFER_DEVICE"
                                        onSelectMode(localModeId)
                                    }
                                },
                                onAddDocument = onPickDocument,
                                onAnalyzeCsv = {
                                    if (onQuickActionImportCsv != null) {
                                        onQuickActionImportCsv()
                                    } else {
                                        onPickDocument()
                                    }
                                },
                                onCaptureNote = { onQuickActionNewNote?.invoke() },
                                modifier = Modifier.widthIn(max = 760.dp),
                            )
                        } else {
                            LazyColumn(
                                state = listState,
                                modifier = Modifier
                                    .widthIn(max = 760.dp)
                                    .fillMaxSize()
                                    .testTag("chat_transcript_list"),
                                contentPadding = PaddingValues(vertical = 8.dp),
                                verticalArrangement = Arrangement.spacedBy(20.dp),
                            ) {
                                items(state.turns, key = { it.turnId }) { turn ->
                                    if (turn.isUser) {
                                        UserTurnBubble(turn = turn)
                                    } else {
                                        AssistantEditorialTurn(
                                            turn = turn,
                                            activeChatId = state.activeChatId,
                                            isDeviceOnly = state.isDeviceOnly,
                                            onStop = onStop,
                                            onRegenerate = { onRegenerate(turn.turnId) },
                                            onEditAndResend = { onEditAndResend(turn.turnId) },
                                            onSaveAsNote = { onSaveAsNote(turn.turnId) },
                                            onCitationClick = onCitationClick,
                                            onExternalLinkConfirmed = onExternalLinkConfirmed,
                                            onCopyCodeOrTurn = onCopyTurnOrCode,
                                            evaluateUrlPolicy = evaluateUrlPolicy,
                                            evaluateClipboardPolicy = evaluateClipboardPolicy,
                                            onOpenArtifactWorkspace = { key ->
                                                lastOpenedArtifactTurnId = key.turnId
                                                lastOpenedArtifactBlockId = key.blockId
                                                onOpenArtifactWorkspace(key)
                                            },
                                            onOpenNote = onOpenNote,
                                            artifactFocusRequesters = artifactFocusRequesters,
                                            isSpeakingThisTurn = state.speakingTurnId == turn.turnId,
                                            onToggleSpeak = { onToggleSpeakTurn(turn.turnId, turn.markdownBody) },
                                            ttsSpeedLabel = state.ttsSpeedLabel,
                                            onCycleTtsSpeed = onCycleTtsSpeed,
                                        )
                                    }
                                }
                            }

                            if (!isNearBottom) {
                                Surface(
                                    onClick = {
                                        scope.launch {
                                            if (reducedMotion) {
                                                listState.scrollToItem(state.turns.lastIndex, scrollOffset = 100_000)
                                            } else {
                                                listState.animateScrollToItem(state.turns.lastIndex, scrollOffset = 100_000)
                                            }
                                        }
                                    },
                                    shape = CircleShape,
                                    color = trust.surfaceContainerHighest,
                                    shadowElevation = 3.dp,
                                    border = BorderStroke(1.dp, trust.outlineStrong),
                                    modifier = Modifier
                                        .align(Alignment.BottomEnd)
                                        .padding(end = 12.dp, bottom = 8.dp)
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("chat_jump_to_latest_pill"),
                                ) {
                                    Text(
                                        text = "Jump to latest",
                                        style = MaterialTheme.typography.labelLarge,
                                        color = trust.primaryInk,
                                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 12.dp),
                                    )
                                }
                            }
                        }
                    }

                    Spacer(modifier = Modifier.height(8.dp))

                    if (state.isLiveVoiceActive || !state.liveVoiceStatusLabel.isNullOrBlank()) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(bottom = 6.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Surface(
                                shape = MaterialTheme.shapes.medium,
                                color = if (state.isLiveVoiceActive) trust.approvedCloudContainer else trust.surfaceContainerHigh,
                                border = BorderStroke(
                                    1.dp,
                                    if (state.isLiveVoiceActive) trust.approvedCloudBorder else trust.outlineSubtle,
                                ),
                                modifier = Modifier
                                    .widthIn(max = 760.dp)
                                    .fillMaxWidth()
                                    .semantics { liveRegion = LiveRegionMode.Polite }
                                    .testTag("chat_live_voice_banner"),
                            ) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 14.dp, vertical = 6.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Row(
                                        modifier = Modifier.weight(1f),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Icon(
                                            imageVector = VaultIcons.Sparkle,
                                            contentDescription = null,
                                            tint = if (state.isLiveVoiceActive) trust.approvedCloudSky else trust.mutedMetadata,
                                            modifier = Modifier.size(16.dp),
                                        )
                                        Text(
                                            text = state.liveVoiceStatusLabel?.takeIf { it.isNotBlank() }
                                                ?: "Gemini Live Voice Active",
                                            style = MaterialTheme.typography.labelLarge,
                                            color = if (state.isLiveVoiceActive) trust.approvedCloudSky else trust.primaryInk,
                                        )
                                    }
                                    if (state.isLiveVoiceActive) {
                                        TextButton(
                                            onClick = onToggleLiveVoiceSession,
                                            modifier = Modifier
                                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                .testTag("chat_live_voice_end_btn"),
                                        ) {
                                            Text("End Live")
                                        }
                                    }
                                }
                            }
                        }
                    }

                    Box(
                        modifier = Modifier.fillMaxWidth(),
                        contentAlignment = Alignment.Center,
                    ) {
                        ChatComposerCard(
                            draftText = state.draftText,
                            isDeviceOnly = state.isDeviceOnly,
                            isVaultUnlocked = state.isVaultUnlocked,
                            isGenerating = state.isGenerating,
                            selectedModeId = state.selectedModeId,
                            composerModes = state.composerModes,
                            onDraftChange = onDraftChange,
                            onSelectMode = onSelectMode,
                            onSend = onSend,
                            onStop = onStop,
                            onPickPhoto = onPickPhoto,
                            onPickDocument = onPickDocument,
                            pendingAttachments = state.pendingAttachments,
                            scopedContext = state.scopedContext,
                            speechGateEnabled = state.speechGateEnabled,
                            speechDisabledReason = state.speechDisabledReason,
                            onRemoveAttachment = onRemoveAttachment,
                            onRemoveScopedContext = onRemoveScopedContext,
                            onStartDictation = onStartDictation,
                            isDictating = state.isDictating,
                            onStopDictation = onStopDictation,
                            dictationStatusLabel = state.dictationStatusLabel,
                            sendDisabledReason = state.sendDisabledReason,
                            selectedCloudModelId = state.selectedCloudModelId,
                            cloudModelChoices = state.cloudModelChoices,
                            onSelectCloudModel = onSelectCloudModel,
                            nanoReady = state.nanoReady,
                            scanBeforeCloudSend = state.scanBeforeCloudSend,
                            onToggleAttachmentScanMode = onToggleAttachmentScanMode,
                            onTakeCameraPhoto = onTakeCameraPhoto,
                            isLiveVoiceEnabled = state.isLiveVoiceEnabled,
                            isLiveVoiceActive = state.isLiveVoiceActive,
                            onToggleLiveVoiceSession = onToggleLiveVoiceSession,
                            localAiProtectedAccessEnabled = state.localAiProtectedAccessEnabled,
                            localAiProtectedExpiresLabel = state.localAiProtectedExpiresLabel,
                            onToggleProtectedLocalAi = onToggleProtectedLocalAi,
                            thinkingMode = state.thinkingMode,
                            onSelectThinkingMode = onSelectThinkingMode,
                            modifier = Modifier.widthIn(max = 760.dp),
                        )
                    }
                }
            }
        },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun SentPayloadBottomSheet(
    sentPayloads: List<SentPayloadItemUi>,
    onDismiss: () -> Unit,
) {
    val trust = LocalTrustColors.current
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheetState,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 20.dp, vertical = 12.dp)
                .testTag("sent_payload_sheet"),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "Sent to AI Inspector",
                        style = MaterialTheme.typography.titleLarge,
                        color = trust.primaryInk,
                    )
                    Text(
                        text = "Exact prompts & context transmitted in this chat",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.mutedMetadata,
                    )
                }
                TextButton(
                    onClick = onDismiss,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("sent_payload_sheet_close_btn"),
                ) {
                    Text("Close")
                }
            }

            if (sentPayloads.isEmpty()) {
                Surface(
                    shape = MaterialTheme.shapes.medium,
                    color = trust.surfaceContainer,
                    border = BorderStroke(1.dp, trust.outlineSubtle),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("sent_payload_empty_state"),
                ) {
                    Row(
                        modifier = Modifier.padding(16.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Icon(
                            imageVector = VaultIcons.Shield,
                            contentDescription = null,
                            tint = trust.onDeviceTeal,
                            modifier = Modifier.size(20.dp),
                        )
                        Text(
                            text = "Nothing has been sent to an AI model in this chat yet.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = trust.mutedMetadata,
                        )
                    }
                }
            } else {
                sentPayloads.asReversed().forEach { item ->
                    Surface(
                        shape = MaterialTheme.shapes.medium,
                        color = trust.surfaceContainerHigh,
                        border = BorderStroke(
                            1.dp,
                            if (item.isZeroCloudEgress) trust.onDeviceBorder else trust.approvedCloudBorder,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("sent_payload_item_${item.turnId}"),
                    ) {
                        Column(
                            modifier = Modifier.padding(14.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            FlowRow(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Surface(
                                    shape = CircleShape,
                                    color = if (item.isZeroCloudEgress) trust.onDeviceContainer else trust.approvedCloudContainer,
                                    border = BorderStroke(
                                        1.dp,
                                        if (item.isZeroCloudEgress) trust.onDeviceBorder else trust.approvedCloudBorder,
                                    ),
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    ) {
                                        Icon(
                                            imageVector = if (item.isZeroCloudEgress) VaultIcons.Shield else VaultIcons.Cloud,
                                            contentDescription = null,
                                            tint = if (item.isZeroCloudEgress) trust.onDeviceTeal else trust.approvedCloudSky,
                                            modifier = Modifier.size(14.dp),
                                        )
                                        Text(
                                            text = if (item.isZeroCloudEgress) {
                                                "0 Bytes Cloud Egress · Stayed On-Device"
                                            } else {
                                                "Sent to ${item.modelOrEngineLabel} · ${item.privacyPostureLabel}"
                                            },
                                            style = MaterialTheme.typography.labelMedium,
                                            color = if (item.isZeroCloudEgress) trust.onDeviceTeal else trust.approvedCloudSky,
                                        )
                                    }
                                }

                                Text(
                                    text = if (item.isZeroCloudEgress) {
                                        "${item.modelOrEngineLabel} · ${item.timestampLabel}"
                                    } else {
                                        item.timestampLabel
                                    },
                                    style = MaterialTheme.typography.labelSmall,
                                    color = trust.mutedMetadata,
                                    modifier = Modifier.align(Alignment.CenterVertically),
                                )
                            }

                            if (item.redactionCount > 0) {
                                Surface(
                                    shape = CircleShape,
                                    color = trust.onDeviceContainer,
                                    border = BorderStroke(1.dp, trust.onDeviceBorder),
                                    modifier = Modifier.testTag("sent_payload_redaction_${item.turnId}"),
                                ) {
                                    Text(
                                        text = "${item.redactionCount} PII item(s) auto-redacted",
                                        style = MaterialTheme.typography.labelSmall,
                                        color = trust.onDeviceTeal,
                                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                                    )
                                }
                            }

                            if (item.groundedSources.isNotEmpty()) {
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    item.groundedSources.forEach { src ->
                                        Surface(
                                            shape = CircleShape,
                                            color = trust.surfaceContainer,
                                            border = BorderStroke(1.dp, trust.outlineSubtle),
                                        ) {
                                            Text(
                                                text = src,
                                                style = MaterialTheme.typography.labelSmall,
                                                color = trust.primaryInk,
                                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                            )
                                        }
                                    }
                                }
                            }

                            var showRawSystemSchema by remember(item.turnId) { mutableStateOf(false) }
                            val rawText = item.sentToModelText
                            val hasSchemaHeader = rawText.startsWith("[VaultLens Rich Response Schema")
                            val cleanUserPayload = remember(rawText) {
                                if (!hasSchemaHeader) {
                                    rawText
                                } else {
                                    val splitIdx = rawText.indexOf("\n\n[Grounded Local Evidence]")
                                        .takeIf { it >= 0 }
                                        ?: rawText.lastIndexOf("\n\n")
                                    if (splitIdx >= 0 && splitIdx + 2 < rawText.length) {
                                        rawText.substring(splitIdx + 2).trim()
                                    } else {
                                        item.userPrompt.ifBlank { rawText }
                                    }
                                }
                            }

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = if (showRawSystemSchema) "Full Raw System & User Payload" else "Exact Prompt & Context Sent",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = trust.mutedMetadata,
                                )
                                if (hasSchemaHeader) {
                                    TextButton(
                                        onClick = { showRawSystemSchema = !showRawSystemSchema },
                                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 36.dp),
                                    ) {
                                        Text(
                                            text = if (showRawSystemSchema) "Hide schema" else "Full raw prompt",
                                            style = MaterialTheme.typography.labelSmall,
                                        )
                                    }
                                }
                            }

                            Surface(
                                shape = MaterialTheme.shapes.small,
                                color = trust.canvasBackground,
                                border = BorderStroke(1.dp, trust.outlineStrong),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("sent_payload_text_${item.turnId}"),
                            ) {
                                Text(
                                    text = if (showRawSystemSchema) rawText else cleanUserPayload,
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = trust.primaryInk,
                                    modifier = Modifier.padding(12.dp),
                                )
                            }
                        }
                    }
                }
            }

            Spacer(modifier = Modifier.height(12.dp))
        }
    }
}

private fun resolveThreadDateBucket(thread: ChatThreadSummaryUi): String {
    if (thread.isPinned) return "Pinned"
    thread.dateBucket?.takeIf { it.isNotBlank() }?.let { return it }
    val normalized = thread.updatedLabel.trim().lowercase()
    return when {
        normalized == "now" || normalized.contains("today") || normalized.endsWith("m") || normalized.endsWith("h") -> "Today"
        normalized.contains("yesterday") || normalized.contains("day") || normalized.endsWith("d") -> "Previous 7 Days"
        else -> "Older"
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ChatWelcomeZeroState(
    isDeviceOnly: Boolean,
    onAskLocal: () -> Unit,
    onAddDocument: () -> Unit,
    onAnalyzeCsv: () -> Unit,
    onCaptureNote: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(vertical = 24.dp, horizontal = 8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Surface(
            shape = CircleShape,
            color = trust.vaultContainer,
            border = BorderStroke(1.dp, trust.vaultBorder),
            modifier = Modifier.size(56.dp),
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = VaultIcons.Shield,
                    contentDescription = "Cipher lens emblem",
                    tint = trust.vaultIndigo,
                    modifier = Modifier.size(28.dp),
                )
            }
        }

        Text(
            text = "Your knowledge. Your control.",
            style = MaterialTheme.typography.displaySmall,
            color = trust.primaryInk,
            textAlign = TextAlign.Center,
            modifier = Modifier.testTag("chat_welcome_headline"),
        )

        Text(
            text = if (isDeviceOnly) {
                "Device Only is active — queries stay offline across local FTS5 & Gemini Nano."
            } else {
                "Hybrid Online enabled — outbound cloud queries always require your review."
            },
            style = MaterialTheme.typography.bodyMedium,
            color = trust.mutedMetadata,
            textAlign = TextAlign.Center,
        )

        val actions = listOf(
            QuadAction(
                tag = "quick_action_ask_local",
                icon = VaultIcons.Sparkle,
                title = "Ask Local Knowledge",
                subtitle = "Query indexed notes on-device",
                onClick = onAskLocal,
            ),
            QuadAction(
                tag = "quick_action_add_doc",
                icon = VaultIcons.Document,
                title = "Add Document or Receipt",
                subtitle = "Import bounded PDF, text, or image",
                onClick = onAddDocument,
            ),
            QuadAction(
                tag = "quick_action_analyze_csv",
                icon = VaultIcons.Dataset,
                title = "Analyze CSV Dataset",
                subtitle = "Run exact BigDecimal aggregations",
                onClick = onAnalyzeCsv,
            ),
            QuadAction(
                tag = "quick_action_capture_note",
                icon = VaultIcons.Note,
                title = "Capture Private Note",
                subtitle = "Draft Markdown locally in Knowledge",
                onClick = onCaptureNote,
            ),
        )

        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            maxItemsInEachRow = 2,
        ) {
            actions.forEach { action ->
                Surface(
                    onClick = action.onClick,
                    shape = MaterialTheme.shapes.medium,
                    color = trust.surfaceContainerHigh,
                    border = BorderStroke(1.dp, trust.outlineSubtle),
                    modifier = Modifier
                        .weight(1f, fill = true)
                        .widthIn(min = 150.dp)
                        .sizeIn(minHeight = 68.dp)
                        .testTag(action.tag),
                ) {
                    Row(
                        modifier = Modifier.padding(14.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = action.icon,
                            contentDescription = null,
                            tint = trust.onDeviceTeal,
                            modifier = Modifier.size(20.dp),
                        )
                        Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                            Text(action.title, style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                            Text(action.subtitle, style = MaterialTheme.typography.bodyMedium, color = trust.mutedMetadata)
                        }
                    }
                }
            }
        }
    }
}

private data class QuadAction(
    val tag: String,
    val icon: ImageVector,
    val title: String,
    val subtitle: String,
    val onClick: () -> Unit,
)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun UserTurnBubble(turn: ChatTurnUi) {
    val trust = LocalTrustColors.current
    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        val bubbleMaxWidth = minOf(maxWidth * 0.8f, 520.dp)
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
        ) {
            Surface(
                shape = RoundedCornerShape(
                    topStart = 18.dp,
                    topEnd = 18.dp,
                    bottomStart = 18.dp,
                    bottomEnd = 6.dp,
                ),
                color = trust.surfaceContainerHigh,
                border = BorderStroke(1.dp, trust.outlineSubtle),
                modifier = Modifier
                    .widthIn(max = bubbleMaxWidth)
                    .testTag("user_turn_bubble_${turn.turnId}"),
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    if (turn.attachedThumbnails.isNotEmpty()) {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                            modifier = Modifier.testTag("user_turn_thumbnails_${turn.turnId}"),
                        ) {
                            turn.attachedThumbnails.forEachIndexed { idx, bytes ->
                                val thumbBitmap = remember(bytes) {
                                    bytes.takeIf { it.isNotEmpty() }?.let { raw ->
                                        runCatching {
                                            BitmapFactory.decodeByteArray(raw, 0, raw.size)?.asImageBitmap()
                                        }.getOrNull()
                                    }
                                }
                                if (thumbBitmap != null) {
                                    Image(
                                        bitmap = thumbBitmap,
                                        contentDescription = turn.attachedLabels.getOrNull(idx) ?: "Attached image ${idx + 1}",
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier
                                            .size(56.dp)
                                            .clip(RoundedCornerShape(10.dp)),
                                    )
                                }
                            }
                        }
                    }
                    if (turn.attachedLabels.isNotEmpty()) {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                            modifier = Modifier.testTag("user_turn_attached_labels_${turn.turnId}"),
                        ) {
                            turn.attachedLabels.forEach { label ->
                                Surface(
                                    shape = CircleShape,
                                    color = trust.onDeviceContainer,
                                    border = BorderStroke(1.dp, trust.onDeviceBorder),
                                ) {
                                    Text(
                                        text = label,
                                        style = MaterialTheme.typography.labelSmall,
                                        color = trust.onDeviceTeal,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                    )
                                }
                            }
                        }
                    } else {
                        turn.attachedImageLabel?.let { imgLabel ->
                            Text(
                                text = "Attached: $imgLabel",
                                style = MaterialTheme.typography.labelSmall,
                                color = trust.onDeviceTeal,
                            )
                        }
                    }
                    if (turn.markdownBody.isNotBlank()) {
                        Text(
                            text = turn.markdownBody,
                            style = MaterialTheme.typography.bodyLarge,
                            color = trust.primaryInk,
                        )
                    }
                }
            }
        }
    }
}

private data class ObservedSourceBadgeStyle(
    val label: String,
    val contentColor: Color,
    val containerColor: Color,
    val borderColor: Color,
)

@Composable
private fun resolveObservedSourceBadge(turn: ChatTurnUi): ObservedSourceBadgeStyle {
    val trust = LocalTrustColors.current
    return when (turn.observedSource) {
        ObservedInferenceSource.ON_DEVICE -> ObservedSourceBadgeStyle(
            label = if (turn.isStreaming) "Streaming · On-Device Nano" else "On-Device Nano",
            contentColor = trust.onDeviceTeal,
            containerColor = trust.onDeviceContainer,
            borderColor = trust.onDeviceBorder,
        )
        ObservedInferenceSource.IN_CLOUD -> ObservedSourceBadgeStyle(
            label = if (turn.isStreaming) "Streaming · Gemini Cloud" else "Gemini Cloud",
            contentColor = trust.approvedCloudSky,
            containerColor = trust.approvedCloudContainer,
            borderColor = trust.approvedCloudBorder,
        )
        ObservedInferenceSource.UNKNOWN -> {
            val hints = listOfNotNull(turn.durationLabel, turn.routeFallbackReason)
                .joinToString(" ")
                .lowercase()
            val isLocalSearchOrAnalytics = hints.contains("fts") ||
                hints.contains("local") ||
                hints.contains("bigdecimal") ||
                hints.contains("exact") ||
                hints.contains("csv") ||
                hints.contains("deterministic")
            val errorHints = "$hints ${turn.markdownBody.take(160).lowercase()}"
            val isActualError = !isLocalSearchOrAnalytics && !turn.isStreaming && (
                errorHints.contains("error") ||
                    errorHints.contains("failed") ||
                    errorHints.contains("blocked") ||
                    errorHints.contains("denied") ||
                    errorHints.contains("timeout") ||
                    errorHints.contains("cancelled") ||
                    errorHints.contains("unavailable")
                )
            when {
                isLocalSearchOrAnalytics -> ObservedSourceBadgeStyle(
                    label = "Local Search",
                    contentColor = trust.onDeviceTeal,
                    containerColor = trust.surfaceContainer,
                    borderColor = trust.onDeviceBorder,
                )
                turn.isStreaming -> ObservedSourceBadgeStyle(
                    label = "Streaming...",
                    contentColor = trust.mutedMetadata,
                    containerColor = trust.surfaceContainer,
                    borderColor = trust.outlineSubtle,
                )
                isActualError -> ObservedSourceBadgeStyle(
                    label = "Unavailable",
                    contentColor = trust.blockedCrimson,
                    containerColor = trust.blockedContainer,
                    borderColor = trust.blockedBorder,
                )
                else -> ObservedSourceBadgeStyle(
                    label = "On-Device",
                    contentColor = trust.mutedMetadata,
                    containerColor = trust.surfaceContainer,
                    borderColor = trust.outlineSubtle,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AssistantEditorialTurn(
    turn: ChatTurnUi,
    activeChatId: String,
    isDeviceOnly: Boolean,
    onStop: () -> Unit,
    onRegenerate: () -> Unit,
    onEditAndResend: () -> Unit,
    onSaveAsNote: () -> Unit,
    onCitationClick: (String) -> Unit,
    onExternalLinkConfirmed: (String) -> Unit,
    onCopyCodeOrTurn: (String) -> Unit,
    evaluateUrlPolicy: ((String, Boolean) -> SafeLinkPolicyDecision)?,
    evaluateClipboardPolicy: (() -> SafeClipboardPolicyDecision)?,
    onOpenArtifactWorkspace: (ArtifactSelectionKey) -> Unit,
    onOpenNote: ((String) -> Unit)? = null,
    artifactFocusRequesters: MutableMap<String, FocusRequester>? = null,
    isSpeakingThisTurn: Boolean = false,
    onToggleSpeak: () -> Unit = {},
    ttsSpeedLabel: String = "1.0x",
    onCycleTtsSpeed: () -> Unit = {},
) {
    val trust = LocalTrustColors.current
    val badgeStyle = resolveObservedSourceBadge(turn)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("assistant_turn_editorial_${turn.turnId}"),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Surface(
                shape = CircleShape,
                color = badgeStyle.containerColor,
                border = BorderStroke(1.dp, badgeStyle.borderColor),
                modifier = Modifier.testTag("observed_source_badge_${turn.turnId}"),
            ) {
                Text(
                    text = badgeStyle.label,
                    style = MaterialTheme.typography.labelMedium,
                    color = badgeStyle.contentColor,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
            }

            turn.durationLabel?.let { duration ->
                Surface(
                    shape = CircleShape,
                    color = trust.surfaceContainer,
                    border = BorderStroke(1.dp, trust.outlineSubtle),
                    modifier = Modifier.testTag("turn_duration_${turn.turnId}"),
                ) {
                    Text(
                        text = duration,
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                    )
                }
            }

            val fallbackCaption = turn.routeFallbackReason
                ?: turn.requestedModeLabel?.let { "Requested: $it" }
            fallbackCaption?.let { caption ->
                Text(
                    text = caption,
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.mutedMetadata,
                    modifier = Modifier.align(Alignment.CenterVertically),
                )
            }
        }

        SafeMarkdownBlock(
            markdown = turn.markdownBody,
            isDeviceOnly = isDeviceOnly,
            onInternalCitationClick = onCitationClick,
            onExternalLinkConfirmed = onExternalLinkConfirmed,
            onCopyCodeBlock = onCopyCodeOrTurn,
            evaluateUrlPolicy = evaluateUrlPolicy,
            evaluateClipboardPolicy = evaluateClipboardPolicy,
        )

        if (!turn.isStreaming && turn.richBlocks.isNotEmpty()) {
            val boundedBlocks = turn.richBlocks.take(RichProposalCaps.MAX_BLOCKS_PER_TURN)
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("turn_rich_blocks_${turn.turnId}"),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                boundedBlocks.forEach { block ->
                    val focusKey = artifactFocusKey(turn.turnId, block.blockId)
                    key(focusKey) {
                        val focusRequester = remember(focusKey) { FocusRequester() }
                        DisposableEffect(focusKey, focusRequester, artifactFocusRequesters) {
                            artifactFocusRequesters?.put(focusKey, focusRequester)
                            onDispose {
                                if (artifactFocusRequesters?.get(focusKey) === focusRequester) {
                                    artifactFocusRequesters.remove(focusKey)
                                }
                            }
                        }
                        RichResponseCard(
                            block = block,
                            onOpenWorkspace = { selected ->
                                onOpenArtifactWorkspace(
                                    ArtifactSelectionKey(
                                        chatId = activeChatId,
                                        turnId = turn.turnId,
                                        attemptId = turn.attemptId,
                                        blockId = selected.blockId,
                                        policyEpoch = selected.provenance.policyEpoch,
                                        activeTab = selected.availableTabs.firstOrNull(),
                                    )
                                )
                            },
                            onInspectSource = onCitationClick,
                            onOpenNote = onOpenNote,
                            openWorkspaceFocusRequester = focusRequester,
                        )
                    }
                }
            }
        }

        if (turn.citations.isNotEmpty()) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                turn.citations.forEach { cite ->
                    AssistChip(
                        onClick = { if (!cite.isStaleOrRestricted) onCitationClick(cite.handle) },
                        enabled = !cite.isStaleOrRestricted,
                        label = {
                            Text(if (cite.isStaleOrRestricted) "${cite.label} (Unavailable)" else cite.label)
                        },
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("citation_chip_${cite.handle}"),
                    )
                }
            }
        }

        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (turn.isStreaming) {
                TextButton(
                    onClick = onStop,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Stop") }
            } else {
                TextButton(
                    onClick = {
                        val decision = evaluateClipboardPolicy?.invoke()
                            ?: SafeClipboardPolicyDecision(allowed = true, osClipboardRetentionWarning = true)
                        if (decision.allowed) {
                            onCopyCodeOrTurn(turn.markdownBody)
                        }
                    },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Copy") }
                TextButton(
                    onClick = onRegenerate,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Regenerate") }
                TextButton(
                    onClick = onEditAndResend,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Edit & Resend") }
                TextButton(
                    onClick = onSaveAsNote,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Save as Note") }
                TextButton(
                    onClick = onToggleSpeak,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("turn_tts_btn_${turn.turnId}"),
                ) {
                    Text(if (isSpeakingThisTurn) "Stop Audio" else "Read Aloud")
                }
                if (isSpeakingThisTurn) {
                    Surface(
                        onClick = onCycleTtsSpeed,
                        shape = CircleShape,
                        color = trust.onDeviceContainer,
                        border = BorderStroke(1.dp, trust.onDeviceBorder),
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("turn_tts_speed_pill_${turn.turnId}"),
                    ) {
                        Box(
                            contentAlignment = Alignment.Center,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                        ) {
                            Text(
                                text = ttsSpeedLabel,
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.onDeviceTeal,
                            )
                        }
                    }
                }
            }
        }
    }
}

private val HeaderAccountIcon: ImageVector by lazy {
    ImageVector.Builder(
        name = "HeaderAccount",
        defaultWidth = 20.dp,
        defaultHeight = 20.dp,
        viewportWidth = 24f,
        viewportHeight = 24f,
    ).apply {
        path(
            fill = null,
            fillAlpha = 1f,
            stroke = SolidColor(Color.Black),
            strokeAlpha = 1f,
            strokeLineWidth = 1.9f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
            strokeLineMiter = 4f,
            pathFillType = PathFillType.NonZero,
        ) {
            moveTo(12f, 4.5f)
            curveTo(14.2f, 4.5f, 16f, 6.3f, 16f, 8.5f)
            curveTo(16f, 10.7f, 14.2f, 12.5f, 12f, 12.5f)
            curveTo(9.8f, 12.5f, 8f, 10.7f, 8f, 8.5f)
            curveTo(8f, 6.3f, 9.8f, 4.5f, 12f, 4.5f)
            close()
            moveTo(5f, 19.5f)
            curveTo(5.8f, 16.3f, 8.6f, 14.5f, 12f, 14.5f)
            curveTo(15.4f, 14.5f, 18.2f, 16.3f, 19f, 19.5f)
        }
    }.build()
}

private val ThreadPinIcon: ImageVector by lazy {
    ImageVector.Builder(
        name = "ThreadPin",
        defaultWidth = 20.dp,
        defaultHeight = 20.dp,
        viewportWidth = 24f,
        viewportHeight = 24f,
    ).apply {
        path(
            fill = null,
            fillAlpha = 1f,
            stroke = SolidColor(Color.Black),
            strokeAlpha = 1f,
            strokeLineWidth = 1.9f,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
            strokeLineMiter = 4f,
            pathFillType = PathFillType.NonZero,
        ) {
            moveTo(12f, 3.5f)
            lineTo(14.6f, 8.8f)
            lineTo(20.4f, 9.6f)
            lineTo(16.2f, 13.7f)
            lineTo(17.2f, 19.5f)
            lineTo(12f, 16.8f)
            lineTo(6.8f, 19.5f)
            lineTo(7.8f, 13.7f)
            lineTo(3.6f, 9.6f)
            lineTo(9.4f, 8.8f)
            close()
        }
    }.build()
}
