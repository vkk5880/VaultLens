package com.vaultlens.core.ui.sync

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h915dp")
class SyncHubUiTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `SyncHub disables sync when gate is closed, resolves conflicts as siblings, and accepts recovery key transfer`() {
        var resolvedChoice: ConflictResolutionChoice? = null
        var importedRecovery = false
        var recoveryOpen by mutableStateOf(false)
        var envelopeText by mutableStateOf("")
        var secretText by mutableStateOf("")

        composeRule.setContent {
            VaultLensTheme {
                SyncHubScreen(
                    state = SyncHubUiState(
                        signedInAccountEmail = "user@example.com",
                        syncGateReady = false,
                        isSyncEnabled = false,
                        isDeviceOnly = false,
                        pendingCount = 2,
                        uncertainCount = 1,
                        conflictCount = 1,
                        quarantinedCount = 0,
                        activeConflicts = listOf(
                            ConflictItemUi(
                                conflictId = "c1",
                                title = "Quarterly Plan",
                                localUpdatedLabel = "10:02",
                                remoteUpdatedLabel = "10:03",
                                localSnippet = "Local edits",
                                remoteSnippet = "Remote edits",
                            )
                        ),
                        recoverySheet = RecoveryTransferUiState(
                            isOpen = recoveryOpen,
                            exportedEnvelopeJson = null,
                            importedEnvelopeInput = envelopeText,
                            secretInput = secretText,
                        ),
                    ),
                    onSignInGoogle = {},
                    onSignOutGoogle = {},
                    onToggleSync = {},
                    onReconcilePending = {},
                    onOpenRecoveryTransfer = { recoveryOpen = true },
                    onRevokeSync = {},
                    onResolveConflict = { resolvedChoice = it },
                    onUpdateRecoveryEnvelopeInput = { envelopeText = it },
                    onUpdateRecoverySecretInput = { secretText = it },
                    onImportRecoveryKey = { importedRecovery = true },
                    onDismissRecoverySheet = { recoveryOpen = false },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sync_gate_disabled_banner").assertIsDisplayed()
        composeRule.onNodeWithTag("sync_hub_enable_switch").assertIsNotEnabled()
        composeRule.onNodeWithTag("conflict_keep_both_btn").performClick()
        assertEquals(ConflictAction.KEEP_BOTH_SIBLINGS, resolvedChoice?.action)

        composeRule.onNodeWithTag("sync_open_recovery_btn").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("recovery_envelope_input").performScrollTo().performTextReplacement("""{"v":1}""")
        composeRule.onNodeWithTag("recovery_secret_input").performScrollTo().performTextReplacement("shared-secret")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("recovery_import_btn").performScrollTo().performClick()
        assertTrue(importedRecovery)

        listOf("A09.03", "(P1)").forEach { jargon ->
            assertEquals(0, composeRule.onAllNodesWithText(jargon, substring = true).fetchSemanticsNodes().size)
        }
    }

    @Test
    fun `SyncHub supports back navigation, Sync Now, recovery key generation and copy, and revoke confirmation`() {
        var backPressed = false
        var syncNowPressed = false
        var generatedKey = false
        var copiedEnvelope: String? = null
        var revoked = false
        var exportedJson by mutableStateOf<String?>(null)

        composeRule.setContent {
            VaultLensTheme {
                SyncHubScreen(
                    state = SyncHubUiState(
                        signedInAccountEmail = "user@example.com",
                        syncGateReady = true,
                        isSyncEnabled = true,
                        isDeviceOnly = false,
                        pendingCount = 3,
                        uncertainCount = 0,
                        conflictCount = 0,
                        quarantinedCount = 0,
                        recoverySheet = RecoveryTransferUiState(
                            isOpen = true,
                            exportedEnvelopeJson = exportedJson,
                            importedEnvelopeInput = "",
                            secretInput = "",
                        ),
                    ),
                    onSignInGoogle = {},
                    onSignOutGoogle = {},
                    onToggleSync = {},
                    onReconcilePending = { syncNowPressed = true },
                    onOpenRecoveryTransfer = {},
                    onRevokeSync = { revoked = true },
                    onResolveConflict = {},
                    onUpdateRecoveryEnvelopeInput = {},
                    onUpdateRecoverySecretInput = {},
                    onImportRecoveryKey = {},
                    onDismissRecoverySheet = {},
                    onBack = { backPressed = true },
                    onGenerateRecoveryKey = {
                        generatedKey = true
                        exportedJson = """{"v":1,"keyId":"k1"}"""
                    },
                    onCopyExportedEnvelope = { copiedEnvelope = it },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sync_hub_back_btn").performClick()
        assertTrue(backPressed)

        composeRule.onNodeWithText("Sync Now").assertIsDisplayed()
        composeRule.onNodeWithTag("sync_reconcile_btn").assertIsEnabled().performClick()
        assertTrue(syncNowPressed)

        composeRule.onNodeWithTag("recovery_generate_btn").performScrollTo().performClick()
        composeRule.waitForIdle()
        assertTrue(generatedKey)
        composeRule.onNodeWithTag("recovery_exported_envelope").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("recovery_copy_btn").performScrollTo().performClick()
        assertEquals("""{"v":1,"keyId":"k1"}""", copiedEnvelope)

        composeRule.onNodeWithTag("sync_revoke_btn").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sync_revoke_confirm_dialog").assertIsDisplayed()
        composeRule.onNodeWithTag("sync_confirm_revoke_btn").performClick()
        composeRule.waitForIdle()
        assertTrue(revoked)
    }

    @Test
    fun `RecoveryTransferSheet avoids duplicate copied confirmation when statusMessage already reports copied`() {
        var statusMsg by mutableStateOf<String?>(null)
        composeRule.setContent {
            VaultLensTheme {
                Column(modifier = androidx.compose.ui.Modifier.verticalScroll(rememberScrollState())) {
                    RecoveryTransferSheet(
                        state = RecoveryTransferUiState(
                            isOpen = true,
                            exportedEnvelopeJson = """{"v":1,"keyId":"k1"}""",
                            importedEnvelopeInput = "",
                            secretInput = "",
                            statusMessage = statusMsg,
                        ),
                        onEnvelopeChange = {},
                        onSecretChange = {},
                        onImportKey = {},
                        onDismiss = {},
                        onCopyExportedEnvelope = {
                            statusMsg = "Copied recovery JSON to clipboard"
                        },
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("recovery_copy_btn").performScrollTo().performClick()
        composeRule.waitForIdle()
        assertEquals(
            1,
            composeRule.onAllNodesWithText("Copied recovery JSON to clipboard", substring = true)
                .fetchSemanticsNodes().size,
        )
        composeRule.onNodeWithTag("recovery_clipboard_warning").performScrollTo().assertIsDisplayed()
    }
}
