package com.vaultlens.core.ui.editor

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.chat.SafeMarkdownBlock
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons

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
    val conflictMessage: String? = null,
)

/**
 * Markdown note editor with segmented Edit/Preview switch, unsaved-draft confirmation,
 * revision-conflict preservation, Vault zero-leak lock isolation, and safe preview rendering.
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
    var showDiscardDialog by remember(state.noteId) { mutableStateOf(false) }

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
                onClick = {
                    if (state.dirty && !state.isLocked) {
                        showDiscardDialog = true
                    } else {
                        onBack()
                    }
                },
                modifier = Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .testTag("editor_back_btn"),
            ) {
                Icon(
                    imageVector = VaultIcons.Back,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                )
                Text("Back", modifier = Modifier.padding(start = 4.dp))
            }

            Surface(
                shape = MaterialTheme.shapes.extraSmall,
                color = if (state.isVaultTier) trust.vaultContainer else trust.approvedCloudContainer,
                border = BorderStroke(
                    1.dp,
                    if (state.isVaultTier) trust.vaultBorder else trust.approvedCloudBorder,
                ),
            ) {
                Text(
                    text = if (state.isVaultTier) "VAULT · Secure Offline Note" else "NORMAL · Note",
                    style = MaterialTheme.typography.labelMedium,
                    color = if (state.isVaultTier) trust.vaultIndigo else trust.approvedCloudSky,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }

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
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("editor_locked_banner"),
                shape = MaterialTheme.shapes.medium,
                border = BorderStroke(1.dp, trust.vaultBorder),
                colors = CardDefaults.cardColors(containerColor = trust.vaultContainer),
            ) {
                Row(
                    modifier = Modifier.padding(16.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = VaultIcons.VaultLocked,
                        contentDescription = null,
                        tint = trust.vaultIndigo,
                        modifier = Modifier.size(20.dp),
                    )
                    Text(
                        text = "Vault Locked — Unlock to edit or view note.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.primaryInk,
                    )
                }
            }
            return@Column
        }

        if (!state.conflictMessage.isNullOrBlank()) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = trust.deviceOnlyContainer,
                border = BorderStroke(1.dp, trust.deviceOnlyBorder),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("editor_conflict_banner"),
            ) {
                Row(
                    modifier = Modifier.padding(12.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = VaultIcons.Warning,
                        contentDescription = null,
                        tint = trust.deviceOnlyAmber,
                        modifier = Modifier.size(20.dp),
                    )
                    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                            text = state.conflictMessage,
                            style = MaterialTheme.typography.bodyMedium,
                            color = trust.deviceOnlyAmber,
                        )
                        Text(
                            text = "Your local draft text is preserved safely below.",
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.mutedMetadata,
                        )
                    }
                }
            }
        }

        OutlinedTextField(
            value = state.title,
            onValueChange = onTitleChange,
            label = { Text("Note Title") },
            shape = MaterialTheme.shapes.small,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("editor_title_input"),
        )

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            SingleChoiceSegmentedButtonRow {
                SegmentedButton(
                    selected = !state.previewMode,
                    onClick = { onTogglePreview(false) },
                    shape = SegmentedButtonDefaults.itemShape(index = 0, count = 2),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("editor_mode_write_btn"),
                ) {
                    Text("Edit")
                }
                SegmentedButton(
                    selected = state.previewMode,
                    onClick = { onTogglePreview(true) },
                    shape = SegmentedButtonDefaults.itemShape(index = 1, count = 2),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("editor_mode_preview_btn"),
                ) {
                    Text("Preview")
                }
            }
            Text(
                text = "${state.wordCount} words",
                style = MaterialTheme.typography.labelMedium,
                color = trust.mutedMetadata,
            )
        }

        if (!state.previewMode) {
            val snippets = listOf(
                Triple("# ", "H1", "editor_snippet_h1"),
                Triple("**bold**", "Bold", "editor_snippet_bold"),
                Triple("- ", "List", "editor_snippet_list"),
                Triple("`code`", "Code", "editor_snippet_code"),
                Triple("> ", "Quote", "editor_snippet_quote"),
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                snippets.forEach { (snippet, label, tag) ->
                    OutlinedButton(
                        onClick = { onInsertSnippet(snippet) },
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag(tag),
                    ) { Text(label) }
                }
            }

            OutlinedTextField(
                value = state.bodyMarkdown,
                onValueChange = onBodyChange,
                label = { Text("Markdown Body") },
                shape = MaterialTheme.shapes.small,
                minLines = 5,
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("editor_body_input"),
            )
        } else {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(trust.surfaceContainerHigh, MaterialTheme.shapes.medium)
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

    if (showDiscardDialog && !state.isLocked) {
        AlertDialog(
            onDismissRequest = { showDiscardDialog = false },
            shape = MaterialTheme.shapes.large,
            containerColor = trust.surfaceContainerHigh,
            title = {
                Text(
                    text = "Discard unsaved changes?",
                    style = MaterialTheme.typography.titleLarge,
                    color = trust.primaryInk,
                )
            },
            text = {
                Text(
                    text = "Your local note edits have not been saved yet.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.mutedMetadata,
                )
            },
            dismissButton = {
                OutlinedButton(
                    onClick = { showDiscardDialog = false },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("editor_discard_cancel_btn"),
                ) { Text("Keep Editing") }
            },
            confirmButton = {
                Button(
                    onClick = {
                        showDiscardDialog = false
                        onBack()
                    },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = trust.blockedCrimson,
                        contentColor = trust.canvasBackground,
                    ),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("editor_discard_confirm_btn"),
                ) { Text("Discard") }
            },
            modifier = Modifier.testTag("editor_discard_dialog"),
        )
    }
}
