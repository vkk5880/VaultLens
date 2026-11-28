package com.vaultlens.core.ui.sync

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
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
        composeRule.onNodeWithTag("recovery_envelope_input").performTextReplacement("""{"v":1}""")
        composeRule.onNodeWithTag("recovery_secret_input").performTextReplacement("shared-secret")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("recovery_import_btn").performClick()
        assertTrue(importedRecovery)
    }
}
