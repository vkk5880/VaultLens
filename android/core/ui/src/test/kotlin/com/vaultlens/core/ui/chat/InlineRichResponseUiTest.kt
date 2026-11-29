package com.vaultlens.core.ui.chat

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.unit.Density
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
import com.vaultlens.core.ui.artifact.ChartPointUi
import com.vaultlens.core.ui.artifact.ChartSeriesUi
import com.vaultlens.core.ui.artifact.ComparisonRowUi
import com.vaultlens.core.ui.artifact.DataTableCellUi
import com.vaultlens.core.ui.artifact.DataTableColumnUi
import com.vaultlens.core.ui.artifact.DataTableRowUi
import com.vaultlens.core.ui.artifact.DiagramEdgeUi
import com.vaultlens.core.ui.artifact.DiagramNodeUi
import com.vaultlens.core.ui.artifact.KpiTileUi
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.math.BigDecimal

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h800dp")
class InlineRichResponseUiTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `streaming turn suppresses inline rich cards and renders markdown only`() {
        val kpi = sampleKpiBlock(blockId = "kpi-stream", title = "Streamed KPI")

        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        activeChatId = "chat-1",
                        threads = listOf(ChatThreadSummaryUi("chat-1", "Budget Chat", false, "Now")),
                        turns = listOf(
                            ChatTurnUi(
                                turnId = "turn-stream",
                                isUser = false,
                                markdownBody = "Partial markdown text while streaming",
                                isStreaming = true,
                                observedSource = ObservedInferenceSource.ON_DEVICE,
                                durationLabel = null,
                                citations = emptyList(),
                                attemptId = "attempt-1",
                                richBlocks = listOf(kpi),
                            )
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
        composeRule.onNodeWithText("Partial markdown text while streaming").assertIsDisplayed()
        assertEquals(0, composeRule.onAllNodesWithTag("rich_response_card_kpi-stream").fetchSemanticsNodes().size)
        assertEquals(0, composeRule.onAllNodesWithTag("turn_rich_blocks_turn-stream").fetchSemanticsNodes().size)
    }

    @Test
    fun `completed turn renders up to 12 rich cards with provenance badges and distinct grounding semantics`() {
        val thirteenBlocks = (1..13).map { idx ->
            sampleKpiBlock(
                blockId = "b$idx",
                title = "Metric Card $idx",
                grounding = if (idx % 2 == 1) {
                    ArtifactGroundingKind.EXACT_BIG_DECIMAL
                } else {
                    ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED
                },
                observedSource = if (idx % 2 == 1) ObservedInferenceSource.ON_DEVICE else ObservedInferenceSource.IN_CLOUD,
                tier = if (idx == 1) StorageTier.VAULT else StorageTier.NORMAL,
            )
        }

        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        activeChatId = "chat-1",
                        threads = listOf(ChatThreadSummaryUi("chat-1", "Budget Chat", false, "Now")),
                        turns = listOf(
                            ChatTurnUi(
                                turnId = "turn-complete",
                                isUser = false,
                                markdownBody = "Completed analysis below.",
                                isStreaming = false,
                                observedSource = ObservedInferenceSource.ON_DEVICE,
                                durationLabel = "120 ms",
                                citations = emptyList(),
                                attemptId = "attempt-7",
                                richBlocks = thirteenBlocks,
                            )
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
        composeRule.onNodeWithTag("rich_response_card_b1").assertIsDisplayed()
        composeRule.onNodeWithText("Metric Card 1").assertIsDisplayed()
        composeRule.onNodeWithText("VAULT").assertIsDisplayed()
        assertEquals(12, composeRule.onAllNodesWithText("Budget_Q3.csv · rev 2 · 12 rows").fetchSemanticsNodes().size)
        composeRule.onAllNodesWithText("Budget_Q3.csv · rev 2 · 12 rows").onFirst().assertIsDisplayed()

        val exactSemantics = composeRule.onNodeWithTag("artifact_grounding_badge_b1")
            .fetchSemanticsNode()
            .config[SemanticsProperties.ContentDescription]
            .joinToString(" ")
        assertTrue(exactSemantics.contains("Exact", ignoreCase = true))
        assertTrue(exactSemantics.contains("BigDecimal", ignoreCase = true))

        composeRule.onNodeWithTag("rich_response_card_b2").performScrollTo().assertIsDisplayed()
        val illustrativeSemantics = composeRule.onNodeWithTag("artifact_grounding_badge_b2")
            .fetchSemanticsNode()
            .config[SemanticsProperties.ContentDescription]
            .joinToString(" ")
        assertTrue(illustrativeSemantics.contains("Illustrative", ignoreCase = true))

        composeRule.onNodeWithTag("artifact_open_workspace_b1")
            .performScrollTo()
            .assertWidthIsAtLeast(48.dp)
            .assertHeightIsAtLeast(48.dp)

        // Cap at 12 blocks per turn
        assertEquals(0, composeRule.onAllNodesWithTag("rich_response_card_b13").fetchSemanticsNodes().size)
    }

    @Test
    fun `tapping Open Workspace emits exact ArtifactSelectionKey without disturbing draft text`() {
        var selectedKey: ArtifactSelectionKey? = null
        var draft by mutableStateOf("Existing unsent follow-up")

        val chartBlock = RichArtifactBlockUi.ChartBlockUi(
            blockId = "chart-rev",
            title = "Q3 Spend by Category",
            caption = "Aggregated from Q3 ledger",
            geometry = ChartGeometryKind.HORIZONTAL_BAR,
            series = listOf(
                ChartSeriesUi(
                    seriesId = "s1",
                    seriesName = "Spend",
                    unitOrCurrency = "USD",
                    points = listOf(
                        ChartPointUi("Travel", BigDecimal("55.00"), "55.00", count = 2),
                        ChartPointUi("Meals", BigDecimal("24.50"), "24.50", count = 3),
                    ),
                )
            ),
            unitOrCurrency = "USD",
            rowCount = 5,
            nullCount = 0,
            zeroCount = 0,
            provenance = ArtifactProvenanceFooterUi(
                observedSource = ObservedInferenceSource.ON_DEVICE,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                storageTier = StorageTier.NORMAL,
                sourceLineageSummary = "Budget_Q3.csv · rev 2 · 5 rows",
                sourceRecordId = "rec-1",
                sourceRevision = 2L,
                policyEpoch = 9L,
            ),
            availableTabs = listOf(ArtifactWorkspaceTabKind.CHART, ArtifactWorkspaceTabKind.TABLE, ArtifactWorkspaceTabKind.SOURCE),
        )

        composeRule.setContent {
            VaultLensTheme {
                HybridChatScreen(
                    state = ChatUiState(
                        activeChatId = "chat-42",
                        threads = listOf(ChatThreadSummaryUi("chat-42", "Budget Chat", false, "Now")),
                        turns = listOf(
                            ChatTurnUi(
                                turnId = "turn-9",
                                isUser = false,
                                markdownBody = "Here is the breakdown.",
                                isStreaming = false,
                                observedSource = ObservedInferenceSource.ON_DEVICE,
                                durationLabel = "88 ms",
                                citations = emptyList(),
                                attemptId = "attempt-3",
                                richBlocks = listOf(chartBlock),
                            )
                        ),
                        draftText = draft,
                    ),
                    onSelectThread = {},
                    onDraftChange = { draft = it },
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
                    onOpenArtifactWorkspace = { selectedKey = it },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chat_composer_input").performTextReplacement("Existing unsent follow-up!")
        composeRule.onNodeWithTag("artifact_open_workspace_chart-rev").performScrollTo().performClick()
        composeRule.waitForIdle()

        assertEquals(
            ArtifactSelectionKey(
                chatId = "chat-42",
                turnId = "turn-9",
                attemptId = "attempt-3",
                blockId = "chart-rev",
                policyEpoch = 9L,
                activeTab = ArtifactWorkspaceTabKind.CHART,
            ),
            selectedKey,
        )
        assertEquals("Existing unsent follow-up!", draft)
    }

    @Test
    fun `renders all seven rich artifact kinds and wraps cleanly at 2x font scale`() {
        val baseProvenance = ArtifactProvenanceFooterUi(
            observedSource = ObservedInferenceSource.ON_DEVICE,
            groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
            storageTier = StorageTier.NORMAL,
            sourceLineageSummary = "Ledger.csv · rev 4 · 10 rows",
            policyEpoch = 3L,
        )
        val tableBlock = RichArtifactBlockUi.DataTableBlockUi(
            blockId = "tbl-1",
            title = "Category Ledger",
            columns = listOf(
                DataTableColumnUi("Category", TableColumnTypeHint.TEXT),
                DataTableColumnUi("Total", TableColumnTypeHint.MONEY, unitOrCurrency = "USD"),
            ),
            rows = listOf(
                DataTableRowUi(0, listOf(DataTableCellUi("Travel", "Travel"), DataTableCellUi("55.00", "55.00", BigDecimal("55.00")))),
            ),
            totalRowCount = 1,
            provenance = baseProvenance,
            availableTabs = listOf(ArtifactWorkspaceTabKind.TABLE, ArtifactWorkspaceTabKind.SOURCE),
        )
        val sheetBlock = RichArtifactBlockUi.SheetViewBlockUi(
            blockId = "sheet-1",
            title = "Sheet Preview",
            activeSheetName = "Sheet1",
            columns = tableBlock.columns,
            rows = tableBlock.rows,
            totalRowCount = 1,
            provenance = baseProvenance,
            availableTabs = listOf(ArtifactWorkspaceTabKind.SHEET, ArtifactWorkspaceTabKind.TABLE),
        )
        val diagramBlock = RichArtifactBlockUi.DiagramBlockUi(
            blockId = "diag-1",
            title = "Approval Flow",
            diagramKind = DiagramKind.FLOWCHART,
            nodes = listOf(
                DiagramNodeUi("n1", "Local Classify"),
                DiagramNodeUi("n2", "Nano Inference"),
            ),
            edges = listOf(DiagramEdgeUi("n1", "n2", "route")),
            provenance = baseProvenance,
            availableTabs = listOf(ArtifactWorkspaceTabKind.DIAGRAM, ArtifactWorkspaceTabKind.OUTLINE),
        )
        val comparisonBlock = RichArtifactBlockUi.ComparisonCalloutBlockUi(
            blockId = "cmp-1",
            title = "Route Comparison",
            leftHeader = "On-Device",
            rightHeader = "Cloud",
            rows = listOf(ComparisonRowUi("Egress", "0 bytes", "Sanitized only")),
            provenance = baseProvenance,
            availableTabs = listOf(ArtifactWorkspaceTabKind.SUMMARY, ArtifactWorkspaceTabKind.TABLE),
        )
        val sourceBlock = RichArtifactBlockUi.SourcePreviewBlockUi(
            blockId = "src-1",
            title = "Receipt Excerpt",
            sourceId = "rec-9",
            sourceTitle = "Q3 Receipt",
            sourceKind = "NOTE",
            excerpt = "Travel reimbursement total 55.00 USD.",
            revision = 4L,
            egressPolicyLabel = "NEVER",
            page = 1,
            totalPages = 2,
            provenance = baseProvenance,
            availableTabs = listOf(ArtifactWorkspaceTabKind.SOURCE),
        )

        composeRule.setContent {
            val baseDensity = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(baseDensity.density, fontScale = 2.0f)) {
                VaultLensTheme {
                    HybridChatScreen(
                        state = ChatUiState(
                            activeChatId = "chat-2x",
                            threads = listOf(ChatThreadSummaryUi("chat-2x", "2x Scale", false, "Now")),
                            turns = listOf(
                                ChatTurnUi(
                                    turnId = "t-all",
                                    isUser = false,
                                    markdownBody = "All artifact kinds.",
                                    isStreaming = false,
                                    observedSource = ObservedInferenceSource.ON_DEVICE,
                                    durationLabel = "95 ms",
                                    citations = emptyList(),
                                    richBlocks = listOf(tableBlock, sheetBlock, diagramBlock, comparisonBlock, sourceBlock),
                                )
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
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("rich_response_card_tbl-1").assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_open_workspace_tbl-1")
            .performScrollTo()
            .assertHeightIsAtLeast(48.dp)
        composeRule.onNodeWithTag("rich_response_card_src-1").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithTag("artifact_open_workspace_src-1")
            .performScrollTo()
            .assertHeightIsAtLeast(48.dp)
    }

    private fun sampleKpiBlock(
        blockId: String,
        title: String,
        grounding: ArtifactGroundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
        observedSource: ObservedInferenceSource = ObservedInferenceSource.ON_DEVICE,
        tier: StorageTier = StorageTier.NORMAL,
    ) = RichArtifactBlockUi.KpiMetricsBlockUi(
        blockId = blockId,
        title = title,
        caption = "Deterministic summary",
        tiles = listOf(
            KpiTileUi(
                label = "Total Spend",
                formattedValue = "1240.50",
                exactValue = BigDecimal("1240.50"),
                unitOrCurrency = "USD",
                deltaLabel = "+4.2%",
            )
        ),
        provenance = ArtifactProvenanceFooterUi(
            observedSource = observedSource,
            groundingKind = grounding,
            storageTier = tier,
            sourceLineageSummary = "Budget_Q3.csv · rev 2 · 12 rows",
            sourceRecordId = "rec-budget",
            sourceRevision = 2L,
            policyEpoch = 4L,
        ),
        availableTabs = listOf(ArtifactWorkspaceTabKind.METRICS, ArtifactWorkspaceTabKind.TABLE, ArtifactWorkspaceTabKind.SOURCE),
    )
}
