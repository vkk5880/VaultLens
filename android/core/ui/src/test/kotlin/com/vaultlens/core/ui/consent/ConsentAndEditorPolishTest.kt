package com.vaultlens.core.ui.consent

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
import com.vaultlens.core.ui.editor.MarkdownNoteEditorScreen
import com.vaultlens.core.ui.editor.NoteEditorUiState
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w840dp-h900dp")
class ConsentAndEditorPolishTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `SanitizeConsentSheet hides local original initially, highlights diff on reveal, adapts 360dp vs 840dp, and enables Approve & Send to Gemini`() {
        var widthDp by mutableStateOf(840)
        var draft by mutableStateOf("Summarize budget [REDACTED_1]")
        var valid by mutableStateOf(true)
        var validationError by mutableStateOf<String?>(null)

        composeRule.setContent {
            VaultLensTheme {
                SanitizeConsentSheet(
                    state = SanitizeConsentUiState(
                        isOpen = true,
                        originalQuestion = "Summarize budget for secret-project-alpha",
                        sanitizedDraft = draft,
                        isPublicQuestionValid = valid,
                        validationError = validationError,
                        redactions = listOf(RedactionTokenUi("[REDACTED_1]", "PROJECT", "secret-project-alpha")),
                        canConfirmApprove = true,
                        targetModelLabel = "gemini-3-flash-preview",
                        attachmentCount = 0,
                    ),
                    onPublicQuestionChange = { updated ->
                        draft = updated
                        if (updated.contains("secret-project-alpha")) {
                            valid = false
                            validationError = "Sensitive token re-introduced"
                        } else {
                            valid = updated.isNotBlank()
                            validationError = null
                        }
                    },
                    onApproveAndSend = {},
                    onCancel = {},
                    windowWidthDpOverride = widthDp,
                )
            }
        }

        composeRule.waitForIdle()
        // 840dp uses side-by-side 2-column diff and explicit 1-tap Gemini CTA
        composeRule.onNodeWithTag("sanitize_diff_side_by_side").assertIsDisplayed()
        composeRule.onNodeWithTag("sanitize_diff_stacked").assertDoesNotExist()
        composeRule.onNodeWithTag("sanitize_redaction_summary_badge").assertIsDisplayed()
        composeRule.onNodeWithText("Approve & Send to Gemini").assertIsDisplayed()

        // Original local prompt is collapsed/hidden initially
        composeRule.onNodeWithText("secret-project-alpha", substring = true).assertDoesNotExist()
        composeRule.onNodeWithText("gemini-3-flash-preview", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("0 raw attachments", substring = true).assertIsDisplayed()
        composeRule.onNodeWithTag("sanitize_utf8_byte_counter").assertIsDisplayed()

        // Toggling reveal shows highlighted original local prompt
        composeRule.onNodeWithTag("sanitize_compare_toggle").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sanitize_original_highlighted_text").assertIsDisplayed()
        composeRule.onNodeWithText("secret-project-alpha", substring = true).assertIsDisplayed()

        // Switch to 360dp -> stacked layout
        widthDp = 360
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sanitize_diff_stacked").assertIsDisplayed()

        // Invalid edit disables Approve & Send to Gemini and announces error
        composeRule.onNodeWithTag("public_question_input")
            .performTextReplacement("Send secret-project-alpha")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("public_question_validation_error").assertIsDisplayed()
        composeRule.onNodeWithTag("approve_sanitize_send_btn").assertIsNotEnabled()
    }

    @Test
    fun `NanoSetupCard renders indeterminate progress, exact percent, DeviceOnly guidance, and sleek compact unsupported strip`() {
        var nanoState by mutableStateOf(
            NanoSetupUiState(
                status = NanoUiStatus.DOWNLOADING,
                downloadedBytes = 0L,
                totalBytes = 0L,
            ),
        )

        composeRule.setContent {
            VaultLensTheme {
                NanoSetupCard(
                    state = nanoState,
                    onDownload = {},
                    onRetry = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("nano_indeterminate_progress").assertIsDisplayed()
        composeRule.onNodeWithText("0% downloaded").assertDoesNotExist()

        nanoState = NanoSetupUiState(
            status = NanoUiStatus.DOWNLOADING,
            downloadedBytes = 500_000_000L,
            totalBytes = 1_000_000_000L,
        )
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("nano_determinate_progress").assertIsDisplayed()
        composeRule.onNodeWithText("50%", substring = true).assertIsDisplayed()

        nanoState = NanoSetupUiState(
            status = NanoUiStatus.DOWNLOADABLE,
            isDeviceOnly = true,
        )
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("nano_device_only_guidance").assertIsDisplayed()
        composeRule.onNodeWithTag("nano_download_btn").assertIsNotEnabled()

        // Unsupported device renders compact reassurance strip without raw enum jargon
        nanoState = NanoSetupUiState(
            status = NanoUiStatus.UNSUPPORTED,
        )
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("nano_setup_card").assertIsDisplayed()
        composeRule.onNodeWithTag("nano_compact_unsupported_row").assertIsDisplayed()
        composeRule.onNodeWithText("UNSUPPORTED").assertDoesNotExist()
    }

    @Test
    fun `MarkdownNoteEditorScreen prompts before discarding dirty draft, keeps draft on conflict, and hides content when locked`() {
        var backInvoked = false
        var insertedSnippet = ""
        var editorState by mutableStateOf(
            NoteEditorUiState(
                noteId = "n_polish",
                title = "Confidential Field Note",
                bodyMarkdown = "Draft body line",
                isVaultTier = true,
                previewMode = false,
                dirty = true,
                wordCount = 3,
                isLocked = false,
                conflictMessage = "Revision 4 exists on disk — review before overwriting.",
            ),
        )

        composeRule.setContent {
            VaultLensTheme {
                MarkdownNoteEditorScreen(
                    state = editorState,
                    onTitleChange = {},
                    onBodyChange = {},
                    onTogglePreview = {},
                    onInsertSnippet = { insertedSnippet = it },
                    onSave = {},
                    onBack = { backInvoked = true },
                )
            }
        }

        composeRule.waitForIdle()
        // Conflict banner visible while draft text remains preserved; Vault tier hides Normal privacy card
        composeRule.onNodeWithTag("editor_conflict_banner").assertIsDisplayed()
        composeRule.onNodeWithTag("editor_privacy_controls_card").assertDoesNotExist()
        composeRule.onNodeWithText("Draft body line").assertIsDisplayed()

        // Segmented Edit | Preview buttons and Quote snippet exist
        composeRule.onNodeWithTag("editor_mode_write_btn").assertIsDisplayed()
        composeRule.onNodeWithTag("editor_mode_preview_btn").assertIsDisplayed()
        composeRule.onNodeWithTag("editor_snippet_quote").performClick()
        assertTrue(insertedSnippet == "> ")

        // Back on dirty draft prompts AlertDialog before calling onBack
        composeRule.onNodeWithTag("editor_back_btn").performClick()
        composeRule.waitForIdle()
        assertFalse(backInvoked)
        composeRule.onNodeWithTag("editor_discard_dialog").assertIsDisplayed()

        // Cancel preserves editor
        composeRule.onNodeWithTag("editor_discard_cancel_btn").performClick()
        composeRule.waitForIdle()
        assertFalse(backInvoked)

        // Locked Vault hides title and body completely
        editorState = editorState.copy(isLocked = true)
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("editor_locked_banner").assertIsDisplayed()
        composeRule.onNodeWithText("Confidential Field Note").assertDoesNotExist()
        composeRule.onNodeWithText("Draft body line").assertDoesNotExist()
    }

    @Test
    fun `Normal tier MarkdownNoteEditorScreen defaults to Cloud AI and Encrypted Sync enabled and supports 1-tap Local Only toggle`() {
        var editorState by mutableStateOf(
            NoteEditorUiState(
                noteId = "n_normal",
                title = "Trip Itinerary",
                bodyMarkdown = "Flight departs 08:30.",
                isVaultTier = false,
                previewMode = false,
                dirty = false,
                wordCount = 3,
            ),
        )

        assertTrue(editorState.allowCloudAi)
        assertTrue(editorState.allowEncryptedSync)

        composeRule.setContent {
            VaultLensTheme {
                MarkdownNoteEditorScreen(
                    state = editorState,
                    onTitleChange = {},
                    onBodyChange = {},
                    onTogglePreview = {},
                    onInsertSnippet = {},
                    onSave = {},
                    onBack = {},
                    onToggleAllowCloudAi = { allowed ->
                        editorState = editorState.copy(allowCloudAi = allowed, dirty = true)
                    },
                    onToggleAllowEncryptedSync = { allowed ->
                        editorState = editorState.copy(allowEncryptedSync = allowed, dirty = true)
                    },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("editor_privacy_controls_card").assertIsDisplayed()
        composeRule.onNodeWithText("NORMAL · Hybrid AI Note").assertIsDisplayed()

        // 1-tap Local Only turns off both Cloud AI and Encrypted Sync
        composeRule.onNodeWithTag("editor_local_only_chip").performClick()
        composeRule.waitForIdle()
        assertFalse(editorState.allowCloudAi)
        assertFalse(editorState.allowEncryptedSync)
        composeRule.onNodeWithText("LOCAL ONLY · Note").assertIsDisplayed()
        composeRule.onNodeWithTag("editor_save_btn").assertIsEnabled()

        // Tapping Local Only again re-enables Hybrid Cloud AI and Encrypted Sync
        composeRule.onNodeWithTag("editor_local_only_chip").performClick()
        composeRule.waitForIdle()
        assertTrue(editorState.allowCloudAi)
        assertTrue(editorState.allowEncryptedSync)
    }
}
