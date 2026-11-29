package com.vaultlens.core.ui.analytics

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.ui.inspector.ExecutionInspectorSheet
import com.vaultlens.core.ui.inspector.ExecutionTraceUi
import com.vaultlens.core.ui.settings.SettingsScreen
import com.vaultlens.core.ui.settings.SettingsUiState
import com.vaultlens.core.ui.theme.VaultLensTheme
import com.vaultlens.core.ui.voice.VoiceInputBar
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h915dp")
class ChartAndSettingsUiTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `DeterministicChartCard and ExecutionInspectorSheet display exact values and route provenance`() {
        composeRule.setContent {
            VaultLensTheme {
                androidx.compose.foundation.layout.Column {
                    DeterministicChartCard(
                        state = DeterministicChartUiState(
                            chartId = "ch1",
                            title = "Expenses by Category",
                            summaryStatement = "Mean = 42.50, Total = 85.00",
                            metricLabel = "USD",
                            bars = listOf(
                                ChartSeriesBarUi("Travel", "55.00", 1.0f),
                                ChartSeriesBarUi("Meals", "30.00", 0.545f),
                            ),
                        ),
                    )
                    ExecutionInspectorSheet(
                        traces = listOf(
                            ExecutionTraceUi(
                                traceId = "tr_1",
                                policyEpoch = 3L,
                                requestedMode = "AUTO",
                                effectiveSdkMode = "ONLY_ON_DEVICE",
                                observedSource = ObservedInferenceSource.ON_DEVICE,
                                routeReason = "offline_nano_ready",
                                redactionApplied = false,
                                toolCallCount = 1,
                                firstTokenDurationMs = 90L,
                                totalDurationMs = 210L,
                                status = "COMPLETED",
                            )
                        ),
                        onDismiss = {},
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Expenses by Category").assertIsDisplayed()
        composeRule.onNodeWithText("55.00", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("ON_DEVICE").assertIsDisplayed()
        composeRule.onNodeWithText("offline_nano_ready", substring = true).assertIsDisplayed()
    }

    @Test
    fun `SettingsScreen requires explicit confirmation before destructive wipe`() {
        var deleted by mutableStateOf(false)
        var timeout by mutableStateOf(5)

        composeRule.setContent {
            VaultLensTheme {
                SettingsScreen(
                    state = SettingsUiState(
                        isDeviceOnly = true,
                        nanoStatusLabel = "Ready Offline",
                        vaultTimeoutMinutes = timeout,
                        isSyncAvailable = false,
                        isSyncEnabled = false,
                        speechGateEnabled = false,
                        groundingGateEnabled = false,
                        liveGateEnabled = false,
                        privacyAuditSummary = "Zero unauthorized cloud calls",
                    ),
                    onToggleDeviceOnly = {},
                    onSelectVaultTimeout = { timeout = it },
                    onToggleSync = {},
                    onOpenInspector = {},
                    onExportBackup = {},
                    onConfirmDeleteAll = { deleted = true },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("settings_delete_all_btn").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("settings_confirm_delete_btn").performClick()
        composeRule.waitForIdle()
        assertTrue(deleted)
    }

    @Test
    fun `VoiceInputBar keeps mic disabled when offline speech gate is disabled`() {
        composeRule.setContent {
            VaultLensTheme {
                VoiceInputBar(
                    speechGateEnabled = false,
                    offlineSupported = true,
                    isListening = false,
                    partialTranscript = "",
                    disabledReason = "Offline voice dictation unavailable on this device",
                    onStartDictation = {},
                    onStopDictation = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("voice_mic_btn").assertIsNotEnabled()
        composeRule.onNodeWithTag("voice_disabled_reason").assertIsDisplayed()
    }
}
