package com.vaultlens.core.ui.editor

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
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
    val allowCloudAi: Boolean = true,
    val allowEncryptedSync: Boolean = true,
)

private enum class EditorPaneMode {
    EDIT,
    SPLIT,
    PREVIEW,
}

/**
 * Markdown note editor with segmented Edit/Preview switch (plus side-by-side Split View on wide
 * foldable/tablet screens `>= 840.dp`), per-note Hybrid Cloud AI & Encrypted Sync policy controls
 * (plus 1-tap Local Only posture), unsaved-draft confirmation, revision-conflict preservation,
 * Vault zero-leak lock isolation, and safe preview rendering.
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
    onToggleAllowCloudAi: (Boolean) -> Unit = {},
    onToggleAllowEncryptedSync: (Boolean) -> Unit = {},
    onInternalCitationClick: (String) -> Unit = {},
    onExternalLinkConfirmed: ((String) -> Unit)? = null,
    onCopyCodeBlock: ((String) -> Unit)? = null,
) {
    val trust = LocalTrustColors.current
    val clipboardManager = LocalClipboardManager.current
    val uriHandler = LocalUriHandler.current
    var showDiscardDialog by remember(state.noteId) { mutableStateOf(false) }
    var privacyExpanded by remember(state.noteId) { mutableStateOf(false) }
    var lastObservedPreviewMode by remember(state.noteId) { mutableStateOf(state.previewMode) }
    var widePaneMode by remember(state.noteId) {
        mutableStateOf(if (state.previewMode) EditorPaneMode.SPLIT else EditorPaneMode.EDIT)
    }
    LaunchedEffect(state.previewMode) {
        if (state.previewMode != lastObservedPreviewMode) {
            lastObservedPreviewMode = state.previewMode
            widePaneMode = if (state.previewMode) {
                if (widePaneMode == EditorPaneMode.PREVIEW) EditorPaneMode.PREVIEW else EditorPaneMode.SPLIT
            } else {
                EditorPaneMode.EDIT
            }
        }
    }
    val isLocalOnlyNormal = !state.isVaultTier && !state.allowCloudAi && !state.allowEncryptedSync

    val badgeBg = when {
        state.isVaultTier -> trust.vaultContainer
        isLocalOnlyNormal -> trust.deviceOnlyContainer
        !state.allowCloudAi -> trust.onDeviceContainer
        else -> trust.approvedCloudContainer
    }
    val badgeBorder = when {
        state.isVaultTier -> trust.vaultBorder
        isLocalOnlyNormal -> trust.deviceOnlyBorder
        !state.allowCloudAi -> trust.onDeviceBorder
        else -> trust.approvedCloudBorder
    }
    val badgeFg = when {
        state.isVaultTier -> trust.vaultIndigo
        isLocalOnlyNormal -> trust.deviceOnlyAmber
        !state.allowCloudAi -> trust.onDeviceTeal
        else -> trust.approvedCloudSky
    }
    val badgeLabel = when {
        state.isVaultTier -> "VAULT · Secure Offline Note"
        isLocalOnlyNormal -> "LOCAL ONLY · Note"
        !state.allowCloudAi -> "LOCAL AI · Encrypted Sync"
        else -> "NORMAL · Hybrid AI Note"
    }

    BoxWithConstraints(
        modifier = modifier.fillMaxWidth(),
    ) {
        val isWideScreen = maxWidth >= 840.dp
        val activePaneMode = if (isWideScreen) {
            widePaneMode
        } else {
            if (state.previewMode) EditorPaneMode.PREVIEW else EditorPaneMode.EDIT
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .verticalScroll(rememberScrollState())
                .padding(12.dp)
                .testTag("markdown_note_editor"),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(8.dp),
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
                color = badgeBg,
                border = BorderStroke(1.dp, badgeBorder),
                modifier = Modifier
                    .align(Alignment.CenterVertically)
                    .testTag("editor_posture_badge"),
            ) {
                Text(
                    text = badgeLabel,
                    style = MaterialTheme.typography.labelMedium,
                    color = badgeFg,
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

        if (!state.isVaultTier) {
            val postureText = when {
                isLocalOnlyNormal -> "Local Only"
                !state.allowCloudAi -> "Local AI Only"
                else -> "Cloud AI Allowed"
            }
            val expandLabel = if (privacyExpanded) "Options ▴" else "Options ▾"
            val isShieldPosture = !state.allowCloudAi

            Surface(
                shape = MaterialTheme.shapes.small,
                color = trust.surfaceContainer,
                border = BorderStroke(1.dp, if (isShieldPosture) trust.onDeviceBorder else trust.outlineSubtle),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("editor_privacy_controls_card"),
            ) {
                Column(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(
                            modifier = Modifier
                                .weight(1f)
                                .sizeIn(minHeight = 48.dp)
                                .clickable(role = Role.Button) { privacyExpanded = !privacyExpanded }
                                .padding(end = 8.dp)
                                .testTag("note_privacy_summary_toggle"),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = if (isShieldPosture) VaultIcons.Shield else VaultIcons.Cloud,
                                contentDescription = null,
                                tint = if (isShieldPosture) trust.onDeviceTeal else trust.approvedCloudSky,
                                modifier = Modifier.size(18.dp),
                            )
                            Text(
                                text = "$postureText · $expandLabel",
                                style = MaterialTheme.typography.labelLarge,
                                color = if (isShieldPosture) trust.onDeviceTeal else trust.primaryInk,
                            )
                        }
                        FilterChip(
                            selected = isLocalOnlyNormal,
                            onClick = {
                                if (isLocalOnlyNormal) {
                                    onToggleAllowCloudAi(true)
                                    onToggleAllowEncryptedSync(true)
                                } else {
                                    if (state.allowCloudAi) onToggleAllowCloudAi(false)
                                    if (state.allowEncryptedSync) onToggleAllowEncryptedSync(false)
                                }
                            },
                            leadingIcon = if (isLocalOnlyNormal) {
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
                            label = { Text("Local Only") },
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("editor_local_only_chip"),
                        )
                    }

                    if (privacyExpanded) {
                        HorizontalDivider(color = trust.outlineSubtle, thickness = 1.dp)

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                                Text(
                                    text = "Allow Gemini Cloud AI",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = trust.primaryInk,
                                )
                                Text(
                                    text = "Ground Hybrid & Sanitized Cloud answers on this note",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = trust.mutedMetadata,
                                )
                            }
                            Switch(
                                checked = state.allowCloudAi,
                                onCheckedChange = onToggleAllowCloudAi,
                                modifier = Modifier
                                    .semantics { contentDescription = "Allow Gemini Cloud AI" }
                                    .testTag("editor_allow_cloud_ai_switch"),
                            )
                        }

                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                                Text(
                                    text = "Encrypted Cloud Sync",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = trust.primaryInk,
                                )
                                Text(
                                    text = "Sync end-to-end AES-256-GCM encrypted copy across your devices",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = trust.mutedMetadata,
                                )
                            }
                            Switch(
                                checked = state.allowEncryptedSync,
                                onCheckedChange = onToggleAllowEncryptedSync,
                                modifier = Modifier
                                    .semantics { contentDescription = "Encrypted Cloud Sync" }
                                    .testTag("editor_allow_encrypted_sync_switch"),
                            )
                        }
                    }
                }
            }
        }

        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            SingleChoiceSegmentedButtonRow {
                val segmentCount = if (isWideScreen) 3 else 2
                SegmentedButton(
                    selected = activePaneMode == EditorPaneMode.EDIT,
                    onClick = {
                        widePaneMode = EditorPaneMode.EDIT
                        onTogglePreview(false)
                    },
                    shape = SegmentedButtonDefaults.itemShape(index = 0, count = segmentCount),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("editor_mode_write_btn"),
                ) {
                    Text("Edit")
                }
                if (isWideScreen) {
                    SegmentedButton(
                        selected = activePaneMode == EditorPaneMode.SPLIT,
                        onClick = { widePaneMode = EditorPaneMode.SPLIT },
                        shape = SegmentedButtonDefaults.itemShape(index = 1, count = segmentCount),
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("editor_mode_split_btn"),
                    ) {
                        Text("Split View")
                    }
                }
                SegmentedButton(
                    selected = activePaneMode == EditorPaneMode.PREVIEW,
                    onClick = {
                        widePaneMode = EditorPaneMode.PREVIEW
                        onTogglePreview(true)
                    },
                    shape = SegmentedButtonDefaults.itemShape(
                        index = if (isWideScreen) 2 else 1,
                        count = segmentCount,
                    ),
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
                modifier = Modifier.align(Alignment.CenterVertically),
            )
        }

        when (activePaneMode) {
            EditorPaneMode.EDIT -> {
                NoteEditorInputPane(
                    bodyMarkdown = state.bodyMarkdown,
                    onBodyChange = onBodyChange,
                    onInsertSnippet = onInsertSnippet,
                    minLines = 8,
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            EditorPaneMode.SPLIT -> {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("editor_split_container"),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    NoteEditorInputPane(
                        bodyMarkdown = state.bodyMarkdown,
                        onBodyChange = onBodyChange,
                        onInsertSnippet = onInsertSnippet,
                        minLines = 12,
                        modifier = Modifier.weight(1f),
                    )
                    NoteEditorPreviewPane(
                        markdown = state.bodyMarkdown,
                        isDeviceOnly = state.isVaultTier || !state.allowCloudAi,
                        onInternalCitationClick = onInternalCitationClick,
                        onExternalLinkConfirmed = { url ->
                            if (onExternalLinkConfirmed != null) {
                                onExternalLinkConfirmed(url)
                            } else {
                                runCatching { uriHandler.openUri(url) }
                            }
                        },
                        onCopyCodeBlock = { code ->
                            if (onCopyCodeBlock != null) {
                                onCopyCodeBlock(code)
                            } else {
                                clipboardManager.setText(AnnotatedString(code))
                            }
                        },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            EditorPaneMode.PREVIEW -> {
                NoteEditorPreviewPane(
                    markdown = state.bodyMarkdown,
                    isDeviceOnly = state.isVaultTier || !state.allowCloudAi,
                    onInternalCitationClick = onInternalCitationClick,
                    onExternalLinkConfirmed = { url ->
                        if (onExternalLinkConfirmed != null) {
                            onExternalLinkConfirmed(url)
                        } else {
                            runCatching { uriHandler.openUri(url) }
                        }
                    },
                    onCopyCodeBlock = { code ->
                        if (onCopyCodeBlock != null) {
                            onCopyCodeBlock(code)
                        } else {
                            clipboardManager.setText(AnnotatedString(code))
                        }
                    },
                    modifier = Modifier.fillMaxWidth(),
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

@Composable
private fun NoteEditorInputPane(
    bodyMarkdown: String,
    onBodyChange: (String) -> Unit,
    onInsertSnippet: (String) -> Unit,
    minLines: Int,
    modifier: Modifier = Modifier,
) {
    val snippets = listOf(
        Triple("# ", "H1", "editor_snippet_h1"),
        Triple("**bold**", "Bold", "editor_snippet_bold"),
        Triple("- ", "List", "editor_snippet_list"),
        Triple("`code`", "Code", "editor_snippet_code"),
        Triple("> ", "Quote", "editor_snippet_quote"),
    )
    Column(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .testTag("editor_formatting_toolbar"),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            snippets.forEach { (snippet, label, tag) ->
                OutlinedButton(
                    onClick = { onInsertSnippet(snippet) },
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag(tag),
                ) { Text(label) }
            }
        }

        OutlinedTextField(
            value = bodyMarkdown,
            onValueChange = onBodyChange,
            label = { Text("Markdown Body") },
            shape = MaterialTheme.shapes.small,
            minLines = minLines,
            modifier = Modifier
                .fillMaxWidth()
                .testTag("editor_body_input"),
        )
    }
}

@Composable
private fun NoteEditorPreviewPane(
    markdown: String,
    isDeviceOnly: Boolean,
    onInternalCitationClick: (String) -> Unit,
    onExternalLinkConfirmed: (String) -> Unit,
    onCopyCodeBlock: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    Column(
        modifier = modifier
            .background(trust.surfaceContainerHigh, MaterialTheme.shapes.medium)
            .padding(12.dp)
            .testTag("editor_preview_pane"),
    ) {
        SafeMarkdownBlock(
            markdown = markdown,
            isDeviceOnly = isDeviceOnly,
            onInternalCitationClick = onInternalCitationClick,
            onExternalLinkConfirmed = onExternalLinkConfirmed,
            onCopyCodeBlock = onCopyCodeBlock,
        )
    }
}
