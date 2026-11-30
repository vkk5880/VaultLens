package com.vaultlens.core.ui.consent

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.View
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.ui.editor.MarkdownNoteEditorScreen
import com.vaultlens.core.ui.editor.NoteEditorUiState
import com.vaultlens.core.ui.inspector.ExecutionInspectorSheet
import com.vaultlens.core.ui.inspector.ExecutionTraceUi
import com.vaultlens.core.ui.inspector.formatRouteReasonLabel
import com.vaultlens.core.ui.inspector.formatTraceStatusLabel
import com.vaultlens.core.ui.theme.AppearanceMode
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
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

    @Test
    fun `VaultLensTheme synchronizes status bar and navigation bar icon appearance with dark and light themes`() {
        var mode by mutableStateOf(AppearanceMode.DARK)
        var capturedView: View? = null

        composeRule.setContent {
            VaultLensTheme(appearanceMode = mode) {
                capturedView = LocalView.current
                Text("SystemBarCheck")
            }
        }

        composeRule.waitForIdle()
        val view = capturedView
        assertNotNull(view)
        val activity = view!!.context.unwrapActivityForTest()
        assertNotNull(activity)

        val darkController = WindowCompat.getInsetsController(activity!!.window, view)
        assertFalse(darkController.isAppearanceLightStatusBars)
        assertFalse(darkController.isAppearanceLightNavigationBars)

        mode = AppearanceMode.LIGHT
        composeRule.waitForIdle()
        val lightController = WindowCompat.getInsetsController(activity.window, view)
        assertTrue(lightController.isAppearanceLightStatusBars)
        assertTrue(lightController.isAppearanceLightNavigationBars)
    }

    @Test
    @Config(sdk = [34], qualifiers = "w360dp-h800dp-xxhdpi")
    fun `SanitizeConsentSheet pins unclipped Approve & Send to Gemini CTA on 1080x2400 compact phone`() {
        var approveClicked = false
        val longOriginal = buildString {
            repeat(12) { idx ->
                append("Paragraph $idx reviewing confidential project-omega-$idx budget line items and vendor terms. ")
            }
        }
        val longSanitized = buildString {
            repeat(12) { idx ->
                append("Paragraph $idx reviewing confidential [REDACTED_$idx] budget line items and vendor terms. ")
            }
        }
        val redactions = (0 until 6).map { idx ->
            RedactionTokenUi(
                placeholder = "[REDACTED_$idx]",
                category = "PROJECT",
                replacementPreview = "project-omega-$idx",
                exactOriginalText = "project-omega-$idx",
            )
        }

        composeRule.setContent {
            VaultLensTheme {
                Box(modifier = Modifier.size(width = 360.dp, height = 720.dp)) {
                    SanitizeConsentSheet(
                        state = SanitizeConsentUiState(
                            isOpen = true,
                            originalQuestion = longOriginal,
                            sanitizedDraft = longSanitized,
                            isPublicQuestionValid = true,
                            validationError = null,
                            redactions = redactions,
                            canConfirmApprove = true,
                            attachedImageLabel = "invoice_scan.jpg",
                            attachmentCount = 1,
                        ),
                        onPublicQuestionChange = {},
                        onApproveAndSend = { approveClicked = true },
                        onCancel = {},
                        windowWidthDpOverride = 360,
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sanitize_diff_stacked").assertIsDisplayed()
        composeRule.onNodeWithTag("cancel_sanitize_btn")
            .assertIsDisplayed()
            .assertHeightIsAtLeast(48.dp)
        val approveInteraction = composeRule.onNodeWithTag("approve_sanitize_send_btn")
            .assertIsDisplayed()
            .assertIsEnabled()
            .assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithText("Approve & Send to Gemini").assertIsDisplayed()

        val sheetNode = composeRule.onNodeWithTag("sanitize_consent_sheet").fetchSemanticsNode()
        val approveNode = approveInteraction.fetchSemanticsNode()
        // Clipped bounds height must match measured layout height (zero vertical slicing)
        assertTrue(
            "Expected unclipped CTA height (${approveNode.size.height}px), got ${approveNode.boundsInRoot.height}px",
            approveNode.boundsInRoot.height >= approveNode.size.height - 1f,
        )
        assertTrue(
            "Expected CTA bottom (${approveNode.boundsInRoot.bottom}) within sheet bottom (${sheetNode.boundsInRoot.bottom})",
            approveNode.boundsInRoot.bottom <= sheetNode.boundsInRoot.bottom + 1f,
        )

        approveInteraction.performClick()
        assertTrue(approveClicked)
    }

    @Test
    fun `ExecutionInspectorSheet formats route reason and status labels into human-friendly text alongside raw codes`() {
        assertEquals("Local FTS5 + Exact CSV Math", formatRouteReasonLabel("local-fts-deterministic"))
        assertEquals("Approved Cloud", formatRouteReasonLabel("approved"))
        assertEquals("Blocked by Device Only Shield", formatRouteReasonLabel("cloud-locked-device-only"))
        assertEquals("Completed", formatTraceStatusLabel("COMPLETED"))
        assertEquals("Blocked by Policy", formatTraceStatusLabel("BLOCKED"))

        composeRule.setContent {
            VaultLensTheme {
                ExecutionInspectorSheet(
                    traces = listOf(
                        ExecutionTraceUi(
                            traceId = "tr_det_1",
                            policyEpoch = 4L,
                            requestedMode = "AUTO",
                            effectiveSdkMode = "ONLY_ON_DEVICE",
                            observedSource = ObservedInferenceSource.ON_DEVICE,
                            routeReason = "local-fts-deterministic",
                            redactionApplied = false,
                            toolCallCount = 2,
                            firstTokenDurationMs = 18L,
                            totalDurationMs = 45L,
                            status = "COMPLETED",
                        ),
                        ExecutionTraceUi(
                            traceId = "tr_cloud_ok",
                            policyEpoch = 5L,
                            requestedMode = "SANITIZE_CLOUD",
                            effectiveSdkMode = "ONLY_IN_CLOUD",
                            observedSource = ObservedInferenceSource.IN_CLOUD,
                            routeReason = "approved",
                            redactionApplied = true,
                            toolCallCount = 0,
                            firstTokenDurationMs = 120L,
                            totalDurationMs = 380L,
                            status = "BLOCKED",
                        ),
                    ),
                    onDismiss = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("execution_trace_card_tr_det_1").assertIsDisplayed()
        composeRule.onNodeWithTag("execution_trace_card_tr_cloud_ok").assertIsDisplayed()
        composeRule.onNodeWithText("Local FTS5 + Exact CSV Math", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("local-fts-deterministic", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Approved Cloud", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("(approved)", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Completed · COMPLETED").assertIsDisplayed()
        composeRule.onNodeWithText("Blocked by Policy · BLOCKED").assertIsDisplayed()
    }
}

private tailrec fun Context.unwrapActivityForTest(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.unwrapActivityForTest()
    else -> null
}
