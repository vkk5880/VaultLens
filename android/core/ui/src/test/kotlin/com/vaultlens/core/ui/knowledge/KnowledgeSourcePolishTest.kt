package com.vaultlens.core.ui.knowledge

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Density
import com.vaultlens.core.contracts.Utf16Offsets
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w840dp-h900dp")
class KnowledgeSourcePolishTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `360dp opens SourceViewerSheet modally while 840dp renders list and detail side by side`() {
        val sampleSource = KnowledgeSourceUi(
            sourceId = "doc_1",
            title = "Q3 Field Budget",
            sourceKind = "PDF",
            tierLabel = "NORMAL",
            sensitivity = "APPROVED_CLOUD",
            sizeLabel = "420 KB",
            updatedLabel = "Today",
            isVault = false,
            isLocked = false,
            canDelete = true,
            canMoveToVault = true,
            rawContentPreview = "Travel allowance is USD 490.00 for Q3.",
        )
        var widthDp by mutableStateOf(840)
        var selected by mutableStateOf<KnowledgeSourceUi?>(sampleSource)

        composeRule.setContent {
            VaultLensTheme {
                KnowledgeBrowserScreen(
                    state = KnowledgeBrowserUiState(
                        sources = listOf(sampleSource),
                        selectedSource = selected,
                    ),
                    onQueryChange = {},
                    onFilterChange = {},
                    onImportFile = {},
                    onImportCsv = {},
                    onSelectSource = { selected = it },
                    onDismissViewer = { selected = null },
                    onMoveToVault = {},
                    onDeleteSource = {},
                    windowWidthDpOverride = widthDp,
                )
            }
        }

        composeRule.waitForIdle()
        // At 840dp: list and inline detail pane are visible simultaneously
        composeRule.onNodeWithTag("knowledge_list_pane").assertIsDisplayed()
        composeRule.onNodeWithTag("knowledge_detail_pane").assertIsDisplayed()
        composeRule.onNodeWithTag("source_viewer_sheet").assertIsDisplayed()
        composeRule.onNodeWithTag("knowledge_modal_viewer").assertDoesNotExist()

        // Switch to 360dp compact: detail renders inside modal sheet when selected
        widthDp = 360
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("knowledge_modal_viewer").assertIsDisplayed()
        composeRule.onNodeWithTag("source_viewer_sheet").assertIsDisplayed()
    }

    @Test
    fun `Delete requires AlertDialog confirmation before firing onDeleteSource`() {
        val sampleSource = KnowledgeSourceUi(
            sourceId = "doc_del",
            title = "Disposable Note",
            sourceKind = "NOTE",
            tierLabel = "NORMAL",
            sensitivity = "NEVER",
            sizeLabel = "1 KB",
            updatedLabel = "Now",
            isVault = false,
            isLocked = false,
            canDelete = true,
            canMoveToVault = false,
            rawContentPreview = "Local note body",
        )
        var deletedId: String? = null

        composeRule.setContent {
            VaultLensTheme {
                KnowledgeBrowserScreen(
                    state = KnowledgeBrowserUiState(
                        sources = listOf(sampleSource),
                    ),
                    onQueryChange = {},
                    onFilterChange = {},
                    onImportFile = {},
                    onImportCsv = {},
                    onSelectSource = {},
                    onDismissViewer = {},
                    onMoveToVault = {},
                    onDeleteSource = { deletedId = it },
                    windowWidthDpOverride = 360,
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("delete_source_doc_del").performClick()
        composeRule.waitForIdle()

        // Must NOT fire immediately before dialog confirmation
        assertNull(deletedId)
        composeRule.onNodeWithTag("delete_source_confirm_dialog").assertIsDisplayed()

        composeRule.onNodeWithTag("delete_source_confirm_btn").performClick()
        composeRule.waitForIdle()
        assertEquals("doc_del", deletedId)
    }

    @Test
    fun `valid Utf16Offsets highlights exact span while surrogate-splitting or out-of-range offsets degrade safely`() {
        val textWithEmoji = "Budget \uD83D\uDCB0 total is USD 55.00 today."
        // Valid span covering "USD 55.00" (index 19..28)
        val validStart = textWithEmoji.indexOf("USD 55.00").toLong()
        val validSpan = Utf16Offsets(validStart, validStart + "USD 55.00".length)
        // Surrogate-splitting span (index 8 splits the low surrogate of U+1F4B0 at 7..8)
        val surrogateSplitSpan = Utf16Offsets(8L, 14L)

        var span by mutableStateOf<Utf16Offsets?>(validSpan)

        composeRule.setContent {
            VaultLensTheme {
                SourceViewerSheet(
                    source = KnowledgeSourceUi(
                        sourceId = "doc_span",
                        title = "Receipt Span",
                        sourceKind = "PDF",
                        tierLabel = "NORMAL",
                        sensitivity = "APPROVED_CLOUD",
                        sizeLabel = "12 KB",
                        updatedLabel = "Now",
                        isVault = false,
                        isLocked = false,
                        canDelete = false,
                        canMoveToVault = false,
                        rawContentPreview = textWithEmoji,
                        highlightedSpan = span,
                    ),
                    isVaultUnlocked = false,
                    onDismiss = {},
                    onMoveToVault = {},
                    onDelete = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("source_viewer_highlighted_span").assertIsDisplayed()
        composeRule.onNodeWithText("USD 55.00", substring = true).assertIsDisplayed()

        // Surrogate-splitting offset must not crash and must show Span outdated badge
        span = surrogateSplitSpan
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("source_viewer_span_outdated_badge").assertIsDisplayed()

        // Out-of-range offset must not crash and must show Span outdated badge
        span = Utf16Offsets(10L, 999L)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("source_viewer_span_outdated_badge").assertIsDisplayed()
    }

    @Test
    fun `PDF page partial coverage badge and locked Vault filter banner render accurately at 2x fontScale`() {
        val pdfSource = KnowledgeSourceUi(
            sourceId = "pdf_100",
            title = "Annual Report",
            sourceKind = "PDF",
            tierLabel = "NORMAL",
            sensitivity = "NEVER",
            sizeLabel = "12 MB",
            updatedLabel = "Today",
            isVault = false,
            isLocked = false,
            canDelete = false,
            canMoveToVault = false,
            rawContentPreview = "Page 3 financial summary",
            currentPage = 3,
            totalPages = 120,
            partialIngestion = true,
        )
        val hiddenVaultSource = KnowledgeSourceUi(
            sourceId = "vault_hidden",
            title = "Top Secret Tax PDF",
            sourceKind = "PDF",
            tierLabel = "VAULT",
            sensitivity = "VAULT",
            sizeLabel = "400 KB",
            updatedLabel = "Yesterday",
            isVault = true,
            isLocked = true,
            canDelete = false,
            canMoveToVault = false,
            rawContentPreview = "Secret",
        )

        composeRule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(density = 1f, fontScale = 2.0f)) {
                VaultLensTheme {
                    KnowledgeBrowserScreen(
                        state = KnowledgeBrowserUiState(
                            activeFilter = KnowledgeFilterUi.VAULT,
                            sources = listOf(hiddenVaultSource),
                            isVaultUnlocked = false,
                            selectedSource = pdfSource,
                        ),
                        onQueryChange = {},
                        onFilterChange = {},
                        onImportFile = {},
                        onImportCsv = {},
                        onSelectSource = {},
                        onDismissViewer = {},
                        onMoveToVault = {},
                        onDeleteSource = {},
                        windowWidthDpOverride = 840,
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("knowledge_sealed_vault_banner").assertIsDisplayed()
        composeRule.onNodeWithText("Vault is sealed — Unlock Vault to browse encrypted records", substring = true)
            .assertIsDisplayed()
        composeRule.onNodeWithText("Top Secret Tax PDF").assertDoesNotExist()

        composeRule.onNodeWithTag("source_viewer_page_indicator").assertIsDisplayed()
        composeRule.onNodeWithText("Page 3 of 120").assertIsDisplayed()
        composeRule.onNodeWithTag("source_viewer_partial_banner").assertIsDisplayed()
        composeRule.onNodeWithText("Partial import: first 100 pages indexed", substring = true).assertIsDisplayed()
    }

    @Test
    fun `KnowledgeBrowserScreen renders cohesive New Note header and SourceViewerSheet triggers Edit Note and Ask AI`() {
        val noteSource = KnowledgeSourceUi(
            sourceId = "note_42",
            title = "Field Site Notes",
            sourceKind = "NOTE",
            tierLabel = "NORMAL",
            sensitivity = "SANITIZE_AND_CLOUD",
            sizeLabel = "2 KB",
            updatedLabel = "Today",
            isVault = false,
            isLocked = false,
            canDelete = true,
            canMoveToVault = true,
            rawContentPreview = "Site inspection passed all checks.",
        )
        val csvSource = KnowledgeSourceUi(
            sourceId = "csv_7",
            title = "Q4 Ledger",
            sourceKind = "CSV",
            tierLabel = "NORMAL",
            sensitivity = "SANITIZE_AND_CLOUD",
            sizeLabel = "18 KB",
            updatedLabel = "Today",
            isVault = false,
            isLocked = false,
            canDelete = true,
            canMoveToVault = true,
            rawContentPreview = "category,amount\nTravel,120",
        )

        var newNoteClicked = false
        var editedNoteId: String? = null
        var askedSourceId: String? = null
        var selected by mutableStateOf<KnowledgeSourceUi?>(noteSource)

        composeRule.setContent {
            VaultLensTheme {
                KnowledgeBrowserScreen(
                    state = KnowledgeBrowserUiState(
                        sources = listOf(noteSource, csvSource),
                        selectedSource = selected,
                    ),
                    onQueryChange = {},
                    onFilterChange = {},
                    onImportFile = {},
                    onImportCsv = {},
                    onSelectSource = { selected = it },
                    onDismissViewer = { selected = null },
                    onMoveToVault = {},
                    onDeleteSource = {},
                    windowWidthDpOverride = 840,
                    onNewNote = { newNoteClicked = true },
                    onEditNote = { editedNoteId = it },
                    onAskAboutSource = { askedSourceId = it.sourceId },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("knowledge_new_note_btn").assertIsDisplayed().performClick()
        assertTrue(newNoteClicked)

        // Note source exposes both Edit Note and Ask AI
        composeRule.onNodeWithTag("source_viewer_edit_note_btn").assertIsDisplayed().performClick()
        assertEquals("note_42", editedNoteId)

        composeRule.onNodeWithTag("source_viewer_ask_ai_btn").assertIsDisplayed().performClick()
        assertEquals("note_42", askedSourceId)

        // Non-note CSV source exposes Ask AI but hides Edit Note
        selected = csvSource
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("source_viewer_edit_note_btn").assertDoesNotExist()
        composeRule.onNodeWithTag("source_viewer_ask_ai_btn").assertIsDisplayed().performClick()
        assertEquals("csv_7", askedSourceId)
    }
}
