package com.vaultlens.core.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.ui.theme.LocalTrustColors
import kotlinx.coroutines.launch

@Immutable
data class ChatThreadSummaryUi(
    val chatId: String,
    val title: String,
    val isVault: Boolean,
    val updatedLabel: String,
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
)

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
) {
    val trust = LocalTrustColors.current
    val haptics = LocalHapticFeedback.current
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
    val scope = rememberCoroutineScope()
    var showTrustSheet by remember { mutableStateOf(false) }

    if (showTrustSheet) {
        ModalBottomSheet(onDismissRequest = { showTrustSheet = false }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(20.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text("Privacy & Engine Trust Controls", style = MaterialTheme.typography.titleMedium)
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Device Only Mode", style = MaterialTheme.typography.bodyLarge)
                        Text(
                            text = if (state.isDeviceOnly) "STRICT_READY — Zero cloud egress" else "ONLINE_ALLOWED — Approval gated",
                            style = MaterialTheme.typography.labelMedium,
                            color = if (state.isDeviceOnly) trust.deviceOnlyAmber else trust.approvedCloudSky,
                        )
                    }
                    Switch(
                        checked = state.isDeviceOnly,
                        onCheckedChange = { onToggleDeviceOnly(it) },
                        modifier = Modifier.testTag("trust_sheet_device_only_switch"),
                    )
                }
                Text("Policy Epoch: ${state.policyEpoch}", style = MaterialTheme.typography.labelMedium)
                Text(
                    text = if (state.nanoReady) "Gemini Nano: Ready Offline" else "Gemini Nano: Unavailable / Not Downloaded",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (state.nanoReady) trust.onDeviceTeal else trust.mutedMetadata,
                )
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
                TextButton(onClick = onDismissModeExplanation) { Text("OK") }
            }
        }
    }

    ListDetailPaneScaffold(
        directive = navigator.scaffoldDirective,
        value = navigator.scaffoldValue,
        modifier = modifier.fillMaxSize(),
        listPane = {
            AnimatedPane {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("Threads", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                    LazyColumn(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        items(state.threads, key = { it.chatId }) { thread ->
                            Card(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .sizeIn(minHeight = 48.dp)
                                    .clickable {
                                        onSelectThread(thread.chatId)
                                        scope.launch {
                                            navigator.navigateTo(
                                                androidx.compose.material3.adaptive.layout.ListDetailPaneScaffoldRole.Detail,
                                                thread.chatId,
                                            )
                                        }
                                    },
                                colors = CardDefaults.cardColors(
                                    containerColor = if (thread.chatId == state.activeChatId) trust.responseSurface else trust.surfaceContainer
                                ),
                            ) {
                                Column(modifier = Modifier.padding(12.dp)) {
                                    Text(thread.title, color = trust.primaryInk)
                                    Text(
                                        text = "${if (thread.isVault) "VAULT · " else ""}${thread.updatedLabel}",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = trust.mutedMetadata,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        },
        detailPane = {
            AnimatedPane {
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
                                MaterialTheme.shapes.large,
                            )
                            .clickable { showTrustSheet = true }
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

                    LazyColumn(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        items(state.turns, key = { it.turnId }) { turn ->
                            TurnCard(
                                turn = turn,
                                isDeviceOnly = state.isDeviceOnly,
                                onStop = onStop,
                                onRegenerate = { onRegenerate(turn.turnId) },
                                onEditAndResend = { onEditAndResend(turn.turnId) },
                                onSaveAsNote = { onSaveAsNote(turn.turnId) },
                                onCitationClick = onCitationClick,
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(8.dp))

                    // 5-Mode Composer Dock
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        state.composerModes.forEach { mode ->
                            val selected = mode.id == state.selectedModeId
                            FilterChip(
                                selected = selected,
                                onClick = {
                                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    onSelectMode(mode.id)
                                },
                                label = {
                                    Text(if (mode.isLocked) "Locked · ${mode.label}" else mode.label)
                                },
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("mode_chip_${mode.id}"),
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(6.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedButton(
                            onClick = onPickPhoto,
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                        ) { Text("Photo") }
                        OutlinedButton(
                            onClick = onPickDocument,
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                        ) { Text("Doc") }
                    }

                    Spacer(modifier = Modifier.height(6.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedTextField(
                            value = state.draftText,
                            onValueChange = onDraftChange,
                            placeholder = { Text("Ask VaultLens...") },
                            modifier = Modifier
                                .weight(1f)
                                .testTag("chat_composer_input"),
                        )
                        if (state.isGenerating) {
                            Button(
                                onClick = {
                                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                    onStop()
                                },
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("stop_generation_btn"),
                            ) { Text("Stop") }
                        } else {
                            Button(
                                onClick = onSend,
                                enabled = state.draftText.isNotBlank(),
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("send_generation_btn"),
                            ) { Text("Send") }
                        }
                    }
                }
            }
        },
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TurnCard(
    turn: ChatTurnUi,
    isDeviceOnly: Boolean,
    onStop: () -> Unit,
    onRegenerate: () -> Unit,
    onEditAndResend: () -> Unit,
    onSaveAsNote: () -> Unit,
    onCitationClick: (String) -> Unit,
) {
    val trust = LocalTrustColors.current
    val sourceColor = when (turn.observedSource) {
        ObservedInferenceSource.ON_DEVICE -> trust.onDeviceTeal
        ObservedInferenceSource.IN_CLOUD -> trust.approvedCloudSky
        ObservedInferenceSource.UNKNOWN -> trust.blockedCrimson
    }

    Card(
        colors = CardDefaults.cardColors(
            containerColor = if (turn.isUser) trust.surfaceContainer else trust.responseSurface
        ),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (!turn.isUser) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = turn.observedSource.name,
                        style = MaterialTheme.typography.labelMedium,
                        color = sourceColor,
                        modifier = Modifier.testTag("observed_source_badge_${turn.turnId}"),
                    )
                    turn.durationLabel?.let {
                        Text(it, style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                    }
                }
            }

            SafeMarkdownBlock(
                markdown = turn.markdownBody,
                isDeviceOnly = isDeviceOnly,
                onInternalCitationClick = onCitationClick,
                onExternalLinkConfirmed = {},
                onCopyCodeBlock = {},
            )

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

            if (!turn.isUser) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    if (turn.isStreaming) {
                        TextButton(
                            onClick = onStop,
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                        ) { Text("Stop") }
                    } else {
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
    }
}
