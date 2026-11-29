package com.vaultlens.core.ui.artifact

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.Density
import com.vaultlens.core.contracts.DiagramKind
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.Utf16Offsets
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.math.BigDecimal

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h915dp")
class DiagramAndEvidenceCardsTest {

    @get:Rule
    val composeRule = createComposeRule()

    private fun sampleProvenance(
        grounding: ArtifactGroundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
        source: ObservedInferenceSource = ObservedInferenceSource.ON_DEVICE,
        tier: StorageTier = StorageTier.NORMAL,
        lineage: String? = "Q3_Budget.csv · rev 2 · 142 rows",
    ) = ArtifactProvenanceFooterUi(
        observedSource = source,
        groundingKind = grounding,
        storageTier = tier,
        sourceLineageSummary = lineage,
        sourceRecordId = "rec-1",
        sourceRevision = 2L,
        policyEpoch = 4L,
    )

    @Test
    fun `ResponseDiagramCard renders FLOWCHART nodes, zoom controls, and toggles cleanly to Outline`() {
        var workspaceOpenedForId: String? = null
        val block = RichArtifactBlockUi.DiagramBlockUi(
            blockId = "diag-flow",
            title = "Local Approval Flow",
            caption = "Bounded DAG",
            diagramKind = DiagramKind.FLOWCHART,
            nodes = listOf(
                DiagramNodeUi("n1", "Ingest CSV", statusTag = "ok", rank = 0, lane = 0),
                DiagramNodeUi("n2", "Policy Check", statusTag = "review", rank = 1, lane = 0),
                DiagramNodeUi("n3", "Render Chart", statusTag = "ok", rank = 2, lane = 0),
            ),
            edges = listOf(
                DiagramEdgeUi("n1", "n2", label = "validate"),
                DiagramEdgeUi("n2", "n3", label = "allow"),
            ),
            provenance = sampleProvenance(grounding = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED),
            availableTabs = listOf(ArtifactWorkspaceTabKind.DIAGRAM, ArtifactWorkspaceTabKind.OUTLINE),
        )

        composeRule.setContent {
            VaultLensTheme {
                ResponseDiagramCard(
                    block = block,
                    onOpenWorkspace = { workspaceOpenedForId = it.blockId },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Local Approval Flow").assertIsDisplayed()
        composeRule.onNodeWithText("Flowchart").assertIsDisplayed()
        composeRule.onNodeWithTag("diagram_mode_diagram_diag-flow").assertIsSelected()
        composeRule.onNodeWithText("Ingest CSV").assertIsDisplayed()
        composeRule.onNodeWithText("Policy Check").assertIsDisplayed()
        composeRule.onNodeWithText("Render Chart").assertIsDisplayed()
        composeRule.onNodeWithTag("diagram_edge_label_diag-flow_0").assertIsDisplayed()

        // Zoom +, -, Fit controls update zoom readout within bounded [60%, 250%]
        composeRule.onNodeWithTag("diagram_zoom_label_diag-flow").assertIsDisplayed()
        composeRule.onNodeWithText("100%").assertIsDisplayed()
        composeRule.onNodeWithTag("diagram_zoom_in_diag-flow").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("125%").assertIsDisplayed()
        composeRule.onNodeWithTag("diagram_zoom_out_diag-flow").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("100%").assertIsDisplayed()
        composeRule.onNodeWithTag("diagram_zoom_in_diag-flow").performClick()
        composeRule.onNodeWithTag("diagram_zoom_fit_diag-flow").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("100%").assertIsDisplayed()

        // Toggle to Outline
        composeRule.onNodeWithTag("diagram_mode_outline_diag-flow").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("diagram_mode_outline_diag-flow").assertIsSelected()
        composeRule.onNodeWithTag("diagram_outline_list_diag-flow").assertIsDisplayed()
        composeRule.onNodeWithText("Ingest CSV -> Policy Check", substring = true).assertIsDisplayed()

        // Open Workspace callback
        composeRule.onNodeWithTag("artifact_open_workspace_diag-flow").performClick()
        assertEquals("diag-flow", workspaceOpenedForId)
    }

    @Test
    fun `ResponseDiagramCard renders SEQUENCE diagram lifelines and edges cleanly`() {
        val block = RichArtifactBlockUi.DiagramBlockUi(
            blockId = "diag-seq",
            title = "Sanitize 3-Pass Sequence",
            diagramKind = DiagramKind.SEQUENCE,
            nodes = listOf(
                DiagramNodeUi("u", "Device", rank = 0, lane = 0),
                DiagramNodeUi("c", "Cloud Bridge", rank = 0, lane = 1),
            ),
            edges = listOf(
                DiagramEdgeUi("u", "c", label = "Public Question"),
                DiagramEdgeUi("c", "u", label = "Redacted Reply"),
            ),
            provenance = sampleProvenance(grounding = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED),
            availableTabs = listOf(ArtifactWorkspaceTabKind.DIAGRAM, ArtifactWorkspaceTabKind.OUTLINE),
        )

        composeRule.setContent {
            VaultLensTheme {
                ResponseDiagramCard(block = block)
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Sanitize 3-Pass Sequence").assertIsDisplayed()
        composeRule.onNodeWithText("Device").assertIsDisplayed()
        composeRule.onNodeWithText("Cloud Bridge").assertIsDisplayed()
        composeRule.onNodeWithTag("diagram_canvas_diag-seq").assertIsDisplayed()
    }

    @Test
    fun `ResponseDiagramCard defaults cyclic or invalid graph safely to Outline without throwing`() {
        val cyclicBlock = RichArtifactBlockUi.DiagramBlockUi(
            blockId = "diag-cycle",
            title = "Cyclic Graph",
            diagramKind = DiagramKind.FLOWCHART,
            nodes = listOf(
                DiagramNodeUi("a", "Node Alpha"),
                DiagramNodeUi("b", "Node Beta"),
            ),
            edges = listOf(
                DiagramEdgeUi("a", "b", label = "forward"),
                DiagramEdgeUi("b", "a", label = "back-edge"),
            ),
            defaultToOutline = false, // Even if caller didn't pre-flag it, card detects cycle!
            provenance = sampleProvenance(grounding = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED),
            availableTabs = listOf(ArtifactWorkspaceTabKind.OUTLINE),
        )

        composeRule.setContent {
            VaultLensTheme {
                ResponseDiagramCard(block = cyclicBlock)
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("diagram_fallback_banner_diag-cycle").assertIsDisplayed()
        composeRule.onNodeWithTag("diagram_mode_outline_diag-cycle").assertIsSelected()
        composeRule.onNodeWithTag("diagram_mode_diagram_diag-cycle").assertIsNotEnabled()
        composeRule.onNodeWithTag("diagram_outline_list_diag-cycle").assertIsDisplayed()
        composeRule.onNodeWithText("Node Alpha -> Node Beta", substring = true).assertIsDisplayed()
    }

    @Test
    fun `KpiMetricStripCard displays exact tnum values, units, and Exact vs Illustrative badges`() {
        val exactKpi = RichArtifactBlockUi.KpiMetricsBlockUi(
            blockId = "kpi-exact",
            title = "Q3 Spend Summary",
            tiles = listOf(
                KpiTileUi(
                    label = "Total Spend",
                    formattedValue = "1,240.50",
                    exactValue = BigDecimal("1240.50"),
                    unitOrCurrency = "USD",
                    deltaLabel = "+4.2%",
                    coverageBadge = "142 rows",
                ),
                KpiTileUi(
                    label = "Null Cells",
                    formattedValue = "3",
                    exactValue = BigDecimal("3"),
                    coverageBadge = "omitted",
                ),
            ),
            provenance = sampleProvenance(grounding = ArtifactGroundingKind.EXACT_BIG_DECIMAL),
            availableTabs = listOf(ArtifactWorkspaceTabKind.METRICS, ArtifactWorkspaceTabKind.TABLE),
        )
        val illustrativeKpi = RichArtifactBlockUi.KpiMetricsBlockUi(
            blockId = "kpi-ill",
            title = "Conceptual Target",
            tiles = listOf(
                KpiTileUi(label = "Target Margin", formattedValue = "18.0", unitOrCurrency = "%"),
            ),
            provenance = sampleProvenance(
                grounding = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED,
                source = ObservedInferenceSource.IN_CLOUD,
                lineage = null,
            ),
            availableTabs = listOf(ArtifactWorkspaceTabKind.METRICS),
        )

        composeRule.setContent {
            VaultLensTheme {
                CompositionLocalProvider(LocalDensity provides Density(density = 1f, fontScale = 2.0f)) {
                    Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                        KpiMetricStripCard(block = exactKpi)
                        KpiMetricStripCard(block = illustrativeKpi)
                    }
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Q3 Spend Summary").assertIsDisplayed()
        composeRule.onNodeWithText("1,240.50").assertIsDisplayed()
        composeRule.onNodeWithText("USD").assertIsDisplayed()
        composeRule.onNodeWithText("+4.2%").assertIsDisplayed()
        composeRule.onNodeWithText("Exact · BigDecimal").assertIsDisplayed()

        composeRule.onNodeWithText("Conceptual Target").assertIsDisplayed()
        composeRule.onNodeWithText("18.0").assertIsDisplayed()
        composeRule.onNodeWithText("Illustrative · Non-Computed").assertIsDisplayed()
    }

    @Test
    fun `ComparisonCalloutCard renders criteria comparison rows`() {
        val block = RichArtifactBlockUi.ComparisonCalloutBlockUi(
            blockId = "cmp-1",
            title = "Storage Tier Comparison",
            leftHeader = "NORMAL",
            rightHeader = "VAULT",
            rows = listOf(
                ComparisonRowUi("Encryption", "App DB", "AES-256-GCM"),
                ComparisonRowUi("Cloud AI", "Review Gated", "Blocked"),
            ),
            provenance = sampleProvenance(grounding = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED),
            availableTabs = listOf(ArtifactWorkspaceTabKind.SUMMARY, ArtifactWorkspaceTabKind.TABLE),
        )

        composeRule.setContent {
            VaultLensTheme {
                ComparisonCalloutCard(block = block)
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Storage Tier Comparison").assertIsDisplayed()
        composeRule.onNodeWithText("Encryption").assertIsDisplayed()
        composeRule.onNodeWithText("AES-256-GCM").assertIsDisplayed()
        composeRule.onNodeWithText("Blocked").assertIsDisplayed()
    }

    @Test
    fun `SourcePreviewCard invokes host inspect callback when active and disables with Unavailable when stale`() {
        var inspectedSourceId: String? = null
        var openedNoteId: String? = null

        val activeSource = RichArtifactBlockUi.SourcePreviewBlockUi(
            blockId = "src-active",
            title = "Receipt Excerpt",
            sourceId = "rec-receipt-42",
            sourceTitle = "October Travel Receipt",
            sourceKind = "RECEIPT",
            excerpt = "Flight SFO to SEA total USD 340.00 approved.",
            revision = 3L,
            egressPolicyLabel = "Never Egress",
            page = 2,
            totalPages = 5,
            isPartialImport = true,
            highlightOffsets = Utf16Offsets(start = 18L, end = 36L),
            isEditableNote = true,
            provenance = sampleProvenance(
                grounding = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                tier = StorageTier.NORMAL,
            ),
            availableTabs = listOf(ArtifactWorkspaceTabKind.SOURCE, ArtifactWorkspaceTabKind.NOTE),
        )

        val staleSource = activeSource.copy(
            blockId = "src-stale",
            sourceId = "rec-stale-99",
            sourceTitle = "Superseded Memo",
            revision = 7L,
            egressPolicyLabel = "VAULT",
            page = null,
            totalPages = null,
            isPartialImport = false,
            isEditableNote = false,
            provenance = sampleProvenance(tier = StorageTier.VAULT),
        )

        composeRule.setContent {
            VaultLensTheme {
                Column(modifier = Modifier.verticalScroll(rememberScrollState())) {
                    SourcePreviewCard(
                        block = activeSource,
                        isStaleOrRestricted = false,
                        onInspectSource = { inspectedSourceId = it },
                        onOpenNote = { openedNoteId = it },
                    )
                    SourcePreviewCard(
                        block = staleSource,
                        isStaleOrRestricted = true,
                        onInspectSource = { inspectedSourceId = it },
                    )
                }
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("October Travel Receipt").assertIsDisplayed()
        composeRule.onNodeWithText("Never Egress").assertIsDisplayed()
        composeRule.onNodeWithText("Page 2 of 5").assertIsDisplayed()
        composeRule.onNodeWithText("RECEIPT · rev 3").assertIsDisplayed()
        composeRule.onNodeWithText("Partial import: first 100 pages indexed").assertIsDisplayed()

        composeRule.onNodeWithTag("source_preview_inspect_btn_src-active").assertIsEnabled()
        composeRule.onNodeWithTag("source_preview_inspect_btn_src-active").performClick()
        assertEquals("rec-receipt-42", inspectedSourceId)

        composeRule.onNodeWithTag("source_preview_open_note_btn_src-active").assertIsEnabled()
        composeRule.onNodeWithTag("source_preview_open_note_btn_src-active").performClick()
        assertEquals("rec-receipt-42", openedNoteId)

        // Stale / restricted card disables action with "Unavailable"
        composeRule.onNodeWithTag("source_preview_inspect_btn_src-stale").performScrollTo().assertIsNotEnabled()
        composeRule.onNodeWithTag("source_preview_unavailable_banner_src-stale").performScrollTo().assertIsDisplayed()
        composeRule.onNodeWithText("Unavailable").assertIsDisplayed()
    }

    @Test
    fun `ResponseDiagramCard falls back to Outline when node count exceeds 24 cap`() {
        val oversizedNodes = (1..25).map { idx ->
            DiagramNodeUi(nodeId = "n$idx", label = "Step $idx")
        }
        val block = RichArtifactBlockUi.DiagramBlockUi(
            blockId = "diag-oversized",
            title = "Oversized Diagram",
            diagramKind = DiagramKind.HIERARCHY,
            nodes = oversizedNodes,
            edges = emptyList(),
            provenance = sampleProvenance(grounding = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED),
            availableTabs = listOf(ArtifactWorkspaceTabKind.OUTLINE),
        )

        composeRule.setContent {
            VaultLensTheme {
                ResponseDiagramCard(block = block)
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("diagram_fallback_banner_diag-oversized").assertIsDisplayed()
        composeRule.onNodeWithTag("diagram_mode_outline_diag-oversized").assertIsSelected()
        composeRule.onNodeWithTag("diagram_mode_diagram_diag-oversized").assertIsNotEnabled()
    }
}
