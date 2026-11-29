package com.vaultlens.core.ui.chat

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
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
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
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
)

@Immutable
data class ChatUiState(
    val isDeviceOnly: Boolean = true,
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
)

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
) {
    val trust = LocalTrustColors.current
    val density = LocalDensity.current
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
        if (state.activeChatId != previousActiveChatId && state.activeChatId.isNotBlank()) {
            navigator.navigateTo(ListDetailPaneScaffoldRole.Detail, state.activeChatId)
        }
        previousActiveChatId = state.activeChatId
    }
    val scope = rememberCoroutineScope()
    var showTrustSheet by remember { mutableStateOf(false) }

    if (showTrustSheet) {
        ModalBottomSheet(onDismissRequest = { showTrustSheet = false }) {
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
                            color = if (state.isDeviceOnly) trust.deviceOnlyAmber else trust.approvedCloudSky,
                        )
                    }
                    Switch(
                        checked = state.isDeviceOnly,
                        enabled = !state.isStrictPending,
                        onCheckedChange = { onToggleDeviceOnly(it) },
                        modifier = Modifier
                            .semantics { contentDescription = "Device Only Mode" }
                            .testTag("trust_sheet_device_only_switch"),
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
        modifier = modifier.fillMaxSize(),
        listPane = {
            AnimatedPane {
                var threadQuery by remember { mutableStateOf("") }
                val visibleThreads = remember(state.threads, state.isVaultUnlocked, threadQuery) {
                    val q = threadQuery.trim().lowercase()
                    state.threads.filter { thread ->
                        (!thread.isVault || state.isVaultUnlocked) &&
                            (q.isEmpty() || thread.title.lowercase().contains(q))
                    }
                }
                val groupedThreads = remember(visibleThreads) {
                    val bucketOrder = listOf("Today", "Previous 7 Days", "Older", "Saved")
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
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("Threads", style = MaterialTheme.typography.titleLarge, color = trust.primaryInk)
                        FilledTonalButton(
                            onClick = {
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
                        onValueChange = { threadQuery = it },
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
                                    onClick = { threadQuery = "" },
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
                        if (total == 0) {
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
                        if (reducedMotion || lastTurn?.isStreaming == true) {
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
                    // Persistent Top Privacy & Engine Trust Pill
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(
                                if (state.isDeviceOnly) trust.deviceOnlyContainer else trust.approvedCloudContainer,
                                CircleShape,
                            )
                            .clickable(role = Role.Button) { showTrustSheet = true }
                            .sizeIn(minHeight = 48.dp)
                            .padding(horizontal = 14.dp, vertical = 10.dp)
                            .testTag("trust_pill"),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = if (state.isDeviceOnly) "Device Only Shield" else "Hybrid Online",
                            color = if (state.isDeviceOnly) trust.deviceOnlyAmber else trust.approvedCloudSky,
                            style = MaterialTheme.typography.labelMedium,
                        )
                        Text(
                            text = if (state.nanoReady) "Nano Ready" else "Nano Offline",
                            color = if (state.nanoReady) trust.onDeviceTeal else trust.mutedMetadata,
                            style = MaterialTheme.typography.labelMedium,
                        )
                    }

                    val showHybridChip = state.isDeviceOnly
                    val canBackToThreads = navigator.canNavigateBack()
                    if (showHybridChip || canBackToThreads) {
                        FlowRow(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(top = 6.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            if (canBackToThreads) {
                                AssistChip(
                                    onClick = {
                                        scope.launch {
                                            navigator.navigateBack()
                                        }
                                    },
                                    leadingIcon = {
                                        Icon(
                                            imageVector = VaultIcons.Chats,
                                            contentDescription = null,
                                            modifier = Modifier.size(16.dp),
                                        )
                                    },
                                    label = { Text("Threads") },
                                    modifier = Modifier
                                        .sizeIn(minHeight = 48.dp)
                                        .testTag("chat_threads_btn"),
                                )
                            }
                            if (showHybridChip) {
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
                                        onSelectMode("PREFER_DEVICE")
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
                                        )
                                    }
                                }
                            }

                            if (!isNearBottom) {
                                Surface(
                                    onClick = {
                                        scope.launch {
                                            if (reducedMotion) {
                                                listState.scrollToItem(state.turns.lastIndex)
                                            } else {
                                                listState.animateScrollToItem(state.turns.lastIndex)
                                            }
                                        }
                                    },
                                    shape = CircleShape,
                                    color = trust.surfaceContainerHighest,
                                    shadowElevation = 3.dp,
                                    border = BorderStroke(1.dp, trust.outlineStrong),
                                    modifier = Modifier
                                        .align(Alignment.BottomCenter)
                                        .padding(bottom = 8.dp)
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
                            modifier = Modifier.widthIn(max = 760.dp),
                        )
                    }
                }
            }
        },
    )
}

private fun resolveThreadDateBucket(thread: ChatThreadSummaryUi): String {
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
                    turn.attachedImageLabel?.let { imgLabel ->
                        Text(
                            text = "Attached: $imgLabel",
                            style = MaterialTheme.typography.labelSmall,
                            color = trust.onDeviceTeal,
                        )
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
            label = "On-Device Nano",
            contentColor = trust.onDeviceTeal,
            containerColor = trust.onDeviceContainer,
            borderColor = trust.onDeviceBorder,
        )
        ObservedInferenceSource.IN_CLOUD -> ObservedSourceBadgeStyle(
            label = "Gemini Cloud",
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
                    label = "Drafting...",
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
            }
        }
    }
}
