package com.vaultlens.core.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.ChartGeometryKind
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.RichProposalCaps
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.ui.analytics.ChartSeriesBarUi
import com.vaultlens.core.ui.analytics.ChartSeriesGroupUi
import com.vaultlens.core.ui.analytics.DataTablePresentationMode
import com.vaultlens.core.ui.analytics.DeterministicChartCard
import com.vaultlens.core.ui.analytics.DeterministicChartKind
import com.vaultlens.core.ui.analytics.DeterministicChartUiState
import com.vaultlens.core.ui.analytics.ResponseDataTable
import com.vaultlens.core.ui.analytics.SheetPresentationMode
import com.vaultlens.core.ui.analytics.SheetResultExplorer
import com.vaultlens.core.ui.artifact.ArtifactGroundingKind
import com.vaultlens.core.ui.artifact.ArtifactProvenanceFooterUi
import com.vaultlens.core.ui.artifact.ComparisonCalloutCard
import com.vaultlens.core.ui.artifact.KpiMetricStripCard
import com.vaultlens.core.ui.artifact.ResponseDiagramCard
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import com.vaultlens.core.ui.artifact.SourcePreviewCard
import com.vaultlens.core.ui.artifact.displayLabel
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons
import com.vaultlens.core.ui.theme.VaultShapes
import java.math.BigDecimal
import java.math.RoundingMode
import kotlin.math.abs

/**
 * Bounded inline rich artifact card rendered strictly on completed assistant turns below
 * `SafeMarkdownBlock` prose.
 *
 * Dispatches all 7 allowlisted `:core:ui` rich renderers inside a single `VaultShapes.medium`
 * (`18.dp`) hairline container with a mandatory provenance footer and explicit `Open Workspace` CTA.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RichResponseCard(
    block: RichArtifactBlockUi,
    onOpenWorkspace: (RichArtifactBlockUi) -> Unit,
    modifier: Modifier = Modifier,
    onInspectSource: ((String) -> Unit)? = null,
    onOpenNote: ((String) -> Unit)? = null,
    isSourceStaleOrRestricted: Boolean = false,
    sourceUnavailableReason: String? = null,
    openWorkspaceFocusRequester: FocusRequester? = null,
) {
    val trust = LocalTrustColors.current
    val sanitizedTitle = sanitizeCardText(block.title, RichProposalCaps.MAX_TITLE_LABEL_CHARS)
    val sanitizedCaption = block.caption
        ?.let { sanitizeCardText(it, RichProposalCaps.MAX_CAPTION_CHARS) }
        ?.takeIf { it.isNotBlank() }

    val (kindIcon, kindLabel) = resolveArtifactKindIconAndLabel(block)
    val isVaultTier = block.provenance.storageTier == StorageTier.VAULT

    Surface(
        modifier = modifier
            .fillMaxWidth()
            .testTag("rich_response_card_${block.blockId}"),
        shape = VaultShapes.medium,
        color = trust.surfaceContainerHigh,
        border = BorderStroke(1.dp, trust.outlineSubtle),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            // Zone 1: Card Header (Artifact icon, sanitized title, tier badge, optional caption)
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = kindIcon,
                        contentDescription = kindLabel,
                        tint = if (isVaultTier) trust.vaultIndigo else trust.onDeviceTeal,
                        modifier = Modifier.size(20.dp),
                    )
                    Text(
                        text = sanitizedTitle,
                        style = MaterialTheme.typography.titleMedium,
                        color = trust.primaryInk,
                        modifier = Modifier.weight(1f),
                    )
                    InlineProvenanceBadge(
                        text = block.provenance.storageTier.name,
                        fg = if (isVaultTier) trust.vaultIndigo else trust.mutedMetadata,
                        bg = if (isVaultTier) trust.vaultContainer else trust.surfaceContainer,
                        border = if (isVaultTier) trust.vaultBorder else trust.outlineSubtle,
                        modifier = Modifier.testTag("artifact_tier_badge_${block.blockId}"),
                    )
                }
                if (sanitizedCaption != null) {
                    Text(
                        text = sanitizedCaption,
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.mutedMetadata,
                    )
                }
            }

            // Zone 2: Bounded Interactive Preview Slot (All 7 real :core:ui renderers)
            when (block) {
                is RichArtifactBlockUi.KpiMetricsBlockUi -> {
                    KpiMetricStripCard(
                        block = block,
                        showProvenanceFooter = false,
                        showHeader = false,
                        embedded = true,
                    )
                }
                is RichArtifactBlockUi.ChartBlockUi -> {
                    DeterministicChartCard(
                        state = block.toDeterministicChartUiState(),
                        showHeader = false,
                        embedded = true,
                        compactHeightDp = 180,
                    )
                }
                is RichArtifactBlockUi.DataTableBlockUi -> {
                    ResponseDataTable(
                        block = block,
                        mode = DataTablePresentationMode.INLINE_PREVIEW,
                        onOpenWorkspace = null,
                        showHeader = false,
                        showProvenanceFooter = false,
                        embedded = true,
                    )
                }
                is RichArtifactBlockUi.SheetViewBlockUi -> {
                    SheetResultExplorer(
                        block = block,
                        mode = SheetPresentationMode.INLINE_PREVIEW,
                        onOpenWorkspace = null,
                        showHeader = false,
                        showProvenanceFooter = false,
                        embedded = true,
                    )
                }
                is RichArtifactBlockUi.DiagramBlockUi -> {
                    ResponseDiagramCard(
                        block = block,
                        showProvenanceFooter = false,
                        isCompactPreview = true,
                        showHeader = false,
                        embedded = true,
                    )
                }
                is RichArtifactBlockUi.ComparisonCalloutBlockUi -> {
                    ComparisonCalloutCard(
                        block = block,
                        showProvenanceFooter = false,
                        showHeader = false,
                        embedded = true,
                    )
                }
                is RichArtifactBlockUi.SourcePreviewBlockUi -> {
                    SourcePreviewCard(
                        block = block,
                        isStaleOrRestricted = isSourceStaleOrRestricted,
                        unavailableReason = sourceUnavailableReason,
                        onInspectSource = onInspectSource,
                        onOpenNote = onOpenNote,
                        showProvenanceFooter = false,
                        showHeader = false,
                        embedded = true,
                    )
                }
            }

            // Zone 3: Mandatory Provenance Footer + Explicit Open Workspace CTA
            RichProvenanceFooter(
                blockId = block.blockId,
                provenance = block.provenance,
                openWorkspaceEnabled = !(block is RichArtifactBlockUi.SourcePreviewBlockUi && isSourceStaleOrRestricted),
                onOpenWorkspace = { onOpenWorkspace(block) },
                openWorkspaceFocusRequester = openWorkspaceFocusRequester,
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RichProvenanceFooter(
    blockId: String,
    provenance: ArtifactProvenanceFooterUi,
    openWorkspaceEnabled: Boolean,
    onOpenWorkspace: () -> Unit,
    openWorkspaceFocusRequester: FocusRequester? = null,
) {
    val trust = LocalTrustColors.current
    val (sourceFg, sourceBg, sourceBorder) = when (provenance.observedSource) {
        ObservedInferenceSource.ON_DEVICE -> Triple(trust.onDeviceTeal, trust.onDeviceContainer, trust.onDeviceBorder)
        ObservedInferenceSource.IN_CLOUD -> Triple(trust.approvedCloudSky, trust.approvedCloudContainer, trust.approvedCloudBorder)
        ObservedInferenceSource.UNKNOWN -> Triple(trust.blockedCrimson, trust.blockedContainer, trust.blockedBorder)
    }
    val isExact = provenance.groundingKind == ArtifactGroundingKind.EXACT_BIG_DECIMAL
    val (groundingFg, groundingBg, groundingBorder) = if (isExact) {
        Triple(trust.onDeviceTeal, trust.onDeviceContainer, trust.onDeviceBorder)
    } else {
        Triple(trust.deviceOnlyAmber, trust.deviceOnlyContainer, trust.deviceOnlyBorder)
    }
    val groundingDescription = if (isExact) {
        "Exact BigDecimal grounding verified by host computation"
    } else {
        "Illustrative non-computed example, not derived from host BigDecimal calculation"
    }

    HorizontalDivider(color = trust.outlineSubtle)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            InlineProvenanceBadge(
                text = provenance.observedSource.displayLabel(),
                fg = sourceFg,
                bg = sourceBg,
                border = sourceBorder,
                modifier = Modifier
                    .testTag("artifact_observed_source_$blockId")
                    .semantics {
                        contentDescription = "Observed inference source ${provenance.observedSource.displayLabel()}"
                    },
            )
            InlineProvenanceBadge(
                text = provenance.groundingBadgeLabel,
                fg = groundingFg,
                bg = groundingBg,
                border = groundingBorder,
                modifier = Modifier
                    .testTag("artifact_grounding_badge_$blockId")
                    .semantics {
                        contentDescription = groundingDescription
                    },
            )
        }

        val lineageParts = listOfNotNull(
            provenance.sourceLineageSummary?.takeIf { it.isNotBlank() },
            provenance.truncationNotice?.takeIf { provenance.isTruncated && it.isNotBlank() },
        )
        if (lineageParts.isNotEmpty()) {
            Text(
                text = lineageParts.joinToString(" · "),
                style = MaterialTheme.typography.labelMedium,
                color = trust.mutedMetadata,
            )
        }

        FilledTonalButton(
            onClick = onOpenWorkspace,
            enabled = openWorkspaceEnabled,
            modifier = Modifier
                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                .let { base ->
                    if (openWorkspaceFocusRequester != null) {
                        base.focusRequester(openWorkspaceFocusRequester)
                    } else {
                        base
                    }
                }
                .testTag("artifact_open_workspace_$blockId"),
        ) {
            Icon(
                imageVector = VaultIcons.Sparkle,
                contentDescription = null,
                modifier = Modifier.size(18.dp),
            )
            Text(
                text = "Open Workspace",
                modifier = Modifier.padding(start = 6.dp),
            )
        }
    }
}

@Composable
private fun InlineProvenanceBadge(
    text: String,
    fg: Color,
    bg: Color,
    border: Color,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = VaultShapes.extraSmall,
        color = bg,
        border = BorderStroke(1.dp, border),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelMedium,
            color = fg,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
        )
    }
}

/**
 * Converts a verified [RichArtifactBlockUi.ChartBlockUi] into [DeterministicChartUiState]
 * using exact [BigDecimal] scaling for Compose Canvas rendering.
 */
fun RichArtifactBlockUi.ChartBlockUi.toDeterministicChartUiState(): DeterministicChartUiState {
    val allPoints = series.flatMap { it.points }
    val maxAbs = allPoints.maxOfOrNull { it.exactValue.abs() }
        ?.takeIf { it > BigDecimal.ZERO }
        ?: BigDecimal.ONE
    val secondaryValues = allPoints.mapNotNull { it.secondaryExactValue }
    val minX = secondaryValues.minOrNull()
    val maxX = secondaryValues.maxOrNull()

    val mappedGroups = series.take(RichProposalCaps.MAX_CHART_SERIES).map { s ->
        val pts = s.points.take(RichProposalCaps.MAX_CHART_POINTS).map { pt ->
            val isZero = pt.exactValue.compareTo(BigDecimal.ZERO) == 0
            val signedRatio = if (isZero) {
                0f
            } else {
                pt.exactValue.divide(maxAbs, 6, RoundingMode.HALF_EVEN).toFloat().coerceIn(-1f, 1f)
            }
            val xRatio = pt.secondaryExactValue?.let { sx ->
                if (minX == null || maxX == null || maxX <= minX) {
                    0.5f
                } else {
                    sx.subtract(minX)
                        .divide(maxX.subtract(minX), 6, RoundingMode.HALF_EVEN)
                        .toFloat()
                        .coerceIn(0f, 1f)
                }
            }
            ChartSeriesBarUi(
                label = pt.label,
                formattedValue = pt.formattedValue,
                proportion = abs(signedRatio),
                signedRatio = signedRatio,
                isZero = isZero,
                xFormatted = pt.secondaryFormattedValue,
                xProportion = xRatio,
                count = pt.count,
            )
        }
        ChartSeriesGroupUi(
            seriesId = s.seriesId,
            seriesLabel = s.seriesName,
            points = pts,
        )
    }

    val primaryBars = mappedGroups.firstOrNull { it.points.isNotEmpty() }?.points ?: emptyList()
    val chartKind = when (geometry) {
        ChartGeometryKind.HORIZONTAL_BAR -> DeterministicChartKind.HORIZONTAL_BAR
        ChartGeometryKind.VERTICAL_BAR -> DeterministicChartKind.VERTICAL_BAR
        ChartGeometryKind.GROUPED_BAR -> DeterministicChartKind.GROUPED_BAR
        ChartGeometryKind.LINE,
        ChartGeometryKind.AREA_TREND -> DeterministicChartKind.LINE_TREND
        ChartGeometryKind.SCATTER -> DeterministicChartKind.SCATTER
        ChartGeometryKind.VALIDATED_DONUT -> DeterministicChartKind.VALIDATED_DONUT
    }
    val effectiveUnit = unitOrCurrency ?: series.firstOrNull()?.unitOrCurrency ?: ""
    val summary = buildString {
        append("Rows: $rowCount")
        formattedTotal?.takeIf { it.isNotBlank() }?.let { total ->
            val withUnit = if (effectiveUnit.isNotBlank() && !total.contains(effectiveUnit, ignoreCase = true)) {
                "$total $effectiveUnit"
            } else {
                total
            }
            append(" · Total: $withUnit")
        }
    }
    return DeterministicChartUiState(
        chartId = blockId,
        title = title,
        summaryStatement = summary,
        metricLabel = effectiveUnit,
        bars = primaryBars,
        isZeroVarianceOrEmpty = allPoints.isEmpty(),
        chartKind = chartKind,
        seriesGroups = if (mappedGroups.size >= 2) mappedGroups else emptyList(),
        nullCount = nullCount,
        zeroCount = zeroCount,
        rowCount = rowCount,
        datasetRevision = provenance.sourceRevision,
        truncated = provenance.isTruncated,
    )
}

private fun resolveArtifactKindIconAndLabel(block: RichArtifactBlockUi): Pair<ImageVector, String> =
    when (block) {
        is RichArtifactBlockUi.KpiMetricsBlockUi -> VaultIcons.Sparkle to "KPI metrics artifact"
        is RichArtifactBlockUi.ChartBlockUi -> VaultIcons.Dataset to "Chart artifact"
        is RichArtifactBlockUi.DataTableBlockUi -> VaultIcons.Dataset to "Data table artifact"
        is RichArtifactBlockUi.SheetViewBlockUi -> VaultIcons.Dataset to "Spreadsheet artifact"
        is RichArtifactBlockUi.DiagramBlockUi -> VaultIcons.Info to "Diagram artifact"
        is RichArtifactBlockUi.ComparisonCalloutBlockUi -> VaultIcons.Sparkle to "Comparison artifact"
        is RichArtifactBlockUi.SourcePreviewBlockUi -> {
            if (block.sourceKind.equals("NOTE", ignoreCase = true)) {
                VaultIcons.Note to "Note source artifact"
            } else {
                VaultIcons.Document to "Document source artifact"
            }
        }
    }

private fun sanitizeCardText(raw: String, maxChars: Int): String = raw
    .replace(Regex("[\\p{Cntrl}&&[^\t\n ]]"), " ")
    .replace(Regex("\\s+"), " ")
    .trim()
    .take(maxChars)
