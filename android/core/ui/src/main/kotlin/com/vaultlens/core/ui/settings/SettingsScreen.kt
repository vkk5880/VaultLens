package com.vaultlens.core.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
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
import com.vaultlens.core.ui.theme.LocalTrustColors

@Immutable
data class SettingsUiState(
    val isDeviceOnly: Boolean,
    val nanoStatusLabel: String,
    val vaultTimeoutMinutes: Int,
    val isSyncAvailable: Boolean,
    val isSyncEnabled: Boolean,
    val speechGateEnabled: Boolean,
    val groundingGateEnabled: Boolean,
    val liveGateEnabled: Boolean,
    val privacyAuditSummary: String,
    val recentActionStatus: String? = null,
)

/**
 * Privacy, Vault timeout, Sync, P1 capability disclosures, and destructive wipe controls.
 */
@Composable
fun SettingsScreen(
    state: SettingsUiState,
    onToggleDeviceOnly: (Boolean) -> Unit,
    onSelectVaultTimeout: (Int) -> Unit,
    onToggleSync: (Boolean) -> Unit,
    onOpenInspector: () -> Unit,
    onExportBackup: () -> Unit,
    onConfirmDeleteAll: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    var showDeleteConfirm by remember { mutableStateOf(false) }

    if (showDeleteConfirm) {
        AlertDialog(
            onDismissRequest = { showDeleteConfirm = false },
            title = { Text("Delete all local data?") },
            text = { Text("This clears local profiles, Vault packages, FTS indexes, and pending sync queues.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDeleteConfirm = false
                        onConfirmDeleteAll()
                    },
                    modifier = Modifier.testTag("settings_confirm_delete_btn"),
                ) { Text("Delete Everything", color = trust.blockedCrimson) }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteConfirm = false }) { Text("Cancel") }
            },
        )
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(14.dp)
            .testTag("settings_screen"),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Settings & Privacy Controls", style = MaterialTheme.typography.headlineMedium, color = trust.primaryInk)

        Card(colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer)) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Device Only Shield", style = MaterialTheme.typography.titleMedium)
                        Text(state.privacyAuditSummary, style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                    }
                    Switch(
                        checked = state.isDeviceOnly,
                        onCheckedChange = onToggleDeviceOnly,
                        modifier = Modifier.testTag("settings_device_only_switch"),
                    )
                }

                Text("Gemini Nano: ${state.nanoStatusLabel}", style = MaterialTheme.typography.labelMedium, color = trust.onDeviceTeal)
                Text(
                    text = "P1 Gates: speech=${state.speechGateEnabled}, grounding=${state.groundingGateEnabled}, live=${state.liveGateEnabled}",
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.mutedMetadata,
                )
            }
        }

        Card(colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer)) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("Vault Inactivity Auto-Lock", style = MaterialTheme.typography.titleMedium)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf(1, 5, 15).forEach { minutes ->
                        FilterChip(
                            selected = state.vaultTimeoutMinutes == minutes,
                            onClick = { onSelectVaultTimeout(minutes) },
                            label = { Text("${minutes}m") },
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                        )
                    }
                }
            }
        }

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text("Encrypted Cloud Sync (P1)", style = MaterialTheme.typography.titleMedium)
                Text(
                    text = if (state.isSyncAvailable) "Available after device verification" else "Disabled until A09.03 rules & cross-device proof pass",
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.mutedMetadata,
                )
            }
            Switch(
                checked = state.isSyncEnabled,
                enabled = state.isSyncAvailable,
                onCheckedChange = onToggleSync,
                modifier = Modifier.testTag("settings_sync_switch"),
            )
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(
                onClick = onOpenInspector,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
            ) { Text("Execution Inspector") }
            OutlinedButton(
                onClick = onExportBackup,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
            ) { Text("Export Package") }
        }

        Button(
            onClick = { showDeleteConfirm = true },
            colors = ButtonDefaults.buttonColors(containerColor = trust.blockedCrimson),
            modifier = Modifier
                .fillMaxWidth()
                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                .testTag("settings_delete_all_btn"),
        ) {
            Text("Delete All Local Data")
        }

        state.recentActionStatus?.takeIf { it.isNotBlank() }?.let { status ->
            Text(
                text = status,
                style = MaterialTheme.typography.labelMedium,
                color = trust.onDeviceTeal,
                modifier = Modifier.testTag("settings_action_status"),
            )
        }
    }
}
