package com.vaultlens.core.ui.chat

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h800dp")
class ChatTranscriptAndMarkdownUiTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `empty thread renders welcome zero state and 4 wired quick action cards`() {
        var askLocalClicks = 0
        var addDocClicks = 0
        var analyzeCsvClicks = 0
        var newNoteClicks = 0

        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        isDeviceOnly = true,
                        threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
                        activeChatId = "c1",
                        turns = emptyList(),
                    ),
                    onSelectThread = {},
                    onDraftChange = {},
                    onSelectMode = {},
                    onToggleDeviceOnly = {},
                    onSend = {},
                    onStop = {},
                    onRegenerate = {},
                    onEditAndResend = {},
                    onSaveAsNote = {},
                    onCitationClick = {},
                    onPickPhoto = {},
                    onPickDocument = { addDocClicks++ },
                    onDismissModeExplanation = {},
                    onQuickActionAskLocal = { askLocalClicks++ },
                    onQuickActionImportCsv = { analyzeCsvClicks++ },
                    onQuickActionNewNote = { newNoteClicks++ },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chat_welcome_headline").assertIsDisplayed()
        composeRule.onNodeWithText("Your knowledge. Your control.").assertIsDisplayed()

        composeRule.onNodeWithTag("quick_action_ask_local").performClick()
        composeRule.onNodeWithTag("quick_action_add_doc").performClick()
        composeRule.onNodeWithTag("quick_action_analyze_csv").performClick()
        composeRule.onNodeWithTag("quick_action_capture_note").performClick()
        composeRule.waitForIdle()

        assertEquals(1, askLocalClicks)
        assertEquals(1, addDocClicks)
        assertEquals(1, analyzeCsvClicks)
        assertEquals(1, newNoteClicks)
    }

    @Test
    fun `user bubble is distinct from editorial assistant turn with source badge latency and stale citations`() {
        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        isDeviceOnly = true,
                        threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
                        activeChatId = "c1",
                        turns = listOf(
                            ChatTurnUi(
                                turnId = "u1",
                                isUser = true,
                                markdownBody = "Summarize Q3 budget notes",
                                isStreaming = false,
                                observedSource = ObservedInferenceSource.UNKNOWN,
                                durationLabel = null,
                                citations = emptyList(),
                            ),
                            ChatTurnUi(
                                turnId = "a1",
                                isUser = false,
                                markdownBody = "# Q3 Summary\n\n> Local verification active.\n\n- Travel: `55.00 USD`",
                                isStreaming = false,
                                observedSource = ObservedInferenceSource.ON_DEVICE,
                                durationLabel = "145 ms",
                                requestedModeLabel = "PREFER_CLOUD",
                                routeFallbackReason = "Device Only fenced to local",
                                citations = listOf(
                                    CitationChipUi("rec-1", "Budget Note", isStaleOrRestricted = false),
                                    CitationChipUi("rec-2", "Old Note", isStaleOrRestricted = true),
                                ),
                            ),
                        ),
                    ),
                    onSelectThread = {},
                    onDraftChange = {},
                    onSelectMode = {},
                    onToggleDeviceOnly = {},
                    onSend = {},
                    onStop = {},
                    onRegenerate = {},
                    onEditAndResend = {},
                    onSaveAsNote = {},
                    onCitationClick = {},
                    onPickPhoto = {},
                    onPickDocument = {},
                    onDismissModeExplanation = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("user_turn_bubble_u1").assertIsDisplayed()
        composeRule.onNodeWithTag("assistant_turn_editorial_a1").assertIsDisplayed()
        composeRule.onNodeWithTag("observed_source_badge_a1").assertIsDisplayed()
        composeRule.onNodeWithTag("turn_duration_a1").assertIsDisplayed()
        composeRule.onNodeWithText("145 ms").assertIsDisplayed()
        composeRule.onNodeWithTag("citation_chip_rec-2").assertIsNotEnabled()
    }

    @Test
    fun `scrolling up during streaming suppresses forced jump and shows jump to latest pill`() {
        val longTurns = (1..14).map { idx ->
            ChatTurnUi(
                turnId = "t$idx",
                isUser = idx % 2 == 1,
                markdownBody = "Turn $idx\n" + List(6) { "Detailed fieldbook line $it for scroll testing." }.joinToString("\n"),
                isStreaming = false,
                observedSource = ObservedInferenceSource.ON_DEVICE,
                durationLabel = "90 ms",
                citations = emptyList(),
            )
        }
        var streamingText by mutableStateOf("Streaming start...")

        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        isDeviceOnly = true,
                        threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
                        activeChatId = "c1",
                        turns = longTurns + ChatTurnUi(
                            turnId = "t_stream",
                            isUser = false,
                            markdownBody = streamingText,
                            isStreaming = true,
                            observedSource = ObservedInferenceSource.ON_DEVICE,
                            durationLabel = null,
                            citations = emptyList(),
                        ),
                        isGenerating = true,
                    ),
                    onSelectThread = {},
                    onDraftChange = {},
                    onSelectMode = {},
                    onToggleDeviceOnly = {},
                    onSend = {},
                    onStop = {},
                    onRegenerate = {},
                    onEditAndResend = {},
                    onSaveAsNote = {},
                    onCitationClick = {},
                    onPickPhoto = {},
                    onPickDocument = {},
                    onDismissModeExplanation = {},
                )
            }
        }

        composeRule.waitForIdle()
        // Scroll up toward top of transcript
        composeRule.onNodeWithTag("chat_transcript_list").performTouchInput {
            swipeDown(startY = centerY, endY = bottom)
            swipeDown(startY = centerY, endY = bottom)
        }
        composeRule.waitForIdle()
        streamingText = "Streaming start...\nMore streamed tokens arrived while reading history."
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("chat_jump_to_latest_pill").assertIsDisplayed()
    }

    @Test
    fun `hostile markdown neutralized external links confirm online and code copy triggers host callback`() {
        var copiedCode: String? = null
        var confirmedExternalUrl: String? = null
        var isDeviceOnly by mutableStateOf(true)

        val md = """
            [badJs](javascript:alert(1))
            [badData](data:text/html,xss)
            <script>alert(1)</script>
            ![remote](https://evil.example/img.png)
            [docs](https://example.org/guide)
            
            ```kotlin
            val total = "55.00"
            ```
        """.trimIndent()

        composeRule.setContent {
            VaultLensTheme {
                SafeMarkdownBlock(
                    markdown = md,
                    isDeviceOnly = isDeviceOnly,
                    onInternalCitationClick = {},
                    onExternalLinkConfirmed = { confirmedExternalUrl = it },
                    onCopyCodeBlock = { copiedCode = it },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("badJs [blocked link]", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("badData [blocked link]", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("[Image blocked: remote]", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("docs (inert in Device Only)", substring = true).assertIsDisplayed()

        composeRule.onNodeWithTag("md_code_copy_btn").performClick()
        composeRule.waitForIdle()
        assertEquals("val total = \"55.00\"", copiedCode)

        // Switch online: tapping external link opens confirmation dialog first
        isDeviceOnly = false
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("md_external_link").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Open external link?").assertIsDisplayed()
        composeRule.onNodeWithText("Open").performClick()
        composeRule.waitForIdle()
        assertEquals("https://example.org/guide", confirmedExternalUrl)
        assertTrue(confirmedExternalUrl != null)
    }

    @Test
    fun `local search UNKNOWN badge displays Local Search and markdown renders italics and dividers`() {
        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        isDeviceOnly = true,
                        nanoReady = false,
                        threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
                        activeChatId = "c1",
                        turns = listOf(
                            ChatTurnUi(
                                turnId = "a_local",
                                isUser = false,
                                markdownBody = "Summary with *emphasized* note.\n\n---\n\nDone.",
                                isStreaming = false,
                                observedSource = ObservedInferenceSource.UNKNOWN,
                                durationLabel = "Local FTS5",
                                citations = emptyList(),
                            ),
                            ChatTurnUi(
                                turnId = "a_cloud",
                                isUser = false,
                                markdownBody = "Cloud summary",
                                isStreaming = false,
                                observedSource = ObservedInferenceSource.IN_CLOUD,
                                durationLabel = "420 ms",
                                citations = emptyList(),
                            ),
                        ),
                    ),
                    onSelectThread = {},
                    onDraftChange = {},
                    onSelectMode = {},
                    onToggleDeviceOnly = {},
                    onSend = {},
                    onStop = {},
                    onRegenerate = {},
                    onEditAndResend = {},
                    onSaveAsNote = {},
                    onCitationClick = {},
                    onPickPhoto = {},
                    onPickDocument = {},
                    onDismissModeExplanation = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Local Search").assertIsDisplayed()
        composeRule.onNodeWithText("Gemini Cloud").assertIsDisplayed()
        composeRule.onNodeWithText("Summary with emphasized note.").assertIsDisplayed()
        composeRule.onNodeWithText("Done.").assertIsDisplayed()
    }

    @Test
    fun `inline model evidence citations render clickable Open link and invoke internal citation handler`() {
        var clickedCitation: String? = null
        val (renderedText, links) = parseSafeUiLinks(
            line = "Travel totaled 55.00 USD [Source: Budget Note (ev_0_1)].",
            isDeviceOnly = true,
        )
        assertEquals("Travel totaled 55.00 USD Budget Note [ev_0_1].", renderedText)
        assertEquals(1, links.size)
        assertEquals("vaultlens-source:ev_0_1", links.first().href)
        assertTrue(links.first().isInternalSource)
        assertTrue(links.first().isClickable)

        composeRule.setContent {
            VaultLensTheme {
                SafeMarkdownBlock(
                    markdown = "Travel totaled 55.00 USD [Source: Budget Note (ev_0_1)].",
                    isDeviceOnly = true,
                    onInternalCitationClick = { clickedCitation = it },
                    onExternalLinkConfirmed = {},
                    onCopyCodeBlock = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Budget Note [ev_0_1]", substring = true).assertIsDisplayed()
        composeRule.onNodeWithTag("md_internal_link").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        assertEquals("vaultlens-source:ev_0_1", clickedCitation)
    }

    @Test
    fun `fenced mermaid flowchart and sequenceDiagram blocks render native ResponseDiagramCard while incomplete stream degrades to monospace card`() {
        var markdownText by mutableStateOf(
            """
            ```mermaid
            flowchart TD
                A[Capture Prompt] --> B{Policy Gate}
                B -->|Device Only| C(Gemini Nano)
                B -- Sanitized --> D[Gemini Cloud]
            ```

            ```mermaid
            sequenceDiagram
                participant U as User
                participant N as Nano
                U->>N: Summarize locally
            ```
            """.trimIndent(),
        )

        composeRule.setContent {
            VaultLensTheme {
                SafeMarkdownBlock(
                    markdown = markdownText,
                    isDeviceOnly = true,
                    onInternalCitationClick = {},
                    onExternalLinkConfirmed = {},
                    onCopyCodeBlock = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("diagram_card_md_mermaid_0").assertIsDisplayed()
        composeRule.onNodeWithText("4 nodes · 3 edges").assertIsDisplayed()
        composeRule.onNodeWithTag("diagram_zoom_in_md_mermaid_0").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("125%").assertIsDisplayed()
        composeRule.onNodeWithTag("diagram_zoom_fit_md_mermaid_0").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("diagram_mode_outline_md_mermaid_0").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("diagram_outline_list_md_mermaid_0").assertIsDisplayed()

        composeRule.onNodeWithTag("diagram_card_md_mermaid_1").assertIsDisplayed()
        composeRule.onNodeWithText("2 nodes · 1 edges").assertIsDisplayed()

        // Mid-stream unclosed fence or unsupported Mermaid syntax falls back cleanly to monospace code block
        markdownText = "```mermaid\nflowchart LR\n    A[Start] --> B[End]"
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("diagram_card_md_mermaid_0").assertDoesNotExist()
        composeRule.onNodeWithTag("md_code_copy_btn").assertIsDisplayed()
    }
}
