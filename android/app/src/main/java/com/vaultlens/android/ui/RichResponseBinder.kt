package com.vaultlens.android.ui

import androidx.compose.runtime.Immutable
import com.vaultlens.core.ai.ChatRunEvent
import com.vaultlens.core.ai.ChatRunKey
import com.vaultlens.core.contracts.ChartGeometryKind
import com.vaultlens.core.contracts.DiagramEdgeProposal
import com.vaultlens.core.contracts.DiagramKind
import com.vaultlens.core.contracts.DiagramNodeProposal
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.ProposalGroundingMode
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RichProposalCaps
import com.vaultlens.core.contracts.RichProposalValidationResult
import com.vaultlens.core.contracts.RichResponseEnvelopeProposal
import com.vaultlens.core.contracts.RichResponseProposal
import com.vaultlens.core.contracts.RichResponseProposalValidator
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.contracts.TableColumnTypeHint
import com.vaultlens.core.contracts.Utf16Offsets
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultSession
import com.vaultlens.core.policy.PolicyEvaluator
import com.vaultlens.core.storage.VaultLensDatabase
import com.vaultlens.core.tools.AnalyticsQueryPlan
import com.vaultlens.core.tools.ChartDataset
import com.vaultlens.core.tools.CsvColumnSchema
import com.vaultlens.core.tools.CsvColumnType
import com.vaultlens.core.tools.CsvDatasetParser
import com.vaultlens.core.tools.CsvParsedTable
import com.vaultlens.core.tools.DeterministicAnalyticsEngine
import com.vaultlens.core.tools.EvidenceTable
import com.vaultlens.core.tools.OpaqueEvidenceHandle
import com.vaultlens.core.ui.analytics.SheetPageDataUi
import com.vaultlens.core.ui.artifact.ArtifactGroundingKind
import com.vaultlens.core.ui.artifact.ArtifactProvenanceFooterUi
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
import com.vaultlens.core.ui.artifact.SheetTabSummaryUi
import java.math.BigDecimal

data class AuthorizedSheetTab(
    val sheetId: String,
    val sheetName: String,
    val table: CsvParsedTable,
)

interface AuthorizedWorkbookFacade {
    val sheets: List<AuthorizedSheetTab>
}

data class DeterministicDatasetBinding(
    val handle: String,
    val profileId: String,
    val policyEpoch: Long,
    val sourceRecordId: String,
    val sourceTitle: String,
    val sourceRevision: Long,
    val storageTier: StorageTier = StorageTier.NORMAL,
    val chartDataset: ChartDataset? = null,
    val parsedTable: CsvParsedTable? = null,
    val queryPlan: AnalyticsQueryPlan? = null,
    val workbookFacade: AuthorizedWorkbookFacade? = null,
)

@Immutable
data class RichResponseBindOutcome(
    val safeMarkdownBody: String,
    val boundBlocks: List<RichArtifactBlockUi>,
    val rejectedBlockIds: List<String> = emptyList(),
    val requiresSecureWindow: Boolean = boundBlocks.any { it.requiresSecureWindow },
)

@Immutable
data class ArtifactActionOutcome(
    val allowed: Boolean,
    val payload: String? = null,
    val notice: String,
    val deniedReason: String? = null,
    val savedRecordId: String? = null,
    val effectivePolicy: RecordPolicy? = null,
)

/**
 * Host-side gate and authorization binder for completed AI turns.
 *
 * Enforces:
 * - Feature-flag gate (`richResponsesEnabled == false` emits zero blocks)
 * - Complete-turn-only binding (`ChatRunEvent.Completed` matching active `(profileId, chatId, turnId, attemptId, policyEpoch)`)
 * - Re-verification of opaque handles against `EvidenceTable`, canonical Room revisions, and active `VaultAccessScope`
 * - Exact `BigDecimal` host dataset binding (never extracting numbers from model prose)
 * - Capability-accurate `ArtifactWorkspaceTabKind` lists per bound block
 */
class RichResponseBinder(
    private val db: VaultLensDatabase,
    private val vaultSession: VaultSession,
    private val activeEpochProvider: () -> Long,
) {

    private data class VerifiedCanonicalSource(
        val recordId: String,
        val title: String,
        val kind: String,
        val revision: Long,
        val storageTier: StorageTier,
        val egressPolicyLabel: String,
        val fullText: String,
    )

    suspend fun bind(
        richResponsesEnabled: Boolean,
        event: ChatRunEvent,
        expectedKey: ChatRunKey? = null,
        proposal: RichResponseEnvelopeProposal? = null,
        evidenceTable: EvidenceTable? = null,
        datasetBindings: Map<String, DeterministicDatasetBinding> = emptyMap(),
        vaultAccess: VaultAccessScope? = null,
    ): RichResponseBindOutcome {
        if (event !is ChatRunEvent.Completed) {
            val preview = when (event) {
                is ChatRunEvent.Generating -> stripRichProposalFence(event.previewText)
                is ChatRunEvent.Cancelled -> stripRichProposalFence(event.partialText)
                else -> ""
            }
            return RichResponseBindOutcome(safeMarkdownBody = preview, boundBlocks = emptyList())
        }

        val (cleanProse, fencedRawJson) = extractFence(event.finalText)
        if (!richResponsesEnabled) {
            return RichResponseBindOutcome(
                safeMarkdownBody = cleanProse,
                boundBlocks = emptyList(),
            )
        }

        val currentEpoch = activeEpochProvider()
        if (expectedKey != null && event.key != expectedKey) {
            return RichResponseBindOutcome(safeMarkdownBody = cleanProse, boundBlocks = emptyList())
        }
        if (event.key.policyEpoch != currentEpoch) {
            return RichResponseBindOutcome(safeMarkdownBody = cleanProse, boundBlocks = emptyList())
        }

        val candidateEnvelope = proposal ?: fencedRawJson?.let { raw ->
            when (val parsed = RichResponseProposalValidator.parseAndValidate(raw)) {
                is RichProposalValidationResult.Valid -> parsed.envelope
                is RichProposalValidationResult.Rejected -> null
            }
        } ?: return RichResponseBindOutcome(safeMarkdownBody = cleanProse, boundBlocks = emptyList())

        val validated = RichResponseProposalValidator.validate(candidateEnvelope)
        if (validated !is RichProposalValidationResult.Valid) {
            val fallback = cleanProse.ifBlank { candidateEnvelope.toPlainMarkdownFallback() }
            return RichResponseBindOutcome(
                safeMarkdownBody = fallback,
                boundBlocks = emptyList(),
                rejectedBlockIds = candidateEnvelope.blocks.map { it.blockId },
            )
        }

        val citationLookup = event.citations.associateBy { it.handle }
        val boundBlocks = mutableListOf<RichArtifactBlockUi>()
        val rejectedIds = mutableListOf<String>()

        for (blockProposal in validated.envelope.blocks.take(RichProposalCaps.MAX_BLOCKS_PER_TURN)) {
            val bound = bindSingleBlock(
                block = blockProposal,
                key = event.key,
                observedSource = event.trace.observedSource,
                currentEpoch = currentEpoch,
                evidenceTable = evidenceTable,
                citationLookup = citationLookup,
                datasetBindings = datasetBindings,
                vaultAccess = vaultAccess,
            )
            if (bound != null) {
                boundBlocks += bound
            } else {
                rejectedIds += blockProposal.blockId
            }
        }

        // Re-check epoch and Vault access after suspending canonical DB queries before releasing UI models
        if (activeEpochProvider() != currentEpoch) {
            return RichResponseBindOutcome(
                safeMarkdownBody = cleanProse,
                boundBlocks = emptyList(),
                rejectedBlockIds = validated.envelope.blocks.map { it.blockId },
            )
        }
        if (boundBlocks.any { it.requiresSecureWindow } &&
            (vaultAccess == null || !vaultSession.isCurrent(vaultAccess, currentEpoch))
        ) {
            val safeNonVault = boundBlocks.filterNot { it.requiresSecureWindow }
            val vaultIds = boundBlocks.filter { it.requiresSecureWindow }.map { it.blockId }
            return RichResponseBindOutcome(
                safeMarkdownBody = cleanProse,
                boundBlocks = safeNonVault,
                rejectedBlockIds = rejectedIds + vaultIds,
            )
        }

        val finalMarkdown = if (cleanProse.isNotBlank()) {
            cleanProse
        } else if (boundBlocks.isEmpty()) {
            validated.envelope.toPlainMarkdownFallback()
        } else {
            cleanProse
        }

        return RichResponseBindOutcome(
            safeMarkdownBody = finalMarkdown,
            boundBlocks = boundBlocks,
            rejectedBlockIds = rejectedIds,
        )
    }

    private suspend fun bindSingleBlock(
        block: RichResponseProposal,
        key: ChatRunKey,
        observedSource: ObservedInferenceSource,
        currentEpoch: Long,
        evidenceTable: EvidenceTable?,
        citationLookup: Map<String, OpaqueEvidenceHandle>,
        datasetBindings: Map<String, DeterministicDatasetBinding>,
        vaultAccess: VaultAccessScope?,
    ): RichArtifactBlockUi? = when (block) {
        is RichResponseProposal.KpiMetricsProposal -> bindKpi(
            block, key, observedSource, currentEpoch, evidenceTable, citationLookup, datasetBindings, vaultAccess
        )
        is RichResponseProposal.ChartProposal -> bindChart(
            block, key, observedSource, currentEpoch, evidenceTable, citationLookup, datasetBindings, vaultAccess
        )
        is RichResponseProposal.DataTableProposal -> bindDataTable(
            block, key, observedSource, currentEpoch, evidenceTable, citationLookup, datasetBindings, vaultAccess
        )
        is RichResponseProposal.SheetViewProposal -> bindSheetView(
            block, key, observedSource, currentEpoch, evidenceTable, citationLookup, datasetBindings, vaultAccess
        )
        is RichResponseProposal.DiagramProposal -> bindDiagram(
            block, key, observedSource, currentEpoch, evidenceTable, citationLookup, vaultAccess
        )
        is RichResponseProposal.ComparisonCalloutProposal -> bindComparison(
            block, key, observedSource, currentEpoch, evidenceTable, citationLookup, datasetBindings, vaultAccess
        )
        is RichResponseProposal.SourcePreviewProposal -> bindSourcePreview(
            block, key, observedSource, currentEpoch, evidenceTable, citationLookup, vaultAccess
        )
    }

    private suspend fun bindKpi(
        block: RichResponseProposal.KpiMetricsProposal,
        key: ChatRunKey,
        observedSource: ObservedInferenceSource,
        currentEpoch: Long,
        evidenceTable: EvidenceTable?,
        citationLookup: Map<String, OpaqueEvidenceHandle>,
        datasetBindings: Map<String, DeterministicDatasetBinding>,
        vaultAccess: VaultAccessScope?,
    ): RichArtifactBlockUi.KpiMetricsBlockUi? {
        val verifiedSource = block.evidenceHandle?.let { handle ->
            resolveAndVerifyEvidenceHandle(handle, key.profileId, currentEpoch, evidenceTable, citationLookup, vaultAccess)
                ?: return null
        }

        if (block.groundingMode == ProposalGroundingMode.EXACT_BIG_DECIMAL) {
            val resolvedDataset = resolveVerifiedDatasetBinding(
                handle = block.resultHandle ?: block.evidenceHandle ?: return null,
                profileId = key.profileId,
                currentEpoch = currentEpoch,
                datasetBindings = datasetBindings,
                vaultAccess = vaultAccess,
            ) ?: return null

            if (verifiedSource != null &&
                (verifiedSource.recordId != resolvedDataset.first.sourceRecordId ||
                    verifiedSource.revision != resolvedDataset.first.sourceRevision)
            ) {
                return null
            }

            val chart = resolvedDataset.second ?: return null
            val tiles = if (block.tiles.isEmpty()) {
                buildDefaultKpiTiles(chart)
            } else {
                block.tiles.take(RichProposalCaps.MAX_KPI_TILES).map { tileProposal ->
                    val exact = resolveMetricBigDecimal(
                        binding = resolvedDataset.first,
                        chart = chart,
                        metricKey = tileProposal.metricKey,
                        label = tileProposal.label,
                    ) ?: return null
                    val unit = tileProposal.unitOrCurrency ?: chart.currency
                    KpiTileUi(
                        label = tileProposal.label,
                        formattedValue = formatExactBigDecimal(exact),
                        exactValue = exact,
                        unitOrCurrency = unit,
                        deltaLabel = tileProposal.deltaLabel,
                        coverageBadge = if (chart.nullCount > 0) "${chart.nullCount} nulls" else null,
                    )
                }
            }
            if (tiles.isEmpty()) return null

            val provenance = buildDatasetProvenance(
                observedSource = observedSource,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                binding = resolvedDataset.first,
                rowCount = chart.rowCount,
                nullCount = chart.nullCount,
                truncated = chart.truncated,
                policyEpoch = currentEpoch,
            )
            val tabs = buildList {
                add(ArtifactWorkspaceTabKind.METRICS)
                add(ArtifactWorkspaceTabKind.TABLE)
                add(ArtifactWorkspaceTabKind.SOURCE)
            }
            return RichArtifactBlockUi.KpiMetricsBlockUi(
                blockId = block.blockId,
                title = block.title,
                caption = block.caption,
                tiles = tiles,
                provenance = provenance,
                availableTabs = tabs,
            )
        }

        val tiles = block.tiles.take(RichProposalCaps.MAX_KPI_TILES).map { tile ->
            val raw = tile.illustrativeValue ?: return null
            val bd = runCatching { BigDecimal(raw.trim()) }.getOrElse { return null }
            KpiTileUi(
                label = tile.label,
                formattedValue = formatExactBigDecimal(bd),
                exactValue = bd,
                unitOrCurrency = tile.unitOrCurrency,
                deltaLabel = tile.deltaLabel,
            )
        }
        val provenance = buildSourceOrIllustrativeProvenance(
            observedSource = observedSource,
            groundingKind = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED,
            source = verifiedSource,
            policyEpoch = currentEpoch,
        )
        val tabs = buildList {
            add(ArtifactWorkspaceTabKind.METRICS)
            add(ArtifactWorkspaceTabKind.TABLE)
            if (verifiedSource != null) add(ArtifactWorkspaceTabKind.SOURCE)
        }
        return RichArtifactBlockUi.KpiMetricsBlockUi(
            blockId = block.blockId,
            title = block.title,
            caption = block.caption,
            tiles = tiles,
            provenance = provenance,
            availableTabs = tabs,
        )
    }

    private suspend fun bindChart(
        block: RichResponseProposal.ChartProposal,
        key: ChatRunKey,
        observedSource: ObservedInferenceSource,
        currentEpoch: Long,
        evidenceTable: EvidenceTable?,
        citationLookup: Map<String, OpaqueEvidenceHandle>,
        datasetBindings: Map<String, DeterministicDatasetBinding>,
        vaultAccess: VaultAccessScope?,
    ): RichArtifactBlockUi.ChartBlockUi? {
        val verifiedSource = block.evidenceHandle?.let { handle ->
            resolveAndVerifyEvidenceHandle(handle, key.profileId, currentEpoch, evidenceTable, citationLookup, vaultAccess)
                ?: return null
        }

        if (block.groundingMode == ProposalGroundingMode.EXACT_BIG_DECIMAL) {
            val (binding, chart) = resolveVerifiedDatasetBinding(
                handle = block.resultHandle ?: block.evidenceHandle ?: return null,
                profileId = key.profileId,
                currentEpoch = currentEpoch,
                datasetBindings = datasetBindings,
                vaultAccess = vaultAccess,
            ) ?: return null

            if (verifiedSource != null &&
                (verifiedSource.recordId != binding.sourceRecordId || verifiedSource.revision != binding.sourceRevision)
            ) {
                return null
            }
            val dataset = chart ?: return null
            if (dataset.series.isEmpty() || dataset.series.size > RichProposalCaps.MAX_CHART_POINTS) {
                return null
            }

            val points = dataset.series.map { pt ->
                ChartPointUi(
                    label = pt.label,
                    exactValue = pt.value,
                    formattedValue = formatExactBigDecimal(pt.value),
                    count = pt.count,
                )
            }
            val effectiveGeometry = normalizeChartGeometry(block.geometry, points, dataset.totalValue)
            val seriesUi = ChartSeriesUi(
                seriesId = "${block.blockId}_s0",
                seriesName = dataset.title,
                unitOrCurrency = dataset.currency,
                points = points,
            )
            val provenance = buildDatasetProvenance(
                observedSource = observedSource,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                binding = binding,
                rowCount = dataset.rowCount,
                nullCount = dataset.nullCount,
                truncated = dataset.truncated,
                policyEpoch = currentEpoch,
            )
            val tabs = buildList {
                add(ArtifactWorkspaceTabKind.CHART)
                add(ArtifactWorkspaceTabKind.TABLE)
                add(ArtifactWorkspaceTabKind.SOURCE)
            }
            return RichArtifactBlockUi.ChartBlockUi(
                blockId = block.blockId,
                title = block.title,
                caption = block.caption,
                geometry = effectiveGeometry,
                series = listOf(seriesUi),
                xAxisLabel = block.xAxisLabel,
                yAxisLabel = block.yAxisLabel,
                totalValue = dataset.totalValue,
                formattedTotal = dataset.totalValue?.let(::formatExactBigDecimal),
                unitOrCurrency = dataset.currency,
                rowCount = dataset.rowCount,
                nullCount = dataset.nullCount,
                zeroCount = dataset.zeroCount,
                provenance = provenance,
                availableTabs = tabs,
            )
        }

        val mappedSeries = block.series.take(RichProposalCaps.MAX_CHART_SERIES).mapIndexed { idx, s ->
            val pts = s.points.take(RichProposalCaps.MAX_CHART_POINTS).map { p ->
                val exact = runCatching { BigDecimal(p.illustrativeValue.trim()) }.getOrElse { return null }
                val sec = p.secondaryIllustrativeValue?.let { sv ->
                    runCatching { BigDecimal(sv.trim()) }.getOrElse { return null }
                }
                ChartPointUi(
                    label = p.label,
                    exactValue = exact,
                    formattedValue = formatExactBigDecimal(exact),
                    secondaryExactValue = sec,
                    secondaryFormattedValue = sec?.let(::formatExactBigDecimal),
                )
            }
            ChartSeriesUi(
                seriesId = "${block.blockId}_s$idx",
                seriesName = s.seriesName,
                unitOrCurrency = s.unitOrCurrency,
                points = pts,
            )
        }
        val allPoints = mappedSeries.flatMap { it.points }
        if (allPoints.isEmpty() || allPoints.size > RichProposalCaps.MAX_CHART_POINTS) return null
        val sum = allPoints.fold(BigDecimal.ZERO) { acc, p -> acc.add(p.exactValue) }
        val effectiveGeometry = normalizeChartGeometry(
            requested = block.geometry,
            points = if (mappedSeries.size == 1) mappedSeries.single().points else allPoints,
            total = if (mappedSeries.size == 1) sum else null,
        )
        val provenance = buildSourceOrIllustrativeProvenance(
            observedSource = observedSource,
            groundingKind = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED,
            source = verifiedSource,
            policyEpoch = currentEpoch,
        )
        val tabs = buildList {
            add(ArtifactWorkspaceTabKind.CHART)
            add(ArtifactWorkspaceTabKind.TABLE)
            if (verifiedSource != null) add(ArtifactWorkspaceTabKind.SOURCE)
        }
        return RichArtifactBlockUi.ChartBlockUi(
            blockId = block.blockId,
            title = block.title,
            caption = block.caption,
            geometry = effectiveGeometry,
            series = mappedSeries,
            xAxisLabel = block.xAxisLabel,
            yAxisLabel = block.yAxisLabel,
            rowCount = allPoints.size,
            provenance = provenance,
            availableTabs = tabs,
        )
    }

    private suspend fun bindDataTable(
        block: RichResponseProposal.DataTableProposal,
        key: ChatRunKey,
        observedSource: ObservedInferenceSource,
        currentEpoch: Long,
        evidenceTable: EvidenceTable?,
        citationLookup: Map<String, OpaqueEvidenceHandle>,
        datasetBindings: Map<String, DeterministicDatasetBinding>,
        vaultAccess: VaultAccessScope?,
    ): RichArtifactBlockUi.DataTableBlockUi? {
        val verifiedSource = block.evidenceHandle?.let { handle ->
            resolveAndVerifyEvidenceHandle(handle, key.profileId, currentEpoch, evidenceTable, citationLookup, vaultAccess)
                ?: return null
        }

        if (block.groundingMode == ProposalGroundingMode.EXACT_BIG_DECIMAL) {
            val (binding, chart) = resolveVerifiedDatasetBinding(
                handle = block.resultHandle ?: block.evidenceHandle ?: return null,
                profileId = key.profileId,
                currentEpoch = currentEpoch,
                datasetBindings = datasetBindings,
                vaultAccess = vaultAccess,
            ) ?: return null

            if (verifiedSource != null &&
                (verifiedSource.recordId != binding.sourceRecordId || verifiedSource.revision != binding.sourceRevision)
            ) {
                return null
            }

            val pageCap = block.pageRowSize.coerceIn(1, RichProposalCaps.MAX_PAGE_ROWS)
            val previewCap = block.inlinePreviewRowCount.coerceIn(1, RichProposalCaps.MAX_INLINE_PREVIEW_ROWS)
            val parsedTable = binding.parsedTable
            val (columnsUi, rowsUi, totalRows, nullCount, zeroCount, truncated) = if (parsedTable != null) {
                mapParsedTableToUi(parsedTable, pageCap)
            } else if (chart != null) {
                mapChartDatasetToTableUi(chart, pageCap)
            } else {
                return null
            }

            val hasNumericColumn = columnsUi.any {
                it.typeHint in setOf(TableColumnTypeHint.INTEGER, TableColumnTypeHint.DECIMAL, TableColumnTypeHint.MONEY)
            }
            val canRenderChart = (chart != null && chart.series.size in 1..RichProposalCaps.MAX_CHART_POINTS) ||
                (hasNumericColumn && rowsUi.size in 1..RichProposalCaps.MAX_CHART_POINTS)

            val provenance = buildDatasetProvenance(
                observedSource = observedSource,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                binding = binding,
                rowCount = totalRows,
                nullCount = nullCount,
                truncated = truncated,
                policyEpoch = currentEpoch,
            )
            val tabs = buildList {
                add(ArtifactWorkspaceTabKind.TABLE)
                if (canRenderChart) add(ArtifactWorkspaceTabKind.CHART)
                if (binding.workbookFacade != null && binding.workbookFacade.sheets.isNotEmpty()) {
                    add(ArtifactWorkspaceTabKind.SHEET)
                }
                add(ArtifactWorkspaceTabKind.SOURCE)
            }
            return RichArtifactBlockUi.DataTableBlockUi(
                blockId = block.blockId,
                title = block.title,
                caption = block.caption,
                columns = columnsUi,
                rows = rowsUi,
                totalRowCount = totalRows,
                inlinePreviewRowCount = previewCap,
                pageRowSize = pageCap,
                nullCount = nullCount,
                zeroCount = zeroCount,
                provenance = provenance,
                availableTabs = tabs,
            )
        }

        if (block.columns.isEmpty()) return null
        val pageCap = block.pageRowSize.coerceIn(1, RichProposalCaps.MAX_PAGE_ROWS)
        val previewCap = block.inlinePreviewRowCount.coerceIn(1, RichProposalCaps.MAX_INLINE_PREVIEW_ROWS)
        val columnsUi = block.columns.take(RichProposalCaps.MAX_TABLE_COLUMNS).map { col ->
            DataTableColumnUi(name = col.name, typeHint = col.typeHint)
        }
        val rowsUi = block.illustrativeRows.take(pageCap).mapIndexed { rIdx, rawRow ->
            val cells = columnsUi.indices.map { cIdx ->
                toCellUi(rawRow.getOrNull(cIdx), columnsUi[cIdx].typeHint)
            }
            DataTableRowUi(rowIndex = rIdx, cells = cells)
        }
        val hasNumeric = columnsUi.any {
            it.typeHint in setOf(TableColumnTypeHint.INTEGER, TableColumnTypeHint.DECIMAL, TableColumnTypeHint.MONEY)
        } && rowsUi.isNotEmpty()
        val provenance = buildSourceOrIllustrativeProvenance(
            observedSource = observedSource,
            groundingKind = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED,
            source = verifiedSource,
            policyEpoch = currentEpoch,
        )
        val tabs = buildList {
            add(ArtifactWorkspaceTabKind.TABLE)
            if (hasNumeric && rowsUi.size <= RichProposalCaps.MAX_CHART_POINTS) {
                add(ArtifactWorkspaceTabKind.CHART)
            }
            if (verifiedSource != null) add(ArtifactWorkspaceTabKind.SOURCE)
        }
        return RichArtifactBlockUi.DataTableBlockUi(
            blockId = block.blockId,
            title = block.title,
            caption = block.caption,
            columns = columnsUi,
            rows = rowsUi,
            totalRowCount = rowsUi.size,
            inlinePreviewRowCount = previewCap,
            pageRowSize = pageCap,
            nullCount = rowsUi.sumOf { r -> r.cells.count { it.isNull } },
            provenance = provenance,
            availableTabs = tabs,
        )
    }

    private suspend fun bindSheetView(
        block: RichResponseProposal.SheetViewProposal,
        key: ChatRunKey,
        observedSource: ObservedInferenceSource,
        currentEpoch: Long,
        evidenceTable: EvidenceTable?,
        citationLookup: Map<String, OpaqueEvidenceHandle>,
        datasetBindings: Map<String, DeterministicDatasetBinding>,
        vaultAccess: VaultAccessScope?,
    ): RichArtifactBlockUi.SheetViewBlockUi? {
        val verifiedSource = block.evidenceHandle?.let { handle ->
            resolveAndVerifyEvidenceHandle(handle, key.profileId, currentEpoch, evidenceTable, citationLookup, vaultAccess)
                ?: return null
        }

        val pageCap = block.pageRowSize.coerceIn(1, RichProposalCaps.MAX_PAGE_ROWS)
        val previewRows = block.inlinePreviewRowCount.coerceIn(1, RichProposalCaps.MAX_INLINE_PREVIEW_ROWS)
        val previewCols = block.inlineVisibleColumnCount.coerceIn(1, RichProposalCaps.MAX_INLINE_SHEET_COLS)

        if (block.groundingMode == ProposalGroundingMode.EXACT_BIG_DECIMAL) {
            val (binding, _) = resolveVerifiedDatasetBinding(
                handle = block.resultHandle ?: block.evidenceHandle ?: return null,
                profileId = key.profileId,
                currentEpoch = currentEpoch,
                datasetBindings = datasetBindings,
                vaultAccess = vaultAccess,
            ) ?: return null

            if (verifiedSource != null &&
                (verifiedSource.recordId != binding.sourceRecordId || verifiedSource.revision != binding.sourceRevision)
            ) {
                return null
            }

            val authorizedSheets = binding.workbookFacade?.sheets.orEmpty()
            val selectedTab = if (authorizedSheets.isNotEmpty()) {
                block.sheetName?.let { reqName -> authorizedSheets.firstOrNull { it.sheetName == reqName } }
                    ?: authorizedSheets.first()
            } else {
                null
            }
            val activeTable = selectedTab?.table ?: binding.parsedTable ?: return null
            val (columnsUi, rowsUi, totalRows, nullCount, _, truncated) = mapParsedTableToUi(activeTable, pageCap)

            // Workbook sheet paging is populated strictly when an authorized multi-sheet facade is present
            val workbookSheetsUi = if (authorizedSheets.size > 1) {
                authorizedSheets.map { tab ->
                    SheetTabSummaryUi(
                        sheetId = tab.sheetId,
                        sheetName = tab.sheetName,
                        rowCount = tab.table.totalRowCount,
                        columnCount = tab.table.columns.size,
                    )
                }
            } else {
                emptyList()
            }

            val provenance = buildDatasetProvenance(
                observedSource = observedSource,
                groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
                binding = binding,
                rowCount = totalRows,
                nullCount = nullCount,
                truncated = truncated,
                policyEpoch = currentEpoch,
            )
            val tabs = listOf(
                ArtifactWorkspaceTabKind.SHEET,
                ArtifactWorkspaceTabKind.TABLE,
                ArtifactWorkspaceTabKind.SOURCE,
            )
            return RichArtifactBlockUi.SheetViewBlockUi(
                blockId = block.blockId,
                title = block.title,
                caption = block.caption,
                activeSheetName = selectedTab?.sheetName ?: block.sheetName ?: binding.sourceTitle,
                columns = columnsUi,
                rows = rowsUi,
                totalRowCount = totalRows,
                inlinePreviewRowCount = previewRows,
                inlineVisibleColumnCount = previewCols,
                pageRowSize = pageCap,
                workbookSheets = workbookSheetsUi,
                provenance = provenance,
                availableTabs = tabs,
            )
        }

        if (block.columns.isEmpty()) return null
        val columnsUi = block.columns.take(RichProposalCaps.MAX_TABLE_COLUMNS).map { name ->
            DataTableColumnUi(name = name, typeHint = TableColumnTypeHint.TEXT)
        }
        val rowsUi = block.illustrativeRows.take(pageCap).mapIndexed { rIdx, rawRow ->
            DataTableRowUi(
                rowIndex = rIdx,
                cells = columnsUi.indices.map { cIdx -> toCellUi(rawRow.getOrNull(cIdx), TableColumnTypeHint.TEXT) },
            )
        }
        val provenance = buildSourceOrIllustrativeProvenance(
            observedSource = observedSource,
            groundingKind = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED,
            source = verifiedSource,
            policyEpoch = currentEpoch,
        )
        val tabs = buildList {
            add(ArtifactWorkspaceTabKind.SHEET)
            add(ArtifactWorkspaceTabKind.TABLE)
            if (verifiedSource != null) add(ArtifactWorkspaceTabKind.SOURCE)
        }
        return RichArtifactBlockUi.SheetViewBlockUi(
            blockId = block.blockId,
            title = block.title,
            caption = block.caption,
            activeSheetName = block.sheetName ?: block.title,
            columns = columnsUi,
            rows = rowsUi,
            totalRowCount = rowsUi.size,
            inlinePreviewRowCount = previewRows,
            inlineVisibleColumnCount = previewCols,
            pageRowSize = pageCap,
            workbookSheets = emptyList(),
            provenance = provenance,
            availableTabs = tabs,
        )
    }

    private suspend fun bindDiagram(
        block: RichResponseProposal.DiagramProposal,
        key: ChatRunKey,
        observedSource: ObservedInferenceSource,
        currentEpoch: Long,
        evidenceTable: EvidenceTable?,
        citationLookup: Map<String, OpaqueEvidenceHandle>,
        vaultAccess: VaultAccessScope?,
    ): RichArtifactBlockUi.DiagramBlockUi? {
        if (block.groundingMode == ProposalGroundingMode.EXACT_BIG_DECIMAL) {
            return null
        }
        val verifiedSource = block.evidenceHandle?.let { handle ->
            resolveAndVerifyEvidenceHandle(handle, key.profileId, currentEpoch, evidenceTable, citationLookup, vaultAccess)
                ?: return null
        }

        val requiresDag = block.diagramKind in setOf(DiagramKind.FLOWCHART, DiagramKind.HIERARCHY)
        val hasCycle = requiresDag && hasDirectedCycle(block.nodes, block.edges)
        val positionedNodes = computeDeterministicNodeLayout(block.diagramKind, block.nodes, block.edges, hasCycle)
        val edgesUi = block.edges.take(RichProposalCaps.MAX_DIAGRAM_EDGES).map { edge ->
            DiagramEdgeUi(
                fromNodeId = edge.fromNodeId,
                toNodeId = edge.toNodeId,
                label = edge.label,
                directed = edge.directed,
            )
        }
        val provenance = buildSourceOrIllustrativeProvenance(
            observedSource = observedSource,
            groundingKind = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED,
            source = verifiedSource,
            policyEpoch = currentEpoch,
        )
        val tabs = buildList {
            if (!hasCycle) add(ArtifactWorkspaceTabKind.DIAGRAM)
            add(ArtifactWorkspaceTabKind.OUTLINE)
            if (verifiedSource != null) add(ArtifactWorkspaceTabKind.SOURCE)
        }
        return RichArtifactBlockUi.DiagramBlockUi(
            blockId = block.blockId,
            title = block.title,
            caption = block.caption,
            diagramKind = block.diagramKind,
            nodes = positionedNodes,
            edges = edgesUi,
            defaultToOutline = hasCycle,
            fallbackNotice = if (hasCycle) "Cyclic graph detected — displaying structured outline." else null,
            provenance = provenance,
            availableTabs = tabs,
        )
    }

    private suspend fun bindComparison(
        block: RichResponseProposal.ComparisonCalloutProposal,
        key: ChatRunKey,
        observedSource: ObservedInferenceSource,
        currentEpoch: Long,
        evidenceTable: EvidenceTable?,
        citationLookup: Map<String, OpaqueEvidenceHandle>,
        datasetBindings: Map<String, DeterministicDatasetBinding>,
        vaultAccess: VaultAccessScope?,
    ): RichArtifactBlockUi.ComparisonCalloutBlockUi? {
        if (block.groundingMode == ProposalGroundingMode.EXACT_BIG_DECIMAL) {
            return null
        }
        val verifiedSource = block.evidenceHandle?.let { handle ->
            resolveAndVerifyEvidenceHandle(handle, key.profileId, currentEpoch, evidenceTable, citationLookup, vaultAccess)
                ?: return null
        }
        val rowsUi = block.rows.take(RichProposalCaps.MAX_COMPARISON_ROWS).map { row ->
            ComparisonRowUi(
                criterion = row.criterion,
                leftValue = row.leftValue,
                rightValue = row.rightValue,
            )
        }
        val provenance = buildSourceOrIllustrativeProvenance(
            observedSource = observedSource,
            groundingKind = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED,
            source = verifiedSource,
            policyEpoch = currentEpoch,
        )
        val tabs = buildList {
            add(ArtifactWorkspaceTabKind.SUMMARY)
            add(ArtifactWorkspaceTabKind.TABLE)
            if (verifiedSource != null) add(ArtifactWorkspaceTabKind.SOURCE)
        }
        return RichArtifactBlockUi.ComparisonCalloutBlockUi(
            blockId = block.blockId,
            title = block.title,
            caption = block.caption,
            leftHeader = block.leftHeader,
            rightHeader = block.rightHeader,
            rows = rowsUi,
            provenance = provenance,
            availableTabs = tabs,
        )
    }

    private suspend fun bindSourcePreview(
        block: RichResponseProposal.SourcePreviewProposal,
        key: ChatRunKey,
        observedSource: ObservedInferenceSource,
        currentEpoch: Long,
        evidenceTable: EvidenceTable?,
        citationLookup: Map<String, OpaqueEvidenceHandle>,
        vaultAccess: VaultAccessScope?,
    ): RichArtifactBlockUi.SourcePreviewBlockUi? {
        val source = resolveAndVerifyEvidenceHandle(
            handle = block.evidenceHandle,
            profileId = key.profileId,
            currentEpoch = currentEpoch,
            evidenceTable = evidenceTable,
            citationLookup = citationLookup,
            vaultAccess = vaultAccess,
        ) ?: return null

        val safeOffsets = block.highlightOffsets?.takeIf { it.isValidFor(source.fullText) }
        val (excerpt, rebasedOffsets) = extractExcerptWithRebasedHighlight(source.fullText, safeOffsets)

        val isEditableNote = source.kind.equals("note", ignoreCase = true) &&
            (source.storageTier == StorageTier.NORMAL ||
                (vaultAccess != null && vaultSession.isCurrent(vaultAccess, currentEpoch)))

        val provenance = ArtifactProvenanceFooterUi(
            observedSource = observedSource,
            groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
            storageTier = source.storageTier,
            sourceLineageSummary = "${source.title} · rev ${source.revision}",
            sourceRecordId = source.recordId,
            sourceRevision = source.revision,
            policyEpoch = currentEpoch,
        )
        val tabs = buildList {
            add(ArtifactWorkspaceTabKind.SOURCE)
            if (isEditableNote) add(ArtifactWorkspaceTabKind.NOTE)
        }
        return RichArtifactBlockUi.SourcePreviewBlockUi(
            blockId = block.blockId,
            title = block.title,
            caption = block.caption,
            sourceId = source.recordId,
            sourceTitle = source.title,
            sourceKind = source.kind.uppercase(),
            excerpt = excerpt,
            revision = source.revision,
            egressPolicyLabel = source.egressPolicyLabel,
            page = block.page,
            highlightOffsets = rebasedOffsets,
            isEditableNote = isEditableNote,
            provenance = provenance,
            availableTabs = tabs,
        )
    }

    private suspend fun resolveAndVerifyEvidenceHandle(
        handle: String,
        profileId: String,
        currentEpoch: Long,
        evidenceTable: EvidenceTable?,
        citationLookup: Map<String, OpaqueEvidenceHandle>,
        vaultAccess: VaultAccessScope?,
    ): VerifiedCanonicalSource? {
        val entry = evidenceTable?.resolve(handle, profileId, currentEpoch)
            ?: citationLookup[handle]?.takeIf { it.profileId == profileId && it.policyEpoch == currentEpoch }
            ?: return null

        return verifyCanonicalRecord(
            profileId = profileId,
            recordId = entry.recordId,
            expectedRevision = entry.revision,
            expectedTier = entry.evidence.storageTier,
            fallbackTitle = entry.evidence.title,
            fallbackSnippet = entry.evidence.snippet,
            currentEpoch = currentEpoch,
            vaultAccess = vaultAccess,
        )
    }

    private suspend fun resolveVerifiedDatasetBinding(
        handle: String,
        profileId: String,
        currentEpoch: Long,
        datasetBindings: Map<String, DeterministicDatasetBinding>,
        vaultAccess: VaultAccessScope?,
    ): Pair<DeterministicDatasetBinding, ChartDataset?>? {
        val binding = datasetBindings[handle] ?: return null
        if (binding.profileId != profileId || binding.policyEpoch != currentEpoch) return null

        val verifiedRecord = verifyCanonicalRecord(
            profileId = profileId,
            recordId = binding.sourceRecordId,
            expectedRevision = binding.sourceRevision,
            expectedTier = binding.storageTier,
            fallbackTitle = binding.sourceTitle,
            fallbackSnippet = "",
            currentEpoch = currentEpoch,
            vaultAccess = vaultAccess,
        ) ?: return null

        val resolvedChart = when {
            binding.chartDataset != null -> {
                if (binding.chartDataset.datasetRevision != verifiedRecord.revision) return null
                binding.chartDataset
            }
            binding.parsedTable != null && binding.queryPlan != null -> {
                if (binding.queryPlan.datasetRevision != verifiedRecord.revision) return null
                runCatching {
                    DeterministicAnalyticsEngine.evaluate(binding.parsedTable, binding.queryPlan)
                }.getOrNull() ?: return null
            }
            else -> null
        }

        return binding to resolvedChart
    }

    private suspend fun verifyCanonicalRecord(
        profileId: String,
        recordId: String,
        expectedRevision: Long,
        expectedTier: StorageTier,
        fallbackTitle: String,
        fallbackSnippet: String,
        currentEpoch: Long,
        vaultAccess: VaultAccessScope?,
    ): VerifiedCanonicalSource? {
        return when (expectedTier) {
            StorageTier.NORMAL -> {
                val row = db.normalRecordDao().getById(profileId, recordId) ?: return null
                if (row.revision != expectedRevision || row.storageTier != "NORMAL") return null
                if (row.kind.equals("secret", ignoreCase = true)) return null
                VerifiedCanonicalSource(
                    recordId = row.id,
                    title = row.title,
                    kind = row.kind,
                    revision = row.revision,
                    storageTier = StorageTier.NORMAL,
                    egressPolicyLabel = row.egressPolicy,
                    fullText = row.recordJson,
                )
            }
            StorageTier.VAULT -> {
                if (vaultAccess == null || !vaultSession.isCurrent(vaultAccess, currentEpoch)) {
                    return null
                }
                val env = db.vaultEnvelopeDao().getById(profileId, recordId) ?: return null
                if (env.revision != expectedRevision) return null
                val opened = runCatching {
                    VaultPackageCodec.openPackage(vaultAccess, env.id, env.revision, env.ciphertext)
                }.getOrNull() ?: return null
                if (opened.value.metadata.kind == RecordKind.SECRET ||
                    opened.value.metadata.state != com.vaultlens.core.contracts.RecordState.ACTIVE
                ) {
                    return null
                }
                VerifiedCanonicalSource(
                    recordId = env.id,
                    title = opened.value.title,
                    kind = opened.value.metadata.kind.name.lowercase(),
                    revision = env.revision,
                    storageTier = StorageTier.VAULT,
                    egressPolicyLabel = "VAULT",
                    fullText = opened.value.text,
                )
            }
        }
    }

    private fun buildDefaultKpiTiles(chart: ChartDataset): List<KpiTileUi> = buildList {
        chart.totalValue?.let { total ->
            add(
                KpiTileUi(
                    label = chart.title,
                    formattedValue = formatExactBigDecimal(total),
                    exactValue = total,
                    unitOrCurrency = chart.currency,
                )
            )
        }
        add(
            KpiTileUi(
                label = "Rows",
                formattedValue = chart.rowCount.toString(),
                exactValue = BigDecimal(chart.rowCount),
            )
        )
        if (chart.nullCount > 0) {
            add(
                KpiTileUi(
                    label = "Nulls",
                    formattedValue = chart.nullCount.toString(),
                    exactValue = BigDecimal(chart.nullCount),
                )
            )
        }
    }

    private fun resolveMetricBigDecimal(
        binding: DeterministicDatasetBinding,
        chart: ChartDataset,
        metricKey: String?,
        label: String,
    ): BigDecimal? {
        val key = metricKey?.lowercase()
        val requestedOp = when (key) {
            "sum" -> com.vaultlens.core.tools.AggregateOp.SUM
            "avg" -> com.vaultlens.core.tools.AggregateOp.AVG
            "min" -> com.vaultlens.core.tools.AggregateOp.MIN
            "max" -> com.vaultlens.core.tools.AggregateOp.MAX
            else -> null
        }
        if (requestedOp != null) {
            val plan = binding.queryPlan
            if (plan != null && plan.operation == requestedOp) {
                return chart.totalValue
            }
            if (plan == null && requestedOp == com.vaultlens.core.tools.AggregateOp.SUM) {
                return chart.totalValue
            }
            val table = binding.parsedTable ?: return null
            val metricColumn = plan?.metricColumn
                ?: table.columns.firstOrNull {
                    it.type in setOf(CsvColumnType.MONEY, CsvColumnType.DECIMAL, CsvColumnType.INTEGER)
                }?.name
                ?: return null
            return runCatching {
                DeterministicAnalyticsEngine.evaluate(
                    table,
                    AnalyticsQueryPlan(
                        datasetRevision = binding.sourceRevision,
                        metricColumn = metricColumn,
                        operation = requestedOp,
                        filters = plan?.filters.orEmpty(),
                    ),
                ).totalValue
            }.getOrNull()
        }
        return when (key) {
            "total", "totalvalue", "value" -> chart.totalValue
            "rowcount", "rows", "count" -> BigDecimal(chart.rowCount)
            "nullcount", "nulls" -> BigDecimal(chart.nullCount)
            "zerocount", "zeros" -> BigDecimal(chart.zeroCount)
            else -> {
                chart.series.firstOrNull {
                    (metricKey != null && it.label.equals(metricKey, ignoreCase = true)) ||
                        it.label.equals(label, ignoreCase = true)
                }?.value
            }
        }
    }

    private fun normalizeChartGeometry(
        requested: ChartGeometryKind,
        points: List<ChartPointUi>,
        total: BigDecimal?,
    ): ChartGeometryKind {
        if (requested != ChartGeometryKind.VALIDATED_DONUT) return requested
        val validPartOfWhole = points.size in 2..8 &&
            points.all { it.exactValue >= BigDecimal.ZERO } &&
            (total != null && total > BigDecimal.ZERO)
        return if (validPartOfWhole) ChartGeometryKind.VALIDATED_DONUT else ChartGeometryKind.HORIZONTAL_BAR
    }

    private data class MappedTableData(
        val columns: List<DataTableColumnUi>,
        val rows: List<DataTableRowUi>,
        val totalRows: Int,
        val nullCount: Int,
        val zeroCount: Int,
        val truncated: Boolean,
    )

    private fun mapParsedTableToUi(table: CsvParsedTable, pageCap: Int): MappedTableData {
        val cols = table.columns.take(RichProposalCaps.MAX_TABLE_COLUMNS).map { col ->
            DataTableColumnUi(
                name = col.name,
                typeHint = col.toTypeHint(),
                unitOrCurrency = col.currency?.takeIf { it != "MIXED" },
                nullCount = col.nullCount,
                zeroCount = col.zeroCount,
            )
        }
        val rows = table.rows.take(pageCap).mapIndexed { rIdx, row ->
            DataTableRowUi(
                rowIndex = rIdx,
                cells = cols.indices.map { cIdx -> toCellUi(row.getOrNull(cIdx), cols[cIdx].typeHint) },
            )
        }
        return MappedTableData(
            columns = cols,
            rows = rows,
            totalRows = table.totalRowCount,
            nullCount = table.columns.sumOf { it.nullCount },
            zeroCount = table.columns.sumOf { it.zeroCount },
            truncated = table.truncated,
        )
    }

    private fun mapChartDatasetToTableUi(chart: ChartDataset, pageCap: Int): MappedTableData {
        val valueHint = if (chart.currency != null) TableColumnTypeHint.MONEY else TableColumnTypeHint.DECIMAL
        val cols = listOf(
            DataTableColumnUi(name = "Category", typeHint = TableColumnTypeHint.TEXT),
            DataTableColumnUi(
                name = chart.title,
                typeHint = valueHint,
                unitOrCurrency = chart.currency,
                nullCount = chart.nullCount,
                zeroCount = chart.zeroCount,
            ),
            DataTableColumnUi(name = "Count", typeHint = TableColumnTypeHint.INTEGER),
        )
        val rows = chart.series.take(pageCap).mapIndexed { idx, pt ->
            val formattedVal = formatExactBigDecimal(pt.value)
            DataTableRowUi(
                rowIndex = idx,
                cells = listOf(
                    DataTableCellUi(rawText = pt.label, formattedText = pt.label),
                    DataTableCellUi(rawText = formattedVal, formattedText = formattedVal, numericValue = pt.value),
                    DataTableCellUi(
                        rawText = pt.count.toString(),
                        formattedText = pt.count.toString(),
                        numericValue = BigDecimal(pt.count),
                    ),
                ),
            )
        }
        return MappedTableData(
            columns = cols,
            rows = rows,
            totalRows = chart.series.size,
            nullCount = chart.nullCount,
            zeroCount = chart.zeroCount,
            truncated = chart.truncated,
        )
    }

    private fun toCellUi(raw: String?, typeHint: TableColumnTypeHint): DataTableCellUi {
        if (raw == null) {
            return DataTableCellUi(rawText = null, formattedText = "NULL", numericValue = null, isNull = true)
        }
        val numeric = when (typeHint) {
            TableColumnTypeHint.MONEY -> parseMoneyAmount(raw) ?: parseFlexibleBigDecimal(raw)
            TableColumnTypeHint.INTEGER,
            TableColumnTypeHint.DECIMAL -> parseFlexibleBigDecimal(raw)
            else -> null
        }
        return DataTableCellUi(
            rawText = raw,
            formattedText = raw,
            numericValue = numeric,
            isNull = false,
        )
    }

    private fun parseFlexibleBigDecimal(raw: String): BigDecimal? {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) return null
        val (negated, inner) = if (trimmed.length >= 3 && trimmed.startsWith("(") && trimmed.endsWith(")")) {
            true to trimmed.substring(1, trimmed.length - 1).trim()
        } else {
            false to trimmed
        }
        val normalized = inner.replace(",", "").trim()
        val parsed = runCatching { BigDecimal(normalized) }.getOrNull() ?: return null
        return if (negated && parsed.signum() > 0) parsed.negate() else parsed
    }

    private fun parseMoneyAmount(cell: String): BigDecimal? {
        val trimmed = cell.trim()
        if (trimmed.isEmpty()) return null
        val (parenNeg, unwrapped) = if (trimmed.length >= 3 && trimmed.startsWith("(") && trimmed.endsWith(")")) {
            true to trimmed.substring(1, trimmed.length - 1).trim()
        } else {
            false to trimmed
        }
        val leadingNeg = unwrapped.startsWith("-")
        val unsigned = unwrapped.removePrefix("-").removePrefix("+").trim()

        val numericPart = MONEY_CODE_REGEX.matchEntire(unsigned)?.groupValues?.get(2)
            ?: MONEY_SYMBOL_REGEX.matchEntire(unsigned)?.groupValues?.get(2)
            ?: return null

        val parsed = runCatching { BigDecimal(numericPart.replace(",", "")) }.getOrNull() ?: return null
        val isNegative = parenNeg xor (leadingNeg || parsed.signum() < 0)
        return if (isNegative) parsed.abs().negate() else parsed.abs()
    }

    private fun extractExcerptWithRebasedHighlight(
        fullText: String,
        offsets: Utf16Offsets?,
        maxLen: Int = 320,
    ): Pair<String, Utf16Offsets?> {
        if (fullText.isEmpty()) return "" to null
        if (offsets == null) {
            val end = snapUtf16End(fullText, minOf(fullText.length, maxLen))
            return fullText.substring(0, end) to null
        }
        val origStart = offsets.start.toInt().coerceIn(0, fullText.length)
        val origEnd = offsets.end.toInt().coerceIn(origStart, fullText.length)
        if (origEnd <= maxLen) {
            val windowEnd = snapUtf16End(fullText, minOf(fullText.length, maxLen))
            val clampedEnd = origEnd.coerceAtMost(windowEnd)
            val rebased = Utf16Offsets(start = origStart.toLong(), end = clampedEnd.toLong())
            val slice = fullText.substring(0, windowEnd)
            return slice to rebased.takeIf { it.isValidFor(slice) }
        }
        var windowStart = (origStart - 80).coerceAtLeast(0)
        if (windowStart > 0 && fullText[windowStart].isLowSurrogate()) {
            windowStart--
        }
        val windowEnd = snapUtf16End(fullText, (windowStart + maxLen).coerceAtMost(fullText.length))
        val slice = fullText.substring(windowStart, windowEnd)
        val rStart = (origStart - windowStart).coerceIn(0, slice.length)
        val rEnd = (origEnd - windowStart).coerceIn(rStart, slice.length)
        val rebased = Utf16Offsets(start = rStart.toLong(), end = rEnd.toLong())
        return slice to rebased.takeIf { it.isValidFor(slice) }
    }

    private fun snapUtf16End(text: String, candidateEnd: Int): Int {
        var end = candidateEnd.coerceIn(0, text.length)
        if (end in 1 until text.length && text[end - 1].isHighSurrogate()) {
            end--
        }
        return end
    }

    private fun CsvColumnSchema.toTypeHint(): TableColumnTypeHint = when (type) {
        CsvColumnType.TEXT -> TableColumnTypeHint.TEXT
        CsvColumnType.INTEGER -> TableColumnTypeHint.INTEGER
        CsvColumnType.DECIMAL -> TableColumnTypeHint.DECIMAL
        CsvColumnType.MONEY -> TableColumnTypeHint.MONEY
        CsvColumnType.DATE_ONLY -> TableColumnTypeHint.DATE_ONLY
        CsvColumnType.BOOLEAN -> TableColumnTypeHint.BOOLEAN
    }

    private fun buildDatasetProvenance(
        observedSource: ObservedInferenceSource,
        groundingKind: ArtifactGroundingKind,
        binding: DeterministicDatasetBinding,
        rowCount: Int,
        nullCount: Int,
        truncated: Boolean,
        policyEpoch: Long,
    ): ArtifactProvenanceFooterUi {
        val lineage = buildString {
            append(binding.sourceTitle)
            append(" · rev ").append(binding.sourceRevision)
            append(" · ").append(rowCount).append(" rows")
            if (nullCount > 0) append(" · ").append(nullCount).append(" nulls")
        }
        return ArtifactProvenanceFooterUi(
            observedSource = observedSource,
            groundingKind = groundingKind,
            storageTier = binding.storageTier,
            sourceLineageSummary = lineage,
            sourceRecordId = binding.sourceRecordId,
            sourceRevision = binding.sourceRevision,
            isTruncated = truncated,
            truncationNotice = if (truncated) "Truncated to first 100,000 rows" else null,
            policyEpoch = policyEpoch,
        )
    }

    private fun buildSourceOrIllustrativeProvenance(
        observedSource: ObservedInferenceSource,
        groundingKind: ArtifactGroundingKind,
        source: VerifiedCanonicalSource?,
        policyEpoch: Long,
    ): ArtifactProvenanceFooterUi = ArtifactProvenanceFooterUi(
        observedSource = observedSource,
        groundingKind = groundingKind,
        storageTier = source?.storageTier ?: StorageTier.NORMAL,
        sourceLineageSummary = source?.let { "${it.title} · rev ${it.revision}" },
        sourceRecordId = source?.recordId,
        sourceRevision = source?.revision,
        policyEpoch = policyEpoch,
    )

    private fun hasDirectedCycle(
        nodes: List<DiagramNodeProposal>,
        edges: List<DiagramEdgeProposal>,
    ): Boolean {
        val adj = HashMap<String, MutableList<String>>(nodes.size)
        for (n in nodes) adj[n.nodeId] = mutableListOf()
        for (e in edges) {
            if (e.directed) adj[e.fromNodeId]?.add(e.toNodeId)
        }
        val state = HashMap<String, Int>(nodes.size) // 0 = unvisited, 1 = visiting, 2 = visited
        fun dfs(nodeId: String): Boolean {
            state[nodeId] = 1
            for (next in adj[nodeId].orEmpty()) {
                val st = state[next] ?: 0
                if (st == 1) return true
                if (st == 0 && dfs(next)) return true
            }
            state[nodeId] = 2
            return false
        }
        for (n in nodes) {
            if ((state[n.nodeId] ?: 0) == 0 && dfs(n.nodeId)) return true
        }
        return false
    }

    private fun computeDeterministicNodeLayout(
        kind: DiagramKind,
        nodes: List<DiagramNodeProposal>,
        edges: List<DiagramEdgeProposal>,
        hasCycle: Boolean,
    ): List<DiagramNodeUi> {
        val bounded = nodes.take(RichProposalCaps.MAX_DIAGRAM_NODES)
        if (hasCycle || kind in setOf(DiagramKind.SEQUENCE, DiagramKind.COMPARISON)) {
            return bounded.mapIndexed { idx, node ->
                DiagramNodeUi(
                    nodeId = node.nodeId,
                    label = node.label,
                    statusTag = node.statusTag,
                    rank = if (kind == DiagramKind.SEQUENCE) 0 else idx / 2,
                    lane = if (kind == DiagramKind.SEQUENCE) idx else idx % 2,
                )
            }
        }
        val ranks = HashMap<String, Int>(bounded.size)
        for (n in bounded) ranks[n.nodeId] = 0
        repeat(bounded.size) {
            var changed = false
            for (e in edges) {
                if (!e.directed) continue
                val fromRank = ranks[e.fromNodeId] ?: continue
                val toRank = ranks[e.toNodeId] ?: continue
                if (fromRank + 1 > toRank) {
                    ranks[e.toNodeId] = fromRank + 1
                    changed = true
                }
            }
            if (!changed) return@repeat
        }
        val laneCounters = HashMap<Int, Int>()
        return bounded.map { node ->
            val r = ranks[node.nodeId] ?: 0
            val lane = laneCounters.getOrDefault(r, 0)
            laneCounters[r] = lane + 1
            DiagramNodeUi(
                nodeId = node.nodeId,
                label = node.label,
                statusTag = node.statusTag,
                rank = r,
                lane = lane,
            )
        }
    }

    private fun formatExactBigDecimal(value: BigDecimal): String =
        if (value.compareTo(BigDecimal.ZERO) == 0) "0" else value.stripTrailingZeros().toPlainString()

    /**
     * Resolves the strictest ancestor [RecordPolicy] and secret flag for [block] using canonical
     * Room/Vault records intersected via [PolicyEvaluator.intersectAncestorPolicies].
     */
    suspend fun resolveAncestorPolicy(
        profileId: String,
        block: RichArtifactBlockUi,
        currentEpoch: Long,
        vaultAccess: VaultAccessScope?,
        datasetBinding: DeterministicDatasetBinding? = null,
    ): Pair<RecordPolicy, Boolean> {
        val ancestors = mutableListOf<RecordPolicy>()
        var isSecret = false

        if (block.provenance.storageTier == StorageTier.VAULT) {
            ancestors += RecordPolicy(
                storage = StorageTier.VAULT,
                egress = EgressPolicy.NEVER,
                sync = SyncPolicy.NEVER,
                version = 1L,
            )
        }
        if (block is RichArtifactBlockUi.SourcePreviewBlockUi) {
            if (block.sourceKind.equals("SECRET", ignoreCase = true)) {
                isSecret = true
            }
            val parsedEgress = when {
                block.egressPolicyLabel.equals("NEVER", ignoreCase = true) ||
                    block.egressPolicyLabel.equals("Never Egress", ignoreCase = true) -> EgressPolicy.NEVER
                block.egressPolicyLabel.equals("CIPHERTEXT_ONLY", ignoreCase = true) -> EgressPolicy.CIPHERTEXT_ONLY
                block.egressPolicyLabel.equals("APPROVED_CLOUD", ignoreCase = true) -> EgressPolicy.APPROVED_CLOUD
                else -> EgressPolicy.NEVER
            }
            ancestors += RecordPolicy(
                storage = block.provenance.storageTier,
                egress = parsedEgress,
                sync = SyncPolicy.NEVER,
                version = 1L,
            )
        }

        val candidateRecordIds = listOfNotNull(
            block.provenance.sourceRecordId,
            datasetBinding?.sourceRecordId,
            (block as? RichArtifactBlockUi.SourcePreviewBlockUi)?.sourceId,
        ).distinct()

        for (recordId in candidateRecordIds) {
            val normalRow = db.normalRecordDao().getById(profileId, recordId)
            if (normalRow != null) {
                if (normalRow.kind.equals("secret", ignoreCase = true)) {
                    isSecret = true
                }
                val tier = runCatching { StorageTier.valueOf(normalRow.storageTier) }.getOrDefault(StorageTier.NORMAL)
                val egress = runCatching { EgressPolicy.valueOf(normalRow.egressPolicy) }.getOrDefault(EgressPolicy.NEVER)
                val sync = runCatching { SyncPolicy.valueOf(normalRow.syncPolicy) }.getOrDefault(SyncPolicy.NEVER)
                ancestors += RecordPolicy(tier, egress, sync, normalRow.policyVersion)
            }
            val vaultEnv = db.vaultEnvelopeDao().getById(profileId, recordId)
            if (vaultEnv != null) {
                val opened = if (vaultAccess != null && vaultSession.isCurrent(vaultAccess, currentEpoch)) {
                    runCatching {
                        VaultPackageCodec.openPackage(vaultAccess, vaultEnv.id, vaultEnv.revision, vaultEnv.ciphertext)
                    }.getOrNull()
                } else {
                    null
                }
                if (opened != null) {
                    if (opened.value.metadata.kind == RecordKind.SECRET) {
                        isSecret = true
                    }
                    ancestors += opened.value.metadata.policy
                } else {
                    ancestors += RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L)
                }
            }
        }

        val effective = PolicyEvaluator.intersectAncestorPolicies(ancestors)
        return effective to isSecret
    }

    fun buildWorkbookSheetPages(
        binding: DeterministicDatasetBinding,
        pageCap: Int = RichProposalCaps.MAX_PAGE_ROWS,
    ): Map<String, SheetPageDataUi> {
        val authorizedSheets = binding.workbookFacade?.sheets.orEmpty()
        if (authorizedSheets.isEmpty()) return emptyMap()
        val effectiveCap = pageCap.coerceIn(1, RichProposalCaps.MAX_PAGE_ROWS)
        return authorizedSheets.associate { tab ->
            val mapped = mapParsedTableToUi(tab.table, effectiveCap)
            tab.sheetId to SheetPageDataUi(
                sheetId = tab.sheetId,
                sheetName = tab.sheetName,
                columns = mapped.columns,
                rows = mapped.rows,
                totalRowCount = mapped.totalRows,
            )
        }
    }

    fun buildScopedFollowUpLabel(
        block: RichArtifactBlockUi,
        activeTab: ArtifactWorkspaceTabKind?,
        selectedDetailLabel: String? = null,
    ): String {
        val cleanTitle = block.title.replace(Regex("[\\p{Cntrl}]"), " ").replace(Regex("\\s+"), " ").trim().take(40)
        val tabPart = activeTab?.let { " · ${it.displayLabel}" }.orEmpty()
        val detailPart = selectedDetailLabel
            ?.replace(Regex("[\\p{Cntrl}]"), " ")
            ?.replace(Regex("\\s+"), " ")
            ?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?.let { " (${it.take(32)})" }
            .orEmpty()
        return "Scoped: $cleanTitle$tabPart$detailPart".take(120)
    }

    fun formatSafeCsvExport(block: RichArtifactBlockUi): String {
        val rows = when (block) {
            is RichArtifactBlockUi.DataTableBlockUi -> buildList {
                add(block.columns.map { it.name })
                block.rows.forEach { row ->
                    add(block.columns.indices.map { idx -> row.cells.getOrNull(idx)?.rawText ?: "" })
                }
            }
            is RichArtifactBlockUi.SheetViewBlockUi -> buildList {
                add(block.columns.map { it.name })
                block.rows.forEach { row ->
                    add(block.columns.indices.map { idx -> row.cells.getOrNull(idx)?.rawText ?: "" })
                }
            }
            is RichArtifactBlockUi.ChartBlockUi -> buildList {
                add(listOf(block.xAxisLabel ?: "Category") + block.series.map { it.seriesName })
                val first = block.series.firstOrNull()?.points.orEmpty()
                first.indices.forEach { idx ->
                    val label = first[idx].label
                    val vals = block.series.map { s -> s.points.getOrNull(idx)?.formattedValue ?: "" }
                    add(listOf(label) + vals)
                }
            }
            is RichArtifactBlockUi.KpiMetricsBlockUi -> buildList {
                add(listOf("Metric", "Value", "Unit", "Delta"))
                block.tiles.forEach { tile ->
                    add(listOf(tile.label, tile.formattedValue, tile.unitOrCurrency.orEmpty(), tile.deltaLabel.orEmpty()))
                }
            }
            is RichArtifactBlockUi.ComparisonCalloutBlockUi -> buildList {
                add(listOf("Criterion", block.leftHeader, block.rightHeader))
                block.rows.forEach { row ->
                    add(listOf(row.criterion, row.leftValue, row.rightValue))
                }
            }
            is RichArtifactBlockUi.DiagramBlockUi -> buildList {
                add(listOf("From", "To", "Edge"))
                block.edges.forEach { e ->
                    add(listOf(e.fromNodeId, e.toNodeId, e.label.orEmpty()))
                }
            }
            is RichArtifactBlockUi.SourcePreviewBlockUi -> listOf(
                listOf("Source", "Revision", "Excerpt"),
                listOf(block.sourceTitle, block.revision.toString(), block.excerpt),
            )
        }
        return rows.joinToString("\n") { line ->
            line.joinToString(",") { raw ->
                val neutralized = CsvDatasetParser.sanitizeExportCell(raw)
                val escaped = neutralized.replace("\"", "\"\"")
                if (escaped.any { it == ',' || it == '"' || it == '\n' || it == '\r' }) {
                    "\"$escaped\""
                } else {
                    escaped
                }
            }
        }
    }

    fun formatArtifactNoteMarkdown(block: RichArtifactBlockUi): String = buildString {
        append("# ").append(block.title).append("\n\n")
        append("> ").append(block.provenance.groundingBadgeLabel)
        append(" · ").append(block.provenance.observedSource.name)
        block.provenance.sourceLineageSummary?.let { append(" · ").append(it) }
        append("\n\n")
        when (block) {
            is RichArtifactBlockUi.KpiMetricsBlockUi -> {
                block.tiles.forEach { tile ->
                    append("- **").append(tile.label).append("**: ").append(tile.formattedValue)
                    tile.unitOrCurrency?.let { append(" ").append(it) }
                    append("\n")
                }
            }
            is RichArtifactBlockUi.ChartBlockUi -> {
                block.series.forEach { s ->
                    append("## ").append(s.seriesName).append("\n")
                    s.points.forEach { pt ->
                        append("- ").append(pt.label).append(": ").append(pt.formattedValue).append("\n")
                    }
                }
            }
            is RichArtifactBlockUi.DataTableBlockUi -> {
                append(formatSafeCsvExport(block))
            }
            is RichArtifactBlockUi.SheetViewBlockUi -> {
                append(formatSafeCsvExport(block))
            }
            is RichArtifactBlockUi.DiagramBlockUi -> {
                block.edges.forEach { e ->
                    append("- ").append(e.fromNodeId).append(" -> ").append(e.toNodeId)
                    e.label?.let { append(" (").append(it).append(")") }
                    append("\n")
                }
            }
            is RichArtifactBlockUi.ComparisonCalloutBlockUi -> {
                block.rows.forEach { row ->
                    append("- **").append(row.criterion).append("**: ")
                        .append(block.leftHeader).append("=").append(row.leftValue)
                        .append(" | ").append(block.rightHeader).append("=").append(row.rightValue).append("\n")
                }
            }
            is RichArtifactBlockUi.SourcePreviewBlockUi -> {
                append(block.excerpt)
            }
        }
    }.trim()

    fun formatArtifactCopyText(block: RichArtifactBlockUi): String = when (block) {
        is RichArtifactBlockUi.DataTableBlockUi,
        is RichArtifactBlockUi.SheetViewBlockUi -> formatSafeCsvExport(block)
        else -> formatArtifactNoteMarkdown(block)
    }

    companion object {
        private val VAULTLENS_FENCE_REGEX = Regex(
            """```[ \t]*vaultlens[-_]rich(?:[-_]v\d+)?[ \t]*\r?\n?([\s\S]*?)```""",
            RegexOption.IGNORE_CASE,
        )
        private val GENERIC_JSON_FENCE_REGEX = Regex(
            """```[ \t]*(?:json|jsonc)?[ \t]*\r?\n([\s\S]*?)[ \t]*```""",
            RegexOption.IGNORE_CASE,
        )
        private val UNCLOSED_VAULTLENS_FENCE_REGEX = Regex(
            """```[ \t]*vaultlens[-_a-z0-9]*[\s\S]*$""",
            RegexOption.IGNORE_CASE,
        )
        private val UNCLOSED_JSON_FENCE_REGEX = Regex(
            """```[ \t]*(?:json|jsonc)?[ \t]*\r?\n([\s\S]*)$""",
            RegexOption.IGNORE_CASE,
        )
        private val TRAILING_PARTIAL_FENCE_TAG_REGEX = Regex(
            """```[ \t]*(?:v(?:a(?:u(?:l(?:t(?:l(?:e(?:n(?:s[-_a-z0-9]*)?)?)?)?)?)?)?)?|j(?:s(?:o(?:n(?:c)?)?)?)?)?[ \t]*$""",
            RegexOption.IGNORE_CASE,
        )
        private val FENCE_MARKER_LINE_REGEX = Regex(
            """^[ \t]*```""",
            RegexOption.MULTILINE,
        )
        private val HAS_SCHEMA_VERSION_REGEX = Regex(""""schemaVersion"\s*:""")
        private val HAS_BLOCKS_ARRAY_REGEX = Regex(""""blocks"\s*:\s*\[""")
        private val HAS_RICH_BLOCK_KIND_REGEX = Regex(
            """"kind"\s*:\s*"(?:KPI_METRICS|CHART|DATA_TABLE|SHEET_VIEW|DIAGRAM|COMPARISON_CALLOUT|SOURCE_PREVIEW)""""
        )
        private val SPECULATIVE_RICH_JSON_PREFIX_REGEX = Regex(
            """^\{\s*(?:"(?:s(?:c(?:h(?:e(?:m(?:a(?:V(?:e(?:r(?:s(?:i(?:o(?:n(?:"\s*(?::\s*(?:\d+\s*(?:,\s*(?:"(?:b(?:l(?:o(?:c(?:k(?:s(?:"\s*:?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?|b(?:l(?:o(?:c(?:k(?:s(?:"\s*:?)?)?)?)?)?)?)?)?$"""
        )

        private val MONEY_CODE_REGEX = Regex(
            """^([A-Za-z]{3})\s*([+\-]?\d[\d,]*(?:\.\d+)?)$"""
        )
        private val MONEY_SYMBOL_REGEX = Regex(
            """^([\$€£¥₹])\s*([+\-]?\d[\d,]*(?:\.\d+)?)$"""
        )

        private fun normalizeFenceBody(raw: String): String =
            raw.replace("\r\n", "\n").replace('\r', '\n').trim()

        private fun isRichProposalJsonBody(rawBody: String): Boolean {
            val normalized = normalizeFenceBody(rawBody)
            if (!normalized.startsWith("{") || !normalized.endsWith("}")) return false
            if (!HAS_BLOCKS_ARRAY_REGEX.containsMatchIn(normalized)) return false
            return HAS_SCHEMA_VERSION_REGEX.containsMatchIn(normalized) ||
                HAS_RICH_BLOCK_KIND_REGEX.containsMatchIn(normalized)
        }

        private fun isStreamingRichJsonBody(partialBody: String): Boolean {
            val normalized = normalizeFenceBody(partialBody)
            if (normalized.isEmpty()) return true
            if (!normalized.startsWith("{")) return false
            if (HAS_SCHEMA_VERSION_REGEX.containsMatchIn(normalized) &&
                (HAS_BLOCKS_ARRAY_REGEX.containsMatchIn(normalized) || normalized.length <= 160)
            ) {
                return true
            }
            if (HAS_BLOCKS_ARRAY_REGEX.containsMatchIn(normalized) &&
                (HAS_RICH_BLOCK_KIND_REGEX.containsMatchIn(normalized) || normalized.length <= 160)
            ) {
                return true
            }
            return normalized.length <= 96 && SPECULATIVE_RICH_JSON_PREFIX_REGEX.matches(normalized)
        }

        private fun stripTrailingUnclosedRichFence(text: String): String {
            var working = text.replace(UNCLOSED_VAULTLENS_FENCE_REGEX, "")
            val jsonMatch = UNCLOSED_JSON_FENCE_REGEX.find(working)
            if (jsonMatch != null && isStreamingRichJsonBody(jsonMatch.groupValues[1])) {
                working = working.removeRange(jsonMatch.range)
            }
            val trailingMatch = TRAILING_PARTIAL_FENCE_TAG_REGEX.find(working)
            if (trailingMatch != null) {
                val prefix = working.substring(0, trailingMatch.range.first)
                val openFenceCountBeforeTrailing = FENCE_MARKER_LINE_REGEX.findAll(prefix).count()
                if (openFenceCountBeforeTrailing % 2 == 0) {
                    working = working.removeRange(trailingMatch.range)
                }
            }
            return working
        }

        fun stripRichProposalFence(text: String): String {
            var working = text.replace(VAULTLENS_FENCE_REGEX, "")
            working = GENERIC_JSON_FENCE_REGEX.replace(working) { match ->
                if (isRichProposalJsonBody(match.groupValues[1])) "" else match.value
            }
            return stripTrailingUnclosedRichFence(working).trim()
        }

        fun extractFence(text: String): Pair<String, String?> {
            data class MatchedRichFence(val range: IntRange, val rawJson: String)

            val matchedFences = mutableListOf<MatchedRichFence>()
            for (m in VAULTLENS_FENCE_REGEX.findAll(text)) {
                matchedFences += MatchedRichFence(m.range, normalizeFenceBody(m.groupValues[1]))
            }
            for (m in GENERIC_JSON_FENCE_REGEX.findAll(text)) {
                val overlapsExisting = matchedFences.any { existing ->
                    m.range.first <= existing.range.last && existing.range.first <= m.range.last
                }
                if (!overlapsExisting && isRichProposalJsonBody(m.groupValues[1])) {
                    matchedFences += MatchedRichFence(m.range, normalizeFenceBody(m.groupValues[1]))
                }
            }

            if (matchedFences.isEmpty()) {
                val cleanedUnclosed = stripTrailingUnclosedRichFence(text).trim()
                return cleanedUnclosed to null
            }

            val sorted = matchedFences.sortedBy { it.range.first }
            val sb = StringBuilder(text.length)
            var cursor = 0
            for (f in sorted) {
                if (f.range.first > cursor) {
                    sb.append(text, cursor, f.range.first)
                }
                cursor = f.range.last + 1
            }
            if (cursor < text.length) {
                sb.append(text, cursor, text.length)
            }
            val cleanedProse = stripTrailingUnclosedRichFence(sb.toString()).trim()

            if (sorted.size == 1) {
                return cleanedProse to sorted.single().rawJson
            }

            val mergedBlocks = mutableListOf<RichResponseProposal>()
            val seenIds = HashSet<String>()
            for (f in sorted) {
                val parsed = RichResponseProposalValidator.parseAndValidate(f.rawJson)
                if (parsed is RichProposalValidationResult.Valid) {
                    for (block in parsed.envelope.blocks) {
                        if (mergedBlocks.size >= RichProposalCaps.MAX_BLOCKS_PER_TURN) break
                        if (seenIds.add(block.blockId)) {
                            mergedBlocks += block
                        }
                    }
                }
            }
            val combinedRaw = if (mergedBlocks.isNotEmpty()) {
                RichResponseProposalValidator.encodeCanonical(
                    RichResponseEnvelopeProposal(
                        schemaVersion = RichProposalCaps.SUPPORTED_SCHEMA_VERSION,
                        blocks = mergedBlocks,
                    )
                )
            } else {
                sorted.first().rawJson
            }
            return cleanedProse to combinedRaw
        }
    }
}
