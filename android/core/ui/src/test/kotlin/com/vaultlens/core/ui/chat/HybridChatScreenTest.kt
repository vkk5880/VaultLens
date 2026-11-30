package com.vaultlens.core.ui.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.unit.Density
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
@Config(sdk = [34], qualifiers = "w411dp-h915dp")
class HybridChatScreenTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `DeviceOnly shows green safety shield hides cloud modes Stop stops streaming hostile markdown is inert and stale citations disabled at 2x scale`() {
        var stopped = false
        var selectedModeExplanation by mutableStateOf<String?>("Locked while Vault is unlocked.")
        var isGenerating by mutableStateOf(true)
        var turnSource by mutableStateOf(ObservedInferenceSource.UNKNOWN)

        val hostileMd = """
            Hello [bad](javascript:alert(1))
            <script>steal()</script>
            ![tracker](https://evil.example/pixel.png)
            [docs](https://example.org/docs)
        """.trimIndent()

        composeRule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(density = 1f, fontScale = 2.0f)) {
                VaultLensTheme {
                    HybridChatScreen(
                        state = ChatUiState(
                            isDeviceOnly = true,
                            nanoReady = true,
                            policyEpoch = 2L,
                            threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
                            activeChatId = "c1",
                            turns = listOf(
                                ChatTurnUi(
                                    turnId = "t1",
                                    isUser = false,
                                    markdownBody = hostileMd,
                                    isStreaming = isGenerating,
                                    observedSource = turnSource,
                                    durationLabel = "120 ms",
                                    citations = listOf(
                                        CitationChipUi("h1", "Note 1", isStaleOrRestricted = true),
                                        CitationChipUi("h2", "Note 2", isStaleOrRestricted = false),
                                    ),
                                )
                            ),
                            composerModes = listOf(
                                ComposerModeOptionUi("AUTO", "Auto", false, false, null),
                                ComposerModeOptionUi("CLOUD_ONLY", "Cloud Only", true, true, "Locked while Device Only shield is active."),
                            ),
                            isGenerating = isGenerating,
                            statusAnnouncement = "Response complete",
                            lockedModeExplanation = selectedModeExplanation,
                        ),
                        onSelectThread = {},
                        onDraftChange = {},
                        onSelectMode = {},
                        onToggleDeviceOnly = {},
                        onSend = {},
                        onStop = {
                            stopped = true
                            isGenerating = false
                            turnSource = ObservedInferenceSource.ON_DEVICE
                        },
                        onRegenerate = {},
                        onEditAndResend = {},
                        onSaveAsNote = {},
                        onCitationClick = {},
                        onPickPhoto = {},
                        onPickDocument = {},
                        onDismissModeExplanation = { selectedModeExplanation = null },
                    )
                }
            }
        }

        composeRule.waitForIdle()
        // Safety green circle dot + shield icon inside trust_pill
        composeRule.onNodeWithTag("trust_pill").assertIsDisplayed()
        composeRule.onNodeWithTag("trust_pill_safety_dot", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithTag("trust_pill_shield_icon", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithText("Device Only Shield").assertIsDisplayed()
        composeRule.onNodeWithText("Streaming...").assertIsDisplayed()

        // Locked mode explanation card dismisses cleanly
        composeRule.onNodeWithTag("locked_mode_explanation").assertIsDisplayed()
        composeRule.onNodeWithText("OK").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("locked_mode_explanation").assertDoesNotExist()

        // Hostile script/image neutralized and external link inert in DeviceOnly
        composeRule.onNodeWithText("bad [blocked link]", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("[Image blocked: tracker]", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("docs (inert in Device Only)", substring = true).assertIsDisplayed()

        // Stale citation disabled
        composeRule.onNodeWithTag("citation_chip_h1").assertIsNotEnabled()

        // Cloud mode options are hidden in route_mode_sheet while Device Only is active
        composeRule.onNodeWithTag("composer_mode_pill").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("route_mode_sheet").assertIsDisplayed()
        composeRule.onNodeWithTag("route_mode_device_only_banner").assertIsDisplayed()
        composeRule.onNodeWithTag("mode_sheet_option_CLOUD_ONLY").assertDoesNotExist()
        composeRule.onNodeWithText("Close").performClick()
        composeRule.waitForIdle()

        // Stop cancels generation and reveals Observed Source badge
        composeRule.onNodeWithTag("stop_generation_btn").performClick()
        composeRule.waitForIdle()
        assertTrue(stopped)
        composeRule.onNodeWithTag("observed_source_badge_t1").assertIsDisplayed()
        composeRule.onNodeWithText("On-Device Nano").assertIsDisplayed()
        assertEquals(ObservedInferenceSource.ON_DEVICE, turnSource)
    }

    @Test
    fun `offline without Nano shows one-tap Switch to Hybrid Online chip in status bar and trust sheet`() {
        var isDeviceOnly by mutableStateOf(true)

        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        isDeviceOnly = isDeviceOnly,
                        nanoReady = false,
                        threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
                        activeChatId = "c1",
                    ),
                    onSelectThread = {},
                    onDraftChange = {},
                    onSelectMode = {},
                    onToggleDeviceOnly = { isDeviceOnly = it },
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
        composeRule.onNodeWithTag("status_switch_hybrid_chip").assertIsDisplayed()
        composeRule.onNodeWithTag("trust_pill").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("trust_sheet_switch_hybrid_chip").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        assertEquals(false, isDeviceOnly)
    }

    @Test
    fun `thread delete button invokes onDeleteThread with thread id`() {
        var deletedChatId: String? = null

        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        isDeviceOnly = true,
                        nanoReady = true,
                        threads = listOf(
                            ChatThreadSummaryUi("c1", "Old Budget Thread", false, "Now"),
                        ),
                        activeChatId = "",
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
                    onDeleteThread = { deletedChatId = it },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("delete_thread_c1").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        assertEquals("c1", deletedChatId)
    }

    @Test
    fun `isStrictPending disables device-only switches and hybrid chip even when nanoReady is true`() {
        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        isDeviceOnly = true,
                        nanoReady = true,
                        isStrictPending = true,
                        threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
                        activeChatId = "c1",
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
        composeRule.onNodeWithTag("status_switch_hybrid_chip").assertIsDisplayed().assertIsNotEnabled()
        composeRule.onNodeWithTag("trust_pill").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("trust_sheet_device_only_switch").assertIsNotEnabled()
        composeRule.onNodeWithTag("trust_sheet_switch_hybrid_chip").assertIsDisplayed().assertIsNotEnabled()
    }

    @Test
    fun `clicking chat_inspect_sent_btn opens sent_payload_sheet with empty state and exact sent payloads`() {
        var payloads by mutableStateOf<List<SentPayloadItemUi>>(emptyList())

        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        isDeviceOnly = false,
                        selectedModeId = "SANITIZE_CLOUD",
                        activeModelShortLabel = "Gemini 2.5 Flash · Sanitized",
                        threads = listOf(ChatThreadSummaryUi("c1", "Audit Chat", false, "Now")),
                        activeChatId = "c1",
                        sentPayloads = payloads,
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
        // Hybrid Online dynamic model label shown in trust_pill
        composeRule.onNodeWithText("Gemini 2.5 Flash · Sanitized").assertIsDisplayed()
        composeRule.onNodeWithText("Sent").assertIsDisplayed()

        // Empty state in Sent inspector sheet
        composeRule.onNodeWithTag("chat_inspect_sent_btn").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sent_payload_sheet").assertIsDisplayed()
        composeRule.onNodeWithText("Nothing has been sent to an AI model in this chat yet.").assertIsDisplayed()
        composeRule.onNodeWithTag("sent_payload_sheet_close_btn").performClick()
        composeRule.waitForIdle()

        // Populate local + sanitized cloud payloads
        payloads = listOf(
            SentPayloadItemUi(
                turnId = "turn-local",
                timestampLabel = "10:15 AM",
                userPrompt = "Total travel spend",
                sentToModelText = "[Local Prompt]\nTotal travel spend\n[Evidence]\nTravel: 55.00 USD",
                modelOrEngineLabel = "Gemini Nano 4",
                privacyPostureLabel = "Device Only",
                isZeroCloudEgress = true,
                groundedSources = listOf("Q3_Ledger.csv"),
            ),
            SentPayloadItemUi(
                turnId = "turn-cloud",
                timestampLabel = "10:18 AM",
                userPrompt = "Draft memo for [REDACTED_EMAIL]",
                sentToModelText = "Draft memo for [EMAIL_1] summarizing Q3 variance.",
                modelOrEngineLabel = "Gemini 2.5 Flash",
                privacyPostureLabel = "Sanitize & Cloud",
                isZeroCloudEgress = false,
                redactionCount = 2,
                groundedSources = listOf("Variance_Summary.md"),
            ),
        )
        composeRule.waitForIdle()

        composeRule.onNodeWithText("Sent (2)").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_inspect_sent_btn").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("sent_payload_sheet").assertIsDisplayed()
        composeRule.onNodeWithText("Sent to Gemini 2.5 Flash · Sanitize & Cloud").assertIsDisplayed()
        composeRule.onNodeWithText("2 PII item(s) auto-redacted").assertIsDisplayed()
        composeRule.onNodeWithTag("sent_payload_text_turn-cloud").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Draft memo for [EMAIL_1] summarizing Q3 variance.").assertIsDisplayed()

        composeRule.onNodeWithTag("sent_payload_item_turn-local").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("0 Bytes Cloud Egress · Stayed On-Device").assertIsDisplayed()
        composeRule.onNodeWithText(
            "[Local Prompt]\nTotal travel spend\n[Evidence]\nTravel: 55.00 USD"
        ).assertIsDisplayed()
    }

    @Test
    fun `Hybrid trust_pill reflects selected mode sendDisabledReason gates composer and threads back button returns to chat`() {
        var selectedMode by mutableStateOf("PREFER_DEVICE")

        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        isDeviceOnly = false,
                        nanoReady = false,
                        selectedModeId = selectedMode,
                        draftText = "Analyze local receipt",
                        sendDisabledReason = "Gemini Nano 4 unavailable on this device.",
                        threads = listOf(ChatThreadSummaryUi("c1", "Receipt Chat", false, "Now")),
                        activeChatId = "c1",
                        turns = listOf(
                            ChatTurnUi(
                                turnId = "t-stream",
                                isUser = false,
                                markdownBody = "Streaming cloud answer...",
                                isStreaming = true,
                                observedSource = ObservedInferenceSource.IN_CLOUD,
                                durationLabel = null,
                                citations = emptyList(),
                            )
                        ),
                    ),
                    onSelectThread = {},
                    onDraftChange = {},
                    onSelectMode = { selectedMode = it },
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
        composeRule.onNodeWithText("Hybrid · On-Device Nano").assertIsDisplayed()
        composeRule.onNodeWithText("Streaming · Gemini Cloud").assertIsDisplayed()
        composeRule.onNodeWithTag("send_generation_btn").assertIsNotEnabled()
        composeRule.onNodeWithTag("composer_send_disabled_reason").assertIsDisplayed()

        selectedMode = "CLOUD_ONLY"
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Hybrid Online").assertIsDisplayed()

        // Navigate to Threads pane on compact width and return via threads_back_to_chat_btn
        composeRule.onNodeWithTag("chat_threads_btn").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("threads_back_to_chat_btn").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("trust_pill").assertIsDisplayed()
    }

    @Test
    fun `clicking Jump to latest scrolls tall last turn all the way to bottom and dismisses pill`() {
        val turns = (1..10).map { idx ->
            ChatTurnUi(
                turnId = "turn-$idx",
                isUser = idx % 2 == 1,
                markdownBody = "Turn $idx\n" + List(18) { "Line $it of tall turn content for bottom scroll verification." }.joinToString("\n"),
                isStreaming = false,
                observedSource = ObservedInferenceSource.ON_DEVICE,
                durationLabel = "80 ms",
                citations = emptyList(),
            )
        }

        composeRule.setContent {
            VaultLensTheme(reducedMotion = true) {
                HybridChatScreen(
                    state = ChatUiState(
                        isDeviceOnly = true,
                        threads = listOf(ChatThreadSummaryUi("c1", "Scroll Chat", false, "Now")),
                        activeChatId = "c1",
                        turns = turns,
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
        composeRule.onNodeWithTag("chat_transcript_list").performTouchInput {
            swipeDown(startY = centerY, endY = bottom)
            swipeDown(startY = centerY, endY = bottom)
        }
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("chat_jump_to_latest_pill").assertIsDisplayed().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chat_jump_to_latest_pill").assertDoesNotExist()
    }
}
