package com.vaultlens.core.ui.sync

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors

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
@Composable
fun RecoveryTransferSheet(
    state: RecoveryTransferUiState,
    onEnvelopeChange: (String) -> Unit,
    onSecretChange: (String) -> Unit,
    onImportKey: () -> Unit,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    if (!state.isOpen) return
    val trust = LocalTrustColors.current

    Card(
        modifier = modifier
            .fillMaxWidth()
            .testTag("recovery_transfer_sheet"),
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text("Normal Key Recovery Transfer", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
            Text(
                text = "Recovery secrets are never stored in Firestore. Transfer out-of-band directly between trusted devices.",
                style = MaterialTheme.typography.labelMedium,
                color = trust.deviceOnlyAmber,
            )

            state.exportedEnvelopeJson?.let { exported ->
                Text("Exported Recovery Envelope", style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                Text(exported, style = MaterialTheme.typography.bodyMedium, color = trust.primaryInk)
            }

            OutlinedTextField(
                value = state.importedEnvelopeInput,
                onValueChange = onEnvelopeChange,
                label = { Text("Paste Recovery Envelope JSON") },
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("recovery_envelope_input"),
            )

            OutlinedTextField(
                value = state.secretInput,
                onValueChange = onSecretChange,
                label = { Text("Recovery Passphrase / Secret") },
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("recovery_secret_input"),
            )

            state.statusMessage?.let {
                Text(it, style = MaterialTheme.typography.labelMedium, color = trust.onDeviceTeal)
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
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
