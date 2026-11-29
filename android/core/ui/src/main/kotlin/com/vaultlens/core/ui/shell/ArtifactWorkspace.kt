package com.vaultlens.core.ui.shell

import android.content.Context
import android.content.ContextWrapper
import androidx.activity.OnBackPressedCallback
import androidx.activity.OnBackPressedDispatcherOwner
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SecondaryScrollableTabRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Tab
import androidx.compose.material3.TabRowDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.ChartGeometryKind
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.TableColumnTypeHint
import com.vaultlens.core.ui.analytics.DataTablePresentationMode
import com.vaultlens.core.ui.analytics.DeterministicChartCard
import com.vaultlens.core.ui.analytics.ResponseDataTable
import com.vaultlens.core.ui.analytics.SheetPageDataUi
import com.vaultlens.core.ui.analytics.SheetPresentationMode
import com.vaultlens.core.ui.analytics.SheetResultExplorer
import com.vaultlens.core.ui.artifact.ArtifactGroundingKind
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceTabKind
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceUiState
import com.vaultlens.core.ui.artifact.ChartPointUi
import com.vaultlens.core.ui.artifact.ChartSeriesUi
import com.vaultlens.core.ui.artifact.ComparisonCalloutCard
import com.vaultlens.core.ui.artifact.DataTableCellUi
import com.vaultlens.core.ui.artifact.DataTableColumnUi
import com.vaultlens.core.ui.artifact.DataTableRowUi
import com.vaultlens.core.ui.artifact.KpiMetricStripCard
import com.vaultlens.core.ui.artifact.ResponseDiagramCard
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import com.vaultlens.core.ui.artifact.SheetTabSummaryUi
import com.vaultlens.core.ui.artifact.SourcePreviewCard
import com.vaultlens.core.ui.artifact.displayLabel
import com.vaultlens.core.ui.chat.ArtifactWorkspaceFocusBridge
import com.vaultlens.core.ui.chat.LocalArtifactWorkspaceFocusBridge
import com.vaultlens.core.ui.chat.toDeterministicChartUiState
import com.vaultlens.core.ui.editor.MarkdownNoteEditorScreen
import com.vaultlens.core.ui.editor.NoteEditorUiState
import com.vaultlens.core.ui.knowledge.KnowledgeSourceUi
import com.vaultlens.core.ui.knowledge.SourceViewerSheet
import com.vaultlens.core.ui.theme.LocalReducedMotion
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.LocalVaultMotion
import com.vaultlens.core.ui.theme.VaultIcons
import com.vaultlens.core.ui.theme.VaultShapes
import java.math.BigDecimal

/**
 * Adaptive studio host mounting [ArtifactWorkspace] as a side-by-side supporting pane on Expanded
 * (`>= 840.dp`) and wide Foldable (`>= 600.dp` when chat retains `>= 360.dp`) layouts, or as a
 * full-screen modal with Android Predictive Back on Compact (`< 600.dp`) layouts.
 *
 * Enforces single supporting slot exclusivity with `ExecutionInspectorSheet`.
 */
@Composable
fun ArtifactWorkspaceAdaptiveLayout(
    workspaceState: ArtifactWorkspaceUiState,
    showInspector: Boolean,
    isVaultUnlocked: Boolean,
    onSelectArtifact: (String) -> Unit,
    onSelectTab: (ArtifactWorkspaceTabKind) -> Unit,
    onToggleFullscreen: (Boolean) -> Unit,
    onCloseWorkspace: () -> Unit,
    inspectorContent: @Composable () -> Unit,
    chatContent: @Composable () -> Unit,
    modifier: Modifier = Modifier,
    sheetPages: Map<String, SheetPageDataUi> = emptyMap(),
    onSelectSheet: ((String) -> Unit)? = null,
    associatedSource: KnowledgeSourceUi? = null,
    noteEditorState: NoteEditorUiState? = null,
    onNoteTitleChange: (String) -> Unit = {},
    onNoteBodyChange: (String) -> Unit = {},
    onNoteTogglePreview: (Boolean) -> Unit = {},
    onNoteInsertSnippet: (String) -> Unit = {},
    onNoteSave: () -> Unit = {},
    onNoteBack: () -> Unit = {},
    onInspectSource: ((String) -> Unit)? = null,
    onOpenNote: ((String) -> Unit)? = null,
    onMoveSourceToVault: ((String) -> Unit)? = null,
    onDeleteSource: ((String) -> Unit)? = null,
    onAskAboutView: ((RichArtifactBlockUi, ArtifactWorkspaceTabKind?) -> Unit)? = null,
    onSaveAsNote: ((RichArtifactBlockUi) -> Unit)? = null,
    onCopyArtifact: ((RichArtifactBlockUi) -> Unit)? = null,
    onExportCsv: ((RichArtifactBlockUi) -> Unit)? = null,
    onNoteToggleAllowCloudAi: (Boolean) -> Unit = {},
    onNoteToggleAllowEncryptedSync: (Boolean) -> Unit = {},
    onAskAboutSource: ((KnowledgeSourceUi) -> Unit)? = null,
    onSourcePageChange: ((String, Int) -> Unit)? = null,
) {
    val posture = LocalAdaptiveShellPosture.current
    val trust = LocalTrustColors.current
    val motion = LocalVaultMotion.current

    val isWorkspaceOpen = !showInspector && workspaceState.isOpen && workspaceState.activeBlock != null
    val hingeDp = if (posture.hasVerticalHinge) posture.hingeGutterDp.value.toInt() else 0
    val sidePaneWidthDp = when {
        posture.widthDp >= 840 -> 440
        posture.widthDp >= 600 && (posture.widthDp - 360 - hingeDp) >= 320 -> {
            (posture.widthDp - 360 - hingeDp).coerceIn(320, 360)
        }
        else -> 0
    }
    val canDockSidePane = sidePaneWidthDp > 0
    val showSidePane = !showInspector && isWorkspaceOpen && canDockSidePane && !workspaceState.isFullscreenOverride
    val showFullscreenModal = !showInspector && isWorkspaceOpen && !showSidePane

    val backOwner = LocalContext.current.findOnBackPressedDispatcherOwner()
    val currentOnClose by rememberUpdatedState(onCloseWorkspace)
    DisposableEffect(backOwner, showFullscreenModal) {
        if (!showFullscreenModal || backOwner == null) {
            onDispose {}
        } else {
            val callback = object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    currentOnClose()
                }
            }
            backOwner.onBackPressedDispatcher.addCallback(callback)
            onDispose { callback.remove() }
        }
    }

    val workspacePanel: @Composable (Modifier) -> Unit = { panelModifier ->
        ArtifactWorkspace(
            state = workspaceState,
            isVaultUnlocked = isVaultUnlocked,
            canToggleFullscreen = canDockSidePane,
            onSelectArtifact = onSelectArtifact,
            onSelectTab = onSelectTab,
            onToggleFullscreen = onToggleFullscreen,
            onClose = onCloseWorkspace,
            modifier = panelModifier,
            sheetPages = sheetPages,
            onSelectSheet = onSelectSheet,
            associatedSource = associatedSource,
            noteEditorState = noteEditorState,
            onNoteTitleChange = onNoteTitleChange,
            onNoteBodyChange = onNoteBodyChange,
            onNoteTogglePreview = onNoteTogglePreview,
            onNoteInsertSnippet = onNoteInsertSnippet,
            onNoteSave = onNoteSave,
            onNoteBack = onNoteBack,
            onInspectSource = onInspectSource,
            onOpenNote = onOpenNote,
            onMoveSourceToVault = onMoveSourceToVault,
            onDeleteSource = onDeleteSource,
            onAskAboutView = onAskAboutView,
            onSaveAsNote = onSaveAsNote,
            onCopyArtifact = onCopyArtifact,
            onExportCsv = onExportCsv,
            onNoteToggleAllowCloudAi = onNoteToggleAllowCloudAi,
            onNoteToggleAllowEncryptedSync = onNoteToggleAllowEncryptedSync,
            onAskAboutSource = onAskAboutSource,
            onSourcePageChange = onSourcePageChange,
        )
    }

    CompositionLocalProvider(
        LocalArtifactWorkspaceFocusBridge provides ArtifactWorkspaceFocusBridge(
            isOpen = isWorkspaceOpen,
            activeBlockId = workspaceState.activeBlock?.blockId,
            activeTurnId = workspaceState.selection?.turnId,
        )
    ) {
        Box(modifier = modifier.fillMaxSize()) {
            Row(
                modifier = Modifier
                    .fillMaxSize()
                    .then(if (showInspector) Modifier.clearAndSetSemantics {} else Modifier),
            ) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight(),
                ) {
                    chatContent()
                }
                AnimatedVisibility(
                    visible = showSidePane,
                    enter = fadeIn(animationSpec = motion.spatialSpec()),
                    exit = fadeOut(animationSpec = motion.spatialSpec()),
                    label = "artifact_workspace_side_pane_visibility",
                ) {
                    Row(modifier = Modifier.fillMaxHeight()) {
                        if (posture.hasVerticalHinge && posture.hingeGutterDp > 0.dp) {
                            Spacer(modifier = Modifier.width(posture.hingeGutterDp))
                        } else {
                            VerticalDivider(color = trust.outlineSubtle)
                        }
                        Surface(
                            color = trust.surfaceContainerLow,
                            modifier = Modifier
                                .width(sidePaneWidthDp.dp)
                                .fillMaxHeight()
                                .testTag("artifact_workspace_side_pane"),
                        ) {
                            workspacePanel(Modifier.fillMaxSize())
                        }
                    }
                }
            }

            AnimatedVisibility(
                visible = showFullscreenModal,
                enter = fadeIn(animationSpec = motion.spatialSpec()),
                exit = fadeOut(animationSpec = motion.spatialSpec()),
                label = "artifact_workspace_fullscreen_visibility",
            ) {
                Surface(
                    color = trust.canvasBackground,
                    modifier = Modifier
                        .fillMaxSize()
                        .testTag("artifact_workspace_fullscreen_modal"),
                ) {
                    workspacePanel(Modifier.fillMaxSize())
                }
            }

            if (showInspector) {
                Surface(
                    color = MaterialTheme.colorScheme.surface,
                    modifier = Modifier.fillMaxSize(),
                ) {
                    inspectorContent()
                }
            }
        }
    }
}

/**
 * Custom-tabbed studio workspace inspecting a completed turn's rich artifacts.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ArtifactWorkspace(
    state: ArtifactWorkspaceUiState,
    isVaultUnlocked: Boolean,
    canToggleFullscreen: Boolean,
    onSelectArtifact: (String) -> Unit,
    onSelectTab: (ArtifactWorkspaceTabKind) -> Unit,
    onToggleFullscreen: (Boolean) -> Unit,
    onClose: () -> Unit,
    modifier: Modifier = Modifier,
    sheetPages: Map<String, SheetPageDataUi> = emptyMap(),
    onSelectSheet: ((String) -> Unit)? = null,
    associatedSource: KnowledgeSourceUi? = null,
    noteEditorState: NoteEditorUiState? = null,
    onNoteTitleChange: (String) -> Unit = {},
    onNoteBodyChange: (String) -> Unit = {},
    onNoteTogglePreview: (Boolean) -> Unit = {},
    onNoteInsertSnippet: (String) -> Unit = {},
    onNoteSave: () -> Unit = {},
    onNoteBack: () -> Unit = {},
    onInspectSource: ((String) -> Unit)? = null,
    onOpenNote: ((String) -> Unit)? = null,
    onMoveSourceToVault: ((String) -> Unit)? = null,
    onDeleteSource: ((String) -> Unit)? = null,
    onAskAboutView: ((RichArtifactBlockUi, ArtifactWorkspaceTabKind?) -> Unit)? = null,
    onSaveAsNote: ((RichArtifactBlockUi) -> Unit)? = null,
    onCopyArtifact: ((RichArtifactBlockUi) -> Unit)? = null,
    onExportCsv: ((RichArtifactBlockUi) -> Unit)? = null,
    onNoteToggleAllowCloudAi: (Boolean) -> Unit = {},
    onNoteToggleAllowEncryptedSync: (Boolean) -> Unit = {},
    onAskAboutSource: ((KnowledgeSourceUi) -> Unit)? = null,
    onSourcePageChange: ((String, Int) -> Unit)? = null,
) {
    val activeBlock = state.activeBlock ?: return
    val trust = LocalTrustColors.current
    val haptics = LocalHapticFeedback.current
    val reducedMotion = LocalReducedMotion.current
    var selectedSheetId by remember(activeBlock.blockId, activeBlock.provenance.policyEpoch) {
        mutableStateOf<String?>(null)
    }
    var pendingDeleteSource by remember(activeBlock.blockId, activeBlock.provenance.policyEpoch) {
        mutableStateOf<KnowledgeSourceUi?>(null)
    }

    pendingDeleteSource?.let { toDelete ->
        val displayTitle = if (toDelete.isVault && !isVaultUnlocked) {
            "Sealed Vault Source"
        } else {
            toDelete.title
        }
        AlertDialog(
            onDismissRequest = { pendingDeleteSource = null },
            shape = MaterialTheme.shapes.large,
            containerColor = trust.surfaceContainerHigh,
            title = {
                Text(
                    text = "Delete local source?",
                    style = MaterialTheme.typography.titleLarge,
                    color = trust.primaryInk,
                )
            },
            text = {
                Text(
                    text = "This removes \"$displayTitle\" from your local knowledge index and storage.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.mutedMetadata,
                )
            },
            dismissButton = {
                OutlinedButton(
                    onClick = { pendingDeleteSource = null },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Cancel") }
            },
            confirmButton = {
                Button(
                    onClick = {
                        pendingDeleteSource = null
                        onDeleteSource?.invoke(toDelete.sourceId)
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = trust.blockedCrimson,
                        contentColor = trust.canvasBackground,
                    ),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("delete_source_confirm_btn"),
                ) { Text("Delete") }
            },
            modifier = Modifier.testTag("delete_source_confirm_dialog"),
        )
    }

    val availableTabs = activeBlock.availableTabs.ifEmpty {
        listOf(ArtifactWorkspaceTabKind.SOURCE)
    }
    val activeTab = state.activeTab?.takeIf { it in availableTabs } ?: availableTabs.first()
    val selectedTabIndex = availableTabs.indexOf(activeTab).coerceAtLeast(0)
    val isVaultTier = activeBlock.provenance.storageTier == StorageTier.VAULT
    val isExact = activeBlock.provenance.groundingKind == ArtifactGroundingKind.EXACT_BIG_DECIMAL

    Column(
        modifier = modifier
            .fillMaxSize()
            .testTag("artifact_workspace_panel"),
    ) {
        // 1. Workspace Header (`56.dp` min height)
        Surface(color = trust.surfaceContainer) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .sizeIn(minHeight = 48.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    if (!canToggleFullscreen) {
                        IconButton(
                            onClick = onClose,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("artifact_workspace_close_btn"),
                        ) {
                            Icon(
                                imageVector = VaultIcons.Back,
                                contentDescription = "Close artifact workspace",
                                tint = trust.primaryInk,
                            )
                        }
                    }

                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = activeBlock.title,
                            style = MaterialTheme.typography.titleMedium,
                            color = trust.primaryInk,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        activeBlock.provenance.sourceLineageSummary?.takeIf { it.isNotBlank() }?.let { lineage ->
                            Text(
                                text = lineage,
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.mutedMetadata,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }

                    if (canToggleFullscreen) {
                        IconButton(
                            onClick = { onToggleFullscreen(!state.isFullscreenOverride) },
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("artifact_workspace_fullscreen_btn"),
                        ) {
                            Icon(
                                imageVector = if (state.isFullscreenOverride) VaultIcons.ChevronRight else VaultIcons.ChevronLeft,
                                contentDescription = if (state.isFullscreenOverride) "Dock workspace to side" else "Expand workspace fullscreen",
                                tint = trust.primaryInk,
                            )
                        }
                        IconButton(
                            onClick = onClose,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("artifact_workspace_close_btn"),
                        ) {
                            Icon(
                                imageVector = VaultIcons.Close,
                                contentDescription = "Close artifact workspace",
                                tint = trust.primaryInk,
                            )
                        }
                    }
                }

                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    val (srcFg, srcBg, srcBorder) = when (activeBlock.provenance.observedSource) {
                        ObservedInferenceSource.ON_DEVICE -> Triple(trust.onDeviceTeal, trust.onDeviceContainer, trust.onDeviceBorder)
                        ObservedInferenceSource.IN_CLOUD -> Triple(trust.approvedCloudSky, trust.approvedCloudContainer, trust.approvedCloudBorder)
                        ObservedInferenceSource.UNKNOWN -> Triple(trust.blockedCrimson, trust.blockedContainer, trust.blockedBorder)
                    }
                    WorkspaceBadgePill(
                        text = activeBlock.provenance.observedSource.displayLabel(),
                        fg = srcFg,
                        bg = srcBg,
                        border = srcBorder,
                    )
                    WorkspaceBadgePill(
                        text = activeBlock.provenance.groundingBadgeLabel,
                        fg = if (isExact) trust.onDeviceTeal else trust.deviceOnlyAmber,
                        bg = if (isExact) trust.onDeviceContainer else trust.deviceOnlyContainer,
                        border = if (isExact) trust.onDeviceBorder else trust.deviceOnlyBorder,
                    )
                    WorkspaceBadgePill(
                        text = activeBlock.provenance.storageTier.name,
                        fg = if (isVaultTier) trust.vaultIndigo else trust.mutedMetadata,
                        bg = if (isVaultTier) trust.vaultContainer else trust.surfaceContainerHigh,
                        border = if (isVaultTier) trust.vaultBorder else trust.outlineSubtle,
                    )
                }

                // 2. Turn Artifact Switcher Strip (when turn has >= 2 artifacts)
                if (state.turnBlocks.size >= 2) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .testTag("artifact_switcher_strip"),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        state.turnBlocks.forEachIndexed { index, block ->
                            val selected = block.blockId == activeBlock.blockId
                            FilterChip(
                                selected = selected,
                                onClick = {
                                    if (!reducedMotion) {
                                        haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                                    }
                                    onSelectArtifact(block.blockId)
                                },
                                label = { Text("${index + 1} · ${block.title}") },
                                leadingIcon = if (selected) {
                                    {
                                        Icon(
                                            imageVector = VaultIcons.Check,
                                            contentDescription = null,
                                            modifier = Modifier.size(16.dp),
                                        )
                                    }
                                } else null,
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("artifact_switcher_chip_${block.blockId}"),
                            )
                        }
                    }
                }
            }
        }

        // 3. Contextual Custom View Tabs (SecondaryScrollableTabRow avoids squeezing at 2.0x fontScale)
        SecondaryScrollableTabRow(
            selectedTabIndex = selectedTabIndex,
            edgePadding = 8.dp,
            containerColor = trust.surfaceContainer,
            contentColor = trust.onDeviceTeal,
            indicator = {
                TabRowDefaults.SecondaryIndicator(
                    modifier = Modifier.tabIndicatorOffset(selectedTabIndex, matchContentSize = false),
                    height = 2.dp,
                    color = trust.onDeviceTeal,
                )
            },
        ) {
            availableTabs.forEach { tab ->
                val isSelected = tab == activeTab
                Tab(
                    selected = isSelected,
                    onClick = {
                        if (!reducedMotion) {
                            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                        }
                        onSelectTab(tab)
                    },
                    text = {
                        Text(
                            text = tab.displayLabel,
                            style = MaterialTheme.typography.labelLarge,
                            color = if (isSelected) trust.onDeviceTeal else trust.mutedMetadata,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("artifact_workspace_tab_${tab.name}"),
                )
            }
        }

        HorizontalDivider(color = trust.outlineSubtle)

        // 4. Contextual Artifact Body
        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .padding(14.dp),
        ) {
            key(activeBlock.blockId, activeTab) {
                WorkspaceTabBody(
                    block = activeBlock,
                    tab = activeTab,
                    isVaultUnlocked = isVaultUnlocked,
                    sheetPages = sheetPages,
                    selectedSheetId = selectedSheetId,
                    onSelectSheet = { sheetId ->
                        selectedSheetId = sheetId
                        onSelectSheet?.invoke(sheetId)
                    },
                    associatedSource = associatedSource,
                    noteEditorState = noteEditorState,
                    onNoteTitleChange = onNoteTitleChange,
                    onNoteBodyChange = onNoteBodyChange,
                    onNoteTogglePreview = onNoteTogglePreview,
                    onNoteInsertSnippet = onNoteInsertSnippet,
                    onNoteSave = onNoteSave,
                    onNoteBack = onNoteBack,
                    onInspectSource = onInspectSource,
                    onOpenNote = onOpenNote,
                    onMoveSourceToVault = onMoveSourceToVault,
                    onRequestDeleteSource = { source ->
                        if (onDeleteSource != null) {
                            pendingDeleteSource = source
                        }
                    },
                    onClose = onClose,
                    onNoteToggleAllowCloudAi = onNoteToggleAllowCloudAi,
                    onNoteToggleAllowEncryptedSync = onNoteToggleAllowEncryptedSync,
                    onAskAboutSource = onAskAboutSource,
                    onSourcePageChange = onSourcePageChange,
                )
            }
        }

        state.actionFeedback?.takeIf { it.isNotBlank() }?.let { feedback ->
            val isErrorOrDenied = feedback.contains("denied", ignoreCase = true) ||
                feedback.contains("blocked", ignoreCase = true) ||
                feedback.contains("unavailable", ignoreCase = true) ||
                feedback.contains("error", ignoreCase = true) ||
                feedback.contains("failed", ignoreCase = true)
            Surface(
                color = if (isErrorOrDenied) trust.blockedContainer else trust.onDeviceContainer,
                border = BorderStroke(
                    1.dp,
                    if (isErrorOrDenied) trust.blockedBorder else trust.onDeviceBorder,
                ),
                shape = VaultShapes.small,
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 6.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite }
                    .testTag("artifact_workspace_feedback"),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = feedback,
                        style = MaterialTheme.typography.labelMedium,
                        color = if (isErrorOrDenied) trust.blockedCrimson else trust.onDeviceTeal,
                        modifier = Modifier.weight(1f),
                    )
                    if (!canToggleFullscreen && feedback.startsWith("Scoped follow-up", ignoreCase = true)) {
                        TextButton(
                            onClick = onClose,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("artifact_feedback_return_chat_btn"),
                        ) {
                            Text("Return to Chat")
                        }
                    }
                }
            }
        }

        HorizontalDivider(color = trust.outlineSubtle)

        // 5. Bottom Scoped Action Bar
        Surface(color = trust.surfaceContainer) {
            FlowRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AssistChip(
                    onClick = { onAskAboutView?.invoke(activeBlock, activeTab) },
                    enabled = onAskAboutView != null,
                    label = { Text("Ask about this view") },
                    leadingIcon = {
                        Icon(
                            imageVector = VaultIcons.Sparkle,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                    },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("artifact_ask_about_view_btn"),
                )
                OutlinedButton(
                    onClick = { onSaveAsNote?.invoke(activeBlock) },
                    enabled = onSaveAsNote != null,
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("artifact_save_note_btn"),
                ) {
                    Text("Save as Note")
                }
                OutlinedButton(
                    onClick = { onCopyArtifact?.invoke(activeBlock) },
                    enabled = onCopyArtifact != null,
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("artifact_copy_btn"),
                ) {
                    Text("Copy")
                }
                if (activeBlock is RichArtifactBlockUi.DataTableBlockUi ||
                    activeBlock is RichArtifactBlockUi.SheetViewBlockUi ||
                    activeBlock is RichArtifactBlockUi.ChartBlockUi ||
                    activeBlock is RichArtifactBlockUi.KpiMetricsBlockUi
                ) {
                    OutlinedButton(
                        onClick = { onExportCsv?.invoke(activeBlock) },
                        enabled = onExportCsv != null,
                        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("artifact_export_csv_btn"),
                    ) {
                        Text("Export CSV")
                    }
                }
            }
        }
    }
}

@Composable
private fun WorkspaceTabBody(
    block: RichArtifactBlockUi,
    tab: ArtifactWorkspaceTabKind,
    isVaultUnlocked: Boolean,
    sheetPages: Map<String, SheetPageDataUi>,
    selectedSheetId: String?,
    onSelectSheet: ((String) -> Unit)?,
    associatedSource: KnowledgeSourceUi?,
    noteEditorState: NoteEditorUiState?,
    onNoteTitleChange: (String) -> Unit,
    onNoteBodyChange: (String) -> Unit,
    onNoteTogglePreview: (Boolean) -> Unit,
    onNoteInsertSnippet: (String) -> Unit,
    onNoteSave: () -> Unit,
    onNoteBack: () -> Unit,
    onInspectSource: ((String) -> Unit)?,
    onOpenNote: ((String) -> Unit)?,
    onMoveSourceToVault: ((String) -> Unit)?,
    onRequestDeleteSource: (KnowledgeSourceUi) -> Unit,
    onClose: () -> Unit,
    onNoteToggleAllowCloudAi: (Boolean) -> Unit = {},
    onNoteToggleAllowEncryptedSync: (Boolean) -> Unit = {},
    onAskAboutSource: ((KnowledgeSourceUi) -> Unit)? = null,
    onSourcePageChange: ((String, Int) -> Unit)? = null,
) {
    when {
        block is RichArtifactBlockUi.KpiMetricsBlockUi && tab == ArtifactWorkspaceTabKind.METRICS -> {
            Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                KpiMetricStripCard(
                    block = block,
                    showProvenanceFooter = false,
                    showHeader = false,
                    embedded = true,
                )
            }
        }
        block is RichArtifactBlockUi.ChartBlockUi && tab == ArtifactWorkspaceTabKind.CHART -> {
            Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                DeterministicChartCard(
                    state = block.toDeterministicChartUiState(),
                    showHeader = false,
                    embedded = true,
                )
            }
        }
        block is RichArtifactBlockUi.DataTableBlockUi && tab == ArtifactWorkspaceTabKind.TABLE -> {
            ResponseDataTable(
                block = block,
                mode = DataTablePresentationMode.WORKSPACE_FULL,
                showHeader = false,
                showProvenanceFooter = false,
                embedded = true,
            )
        }
        block is RichArtifactBlockUi.DataTableBlockUi && tab == ArtifactWorkspaceTabKind.CHART -> {
            Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                DeterministicChartCard(
                    state = block.toDerivedChartBlock().toDeterministicChartUiState(),
                    showHeader = false,
                    embedded = true,
                )
            }
        }
        block is RichArtifactBlockUi.DataTableBlockUi && tab == ArtifactWorkspaceTabKind.SHEET -> {
            val baseSheetBlock = remember(block, sheetPages, selectedSheetId) {
                block.toSheetBlockForWorkspace(sheetPages, selectedSheetId)
            }
            val effectiveSheetBlock = selectedSheetId?.let { sid ->
                val targetName = sheetPages[sid]?.sheetName
                    ?: baseSheetBlock.workbookSheets.firstOrNull { it.sheetId == sid }?.sheetName
                if (targetName != null && targetName != baseSheetBlock.activeSheetName) {
                    baseSheetBlock.copy(activeSheetName = targetName)
                } else {
                    baseSheetBlock
                }
            } ?: baseSheetBlock
            SheetResultExplorer(
                block = effectiveSheetBlock,
                mode = SheetPresentationMode.WORKSPACE_FULL,
                sheetPages = sheetPages,
                onSelectSheet = onSelectSheet,
                showHeader = false,
                showProvenanceFooter = false,
                embedded = true,
            )
        }
        block is RichArtifactBlockUi.SheetViewBlockUi && tab == ArtifactWorkspaceTabKind.SHEET -> {
            val effectiveSheetBlock = selectedSheetId?.let { sid ->
                val targetName = sheetPages[sid]?.sheetName
                    ?: block.workbookSheets.firstOrNull { it.sheetId == sid }?.sheetName
                if (targetName != null && targetName != block.activeSheetName) {
                    block.copy(activeSheetName = targetName)
                } else {
                    block
                }
            } ?: block
            SheetResultExplorer(
                block = effectiveSheetBlock,
                mode = SheetPresentationMode.WORKSPACE_FULL,
                sheetPages = sheetPages,
                onSelectSheet = onSelectSheet,
                showHeader = false,
                showProvenanceFooter = false,
                embedded = true,
            )
        }
        block is RichArtifactBlockUi.DiagramBlockUi &&
            (tab == ArtifactWorkspaceTabKind.DIAGRAM || tab == ArtifactWorkspaceTabKind.OUTLINE) -> {
            Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                ResponseDiagramCard(
                    block = block,
                    showProvenanceFooter = false,
                    isCompactPreview = false,
                    initialOutlineMode = tab == ArtifactWorkspaceTabKind.OUTLINE,
                    showHeader = false,
                    embedded = true,
                )
            }
        }
        block is RichArtifactBlockUi.ComparisonCalloutBlockUi && tab == ArtifactWorkspaceTabKind.SUMMARY -> {
            Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                ComparisonCalloutCard(
                    block = block,
                    showProvenanceFooter = false,
                    showHeader = false,
                    embedded = true,
                )
            }
        }
        tab == ArtifactWorkspaceTabKind.TABLE -> {
            ResponseDataTable(
                block = block.toTableBlockForWorkspace(sheetPages, selectedSheetId),
                mode = DataTablePresentationMode.WORKSPACE_FULL,
                showHeader = false,
                showProvenanceFooter = false,
                embedded = true,
            )
        }
        tab == ArtifactWorkspaceTabKind.NOTE -> {
            if (noteEditorState != null) {
                MarkdownNoteEditorScreen(
                    state = noteEditorState,
                    onTitleChange = onNoteTitleChange,
                    onBodyChange = onNoteBodyChange,
                    onTogglePreview = onNoteTogglePreview,
                    onInsertSnippet = onNoteInsertSnippet,
                    onSave = onNoteSave,
                    onBack = onNoteBack,
                    onToggleAllowCloudAi = onNoteToggleAllowCloudAi,
                    onToggleAllowEncryptedSync = onNoteToggleAllowEncryptedSync,
                    modifier = Modifier.fillMaxSize(),
                )
            } else if (block is RichArtifactBlockUi.SourcePreviewBlockUi) {
                Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                    SourcePreviewCard(
                        block = block,
                        onInspectSource = onInspectSource,
                        onOpenNote = onOpenNote,
                        showProvenanceFooter = false,
                        showHeader = false,
                        embedded = true,
                    )
                }
            }
        }
        tab == ArtifactWorkspaceTabKind.SOURCE -> {
            when {
                associatedSource != null -> {
                    SourceViewerSheet(
                        source = associatedSource,
                        isVaultUnlocked = isVaultUnlocked,
                        onDismiss = onClose,
                        onMoveToVault = { onMoveSourceToVault?.invoke(associatedSource.sourceId) },
                        onDelete = { onRequestDeleteSource(associatedSource) },
                        onPageChange = onSourcePageChange?.let { handler ->
                            { page -> handler(associatedSource.sourceId, page) }
                        },
                        showCloseAction = false,
                        onEditNote = onOpenNote,
                        onAskAboutSource = onAskAboutSource,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
                block is RichArtifactBlockUi.SourcePreviewBlockUi -> {
                    Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                        SourcePreviewCard(
                            block = block,
                            onInspectSource = onInspectSource,
                            onOpenNote = onOpenNote,
                            showProvenanceFooter = false,
                            showHeader = false,
                            embedded = true,
                        )
                    }
                }
                else -> {
                    ArtifactProvenanceSourceView(block = block)
                }
            }
        }
        else -> {
            ArtifactProvenanceSourceView(block = block)
        }
    }
}

@Composable
private fun ArtifactProvenanceSourceView(block: RichArtifactBlockUi) {
    val trust = LocalTrustColors.current
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Surface(
            shape = VaultShapes.small,
            color = trust.surfaceContainerHigh,
            border = BorderStroke(1.dp, trust.outlineSubtle),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text("Source Provenance", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                Text(
                    text = block.provenance.sourceLineageSummary ?: "Host-verified session artifact",
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.primaryInk,
                )
                Text(
                    text = "Observed Engine: ${block.provenance.observedSource.displayLabel()} · Authority: ${block.provenance.groundingBadgeLabel}",
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.mutedMetadata,
                )
                block.provenance.sourceRecordId?.let { id ->
                    Text(
                        text = "Record ID: $id (rev ${block.provenance.sourceRevision ?: 1})",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                    )
                }
            }
        }
    }
}

@Composable
private fun WorkspaceBadgePill(
    text: String,
    fg: Color,
    bg: Color,
    border: Color,
) {
    Surface(
        shape = VaultShapes.extraSmall,
        color = bg,
        border = BorderStroke(1.dp, border),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelMedium,
            color = fg,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
        )
    }
}

private fun RichArtifactBlockUi.DataTableBlockUi.toSheetBlockForWorkspace(
    sheetPages: Map<String, SheetPageDataUi> = emptyMap(),
    selectedSheetId: String? = null,
): RichArtifactBlockUi.SheetViewBlockUi {
    val tabs = sheetPages.values.map { page ->
        SheetTabSummaryUi(
            sheetId = page.sheetId,
            sheetName = page.sheetName,
            rowCount = page.totalRowCount,
            columnCount = page.columns.size,
        )
    }
    val activePage = selectedSheetId?.let { sheetPages[it] } ?: sheetPages.values.firstOrNull()
    return RichArtifactBlockUi.SheetViewBlockUi(
        blockId = "${blockId}_sheet",
        title = title,
        caption = caption,
        activeSheetName = activePage?.sheetName ?: title.ifBlank { "Sheet 1" },
        columns = activePage?.columns ?: columns,
        rows = activePage?.rows ?: rows,
        totalRowCount = activePage?.totalRowCount ?: totalRowCount,
        inlinePreviewRowCount = inlinePreviewRowCount,
        pageRowSize = pageRowSize,
        workbookSheets = tabs,
        provenance = provenance,
        availableTabs = availableTabs,
    )
}

private fun RichArtifactBlockUi.toTableBlockForWorkspace(
    sheetPages: Map<String, SheetPageDataUi> = emptyMap(),
    selectedSheetId: String? = null,
): RichArtifactBlockUi.DataTableBlockUi =
    when (this) {
        is RichArtifactBlockUi.DataTableBlockUi -> this
        is RichArtifactBlockUi.SheetViewBlockUi -> {
            val activeSheetId = selectedSheetId
                ?: workbookSheets.firstOrNull { it.sheetName == activeSheetName }?.sheetId
                ?: workbookSheets.firstOrNull()?.sheetId
                ?: activeSheetName
            val pageOverride = sheetPages[activeSheetId]
            RichArtifactBlockUi.DataTableBlockUi(
                blockId = "${blockId}_table",
                title = title,
                caption = caption,
                columns = pageOverride?.columns ?: columns,
                rows = pageOverride?.rows ?: rows,
                totalRowCount = pageOverride?.totalRowCount ?: totalRowCount,
                provenance = provenance,
                availableTabs = availableTabs,
            )
        }
        is RichArtifactBlockUi.ChartBlockUi -> {
            val firstSeries = series.firstOrNull()
            val cols = buildList {
                add(DataTableColumnUi(xAxisLabel ?: "Category", TableColumnTypeHint.TEXT))
                series.forEach { s ->
                    val effectiveUnit = s.unitOrCurrency ?: unitOrCurrency
                    val hint = if (!effectiveUnit.isNullOrBlank() && effectiveUnit != "%") {
                        TableColumnTypeHint.MONEY
                    } else {
                        TableColumnTypeHint.DECIMAL
                    }
                    add(DataTableColumnUi(s.seriesName, hint, unitOrCurrency = effectiveUnit))
                }
            }
            val rowCount = firstSeries?.points?.size ?: 0
            val rows = (0 until rowCount).map { rowIdx ->
                val label = firstSeries?.points?.getOrNull(rowIdx)?.label.orEmpty()
                val cells = buildList {
                    add(DataTableCellUi(label, label))
                    series.forEach { s ->
                        val pt = s.points.getOrNull(rowIdx)
                        add(
                            if (pt != null) {
                                DataTableCellUi(pt.formattedValue, pt.formattedValue, pt.exactValue, isNull = false)
                            } else {
                                DataTableCellUi(null, "NULL", null, isNull = true)
                            }
                        )
                    }
                }
                DataTableRowUi(rowIdx, cells)
            }
            RichArtifactBlockUi.DataTableBlockUi(
                blockId = "${blockId}_table",
                title = title,
                caption = caption,
                columns = cols,
                rows = rows,
                totalRowCount = rows.size,
                nullCount = nullCount,
                zeroCount = zeroCount,
                provenance = provenance,
                availableTabs = availableTabs,
            )
        }
        is RichArtifactBlockUi.KpiMetricsBlockUi -> {
            val cols = listOf(
                DataTableColumnUi("Metric", TableColumnTypeHint.TEXT),
                DataTableColumnUi("Value", TableColumnTypeHint.DECIMAL),
                DataTableColumnUi("Unit", TableColumnTypeHint.TEXT),
                DataTableColumnUi("Delta", TableColumnTypeHint.TEXT),
            )
            val rows = tiles.mapIndexed { idx, tile ->
                DataTableRowUi(
                    rowIndex = idx,
                    cells = listOf(
                        DataTableCellUi(tile.label, tile.label),
                        DataTableCellUi(tile.formattedValue, tile.formattedValue, tile.exactValue),
                        DataTableCellUi(tile.unitOrCurrency, tile.unitOrCurrency ?: "NULL", isNull = tile.unitOrCurrency == null),
                        DataTableCellUi(tile.deltaLabel, tile.deltaLabel ?: "NULL", isNull = tile.deltaLabel == null),
                    ),
                )
            }
            RichArtifactBlockUi.DataTableBlockUi(
                blockId = "${blockId}_table",
                title = title,
                caption = caption,
                columns = cols,
                rows = rows,
                totalRowCount = rows.size,
                provenance = provenance,
                availableTabs = availableTabs,
            )
        }
        is RichArtifactBlockUi.ComparisonCalloutBlockUi -> {
            val cols = listOf(
                DataTableColumnUi("Criterion", TableColumnTypeHint.TEXT),
                DataTableColumnUi(leftHeader, TableColumnTypeHint.TEXT),
                DataTableColumnUi(rightHeader, TableColumnTypeHint.TEXT),
            )
            val rows = rows.mapIndexed { idx, row ->
                DataTableRowUi(
                    rowIndex = idx,
                    cells = listOf(
                        DataTableCellUi(row.criterion, row.criterion),
                        DataTableCellUi(row.leftValue, row.leftValue),
                        DataTableCellUi(row.rightValue, row.rightValue),
                    ),
                )
            }
            RichArtifactBlockUi.DataTableBlockUi(
                blockId = "${blockId}_table",
                title = title,
                caption = caption,
                columns = cols,
                rows = rows,
                totalRowCount = rows.size,
                provenance = provenance,
                availableTabs = availableTabs,
            )
        }
        else -> RichArtifactBlockUi.DataTableBlockUi(
            blockId = "${blockId}_table",
            title = title,
            caption = caption,
            columns = listOf(DataTableColumnUi("Item", TableColumnTypeHint.TEXT)),
            rows = emptyList(),
            totalRowCount = 0,
            provenance = provenance,
            availableTabs = availableTabs,
        )
    }

private tailrec fun Context.findOnBackPressedDispatcherOwner(): OnBackPressedDispatcherOwner? =
    when (this) {
        is OnBackPressedDispatcherOwner -> this
        is ContextWrapper -> baseContext.findOnBackPressedDispatcherOwner()
        else -> null
    }

private val DERIVED_CURRENCY_CLEAN_REGEX = Regex("""^(?:[A-Za-z]{3}\s+|[\$€£¥₹]\s*)""")

private fun parseDerivedNumericCell(raw: String?): BigDecimal? {
    val trimmed = raw?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val (parenNeg, unwrapped) = if (trimmed.length >= 3 && trimmed.startsWith("(") && trimmed.endsWith(")")) {
        true to trimmed.substring(1, trimmed.length - 1).trim()
    } else {
        false to trimmed
    }
    val leadingNeg = unwrapped.startsWith("-")
    val unsigned = unwrapped.removePrefix("-").removePrefix("+").trim()
        .replace(DERIVED_CURRENCY_CLEAN_REGEX, "")
        .replace(",", "")
        .trim()
    val parsed = runCatching { BigDecimal(unsigned) }.getOrNull() ?: return null
    val isNeg = parenNeg xor (leadingNeg || parsed.signum() < 0)
    return if (isNeg) parsed.abs().negate() else parsed.abs()
}

private fun RichArtifactBlockUi.DataTableBlockUi.toDerivedChartBlock(): RichArtifactBlockUi.ChartBlockUi {
    val labelColIdx = columns.indexOfFirst { it.typeHint == TableColumnTypeHint.TEXT || it.typeHint == TableColumnTypeHint.DATE_ONLY }
        .coerceAtLeast(0)
    val valueColIdx = columns.indexOfFirst {
        it.typeHint in setOf(TableColumnTypeHint.MONEY, TableColumnTypeHint.DECIMAL, TableColumnTypeHint.INTEGER)
    }.takeIf { it >= 0 } ?: 0
    val valueCol = columns.getOrNull(valueColIdx)
    val points = rows.mapNotNull { row ->
        val label = row.cells.getOrNull(labelColIdx)?.formattedText ?: "Row ${row.rowIndex + 1}"
        val cell = row.cells.getOrNull(valueColIdx)
        val num = if (cell != null && !cell.isNull) {
            cell.numericValue ?: parseDerivedNumericCell(cell.rawText ?: cell.formattedText)
        } else {
            null
        }
        num?.let {
            ChartPointUi(
                label = label,
                exactValue = it,
                formattedValue = cell?.formattedText?.takeIf { s -> s.isNotBlank() } ?: it.toPlainString(),
            )
        }
    }
    return RichArtifactBlockUi.ChartBlockUi(
        blockId = "${blockId}_chart",
        title = title,
        caption = caption,
        geometry = ChartGeometryKind.HORIZONTAL_BAR,
        series = listOf(
            ChartSeriesUi(
                seriesId = "col_$valueColIdx",
                seriesName = valueCol?.name ?: "Value",
                unitOrCurrency = valueCol?.unitOrCurrency,
                points = points,
            )
        ),
        unitOrCurrency = valueCol?.unitOrCurrency,
        rowCount = points.size,
        nullCount = nullCount,
        zeroCount = zeroCount,
        provenance = provenance,
        availableTabs = availableTabs,
    )
}
