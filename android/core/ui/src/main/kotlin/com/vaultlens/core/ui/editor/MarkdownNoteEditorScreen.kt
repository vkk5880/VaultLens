package com.vaultlens.core.ui.editor

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Button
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
import com.vaultlens.core.ui.chat.SafeMarkdownBlock
import com.vaultlens.core.ui.theme.LocalTrustColors

@Immutable
data class NoteEditorUiState(
    val noteId: String,
    val title: String,
    val bodyMarkdown: String,
    val isVaultTier: Boolean,
    val previewMode: Boolean,
    val dirty: Boolean,
    val wordCount: Int,
    val isLocked: Boolean = false,
    val saveStatusLabel: String = "",
)

/**
 * Markdown note editor with Write/Preview split, Vault isolation, and safe preview rendering.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MarkdownNoteEditorScreen(
    state: NoteEditorUiState,
    onTitleChange: (String) -> Unit,
    onBodyChange: (String) -> Unit,
    onTogglePreview: (Boolean) -> Unit,
    onInsertSnippet: (String) -> Unit,
    onSave: () -> Unit,
    onBack: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(12.dp)
            .testTag("markdown_note_editor"),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(
                onClick = onBack,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
            ) { Text("Back") }
            Text(
                text = if (state.isVaultTier) "VAULT · Secure Offline Note" else "NORMAL · Note",
                style = MaterialTheme.typography.labelMedium,
                color = if (state.isVaultTier) trust.deviceOnlyAmber else trust.approvedCloudSky,
            )
            Button(
                onClick = onSave,
                enabled = state.dirty && !state.isLocked,
                modifier = Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .testTag("editor_save_btn"),
            ) { Text("Save") }
        }

        if (state.isLocked) {
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = trust.deviceOnlyContainer),
            ) {
                Text(
                    text = "Vault Locked — Unlock to edit or view note.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.primaryInk,
                    modifier = Modifier.padding(16.dp),
                )
            }
            return@Column
        }

        OutlinedTextField(
            value = state.title,
            onValueChange = onTitleChange,
            label = { Text("Note Title") },
            modifier = Modifier
                .fillMaxWidth()
                .testTag("editor_title_input"),
        )

        Row(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            FilterChip(
                selected = !state.previewMode,
                onClick = { onTogglePreview(false) },
                label = { Text("Write") },
                modifier = Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .testTag("editor_mode_write_btn"),
            )
            FilterChip(
                selected = state.previewMode,
                onClick = { onTogglePreview(true) },
                label = { Text("Preview") },
                modifier = Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .testTag("editor_mode_preview_btn"),
            )
            Text(
                text = "${state.wordCount} words",
                style = MaterialTheme.typography.labelMedium,
                color = trust.mutedMetadata,
            )
        }

        if (!state.previewMode) {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                listOf("# " to "H1", "**bold**" to "Bold", "- " to "List", "`code`" to "Code")
                    .forEach { (snippet, label) ->
                        OutlinedButton(
                            onClick = { onInsertSnippet(snippet) },
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                        ) { Text(label) }
                    }
            }

            OutlinedTextField(
                value = state.bodyMarkdown,
                onValueChange = onBodyChange,
                label = { Text("Markdown Body") },
                minLines = 5,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("editor_body_input"),
            )
        } else {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(trust.responseSurface, MaterialTheme.shapes.medium)
                    .padding(12.dp)
                    .testTag("editor_preview_pane"),
            ) {
                SafeMarkdownBlock(
                    markdown = state.bodyMarkdown,
                    isDeviceOnly = state.isVaultTier,
                    onInternalCitationClick = {},
                    onExternalLinkConfirmed = {},
                    onCopyCodeBlock = {},
                )
            }
        }

        if (state.saveStatusLabel.isNotBlank()) {
            Text(
                text = state.saveStatusLabel,
                style = MaterialTheme.typography.labelMedium,
                color = trust.mutedMetadata,
            )
        }
    }
}
