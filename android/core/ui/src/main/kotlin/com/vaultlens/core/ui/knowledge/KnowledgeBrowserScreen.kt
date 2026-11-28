package com.vaultlens.core.ui.knowledge

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors

enum class KnowledgeFilterUi {
    ALL,
    NORMAL,
    VAULT,
    NEVER,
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
)

@Immutable
data class KnowledgeBrowserUiState(
    val query: String = "",
    val activeFilter: KnowledgeFilterUi = KnowledgeFilterUi.ALL,
    val sources: List<KnowledgeSourceUi> = emptyList(),
    val isVaultUnlocked: Boolean = false,
    val selectedSource: KnowledgeSourceUi? = null,
)

/**
 * Local document/note/CSV knowledge manager enforcing NEVER-egress visibility and locked-Vault sealing.
 */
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
) {
    val trust = LocalTrustColors.current

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(12.dp)
            .testTag("knowledge_browser_screen"),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("Knowledge Corpus", style = MaterialTheme.typography.headlineMedium, color = trust.primaryInk)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(
                    onClick = onImportFile,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Import") }
                OutlinedButton(
                    onClick = onImportCsv,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("CSV") }
            }
        }

        OutlinedTextField(
            value = state.query,
            onValueChange = onQueryChange,
            placeholder = { Text("Filter local files & notes...") },
            modifier = Modifier
                .fillMaxWidth()
                .testTag("knowledge_search_input"),
        )

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState()),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            KnowledgeFilterUi.entries.forEach { filter ->
                FilterChip(
                    selected = filter == state.activeFilter,
                    onClick = { onFilterChange(filter) },
                    label = { Text(filter.name) },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("knowledge_filter_${filter.name}"),
                )
            }
        }

        LazyColumn(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            items(state.sources, key = { it.sourceId }) { source ->
                val badgeColor = when {
                    source.sensitivity == "NEVER" -> trust.blockedCrimson
                    source.isVault -> trust.deviceOnlyAmber
                    else -> trust.approvedCloudSky
                }
                val badgeText = when {
                    source.sensitivity == "NEVER" -> "Never Egress"
                    source.isVault -> "VAULT"
                    else -> "NORMAL"
                }

                Card(
                    colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Text(
                                text = if (source.isVault && !state.isVaultUnlocked) "Sealed Vault Source" else source.title,
                                style = MaterialTheme.typography.titleMedium,
                                color = trust.primaryInk,
                            )
                            Text(badgeText, style = MaterialTheme.typography.labelMedium, color = badgeColor)
                        }
                        Text(
                            text = if (source.isVault && !state.isVaultUnlocked) {
                                "Sealed inside locked Vault"
                            } else {
                                "${source.sourceKind} · ${source.sizeLabel} · ${source.updatedLabel}"
                            },
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.mutedMetadata,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            TextButton(
                                onClick = { onSelectSource(source) },
                                enabled = !(source.isVault && !state.isVaultUnlocked),
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("inspect_source_${source.sourceId}"),
                            ) { Text("Inspect") }

                            if (source.canMoveToVault) {
                                TextButton(
                                    onClick = { onMoveToVault(source.sourceId) },
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("move_to_vault_${source.sourceId}"),
                                ) { Text("Move to Vault") }
                            }

                            if (source.canDelete) {
                                TextButton(
                                    onClick = { onDeleteSource(source.sourceId) },
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                                ) { Text("Delete") }
                            }
                        }
                    }
                }
            }
        }
    }

    state.selectedSource?.let { selected ->
        SourceViewerSheet(
            source = selected,
            isVaultUnlocked = state.isVaultUnlocked,
            onDismiss = onDismissViewer,
            onMoveToVault = { onMoveToVault(selected.sourceId) },
            onDelete = { onDeleteSource(selected.sourceId) },
        )
    }
}
