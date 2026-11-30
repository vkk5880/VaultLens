package com.vaultlens.core.ui.onboarding

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.vaultlens.core.ui.theme.LocalTrustColors

@Immutable
data class FirstTimeSetupUiState(
    val isOpen: Boolean = false,
    val currentStep: Int = 0, // 0 = Privacy & AI Routing, 1 = Protected Vault, 2 = Gemini Nano 4 & Google Sync
    val isDeviceOnly: Boolean = false,
    val isVaultInitialized: Boolean = false,
    val isVaultUnlocked: Boolean = false,
    val nanoStatusLabel: String = "Checking...",
    val nanoCanDownload: Boolean = false,
    val signedInEmail: String? = null,
    val isSyncEnabled: Boolean = false,
    val isSyncAvailable: Boolean = false,
    val vaultSetupMessage: String? = null,
    val nanoReady: Boolean = false,
)

/**
 * Guided 3-step onboarding modal for configuring privacy & Firebase AI Logic routing,
 * initializing the Protected Vault, and checking Gemini Nano 4 & encrypted Google sync.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FirstTimeSetupDialog(
    state: FirstTimeSetupUiState,
    onToggleDeviceOnly: (Boolean) -> Unit = {},
    onSetupVaultPassphrase: (String) -> Unit = {},
    onDownloadNano: () -> Unit = {},
    onSignInGoogle: () -> Unit = {},
    onToggleSync: (Boolean) -> Unit = {},
    onCompleteSetup: () -> Unit = {},
    onSkipSetup: (() -> Unit)? = null,
    onStepChange: (Int) -> Unit = {},
    onDismiss: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    if (!state.isOpen) return

    val trust = LocalTrustColors.current
    val totalSteps = 3
    var activeStep by remember(state.isOpen, state.currentStep) {
        mutableStateOf(state.currentStep.coerceIn(0, totalSteps - 1))
    }

    val goToStep: (Int) -> Unit = { target ->
        val clamped = target.coerceIn(0, totalSteps - 1)
        activeStep = clamped
        onStepChange(clamped)
    }

    val handleSkip: () -> Unit = {
        (onSkipSetup ?: onDismiss ?: onCompleteSetup).invoke()
    }

    Dialog(
        onDismissRequest = handleSkip,
        properties = DialogProperties(usePlatformDefaultWidth = false),
    ) {
        Surface(
            color = trust.surfaceContainerLow,
            modifier = modifier
                .fillMaxSize()
                .statusBarsPadding()
                .testTag("first_time_setup_wizard"),
        ) {
            Box(
                modifier = Modifier.fillMaxSize(),
                contentAlignment = Alignment.TopCenter,
            ) {
                Column(
                    modifier = Modifier
                        .widthIn(max = 640.dp)
                        .fillMaxSize(),
                ) {
                    // Pinned Top Header
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                    text = "VaultLens Setup Guide",
                                    style = MaterialTheme.typography.labelMedium,
                                    color = trust.onDeviceTeal,
                                )
                                Text(
                                    text = "${activeStep + 1} of $totalSteps",
                                    style = MaterialTheme.typography.titleMedium,
                                    color = trust.primaryInk,
                                    modifier = Modifier
                                        .semantics {
                                            liveRegion = LiveRegionMode.Polite
                                            contentDescription = "Step ${activeStep + 1} of $totalSteps"
                                        }
                                        .testTag("setup_wizard_step_indicator"),
                                )
                            }
                            TextButton(
                                onClick = handleSkip,
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("setup_wizard_skip_btn"),
                            ) {
                                Text("Skip", color = trust.mutedMetadata)
                            }
                        }

                        // Step progress segments
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            repeat(totalSteps) { index ->
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(4.dp)
                                        .background(
                                            color = if (index <= activeStep) {
                                                trust.onDeviceTeal
                                            } else {
                                                trust.outlineSubtle
                                            },
                                            shape = MaterialTheme.shapes.extraSmall,
                                        ),
                                )
                            }
                        }
                    }

                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(1.dp)
                            .background(trust.outlineSubtle),
                    )

                    // Scrollable Step Content
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxWidth()
                            .verticalScroll(rememberScrollState())
                            .padding(horizontal = 16.dp, vertical = 16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        when (activeStep) {
                            0 -> PrivacyRoutingStepContent(
                                isDeviceOnly = state.isDeviceOnly,
                                nanoReady = state.nanoReady,
                                onToggleDeviceOnly = onToggleDeviceOnly,
                            )
                            1 -> ProtectedVaultStepContent(
                                isVaultInitialized = state.isVaultInitialized,
                                isVaultUnlocked = state.isVaultUnlocked,
                                vaultSetupMessage = state.vaultSetupMessage,
                                onSetupVaultPassphrase = onSetupVaultPassphrase,
                                onSkipForLater = { goToStep(2) },
                            )
                            else -> OnDeviceAiAndSyncStepContent(
                                isDeviceOnly = state.isDeviceOnly,
                                nanoStatusLabel = state.nanoStatusLabel,
                                nanoCanDownload = state.nanoCanDownload,
                                signedInEmail = state.signedInEmail,
                                isSyncEnabled = state.isSyncEnabled,
                                isSyncAvailable = state.isSyncAvailable,
                                onDownloadNano = onDownloadNano,
                                onSignInGoogle = onSignInGoogle,
                                onToggleSync = onToggleSync,
                                onCompleteSetup = onCompleteSetup,
                            )
                        }
                    }

                    // Pinned Bottom Navigation Bar
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(1.dp)
                            .background(trust.outlineSubtle),
                    )
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .navigationBarsPadding()
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedButton(
                            onClick = { goToStep(activeStep - 1) },
                            enabled = activeStep > 0,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("setup_wizard_back_btn"),
                        ) {
                            Text("Back")
                        }

                        if (activeStep < totalSteps - 1) {
                            Button(
                                onClick = { goToStep(activeStep + 1) },
                                colors = ButtonDefaults.buttonColors(containerColor = trust.onDeviceTeal),
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("setup_wizard_next_btn"),
                            ) {
                                Text("Next", color = trust.responseSurface)
                            }
                        } else {
                            Button(
                                onClick = onCompleteSetup,
                                colors = ButtonDefaults.buttonColors(containerColor = trust.onDeviceTeal),
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("setup_wizard_finish_btn"),
                            ) {
                                Text("Finish", color = trust.responseSurface)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PrivacyRoutingStepContent(
    isDeviceOnly: Boolean,
    nanoReady: Boolean = false,
    onToggleDeviceOnly: (Boolean) -> Unit,
) {
    val trust = LocalTrustColors.current
    val deviceOnlyEnabled = nanoReady || isDeviceOnly

    Text(
        text = "Privacy & Firebase AI Routing",
        style = MaterialTheme.typography.headlineSmall,
        color = trust.primaryInk,
    )
    Text(
        text = "Choose how VaultLens routes AI queries. Protected Vault notes always stay strictly on-device with zero cloud egress.",
        style = MaterialTheme.typography.bodyMedium,
        color = trust.mutedMetadata,
    )

    RoutingOptionCard(
        title = "Hybrid Online — Auto (Recommended)",
        subtitle = "Local RAG for protected notes + Gemini Cloud via Firebase AI Logic for allowed notes.",
        badgeLabel = "Hybrid · Policy Brokered",
        selected = !isDeviceOnly,
        enabled = true,
        accentFg = trust.approvedCloudSky,
        accentBg = trust.approvedCloudContainer,
        accentBorder = trust.approvedCloudBorder,
        testTag = "setup_wizard_mode_hybrid_online",
        onClick = { onToggleDeviceOnly(false) },
    )

    RoutingOptionCard(
        title = "Device Only Shield",
        subtitle = if (!nanoReady) {
            "Unavailable — Gemini Nano 4 is not supported on this device (automatically routes to Cloud)"
        } else {
            "Strict local RAG and on-device inference only. Zero cloud network calls."
        },
        badgeLabel = if (nanoReady) "Strict Local · Zero Cloud" else "Nano 4 Unavailable",
        selected = isDeviceOnly,
        enabled = deviceOnlyEnabled,
        accentFg = if (deviceOnlyEnabled) trust.deviceOnlyAmber else trust.mutedMetadata,
        accentBg = if (deviceOnlyEnabled) trust.deviceOnlyContainer else trust.surfaceContainerLow,
        accentBorder = if (deviceOnlyEnabled) trust.deviceOnlyBorder else trust.outlineSubtle,
        testTag = "setup_wizard_mode_device_only",
        onClick = {
            if (deviceOnlyEnabled) {
                onToggleDeviceOnly(true)
            }
        },
    )
}

@Composable
private fun RoutingOptionCard(
    title: String,
    subtitle: String,
    badgeLabel: String,
    selected: Boolean,
    accentFg: Color,
    accentBg: Color,
    accentBorder: Color,
    testTag: String,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    val trust = LocalTrustColors.current
    Card(
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.cardColors(
            containerColor = when {
                selected -> accentBg
                !enabled -> trust.surfaceContainerLow
                else -> trust.surfaceContainer
            },
        ),
        border = BorderStroke(
            width = if (selected) 2.dp else 1.dp,
            color = if (selected) accentBorder else trust.outlineSubtle,
        ),
        modifier = Modifier
            .fillMaxWidth()
            .selectable(
                selected = selected,
                enabled = enabled,
                onClick = onClick,
                role = Role.RadioButton,
            )
            .testTag(testTag),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(14.dp),
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.Top,
        ) {
            RadioButton(
                selected = selected,
                enabled = enabled,
                onClick = null,
            )
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    color = if (enabled) trust.primaryInk else trust.mutedMetadata,
                )
                Surface(
                    shape = MaterialTheme.shapes.extraSmall,
                    color = accentBg,
                    border = BorderStroke(1.dp, accentBorder),
                ) {
                    Text(
                        text = badgeLabel,
                        style = MaterialTheme.typography.labelSmall,
                        color = accentFg,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                    )
                }
                Text(
                    text = subtitle,
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.mutedMetadata,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ProtectedVaultStepContent(
    isVaultInitialized: Boolean,
    isVaultUnlocked: Boolean,
    vaultSetupMessage: String?,
    onSetupVaultPassphrase: (String) -> Unit,
    onSkipForLater: () -> Unit,
) {
    val trust = LocalTrustColors.current
    // Stored only in transient composition memory (never Bundle-saved to disk).
    var passphrase by remember { mutableStateOf("") }
    var showPassphrase by remember { mutableStateOf(false) }

    LaunchedEffect(isVaultInitialized) {
        if (isVaultInitialized) {
            passphrase = ""
            showPassphrase = false
        }
    }

    Text(
        text = "Protected Vault (Optional)",
        style = MaterialTheme.typography.headlineSmall,
        color = trust.primaryInk,
    )
    Text(
        text = "Create a dedicated passphrase to encrypt sensitive Vault records locally with AES-256-GCM. Protected Vault records never leave this device.",
        style = MaterialTheme.typography.bodyMedium,
        color = trust.mutedMetadata,
    )

    vaultSetupMessage?.takeIf { it.isNotBlank() }?.let { message ->
        Card(
            shape = MaterialTheme.shapes.small,
            colors = CardDefaults.cardColors(containerColor = trust.onDeviceContainer),
            border = BorderStroke(1.dp, trust.onDeviceBorder),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Text(
                text = message,
                style = MaterialTheme.typography.labelMedium,
                color = trust.onDeviceTeal,
                modifier = Modifier
                    .padding(horizontal = 12.dp, vertical = 8.dp)
                    .semantics { liveRegion = LiveRegionMode.Polite }
                    .testTag("setup_wizard_vault_message"),
            )
        }
    }

    if (isVaultInitialized) {
        Card(
            shape = MaterialTheme.shapes.medium,
            colors = CardDefaults.cardColors(containerColor = trust.onDeviceContainer),
            border = BorderStroke(1.dp, trust.onDeviceBorder),
            modifier = Modifier
                .fillMaxWidth()
                .testTag("setup_wizard_vault_ready_badge"),
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Surface(
                    shape = MaterialTheme.shapes.extraSmall,
                    color = trust.surfaceContainer,
                    border = BorderStroke(1.dp, trust.onDeviceBorder),
                ) {
                    Text(
                        text = "Vault Ready",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.onDeviceTeal,
                        modifier = Modifier
                            .padding(horizontal = 10.dp, vertical = 4.dp)
                            .semantics { liveRegion = LiveRegionMode.Polite },
                    )
                }
                Text(
                    text = if (isVaultUnlocked) {
                        "Your Protected Vault is initialized and unlocked for this session."
                    } else {
                        "Your Protected Vault is initialized and sealed."
                    },
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.primaryInk,
                )
            }
        }
    } else {
        Card(
            shape = MaterialTheme.shapes.medium,
            colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
            border = BorderStroke(1.dp, trust.outlineSubtle),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                OutlinedTextField(
                    value = passphrase,
                    onValueChange = { passphrase = it },
                    label = { Text("Vault passphrase") },
                    placeholder = { Text("Enter a strong passphrase") },
                    singleLine = true,
                    visualTransformation = if (showPassphrase) {
                        VisualTransformation.None
                    } else {
                        PasswordVisualTransformation()
                    },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                    trailingIcon = {
                        TextButton(
                            onClick = { showPassphrase = !showPassphrase },
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                        ) {
                            Text(if (showPassphrase) "Hide" else "Show")
                        }
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("setup_wizard_vault_passphrase_input"),
                )

                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Button(
                        onClick = { onSetupVaultPassphrase(passphrase) },
                        enabled = passphrase.isNotBlank(),
                        colors = ButtonDefaults.buttonColors(containerColor = trust.onDeviceTeal),
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("setup_wizard_init_vault_btn"),
                    ) {
                        Text("Initialize Vault", color = trust.responseSurface)
                    }

                    OutlinedButton(
                        onClick = onSkipForLater,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("setup_wizard_skip_vault_btn"),
                    ) {
                        Text("Skip for later")
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun OnDeviceAiAndSyncStepContent(
    isDeviceOnly: Boolean,
    nanoStatusLabel: String,
    nanoCanDownload: Boolean,
    signedInEmail: String?,
    isSyncEnabled: Boolean,
    isSyncAvailable: Boolean,
    onDownloadNano: () -> Unit,
    onSignInGoogle: () -> Unit,
    onToggleSync: (Boolean) -> Unit,
    onCompleteSetup: () -> Unit,
) {
    val trust = LocalTrustColors.current

    Text(
        text = "On-Device AI & Google Sync",
        style = MaterialTheme.typography.headlineSmall,
        color = trust.primaryInk,
    )
    Text(
        text = "Verify local Gemini Nano 4 status and optionally sign in with Google for end-to-end encrypted cloud sync.",
        style = MaterialTheme.typography.bodyMedium,
        color = trust.mutedMetadata,
    )

    // Gemini Nano 4 Card
    Card(
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = "Gemini Nano 4",
                    style = MaterialTheme.typography.titleMedium,
                    color = trust.primaryInk,
                )
                Surface(
                    shape = MaterialTheme.shapes.extraSmall,
                    color = trust.onDeviceContainer,
                    border = BorderStroke(1.dp, trust.onDeviceBorder),
                ) {
                    Text(
                        text = nanoStatusLabel,
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.onDeviceTeal,
                        modifier = Modifier
                            .padding(horizontal = 8.dp, vertical = 4.dp)
                            .semantics { liveRegion = LiveRegionMode.Polite }
                            .testTag("setup_wizard_nano_status"),
                    )
                }
            }

            Text(
                text = "Runs private local inference via Android AICore without sending note contents off-device.",
                style = MaterialTheme.typography.bodyMedium,
                color = trust.mutedMetadata,
            )

            if (nanoCanDownload) {
                OutlinedButton(
                    onClick = onDownloadNano,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("setup_wizard_download_nano_btn"),
                ) {
                    Text("Download Nano 4")
                }
            }
        }
    }

    // Google Account & Encrypted Cloud Sync Card
    Card(
        shape = MaterialTheme.shapes.medium,
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = "Google Account & Encrypted Sync (Optional)",
                style = MaterialTheme.typography.titleMedium,
                color = trust.primaryInk,
            )
            Text(
                text = if (isSyncAvailable) {
                    "Syncs AES-256-GCM ciphertext envelopes across your devices. Plaintext keys remain local."
                } else {
                    "Encrypted sync can be enabled once Firebase sync is configured on this build."
                },
                style = MaterialTheme.typography.bodyMedium,
                color = trust.mutedMetadata,
            )

            if (signedInEmail == null) {
                OutlinedButton(
                    onClick = onSignInGoogle,
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("setup_wizard_google_sign_in_btn"),
                ) {
                    Text("Sign in with Google")
                }
            } else {
                Surface(
                    shape = MaterialTheme.shapes.extraSmall,
                    color = trust.approvedCloudContainer,
                    border = BorderStroke(1.dp, trust.approvedCloudBorder),
                    modifier = Modifier.testTag("setup_wizard_signed_in_badge"),
                ) {
                    Text(
                        text = "Signed in: $signedInEmail",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.approvedCloudSky,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }

                if (!isDeviceOnly) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .padding(end = 8.dp),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Text(
                                text = "Enable Encrypted Cloud Sync",
                                style = MaterialTheme.typography.bodyLarge,
                                color = trust.primaryInk,
                            )
                            Text(
                                text = "Uploads client-side encrypted ciphertext only.",
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.mutedMetadata,
                            )
                        }
                        Switch(
                            checked = isSyncEnabled,
                            onCheckedChange = onToggleSync,
                            modifier = Modifier
                                .semantics { contentDescription = "Enable Encrypted Cloud Sync" }
                                .testTag("setup_wizard_sync_switch"),
                        )
                    }
                } else {
                    Text(
                        text = "Device Only Shield is active — switch to Hybrid Online in Step 1 or Settings to enable cloud sync.",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.deviceOnlyAmber,
                    )
                }
            }
        }
    }

    Button(
        onClick = onCompleteSetup,
        colors = ButtonDefaults.buttonColors(containerColor = trust.onDeviceTeal),
        modifier = Modifier
            .fillMaxWidth()
            .sizeIn(minHeight = 48.dp)
            .testTag("setup_wizard_start_btn"),
    ) {
        Text("Start Using VaultLens", color = trust.responseSurface)
    }
}
