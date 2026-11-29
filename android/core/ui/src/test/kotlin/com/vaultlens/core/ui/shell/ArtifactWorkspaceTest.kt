package com.vaultlens.core.ui.shell

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteType
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsFocused
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.ChartGeometryKind
import com.vaultlens.core.contracts.DiagramKind
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.TableColumnTypeHint
import com.vaultlens.core.ui.artifact.ArtifactGroundingKind
import com.vaultlens.core.ui.artifact.ArtifactProvenanceFooterUi
import com.vaultlens.core.ui.artifact.ArtifactSelectionKey
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceTabKind
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceUiState
import com.vaultlens.core.ui.artifact.ChartPointUi
import com.vaultlens.core.ui.artifact.ChartSeriesUi
import com.vaultlens.core.ui.artifact.DataTableCellUi
import com.vaultlens.core.ui.artifact.DataTableColumnUi
import com.vaultlens.core.ui.artifact.DataTableRowUi
import com.vaultlens.core.ui.artifact.DiagramEdgeUi
import com.vaultlens.core.ui.artifact.DiagramNodeUi
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import com.vaultlens.core.ui.chat.ChatThreadSummaryUi
import com.vaultlens.core.ui.chat.ChatTurnUi
import com.vaultlens.core.ui.chat.ChatUiState
import com.vaultlens.core.ui.chat.HybridChatScreen
import com.vaultlens.core.ui.inspector.ExecutionInspectorSheet
import com.vaultlens.core.ui.inspector.ExecutionTraceUi
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.math.BigDecimal

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w1000dp-h800dp")
class ArtifactWorkspaceTest {

    @get:Rule
    val composeRule = createAndroidComposeRule<ComponentActivity>()

    @Test
    fun `expanded 1000dp mounts ArtifactWorkspace alongside HybridChatScreen with live composer`() {
        val chartBlock = sampleChartBlock("b-chart", "Revenue Chart")
        val diagramBlock = sampleDiagramBlock("b-diag", "Approval Flow")
        var draftText by mutableStateOf("Initial draft")
        var workspaceState by mutableStateOf(
            ArtifactWorkspaceUiState(
                isOpen = true,
                selection = ArtifactSelectionKey("c1", "t1", "a1", "b-chart", 1L, ArtifactWorkspaceTabKind.CHART),
                turnBlocks = listOf(chartBlock, diagramBlock),
                activeBlock = chartBlock,
                activeTab = ArtifactWorkspaceTabKind.CHART,
            )
        )

        composeRule.setContent {
            VaultLensTheme {
                CompositionLocalProvider(
                    LocalAdaptiveShellPosture provides AdaptiveShellPosture(
                        widthDp = 1000,
                        suiteType = NavigationSuiteType.NavigationDrawer,
                    )
                ) {
                    ArtifactWorkspaceAdaptiveLayout(
                        workspaceState = workspaceState,
                        showInspector = false,
                        isVaultUnlocked = false,
                        onSelectArtifact = {},
                        onSelectTab = { tab -> workspaceState = workspaceState.copy(activeTab = tab) },
                        onToggleFullscreen = { fs -> workspaceState = workspaceState.copy(isFullscreenOverride = fs) },
                        onCloseWorkspace = { workspaceState = ArtifactWorkspaceUiState() },
                        inspectorContent = {},
                        chatContent = {
                            HybridChatScreen(
                                state = ChatUiState(
                                    activeChatId = "c1",
                                    threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
                                    turns = listOf(
                                        ChatTurnUi(
                                            turnId = "t1",
                                            isUser = false,
                                            markdownBody = "Completed analysis",
                                            isStreaming = false,
                                            observedSource = ObservedInferenceSource.ON_DEVICE,
                                            durationLabel = "105 ms",
                                            citations = emptyList(),
                                            richBlocks = listOf(chartBlock, diagramBlock),
                                        )
                                    ),
                                    draftText = draftText,
                                ),
                                onSelectThread = {},
                                onDraftChange = { draftText = it },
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
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_side_pane").assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_workspace_panel").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_composer_input").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_composer_input").performTextReplacement("Updated side-by-side draft")
        composeRule.waitForIdle()
        assertEquals("Updated side-by-side draft", draftText)
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp")
    fun `compact 360dp opens fullscreen and Predictive Back dismisses while preserving draft`() {
        val chartBlock = sampleChartBlock("b-chart", "Revenue Chart")
        var draftText by mutableStateOf("Preserved compact draft")
        var workspaceState by mutableStateOf(
            ArtifactWorkspaceUiState(
                isOpen = true,
                selection = ArtifactSelectionKey("c1", "t1", "a1", "b-chart", 1L, ArtifactWorkspaceTabKind.CHART),
                turnBlocks = listOf(chartBlock),
                activeBlock = chartBlock,
                activeTab = ArtifactWorkspaceTabKind.CHART,
            )
        )

        composeRule.setContent {
            VaultLensTheme {
                CompositionLocalProvider(
                    LocalAdaptiveShellPosture provides AdaptiveShellPosture(
                        widthDp = 360,
                        suiteType = NavigationSuiteType.NavigationBar,
                    )
                ) {
                    ArtifactWorkspaceAdaptiveLayout(
                        workspaceState = workspaceState,
                        showInspector = false,
                        isVaultUnlocked = false,
                        onSelectArtifact = {},
                        onSelectTab = {},
                        onToggleFullscreen = {},
                        onCloseWorkspace = { workspaceState = ArtifactWorkspaceUiState() },
                        inspectorContent = {},
                        chatContent = {
                            HybridChatScreen(
                                state = ChatUiState(
                                    activeChatId = "c1",
                                    threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
                                    turns = emptyList(),
                                    draftText = draftText,
                                ),
                                onSelectThread = {},
                                onDraftChange = { draftText = it },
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
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_fullscreen_modal").assertIsDisplayed()
        assertEquals(0, composeRule.onAllNodesWithTag("artifact_workspace_side_pane").fetchSemanticsNodes().size)

        // Trigger Android system/predictive back
        composeRule.runOnUiThread {
            composeRule.activity.onBackPressedDispatcher.onBackPressed()
        }
        composeRule.waitForIdle()

        assertFalse(workspaceState.isOpen)
        composeRule.onNodeWithTag("chat_composer_input").assertIsDisplayed()
        composeRule.onNodeWithText("Preserved compact draft").assertIsDisplayed()
    }

    @Test
    fun `turn switcher swaps artifacts and dynamically updates contextual tabs`() {
        val chartBlock = sampleChartBlock("b-chart", "Revenue Chart")
        val diagramBlock = sampleDiagramBlock("b-diag", "Approval Flow")
        var workspaceState by mutableStateOf(
            ArtifactWorkspaceUiState(
                isOpen = true,
                selection = ArtifactSelectionKey("c1", "t1", "a1", "b-chart", 1L, ArtifactWorkspaceTabKind.CHART),
                turnBlocks = listOf(chartBlock, diagramBlock),
                activeBlock = chartBlock,
                activeTab = ArtifactWorkspaceTabKind.CHART,
            )
        )

        composeRule.setContent {
            VaultLensTheme {
                ArtifactWorkspace(
                    state = workspaceState,
                    isVaultUnlocked = false,
                    canToggleFullscreen = true,
                    onSelectArtifact = { blockId ->
                        val next = workspaceState.turnBlocks.first { it.blockId == blockId }
                        workspaceState = workspaceState.copy(
                            activeBlock = next,
                            activeTab = next.availableTabs.firstOrNull(),
                            selection = workspaceState.selection?.copy(blockId = blockId, activeTab = next.availableTabs.firstOrNull()),
                        )
                    },
                    onSelectTab = { tab -> workspaceState = workspaceState.copy(activeTab = tab) },
                    onToggleFullscreen = { fs -> workspaceState = workspaceState.copy(isFullscreenOverride = fs) },
                    onClose = { workspaceState = ArtifactWorkspaceUiState() },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_switcher_strip").assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_switcher_chip_b-chart").assertIsSelected().assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithTag("artifact_workspace_tab_CHART").assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_workspace_tab_TABLE").assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_workspace_tab_SOURCE").assertIsDisplayed()
        assertEquals(0, composeRule.onAllNodesWithTag("artifact_workspace_tab_DIAGRAM").fetchSemanticsNodes().size)

        // Switch to Table tab inside Chart artifact
        composeRule.onNodeWithTag("artifact_workspace_tab_TABLE").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("response_table_b-chart_table").assertIsDisplayed()

        // Switch to second artifact (Diagram) via turn switcher chip
        composeRule.onNodeWithTag("artifact_switcher_chip_b-diag").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_tab_DIAGRAM").assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_workspace_tab_OUTLINE").assertIsDisplayed()
        assertEquals(0, composeRule.onAllNodesWithTag("artifact_workspace_tab_CHART").fetchSemanticsNodes().size)
        composeRule.onNodeWithTag("diagram_card_b-diag").assertIsDisplayed()
    }

    @Test
    fun `opening ExecutionInspectorSheet enforces single supporting slot exclusivity`() {
        val chartBlock = sampleChartBlock("b-chart", "Revenue Chart")
        var workspaceState by mutableStateOf(
            ArtifactWorkspaceUiState(
                isOpen = true,
                selection = ArtifactSelectionKey("c1", "t1", "a1", "b-chart", 1L, ArtifactWorkspaceTabKind.CHART),
                turnBlocks = listOf(chartBlock),
                activeBlock = chartBlock,
                activeTab = ArtifactWorkspaceTabKind.CHART,
            )
        )
        var showInspector by mutableStateOf(false)

        composeRule.setContent {
            VaultLensTheme {
                CompositionLocalProvider(
                    LocalAdaptiveShellPosture provides AdaptiveShellPosture(
                        widthDp = 1000,
                        suiteType = NavigationSuiteType.NavigationDrawer,
                    )
                ) {
                    ArtifactWorkspaceAdaptiveLayout(
                        workspaceState = workspaceState,
                        showInspector = showInspector,
                        isVaultUnlocked = false,
                        onSelectArtifact = {},
                        onSelectTab = {},
                        onToggleFullscreen = {},
                        onCloseWorkspace = { workspaceState = ArtifactWorkspaceUiState() },
                        inspectorContent = {
                            ExecutionInspectorSheet(
                                traces = listOf(
                                    ExecutionTraceUi(
                                        traceId = "tr-1",
                                        policyEpoch = 1L,
                                        requestedMode = "AUTO",
                                        effectiveSdkMode = "ONLY_ON_DEVICE",
                                        observedSource = ObservedInferenceSource.ON_DEVICE,
                                        routeReason = "local-ready",
                                        redactionApplied = false,
                                        toolCallCount = 1,
                                        firstTokenDurationMs = 40L,
                                        totalDurationMs = 110L,
                                        status = "COMPLETED",
                                    )
                                ),
                                onDismiss = { showInspector = false },
                                modifier = Modifier.fillMaxSize(),
                            )
                        },
                        chatContent = {
                            androidx.compose.material3.Button(
                                onClick = {
                                    showInspector = true
                                    workspaceState = ArtifactWorkspaceUiState()
                                },
                                modifier = Modifier.testTag("open_inspector_trigger"),
                            ) {
                                androidx.compose.material3.Text("Inspect")
                            }
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_panel").assertIsDisplayed()
        assertEquals(0, composeRule.onAllNodesWithTag("execution_inspector_sheet").fetchSemanticsNodes().size)

        composeRule.onNodeWithTag("open_inspector_trigger").performClick()
        composeRule.waitForIdle()

        assertTrue(showInspector)
        assertFalse(workspaceState.isOpen)
        assertEquals(0, composeRule.onAllNodesWithTag("artifact_workspace_panel").fetchSemanticsNodes().size)
        composeRule.onNodeWithTag("execution_inspector_sheet").assertIsDisplayed()
        composeRule.onNodeWithText("Execution Inspector").assertIsDisplayed()
    }

    @Test
    fun `opening and dismissing ExecutionInspectorSheet preserves unhoisted chatContent state`() {
        var showInspector by mutableStateOf(false)

        composeRule.setContent {
            VaultLensTheme {
                CompositionLocalProvider(
                    LocalAdaptiveShellPosture provides AdaptiveShellPosture(
                        widthDp = 1000,
                        suiteType = NavigationSuiteType.NavigationDrawer,
                    )
                ) {
                    ArtifactWorkspaceAdaptiveLayout(
                        workspaceState = ArtifactWorkspaceUiState(),
                        showInspector = showInspector,
                        isVaultUnlocked = false,
                        onSelectArtifact = {},
                        onSelectTab = {},
                        onToggleFullscreen = {},
                        onCloseWorkspace = {},
                        inspectorContent = {
                            ExecutionInspectorSheet(
                                traces = emptyList(),
                                onDismiss = { showInspector = false },
                                modifier = Modifier.fillMaxSize(),
                            )
                        },
                        chatContent = {
                            var localFilterCount by remember { mutableIntStateOf(0) }
                            androidx.compose.foundation.layout.Column {
                                androidx.compose.material3.Button(
                                    onClick = { localFilterCount += 1 },
                                    modifier = Modifier.testTag("increment_unhoisted_state_btn"),
                                ) {
                                    androidx.compose.material3.Text("Count: $localFilterCount")
                                }
                                androidx.compose.material3.Button(
                                    onClick = { showInspector = true },
                                    modifier = Modifier.testTag("open_inspector_btn"),
                                ) {
                                    androidx.compose.material3.Text("Inspect")
                                }
                            }
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("increment_unhoisted_state_btn").performClick()
        composeRule.onNodeWithTag("increment_unhoisted_state_btn").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Count: 2").assertIsDisplayed()

        composeRule.onNodeWithTag("open_inspector_btn").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("execution_inspector_sheet").assertIsDisplayed()
        assertEquals(0, composeRule.onAllNodesWithTag("increment_unhoisted_state_btn").fetchSemanticsNodes().size)

        composeRule.onNodeWithTag("execution_inspector_close_btn").performClick()
        composeRule.waitForIdle()
        assertEquals(0, composeRule.onAllNodesWithTag("execution_inspector_sheet").fetchSemanticsNodes().size)
        composeRule.onNodeWithText("Count: 2").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w360dp-h1000dp")
    fun `opening and closing ArtifactWorkspace preserves chat scroll offset and restores focus to trigger`() {
        val kpiBlock = RichArtifactBlockUi.KpiMetricsBlockUi(
            blockId = "b-scroll-target",
            title = "Mid Thread KPI",
            tiles = listOf(
                com.vaultlens.core.ui.artifact.KpiTileUi(
                    label = "Total",
                    formattedValue = "55.00",
                    exactValue = BigDecimal("55.00"),
                    unitOrCurrency = "USD",
                )
            ),
            provenance = ArtifactProvenanceFooterUi(
                observedSource = ObservedInferenceSource.ON_DEVICE,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                storageTier = StorageTier.NORMAL,
                sourceLineageSummary = "Budget_Q3.csv · rev 2",
                policyEpoch = 1L,
            ),
            availableTabs = listOf(
                ArtifactWorkspaceTabKind.METRICS,
                ArtifactWorkspaceTabKind.TABLE,
                ArtifactWorkspaceTabKind.SOURCE,
            ),
        )
        val turns = (1..8).map { idx ->
            ChatTurnUi(
                turnId = "turn-$idx",
                isUser = idx % 2 == 1,
                markdownBody = if (idx == 4) {
                    "Turn message #4"
                } else {
                    "Turn message #$idx\n" + "Line detail for scroll depth.\n".repeat(8)
                },
                isStreaming = false,
                observedSource = ObservedInferenceSource.ON_DEVICE,
                durationLabel = "90 ms",
                citations = emptyList(),
                richBlocks = if (idx == 4) listOf(kpiBlock) else emptyList(),
            )
        }
        var workspaceState by mutableStateOf(ArtifactWorkspaceUiState())
        lateinit var capturedListState: LazyListState

        composeRule.setContent {
            val listState = rememberLazyListState()
            capturedListState = listState
            VaultLensTheme(reducedMotion = true) {
                CompositionLocalProvider(
                    LocalAdaptiveShellPosture provides AdaptiveShellPosture(
                        widthDp = 360,
                        suiteType = NavigationSuiteType.NavigationBar,
                    )
                ) {
                    ArtifactWorkspaceAdaptiveLayout(
                        workspaceState = workspaceState,
                        showInspector = false,
                        isVaultUnlocked = false,
                        onSelectArtifact = {},
                        onSelectTab = { tab -> workspaceState = workspaceState.copy(activeTab = tab) },
                        onToggleFullscreen = {},
                        onCloseWorkspace = { workspaceState = ArtifactWorkspaceUiState() },
                        inspectorContent = {},
                        chatContent = {
                            HybridChatScreen(
                                state = ChatUiState(
                                    activeChatId = "c1",
                                    threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
                                    turns = turns,
                                    draftText = "",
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
                                onOpenArtifactWorkspace = { key ->
                                    workspaceState = ArtifactWorkspaceUiState(
                                        isOpen = true,
                                        selection = key,
                                        turnBlocks = listOf(kpiBlock),
                                        activeBlock = kpiBlock,
                                        activeTab = ArtifactWorkspaceTabKind.METRICS,
                                    )
                                },
                                transcriptListState = listState,
                            )
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.runOnIdle {
            kotlinx.coroutines.runBlocking {
                capturedListState.scrollToItem(index = 3, scrollOffset = 24)
            }
        }
        composeRule.waitForIdle()
        val expectedIndex = capturedListState.firstVisibleItemIndex
        val expectedOffset = capturedListState.firstVisibleItemScrollOffset
        assertEquals(3, expectedIndex)

        // Tap Open Workspace on turn-4's inline card
        composeRule.onNodeWithTag("artifact_open_workspace_b-scroll-target").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_fullscreen_modal").assertIsDisplayed()

        // Dismiss via Predictive Back -> exact scroll offset preserved & focus restored to trigger
        composeRule.runOnUiThread {
            composeRule.activity.onBackPressedDispatcher.onBackPressed()
        }
        composeRule.waitForIdle()

        assertFalse(workspaceState.isOpen)
        assertEquals(expectedIndex, capturedListState.firstVisibleItemIndex)
        assertEquals(expectedOffset, capturedListState.firstVisibleItemScrollOffset)
        composeRule.onNodeWithTag("artifact_open_workspace_b-scroll-target").assertIsFocused()
    }

    @Test
    @Config(qualifiers = "w700dp-h840dp")
    fun `foldable 700dp docks ArtifactWorkspace side-by-side while retaining live chat`() {
        val chartBlock = sampleChartBlock("b-fold", "Foldable Revenue")
        var workspaceState by mutableStateOf(
            ArtifactWorkspaceUiState(
                isOpen = true,
                selection = ArtifactSelectionKey("c1", "t1", "a1", "b-fold", 1L, ArtifactWorkspaceTabKind.CHART),
                turnBlocks = listOf(chartBlock),
                activeBlock = chartBlock,
                activeTab = ArtifactWorkspaceTabKind.CHART,
            )
        )

        composeRule.setContent {
            VaultLensTheme {
                CompositionLocalProvider(
                    LocalAdaptiveShellPosture provides AdaptiveShellPosture(
                        widthDp = 700,
                        suiteType = NavigationSuiteType.NavigationRail,
                    )
                ) {
                    ArtifactWorkspaceAdaptiveLayout(
                        workspaceState = workspaceState,
                        showInspector = false,
                        isVaultUnlocked = false,
                        onSelectArtifact = {},
                        onSelectTab = { tab -> workspaceState = workspaceState.copy(activeTab = tab) },
                        onToggleFullscreen = { fs -> workspaceState = workspaceState.copy(isFullscreenOverride = fs) },
                        onCloseWorkspace = { workspaceState = ArtifactWorkspaceUiState() },
                        inspectorContent = {},
                        chatContent = {
                            HybridChatScreen(
                                state = ChatUiState(
                                    activeChatId = "c1",
                                    threads = listOf(ChatThreadSummaryUi("c1", "Fold Chat", false, "Now")),
                                    turns = emptyList(),
                                    draftText = "Foldable draft",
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
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_side_pane").assertIsDisplayed()
        composeRule.onNodeWithTag("chat_composer_input").assertIsDisplayed()
    }

    private fun sampleChartBlock(blockId: String, title: String) = RichArtifactBlockUi.ChartBlockUi(
        blockId = blockId,
        title = title,
        caption = "Q3 spend totals",
        geometry = ChartGeometryKind.HORIZONTAL_BAR,
        series = listOf(
            ChartSeriesUi(
                seriesId = "s1",
                seriesName = "Spend",
                unitOrCurrency = "USD",
                points = listOf(
                    ChartPointUi("Travel", BigDecimal("55.00"), "55.00"),
                    ChartPointUi("Meals", BigDecimal("24.50"), "24.50"),
                ),
            )
        ),
        unitOrCurrency = "USD",
        rowCount = 2,
        provenance = ArtifactProvenanceFooterUi(
            observedSource = ObservedInferenceSource.ON_DEVICE,
            groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
            storageTier = StorageTier.NORMAL,
            sourceLineageSummary = "Budget_Q3.csv · rev 2",
            policyEpoch = 1L,
        ),
        availableTabs = listOf(
            ArtifactWorkspaceTabKind.CHART,
            ArtifactWorkspaceTabKind.TABLE,
            ArtifactWorkspaceTabKind.SOURCE,
        ),
    )

    private fun sampleDiagramBlock(blockId: String, title: String) = RichArtifactBlockUi.DiagramBlockUi(
        blockId = blockId,
        title = title,
        diagramKind = DiagramKind.FLOWCHART,
        nodes = listOf(
            DiagramNodeUi("n1", "Classify"),
            DiagramNodeUi("n2", "Execute Local"),
        ),
        edges = listOf(DiagramEdgeUi("n1", "n2", "route")),
        provenance = ArtifactProvenanceFooterUi(
            observedSource = ObservedInferenceSource.ON_DEVICE,
            groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
            storageTier = StorageTier.NORMAL,
            sourceLineageSummary = "Flow · rev 1",
            policyEpoch = 1L,
        ),
        availableTabs = listOf(
            ArtifactWorkspaceTabKind.DIAGRAM,
            ArtifactWorkspaceTabKind.OUTLINE,
        ),
    )

    @Test
    @Config(qualifiers = "w360dp-h560dp")
    fun `DataTableBlockUi SHEET tab renders SheetResultExplorer, keeps pagination visible on compact height, and displays actionFeedback`() {
        val cols = listOf(
            DataTableColumnUi("Category", TableColumnTypeHint.TEXT),
            DataTableColumnUi("Amount", TableColumnTypeHint.MONEY, unitOrCurrency = "USD"),
        )
        val rows = (0 until 30).map { idx ->
            DataTableRowUi(
                rowIndex = idx,
                cells = listOf(
                    DataTableCellUi("Item $idx", "Item $idx"),
                    DataTableCellUi("${idx + 1}.00", "${idx + 1}.00", BigDecimal("${idx + 1}.00")),
                ),
            )
        }
        val tableBlock = RichArtifactBlockUi.DataTableBlockUi(
            blockId = "tbl-sheet",
            title = "Q3 Ledger",
            columns = cols,
            rows = rows,
            totalRowCount = rows.size,
            pageRowSize = 10,
            provenance = ArtifactProvenanceFooterUi(
                observedSource = ObservedInferenceSource.ON_DEVICE,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                storageTier = StorageTier.NORMAL,
                sourceLineageSummary = "Budget.csv",
                policyEpoch = 1L,
            ),
            availableTabs = listOf(
                ArtifactWorkspaceTabKind.TABLE,
                ArtifactWorkspaceTabKind.SHEET,
                ArtifactWorkspaceTabKind.SOURCE,
            ),
        )
        var workspaceState by mutableStateOf(
            ArtifactWorkspaceUiState(
                isOpen = true,
                selection = ArtifactSelectionKey("c1", "t1", "a1", "tbl-sheet", 1L, ArtifactWorkspaceTabKind.TABLE),
                turnBlocks = listOf(tableBlock),
                activeBlock = tableBlock,
                activeTab = ArtifactWorkspaceTabKind.TABLE,
                actionFeedback = "Copy blocked: Policy denied",
            )
        )

        composeRule.setContent {
            VaultLensTheme {
                ArtifactWorkspace(
                    state = workspaceState,
                    isVaultUnlocked = false,
                    canToggleFullscreen = false,
                    onSelectArtifact = {},
                    onSelectTab = { tab -> workspaceState = workspaceState.copy(activeTab = tab) },
                    onToggleFullscreen = {},
                    onClose = {},
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("artifact_workspace_feedback").assertIsDisplayed()
        composeRule.onNodeWithText("Copy blocked: Policy denied").assertIsDisplayed()
        composeRule.onNodeWithTag("response_table_next_page_tbl-sheet").assertIsDisplayed()

        composeRule.onNodeWithTag("artifact_workspace_tab_SHEET").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sheet_explorer_tbl-sheet_sheet").assertIsDisplayed()
        composeRule.onNodeWithTag("sheet_next_page_tbl-sheet_sheet").assertIsDisplayed()
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp")
    fun `duplicate auto blockId across turns restores focus to the originating turn card even if scrolled offscreen`() {
        fun autoKpiBlock() = RichArtifactBlockUi.KpiMetricsBlockUi(
            blockId = "auto_kpi_1",
            title = "Auto KPI",
            tiles = listOf(
                com.vaultlens.core.ui.artifact.KpiTileUi(
                    label = "Total",
                    formattedValue = "10.00",
                    exactValue = BigDecimal("10.00"),
                    unitOrCurrency = "USD",
                )
            ),
            provenance = ArtifactProvenanceFooterUi(
                observedSource = ObservedInferenceSource.ON_DEVICE,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                storageTier = StorageTier.NORMAL,
                policyEpoch = 1L,
            ),
            availableTabs = listOf(ArtifactWorkspaceTabKind.METRICS, ArtifactWorkspaceTabKind.SOURCE),
        )

        val block1 = autoKpiBlock()
        val block2 = autoKpiBlock()
        val turns = listOf(
            ChatTurnUi(
                turnId = "turn-first",
                isUser = false,
                markdownBody = "First auto card",
                isStreaming = false,
                observedSource = ObservedInferenceSource.ON_DEVICE,
                durationLabel = "40 ms",
                citations = emptyList(),
                richBlocks = listOf(block1),
            ),
            ChatTurnUi(
                turnId = "turn-spacer-1",
                isUser = true,
                markdownBody = "Spacer\n".repeat(18),
                isStreaming = false,
                observedSource = ObservedInferenceSource.UNKNOWN,
                durationLabel = null,
                citations = emptyList(),
            ),
            ChatTurnUi(
                turnId = "turn-spacer-2",
                isUser = true,
                markdownBody = "Spacer 2\n".repeat(18),
                isStreaming = false,
                observedSource = ObservedInferenceSource.UNKNOWN,
                durationLabel = null,
                citations = emptyList(),
            ),
            ChatTurnUi(
                turnId = "turn-second",
                isUser = false,
                markdownBody = "Second auto card",
                isStreaming = false,
                observedSource = ObservedInferenceSource.ON_DEVICE,
                durationLabel = "45 ms",
                citations = emptyList(),
                richBlocks = listOf(block2),
            ),
        )

        var workspaceState by mutableStateOf(ArtifactWorkspaceUiState())
        lateinit var capturedListState: LazyListState

        composeRule.setContent {
            val listState = rememberLazyListState()
            capturedListState = listState
            VaultLensTheme(reducedMotion = true) {
                CompositionLocalProvider(
                    LocalAdaptiveShellPosture provides AdaptiveShellPosture(
                        widthDp = 360,
                        suiteType = NavigationSuiteType.NavigationBar,
                    )
                ) {
                    ArtifactWorkspaceAdaptiveLayout(
                        workspaceState = workspaceState,
                        showInspector = false,
                        isVaultUnlocked = false,
                        onSelectArtifact = {},
                        onSelectTab = {},
                        onToggleFullscreen = {},
                        onCloseWorkspace = { workspaceState = ArtifactWorkspaceUiState() },
                        inspectorContent = {},
                        chatContent = {
                            HybridChatScreen(
                                state = ChatUiState(
                                    activeChatId = "c1",
                                    threads = listOf(ChatThreadSummaryUi("c1", "Field Chat", false, "Now")),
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
                                onOpenArtifactWorkspace = { key ->
                                    workspaceState = ArtifactWorkspaceUiState(
                                        isOpen = true,
                                        selection = key,
                                        turnBlocks = listOf(block1),
                                        activeBlock = block1,
                                        activeTab = ArtifactWorkspaceTabKind.METRICS,
                                    )
                                },
                                transcriptListState = listState,
                            )
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }

        composeRule.waitForIdle()
        // Scroll to turn-first (auto-scroll initially lands at bottom) and open turn-first's auto_kpi_1
        composeRule.runOnIdle {
            kotlinx.coroutines.runBlocking {
                capturedListState.scrollToItem(index = 0)
            }
        }
        composeRule.waitForIdle()
        composeRule.onAllNodesWithTag("artifact_open_workspace_auto_kpi_1").onFirst().performClick()
        composeRule.waitForIdle()
        assertEquals("turn-first", workspaceState.selection?.turnId)

        // Scroll chat list away from turn-first while workspace is open, so turn-first disposes
        composeRule.runOnIdle {
            kotlinx.coroutines.runBlocking {
                capturedListState.scrollToItem(index = 3)
            }
        }
        composeRule.waitForIdle()

        // Close workspace -> should scroll back to turn-first (index 0) and focus turn-first's button
        composeRule.runOnUiThread {
            composeRule.activity.onBackPressedDispatcher.onBackPressed()
        }
        composeRule.waitForIdle()

        assertEquals(0, capturedListState.firstVisibleItemIndex)
        composeRule.onAllNodesWithTag("artifact_open_workspace_auto_kpi_1").onFirst().assertIsFocused()
    }
}
