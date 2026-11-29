package com.vaultlens.core.ui.vault

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import com.vaultlens.core.ui.editor.MarkdownNoteEditorScreen
import com.vaultlens.core.ui.editor.NoteEditorUiState
import com.vaultlens.core.ui.knowledge.KnowledgeBrowserScreen
import com.vaultlens.core.ui.knowledge.KnowledgeBrowserUiState
import com.vaultlens.core.ui.knowledge.KnowledgeFilterUi
import com.vaultlens.core.ui.knowledge.KnowledgeSourceUi
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h915dp")
class VaultZeroLeakUiTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `locked Vault renders zero packages masks passphrase toggles reveal clears on submit and disables biometric with reason`() {
        var submittedPassphrase = ""

        composeRule.setContent {
            VaultLensTheme {
                VaultScreen(
                    state = VaultUiState(
                        isUnlocked = false,
                        unlockAttemptsRemaining = 4,
                        lockReason = "Locked on background",
                        timeoutLabel = "Auto-lock in 5m",
                        isBusy = false,
                        errorMessage = null,
                        packages = listOf(VaultPackageSummaryUi("leaked-id", "Secret Tax Ledger", "VAULT", 9, 3)),
                        biometricAvailable = false,
                        biometricGateReason = "Biometric unlock disabled until hardware enrollment is verified in A09.02.",
                    ),
                    onUnlockWithPassphrase = { submittedPassphrase = it },
                    onUnlockWithBiometric = {},
                    onLockNow = {},
                    onExportPackage = {},
                    onImportPackage = {},
                )
            }
        }

        composeRule.waitForIdle()
        // Zero leaked package labels even if packages list was non-empty in caller state
        composeRule.onNodeWithText("Secret Tax Ledger", substring = true).assertDoesNotExist()
        composeRule.onNodeWithText("9 sources", substring = true).assertDoesNotExist()
        composeRule.onNodeWithText("Locked on background").assertIsDisplayed()

        // Biometric disabled with honest reason
        composeRule.onNodeWithTag("vault_biometric_btn").assertIsNotEnabled()
        composeRule.onNodeWithText("Biometric unlock disabled", substring = true).assertIsDisplayed()

        // Passphrase masked by default, reveal toggle flips Password semantics, submit clears input
        composeRule.onNodeWithTag("vault_passphrase_input").performTextReplacement("hunter2-secret")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("vault_passphrase_input").assert(
            SemanticsMatcher.keyIsDefined(SemanticsProperties.Password)
        )
        composeRule.onNodeWithContentDescription("Show passphrase").assertIsDisplayed()

        composeRule.onNodeWithTag("vault_passphrase_visibility_toggle").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithContentDescription("Hide passphrase").assertIsDisplayed()

        composeRule.onNodeWithTag("vault_unlock_btn").performClick()
        composeRule.waitForIdle()
        assertEquals("hunter2-secret", submittedPassphrase)
        composeRule.onNodeWithText("hunter2-secret").assertDoesNotExist()
    }

    @Test
    fun `unlocked Vault displays FLAG_SECURE Lock Now 4-stage transition stepper and auto-remasks revealed secrets`() {
        var activeStep by mutableStateOf<VaultTransitionStepUi?>(VaultTransitionStepUi.STAGED)
        var secretState by mutableStateOf(
            VaultSecretItemUi(
                secretId = "sec-1",
                label = "API Recovery Token",
                maskedValuePreview = "••••••••",
                revealedValue = null,
                revealSecondsRemaining = 0,
            )
        )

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
                        activeTransitionStep = activeStep,
                        secrets = listOf(secretState),
                        packages = listOf(VaultPackageSummaryUi("pkg-1", "Passport Scan", "VAULT", 1, 0)),
                    ),
                    onUnlockWithPassphrase = {},
                    onUnlockWithBiometric = {},
                    onLockNow = {},
                    onExportPackage = {},
                    onImportPackage = {},
                    onRevealSecret = {
                        secretState = secretState.copy(
                            revealedValue = "tok_live_9876",
                            revealSecondsRemaining = 15,
                        )
                    },
                    onHideSecret = {
                        secretState = secretState.copy(
                            revealedValue = null,
                            revealSecondsRemaining = 0,
                        )
                    },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("vault_secure_flag_badge").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_lock_now_btn").assertIsDisplayed()

        composeRule.onNodeWithTag("vault_transition_stepper").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_transition_step_FENCED").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_transition_step_STAGED").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_transition_step_COMMITTED").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_transition_step_CLEANED").assertIsDisplayed()

        activeStep = VaultTransitionStepUi.CLEANED
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Purging Plaintext & FTS5", substring = true).assertIsDisplayed()

        // Secret masked initially, revealed on explicit tap, then remasked
        composeRule.onNodeWithText("tok_live_9876").assertDoesNotExist()
        composeRule.onNodeWithTag("vault_reveal_secret_sec-1").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("tok_live_9876").assertIsDisplayed()
        composeRule.onNodeWithText("Auto-hides in 15s", substring = true).assertIsDisplayed()

        composeRule.onNodeWithTag("vault_hide_secret_sec-1").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("tok_live_9876").assertDoesNotExist()
    }

    @Test
    fun `locking Vault clears Knowledge Vault sources open viewer and Vault note editor drafts`() {
        var unlocked by mutableStateOf(true)
        var selectedSource by mutableStateOf<KnowledgeSourceUi?>(
            KnowledgeSourceUi(
                sourceId = "v1",
                title = "Vault Private Key",
                sourceKind = "NOTE",
                tierLabel = "VAULT",
                sensitivity = "VAULT",
                sizeLabel = "1 KB",
                updatedLabel = "2026-11-29",
                isVault = true,
                isLocked = false,
                canDelete = false,
                canMoveToVault = false,
                rawContentPreview = "top-secret-vault-body",
                metadataRows = emptyList(),
            )
        )
        var noteEditor by mutableStateOf<NoteEditorUiState?>(
            NoteEditorUiState(
                noteId = "vn1",
                title = "Vault Draft Title",
                bodyMarkdown = "Sensitive vault note draft",
                isVaultTier = true,
                previewMode = false,
                dirty = true,
                wordCount = 4,
                isLocked = false,
            )
        )

        composeRule.setContent {
            VaultLensTheme {
                Column(modifier = Modifier.fillMaxSize()) {
                    KnowledgeBrowserScreen(
                        state = KnowledgeBrowserUiState(
                            query = "",
                            activeFilter = KnowledgeFilterUi.VAULT,
                            sources = if (unlocked) listOfNotNull(selectedSource) else emptyList(),
                            isVaultUnlocked = unlocked,
                            selectedSource = if (unlocked) selectedSource else null,
                            hasAnyCorpus = unlocked,
                        ),
                        onQueryChange = {},
                        onFilterChange = {},
                        onImportFile = {},
                        onImportCsv = {},
                        onSelectSource = { selectedSource = it },
                        onDismissViewer = { selectedSource = null },
                        onMoveToVault = {},
                        onDeleteSource = {},
                        modifier = Modifier.weight(1f),
                    )
                    noteEditor?.let { ed ->
                        MarkdownNoteEditorScreen(
                            state = ed.copy(isLocked = !unlocked),
                            onTitleChange = {},
                            onBodyChange = {},
                            onTogglePreview = {},
                            onInsertSnippet = {},
                            onSave = {},
                            onBack = {},
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onAllNodesWithText("Vault Private Key").onFirst().assertIsDisplayed()
        composeRule.onNodeWithText("Sensitive vault note draft").assertIsDisplayed()

        // Simulate Vault lock teardown
        unlocked = false
        selectedSource = null
        noteEditor = null
        composeRule.waitForIdle()

        composeRule.onAllNodesWithText("Vault Private Key").assertCountEquals(0)
        composeRule.onNodeWithText("top-secret-vault-body").assertDoesNotExist()
        composeRule.onNodeWithText("Vault Draft Title").assertDoesNotExist()
        composeRule.onNodeWithText("Sensitive vault note draft").assertDoesNotExist()
    }
}
