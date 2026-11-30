package com.vaultlens.android

import android.content.Intent
import android.view.WindowManager
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.lifecycle.ViewModelProvider
import com.vaultlens.android.ui.VaultLensWorkspaceViewModel
import com.vaultlens.core.ai.ChatRunEvent
import com.vaultlens.core.ai.ChatRunKey
import com.vaultlens.core.ai.ComposerMode
import com.vaultlens.core.ai.ExecutionTrace
import com.vaultlens.core.ai.TraceStatus
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.ProposalGroundingMode
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.contracts.RichResponseEnvelopeProposal
import com.vaultlens.core.contracts.RichResponseProposal
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.storage.RetrievedEvidence
import com.vaultlens.core.tools.EvidenceTable
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h915dp")
class MainActivityLaunchTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<MainActivity>()

    @Test
    fun `MainActivity wires adaptive shell across Chats, Knowledge, Vault, Sync, and Settings`() {
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("trust_pill").assertIsDisplayed()
        composeRule.onNodeWithText("Device Only Shield").assertIsDisplayed()

        // Navigate to Knowledge and open Note Editor
        composeRule.onNodeWithTag("nav_knowledge").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("knowledge_browser_screen").assertIsDisplayed()
        composeRule.onNodeWithText("New Note").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("markdown_note_editor").assertIsDisplayed()
        composeRule.onNodeWithTag("editor_title_input").performTextReplacement("Field Note")
        composeRule.onNodeWithTag("editor_body_input").performTextReplacement("Offline verification body")
        composeRule.onNodeWithTag("editor_save_btn").performClick()
        composeRule.waitUntil(timeoutMillis = 10_000L) {
            composeRule.onAllNodesWithTag("markdown_note_editor").fetchSemanticsNodes().isEmpty()
        }
        composeRule.onNodeWithText("Field Note").assertIsDisplayed()

        // Navigate to Vault, unlock with passphrase, assert FLAG_SECURE, then Lock Now
        composeRule.onNodeWithTag("nav_vault").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("vault_screen").assertIsDisplayed()
        composeRule.onNodeWithTag("vault_passphrase_input").performTextReplacement("test-vault-passphrase-123")
        composeRule.waitForIdle()
        if (composeRule.onAllNodesWithTag("vault_confirm_passphrase_input").fetchSemanticsNodes().isNotEmpty()) {
            composeRule.onNodeWithTag("vault_confirm_passphrase_input").performTextReplacement("test-vault-passphrase-123")
            composeRule.waitForIdle()
        }
        composeRule.onNodeWithTag("vault_unlock_btn").performClick()
        composeRule.waitUntil(timeoutMillis = 10_000L) {
            runCatching {
                composeRule.onNodeWithTag("vault_secure_flag_badge").assertIsDisplayed()
                true
            }.getOrDefault(false)
        }
        composeRule.activityRule.scenario.onActivity { activity ->
            val hasSecure = (activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
            assertTrue("Expected FLAG_SECURE active when Vault unlocked", hasSecure)
        }
        composeRule.onNodeWithTag("vault_lock_now_btn").performClick()
        composeRule.waitForIdle()
        composeRule.activityRule.scenario.onActivity { activity ->
            val hasSecure = (activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
            assertFalse("Expected FLAG_SECURE cleared after Vault lock", hasSecure)
        }

        // Navigate to Settings and open Sync Hub
        composeRule.onNodeWithTag("nav_settings").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("settings_screen").assertIsDisplayed()
        composeRule.onNodeWithTag("settings_open_sync_hub_btn").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sync_hub_screen").assertIsDisplayed()
    }

    @Test
    fun `MainActivity mounts inline NOTE editor inside ArtifactWorkspace and locks Vault on ACTION_SCREEN_OFF`() {
        composeRule.waitForIdle()

        // 1. Create a Normal note in Knowledge so we have a real canonical note record
        composeRule.onNodeWithTag("nav_knowledge").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("New Note").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("editor_title_input").performTextReplacement("Studio Inline Note")
        composeRule.onNodeWithTag("editor_body_input").performTextReplacement("Initial studio note body")
        composeRule.onNodeWithTag("editor_save_btn").performClick()
        composeRule.waitUntil(timeoutMillis = 10_000L) {
            composeRule.onAllNodesWithTag("markdown_note_editor").fetchSemanticsNodes().isEmpty()
        }

        // 2. Switch back to Chats, bind a SourcePreviewBlockUi with NOTE tab, and verify inline NOTE tab mounts MarkdownNoteEditorScreen inside ArtifactWorkspace
        composeRule.onNodeWithTag("nav_chats").performClick()
        composeRule.waitForIdle()

        composeRule.activityRule.scenario.onActivity { activity ->
            val app = activity.application as VaultLensApplication
            val vm = ViewModelProvider(activity, VaultLensWorkspaceViewModel.factory(app.container))[VaultLensWorkspaceViewModel::class.java]
            vm.setRichResponsesEnabled(true)
            runBlocking {
                val noteRow = app.container.db.normalRecordDao().listByProfile(app.container.profileId)
                    .first { it.title == "Studio Inline Note" }
                assertEquals("NEVER", noteRow.egressPolicy)
                assertEquals("NEVER", noteRow.syncPolicy)
                val epoch = app.container.epochStore.epoch.value
                val chatId = vm.state.value.chat.activeChatId.ifBlank { "11111111-1111-4111-8111-111111111111" }
                vm.onSelectChatThread(chatId)
                val ev = EvidenceTable(app.container.profileId, epoch)
                val handle = ev.register(
                    RetrievedEvidence(noteRow.id, noteRow.revision, 1L, StorageTier.NORMAL, noteRow.title, noteRow.recordJson, 1.0)
                )
                val key = ChatRunKey(app.container.profileId, chatId, "turn-note", "att-note", epoch)
                vm.processChatEvent(
                    event = ChatRunEvent.Completed(
                        key = key,
                        finalText = "Found your studio note.",
                        citations = ev.allEntries(),
                        trace = ExecutionTrace(
                            traceId = "tr-note",
                            attemptId = "att-note",
                            policyEpoch = epoch,
                            requestedComposerMode = ComposerMode.AUTO,
                            effectiveSdkMode = RequestedSdkMode.ONLY_ON_DEVICE,
                            observedSource = ObservedInferenceSource.ON_DEVICE,
                            routeReason = "local-ready",
                            redactionApplied = false,
                            toolCallCount = 1,
                            firstTokenDurationMs = 15L,
                            totalDurationMs = 45L,
                            status = TraceStatus.COMPLETED,
                        ),
                    ),
                    proposal = RichResponseEnvelopeProposal(
                        schemaVersion = 1,
                        blocks = listOf(
                            RichResponseProposal.SourcePreviewProposal(
                                blockId = "src-note-1",
                                title = "Studio Note Preview",
                                evidenceHandle = handle,
                            )
                        ),
                    ),
                    evidenceTable = ev,
                )
            }
        }
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_open_workspace_src-note-1").performScrollTo().performClick()
        composeRule.waitUntil(timeoutMillis = 10_000L) {
            composeRule.onAllNodesWithTag("artifact_workspace_panel").fetchSemanticsNodes().isNotEmpty()
        }
        composeRule.onNodeWithTag("artifact_workspace_panel").assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_workspace_tab_NOTE").performClick()
        composeRule.waitUntil(timeoutMillis = 10_000L) {
            composeRule.onAllNodesWithTag("markdown_note_editor").fetchSemanticsNodes().isNotEmpty()
        }
        // Both ArtifactWorkspace chrome AND inline MarkdownNoteEditorScreen are mounted simultaneously!
        composeRule.onNodeWithTag("artifact_workspace_panel").assertIsDisplayed()
        composeRule.onNodeWithTag("markdown_note_editor").assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_workspace_close_btn").performClick()
        composeRule.waitForIdle()

        // 3. Unlock Vault, assert FLAG_SECURE, then broadcast Intent.ACTION_SCREEN_OFF and verify immediate Vault lock & FLAG_SECURE teardown
        composeRule.onNodeWithTag("nav_vault").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("vault_passphrase_input").performTextReplacement("screen-off-pass-123")
        composeRule.waitForIdle()
        if (composeRule.onAllNodesWithTag("vault_confirm_passphrase_input").fetchSemanticsNodes().isNotEmpty()) {
            composeRule.onNodeWithTag("vault_confirm_passphrase_input").performTextReplacement("screen-off-pass-123")
            composeRule.waitForIdle()
        }
        composeRule.onNodeWithTag("vault_unlock_btn").performClick()
        composeRule.waitUntil(timeoutMillis = 10_000L) {
            runCatching {
                composeRule.onNodeWithTag("vault_secure_flag_badge").assertIsDisplayed()
                true
            }.getOrDefault(false)
        }
        composeRule.activityRule.scenario.onActivity { activity ->
            assertTrue((activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0)
            activity.sendBroadcast(Intent(Intent.ACTION_SCREEN_OFF).setPackage(activity.packageName))
        }
        composeRule.waitUntil(timeoutMillis = 10_000L) {
            var unlocked = true
            composeRule.activityRule.scenario.onActivity { activity ->
                val app = activity.application as VaultLensApplication
                unlocked = app.container.vaultSession.isUnlocked.value
            }
            !unlocked
        }
        composeRule.waitForIdle()
        composeRule.activityRule.scenario.onActivity { activity ->
            val hasSecure = (activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
            assertFalse("Expected FLAG_SECURE cleared after ACTION_SCREEN_OFF", hasSecure)
        }
    }
}
