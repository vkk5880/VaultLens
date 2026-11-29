package com.vaultlens.core.ui.vault

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import com.vaultlens.core.ui.knowledge.KnowledgeBrowserScreen
import com.vaultlens.core.ui.knowledge.KnowledgeBrowserUiState
import com.vaultlens.core.ui.knowledge.KnowledgeFilterUi
import com.vaultlens.core.ui.knowledge.KnowledgeSourceUi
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
class VaultAndKnowledgeUiTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `Locked Vault hides packages until passphrase unlock and enforces Lock Now`() {
        var unlocked by mutableStateOf(false)
        var capturedPassphrase = ""

        composeRule.setContent {
            VaultLensTheme {
                VaultScreen(
                    state = VaultUiState(
                        isUnlocked = unlocked,
                        unlockAttemptsRemaining = 5,
                        lockReason = if (unlocked) null else "Locked on screen off",
                        timeoutLabel = "Auto-lock in 5m",
                        isBusy = false,
                        errorMessage = null,
                        packages = if (unlocked) {
                            listOf(VaultPackageSummaryUi("p1", "Tax Vault", "VAULT", 3, 2))
                        } else {
                            emptyList()
                        },
                    ),
                    onUnlockWithPassphrase = { pw ->
                        capturedPassphrase = pw
                        unlocked = true
                    },
                    onUnlockWithBiometric = {},
                    onLockNow = { unlocked = false },
                    onExportPackage = {},
                    onImportPackage = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("vault_passphrase_input").performTextReplacement("correct-horse-battery")
        composeRule.onNodeWithTag("vault_unlock_btn").performClick()
        composeRule.waitForIdle()

        assertEquals("correct-horse-battery", capturedPassphrase)
        composeRule.onNodeWithText("Tax Vault").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_secure_flag_badge").assertIsDisplayed()

        composeRule.onNodeWithTag("vault_lock_now_btn").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("vault_unlock_btn").assertIsDisplayed()
    }

    @Test
    fun `first-time Vault setup requires matching passphrase confirmation before submit`() {
        var createdPassphrase = ""

        composeRule.setContent {
            VaultLensTheme {
                VaultScreen(
                    state = VaultUiState(
                        isUnlocked = false,
                        unlockAttemptsRemaining = 5,
                        lockReason = null,
                        timeoutLabel = "Auto-lock in 5m",
                        isBusy = false,
                        errorMessage = null,
                        isVaultInitialized = false,
                    ),
                    onUnlockWithPassphrase = { createdPassphrase = it },
                    onUnlockWithBiometric = {},
                    onLockNow = {},
                    onExportPackage = {},
                    onImportPackage = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Set Up Vault Passphrase").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_passphrase_input").performTextReplacement("vault-pass-123")
        composeRule.onNodeWithTag("vault_confirm_passphrase_input").performTextReplacement("vault-pass-999")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("vault_passphrase_mismatch_error").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_unlock_btn").assertIsNotEnabled()

        composeRule.onNodeWithTag("vault_confirm_passphrase_input").performTextReplacement("vault-pass-123")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("vault_unlock_btn").assertIsEnabled().performClick()
        assertEquals("vault-pass-123", createdPassphrase)
    }

    @Test
    fun `unlocked Vault creates secrets, opens notes and packages, and confirms deletion`() {
        var createdSecret: Pair<String, String>? = null
        var createdVaultNote = false
        var openedPackageId: String? = null
        var deletedItemId: String? = null

        composeRule.setContent {
            VaultLensTheme {
                VaultScreen(
                    state = VaultUiState(
                        isUnlocked = true,
                        unlockAttemptsRemaining = 5,
                        lockReason = null,
                        timeoutLabel = "Auto-lock in 5m",
                        isBusy = false,
                        errorMessage = null,
                        packages = listOf(VaultPackageSummaryUi("pkg-1", "Estate Docs", "VAULT", 2, 1)),
                    ),
                    onUnlockWithPassphrase = {},
                    onUnlockWithBiometric = {},
                    onLockNow = {},
                    onExportPackage = {},
                    onImportPackage = {},
                    onCreateSecret = { label, value -> createdSecret = label to value },
                    onCreateVaultNote = { createdVaultNote = true },
                    onOpenVaultPackage = { openedPackageId = it },
                    onDeleteVaultItem = { deletedItemId = it },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("vault_add_secret_btn").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("vault_create_secret_dialog").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_secret_label_input").performTextReplacement("SSH Passphrase")
        composeRule.onNodeWithTag("vault_secret_value_input").performTextReplacement("s3cr3t-v4ult")
        composeRule.onNodeWithTag("vault_save_secret_btn").performClick()
        composeRule.waitForIdle()
        assertEquals("SSH Passphrase" to "s3cr3t-v4ult", createdSecret)

        composeRule.onNodeWithTag("vault_new_note_btn").performClick()
        assertTrue(createdVaultNote)

        composeRule.onNodeWithTag("vault_open_package_pkg-1").performClick()
        assertEquals("pkg-1", openedPackageId)

        composeRule.onNodeWithTag("vault_delete_package_pkg-1").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("vault_delete_confirm_dialog").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_confirm_delete_btn").performClick()
        composeRule.waitForIdle()
        assertEquals("pkg-1", deletedItemId)
    }

    @Test
    fun `KnowledgeBrowserScreen shows Never-Egress badge, seals locked Vault preview, and opens SourceViewerSheet`() {
        val neverSource = KnowledgeSourceUi(
            sourceId = "s_never",
            title = "Secret Keys Notes",
            sourceKind = "NOTE",
            tierLabel = "NORMAL",
            sensitivity = "NEVER",
            sizeLabel = "2 KB",
            updatedLabel = "Now",
            isVault = false,
            isLocked = false,
            canDelete = true,
            canMoveToVault = true,
            rawContentPreview = "Never share this with cloud",
            metadataRows = listOf("Policy" to "NEVER"),
        )
        val vaultSource = KnowledgeSourceUi(
            sourceId = "s_vault",
            title = "Bank Statement 2026",
            sourceKind = "PDF",
            tierLabel = "VAULT",
            sensitivity = "VAULT",
            sizeLabel = "1.2 MB",
            updatedLabel = "Yesterday",
            isVault = true,
            isLocked = true,
            canDelete = false,
            canMoveToVault = false,
            rawContentPreview = "Should stay hidden while locked",
            metadataRows = emptyList(),
        )
        var selected by mutableStateOf<KnowledgeSourceUi?>(null)
        var movedId: String? = null

        composeRule.setContent {
            VaultLensTheme {
                KnowledgeBrowserScreen(
                    state = KnowledgeBrowserUiState(
                        query = "",
                        activeFilter = KnowledgeFilterUi.ALL,
                        sources = listOf(neverSource, vaultSource),
                        isVaultUnlocked = false,
                        selectedSource = selected,
                    ),
                    onQueryChange = {},
                    onFilterChange = {},
                    onImportFile = {},
                    onImportCsv = {},
                    onSelectSource = { selected = it },
                    onDismissViewer = { selected = null },
                    onMoveToVault = { movedId = it },
                    onDeleteSource = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Never Egress").assertIsDisplayed()
        composeRule.onNodeWithText("Sealed inside locked Vault", substring = true).assertIsDisplayed()
        composeRule.onNodeWithTag("move_to_vault_s_never").performClick()
        assertEquals("s_never", movedId)

        composeRule.onNodeWithTag("inspect_source_s_never").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("source_viewer_sheet").assertIsDisplayed()
        assertTrue(selected?.sourceId == "s_never")
    }

    @Test
    fun `VaultScreen hides sealed prompt before status finishes loading and KnowledgeBrowserScreen shows transition stepper`() {
        composeRule.setContent {
            VaultLensTheme {
                androidx.compose.foundation.layout.Column {
                    VaultScreen(
                        state = VaultUiState(
                            isUnlocked = false,
                            unlockAttemptsRemaining = 5,
                            lockReason = null,
                            timeoutLabel = "Auto-lock in 5m",
                            isBusy = false,
                            errorMessage = null,
                            isVaultStatusLoaded = false,
                        ),
                        onUnlockWithPassphrase = {},
                        onUnlockWithBiometric = {},
                        onLockNow = {},
                        onExportPackage = {},
                        onImportPackage = {},
                    )
                    KnowledgeBrowserScreen(
                        state = KnowledgeBrowserUiState(
                            activeTransitionStep = VaultTransitionStepUi.STAGED,
                            transitionLabel = "Moving Tax Note to Vault",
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
        composeRule.onNodeWithTag("vault_status_loading_card").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_passphrase_input").assertDoesNotExist()
        composeRule.onNodeWithTag("vault_transition_stepper").assertIsDisplayed()
        composeRule.onNodeWithText("Moving Tax Note to Vault").assertIsDisplayed()
    }
}
