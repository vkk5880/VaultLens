package com.vaultlens.core.ui.consent

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.ui.editor.MarkdownNoteEditorScreen
import com.vaultlens.core.ui.editor.NoteEditorUiState
import com.vaultlens.core.ui.inspector.ExecutionInspectorSheet
import com.vaultlens.core.ui.inspector.ExecutionTraceUi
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
class ConsentAndEditorUiTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `SanitizeConsentSheet enforces public question validation before approving cloud send`() {
        var approved = false
        var draft by mutableStateOf("Summarize account [REDACTED_EMAIL_1]")
        var valid by mutableStateOf(true)
        var validationMsg by mutableStateOf<String?>(null)

        composeRule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(density = 1f, fontScale = 2.0f)) {
                VaultLensTheme {
                    SanitizeConsentSheet(
                        state = SanitizeConsentUiState(
                            isOpen = true,
                            originalQuestion = "Summarize account alice@secret.org",
                            sanitizedDraft = draft,
                            isPublicQuestionValid = valid,
                            validationError = validationMsg,
                            redactions = listOf(
                                RedactionTokenUi("[REDACTED_EMAIL_1]", "EMAIL", "alice@secret.org"),
                            ),
                            canConfirmApprove = valid,
                            blockedReason = null,
                        ),
                        onPublicQuestionChange = { updated ->
                            draft = updated
                            if (updated.contains("alice@secret.org")) {
                                valid = false
                                validationMsg = "Sensitive value must remain redacted before cloud send."
                            } else {
                                valid = updated.isNotBlank()
                                validationMsg = if (valid) null else "Public question cannot be empty."
                            }
                        },
                        onApproveAndSend = { approved = true },
                        onCancel = {},
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("approve_sanitize_send_btn").assertIsEnabled()

        // Re-inserting omitted secret invalidates approval and disables send
        composeRule.onNodeWithTag("public_question_input")
            .performTextReplacement("Summarize account alice@secret.org")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("public_question_validation_error").assertIsDisplayed()
        composeRule.onNodeWithTag("approve_sanitize_send_btn").assertIsNotEnabled()

        // Valid sanitized edit restores approval
        composeRule.onNodeWithTag("public_question_input")
            .performTextReplacement("Summarize quarterly status")
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("approve_sanitize_send_btn").assertIsEnabled().performClick()
        assertTrue(approved)
    }

    @Test
    fun `NanoSetupCard renders downloading progress and MarkdownNoteEditor neutralizes hostile preview`() {
        var preview by mutableStateOf(false)
        var saved = false
        var downloadClicked = false

        composeRule.setContent {
            VaultLensTheme {
                androidx.compose.foundation.layout.Column {
                    NanoSetupCard(
                        state = NanoSetupUiState(
                            status = NanoUiStatus.DOWNLOADABLE,
                            downloadedBytes = 0L,
                            totalBytes = 1000L,
                            detailMessage = "Ready to download Gemini Nano 4",
                        ),
                        onDownload = { downloadClicked = true },
                        onRetry = {},
                    )
                    MarkdownNoteEditorScreen(
                        state = NoteEditorUiState(
                            noteId = "n1",
                            title = "Field Receipt Note",
                            bodyMarkdown = "Paid [x](javascript:alert(1)) <script>steal()</script>",
                            isVaultTier = true,
                            previewMode = preview,
                            dirty = true,
                            wordCount = 5,
                        ),
                        onTitleChange = {},
                        onBodyChange = {},
                        onTogglePreview = { preview = it },
                        onInsertSnippet = {},
                        onSave = { saved = true },
                        onBack = {},
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("nano_download_btn").performClick()
        assertTrue(downloadClicked)

        composeRule.onNodeWithTag("editor_mode_preview_btn").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("x [blocked link]", substring = true).assertIsDisplayed()

        composeRule.onNodeWithTag("editor_save_btn").performClick()
        assertTrue(saved)
        assertEquals(true, preview)
    }

    @Test
    fun `ExecutionInspectorSheet formats redaction posture and first-token latency without raw debug jargon`() {
        var cleared = false

        composeRule.setContent {
            VaultLensTheme {
                ExecutionInspectorSheet(
                    traces = listOf(
                        ExecutionTraceUi(
                            traceId = "tr_cloud_1",
                            policyEpoch = 2L,
                            requestedMode = "SANITIZE_AND_CLOUD",
                            effectiveSdkMode = "IN_CLOUD_ONLY",
                            observedSource = ObservedInferenceSource.IN_CLOUD,
                            routeReason = "user_approved_sanitized_prompt",
                            redactionApplied = true,
                            toolCallCount = 0,
                            firstTokenDurationMs = 140L,
                            totalDurationMs = 420L,
                            status = "COMPLETED",
                        ),
                    ),
                    onDismiss = {},
                    onClearTraces = { cleared = true },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("execution_inspector_trace_list").assertIsDisplayed()
        composeRule.onNodeWithText("Gemini Cloud").assertIsDisplayed()
        composeRule.onNodeWithText("Sanitized payload", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("140 ms first token", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("redacted=", substring = true).assertDoesNotExist()

        composeRule.onNodeWithTag("execution_inspector_clear_btn").performClick()
        assertTrue(cleared)
    }

    @Test
    fun `SanitizeConsentSheet highlights masked redactions using exactOriginalText and exposes Strip photo`() {
        var stripped = false
        var attachedLabel by mutableStateOf<String?>("receipt.jpg (800x600)")
        var attachmentCount by mutableStateOf(1)

        composeRule.setContent {
            VaultLensTheme {
                SanitizeConsentSheet(
                    state = SanitizeConsentUiState(
                        isOpen = true,
                        originalQuestion = "Email alice@secret.org about invoice",
                        sanitizedDraft = "Email [REDACTED_EMAIL_1] about invoice",
                        isPublicQuestionValid = true,
                        validationError = null,
                        redactions = listOf(
                            RedactionTokenUi(
                                placeholder = "[REDACTED_EMAIL_1]",
                                category = "EMAIL",
                                replacementPreview = "a***@secret.org",
                                exactOriginalText = "alice@secret.org",
                            ),
                        ),
                        attachmentCount = attachmentCount,
                        attachedImageLabel = attachedLabel,
                        allowStripAttachment = true,
                    ),
                    onPublicQuestionChange = {},
                    onApproveAndSend = {},
                    onCancel = {},
                    onStripAttachment = {
                        stripped = true
                        attachedLabel = null
                        attachmentCount = 0
                    },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sanitize_attached_image_label").assertIsDisplayed()
        composeRule.onNodeWithText("Photo: receipt.jpg (800x600)").assertIsDisplayed()
        composeRule.onNodeWithTag("sanitize_strip_attachment_btn")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(48.dp)
            .performClick()
        composeRule.waitForIdle()
        assertTrue(stripped)
        composeRule.onNodeWithTag("sanitize_attached_image_label").assertDoesNotExist()

        composeRule.onNodeWithTag("sanitize_compare_toggle").performClick()
        composeRule.waitForIdle()
        val highlightedNode = composeRule.onNodeWithTag("sanitize_original_highlighted_text")
            .assertIsDisplayed()
            .fetchSemanticsNode()
        val annotated = highlightedNode.config[SemanticsProperties.Text].first()
        assertTrue(annotated.spanStyles.isNotEmpty())
        val span = annotated.spanStyles.first()
        assertEquals("alice@secret.org", annotated.text.substring(span.start, span.end))
    }
}
