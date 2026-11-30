package com.vaultlens.core.ui.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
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
class ChatComposerAndModeSheetTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `blank draft disables send non blank enables send and generating morphs to stop`() {
        var draft by mutableStateOf("")
        var generating by mutableStateOf(false)
        var sendCount = 0
        var stopCount = 0

        composeRule.setContent {
            VaultLensTheme {
                ChatComposerCard(
                    draftText = draft,
                    isDeviceOnly = true,
                    isVaultUnlocked = false,
                    isGenerating = generating,
                    selectedModeId = "AUTO",
                    composerModes = listOf(
                        ComposerModeOptionUi("AUTO", "Auto", false, false, null),
                        ComposerModeOptionUi("PREFER_DEVICE", "Prefer Device", false, false, null),
                    ),
                    onDraftChange = { draft = it },
                    onSelectMode = {},
                    onSend = { sendCount++ },
                    onStop = { stopCount++ },
                    onPickPhoto = {},
                    onPickDocument = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("send_generation_btn").assertIsNotEnabled()

        draft = "Summarize local receipt"
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("send_generation_btn").assertIsEnabled().performClick()
        assertEquals(1, sendCount)

        generating = true
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("stop_generation_btn").assertIsDisplayed().performClick()
        assertEquals(1, stopCount)
    }

    @Test
    fun `DeviceOnly hides cloud models in route sheet with green privacy banner while Hybrid shows locked Vault reasons`() {
        var isDeviceOnly by mutableStateOf(true)
        var isVaultUnlocked by mutableStateOf(false)
        var selectedMode by mutableStateOf("AUTO")
        var lockedExplanationRequested: String? = null

        val modes = listOf(
            ComposerModeOptionUi("AUTO", "Auto", false, false, null),
            ComposerModeOptionUi("PREFER_DEVICE", "Prefer Device", false, false, null),
            ComposerModeOptionUi("SANITIZE_CLOUD", "Sanitize & Cloud", true, true, "Cloud modes are disabled while Vault is unlocked."),
            ComposerModeOptionUi("PREFER_CLOUD", "Prefer Cloud", true, true, "Cloud modes are disabled while Vault is unlocked."),
            ComposerModeOptionUi("CLOUD_ONLY", "Cloud Only", true, true, "Cloud modes are disabled while Vault is unlocked."),
        )

        composeRule.setContent {
            VaultLensTheme {
                ChatComposerCard(
                    draftText = "Test",
                    isDeviceOnly = isDeviceOnly,
                    isVaultUnlocked = isVaultUnlocked,
                    isGenerating = false,
                    selectedModeId = selectedMode,
                    composerModes = modes,
                    onDraftChange = {},
                    onSelectMode = { modeId ->
                        val opt = modes.first { it.id == modeId }
                        if (opt.isLocked) {
                            lockedExplanationRequested = opt.lockReason
                        } else {
                            selectedMode = modeId
                        }
                    },
                    onSend = {},
                    onStop = {},
                    onPickPhoto = {},
                    onPickDocument = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("composer_mode_pill").performClick()
        composeRule.waitForIdle()

        // Device Only active -> green privacy banner shown and cloud models hidden from selection
        composeRule.onNodeWithTag("route_mode_sheet").assertIsDisplayed()
        composeRule.onNodeWithTag("route_mode_device_only_banner").assertIsDisplayed()
        composeRule.onNodeWithText("Device Only active — cloud models hidden for privacy").assertIsDisplayed()
        composeRule.onNodeWithTag("mode_sheet_option_AUTO").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("mode_sheet_option_PREFER_DEVICE").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("mode_sheet_option_SANITIZE_CLOUD").assertDoesNotExist()
        composeRule.onNodeWithTag("mode_sheet_option_PREFER_CLOUD").assertDoesNotExist()
        composeRule.onNodeWithTag("mode_sheet_option_CLOUD_ONLY").assertDoesNotExist()

        composeRule.onNodeWithTag("mode_sheet_option_PREFER_DEVICE").performScrollTo().performClick()
        composeRule.waitForIdle()
        assertEquals("PREFER_DEVICE", selectedMode)

        // Switch to Hybrid Online with Vault unlocked -> all 5 modes shown with explicit lock reasons
        isDeviceOnly = false
        isVaultUnlocked = true
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("composer_mode_pill").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("route_mode_device_only_banner").assertDoesNotExist()
        composeRule.onNodeWithTag("mode_sheet_option_SANITIZE_CLOUD").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("mode_sheet_option_PREFER_CLOUD").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("mode_sheet_option_CLOUD_ONLY").performScrollTo().assertIsDisplayed()
        composeRule.onAllNodesWithText("Cloud modes are disabled while Vault is unlocked.", substring = true)
            .onFirst()
            .assertIsDisplayed()
        composeRule.onNodeWithTag("mode_sheet_option_CLOUD_ONLY").performScrollTo().performClick()
        composeRule.waitForIdle()
        assertEquals("Cloud modes are disabled while Vault is unlocked.", lockedExplanationRequested)
    }

    @Test
    fun `sendDisabledReason disables send button and displays unavailable Nano 4 notice until cleared`() {
        var disabledReason by mutableStateOf<String?>(
            "Gemini Nano 4 is unavailable on this device — choose another model or switch to Hybrid Online."
        )
        var sendCount = 0

        composeRule.setContent {
            VaultLensTheme {
                ChatComposerCard(
                    draftText = "Summarize receipt offline",
                    isDeviceOnly = true,
                    isVaultUnlocked = false,
                    isGenerating = false,
                    selectedModeId = "ON_DEVICE",
                    composerModes = listOf(
                        ComposerModeOptionUi("ON_DEVICE", "Gemini Nano 4", false, false, null),
                    ),
                    sendDisabledReason = disabledReason,
                    onDraftChange = {},
                    onSelectMode = {},
                    onSend = { sendCount++ },
                    onStop = {},
                    onPickPhoto = {},
                    onPickDocument = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("send_generation_btn").assertIsNotEnabled()
        composeRule.onNodeWithTag("composer_send_disabled_reason").assertIsDisplayed()
        composeRule.onNodeWithText(
            "Gemini Nano 4 is unavailable on this device — choose another model or switch to Hybrid Online."
        ).assertIsDisplayed()

        disabledReason = null
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("composer_send_disabled_reason").assertDoesNotExist()
        composeRule.onNodeWithTag("send_generation_btn").assertIsEnabled().performClick()
        composeRule.waitForIdle()
        assertEquals(1, sendCount)
    }

    @Test
    fun `pending attachments and scoped context chips render and invoke remove callbacks`() {
        var removedAttachmentId: String? = null
        var removedScope = false

        composeRule.setContent {
            VaultLensTheme {
                ChatComposerCard(
                    draftText = "Compare Q3 rows",
                    isDeviceOnly = true,
                    isVaultUnlocked = false,
                    isGenerating = false,
                    selectedModeId = "AUTO",
                    composerModes = listOf(ComposerModeOptionUi("AUTO", "Auto", false, false, null)),
                    pendingAttachments = listOf(
                        PendingAttachmentChipUi(
                            attachmentId = "att-1",
                            displayName = "receipt.pdf",
                            sizeLabel = "128 KB",
                            tierLabel = "NORMAL",
                        )
                    ),
                    scopedContext = ScopedContextChipUi(
                        scopeId = "scope-1",
                        label = "Spend by Category · Travel ($55.00)",
                    ),
                    onDraftChange = {},
                    onSelectMode = {},
                    onSend = {},
                    onStop = {},
                    onPickPhoto = {},
                    onPickDocument = {},
                    onRemoveAttachment = { removedAttachmentId = it },
                    onRemoveScopedContext = { removedScope = true },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("receipt.pdf", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Scoped: Spend by Category", substring = true).assertIsDisplayed()

        composeRule.onNodeWithTag("remove_attachment_att-1").performClick()
        composeRule.onNodeWithTag("remove_scoped_context").performClick()
        composeRule.waitForIdle()

        assertEquals("att-1", removedAttachmentId)
        assertTrue(removedScope)
    }

    @Test
    fun `already prefixed Scoped context label does not double prefix`() {
        composeRule.setContent {
            VaultLensTheme {
                ChatComposerCard(
                    draftText = "Check variance",
                    isDeviceOnly = true,
                    isVaultUnlocked = false,
                    isGenerating = false,
                    selectedModeId = "AUTO",
                    composerModes = listOf(ComposerModeOptionUi("AUTO", "Auto", false, false, null)),
                    scopedContext = ScopedContextChipUi(
                        scopeId = "turn-1:tbl-1",
                        label = "Scoped: Q3 Table · Table (Travel 55.00)",
                    ),
                    onDraftChange = {},
                    onSelectMode = {},
                    onSend = {},
                    onStop = {},
                    onPickPhoto = {},
                    onPickDocument = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Scoped: Q3 Table · Table (Travel 55.00)").assertIsDisplayed()
        assertEquals(0, composeRule.onAllNodesWithText("Scoped: Scoped:", substring = true).fetchSemanticsNodes().size)
    }

    @Test
    fun `near cap counter appears at 3500 chars and controls stay accessible at 2_0x fontScale`() {
        val longDraft = "a".repeat(3520)
        composeRule.setContent {
            CompositionLocalProvider(LocalDensity provides Density(density = 1f, fontScale = 2.0f)) {
                VaultLensTheme {
                    ChatComposerCard(
                        draftText = longDraft,
                        isDeviceOnly = true,
                        isVaultUnlocked = false,
                        isGenerating = false,
                        selectedModeId = "AUTO",
                        composerModes = listOf(ComposerModeOptionUi("AUTO", "Auto", false, false, null)),
                        speechGateEnabled = false,
                        onDraftChange = {},
                        onSelectMode = {},
                        onSend = {},
                        onStop = {},
                        onPickPhoto = {},
                        onPickDocument = {},
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("composer_char_counter").assertIsDisplayed()
        composeRule.onNodeWithText("3520 / 4000").assertIsDisplayed()
        composeRule.onNodeWithTag("composer_attach_photo_btn").assertIsDisplayed()
        composeRule.onNodeWithTag("composer_attach_doc_btn").assertIsDisplayed()
        composeRule.onNodeWithTag("composer_mic_btn").assertIsNotEnabled()
        composeRule.onNodeWithTag("send_generation_btn").assertIsDisplayed()
    }

    @Test
    fun `pending attachment enables send with blank draft and omits duplicate mode chips`() {
        var sendCount = 0

        composeRule.setContent {
            VaultLensTheme {
                ChatComposerCard(
                    draftText = "",
                    isDeviceOnly = true,
                    isVaultUnlocked = false,
                    isGenerating = false,
                    selectedModeId = "AUTO",
                    composerModes = listOf(
                        ComposerModeOptionUi("AUTO", "Auto", false, false, null),
                        ComposerModeOptionUi("PREFER_DEVICE", "Prefer Device", false, false, null),
                    ),
                    pendingAttachments = listOf(
                        PendingAttachmentChipUi(
                            attachmentId = "img-1",
                            displayName = "invoice.jpg",
                            sizeLabel = "240 KB",
                            tierLabel = "NORMAL",
                            isImage = true,
                        )
                    ),
                    onDraftChange = {},
                    onSelectMode = {},
                    onSend = { sendCount++ },
                    onStop = {},
                    onPickPhoto = {},
                    onPickDocument = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("mode_chip_AUTO").assertDoesNotExist()
        composeRule.onNodeWithTag("composer_mode_pill").assertIsDisplayed()
        composeRule.onNodeWithTag("send_generation_btn").assertIsEnabled().performClick()
        composeRule.waitForIdle()
        assertEquals(1, sendCount)
    }

    @Test
    fun `live dictation toggles start and stop with active listening indicator`() {
        var isDictating by mutableStateOf(false)
        var startCount = 0
        var stopCount = 0

        composeRule.setContent {
            VaultLensTheme {
                ChatComposerCard(
                    draftText = "",
                    isDeviceOnly = true,
                    isVaultUnlocked = false,
                    isGenerating = false,
                    selectedModeId = "AUTO",
                    composerModes = listOf(ComposerModeOptionUi("AUTO", "Auto", false, false, null)),
                    speechGateEnabled = true,
                    isDictating = isDictating,
                    onDraftChange = {},
                    onSelectMode = {},
                    onSend = {},
                    onStop = {},
                    onPickPhoto = {},
                    onPickDocument = {},
                    onStartDictation = {
                        startCount++
                        isDictating = true
                    },
                    onStopDictation = {
                        stopCount++
                        isDictating = false
                    },
                )
            }
        }

        composeRule.waitForIdle()
        assertEquals("Voice dictation unavailable on this device", ChatUiState().speechDisabledReason)
        composeRule.onNodeWithTag("composer_mic_btn").assertIsEnabled().performClick()
        composeRule.waitForIdle()
        assertEquals(1, startCount)
        composeRule.onNodeWithTag("composer_dictating_indicator").assertIsDisplayed()

        composeRule.onNodeWithTag("composer_mic_btn").performClick()
        composeRule.waitForIdle()
        assertEquals(1, stopCount)
        composeRule.onNodeWithTag("composer_dictating_indicator").assertDoesNotExist()
    }

    @Test
    fun `scopedContext enables send button with blank draft and shows selection placeholder`() {
        var sendCount = 0

        composeRule.setContent {
            VaultLensTheme {
                ChatComposerCard(
                    draftText = "",
                    isDeviceOnly = true,
                    isVaultUnlocked = false,
                    isGenerating = false,
                    selectedModeId = "AUTO",
                    composerModes = listOf(ComposerModeOptionUi("AUTO", "Auto", false, false, null)),
                    scopedContext = ScopedContextChipUi(
                        scopeId = "scope-doc-1",
                        label = "Q3_Budget.csv",
                    ),
                    onDraftChange = {},
                    onSelectMode = {},
                    onSend = { sendCount++ },
                    onStop = {},
                    onPickPhoto = {},
                    onPickDocument = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Ask about selection or press send...").assertIsDisplayed()
        composeRule.onNodeWithTag("send_generation_btn").assertIsEnabled().performClick()
        composeRule.waitForIdle()
        assertEquals(1, sendCount)
    }
}
