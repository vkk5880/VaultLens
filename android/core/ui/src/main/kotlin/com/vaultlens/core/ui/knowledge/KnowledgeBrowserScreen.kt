package com.vaultlens.core.ui.knowledge

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfo
import androidx.compose.material3.adaptive.layout.AnimatedPane
import androidx.compose.material3.adaptive.layout.ListDetailPaneScaffold
import androidx.compose.material3.adaptive.layout.calculatePaneScaffoldDirective
import androidx.compose.material3.adaptive.navigation.rememberListDetailPaneScaffoldNavigator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusTarget
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.Utf16Offsets
import com.vaultlens.core.ui.shell.LocalAdaptiveShellPosture
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons
import com.vaultlens.core.ui.vault.VaultTransitionStepUi
import com.vaultlens.core.ui.vault.VaultTransitionStepperCard

enum class KnowledgeFilterUi(val label: String) {
    ALL("All"),
    NORMAL("Normal"),
    VAULT("Vault"),
    NEVER("Local Only"),
}

private enum class KnowledgeSortUi(val label: String) {
    RECENT("Recent"),
    TITLE("Title"),
    TYPE("Type"),
}

@Immutable
data class KnowledgeSourceUi(
    val sourceId: String,
    val title: String,
    val sourceKind: String,
    val tierLabel: String,
    val sensitivity: String,
    val sizeLabel: String,
    val updatedLabel: String,
    val isVault: Boolean,
    val isLocked: Boolean,
    val canDelete: Boolean,
    val canMoveToVault: Boolean,
    val rawContentPreview: String,
    val metadataRows: List<Pair<String, String>> = emptyList(),
    val highlightedSpan: Utf16Offsets? = null,
    val currentPage: Int? = null,
    val totalPages: Int? = null,
    val partialIngestion: Boolean = false,
    val isUnavailableOrStale: Boolean = false,
)

@Immutable
data class KnowledgeBrowserUiState(
    val query: String = "",
    val activeFilter: KnowledgeFilterUi = KnowledgeFilterUi.ALL,
    val sources: List<KnowledgeSourceUi> = emptyList(),
    val isVaultUnlocked: Boolean = false,
    val selectedSource: KnowledgeSourceUi? = null,
    val hasAnyCorpus: Boolean = sources.isNotEmpty(),
    val activeTransitionStep: VaultTransitionStepUi? = null,
    val transitionLabel: String? = null,
)

private fun sourceKindIcon(kind: String): ImageVector = when (kind.uppercase()) {
    "NOTE" -> VaultIcons.Note
    "CSV", "DATASET" -> VaultIcons.Dataset
    else -> VaultIcons.Document
}

/**
 * Adaptive local document/note/CSV knowledge manager (`ListDetailPaneScaffold`) enforcing
 * NEVER-egress visibility, locked-Vault zero-leak sealing, cohesive authoring/import header,
 * and AlertDialog-confirmed deletion.
 */
@OptIn(
    ExperimentalMaterial3AdaptiveApi::class,
    ExperimentalMaterial3Api::class,
    ExperimentalLayoutApi::class,
)
@Composable
fun KnowledgeBrowserScreen(
    state: KnowledgeBrowserUiState,
    onQueryChange: (String) -> Unit,
    onFilterChange: (KnowledgeFilterUi) -> Unit,
    onImportFile: () -> Unit,
    onImportCsv: () -> Unit,
    onSelectSource: (KnowledgeSourceUi) -> Unit,
    onDismissViewer: () -> Unit,
    onMoveToVault: (String) -> Unit,
    onDeleteSource: (String) -> Unit,
    modifier: Modifier = Modifier,
    windowWidthDpOverride: Int? = null,
    onPageChange: ((String, Int) -> Unit)? = null,
    onNewNote: (() -> Unit)? = null,
    onEditNote: ((String) -> Unit)? = null,
    onAskAboutSource: ((KnowledgeSourceUi) -> Unit)? = null,
) {
    val trust = LocalTrustColors.current
    val focusManager = LocalFocusManager.current
    val shellPosture = LocalAdaptiveShellPosture.current
    val effectiveWidthDp = windowWidthDpOverride ?: LocalConfiguration.current.screenWidthDp
    val isSplitPane = effectiveWidthDp >= 600

    LaunchedEffect(Unit) {
        focusManager.clearFocus()
    }
    var lastObservedSourceCount by remember { mutableIntStateOf(state.sources.size) }
    LaunchedEffect(state.sources.size) {
        if (state.sources.size != lastObservedSourceCount) {
            lastObservedSourceCount = state.sources.size
            if (state.query.isEmpty()) {
                focusManager.clearFocus()
            }
        }
    }

    val baseDirective = calculatePaneScaffoldDirective(currentWindowAdaptiveInfo())
    val directive = baseDirective.copy(
        maxHorizontalPartitions = if (isSplitPane) 2 else 1,
        horizontalPartitionSpacerSize = if (isSplitPane) {
            maxOf(baseDirective.horizontalPartitionSpacerSize, shellPosture.hingeGutterDp, 16.dp)
        } else {
            0.dp
        },
    )
    val navigator = rememberListDetailPaneScaffoldNavigator<String>(
        scaffoldDirective = directive,
    )
    var pendingDeleteSource by remember { mutableStateOf<KnowledgeSourceUi?>(null) }
    var activeSort by remember { mutableStateOf(KnowledgeSortUi.RECENT) }
    val sortedSources = remember(state.sources, activeSort) {
        when (activeSort) {
            KnowledgeSortUi.RECENT -> state.sources
            KnowledgeSortUi.TITLE -> state.sources.sortedBy { it.title.lowercase() }
            KnowledgeSortUi.TYPE -> state.sources.sortedWith(
                compareBy<KnowledgeSourceUi> { it.sourceKind.lowercase() }.thenBy { it.title.lowercase() },
            )
        }
    }

    ListDetailPaneScaffold(
        directive = directive,
        value = navigator.scaffoldValue,
        modifier = modifier
            .fillMaxSize()
            .testTag("knowledge_browser_screen"),
        listPane = {
            AnimatedPane {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(12.dp)
                        .testTag("knowledge_list_pane"),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    FlowRow(
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("knowledge_header_bar"),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = "Knowledge Corpus",
                            style = MaterialTheme.typography.headlineMedium,
                            color = trust.primaryInk,
                            modifier = Modifier
                                .align(Alignment.CenterVertically)
                                .focusTarget(),
                        )
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            if (onNewNote != null) {
                                Button(
                                    onClick = onNewNote,
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = trust.onDeviceTeal,
                                        contentColor = trust.canvasBackground,
                                    ),
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("knowledge_new_note_btn"),
                                ) {
                                    Icon(
                                        imageVector = VaultIcons.Add,
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Text("New Note", modifier = Modifier.padding(start = 6.dp))
                                }
                            }
                            OutlinedButton(
                                onClick = {
                                    focusManager.clearFocus()
                                    onImportFile()
                                },
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("knowledge_import_file_btn"),
                            ) { Text("Import") }
                            OutlinedButton(
                                onClick = {
                                    focusManager.clearFocus()
                                    onImportCsv()
                                },
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("knowledge_import_csv_btn"),
                            ) { Text("CSV") }
                        }
                    }

                    OutlinedTextField(
                        value = state.query,
                        onValueChange = onQueryChange,
                        label = { Text("Search knowledge") },
                        placeholder = { Text("Filter local files & notes...") },
                        leadingIcon = {
                            Icon(
                                imageVector = VaultIcons.Search,
                                contentDescription = null,
                                tint = trust.mutedMetadata,
                            )
                        },
                        trailingIcon = if (state.query.isNotEmpty()) {
                            {
                                IconButton(
                                    onClick = { onQueryChange("") },
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("knowledge_clear_search_btn"),
                                ) {
                                    Icon(
                                        imageVector = VaultIcons.Close,
                                        contentDescription = "Clear search",
                                        tint = trust.mutedMetadata,
                                    )
                                }
                            }
                        } else {
                            null
                        },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        shape = MaterialTheme.shapes.small,
                        modifier = Modifier
                            .fillMaxWidth()
                            .sizeIn(minHeight = 56.dp)
                            .testTag("knowledge_search_input"),
                    )

                    LaunchedEffect(Unit) {
                        focusManager.clearFocus()
                    }
                    LaunchedEffect(state.sources.size) {
                        if (state.query.isEmpty()) {
                            focusManager.clearFocus()
                        }
                    }

                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        KnowledgeFilterUi.entries.forEach { filter ->
                            val selected = filter == state.activeFilter
                            FilterChip(
                                selected = selected,
                                onClick = { onFilterChange(filter) },
                                leadingIcon = if (selected) {
                                    {
                                        Icon(
                                            imageVector = VaultIcons.Check,
                                            contentDescription = null,
                                            modifier = Modifier.size(16.dp),
                                        )
                                    }
                                } else {
                                    null
                                },
                                label = { Text(filter.label) },
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("knowledge_filter_${filter.name}"),
                            )
                        }
                    }

                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            KnowledgeSortUi.entries.forEach { sort ->
                                val selected = sort == activeSort
                                FilterChip(
                                    selected = selected,
                                    onClick = { activeSort = sort },
                                    leadingIcon = if (selected) {
                                        {
                                            Icon(
                                                imageVector = VaultIcons.Check,
                                                contentDescription = null,
                                                modifier = Modifier.size(16.dp),
                                            )
                                        }
                                    } else {
                                        null
                                    },
                                    label = { Text(sort.label) },
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("knowledge_sort_${sort.name}"),
                                )
                            }
                        }

                        Surface(
                            shape = MaterialTheme.shapes.extraSmall,
                            color = trust.onDeviceContainer,
                            border = BorderStroke(1.dp, trust.onDeviceBorder),
                            modifier = Modifier
                                .align(Alignment.CenterVertically)
                                .testTag("knowledge_instant_local_ai_badge"),
                        ) {
                            Text(
                                text = "⚡ Instant Local AI Ready",
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.onDeviceTeal,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                            )
                        }
                    }

                    val isSealedVaultFilter =
                        state.activeFilter == KnowledgeFilterUi.VAULT && !state.isVaultUnlocked

                    if (state.activeTransitionStep != null || !state.transitionLabel.isNullOrBlank()) {
                        VaultTransitionStepperCard(
                            activeStep = state.activeTransitionStep,
                            fallbackLabel = state.transitionLabel,
                        )
                    }

                    if (isSealedVaultFilter) {
                        Card(
                            shape = MaterialTheme.shapes.medium,
                            border = BorderStroke(1.dp, trust.vaultBorder),
                            colors = CardDefaults.cardColors(containerColor = trust.vaultContainer),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("knowledge_sealed_vault_banner"),
                        ) {
                            Row(
                                modifier = Modifier.padding(16.dp),
                                horizontalArrangement = Arrangement.spacedBy(12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(
                                    imageVector = VaultIcons.VaultLocked,
                                    contentDescription = null,
                                    tint = trust.vaultIndigo,
                                    modifier = Modifier.size(24.dp),
                                )
                                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                    Text(
                                        text = "Vault is sealed",
                                        style = MaterialTheme.typography.titleMedium,
                                        color = trust.vaultIndigo,
                                    )
                                    Text(
                                        text = "Vault is sealed — Unlock Vault to browse encrypted records",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = trust.primaryInk,
                                    )
                                }
                            }
                        }
                    } else if (state.sources.isEmpty()) {
                        val hasFilters = state.query.isNotBlank() ||
                            state.activeFilter != KnowledgeFilterUi.ALL
                        Card(
                            shape = MaterialTheme.shapes.medium,
                            border = BorderStroke(1.dp, trust.outlineSubtle),
                            colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag(
                                    if (hasFilters) {
                                        "knowledge_no_matches_state"
                                    } else {
                                        "knowledge_empty_corpus_state"
                                    },
                                ),
                        ) {
                            Column(
                                modifier = Modifier.padding(16.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Text(
                                    text = if (hasFilters) "No matching local sources" else "No local knowledge yet",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = trust.primaryInk,
                                )
                                Text(
                                    text = if (hasFilters) {
                                        "No sources matched your current search or tier filter."
                                    } else {
                                        "Create a Markdown note or import local PDFs, text files, or CSV datasets to search and ask privately."
                                    },
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = trust.mutedMetadata,
                                )
                                if (hasFilters) {
                                    OutlinedButton(
                                        onClick = {
                                            onQueryChange("")
                                            onFilterChange(KnowledgeFilterUi.ALL)
                                        },
                                        modifier = Modifier
                                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                            .testTag("knowledge_clear_filters_btn"),
                                    ) {
                                        Text("Clear filters")
                                    }
                                }
                            }
                        }
                    } else {
                        LazyColumn(
                            modifier = Modifier.fillMaxWidth().weight(1f),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            items(sortedSources, key = { it.sourceId }) { source ->
                                val isSealedSource = source.isVault && !state.isVaultUnlocked
                                val isLocalOnlySource = !source.isVault && (
                                    source.sensitivity.equals("NEVER", ignoreCase = true) ||
                                        source.sensitivity.equals("LOCAL_ONLY", ignoreCase = true)
                                )
                                val badgeFg = when {
                                    isLocalOnlySource -> trust.onDeviceTeal
                                    source.isVault -> trust.vaultIndigo
                                    else -> trust.approvedCloudSky
                                }
                                val badgeBg = when {
                                    isLocalOnlySource -> trust.onDeviceContainer
                                    source.isVault -> trust.vaultContainer
                                    else -> trust.approvedCloudContainer
                                }
                                val badgeBorder = when {
                                    isLocalOnlySource -> trust.onDeviceBorder
                                    source.isVault -> trust.vaultBorder
                                    else -> trust.approvedCloudBorder
                                }
                                val badgeIcon = when {
                                    isLocalOnlySource -> VaultIcons.Shield
                                    isSealedSource -> VaultIcons.VaultLocked
                                    source.isVault -> VaultIcons.VaultUnlocked
                                    else -> VaultIcons.Cloud
                                }
                                val badgeText = when {
                                    isLocalOnlySource -> "Never Egress"
                                    source.isVault -> "VAULT"
                                    else -> "Cloud Eligible"
                                }
                                val isSelected = state.selectedSource?.sourceId == source.sourceId

                                Card(
                                    shape = MaterialTheme.shapes.medium,
                                    border = BorderStroke(
                                        width = 1.dp,
                                        color = if (isSelected) trust.onDeviceTeal else trust.outlineSubtle,
                                    ),
                                    colors = CardDefaults.cardColors(
                                        containerColor = if (isSelected) {
                                            trust.surfaceContainerHigh
                                        } else {
                                            trust.surfaceContainer
                                        },
                                    ),
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable(enabled = !isSealedSource) { onSelectSource(source) }
                                        .testTag("knowledge_source_card_${source.sourceId}"),
                                ) {
                                    Column(
                                        modifier = Modifier.padding(14.dp),
                                        verticalArrangement = Arrangement.spacedBy(8.dp),
                                    ) {
                                        Row(
                                            modifier = Modifier.fillMaxWidth(),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Row(
                                                modifier = Modifier.weight(1f).padding(end = 8.dp),
                                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                Icon(
                                                    imageVector = if (isSealedSource) {
                                                        VaultIcons.VaultLocked
                                                    } else {
                                                        sourceKindIcon(source.sourceKind)
                                                    },
                                                    contentDescription = null,
                                                    tint = when {
                                                        isSealedSource -> trust.vaultIndigo
                                                        isLocalOnlySource -> trust.onDeviceTeal
                                                        else -> trust.mutedMetadata
                                                    },
                                                    modifier = Modifier.size(20.dp),
                                                )
                                                Text(
                                                    text = if (isSealedSource) "Sealed Vault Source" else source.title,
                                                    style = MaterialTheme.typography.titleMedium,
                                                    color = trust.primaryInk,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                            Surface(
                                                shape = MaterialTheme.shapes.extraSmall,
                                                color = badgeBg,
                                                border = BorderStroke(1.dp, badgeBorder),
                                                modifier = Modifier.testTag("source_posture_badge_${source.sourceId}"),
                                            ) {
                                                Row(
                                                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                                                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                ) {
                                                    Icon(
                                                        imageVector = badgeIcon,
                                                        contentDescription = null,
                                                        tint = badgeFg,
                                                        modifier = Modifier.size(14.dp),
                                                    )
                                                    Text(
                                                        text = badgeText,
                                                        style = MaterialTheme.typography.labelMedium,
                                                        color = badgeFg,
                                                    )
                                                }
                                            }
                                        }
                                        if (!isSealedSource && source.rawContentPreview.isNotBlank()) {
                                            Text(
                                                text = source.rawContentPreview,
                                                style = MaterialTheme.typography.bodyMedium,
                                                color = trust.mutedMetadata,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                        Text(
                                            text = if (isSealedSource) {
                                                "Sealed inside locked Vault"
                                            } else {
                                                "${source.sourceKind} · ${source.sizeLabel} · ${source.updatedLabel}"
                                            },
                                            style = MaterialTheme.typography.labelMedium,
                                            color = trust.mutedMetadata,
                                        )
                                        FlowRow(
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                            verticalArrangement = Arrangement.spacedBy(4.dp),
                                        ) {
                                            TextButton(
                                                onClick = { onSelectSource(source) },
                                                enabled = !isSealedSource,
                                                modifier = Modifier
                                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                    .testTag("inspect_source_${source.sourceId}"),
                                            ) { Text("Inspect") }

                                            if (source.canMoveToVault && !isSealedSource) {
                                                TextButton(
                                                    onClick = { onMoveToVault(source.sourceId) },
                                                    modifier = Modifier
                                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                        .testTag("move_to_vault_${source.sourceId}"),
                                                ) { Text("Move to Vault") }
                                            }

                                            if (source.canDelete && !isSealedSource) {
                                                TextButton(
                                                    onClick = { pendingDeleteSource = source },
                                                    colors = ButtonDefaults.textButtonColors(
                                                        contentColor = trust.blockedCrimson,
                                                    ),
                                                    modifier = Modifier
                                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                        .testTag("delete_source_${source.sourceId}"),
                                                ) { Text("Delete") }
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
            if (isSplitPane) {
                AnimatedPane {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(vertical = 12.dp, horizontal = 4.dp)
                            .testTag("knowledge_detail_pane"),
                    ) {
                        val selected = state.selectedSource
                        if (selected != null) {
                            SourceViewerSheet(
                                source = selected,
                                isVaultUnlocked = state.isVaultUnlocked,
                                onDismiss = onDismissViewer,
                                onMoveToVault = { onMoveToVault(selected.sourceId) },
                                onDelete = { pendingDeleteSource = selected },
                                onPageChange = onPageChange?.let { handler ->
                                    { page -> handler(selected.sourceId, page) }
                                },
                                showCloseAction = true,
                                onEditNote = onEditNote,
                                onAskAboutSource = onAskAboutSource,
                            )
                        } else {
                            Card(
                                shape = MaterialTheme.shapes.medium,
                                border = BorderStroke(1.dp, trust.outlineSubtle),
                                colors = CardDefaults.cardColors(containerColor = trust.surfaceContainerLow),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(12.dp)
                                    .testTag("knowledge_detail_placeholder"),
                            ) {
                                Column(
                                    modifier = Modifier.padding(20.dp),
                                    verticalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    Text(
                                        text = "Source Inspector",
                                        style = MaterialTheme.typography.titleMedium,
                                        color = trust.primaryInk,
                                    )
                                    Text(
                                        text = "Select a local document, note, or dataset from the list to inspect its policy posture, cited span, edit notes, or ask AI.",
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = trust.mutedMetadata,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        },
    )

    if (!isSplitPane && state.selectedSource != null) {
        val selected = state.selectedSource
        ModalBottomSheet(
            onDismissRequest = onDismissViewer,
            containerColor = trust.surfaceContainerHighest,
            scrimColor = trust.scrimModal,
            modifier = Modifier.testTag("knowledge_modal_viewer"),
        ) {
            SourceViewerSheet(
                source = selected,
                isVaultUnlocked = state.isVaultUnlocked,
                onDismiss = onDismissViewer,
                onMoveToVault = { onMoveToVault(selected.sourceId) },
                onDelete = { pendingDeleteSource = selected },
                onPageChange = onPageChange?.let { handler ->
                    { page -> handler(selected.sourceId, page) }
                },
                onEditNote = onEditNote,
                onAskAboutSource = onAskAboutSource,
            )
        }
    }

    pendingDeleteSource?.let { toDelete ->
        val displayTitle = if (toDelete.isVault && !state.isVaultUnlocked) {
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
                        onDeleteSource(toDelete.sourceId)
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
}
