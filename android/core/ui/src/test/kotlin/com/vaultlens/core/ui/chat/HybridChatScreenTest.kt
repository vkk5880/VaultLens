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
    fun `DeviceOnly locks cloud modes with explanation, Stop stops streaming, hostile markdown is inert, and stale citations disabled at 2x scale`() {
        var stopped = false
        var selectedModeExplanation by mutableStateOf<String?>(null)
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
                        onSelectMode = { id ->
                            if (id == "CLOUD_ONLY") {
                                selectedModeExplanation = "Locked while Device Only shield is active."
                            }
                        },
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
        // Hostile script/image neutralized and external link inert in DeviceOnly
        composeRule.onNodeWithText("bad [blocked link]", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("[Image blocked: tracker]", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("docs (inert in Device Only)", substring = true).assertIsDisplayed()

        // Stale citation disabled
        composeRule.onNodeWithTag("citation_chip_h1").assertIsNotEnabled()

        // Locked cloud mode option in route sheet explains reason when tapped
        composeRule.onNodeWithTag("composer_mode_pill").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("mode_sheet_option_CLOUD_ONLY").performScrollTo().performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("locked_mode_explanation").assertIsDisplayed()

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
}
