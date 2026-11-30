package com.vaultlens.core.ui.settings

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsNotFocused
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import com.vaultlens.core.ui.editor.MarkdownNoteEditorScreen
import com.vaultlens.core.ui.editor.NoteEditorUiState
import com.vaultlens.core.ui.knowledge.KnowledgeBrowserScreen
import com.vaultlens.core.ui.knowledge.KnowledgeBrowserUiState
import com.vaultlens.core.ui.knowledge.KnowledgeSourceUi
import com.vaultlens.core.ui.theme.AppearanceMode
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w360dp-h800dp")
class AppearanceAndActionHonestyTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `appearance segmented control and reduced motion switch emit intents and reflect committed state`() {
        var appearanceMode by mutableStateOf(AppearanceMode.SYSTEM)
        var reducedMotion by mutableStateOf(false)

        composeRule.setContent {
            VaultLensTheme(appearanceMode = appearanceMode, reducedMotion = reducedMotion) {
                SettingsScreen(
                    state = SettingsUiState(
                        isDeviceOnly = true,
                        nanoStatusLabel = "Ready Offline",
                        vaultTimeoutMinutes = 5,
                        isSyncAvailable = false,
                        isSyncEnabled = false,
                        speechGateEnabled = false,
                        groundingGateEnabled = false,
                        liveGateEnabled = false,
                        privacyAuditSummary = "STRICT_READY — Zero cloud egress",
                        appearanceMode = appearanceMode,
                        reducedMotion = reducedMotion,
                    ),
                    onToggleDeviceOnly = {},
                    onSelectVaultTimeout = {},
                    onToggleSync = {},
                    onOpenInspector = {},
                    onExportBackup = {},
                    onConfirmDeleteAll = {},
                    onSelectAppearanceMode = { appearanceMode = it },
                    onToggleReducedMotion = { reducedMotion = it },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("settings_appearance_system").performScrollTo().assertIsSelected()
        composeRule.onNodeWithTag("settings_appearance_light").performScrollTo().performClick()
        composeRule.waitForIdle()
        assertEquals(AppearanceMode.LIGHT, appearanceMode)
        composeRule.onNodeWithTag("settings_appearance_light").assertIsSelected()

        composeRule.onNodeWithTag("settings_appearance_dark").performScrollTo().performClick()
        composeRule.waitForIdle()
        assertEquals(AppearanceMode.DARK, appearanceMode)
        composeRule.onNodeWithTag("settings_appearance_dark").assertIsSelected()

        composeRule.onNodeWithTag("settings_reduced_motion_switch").performScrollTo().assertIsOff().performClick()
        composeRule.waitForIdle()
        assertTrue(reducedMotion)
        composeRule.onNodeWithTag("settings_reduced_motion_switch").assertIsOn()
    }

    @Test
    fun `export backup invokes backup callback without opening sync hub and timeout updates state`() {
        var backupInvoked = false
        var syncHubOpened = false
        var timeoutMinutes by mutableStateOf(5)

        composeRule.setContent {
            VaultLensTheme {
                SettingsScreen(
                    state = SettingsUiState(
                        isDeviceOnly = true,
                        nanoStatusLabel = "Ready Offline",
                        vaultTimeoutMinutes = timeoutMinutes,
                        isSyncAvailable = false,
                        isSyncEnabled = false,
                        speechGateEnabled = false,
                        groundingGateEnabled = false,
                        liveGateEnabled = false,
                        privacyAuditSummary = "STRICT_READY — Zero cloud egress",
                    ),
                    onToggleDeviceOnly = {},
                    onSelectVaultTimeout = { timeoutMinutes = it },
                    onToggleSync = {},
                    onOpenInspector = {},
                    onExportBackup = { backupInvoked = true },
                    onConfirmDeleteAll = {},
                    onOpenSyncHub = { syncHubOpened = true },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("settings_timeout_15m").performScrollTo().performClick()
        composeRule.waitForIdle()
        assertEquals(15, timeoutMinutes)
        composeRule.onNodeWithTag("settings_timeout_15m").assertIsSelected()

        composeRule.onNodeWithTag("settings_timeout_1m").performScrollTo().performClick()
        composeRule.waitForIdle()
        assertEquals(1, timeoutMinutes)
        composeRule.onNodeWithTag("settings_timeout_1m").assertIsSelected()

        composeRule.onNodeWithTag("settings_export_backup_btn").performScrollTo().performClick()
        composeRule.waitForIdle()
        assertTrue(backupInvoked)
        assertFalse(syncHubOpened)
    }

    @Test
    fun `gated sync speech and biometric controls render disabled with clean explanation text and no internal codes`() {
        var openSyncHubClicked = false
        composeRule.setContent {
            VaultLensTheme {
                SettingsScreen(
                    state = SettingsUiState(
                        isDeviceOnly = true,
                        nanoStatusLabel = "Downloadable",
                        vaultTimeoutMinutes = 5,
                        isSyncAvailable = false,
                        isSyncEnabled = false,
                        speechGateEnabled = false,
                        groundingGateEnabled = false,
                        liveGateEnabled = false,
                        privacyAuditSummary = "STRICT_READY — Zero cloud egress",
                        biometricAvailable = false,
                    ),
                    onToggleDeviceOnly = {},
                    onSelectVaultTimeout = {},
                    onToggleSync = {},
                    onOpenInspector = {},
                    onExportBackup = {},
                    onConfirmDeleteAll = {},
                    onOpenSyncHub = { openSyncHubClicked = true },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("settings_sync_switch").performScrollTo().assertIsNotEnabled()
        composeRule.onNodeWithText("Sync unavailable until Firebase is configured", substring = true)
            .performScrollTo()
            .assertIsDisplayed()

        composeRule.onNodeWithTag("settings_open_sync_hub_btn").performScrollTo().performClick()
        assertTrue(openSyncHubClicked)
        composeRule.onNodeWithText("Open Sync Hub").assertIsDisplayed()

        composeRule.onNodeWithTag("settings_speech_switch").performScrollTo().assertIsNotEnabled()
        composeRule.onNodeWithText("Offline voice dictation unavailable", substring = true)
            .performScrollTo()
            .assertIsDisplayed()

        composeRule.onNodeWithTag("settings_biometric_switch").performScrollTo().assertIsNotEnabled()
        composeRule.onNodeWithText("Requires enrolled device biometrics", substring = true)
            .performScrollTo()
            .assertIsDisplayed()

        listOf("A09.02", "A09.03", "A08.01", "A08.02", "(P1)").forEach { jargon ->
            assertEquals(0, composeRule.onAllNodesWithText(jargon, substring = true).fetchSemanticsNodes().size)
        }
    }

    @Test
    fun `enrolled biometric switch toggles when biometricAvailable is true`() {
        var biometricEnabled by mutableStateOf(false)
        composeRule.setContent {
            VaultLensTheme {
                SettingsScreen(
                    state = SettingsUiState(
                        isDeviceOnly = true,
                        nanoStatusLabel = "Ready Offline",
                        vaultTimeoutMinutes = 5,
                        isSyncAvailable = false,
                        isSyncEnabled = false,
                        speechGateEnabled = false,
                        groundingGateEnabled = false,
                        liveGateEnabled = false,
                        privacyAuditSummary = "Zero cloud egress",
                        biometricAvailable = true,
                        isBiometricEnabled = biometricEnabled,
                    ),
                    onToggleDeviceOnly = {},
                    onSelectVaultTimeout = {},
                    onToggleSync = {},
                    onOpenInspector = {},
                    onExportBackup = {},
                    onConfirmDeleteAll = {},
                    onToggleBiometric = { biometricEnabled = it },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("settings_biometric_switch").performScrollTo().assertIsEnabled().assertIsOff().performClick()
        composeRule.waitForIdle()
        assertTrue(biometricEnabled)
        composeRule.onNodeWithTag("settings_biometric_switch").assertIsOn()
    }

    @Test
    fun `settings cards remain readable without clipped labels at 2_0x fontScale`() {
        composeRule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(density = 2f, fontScale = 2.0f)) {
                VaultLensTheme {
                    SettingsScreen(
                        state = SettingsUiState(
                            isDeviceOnly = true,
                            nanoStatusLabel = "Ready Offline",
                            vaultTimeoutMinutes = 5,
                            isSyncAvailable = false,
                            isSyncEnabled = false,
                            speechGateEnabled = false,
                            groundingGateEnabled = false,
                            liveGateEnabled = false,
                            privacyAuditSummary = "STRICT_READY — Zero cloud egress",
                        ),
                        onToggleDeviceOnly = {},
                        onSelectVaultTimeout = {},
                        onToggleSync = {},
                        onOpenInspector = {},
                        onExportBackup = {},
                        onConfirmDeleteAll = {},
                    )
                }
            }
        }

        composeRule.waitForIdle()
        listOf(
            "Privacy & Security",
            "On-Device AI & Capabilities",
            "Appearance & Motion",
            "Vault Auto-Lock",
            "Storage & Local Backup",
            "Encrypted Cloud Sync",
            "System",
            "Light",
            "Dark",
            "Reduced Motion",
            "1m",
            "5m",
            "15m",
            "Export Package",
            "Delete All Local Data",
        ).forEach { label ->
            composeRule.onNodeWithText(label, substring = false).performScrollTo().assertIsDisplayed()
        }
        composeRule.onNodeWithTag("settings_device_only_switch").performScrollTo().assertIsEnabled()
    }

    @Test
    fun `online signed-out sync shows syncGateReason instead of Ready to sync encrypted changes`() {
        composeRule.setContent {
            VaultLensTheme {
                SettingsScreen(
                    state = SettingsUiState(
                        isDeviceOnly = false,
                        nanoStatusLabel = "Ready Offline",
                        vaultTimeoutMinutes = 5,
                        isSyncAvailable = true,
                        isSyncEnabled = false,
                        isSyncReadyToToggle = false,
                        syncGateReason = "Sign in with Google in Sync Hub to sync",
                        speechGateEnabled = false,
                        groundingGateEnabled = false,
                        liveGateEnabled = false,
                        privacyAuditSummary = "Approval gated",
                    ),
                    onToggleDeviceOnly = {},
                    onSelectVaultTimeout = {},
                    onToggleSync = {},
                    onOpenInspector = {},
                    onExportBackup = {},
                    onConfirmDeleteAll = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Sign in with Google in Sync Hub to sync")
            .performScrollTo()
            .assertIsDisplayed()
        composeRule.onNodeWithTag("settings_sync_switch").performScrollTo().assertIsNotEnabled()
        assertEquals(
            0,
            composeRule.onAllNodesWithText("Ready to sync encrypted changes", substring = true)
                .fetchSemanticsNodes().size,
        )
    }

    @Test
    fun `informational capability rows show clear ready and policy gate status pills without fake switches`() {
        var deviceOnly by mutableStateOf(true)
        composeRule.setContent {
            VaultLensTheme {
                SettingsScreen(
                    state = SettingsUiState(
                        isDeviceOnly = deviceOnly,
                        nanoStatusLabel = "Ready Offline",
                        vaultTimeoutMinutes = 5,
                        isSyncAvailable = false,
                        isSyncEnabled = false,
                        speechGateEnabled = true,
                        speechGateReason = "On-device voice dictation ready",
                        groundingGateEnabled = true,
                        groundingGateReason = "Paused while Device Only Shield is active",
                        liveGateEnabled = true,
                        liveGateReason = "Paused while Device Only Shield is active",
                        privacyAuditSummary = "STRICT_READY — Zero cloud egress",
                    ),
                    onToggleDeviceOnly = { deviceOnly = it },
                    onSelectVaultTimeout = {},
                    onToggleSync = {},
                    onOpenInspector = {},
                    onExportBackup = {},
                    onConfirmDeleteAll = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Available via Mic button in Chat").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Ready in Chat").performScrollTo().assertIsDisplayed()
        val speechNode = composeRule.onNodeWithTag("settings_speech_switch")
            .performScrollTo()
            .assertIsEnabled()
            .fetchSemanticsNode()
        assertFalse(SemanticsProperties.ToggleableState in speechNode.config)

        composeRule.onNodeWithTag("settings_grounding_switch").performScrollTo().assertIsNotEnabled()
        composeRule.onNodeWithText("Paused while Device Only Shield is active — zero cloud egress")
            .performScrollTo()
            .assertIsDisplayed()

        deviceOnly = false
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("settings_grounding_switch").performScrollTo().assertIsEnabled()
        composeRule.onNodeWithText("Per-query approval gate in Sanitize & Cloud mode")
            .performScrollTo()
            .assertIsDisplayed()
        composeRule.onNodeWithTag("settings_live_switch").performScrollTo().assertIsEnabled()
    }

    @Test
    fun `note editor collapses privacy toggles into summary bar and knowledge search avoids auto focus`() {
        var showEditor by mutableStateOf(true)
        var editorState by mutableStateOf(
            NoteEditorUiState(
                noteId = "n_compact",
                title = "Compact Note",
                bodyMarkdown = "Body content",
                isVaultTier = false,
                previewMode = false,
                dirty = false,
                wordCount = 2,
            ),
        )

        composeRule.setContent {
            VaultLensTheme {
                if (showEditor) {
                    MarkdownNoteEditorScreen(
                        state = editorState,
                        onTitleChange = {},
                        onBodyChange = {},
                        onTogglePreview = {},
                        onInsertSnippet = {},
                        onSave = {},
                        onBack = {},
                        onToggleAllowCloudAi = { editorState = editorState.copy(allowCloudAi = it) },
                        onToggleAllowEncryptedSync = { editorState = editorState.copy(allowEncryptedSync = it) },
                    )
                } else {
                    KnowledgeBrowserScreen(
                        state = KnowledgeBrowserUiState(
                            sources = listOf(
                                KnowledgeSourceUi(
                                    sourceId = "k_local",
                                    title = "Local Field Log",
                                    sourceKind = "NOTE",
                                    tierLabel = "NORMAL",
                                    sensitivity = "NEVER",
                                    sizeLabel = "2 KB",
                                    updatedLabel = "Today",
                                    isVault = false,
                                    isLocked = false,
                                    canDelete = true,
                                    canMoveToVault = true,
                                    rawContentPreview = "Strictly local note",
                                ),
                                KnowledgeSourceUi(
                                    sourceId = "k_cloud",
                                    title = "Public Travel Guide",
                                    sourceKind = "PDF",
                                    tierLabel = "NORMAL",
                                    sensitivity = "SANITIZE_AND_CLOUD",
                                    sizeLabel = "18 KB",
                                    updatedLabel = "Today",
                                    isVault = false,
                                    isLocked = false,
                                    canDelete = true,
                                    canMoveToVault = true,
                                    rawContentPreview = "Approved cloud guide",
                                ),
                            ),
                        ),
                        onQueryChange = {},
                        onFilterChange = {},
                        onImportFile = {},
                        onImportCsv = {},
                        onSelectSource = {},
                        onDismissViewer = {},
                        onMoveToVault = {},
                        onDeleteSource = {},
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("note_privacy_summary_toggle").assertIsDisplayed()
        composeRule.onNodeWithText("Cloud AI Allowed · Options ▾").assertIsDisplayed()
        composeRule.onNodeWithTag("editor_allow_cloud_ai_switch").assertDoesNotExist()
        composeRule.onNodeWithTag("editor_formatting_toolbar").assertIsDisplayed()

        composeRule.onNodeWithTag("note_privacy_summary_toggle").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("editor_allow_cloud_ai_switch").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Local AI Only · Options ▴").assertIsDisplayed()

        showEditor = false
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("knowledge_search_input").assertIsDisplayed().assertIsNotFocused()
        composeRule.onNodeWithText("Never Egress").assertIsDisplayed()
        composeRule.onNodeWithText("Cloud Eligible").assertIsDisplayed()
    }
}
