package com.vaultlens.core.ui.vault

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors

@Immutable
data class VaultPackageSummaryUi(
    val packageId: String,
    val label: String,
    val tierLabel: String,
    val sourceCount: Int,
    val turnCount: Int,
)

@Immutable
data class VaultUiState(
    val isUnlocked: Boolean,
    val unlockAttemptsRemaining: Int,
    val lockReason: String?,
    val timeoutLabel: String,
    val isBusy: Boolean,
    val errorMessage: String?,
    val packages: List<VaultPackageSummaryUi> = emptyList(),
    val migrationProgressLabel: String? = null,
)

/**
 * Sealed Vault management screen: hides Vault payloads when locked and surfaces FLAG_SECURE + panic lock when unlocked.
 */
@Composable
fun VaultScreen(
    state: VaultUiState,
    onUnlockWithPassphrase: (String) -> Unit,
    onUnlockWithBiometric: () -> Unit,
    onLockNow: () -> Unit,
    onExportPackage: () -> Unit,
    onImportPackage: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    var passphrase by remember { mutableStateOf("") }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(16.dp)
            .testTag("vault_screen"),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Sealed Vault", style = MaterialTheme.typography.headlineMedium, color = trust.primaryInk)

        state.migrationProgressLabel?.let { progress ->
            Card(colors = CardDefaults.cardColors(containerColor = trust.deviceOnlyContainer)) {
                Text(
                    text = progress,
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.deviceOnlyAmber,
                    modifier = Modifier.padding(12.dp),
                )
            }
        }

        if (!state.isUnlocked) {
            Card(
                modifier = Modifier.fillMaxWidth(),
                colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
            ) {
                Column(
                    modifier = Modifier.padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text("Vault is sealed", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                    state.lockReason?.let {
                        Text(it, style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                    }
                    OutlinedTextField(
                        value = passphrase,
                        onValueChange = { passphrase = it },
                        label = { Text("Vault Passphrase") },
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("vault_passphrase_input"),
                    )
                    state.errorMessage?.let {
                        Text(
                            text = it,
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.blockedCrimson,
                            modifier = Modifier.testTag("vault_error_banner"),
                        )
                    }
                    Text(
                        text = "Attempts remaining: ${state.unlockAttemptsRemaining}",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        Button(
                            onClick = {
                                val entered = passphrase
                                passphrase = ""
                                onUnlockWithPassphrase(entered)
                            },
                            enabled = !state.isBusy && passphrase.isNotBlank(),
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("vault_unlock_btn"),
                        ) { Text("Unlock Vault") }
                        OutlinedButton(
                            onClick = onUnlockWithBiometric,
                            enabled = !state.isBusy,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("vault_biometric_btn"),
                        ) { Text("Biometric") }
                    }
                }
            }
        } else {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column {
                    Text(
                        text = "FLAG_SECURE Active · ${state.timeoutLabel}",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.onDeviceTeal,
                        modifier = Modifier.testTag("vault_secure_flag_badge"),
                    )
                }
                Button(
                    onClick = onLockNow,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("vault_lock_now_btn"),
                ) { Text("Lock Now") }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedButton(
                    onClick = onExportPackage,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("vault_export_btn"),
                ) { Text("Export Package") }
                OutlinedButton(
                    onClick = onImportPackage,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("vault_import_btn"),
                ) { Text("Import Package") }
            }

            LazyColumn(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                items(state.packages, key = { it.packageId }) { pkg ->
                    Card(
                        colors = CardDefaults.cardColors(containerColor = trust.responseSurface),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.padding(12.dp)) {
                            Text(pkg.label, style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                            Text(
                                text = "${pkg.tierLabel} · ${pkg.sourceCount} sources · ${pkg.turnCount} turns",
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.mutedMetadata,
                            )
                        }
                    }
                }
            }
        }
    }
}
