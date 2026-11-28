package com.vaultlens.core.ui.knowledge

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.chat.SafeMarkdownBlock
import com.vaultlens.core.ui.theme.LocalTrustColors

/**
 * Inspectable document/note/dataset sheet with policy badges and Move-to-Vault control.
 */
@Composable
fun SourceViewerSheet(
    source: KnowledgeSourceUi,
    isVaultUnlocked: Boolean,
    onDismiss: () -> Unit,
    onMoveToVault: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current

    Card(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(12.dp)
            .testTag("source_viewer_sheet"),
        colors = CardDefaults.cardColors(containerColor = trust.responseSurface),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = if (source.isVault && !isVaultUnlocked) "Sealed Vault Source" else source.title,
                    style = MaterialTheme.typography.titleMedium,
                    color = trust.primaryInk,
                )
                TextButton(
                    onClick = onDismiss,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Close") }
            }

            if (source.isVault && !isVaultUnlocked) {
                Text(
                    text = "Unlock the Vault to inspect sealed contents.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.blockedCrimson,
                )
                return@Column
            }

            source.metadataRows.forEach { (key, value) ->
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(key, style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                    Text(value, style = MaterialTheme.typography.labelMedium, color = trust.primaryInk)
                }
            }

            SafeMarkdownBlock(
                markdown = source.rawContentPreview,
                isDeviceOnly = source.isVault || source.sensitivity == "NEVER",
                onInternalCitationClick = {},
                onExternalLinkConfirmed = {},
                onCopyCodeBlock = {},
            )

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (source.canMoveToVault) {
                    OutlinedButton(
                        onClick = onMoveToVault,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("source_viewer_move_to_vault_btn"),
                    ) { Text("Move to Vault") }
                }
                if (source.canDelete) {
                    OutlinedButton(
                        onClick = onDelete,
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                    ) { Text("Delete") }
                }
            }
        }
    }
}
