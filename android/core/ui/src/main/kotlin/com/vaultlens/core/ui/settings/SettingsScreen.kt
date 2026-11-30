package com.vaultlens.core.ui.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.AppearanceMode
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
    val appearanceMode: AppearanceMode = AppearanceMode.SYSTEM,
    val reducedMotion: Boolean = false,
    val isStrictPending: Boolean = false,
    val isBusy: Boolean = false,
    val biometricAvailable: Boolean = false,
    val biometricGateReason: String = "Requires enrolled device biometrics",
    val speechGateReason: String = "Offline voice dictation unavailable",
    val groundingGateReason: String = "Grounded search unavailable",
    val liveGateReason: String = "Live voice session unavailable",
    val syncGateReason: String = "Sync unavailable until Firebase is configured",
    val isBiometricEnabled: Boolean = false,
    val isSyncReadyToToggle: Boolean = true,
)

/**
 * Privacy, AI capability disclosures, appearance & motion, Vault timeout, backup, and encrypted sync controls.
 */
@OptIn(ExperimentalLayoutApi::class)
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
    onSelectAppearanceMode: (AppearanceMode) -> Unit = {},
    onToggleReducedMotion: (Boolean) -> Unit = {},
    onOpenSyncHub: (() -> Unit)? = null,
    onToggleBiometric: ((Boolean) -> Unit)? = null,
    onImportBackup: (() -> Unit)? = null,
    onOpenSetupWizard: () -> Unit = {},
) {
    val trust = LocalTrustColors.current
    var showDeleteConfirm by remember { mutableStateOf(false) }

    if (showDeleteConfirm) {
        AlertDialog(
            onDismissRequest = { showDeleteConfirm = false },
            shape = MaterialTheme.shapes.large,
            title = { Text("Delete all local data?") },
            text = { Text("This clears local profiles, Vault packages, FTS indexes, and pending sync queues.") },
            confirmButton = {
                TextButton(
                    onClick = {
                        showDeleteConfirm = false
                        onConfirmDeleteAll()
                    },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("settings_confirm_delete_btn"),
                ) { Text("Delete Everything", color = trust.blockedCrimson) }
            },
            dismissButton = {
                TextButton(
                    onClick = { showDeleteConfirm = false },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Cancel") }
            },
        )
    }

    Column(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(12.dp)
            .testTag("settings_screen"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text("Settings & Privacy Controls", style = MaterialTheme.typography.headlineMedium, color = trust.primaryInk)

        state.recentActionStatus?.takeIf { it.isNotBlank() }?.let { status ->
            Card(
                shape = MaterialTheme.shapes.small,
                colors = CardDefaults.cardColors(containerColor = trust.onDeviceContainer),
                border = BorderStroke(1.dp, trust.onDeviceBorder),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text(
                    text = status,
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.onDeviceTeal,
                    modifier = Modifier
                        .padding(horizontal = 12.dp, vertical = 8.dp)
                        .semantics { liveRegion = LiveRegionMode.Polite }
                        .testTag("settings_action_status"),
                )
            }
        }

        // Guided Setup Walkthrough
        Card(
            shape = MaterialTheme.shapes.medium,
            colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
            border = BorderStroke(1.dp, trust.outlineSubtle),
            modifier = Modifier.fillMaxWidth(),
        ) {
            FlowRow(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .padding(end = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    Text(
                        text = "Setup & Privacy Walkthrough",
                        style = MaterialTheme.typography.titleSmall,
                        color = trust.primaryInk,
                    )
                    Text(
                        text = "Re-run AI routing, Protected Vault, Nano 4, and sync setup.",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                    )
                }
                OutlinedButton(
                    onClick = onOpenSetupWizard,
                    enabled = !state.isBusy,
                    modifier = Modifier
                        .align(Alignment.CenterVertically)
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("settings_open_setup_wizard_btn"),
                ) {
                    Text("First-Time Setup Guide")
                }
            }
        }

        // 1. Privacy & Security
        SettingsSectionCard(title = "Privacy & Security") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("Device Only Shield", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                    Text(state.privacyAuditSummary, style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                }
                Switch(
                    checked = state.isDeviceOnly,
                    enabled = !state.isStrictPending && !state.isBusy,
                    onCheckedChange = onToggleDeviceOnly,
                    modifier = Modifier
                        .semantics { contentDescription = "Device Only Shield" }
                        .testTag("settings_device_only_switch"),
                )
            }
            if (state.isStrictPending) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp, color = trust.deviceOnlyAmber)
                    Text("Verifying privacy...", style = MaterialTheme.typography.labelMedium, color = trust.deviceOnlyAmber)
                }
            }
            OutlinedButton(
                onClick = onOpenInspector,
                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
            ) { Text("Execution Inspector") }
        }

        // 2. Storage & Local Backup (kept near top so baseline viewport tests reach delete/backup without scrolling)
        SettingsSectionCard(title = "Storage & Local Backup") {
            Text(
                text = "Exports an encrypted local Vault package without touching cloud sync.",
                style = MaterialTheme.typography.bodyMedium,
                color = trust.mutedMetadata,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                OutlinedButton(
                    onClick = onExportBackup,
                    enabled = !state.isBusy,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("settings_export_backup_btn"),
                ) { Text("Export Package") }

                if (onImportBackup != null) {
                    OutlinedButton(
                        onClick = onImportBackup,
                        enabled = !state.isBusy,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("settings_import_backup_btn"),
                    ) { Text("Import Package") }
                }

                Button(
                    onClick = { showDeleteConfirm = true },
                    enabled = !state.isBusy,
                    colors = ButtonDefaults.buttonColors(containerColor = trust.blockedCrimson),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("settings_delete_all_btn"),
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (state.isBusy) {
                            CircularProgressIndicator(
                                modifier = Modifier.size(16.dp),
                                strokeWidth = 2.dp,
                                color = trust.responseSurface,
                            )
                        }
                        Text("Delete All Local Data")
                    }
                }
            }
        }

        // 3. Encrypted Cloud Sync
        SettingsSectionCard(title = "Encrypted Cloud Sync") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("Enable Ciphertext Sync", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                    Text(
                        text = when {
                            !state.isSyncAvailable -> state.syncGateReason
                            state.isDeviceOnly -> "Paused while Device Only Shield is active."
                            !state.isSyncReadyToToggle -> state.syncGateReason.ifBlank {
                                "Sign in with Google in Sync Hub to sync"
                            }
                            !state.isSyncEnabled &&
                                state.syncGateReason.isNotBlank() &&
                                state.syncGateReason != "Sync unavailable until Firebase is configured" -> state.syncGateReason
                            state.isSyncEnabled -> "Encrypted sync enabled"
                            else -> "Ready to sync encrypted changes"
                        },
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                    )
                }
                Switch(
                    checked = state.isSyncEnabled,
                    enabled = state.isSyncAvailable &&
                        state.isSyncReadyToToggle &&
                        !state.isDeviceOnly &&
                        !state.isStrictPending &&
                        !state.isBusy,
                    onCheckedChange = onToggleSync,
                    modifier = Modifier
                        .semantics { contentDescription = "Enable Ciphertext Sync" }
                        .testTag("settings_sync_switch"),
                )
            }
            if (onOpenSyncHub != null) {
                OutlinedButton(
                    onClick = onOpenSyncHub,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("settings_open_sync_hub_btn"),
                ) { Text("Open Sync Hub") }
            }
        }

        // 4. Appearance & Motion
        SettingsSectionCard(title = "Appearance & Motion") {
            val modes = listOf(
                Triple(AppearanceMode.SYSTEM, "System", "settings_appearance_system"),
                Triple(AppearanceMode.LIGHT, "Light", "settings_appearance_light"),
                Triple(AppearanceMode.DARK, "Dark", "settings_appearance_dark"),
            )
            SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                modes.forEachIndexed { index, (mode, label, tag) ->
                    SegmentedButton(
                        selected = state.appearanceMode == mode,
                        onClick = { onSelectAppearanceMode(mode) },
                        shape = SegmentedButtonDefaults.itemShape(
                            index = index,
                            count = modes.size,
                            baseShape = MaterialTheme.shapes.small,
                        ),
                        modifier = Modifier
                            .sizeIn(minHeight = 48.dp)
                            .testTag(tag),
                        label = { Text(label) },
                    )
                }
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text("Reduced Motion", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                    Text(
                        text = "Disables spring animations (also honors OS animator scale).",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.mutedMetadata,
                    )
                }
                Switch(
                    checked = state.reducedMotion,
                    onCheckedChange = onToggleReducedMotion,
                    modifier = Modifier
                        .semantics { contentDescription = "Reduced Motion" }
                        .testTag("settings_reduced_motion_switch"),
                )
            }
        }

        // 5. Vault Auto-Lock
        SettingsSectionCard(title = "Vault Auto-Lock") {
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                listOf(1, 5, 15).forEach { minutes ->
                    FilterChip(
                        selected = state.vaultTimeoutMinutes == minutes,
                        onClick = { onSelectVaultTimeout(minutes) },
                        label = { Text("${minutes}m") },
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("settings_timeout_${minutes}m"),
                    )
                }
            }
            GatedCapabilityRow(
                title = "Biometric Vault Unlock",
                checked = state.isBiometricEnabled,
                enabled = state.biometricAvailable && !state.isBusy,
                reason = if (state.biometricAvailable) {
                    "Unlock your Sealed Vault using device biometrics"
                } else {
                    state.biometricGateReason
                },
                testTag = "settings_biometric_switch",
                onCheckedChange = { onToggleBiometric?.invoke(it) },
            )
        }

        // 6. On-Device AI & Capabilities
        SettingsSectionCard(title = "On-Device AI & Capabilities") {
            Text("Gemini Nano: ${state.nanoStatusLabel}", style = MaterialTheme.typography.labelMedium, color = trust.onDeviceTeal)

            val speechSubtitle = if (state.speechGateEnabled) {
                if (state.speechGateReason.isBlank() || state.speechGateReason.contains("ready", ignoreCase = true)) {
                    "Available via Mic button in Chat"
                } else {
                    state.speechGateReason
                }
            } else {
                state.speechGateReason.ifBlank { "Offline voice dictation unavailable on this device" }
            }
            InformationalCapabilityRow(
                title = "Offline Dictation",
                subtitle = speechSubtitle,
                badgeLabel = if (state.speechGateEnabled) "Ready in Chat" else "Unavailable",
                isReadyOrEligible = state.speechGateEnabled,
                badgeFg = if (state.speechGateEnabled) trust.onDeviceTeal else trust.mutedMetadata,
                badgeBg = if (state.speechGateEnabled) trust.onDeviceContainer else trust.surfaceContainerLow,
                badgeBorder = if (state.speechGateEnabled) trust.onDeviceBorder else trust.outlineSubtle,
                testTag = "settings_speech_switch",
            )

            val groundingActive = state.groundingGateEnabled && !state.isDeviceOnly
            val groundingSubtitle = when {
                !state.groundingGateEnabled -> {
                    if (state.groundingGateReason.isBlank() || state.groundingGateReason == "Grounded search unavailable") {
                        "Grounded search unavailable — policy gate disabled"
                    } else {
                        state.groundingGateReason
                    }
                }
                state.isDeviceOnly -> "Paused while Device Only Shield is active — zero cloud egress"
                else -> "Per-query approval gate in Sanitize & Cloud mode"
            }
            val groundingBadge = when {
                !state.groundingGateEnabled -> "Unavailable"
                state.isDeviceOnly -> "Shield Active"
                else -> "Approval Gated"
            }
            InformationalCapabilityRow(
                title = "Grounded Search",
                subtitle = groundingSubtitle,
                badgeLabel = groundingBadge,
                isReadyOrEligible = groundingActive,
                badgeFg = when {
                    !state.groundingGateEnabled -> trust.mutedMetadata
                    state.isDeviceOnly -> trust.deviceOnlyAmber
                    else -> trust.approvedCloudSky
                },
                badgeBg = when {
                    !state.groundingGateEnabled -> trust.surfaceContainerLow
                    state.isDeviceOnly -> trust.deviceOnlyContainer
                    else -> trust.approvedCloudContainer
                },
                badgeBorder = when {
                    !state.groundingGateEnabled -> trust.outlineSubtle
                    state.isDeviceOnly -> trust.deviceOnlyBorder
                    else -> trust.approvedCloudBorder
                },
                testTag = "settings_grounding_switch",
            )

            val liveActive = state.liveGateEnabled && !state.isDeviceOnly
            val liveSubtitle = when {
                !state.liveGateEnabled -> {
                    if (state.liveGateReason.isBlank() || state.liveGateReason == "Live voice session unavailable") {
                        "Live voice session unavailable — policy gate disabled"
                    } else {
                        state.liveGateReason
                    }
                }
                state.isDeviceOnly -> "Paused while Device Only Shield is active — zero cloud audio egress"
                else -> "Per-session approval gate with explicit mic consent"
            }
            val liveBadge = when {
                !state.liveGateEnabled -> "Unavailable"
                state.isDeviceOnly -> "Shield Active"
                else -> "Approval Gated"
            }
            InformationalCapabilityRow(
                title = "Live Voice Session",
                subtitle = liveSubtitle,
                badgeLabel = liveBadge,
                isReadyOrEligible = liveActive,
                badgeFg = when {
                    !state.liveGateEnabled -> trust.mutedMetadata
                    state.isDeviceOnly -> trust.deviceOnlyAmber
                    else -> trust.approvedCloudSky
                },
                badgeBg = when {
                    !state.liveGateEnabled -> trust.surfaceContainerLow
                    state.isDeviceOnly -> trust.deviceOnlyContainer
                    else -> trust.approvedCloudContainer
                },
                badgeBorder = when {
                    !state.liveGateEnabled -> trust.outlineSubtle
                    state.isDeviceOnly -> trust.deviceOnlyBorder
                    else -> trust.approvedCloudBorder
                },
                testTag = "settings_live_switch",
            )
        }
    }
}

@Composable
private fun SettingsSectionCard(
    title: String,
    content: @Composable () -> Unit,
) {
    val trust = LocalTrustColors.current
    Card(
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(title, style = MaterialTheme.typography.titleLarge, color = trust.primaryInk)
            content()
        }
    }
}

@Composable
private fun GatedCapabilityRow(
    title: String,
    checked: Boolean,
    enabled: Boolean,
    reason: String,
    testTag: String,
    onCheckedChange: (Boolean) -> Unit = {},
) {
    val trust = LocalTrustColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = trust.primaryInk)
            Text(reason, style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
        }
        Switch(
            checked = checked,
            enabled = enabled,
            onCheckedChange = onCheckedChange,
            modifier = Modifier
                .semantics { contentDescription = title }
                .testTag(testTag),
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun InformationalCapabilityRow(
    title: String,
    subtitle: String,
    badgeLabel: String,
    isReadyOrEligible: Boolean,
    badgeFg: Color,
    badgeBg: Color,
    badgeBorder: Color,
    testTag: String,
) {
    val trust = LocalTrustColors.current
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Column(
            modifier = Modifier.weight(1f).padding(end = 8.dp),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = trust.primaryInk)
            Text(subtitle, style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
        }
        Surface(
            shape = MaterialTheme.shapes.extraSmall,
            color = badgeBg,
            border = BorderStroke(1.dp, badgeBorder),
            modifier = Modifier
                .align(Alignment.CenterVertically)
                .semantics {
                    contentDescription = "$title: $badgeLabel"
                    if (!isReadyOrEligible) {
                        disabled()
                    }
                }
                .testTag(testTag),
        ) {
            Text(
                text = badgeLabel,
                style = MaterialTheme.typography.labelMedium,
                color = badgeFg,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            )
        }
    }
}
