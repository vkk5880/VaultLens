package com.vaultlens.core.ui.vault

import androidx.compose.foundation.BorderStroke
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
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons

@Immutable
enum class VaultTransitionStepUi(val stageIndex: Int, val label: String) {
    FENCED(1, "Fencing Normal Index"),
    STAGED(2, "Sealing AES-GCM Envelope"),
    COMMITTED(3, "Committing Vault Record"),
    CLEANED(4, "Purging Plaintext & FTS5"),
}

@Immutable
data class VaultSecretItemUi(
    val secretId: String,
    val label: String,
    val maskedValuePreview: String = "••••••••",
    val revealedValue: String? = null,
    val revealSecondsRemaining: Int = 0,
)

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
    val biometricAvailable: Boolean = false,
    val biometricGateReason: String = "Biometric unlock disabled until device biometrics are enrolled.",
    val activeTransitionStep: VaultTransitionStepUi? = null,
    val secrets: List<VaultSecretItemUi> = emptyList(),
    val isVaultInitialized: Boolean = true,
    val isVaultStatusLoaded: Boolean = true,
    val localAiProtectedAccessEnabled: Boolean = false,
    val localAiProtectedExpiresLabel: String? = null,
)

/**
 * Sealed Vault management screen: zero-leakage gate when sealed and FLAG_SECURE + panic lock +
 * 4-stage transition stepper + Local AI Protected Access + instant search + timed Secret reveal +
 * Secret/Note creation when unlocked.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun VaultScreen(
    state: VaultUiState,
    onUnlockWithPassphrase: (String) -> Unit,
    onUnlockWithBiometric: () -> Unit,
    onLockNow: () -> Unit,
    onExportPackage: () -> Unit,
    onImportPackage: () -> Unit,
    modifier: Modifier = Modifier,
    onRevealSecret: (String) -> Unit = {},
    onHideSecret: (String) -> Unit = {},
    onCreateSecret: ((label: String, secretValue: String) -> Unit)? = null,
    onCreateVaultNote: (() -> Unit)? = null,
    onOpenVaultPackage: ((String) -> Unit)? = null,
    onDeleteVaultItem: ((String) -> Unit)? = null,
    onEnableProtectedLocalAi: (passphrase: String, durationMinutes: Int) -> Unit = { _, _ -> },
    onDisableProtectedLocalAi: () -> Unit = {},
    onCopySecretValue: ((String) -> Unit)? = null,
) {
    val trust = LocalTrustColors.current
    val haptics = LocalHapticFeedback.current
    val lifecycleOwner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    var passphrase by remember { mutableStateOf("") }
    var confirmPassphrase by remember { mutableStateOf("") }
    var showPassphrase by remember { mutableStateOf(false) }
    var showCreateSecretDialog by remember { mutableStateOf(false) }
    var newSecretLabel by remember { mutableStateOf("") }
    var newSecretValue by remember { mutableStateOf("") }
    var showNewSecretValue by remember { mutableStateOf(false) }
    var pendingDeleteItem by remember { mutableStateOf<Pair<String, String>?>(null) }
    var vaultSearchQuery by remember { mutableStateOf("") }
    var selectedProtectedAiMinutes by remember { mutableIntStateOf(15) }
    var protectedAiPassphrase by remember { mutableStateOf("") }
    var showProtectedAiPassphrase by remember { mutableStateOf(false) }

    fun clearSensitiveDrafts() {
        passphrase = ""
        confirmPassphrase = ""
        showPassphrase = false
        showCreateSecretDialog = false
        newSecretLabel = ""
        newSecretValue = ""
        showNewSecretValue = false
        pendingDeleteItem = null
        protectedAiPassphrase = ""
        showProtectedAiPassphrase = false
    }

    LaunchedEffect(state.isUnlocked) {
        clearSensitiveDrafts()
    }

    androidx.compose.runtime.DisposableEffect(lifecycleOwner) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_STOP) {
                clearSensitiveDrafts()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
        }
    }

    if (showCreateSecretDialog && state.isUnlocked && onCreateSecret != null) {
        AlertDialog(
            onDismissRequest = {
                showCreateSecretDialog = false
                newSecretLabel = ""
                newSecretValue = ""
                showNewSecretValue = false
            },
            shape = MaterialTheme.shapes.large,
            title = { Text("Add Protected Secret") },
            text = {
                Column(
                    modifier = Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(
                        text = "Stored inside your AES-GCM Sealed Vault with timed reveal.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.mutedMetadata,
                    )
                    OutlinedTextField(
                        value = newSecretLabel,
                        onValueChange = { newSecretLabel = it },
                        label = { Text("Secret Label") },
                        singleLine = true,
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("vault_secret_label_input"),
                    )
                    OutlinedTextField(
                        value = newSecretValue,
                        onValueChange = { newSecretValue = it },
                        label = { Text("Secret Value") },
                        singleLine = true,
                        visualTransformation = if (showNewSecretValue) VisualTransformation.None else PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Password,
                            autoCorrectEnabled = false,
                        ),
                        trailingIcon = {
                            IconButton(
                                onClick = { showNewSecretValue = !showNewSecretValue },
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("vault_secret_value_visibility_toggle"),
                            ) {
                                Icon(
                                    imageVector = if (showNewSecretValue) VaultIcons.EyeOff else VaultIcons.Eye,
                                    contentDescription = if (showNewSecretValue) "Hide secret value" else "Show secret value",
                                    tint = trust.mutedMetadata,
                                )
                            }
                        },
                        modifier = Modifier
                            .fillMaxWidth()
                            .testTag("vault_secret_value_input"),
                    )
                }
            },
            confirmButton = {
                Button(
                    onClick = {
                        val labelToSave = newSecretLabel.trim()
                        val valueToSave = newSecretValue
                        showCreateSecretDialog = false
                        newSecretLabel = ""
                        newSecretValue = ""
                        showNewSecretValue = false
                        if (labelToSave.isNotEmpty() && valueToSave.isNotEmpty()) {
                            onCreateSecret(labelToSave, valueToSave)
                        }
                    },
                    enabled = newSecretLabel.isNotBlank() && newSecretValue.isNotBlank(),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("vault_save_secret_btn"),
                ) { Text("Save Secret") }
            },
            dismissButton = {
                TextButton(
                    onClick = {
                        showCreateSecretDialog = false
                        newSecretLabel = ""
                        newSecretValue = ""
                        showNewSecretValue = false
                    },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Cancel") }
            },
            properties = DialogProperties(usePlatformDefaultWidth = false),
            modifier = Modifier
                .padding(horizontal = 24.dp)
                .widthIn(min = 280.dp, max = 560.dp)
                .testTag("vault_create_secret_dialog"),
        )
    }

    pendingDeleteItem?.let { (itemId, itemLabel) ->
        if (state.isUnlocked && onDeleteVaultItem != null) {
            AlertDialog(
                onDismissRequest = { pendingDeleteItem = null },
                shape = MaterialTheme.shapes.large,
                title = { Text("Delete \"$itemLabel\"?") },
                text = { Text("This permanently deletes this sealed item from your Vault.") },
                confirmButton = {
                    Button(
                        onClick = {
                            pendingDeleteItem = null
                            onDeleteVaultItem(itemId)
                        },
                        colors = ButtonDefaults.buttonColors(containerColor = trust.blockedCrimson),
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("vault_confirm_delete_btn"),
                    ) { Text("Delete") }
                },
                dismissButton = {
                    TextButton(
                        onClick = { pendingDeleteItem = null },
                        modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                    ) { Text("Cancel") }
                },
                properties = DialogProperties(usePlatformDefaultWidth = false),
                modifier = Modifier
                    .padding(horizontal = 24.dp)
                    .widthIn(min = 280.dp, max = 560.dp)
                    .testTag("vault_delete_confirm_dialog"),
            )
        }
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .testTag("vault_screen"),
        contentAlignment = Alignment.TopCenter,
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .widthIn(max = 960.dp)
                .padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
        Text("Sealed Vault", style = MaterialTheme.typography.headlineMedium, color = trust.primaryInk)

        if (!state.isUnlocked && !state.isVaultStatusLoaded) {
            Card(
                shape = MaterialTheme.shapes.medium,
                colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
                border = BorderStroke(1.dp, trust.vaultBorder),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("vault_status_loading_card"),
            ) {
                Row(
                    modifier = Modifier.padding(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(20.dp),
                        strokeWidth = 2.dp,
                        color = trust.vaultIndigo,
                    )
                    Text(
                        text = "Checking Sealed Vault status...",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.mutedMetadata,
                    )
                }
            }
        } else if (!state.isUnlocked) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Card(
                    shape = MaterialTheme.shapes.medium,
                    colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
                    border = BorderStroke(1.dp, trust.vaultBorder),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Surface(
                                shape = CircleShape,
                                color = trust.vaultContainer,
                                border = BorderStroke(1.dp, trust.vaultBorder),
                                modifier = Modifier.size(44.dp),
                            ) {
                                Box(contentAlignment = Alignment.Center) {
                                    Icon(
                                        imageVector = VaultIcons.VaultLocked,
                                        contentDescription = "Vault sealed",
                                        tint = trust.vaultIndigo,
                                        modifier = Modifier.size(22.dp),
                                    )
                                }
                            }
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = if (state.isVaultInitialized) "Vault is sealed" else "Set Up Vault Passphrase",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = trust.primaryInk,
                                )
                                Surface(
                                    shape = CircleShape,
                                    color = trust.vaultContainer,
                                    border = BorderStroke(1.dp, trust.vaultBorder),
                                ) {
                                    Text(
                                        text = if (state.isVaultInitialized) {
                                            state.lockReason ?: "Sealed by default"
                                        } else {
                                            "First-time Vault setup"
                                        },
                                        style = MaterialTheme.typography.labelMedium,
                                        color = trust.vaultIndigo,
                                        modifier = Modifier
                                            .padding(horizontal = 10.dp, vertical = 4.dp)
                                            .semantics { liveRegion = LiveRegionMode.Polite },
                                    )
                                }
                            }
                        }

                        if (!state.isVaultInitialized) {
                            Text(
                                text = "Create a strong passphrase to protect your Sealed Vault. It cannot be recovered if forgotten.",
                                style = MaterialTheme.typography.bodyMedium,
                                color = trust.mutedMetadata,
                                modifier = Modifier.testTag("vault_setup_hint"),
                            )
                        }

                        OutlinedTextField(
                            value = passphrase,
                            onValueChange = { passphrase = it },
                            label = {
                                Text(if (state.isVaultInitialized) "Vault Passphrase" else "Create Vault Passphrase")
                            },
                            singleLine = true,
                            shape = MaterialTheme.shapes.small,
                            visualTransformation = if (showPassphrase) VisualTransformation.None else PasswordVisualTransformation(),
                            keyboardOptions = KeyboardOptions(
                                keyboardType = KeyboardType.Password,
                                autoCorrectEnabled = false,
                            ),
                            trailingIcon = {
                                IconButton(
                                    onClick = { showPassphrase = !showPassphrase },
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("vault_passphrase_visibility_toggle"),
                                ) {
                                    Icon(
                                        imageVector = if (showPassphrase) VaultIcons.EyeOff else VaultIcons.Eye,
                                        contentDescription = if (showPassphrase) "Hide passphrase" else "Show passphrase",
                                        tint = trust.mutedMetadata,
                                    )
                                }
                            },
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("vault_passphrase_input"),
                        )

                        val hasMismatch = !state.isVaultInitialized &&
                            confirmPassphrase.isNotEmpty() &&
                            passphrase != confirmPassphrase
                        if (!state.isVaultInitialized) {
                            OutlinedTextField(
                                value = confirmPassphrase,
                                onValueChange = { confirmPassphrase = it },
                                label = { Text("Confirm Vault Passphrase") },
                                singleLine = true,
                                isError = hasMismatch,
                                shape = MaterialTheme.shapes.small,
                                visualTransformation = if (showPassphrase) VisualTransformation.None else PasswordVisualTransformation(),
                                keyboardOptions = KeyboardOptions(
                                    keyboardType = KeyboardType.Password,
                                    autoCorrectEnabled = false,
                                ),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .testTag("vault_confirm_passphrase_input"),
                            )
                            if (hasMismatch) {
                                Text(
                                    text = "Passphrases do not match",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = trust.blockedCrimson,
                                    modifier = Modifier.testTag("vault_passphrase_mismatch_error"),
                                )
                            }
                        }

                        state.errorMessage?.let { errorMsg ->
                            Text(
                                text = errorMsg,
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.blockedCrimson,
                                modifier = Modifier
                                    .semantics { liveRegion = LiveRegionMode.Polite }
                                    .testTag("vault_error_banner"),
                            )
                        }

                        if (state.isVaultInitialized) {
                            Text(
                                text = "Attempts remaining: ${state.unlockAttemptsRemaining}",
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.mutedMetadata,
                            )
                        }

                        val canSubmitPassphrase = if (state.isVaultInitialized) {
                            passphrase.isNotBlank()
                        } else {
                            passphrase.isNotBlank() && passphrase == confirmPassphrase
                        }

                        FlowRow(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Button(
                                onClick = {
                                    val entered = passphrase
                                    passphrase = ""
                                    confirmPassphrase = ""
                                    showPassphrase = false
                                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                    onUnlockWithPassphrase(entered)
                                },
                                enabled = !state.isBusy && canSubmitPassphrase,
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("vault_unlock_btn"),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                ) {
                                    if (state.isBusy) {
                                        CircularProgressIndicator(
                                            modifier = Modifier.size(16.dp),
                                            strokeWidth = 2.dp,
                                            color = trust.canvasBackground,
                                        )
                                    }
                                    Text(if (state.isVaultInitialized) "Unlock Vault" else "Create & Unlock Vault")
                                }
                            }

                            if (state.isVaultInitialized) {
                                OutlinedButton(
                                    onClick = onUnlockWithBiometric,
                                    enabled = !state.isBusy && state.biometricAvailable,
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("vault_biometric_btn"),
                                ) { Text("Biometric") }
                            }

                            OutlinedButton(
                                onClick = onImportPackage,
                                enabled = !state.isBusy,
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("vault_import_btn"),
                            ) { Text("Import Package") }
                        }

                        if (state.isVaultInitialized && !state.biometricAvailable) {
                            Text(
                                text = state.biometricGateReason,
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.mutedMetadata,
                                modifier = Modifier.testTag("vault_biometric_gate_reason"),
                            )
                        }
                    }
                }
            }
        } else {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Surface(
                    shape = CircleShape,
                    color = trust.onDeviceContainer,
                    border = BorderStroke(1.dp, trust.onDeviceBorder),
                    modifier = Modifier.testTag("vault_secure_flag_badge"),
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            imageVector = VaultIcons.VaultUnlocked,
                            contentDescription = null,
                            tint = trust.onDeviceTeal,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = "Screen Capture Blocked · ${state.timeoutLabel}",
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.onDeviceTeal,
                        )
                    }
                }

                Button(
                    onClick = {
                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                        onLockNow()
                    },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("vault_lock_now_btn"),
                ) { Text("Lock Now") }
            }

            val normalizedQuery = vaultSearchQuery.trim()
            val filteredSecrets = remember(state.secrets, normalizedQuery) {
                if (normalizedQuery.isEmpty()) {
                    state.secrets
                } else {
                    state.secrets.filter { it.label.contains(normalizedQuery, ignoreCase = true) }
                }
            }
            val filteredPackages = remember(state.packages, normalizedQuery) {
                if (normalizedQuery.isEmpty()) {
                    state.packages
                } else {
                    state.packages.filter {
                        it.label.contains(normalizedQuery, ignoreCase = true) ||
                            it.tierLabel.contains(normalizedQuery, ignoreCase = true)
                    }
                }
            }

            LazyColumn(
                modifier = Modifier
                    .weight(1f, fill = false)
                    .fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (state.activeTransitionStep != null || state.migrationProgressLabel != null) {
                    item(key = "vault_transition_stepper") {
                        VaultTransitionStepperCard(
                            activeStep = state.activeTransitionStep,
                            fallbackLabel = state.migrationProgressLabel,
                        )
                    }
                }

                item(key = "vault_unlocked_actions") {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (onCreateSecret != null) {
                            Button(
                                onClick = { showCreateSecretDialog = true },
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("vault_add_secret_btn"),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Icon(imageVector = VaultIcons.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Text("Add Secret")
                                }
                            }
                        }
                        if (onCreateVaultNote != null) {
                            OutlinedButton(
                                onClick = onCreateVaultNote,
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("vault_new_note_btn"),
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    Icon(imageVector = VaultIcons.Note, contentDescription = null, modifier = Modifier.size(18.dp))
                                    Text("New Vault Note")
                                }
                            }
                        }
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
                }

                item(key = "vault_local_ai_protected_access") {
                    LocalAiProtectedAccessCard(
                        enabled = state.localAiProtectedAccessEnabled,
                        expiresLabel = state.localAiProtectedExpiresLabel,
                        isBusy = state.isBusy,
                        selectedDurationMinutes = selectedProtectedAiMinutes,
                        onSelectDurationMinutes = { selectedProtectedAiMinutes = it },
                        passphrase = protectedAiPassphrase,
                        onPassphraseChange = { protectedAiPassphrase = it },
                        showPassphrase = showProtectedAiPassphrase,
                        onToggleShowPassphrase = { showProtectedAiPassphrase = !showProtectedAiPassphrase },
                        onEnable = {
                            val entered = protectedAiPassphrase
                            protectedAiPassphrase = ""
                            showProtectedAiPassphrase = false
                            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                            onEnableProtectedLocalAi(entered, selectedProtectedAiMinutes)
                        },
                        onDisable = {
                            protectedAiPassphrase = ""
                            showProtectedAiPassphrase = false
                            onDisableProtectedLocalAi()
                        },
                    )
                }

                item(key = "vault_search_bar") {
                    OutlinedTextField(
                        value = vaultSearchQuery,
                        onValueChange = { vaultSearchQuery = it },
                        label = { Text("Search Vault") },
                        placeholder = { Text("Filter secrets, notes & packages...") },
                        leadingIcon = {
                            Icon(
                                imageVector = VaultIcons.Search,
                                contentDescription = null,
                                tint = trust.mutedMetadata,
                            )
                        },
                        trailingIcon = if (vaultSearchQuery.isNotEmpty()) {
                            {
                                IconButton(
                                    onClick = { vaultSearchQuery = "" },
                                    modifier = Modifier
                                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                        .testTag("vault_clear_search_btn"),
                                ) {
                                    Icon(
                                        imageVector = VaultIcons.Close,
                                        contentDescription = "Clear search",
                                        tint = trust.mutedMetadata,
                                    )
                                }
                            }
                        } else {
                            null
                        },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                        shape = MaterialTheme.shapes.small,
                        modifier = Modifier
                            .fillMaxWidth()
                            .sizeIn(minHeight = 56.dp)
                            .testTag("vault_search_input"),
                    )
                }

                if (state.secrets.isEmpty() && state.packages.isEmpty()) {
                    item(key = "vault_empty") {
                        Card(
                            shape = MaterialTheme.shapes.medium,
                            colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
                            border = BorderStroke(1.dp, trust.outlineSubtle),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("vault_empty_state"),
                        ) {
                            Text(
                                text = "Your Sealed Vault is empty. Add a protected secret, create a private Vault note, or import an encrypted package.",
                                style = MaterialTheme.typography.bodyMedium,
                                color = trust.mutedMetadata,
                                modifier = Modifier.padding(14.dp),
                            )
                        }
                    }
                } else if (filteredSecrets.isEmpty() && filteredPackages.isEmpty()) {
                    item(key = "vault_no_search_matches") {
                        Card(
                            shape = MaterialTheme.shapes.medium,
                            colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
                            border = BorderStroke(1.dp, trust.outlineSubtle),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("vault_no_matches_state"),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = "No Vault items matched \"$normalizedQuery\".",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = trust.mutedMetadata,
                                    modifier = Modifier.weight(1f),
                                )
                                TextButton(
                                    onClick = { vaultSearchQuery = "" },
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                                ) { Text("Clear") }
                            }
                        }
                    }
                }

                if (filteredSecrets.isNotEmpty()) {
                    item(key = "secrets_header") {
                        Text("Protected Secrets", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                    }
                    items(filteredSecrets, key = { "sec_${it.secretId}" }) { secret ->
                        Card(
                            shape = MaterialTheme.shapes.medium,
                            colors = CardDefaults.cardColors(containerColor = trust.surfaceContainerHigh),
                            border = BorderStroke(1.dp, trust.vaultBorder),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(
                                modifier = Modifier.padding(12.dp),
                                verticalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = secret.label,
                                        style = MaterialTheme.typography.titleMedium,
                                        color = trust.primaryInk,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (secret.revealedValue != null) {
                                        Text(
                                            text = "Auto-hides in ${secret.revealSecondsRemaining}s",
                                            style = MaterialTheme.typography.labelMedium,
                                            color = trust.deviceOnlyAmber,
                                        )
                                    }
                                    if (onDeleteVaultItem != null) {
                                        IconButton(
                                            onClick = { pendingDeleteItem = secret.secretId to secret.label },
                                            modifier = Modifier
                                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                .testTag("vault_delete_secret_${secret.secretId}"),
                                        ) {
                                            Icon(
                                                imageVector = VaultIcons.Delete,
                                                contentDescription = "Delete ${secret.label}",
                                                tint = trust.blockedCrimson,
                                            )
                                        }
                                    }
                                }
                                val revealedValue = secret.revealedValue
                                Text(
                                    text = revealedValue ?: secret.maskedValuePreview,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = if (revealedValue != null) trust.primaryInk else trust.mutedMetadata,
                                    modifier = Modifier.testTag("vault_secret_value_${secret.secretId}"),
                                )
                                if (revealedValue == null) {
                                    OutlinedButton(
                                        onClick = { onRevealSecret(secret.secretId) },
                                        modifier = Modifier
                                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                            .testTag("vault_reveal_secret_${secret.secretId}"),
                                    ) { Text("Reveal (15s)") }
                                } else {
                                    FlowRow(
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalArrangement = Arrangement.spacedBy(4.dp),
                                    ) {
                                        TextButton(
                                            onClick = { onHideSecret(secret.secretId) },
                                            modifier = Modifier
                                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                .testTag("vault_hide_secret_${secret.secretId}"),
                                        ) { Text("Hide") }
                                        if (onCopySecretValue != null) {
                                            OutlinedButton(
                                                onClick = { onCopySecretValue(revealedValue) },
                                                modifier = Modifier
                                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                    .testTag("vault_copy_secret_${secret.secretId}"),
                                            ) { Text("Copy (Auto-clears)") }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (filteredPackages.isNotEmpty()) {
                    item(key = "packages_header") {
                        Text("Vault Notes & Packages", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                    }
                    items(filteredPackages, key = { it.packageId }) { pkg ->
                        Card(
                            shape = MaterialTheme.shapes.medium,
                            colors = CardDefaults.cardColors(containerColor = trust.responseSurface),
                            border = BorderStroke(1.dp, trust.outlineSubtle),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(12.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Column(
                                    modifier = Modifier.weight(1f),
                                    verticalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    Text(pkg.label, style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                                    Text(
                                        text = "${pkg.tierLabel} · ${pkg.sourceCount} sources · ${pkg.turnCount} turns",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = trust.mutedMetadata,
                                    )
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    if (onOpenVaultPackage != null) {
                                        TextButton(
                                            onClick = { onOpenVaultPackage(pkg.packageId) },
                                            modifier = Modifier
                                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                .testTag("vault_open_package_${pkg.packageId}"),
                                        ) { Text("Open") }
                                    }
                                    if (onDeleteVaultItem != null) {
                                        IconButton(
                                            onClick = { pendingDeleteItem = pkg.packageId to pkg.label },
                                            modifier = Modifier
                                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                .testTag("vault_delete_package_${pkg.packageId}"),
                                        ) {
                                            Icon(
                                                imageVector = VaultIcons.Delete,
                                                contentDescription = "Delete ${pkg.label}",
                                                tint = trust.blockedCrimson,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun LocalAiProtectedAccessCard(
    enabled: Boolean,
    expiresLabel: String?,
    isBusy: Boolean,
    selectedDurationMinutes: Int,
    onSelectDurationMinutes: (Int) -> Unit,
    passphrase: String,
    onPassphraseChange: (String) -> Unit,
    showPassphrase: Boolean,
    onToggleShowPassphrase: () -> Unit,
    onEnable: () -> Unit,
    onDisable: () -> Unit,
) {
    val trust = LocalTrustColors.current
    val durations = listOf(
        Triple(0, "This Session", "vault_local_ai_duration_session"),
        Triple(15, "15 min", "vault_local_ai_duration_15m"),
        Triple(60, "60 min", "vault_local_ai_duration_60m"),
    )

    Card(
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.cardColors(
            containerColor = if (enabled) trust.onDeviceContainer else trust.surfaceContainer,
        ),
        border = BorderStroke(
            width = 1.dp,
            color = if (enabled) trust.onDeviceBorder else trust.vaultBorder,
        ),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("vault_local_ai_card"),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = VaultIcons.Shield,
                        contentDescription = null,
                        tint = if (enabled) trust.onDeviceTeal else trust.vaultIndigo,
                        modifier = Modifier.size(20.dp),
                    )
                    Text(
                        text = "Local AI Protected Access",
                        style = MaterialTheme.typography.titleMedium,
                        color = trust.primaryInk,
                    )
                }

                Surface(
                    shape = CircleShape,
                    color = if (enabled) trust.canvasBackground else trust.vaultContainer,
                    border = BorderStroke(
                        width = 1.dp,
                        color = if (enabled) trust.onDeviceBorder else trust.vaultBorder,
                    ),
                ) {
                    Text(
                        text = if (enabled) {
                            expiresLabel?.takeIf { it.isNotBlank() } ?: "Active"
                        } else {
                            "Off · Zero AI Access"
                        },
                        style = MaterialTheme.typography.labelMedium,
                        color = if (enabled) trust.onDeviceTeal else trust.vaultIndigo,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                    )
                }
            }

            if (enabled) {
                Text(
                    text = "On-device Gemini Nano can answer questions over unlocked Vault records. Data stays 100% local and never leaves this device.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.primaryInk,
                )
                OutlinedButton(
                    onClick = onDisable,
                    enabled = !isBusy,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("vault_local_ai_disable_btn"),
                ) {
                    Text("Turn Off Protected Local AI")
                }
            } else {
                Text(
                    text = "Confirm your Vault passphrase to grant on-device Local AI temporary read access to unlocked Vault items.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.mutedMetadata,
                )

                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    durations.forEach { (minutes, label, tag) ->
                        val selected = selectedDurationMinutes == minutes
                        FilterChip(
                            selected = selected,
                            onClick = { onSelectDurationMinutes(minutes) },
                            leadingIcon = if (selected) {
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
                            label = { Text(label) },
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag(tag),
                        )
                    }
                }

                OutlinedTextField(
                    value = passphrase,
                    onValueChange = onPassphraseChange,
                    label = { Text("Confirm Vault Passphrase") },
                    singleLine = true,
                    shape = MaterialTheme.shapes.small,
                    visualTransformation = if (showPassphrase) VisualTransformation.None else PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(
                        keyboardType = KeyboardType.Password,
                        autoCorrectEnabled = false,
                    ),
                    trailingIcon = {
                        IconButton(
                            onClick = onToggleShowPassphrase,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("vault_local_ai_passphrase_visibility_toggle"),
                        ) {
                            Icon(
                                imageVector = if (showPassphrase) VaultIcons.EyeOff else VaultIcons.Eye,
                                contentDescription = if (showPassphrase) "Hide passphrase" else "Show passphrase",
                                tint = trust.mutedMetadata,
                            )
                        }
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("vault_local_ai_passphrase_input"),
                )

                Button(
                    onClick = onEnable,
                    enabled = !isBusy && passphrase.isNotBlank(),
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("vault_local_ai_enable_btn"),
                ) {
                    Text("Enable Protected Local AI")
                }
            }
        }
    }
}

@Composable
fun VaultTransitionStepperCard(
    activeStep: VaultTransitionStepUi?,
    fallbackLabel: String?,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    Card(
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
        border = BorderStroke(1.dp, trust.vaultBorder),
        modifier = modifier
            .fillMaxWidth()
            .testTag("vault_transition_stepper"),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text("Move-to-Vault Transition", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
            fallbackLabel?.let {
                Text(it, style = MaterialTheme.typography.labelMedium, color = trust.deviceOnlyAmber)
            }
            VaultTransitionStepUi.entries.forEach { step ->
                val isCompleted = activeStep != null && step.stageIndex < activeStep.stageIndex
                val isCurrent = activeStep == step
                val ink = when {
                    isCompleted -> trust.onDeviceTeal
                    isCurrent -> trust.deviceOnlyAmber
                    else -> trust.mutedMetadata
                }
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.testTag("vault_transition_step_${step.name}"),
                ) {
                    if (isCompleted) {
                        Icon(
                            imageVector = VaultIcons.Check,
                            contentDescription = "Completed",
                            tint = trust.onDeviceTeal,
                            modifier = Modifier.size(16.dp),
                        )
                    } else {
                        Text(
                            text = "${step.stageIndex}.",
                            style = MaterialTheme.typography.labelMedium,
                            color = ink,
                        )
                    }
                    Text(
                        text = step.label,
                        style = MaterialTheme.typography.bodyMedium,
                        color = ink,
                    )
                }
            }
        }
    }
}
