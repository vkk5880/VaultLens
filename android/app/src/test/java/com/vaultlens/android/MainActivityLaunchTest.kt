package com.vaultlens.android

import android.view.WindowManager
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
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
        composeRule.onNodeWithText("Open Sync Hub (P1)").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sync_hub_screen").assertIsDisplayed()
    }
}
