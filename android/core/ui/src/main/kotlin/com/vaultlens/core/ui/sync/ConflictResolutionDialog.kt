package com.vaultlens.core.ui.sync

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors

enum class ConflictAction {
    KEEP_LOCAL,
    ACCEPT_REMOTE,
    KEEP_BOTH_SIBLINGS,
}

@Immutable
data class ConflictResolutionChoice(
    val conflictId: String,
    val action: ConflictAction,
)

@Immutable
data class ConflictItemUi(
    val conflictId: String,
    val title: String,
    val localUpdatedLabel: String,
    val remoteUpdatedLabel: String,
    val localSnippet: String,
    val remoteSnippet: String,
)

/**
 * Deterministic sibling conflict resolver avoiding silent overwrites or tombstone resurrection.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ConflictResolutionDialog(
    conflict: ConflictItemUi,
    onChoose: (ConflictResolutionChoice) -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("conflict_resolution_dialog"),
        colors = CardDefaults.cardColors(containerColor = trust.responseSurface),
        border = BorderStroke(1.dp, trust.deviceOnlyBorder),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text("Sync Conflict: ${conflict.title}", style = MaterialTheme.typography.titleMedium, color = trust.deviceOnlyAmber)
            Surface(
                shape = MaterialTheme.shapes.small,
                color = trust.surfaceContainer,
                border = BorderStroke(1.dp, trust.outlineSubtle),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text("This Device (${conflict.localUpdatedLabel})", style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                    Text(conflict.localSnippet, style = MaterialTheme.typography.bodyMedium, color = trust.primaryInk)
                }
            }
            Surface(
                shape = MaterialTheme.shapes.small,
                color = trust.surfaceContainer,
                border = BorderStroke(1.dp, trust.outlineSubtle),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text("Other Device (${conflict.remoteUpdatedLabel})", style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                    Text(conflict.remoteSnippet, style = MaterialTheme.typography.bodyMedium, color = trust.primaryInk)
                }
            }
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Button(
                    onClick = { onChoose(ConflictResolutionChoice(conflict.conflictId, ConflictAction.KEEP_BOTH_SIBLINGS)) },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("conflict_keep_both_btn"),
                ) { Text("Keep Both Siblings") }

                OutlinedButton(
                    onClick = { onChoose(ConflictResolutionChoice(conflict.conflictId, ConflictAction.KEEP_LOCAL)) },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("conflict_keep_local_btn"),
                ) { Text("Keep Local") }

                OutlinedButton(
                    onClick = { onChoose(ConflictResolutionChoice(conflict.conflictId, ConflictAction.ACCEPT_REMOTE)) },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("conflict_accept_remote_btn"),
                ) { Text("Accept Remote") }
            }
        }
    }
}
