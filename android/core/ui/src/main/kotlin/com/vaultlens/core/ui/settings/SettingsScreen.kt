package com.vaultlens.core.ui.settings

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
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
import androidx.compose.material3.RadioButton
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
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.chat.CloudModelChoiceUi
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
    val nanoReady: Boolean = false,
    val urlContextGateEnabled: Boolean = true,
    val urlContextGateReason: String = "Public HTTPS link inspection active",
    val selectedCloudModelId: String? = null,
    val cloudModelChoices: List<CloudModelChoiceUi> = emptyList(),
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
    onSelectCloudModel: (String?) -> Unit = {},
    onToggleGrounding: (Boolean) -> Unit = {},
    onToggleUrlContext: (Boolean) -> Unit = {},
    onToggleLiveVoice: (Boolean) -> Unit = {},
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

    Box(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(12.dp)
            .testTag("settings_screen"),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .widthIn(max = 920.dp),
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
            val deviceOnlySubtitle = if (!state.nanoReady && !state.isDeviceOnly) {
                "Unavailable — Gemini Nano 4 not supported on this device (Auto Cloud active)"
            } else {
                state.privacyAuditSummary
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("Device Only Shield", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                    Text(deviceOnlySubtitle, style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                }
                Switch(
                    checked = state.isDeviceOnly,
                    enabled = !state.isStrictPending && !state.isBusy && (state.nanoReady || state.isDeviceOnly),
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

        // 5. Cloud AI Models (All Available — Deep Nested Catalog)
        SettingsSectionCard(title = "Cloud AI Models") {
            CloudAiModelsSectionContent(
                selectedCloudModelId = state.selectedCloudModelId,
                cloudModelChoices = state.cloudModelChoices,
                isDeviceOnly = state.isDeviceOnly,
                isBusy = state.isBusy,
                onSelectCloudModel = onSelectCloudModel,
            )
        }

        // 6. Vault Auto-Lock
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

        // 7. On-Device AI & Capabilities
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

            GatedCapabilityRow(
                title = "Grounded Search",
                checked = state.groundingGateEnabled && !state.isDeviceOnly,
                enabled = !state.isDeviceOnly && !state.isBusy,
                reason = if (state.isDeviceOnly) {
                    "Paused while Device Only Shield is active"
                } else if (state.groundingGateEnabled) {
                    "Active — live Google Search grounding in Cloud chat"
                } else {
                    "Turn on to ground current-events answers with Google Search"
                },
                testTag = "settings_grounding_switch",
                onCheckedChange = onToggleGrounding,
            )

            GatedCapabilityRow(
                title = "URL Context & Link Inspection",
                checked = state.urlContextGateEnabled && !state.isDeviceOnly,
                enabled = !state.isDeviceOnly && !state.isBusy,
                reason = if (state.isDeviceOnly) {
                    "Paused while Device Only Shield is active"
                } else if (state.urlContextGateEnabled) {
                    "Active — inspect public HTTPS URLs directly in Cloud chat"
                } else {
                    "Turn on to allow URL inspection in Cloud chat"
                },
                testTag = "settings_url_context_switch",
                onCheckedChange = onToggleUrlContext,
            )

            GatedCapabilityRow(
                title = "Live Voice Session",
                checked = state.liveGateEnabled && !state.isDeviceOnly,
                enabled = !state.isDeviceOnly && !state.isBusy,
                reason = if (state.isDeviceOnly) {
                    "Paused while Device Only Shield is active"
                } else if (state.liveGateEnabled) {
                    "Active — real-time Gemini Live voice available in Chat"
                } else {
                    "Turn on to enable Gemini Live voice sessions in Chat"
                },
                testTag = "settings_live_switch",
                onCheckedChange = onToggleLiveVoice,
            )
        }
        }
    }
}

private val BUILT_IN_CLOUD_MODEL_CATALOG: List<CloudModelChoiceUi> = listOf(
    CloudModelChoiceUi(
        modelId = null,
        label = "Auto Default (Remote Config · Gemini 3 Flash)",
        subtitle = "Follows Remote Config default cloud model",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-3-flash-preview",
        label = "Gemini 3 Flash Preview (Fast & Balanced)",
        subtitle = "Fast multimodal & everyday reasoning",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-3.1-pro-preview",
        label = "Gemini 3.1 Pro Preview (Deep Reasoning)",
        subtitle = "Complex analysis, coding & deep synthesis",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-3.1-flash-lite-preview",
        label = "Gemini 3.1 Flash-Lite Preview (Ultra-Fast)",
        subtitle = "Lowest latency high-throughput cloud responses",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-3.1-flash-tts-preview",
        label = "Gemini 3.1 Flash TTS Preview",
        subtitle = "Expressive speech & audio synthesis preview",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-3.5-flash-lite",
        label = "Gemini 3.5 Flash-Lite",
        subtitle = "Next-generation lightweight cloud reasoning",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-3.8-flash",
        label = "Gemini 3.8 Flash",
        subtitle = "High-speed frontier multimodal reasoning",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-4-hydrogen",
        label = "Gemini 4 Hydrogen",
        subtitle = "Gemini 4 ultra-lightweight frontier tier",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-4-neon",
        label = "Gemini 4 Neon",
        subtitle = "Gemini 4 fast interactive multimodal tier",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-4-carbon",
        label = "Gemini 4 Carbon",
        subtitle = "Gemini 4 balanced reasoning & synthesis tier",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-4-argon",
        label = "Gemini 4 Argon",
        subtitle = "Gemini 4 deep frontier intelligence tier",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-2.0-flash-live-preview-04-09",
        label = "Gemini 2.0 Flash Live Preview (04-09)",
        subtitle = "Low-latency bidirectional voice session preview",
    ),
    CloudModelChoiceUi(
        modelId = "gemini-live-2.5-flash-preview",
        label = "Gemini Live 2.5 Flash Preview",
        subtitle = "Real-time conversational Gemini Live audio",
    ),
)

private val QUICK_MODEL_IDS: List<String?> = listOf(
    null,
    "gemini-3-flash-preview",
    "gemini-3.1-pro-preview",
    "gemini-3.1-flash-lite-preview",
)

private fun resolveModelFamily(choice: CloudModelChoiceUi): String {
    val id = choice.modelId ?: return "Automatic"
    return when {
        id.contains("live", ignoreCase = true) -> "Gemini Live Audio"
        id.startsWith("gemini-4", ignoreCase = true) -> "Gemini 4 Family"
        id.startsWith("gemini-3", ignoreCase = true) -> "Gemini 3 Family"
        else -> "Other Cloud Models"
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun CloudAiModelsSectionContent(
    selectedCloudModelId: String?,
    cloudModelChoices: List<CloudModelChoiceUi>,
    isDeviceOnly: Boolean,
    isBusy: Boolean,
    onSelectCloudModel: (String?) -> Unit,
) {
    val trust = LocalTrustColors.current
    var showModelCatalog by remember { mutableStateOf(false) }
    var expandGemini3 by remember { mutableStateOf(false) }
    var expandGemini4 by remember { mutableStateOf(false) }
    var expandLiveModels by remember { mutableStateOf(false) }
    var expandOtherModels by remember { mutableStateOf(false) }

    val effectiveChoices = remember(cloudModelChoices) {
        if (cloudModelChoices.isEmpty()) {
            BUILT_IN_CLOUD_MODEL_CATALOG
        } else {
            val providedIds = cloudModelChoices.map { it.modelId }.toSet()
            buildList {
                addAll(cloudModelChoices)
                for (builtIn in BUILT_IN_CLOUD_MODEL_CATALOG) {
                    if (builtIn.modelId !in providedIds) {
                        add(builtIn)
                    }
                }
            }
        }
    }

    val selectedLabel = effectiveChoices
        .firstOrNull { it.modelId == selectedCloudModelId }
        ?.label
        ?: (selectedCloudModelId ?: "Auto Default (Gemini 3 Flash)")

    FlowRow(
        modifier = Modifier.fillMaxWidth(),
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
                text = "Active Cloud Model",
                style = MaterialTheme.typography.bodyLarge,
                color = trust.primaryInk,
            )
            Text(
                text = if (isDeviceOnly) {
                    "Saved preference — paused while Device Only Shield is active"
                } else {
                    "Used for Hybrid & Cloud AI chat requests"
                },
                style = MaterialTheme.typography.labelMedium,
                color = trust.mutedMetadata,
            )
        }
        Surface(
            shape = MaterialTheme.shapes.extraSmall,
            color = if (isDeviceOnly) trust.deviceOnlyContainer else trust.approvedCloudContainer,
            border = BorderStroke(
                1.dp,
                if (isDeviceOnly) trust.deviceOnlyBorder else trust.approvedCloudBorder,
            ),
            modifier = Modifier
                .align(Alignment.CenterVertically)
                .testTag("settings_active_cloud_model_pill"),
        ) {
            Text(
                text = selectedLabel,
                style = MaterialTheme.typography.labelMedium,
                color = if (isDeviceOnly) trust.deviceOnlyAmber else trust.approvedCloudSky,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
            )
        }
    }

    // Level 1: Expandable catalog header
    Card(
        shape = MaterialTheme.shapes.small,
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainerLow),
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = !isBusy) { showModelCatalog = !showModelCatalog }
            .testTag("settings_cloud_models_expand_btn"),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .sizeIn(minHeight = 48.dp)
                .padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = "Browse & Select All Cloud Models",
                    style = MaterialTheme.typography.titleSmall,
                    color = trust.primaryInk,
                )
                Text(
                    text = "${effectiveChoices.size} models available across Gemini 3, Gemini 4 & Live",
                    style = MaterialTheme.typography.labelSmall,
                    color = trust.mutedMetadata,
                )
            }
            Text(
                text = if (showModelCatalog) "Hide ▴" else "Browse ▾",
                style = MaterialTheme.typography.labelMedium,
                color = trust.approvedCloudSky,
            )
        }
    }

    // Level 2: Deep Nested Catalog
    if (showModelCatalog) {
        val quickChoices = remember(effectiveChoices) {
            QUICK_MODEL_IDS.mapNotNull { quickId ->
                val builtInQuick = BUILT_IN_CLOUD_MODEL_CATALOG.firstOrNull { it.modelId == quickId }
                val match = effectiveChoices.firstOrNull { it.modelId == quickId }
                when {
                    builtInQuick != null && match != null -> CloudModelChoiceUi(
                        modelId = quickId,
                        label = builtInQuick.label,
                        subtitle = match.subtitle.ifBlank { builtInQuick.subtitle },
                    )
                    match != null -> match
                    else -> builtInQuick
                }
            }
        }
        val gemini3Models = remember(effectiveChoices) {
            effectiveChoices.filter { resolveModelFamily(it) == "Gemini 3 Family" }
        }
        val gemini4Models = remember(effectiveChoices) {
            effectiveChoices.filter { resolveModelFamily(it) == "Gemini 4 Family" }
        }
        val liveVoiceModels = remember(effectiveChoices) {
            effectiveChoices.filter { resolveModelFamily(it) == "Gemini Live Audio" }
        }
        val otherModels = remember(effectiveChoices) {
            effectiveChoices.filter { resolveModelFamily(it) == "Other Cloud Models" }
        }

        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(top = 4.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Quick Select",
                style = MaterialTheme.typography.labelMedium,
                color = trust.mutedMetadata,
            )
            quickChoices.forEach { choice ->
                val isGemini3Duplicate = choice.modelId != null && expandGemini3 &&
                    resolveModelFamily(choice) == "Gemini 3 Family"
                val optionTag = if (isGemini3Duplicate) {
                    "settings_quick_cloud_model_${choice.modelId}"
                } else {
                    "settings_cloud_model_${choice.modelId ?: "default"}"
                }
                CloudModelRadioRow(
                    choice = choice,
                    selected = selectedCloudModelId == choice.modelId,
                    enabled = !isBusy,
                    testTag = optionTag,
                    onSelect = { onSelectCloudModel(choice.modelId) },
                )
            }

            Text(
                text = "All Model Families",
                style = MaterialTheme.typography.labelMedium,
                color = trust.mutedMetadata,
                modifier = Modifier.padding(top = 4.dp),
            )

            // Level 3 Family Accordion: Gemini 3 Series
            ModelFamilyAccordion(
                title = "All Gemini 3 Series Models",
                count = gemini3Models.size,
                expanded = expandGemini3,
                enabled = !isBusy,
                headerTestTag = "settings_models_family_gemini3",
                onToggleExpand = { expandGemini3 = !expandGemini3 },
                models = gemini3Models,
                selectedCloudModelId = selectedCloudModelId,
                onSelectCloudModel = onSelectCloudModel,
            )

            // Level 3 Family Accordion: Gemini 4 Series
            ModelFamilyAccordion(
                title = "All Gemini 4 Series Models",
                count = gemini4Models.size,
                expanded = expandGemini4,
                enabled = !isBusy,
                headerTestTag = "settings_models_family_gemini4",
                onToggleExpand = { expandGemini4 = !expandGemini4 },
                models = gemini4Models,
                selectedCloudModelId = selectedCloudModelId,
                onSelectCloudModel = onSelectCloudModel,
            )

            // Level 3 Family Accordion: Gemini Live Voice Models
            ModelFamilyAccordion(
                title = "Gemini Live Voice Models",
                count = liveVoiceModels.size,
                expanded = expandLiveModels,
                enabled = !isBusy,
                headerTestTag = "settings_models_family_live",
                onToggleExpand = { expandLiveModels = !expandLiveModels },
                models = liveVoiceModels,
                selectedCloudModelId = selectedCloudModelId,
                onSelectCloudModel = onSelectCloudModel,
            )

            if (otherModels.isNotEmpty()) {
                ModelFamilyAccordion(
                    title = "Other Cloud Models",
                    count = otherModels.size,
                    expanded = expandOtherModels,
                    enabled = !isBusy,
                    headerTestTag = "settings_models_family_other",
                    onToggleExpand = { expandOtherModels = !expandOtherModels },
                    models = otherModels,
                    selectedCloudModelId = selectedCloudModelId,
                    onSelectCloudModel = onSelectCloudModel,
                )
            }
        }
    }
}

@Composable
private fun ModelFamilyAccordion(
    title: String,
    count: Int,
    expanded: Boolean,
    enabled: Boolean,
    headerTestTag: String,
    onToggleExpand: () -> Unit,
    models: List<CloudModelChoiceUi>,
    selectedCloudModelId: String?,
    onSelectCloudModel: (String?) -> Unit,
) {
    val trust = LocalTrustColors.current
    Card(
        shape = MaterialTheme.shapes.small,
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainerLow),
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.fillMaxWidth()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(enabled = enabled, onClick = onToggleExpand)
                    .sizeIn(minHeight = 48.dp)
                    .padding(horizontal = 12.dp, vertical = 10.dp)
                    .testTag(headerTestTag),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "$title ($count)",
                    style = MaterialTheme.typography.titleSmall,
                    color = trust.primaryInk,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = if (expanded) "▴" else "▾",
                    style = MaterialTheme.typography.labelLarge,
                    color = trust.mutedMetadata,
                )
            }
            if (expanded) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 8.dp, end = 8.dp, bottom = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    models.forEach { choice ->
                        CloudModelRadioRow(
                            choice = choice,
                            selected = selectedCloudModelId == choice.modelId,
                            enabled = enabled,
                            testTag = "settings_cloud_model_${choice.modelId ?: "default"}",
                            onSelect = { onSelectCloudModel(choice.modelId) },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun CloudModelRadioRow(
    choice: CloudModelChoiceUi,
    selected: Boolean,
    enabled: Boolean,
    testTag: String,
    onSelect: () -> Unit,
) {
    val trust = LocalTrustColors.current
    Surface(
        shape = MaterialTheme.shapes.small,
        color = if (selected) trust.approvedCloudContainer else trust.surfaceContainer,
        border = BorderStroke(
            width = if (selected) 1.5.dp else 1.dp,
            color = if (selected) trust.approvedCloudBorder else trust.outlineSubtle,
        ),
        modifier = Modifier
            .fillMaxWidth()
            .selectable(
                selected = selected,
                enabled = enabled,
                role = Role.RadioButton,
                onClick = onSelect,
            )
            .testTag(testTag),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .sizeIn(minHeight = 48.dp)
                .padding(horizontal = 10.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            RadioButton(
                selected = selected,
                enabled = enabled,
                onClick = null,
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Text(
                    text = choice.label,
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.primaryInk,
                )
                val subtitleText = choice.subtitle.ifBlank { choice.modelId ?: "Remote Config Default" }
                Text(
                    text = subtitleText,
                    style = MaterialTheme.typography.labelSmall,
                    color = trust.mutedMetadata,
                )
            }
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
