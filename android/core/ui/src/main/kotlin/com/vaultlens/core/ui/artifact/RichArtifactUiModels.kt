package com.vaultlens.core.ui.artifact

import androidx.compose.runtime.Immutable
import com.vaultlens.core.contracts.ChartGeometryKind
import com.vaultlens.core.contracts.DiagramKind
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.TableColumnTypeHint
import com.vaultlens.core.contracts.Utf16Offsets
import java.math.BigDecimal

enum class ArtifactGroundingKind(val badgeLabel: String) {
    EXACT_BIG_DECIMAL("Exact · BigDecimal"),
    ILLUSTRATIVE_NON_COMPUTED("Illustrative · Non-Computed"),
}

enum class ArtifactWorkspaceTabKind(val displayLabel: String) {
    METRICS("Metrics"),
    CHART("Chart"),
    TABLE("Table"),
    SHEET("Sheet"),
    DIAGRAM("Diagram"),
    OUTLINE("Outline"),
    SUMMARY("Summary"),
    SOURCE("Source"),
    NOTE("Note"),
}

@Immutable
data class ArtifactSelectionKey(
    val chatId: String,
    val turnId: String,
    val attemptId: String,
    val blockId: String,
    val policyEpoch: Long,
    val activeTab: ArtifactWorkspaceTabKind? = null,
)

@Immutable
data class ArtifactProvenanceFooterUi(
    val observedSource: ObservedInferenceSource,
    val groundingKind: ArtifactGroundingKind,
    val groundingBadgeLabel: String = groundingKind.badgeLabel,
    val storageTier: StorageTier = StorageTier.NORMAL,
    val sourceLineageSummary: String? = null,
    val sourceRecordId: String? = null,
    val sourceRevision: Long? = null,
    val isTruncated: Boolean = false,
    val truncationNotice: String? = null,
    val policyEpoch: Long = 0L,
)

@Immutable
data class KpiTileUi(
    val label: String,
    val formattedValue: String,
    val exactValue: BigDecimal? = null,
    val unitOrCurrency: String? = null,
    val deltaLabel: String? = null,
    val coverageBadge: String? = null,
)

@Immutable
data class ChartPointUi(
    val label: String,
    val exactValue: BigDecimal,
    val formattedValue: String,
    val secondaryExactValue: BigDecimal? = null,
    val secondaryFormattedValue: String? = null,
    val count: Int = 1,
)

@Immutable
data class ChartSeriesUi(
    val seriesId: String,
    val seriesName: String,
    val unitOrCurrency: String? = null,
    val points: List<ChartPointUi>,
)

@Immutable
data class DataTableColumnUi(
    val name: String,
    val typeHint: TableColumnTypeHint,
    val unitOrCurrency: String? = null,
    val nullCount: Int = 0,
    val zeroCount: Int = 0,
)

@Immutable
data class DataTableCellUi(
    val rawText: String?,
    val formattedText: String,
    val numericValue: BigDecimal? = null,
    val isNull: Boolean = rawText == null,
)

@Immutable
data class DataTableRowUi(
    val rowIndex: Int,
    val cells: List<DataTableCellUi>,
)

@Immutable
data class SheetTabSummaryUi(
    val sheetId: String,
    val sheetName: String,
    val rowCount: Int,
    val columnCount: Int,
)

@Immutable
data class DiagramNodeUi(
    val nodeId: String,
    val label: String,
    val statusTag: String? = null,
    val rank: Int = 0,
    val lane: Int = 0,
)

@Immutable
data class DiagramEdgeUi(
    val fromNodeId: String,
    val toNodeId: String,
    val label: String? = null,
    val directed: Boolean = true,
)

@Immutable
data class ComparisonRowUi(
    val criterion: String,
    val leftValue: String,
    val rightValue: String,
)

@Immutable
sealed class RichArtifactBlockUi {
    abstract val blockId: String
    abstract val title: String
    abstract val caption: String?
    abstract val provenance: ArtifactProvenanceFooterUi
    abstract val availableTabs: List<ArtifactWorkspaceTabKind>

    val requiresSecureWindow: Boolean
        get() = provenance.storageTier == StorageTier.VAULT

    @Immutable
    data class KpiMetricsBlockUi(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val tiles: List<KpiTileUi>,
        override val provenance: ArtifactProvenanceFooterUi,
        override val availableTabs: List<ArtifactWorkspaceTabKind>,
    ) : RichArtifactBlockUi()

    @Immutable
    data class ChartBlockUi(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val geometry: ChartGeometryKind,
        val series: List<ChartSeriesUi>,
        val xAxisLabel: String? = null,
        val yAxisLabel: String? = null,
        val totalValue: BigDecimal? = null,
        val formattedTotal: String? = null,
        val unitOrCurrency: String? = null,
        val rowCount: Int = 0,
        val nullCount: Int = 0,
        val zeroCount: Int = 0,
        override val provenance: ArtifactProvenanceFooterUi,
        override val availableTabs: List<ArtifactWorkspaceTabKind>,
    ) : RichArtifactBlockUi()

    @Immutable
    data class DataTableBlockUi(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val columns: List<DataTableColumnUi>,
        val rows: List<DataTableRowUi>,
        val totalRowCount: Int,
        val inlinePreviewRowCount: Int = 8,
        val pageRowSize: Int = 100,
        val nullCount: Int = 0,
        val zeroCount: Int = 0,
        override val provenance: ArtifactProvenanceFooterUi,
        override val availableTabs: List<ArtifactWorkspaceTabKind>,
    ) : RichArtifactBlockUi()

    @Immutable
    data class SheetViewBlockUi(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val activeSheetName: String,
        val columns: List<DataTableColumnUi>,
        val rows: List<DataTableRowUi>,
        val totalRowCount: Int,
        val inlinePreviewRowCount: Int = 8,
        val inlineVisibleColumnCount: Int = 6,
        val pageRowSize: Int = 100,
        val workbookSheets: List<SheetTabSummaryUi> = emptyList(),
        override val provenance: ArtifactProvenanceFooterUi,
        override val availableTabs: List<ArtifactWorkspaceTabKind>,
    ) : RichArtifactBlockUi() {
        val canPageWorkbookSheets: Boolean
            get() = workbookSheets.size > 1
    }

    @Immutable
    data class DiagramBlockUi(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val diagramKind: DiagramKind,
        val nodes: List<DiagramNodeUi>,
        val edges: List<DiagramEdgeUi>,
        val defaultToOutline: Boolean = false,
        val fallbackNotice: String? = null,
        override val provenance: ArtifactProvenanceFooterUi,
        override val availableTabs: List<ArtifactWorkspaceTabKind>,
    ) : RichArtifactBlockUi()

    @Immutable
    data class ComparisonCalloutBlockUi(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val leftHeader: String,
        val rightHeader: String,
        val rows: List<ComparisonRowUi>,
        override val provenance: ArtifactProvenanceFooterUi,
        override val availableTabs: List<ArtifactWorkspaceTabKind>,
    ) : RichArtifactBlockUi()

    @Immutable
    data class SourcePreviewBlockUi(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val sourceId: String,
        val sourceTitle: String,
        val sourceKind: String,
        val excerpt: String,
        val revision: Long,
        val egressPolicyLabel: String,
        val page: Int? = null,
        val totalPages: Int? = null,
        val isPartialImport: Boolean = false,
        val highlightOffsets: Utf16Offsets? = null,
        val isEditableNote: Boolean = false,
        override val provenance: ArtifactProvenanceFooterUi,
        override val availableTabs: List<ArtifactWorkspaceTabKind>,
    ) : RichArtifactBlockUi()
}

@Immutable
data class ArtifactWorkspaceUiState(
    val isOpen: Boolean = false,
    val selection: ArtifactSelectionKey? = null,
    val turnBlocks: List<RichArtifactBlockUi> = emptyList(),
    val activeBlock: RichArtifactBlockUi? = null,
    val activeTab: ArtifactWorkspaceTabKind? = null,
    val isFullscreenOverride: Boolean = false,
    val actionFeedback: String? = null,
)

internal fun ObservedInferenceSource.displayLabel(): String = when (this) {
    ObservedInferenceSource.ON_DEVICE -> "On-Device"
    ObservedInferenceSource.IN_CLOUD -> "Gemini Cloud"
    ObservedInferenceSource.UNKNOWN -> "Local"
}
