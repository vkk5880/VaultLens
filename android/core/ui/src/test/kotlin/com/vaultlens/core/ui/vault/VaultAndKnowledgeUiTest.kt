package com.vaultlens.core.ui.vault

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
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
}
