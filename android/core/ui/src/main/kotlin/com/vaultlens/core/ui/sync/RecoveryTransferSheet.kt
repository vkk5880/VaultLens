package com.vaultlens.core.ui.sync

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.TrustColors
import com.vaultlens.core.ui.theme.VaultIcons

@Immutable
data class RecoveryTransferUiState(
    val isOpen: Boolean,
    val exportedEnvelopeJson: String?,
    val importedEnvelopeInput: String,
    val secretInput: String,
    val statusMessage: String? = null,
)

/**
 * Explicit Normal-tier encrypted recovery transfer sheet. Never uploads recovery secrets to Firestore.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RecoveryTransferSheet(
    state: RecoveryTransferUiState,
    onEnvelopeChange: (String) -> Unit,
    onSecretChange: (String) -> Unit,
    onImportKey: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    onGenerateRecoveryKey: (() -> Unit)? = null,
    onCopyExportedEnvelope: ((String) -> Unit)? = null,
) {
    if (!state.isOpen) return
    val trust = LocalTrustColors.current
    val clipboardManager = LocalClipboardManager.current
    var showSecret by remember { mutableStateOf(false) }
    var copiedLocalNotice by remember(state.exportedEnvelopeJson) { mutableStateOf(false) }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("recovery_transfer_sheet"),
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
        border = BorderStroke(1.dp, trust.outlineSubtle),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text("Sync Key Recovery Transfer", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
            Text(
                text = "Recovery secrets are never stored in the cloud. Transfer directly between your trusted devices.",
                style = MaterialTheme.typography.labelMedium,
                color = trust.deviceOnlyAmber,
            )

            OutlinedTextField(
                value = state.secretInput,
                onValueChange = onSecretChange,
                label = { Text("Recovery Passphrase / Secret") },
                supportingText = {
                    Text("Used to encrypt a generated recovery bundle or unlock an imported one")
                },
                singleLine = true,
                visualTransformation = if (showSecret) VisualTransformation.None else PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(
                    keyboardType = KeyboardType.Password,
                    autoCorrectEnabled = false,
                ),
                trailingIcon = {
                    IconButton(
                        onClick = { showSecret = !showSecret },
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("recovery_secret_visibility_toggle"),
                    ) {
                        Icon(
                            imageVector = if (showSecret) VaultIcons.EyeOff else VaultIcons.Eye,
                            contentDescription = if (showSecret) "Hide recovery secret" else "Show recovery secret",
                            tint = trust.mutedMetadata,
                        )
                    }
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("recovery_secret_input"),
            )

            if (onGenerateRecoveryKey != null) {
                OutlinedButton(
                    onClick = onGenerateRecoveryKey,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("recovery_generate_btn"),
                ) { Text("Generate Recovery Key") }
            }

            state.exportedEnvelopeJson?.let { exported ->
                Text("Exported Recovery Envelope", style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.responseSurface,
                    border = BorderStroke(1.dp, trust.outlineSubtle),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = exported,
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.primaryInk,
                        modifier = Modifier
                            .padding(10.dp)
                            .testTag("recovery_exported_envelope"),
                    )
                }
                OutlinedButton(
                    onClick = {
                        if (onCopyExportedEnvelope != null) {
                            onCopyExportedEnvelope(exported)
                        } else {
                            clipboardManager.setText(AnnotatedString(exported))
                        }
                        copiedLocalNotice = true
                    },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("recovery_copy_btn"),
                ) { Text("Copy Recovery JSON") }
                if (copiedLocalNotice) {
                    val hasCopiedStatus = state.statusMessage?.contains("copied", ignoreCase = true) == true
                    val noticeText = if (hasCopiedStatus) {
                        "Warning: other apps or OS clipboard history may retain clipboard data — clear your clipboard after transferring."
                    } else {
                        "Copied recovery JSON to clipboard. Warning: other apps or OS clipboard history may retain clipboard data — clear your clipboard after transferring."
                    }
                    Text(
                        text = noticeText,
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.deviceOnlyAmber,
                        modifier = Modifier
                            .semantics { liveRegion = LiveRegionMode.Polite }
                            .testTag("recovery_clipboard_warning"),
                    )
                }
            }

            OutlinedTextField(
                value = state.importedEnvelopeInput,
                onValueChange = onEnvelopeChange,
                label = { Text("Paste Recovery Envelope JSON") },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("recovery_envelope_input"),
            )

            state.statusMessage?.let {
                Text(
                    text = it,
                    style = MaterialTheme.typography.labelMedium,
                    color = resolveSyncStatusColor(it, trust),
                    modifier = Modifier
                        .semantics { liveRegion = LiveRegionMode.Polite }
                        .testTag("recovery_status_message"),
                )
            }

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = onDismiss,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Close") }
                Button(
                    onClick = onImportKey,
                    enabled = state.importedEnvelopeInput.isNotBlank() && state.secretInput.isNotBlank(),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("recovery_import_btn"),
                ) { Text("Import Key") }
            }
        }
    }
}

internal fun resolveSyncStatusColor(message: String, trust: TrustColors): Color {
    val lower = message.lowercase()
    return when {
        SYNC_ERROR_KEYWORDS.any { lower.contains(it) } -> trust.blockedCrimson
        SYNC_WARNING_KEYWORDS.any { lower.contains(it) } -> trust.deviceOnlyAmber
        else -> trust.onDeviceTeal
    }
}

private val SYNC_ERROR_KEYWORDS = listOf(
    "error",
    "fail",
    "invalid",
    "denied",
    "unable",
    "blocked",
    "mismatch",
    "collision",
)

private val SYNC_WARNING_KEYWORDS = listOf(
    "cancel",
    "pause",
    "enter",
    "select",
    "first",
    "required",
)
