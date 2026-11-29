package com.vaultlens.core.ui.sync

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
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
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons

@Immutable
data class SyncHubUiState(
    val signedInAccountEmail: String?,
    val syncGateReady: Boolean,
    val isSyncEnabled: Boolean,
    val isDeviceOnly: Boolean,
    val pendingCount: Int,
    val uncertainCount: Int,
    val conflictCount: Int,
    val quarantinedCount: Int,
    val activeConflicts: List<ConflictItemUi> = emptyList(),
    val recoverySheet: RecoveryTransferUiState? = null,
    val lastStatusMessage: String? = null,
)

/**
 * Multi-device encrypted sync hub showing sync availability, Google identity binding, outbox states, and recovery tools.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SyncHubScreen(
    state: SyncHubUiState,
    onSignInGoogle: () -> Unit,
    onSignOutGoogle: () -> Unit,
    onToggleSync: (Boolean) -> Unit,
    onReconcilePending: () -> Unit,
    onOpenRecoveryTransfer: () -> Unit,
    onRevokeSync: () -> Unit,
    onResolveConflict: (ConflictResolutionChoice) -> Unit,
    onUpdateRecoveryEnvelopeInput: (String) -> Unit,
    onUpdateRecoverySecretInput: (String) -> Unit,
    onImportRecoveryKey: () -> Unit,
    onDismissRecoverySheet: () -> Unit,
    modifier: Modifier = Modifier,
    onBack: (() -> Unit)? = null,
    onGenerateRecoveryKey: (() -> Unit)? = null,
    onCopyExportedEnvelope: ((String) -> Unit)? = null,
) {
    val trust = LocalTrustColors.current
    var showRevokeConfirm by remember { mutableStateOf(false) }

    if (showRevokeConfirm) {
        AlertDialog(
            onDismissRequest = { showRevokeConfirm = false },
            shape = MaterialTheme.shapes.large,
            title = { Text("Revoke sync & quarantine keys?") },
            text = { Text("This stops encrypted sync on this device and quarantines active sync keys until re-paired.") },
            confirmButton = {
                Button(
                    onClick = {
                        showRevokeConfirm = false
                        onRevokeSync()
                    },
                    colors = ButtonDefaults.buttonColors(containerColor = trust.blockedCrimson),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("sync_confirm_revoke_btn"),
                ) { Text("Revoke & Quarantine") }
            },
            dismissButton = {
                TextButton(
                    onClick = { showRevokeConfirm = false },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Cancel") }
            },
            modifier = Modifier.testTag("sync_revoke_confirm_dialog"),
        )
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(14.dp)
            .testTag("sync_hub_screen"),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (onBack != null) {
                IconButton(
                    onClick = onBack,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("sync_hub_back_btn"),
                ) {
                    Icon(
                        imageVector = VaultIcons.Back,
                        contentDescription = "Back",
                        tint = trust.primaryInk,
                    )
                }
            }
            Text("Encrypted Sync Hub", style = MaterialTheme.typography.headlineMedium, color = trust.primaryInk)
        }

        if (!state.syncGateReady) {
            Card(
                colors = CardDefaults.cardColors(containerColor = trust.deviceOnlyContainer),
                border = BorderStroke(1.dp, trust.deviceOnlyBorder),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = "Sync unavailable until Firebase is configured and verified.",
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.deviceOnlyAmber,
                    modifier = Modifier
                        .padding(12.dp)
                        .testTag("sync_gate_disabled_banner"),
                )
            }
        }

        Card(
            colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
            border = BorderStroke(1.dp, trust.outlineSubtle),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text("Google Sync Account", style = MaterialTheme.typography.titleMedium)
                        Text(
                            text = state.signedInAccountEmail ?: "Not signed in (local-only mode)",
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.mutedMetadata,
                        )
                    }
                    if (state.signedInAccountEmail == null) {
                        Button(
                            onClick = onSignInGoogle,
                            enabled = state.syncGateReady && !state.isDeviceOnly,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("sync_signin_btn"),
                        ) { Text("Sign In") }
                    } else {
                        OutlinedButton(
                            onClick = onSignOutGoogle,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("sync_signout_btn"),
                        ) { Text("Sign Out") }
                    }
                }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (state.isDeviceOnly) "Paused in Device Only Shield" else "Enable Ciphertext Sync",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    Switch(
                        checked = state.isSyncEnabled,
                        enabled = state.syncGateReady && state.signedInAccountEmail != null && !state.isDeviceOnly,
                        onCheckedChange = onToggleSync,
                        modifier = Modifier
                            .semantics { contentDescription = "Enable Ciphertext Sync" }
                            .testTag("sync_hub_enable_switch"),
                    )
                }
            }
        }

        Text(
            text = "Pending: ${state.pendingCount} · Unconfirmed: ${state.uncertainCount} · Conflicts: ${state.conflictCount} · Quarantined: ${state.quarantinedCount}",
            style = MaterialTheme.typography.labelMedium,
            color = trust.mutedMetadata,
            modifier = Modifier.testTag("sync_outbox_counts"),
        )

        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Button(
                onClick = onReconcilePending,
                enabled = state.syncGateReady && state.signedInAccountEmail != null && !state.isDeviceOnly,
                modifier = Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .testTag("sync_reconcile_btn"),
            ) { Text("Sync Now") }

            OutlinedButton(
                onClick = onOpenRecoveryTransfer,
                modifier = Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .testTag("sync_open_recovery_btn"),
            ) { Text("Recovery Transfer") }

            OutlinedButton(
                onClick = { showRevokeConfirm = true },
                modifier = Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .testTag("sync_revoke_btn"),
            ) { Text("Revoke & Quarantine") }
        }

        state.lastStatusMessage?.let {
            Text(
                text = it,
                style = MaterialTheme.typography.labelMedium,
                color = resolveSyncStatusColor(it, trust),
                modifier = Modifier
                    .semantics { liveRegion = LiveRegionMode.Polite }
                    .testTag("sync_status_message"),
            )
        }

        state.activeConflicts.firstOrNull()?.let { conflict ->
            ConflictResolutionDialog(
                conflict = conflict,
                onChoose = onResolveConflict,
            )
        }

        state.recoverySheet?.takeIf { it.isOpen }?.let { recovery ->
            RecoveryTransferSheet(
                state = recovery,
                onEnvelopeChange = onUpdateRecoveryEnvelopeInput,
                onSecretChange = onUpdateRecoverySecretInput,
                onImportKey = onImportRecoveryKey,
                onDismiss = onDismissRecoverySheet,
                onGenerateRecoveryKey = onGenerateRecoveryKey,
                onCopyExportedEnvelope = onCopyExportedEnvelope,
            )
        }
    }
}
