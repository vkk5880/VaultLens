package com.vaultlens.core.ui.analytics

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalReducedMotion
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.roundToInt

@Immutable
enum class DeterministicChartKind {
    HORIZONTAL_BAR,
    VERTICAL_BAR,
    GROUPED_BAR,
    LINE_TREND,
    SCATTER,
    VALIDATED_DONUT,
}

@Immutable
data class ChartSeriesBarUi(
    val label: String,
    val formattedValue: String,
    val proportion: Float,
    val signedRatio: Float = proportion,
    val isZero: Boolean = false,
    val xFormatted: String? = null,
    val xProportion: Float? = null,
    val count: Int? = null,
)

@Immutable
data class ChartSeriesGroupUi(
    val seriesId: String,
    val seriesLabel: String,
    val points: List<ChartSeriesBarUi>,
)

@Immutable
data class DeterministicChartUiState(
    val chartId: String,
    val title: String,
    val summaryStatement: String,
    val metricLabel: String,
    val bars: List<ChartSeriesBarUi>,
    val isZeroVarianceOrEmpty: Boolean = false,
    val chartKind: DeterministicChartKind = DeterministicChartKind.HORIZONTAL_BAR,
    val seriesGroups: List<ChartSeriesGroupUi> = emptyList(),
    val nullCount: Int = 0,
    val zeroCount: Int = 0,
    val rowCount: Int? = null,
    val datasetRevision: Long? = null,
    val truncated: Boolean = false,
)

fun computeBarExtentPx(
    signedRatio: Float,
    isZero: Boolean,
    positiveRangePx: Float,
): Float {
    if (isZero || signedRatio == 0f || positiveRangePx <= 0f) return 0f
    return positiveRangePx * abs(signedRatio).coerceIn(0f, 1f)
}

fun computeSignedZeroAxisFraction(points: List<ChartSeriesBarUi>): Float {
    if (points.isEmpty()) return 0f
    val minR = points.minOf { if (it.isZero) 0f else it.signedRatio }.coerceAtMost(0f)
    val maxR = points.maxOf { if (it.isZero) 0f else it.signedRatio }.coerceAtLeast(0f)
    if (minR >= 0f) return 0f
    if (maxR <= 0f) return 1f
    return (-minR) / (maxR - minR)
}

fun resolveEffectiveChartKind(
    requestedKind: DeterministicChartKind,
    bars: List<ChartSeriesBarUi>,
    seriesGroups: List<ChartSeriesGroupUi>,
    metricLabel: String,
): DeterministicChartKind {
    if (requestedKind == DeterministicChartKind.VALIDATED_DONUT) {
        val singleUnit = !metricLabel.contains("MIXED", ignoreCase = true)
        val validSliceCount = bars.size in 2..8
        val nonNegative = bars.all { !it.label.isBlank() && (it.isZero || it.signedRatio >= 0f) }
        val hasPositiveSum = bars.any { !it.isZero && it.signedRatio > 0f }
        return if (singleUnit && validSliceCount && nonNegative && hasPositiveSum) {
            DeterministicChartKind.VALIDATED_DONUT
        } else {
            DeterministicChartKind.HORIZONTAL_BAR
        }
    }
    if (requestedKind == DeterministicChartKind.GROUPED_BAR && seriesGroups.size < 2) {
        return DeterministicChartKind.VERTICAL_BAR
    }
    return requestedKind
}

/**
 * Multi-kind offline Compose Canvas chart displaying exact pre-computed BigDecimal values,
 * true signed zero-baselines, interactive tap/drag scrub callouts, and an accessible Table view.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun DeterministicChartCard(
    state: DeterministicChartUiState,
    modifier: Modifier = Modifier,
    showHeader: Boolean = true,
    embedded: Boolean = false,
    compactHeightDp: Int? = null,
) {
    val trust = LocalTrustColors.current
    val haptics = LocalHapticFeedback.current
    val reducedMotion = LocalReducedMotion.current

    val boundedBars = remember(state.bars) { state.bars.take(50) }
    val boundedGroups = remember(state.seriesGroups) {
        state.seriesGroups.take(4).map { it.copy(points = it.points.take(50)) }
    }
    val effectiveKind = remember(state.chartKind, boundedBars, boundedGroups, state.metricLabel) {
        resolveEffectiveChartKind(state.chartKind, boundedBars, boundedGroups, state.metricLabel)
    }
    val donutFellBack = state.chartKind == DeterministicChartKind.VALIDATED_DONUT &&
        effectiveKind != DeterministicChartKind.VALIDATED_DONUT

    var showTable by remember(state.chartId) { mutableStateOf(false) }
    var selectedIndex by remember(state.chartId) { mutableStateOf<Int?>(null) }
    var visibleSeriesIds by remember(state.chartId, boundedGroups) {
        mutableStateOf(boundedGroups.map { it.seriesId }.toSet())
    }

    val activeGroups = remember(boundedGroups, visibleSeriesIds) {
        boundedGroups.filter { it.seriesId in visibleSeriesIds }
    }
    val activePoints = remember(boundedBars, activeGroups, effectiveKind) {
        if (effectiveKind == DeterministicChartKind.GROUPED_BAR && activeGroups.isNotEmpty()) {
            activeGroups.first().points
        } else {
            boundedBars
        }
    }
    val allActiveScalePoints = remember(activePoints, activeGroups, effectiveKind) {
        if (effectiveKind == DeterministicChartKind.GROUPED_BAR && activeGroups.isNotEmpty()) {
            activeGroups.flatMap { it.points }
        } else {
            activePoints
        }
    }

    val seriesPalette = listOf(
        trust.onDeviceTeal,
        trust.approvedCloudSky,
        trust.vaultIndigo,
        trust.deviceOnlyAmber,
    )

    val chartBody: @Composable () -> Unit = {
        if (showHeader) {
            Text(state.title, style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
        }
        Text(state.summaryStatement, style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                MetricTruthChip(
                    text = "Nulls: ${state.nullCount}",
                    tag = "chart_null_badge_${state.chartId}",
                )
                MetricTruthChip(
                    text = "Zeros: ${state.zeroCount}",
                    tag = "chart_zero_badge_${state.chartId}",
                )
                state.datasetRevision?.let { rev ->
                    MetricTruthChip(text = "rev $rev")
                }
                if (state.truncated) {
                    MetricTruthChip(text = "Truncated to first 100,000 rows")
                }
            }

            if (donutFellBack) {
                Text(
                    text = "Donut fallback: showing Horizontal Bar (requires 2–8 non-negative single-unit slices).",
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.deviceOnlyAmber,
                    modifier = Modifier.testTag("chart_donut_fallback_notice_${state.chartId}"),
                )
            }

            if (state.isZeroVarianceOrEmpty || activePoints.isEmpty()) {
                Text(
                    text = "No numeric rows available for chart.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.mutedMetadata,
                )
            } else {
                SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
                    SegmentedButton(
                        selected = !showTable,
                        onClick = { showTable = false },
                        shape = SegmentedButtonDefaults.itemShape(0, 2, baseShape = MaterialTheme.shapes.small),
                        modifier = Modifier
                            .sizeIn(minHeight = 48.dp)
                            .testTag("chart_view_tab_${state.chartId}"),
                        label = { Text("Chart") },
                    )
                    SegmentedButton(
                        selected = showTable,
                        onClick = { showTable = true },
                        shape = SegmentedButtonDefaults.itemShape(1, 2, baseShape = MaterialTheme.shapes.small),
                        modifier = Modifier
                            .sizeIn(minHeight = 48.dp)
                            .testTag("table_view_tab_${state.chartId}"),
                        label = { Text("Table") },
                    )
                }

                if (boundedGroups.size >= 2) {
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        boundedGroups.forEachIndexed { idx, group ->
                            val isSelected = group.seriesId in visibleSeriesIds
                            FilterChip(
                                selected = isSelected,
                                onClick = {
                                    val next = if (isSelected && visibleSeriesIds.size > 1) {
                                        visibleSeriesIds - group.seriesId
                                    } else {
                                        visibleSeriesIds + group.seriesId
                                    }
                                    visibleSeriesIds = next
                                },
                                leadingIcon = if (isSelected) {
                                    {
                                        Icon(
                                            imageVector = VaultIcons.Check,
                                            contentDescription = null,
                                            tint = seriesPalette[idx % seriesPalette.size],
                                            modifier = Modifier.size(16.dp),
                                        )
                                    }
                                } else null,
                                label = { Text(group.seriesLabel) },
                                modifier = Modifier
                                    .sizeIn(minHeight = 48.dp)
                                    .testTag("chart_series_legend_${group.seriesId}"),
                            )
                        }
                    }
                }

                if (showTable) {
                    ChartTableFallbackView(
                        chartId = state.chartId,
                        metricLabel = state.metricLabel,
                        points = activePoints,
                        groups = if (effectiveKind == DeterministicChartKind.GROUPED_BAR) activeGroups else emptyList(),
                    )
                } else {
                    val accessibilitySummary = buildString {
                        append(state.title)
                        if (state.summaryStatement.isNotBlank()) {
                            append(" (")
                            append(state.summaryStatement)
                            append(")")
                        }
                        append(": ")
                        allActiveScalePoints.forEach { bar ->
                            append("${bar.label} = ${bar.formattedValue} ${state.metricLabel}; ")
                        }
                    }

                    val maxCap = compactHeightDp ?: 240
                    val canvasHeight = when (effectiveKind) {
                        DeterministicChartKind.HORIZONTAL_BAR -> (activePoints.size * 30).coerceIn(84, maxCap).dp
                        else -> (compactHeightDp ?: 200).dp
                    }

                    val safeSelectedIndex = selectedIndex?.takeIf { it in activePoints.indices }
                    val updateSelection: (Int) -> Unit = { nextIdx ->
                        val clamped = nextIdx.coerceIn(0, activePoints.lastIndex)
                        if (selectedIndex != clamped) {
                            selectedIndex = clamped
                            if (!reducedMotion) {
                                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                            }
                        }
                    }

                    Canvas(
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(canvasHeight)
                            .pointerInput(activePoints, effectiveKind) {
                                detectTapGestures { offset ->
                                    val idx = resolvePointIndexFromOffset(
                                        offset = offset,
                                        width = size.width.toFloat(),
                                        height = size.height.toFloat(),
                                        points = activePoints,
                                        kind = effectiveKind,
                                    )
                                    updateSelection(idx)
                                }
                            }
                            .pointerInput(activePoints, effectiveKind) {
                                detectHorizontalDragGestures { change, _ ->
                                    change.consume()
                                    val idx = resolvePointIndexFromOffset(
                                        offset = change.position,
                                        width = size.width.toFloat(),
                                        height = size.height.toFloat(),
                                        points = activePoints,
                                        kind = effectiveKind,
                                    )
                                    updateSelection(idx)
                                }
                            }
                            .semantics { contentDescription = accessibilitySummary }
                            .testTag("chart_canvas_${state.chartId}"),
                    ) {
                        drawInteractiveChartGeometry(
                            kind = effectiveKind,
                            points = activePoints,
                            groups = activeGroups,
                            selectedIndex = safeSelectedIndex,
                            positiveColor = trust.onDeviceTeal,
                            negativeColor = trust.blockedCrimson,
                            axisColor = trust.outlineStrong,
                            crosshairColor = trust.outlineStrong,
                            seriesPalette = seriesPalette,
                        )
                    }

                    safeSelectedIndex?.let { idx ->
                        activePoints.getOrNull(idx)?.let { point ->
                            Surface(
                                shape = MaterialTheme.shapes.small,
                                color = trust.surfaceContainerHighest,
                                shadowElevation = 3.dp,
                                border = BorderStroke(1.dp, trust.outlineStrong),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .semantics { liveRegion = LiveRegionMode.Polite }
                                    .testTag("chart_scrub_callout_${state.chartId}"),
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(
                                        modifier = Modifier.weight(1f),
                                        verticalArrangement = Arrangement.spacedBy(2.dp),
                                    ) {
                                        Text(
                                            text = point.label,
                                            style = MaterialTheme.typography.titleMedium,
                                            color = trust.primaryInk,
                                            maxLines = 2,
                                            overflow = TextOverflow.Ellipsis,
                                        )
                                        if (effectiveKind == DeterministicChartKind.GROUPED_BAR && activeGroups.size > 1) {
                                            activeGroups.forEach { grp ->
                                                grp.points.getOrNull(idx)?.let { gp ->
                                                    Text(
                                                        text = "${grp.seriesLabel}: ${gp.formattedValue} ${state.metricLabel}".trim(),
                                                        style = MaterialTheme.typography.labelSmall,
                                                        color = trust.mutedMetadata,
                                                    )
                                                }
                                            }
                                        }
                                        point.count?.let { c ->
                                            Text("Count: $c", style = MaterialTheme.typography.labelSmall, color = trust.mutedMetadata)
                                        }
                                    }
                                    Text(
                                        text = "${point.formattedValue} ${state.metricLabel}".trim(),
                                        style = MaterialTheme.typography.labelLarge,
                                        color = if (point.signedRatio < 0f) trust.blockedCrimson else trust.onDeviceTeal,
                                    )
                                }
                            }
                        }
                    }

                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        OutlinedButton(
                            onClick = {
                                val next = when (val cur = safeSelectedIndex) {
                                    null -> activePoints.lastIndex
                                    0 -> activePoints.lastIndex
                                    else -> cur - 1
                                }
                                updateSelection(next)
                            },
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("chart_prev_point_${state.chartId}"),
                        ) { Text("Prev") }

                        OutlinedButton(
                            onClick = {
                                val next = when (val cur = safeSelectedIndex) {
                                    null -> 0
                                    activePoints.lastIndex -> 0
                                    else -> cur + 1
                                }
                                updateSelection(next)
                            },
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("chart_next_point_${state.chartId}"),
                        ) { Text("Next") }

                        if (safeSelectedIndex != null) {
                            TextButton(
                                onClick = { selectedIndex = null },
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("chart_clear_point_${state.chartId}"),
                            ) {
                                Text("Clear (${safeSelectedIndex + 1}/${activePoints.size})")
                            }
                        }
                    }

                    if (safeSelectedIndex == null) {
                        val maxLegendRows = if (embedded) 6 else 12
                        val legendSlice = activePoints.take(maxLegendRows)
                        legendSlice.forEach { bar ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = bar.label,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = trust.primaryInk,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = "${bar.formattedValue} ${state.metricLabel}".trim(),
                                    style = MaterialTheme.typography.labelMedium,
                                    color = if (bar.signedRatio < 0f) trust.blockedCrimson else trust.onDeviceTeal,
                                )
                            }
                        }
                        if (activePoints.size > maxLegendRows) {
                            Text(
                                text = "+${activePoints.size - maxLegendRows} more categories — tap chart or switch to Table",
                                style = MaterialTheme.typography.labelSmall,
                                color = trust.mutedMetadata,
                            )
                        }
                    }
                }
            }
    }

    if (embedded) {
        Column(
            modifier = modifier
                .fillMaxWidth()
                .testTag("deterministic_chart_${state.chartId}"),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            chartBody()
        }
    } else {
        Card(
            shape = MaterialTheme.shapes.medium,
            colors = CardDefaults.cardColors(containerColor = trust.responseSurface),
            border = BorderStroke(1.dp, trust.outlineSubtle),
            modifier = modifier
                .fillMaxWidth()
                .padding(8.dp)
                .testTag("deterministic_chart_${state.chartId}"),
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                chartBody()
            }
        }
    }
}

@Composable
private fun MetricTruthChip(
    text: String,
    tag: String? = null,
) {
    val trust = LocalTrustColors.current
    Surface(
        shape = CircleShape,
        color = trust.surfaceContainerLow,
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = if (tag != null) Modifier.testTag(tag) else Modifier,
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelSmall,
            color = trust.mutedMetadata,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}

@Composable
private fun ChartTableFallbackView(
    chartId: String,
    metricLabel: String,
    points: List<ChartSeriesBarUi>,
    groups: List<ChartSeriesGroupUi> = emptyList(),
) {
    val trust = LocalTrustColors.current
    Surface(
        shape = MaterialTheme.shapes.small,
        color = trust.surfaceContainerLow,
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = Modifier
            .fillMaxWidth()
            .testTag("chart_table_view_$chartId"),
    ) {
        Column(modifier = Modifier.horizontalScroll(rememberScrollState())) {
            val categoryColWidth = 140.dp
            val valueColWidth = 112.dp
            Row(
                modifier = Modifier
                    .background(trust.surfaceContainerHighest)
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "Category",
                    style = MaterialTheme.typography.labelLarge,
                    color = trust.primaryInk,
                    modifier = Modifier.width(categoryColWidth),
                )
                if (groups.size >= 2) {
                    groups.forEach { grp ->
                        Text(
                            text = grp.seriesLabel,
                            style = MaterialTheme.typography.labelLarge,
                            color = trust.primaryInk,
                            textAlign = TextAlign.End,
                            modifier = Modifier.width(valueColWidth),
                        )
                    }
                } else {
                    Text(
                        text = "Exact Value",
                        style = MaterialTheme.typography.labelLarge,
                        color = trust.primaryInk,
                        textAlign = TextAlign.End,
                        modifier = Modifier.width(valueColWidth),
                    )
                }
            }
            points.forEachIndexed { idx, point ->
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = point.label,
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.primaryInk,
                        modifier = Modifier.width(categoryColWidth),
                    )
                    if (groups.size >= 2) {
                        groups.forEach { grp ->
                            val gp = grp.points.getOrNull(idx)
                            Text(
                                text = gp?.let { "${it.formattedValue} $metricLabel".trim() } ?: "NULL",
                                style = MaterialTheme.typography.labelMedium,
                                color = if ((gp?.signedRatio ?: 0f) < 0f) trust.blockedCrimson else trust.onDeviceTeal,
                                textAlign = TextAlign.End,
                                modifier = Modifier.width(valueColWidth),
                            )
                        }
                    } else {
                        Text(
                            text = "${point.formattedValue} $metricLabel".trim(),
                            style = MaterialTheme.typography.labelMedium,
                            color = if (point.signedRatio < 0f) trust.blockedCrimson else trust.onDeviceTeal,
                            textAlign = TextAlign.End,
                            modifier = Modifier.width(valueColWidth),
                        )
                    }
                }
                if (idx < points.lastIndex) {
                    HorizontalDivider(color = trust.outlineSubtle, thickness = 1.dp)
                }
            }
        }
    }
}

internal fun resolvePointIndexFromOffset(
    offset: Offset,
    width: Float,
    height: Float,
    points: List<ChartSeriesBarUi>,
    kind: DeterministicChartKind,
): Int {
    val count = points.size
    if (count <= 1) return 0
    return when (kind) {
        DeterministicChartKind.HORIZONTAL_BAR -> {
            val fraction = (offset.y / height.coerceAtLeast(1f)).coerceIn(0f, 0.9999f)
            (fraction * count).toInt().coerceIn(0, count - 1)
        }
        DeterministicChartKind.VALIDATED_DONUT -> {
            val cx = width / 2f
            val cy = height / 2f
            val angleDeg = ((atan2((offset.y - cy).toDouble(), (offset.x - cx).toDouble()) * 180.0 / PI) + 90.0 + 360.0) % 360.0
            val sum = points.sumOf { if (it.isZero) 0.0 else abs(it.signedRatio.toDouble()) }.coerceAtLeast(1e-6)
            var cumulative = 0.0
            for (i in points.indices) {
                val pt = points[i]
                val v = if (pt.isZero) 0.0 else abs(pt.signedRatio.toDouble())
                cumulative += (v / sum) * 360.0
                if (angleDeg <= cumulative || i == points.lastIndex) {
                    return i
                }
            }
            0
        }
        DeterministicChartKind.SCATTER -> {
            val fraction = (offset.x / width.coerceAtLeast(1f)).coerceIn(0f, 1f)
            points.indices.minByOrNull { idx ->
                val xFrac = (points[idx].xProportion ?: (idx.toFloat() / (count - 1))).coerceIn(0f, 1f)
                abs(xFrac - fraction)
            } ?: 0
        }
        else -> {
            val fraction = (offset.x / width.coerceAtLeast(1f)).coerceIn(0f, 1f)
            (fraction * (count - 1)).roundToInt().coerceIn(0, count - 1)
        }
    }
}

private fun computeSignedSpanExtentPx(
    signedRatio: Float,
    isZero: Boolean,
    totalAxisSpanPx: Float,
    totalRatioSpan: Float,
): Float {
    if (isZero || signedRatio == 0f || totalAxisSpanPx <= 0f || totalRatioSpan <= 0f) return 0f
    return (totalAxisSpanPx * (abs(signedRatio) / totalRatioSpan)).coerceIn(0f, totalAxisSpanPx)
}

private fun androidx.compose.ui.graphics.drawscope.DrawScope.drawInteractiveChartGeometry(
    kind: DeterministicChartKind,
    points: List<ChartSeriesBarUi>,
    groups: List<ChartSeriesGroupUi>,
    selectedIndex: Int?,
    positiveColor: Color,
    negativeColor: Color,
    axisColor: Color,
    crosshairColor: Color,
    seriesPalette: List<Color>,
) {
    val scalePoints = if (kind == DeterministicChartKind.GROUPED_BAR && groups.isNotEmpty()) {
        groups.flatMap { it.points }
    } else {
        points
    }
    if (scalePoints.isEmpty()) return
    val minR = scalePoints.minOf { if (it.isZero) 0f else it.signedRatio }.coerceAtMost(0f)
    val maxR = scalePoints.maxOf { if (it.isZero) 0f else it.signedRatio }.coerceAtLeast(0f)
    val totalRatioSpan = (maxR - minR).takeIf { it > 0f } ?: 1f
    val zeroFraction = computeSignedZeroAxisFraction(scalePoints)

    when (kind) {
        DeterministicChartKind.HORIZONTAL_BAR -> {
            val zeroX = size.width * zeroFraction
            drawLine(axisColor, Offset(zeroX, 0f), Offset(zeroX, size.height), strokeWidth = 2.dp.toPx())
            val rowHeight = size.height / points.size
            val barHeight = (rowHeight * 0.62f).coerceAtLeast(8f)
            points.forEachIndexed { index, bar ->
                val top = index * rowHeight + (rowHeight - barHeight) / 2f
                val isZero = bar.isZero || bar.signedRatio == 0f
                if (isZero) {
                    drawLine(
                        color = axisColor,
                        start = Offset(zeroX, top),
                        end = Offset(zeroX, top + barHeight),
                        strokeWidth = 2.dp.toPx(),
                    )
                } else if (bar.signedRatio >= 0f) {
                    val w = computeSignedSpanExtentPx(bar.signedRatio, isZero = false, size.width, totalRatioSpan)
                    drawRoundRect(
                        color = positiveColor,
                        topLeft = Offset(zeroX, top),
                        size = Size(w, barHeight),
                        cornerRadius = CornerRadius(6f, 6f),
                    )
                } else {
                    val w = computeSignedSpanExtentPx(bar.signedRatio, isZero = false, size.width, totalRatioSpan)
                    drawRoundRect(
                        color = negativeColor.copy(alpha = 0.28f),
                        topLeft = Offset(zeroX - w, top),
                        size = Size(w, barHeight),
                        cornerRadius = CornerRadius(6f, 6f),
                    )
                    drawRoundRect(
                        color = negativeColor,
                        topLeft = Offset(zeroX - w, top),
                        size = Size(w, barHeight),
                        cornerRadius = CornerRadius(6f, 6f),
                        style = Stroke(width = 1.dp.toPx()),
                    )
                }
                if (selectedIndex == index) {
                    drawRect(
                        color = crosshairColor,
                        topLeft = Offset(0f, index * rowHeight),
                        size = Size(size.width, rowHeight),
                        style = Stroke(width = 1.dp.toPx()),
                    )
                }
            }
        }
        DeterministicChartKind.VERTICAL_BAR -> {
            val zeroY = size.height * (1f - zeroFraction)
            drawLine(axisColor, Offset(0f, zeroY), Offset(size.width, zeroY), strokeWidth = 2.dp.toPx())
            val slotW = size.width / points.size
            val barW = (slotW * 0.62f).coerceAtLeast(8f)
            points.forEachIndexed { index, bar ->
                val left = index * slotW + (slotW - barW) / 2f
                val isZero = bar.isZero || bar.signedRatio == 0f
                if (isZero) {
                    drawLine(axisColor, Offset(left, zeroY), Offset(left + barW, zeroY), strokeWidth = 2.dp.toPx())
                } else if (bar.signedRatio >= 0f) {
                    val h = computeSignedSpanExtentPx(bar.signedRatio, isZero = false, size.height, totalRatioSpan)
                    drawRoundRect(
                        color = positiveColor,
                        topLeft = Offset(left, zeroY - h),
                        size = Size(barW, h),
                        cornerRadius = CornerRadius(6f, 6f),
                    )
                } else {
                    val h = computeSignedSpanExtentPx(bar.signedRatio, isZero = false, size.height, totalRatioSpan)
                    drawRoundRect(
                        color = negativeColor.copy(alpha = 0.28f),
                        topLeft = Offset(left, zeroY),
                        size = Size(barW, h),
                        cornerRadius = CornerRadius(6f, 6f),
                    )
                    drawRoundRect(
                        color = negativeColor,
                        topLeft = Offset(left, zeroY),
                        size = Size(barW, h),
                        cornerRadius = CornerRadius(6f, 6f),
                        style = Stroke(width = 1.dp.toPx()),
                    )
                }
                if (selectedIndex == index) {
                    val cx = left + barW / 2f
                    drawLine(crosshairColor, Offset(cx, 0f), Offset(cx, size.height), strokeWidth = 1.dp.toPx())
                }
            }
        }
        DeterministicChartKind.GROUPED_BAR -> {
            val activeSeries = if (groups.isNotEmpty()) groups else listOf(ChartSeriesGroupUi("default", "Series", points))
            val catCount = activeSeries.maxOf { it.points.size }.coerceAtLeast(1)
            val zeroY = size.height * (1f - zeroFraction)
            drawLine(axisColor, Offset(0f, zeroY), Offset(size.width, zeroY), strokeWidth = 2.dp.toPx())
            val catSlot = size.width / catCount
            val subW = (catSlot * 0.8f / activeSeries.size).coerceAtLeast(4f)
            for (c in 0 until catCount) {
                val catStart = c * catSlot + catSlot * 0.1f
                activeSeries.forEachIndexed { sIdx, group ->
                    val pt = group.points.getOrNull(c) ?: return@forEachIndexed
                    val left = catStart + sIdx * subW
                    val isZero = pt.isZero || pt.signedRatio == 0f
                    if (!isZero) {
                        val h = computeSignedSpanExtentPx(pt.signedRatio, isZero = false, size.height, totalRatioSpan)
                        val top = if (pt.signedRatio >= 0f) zeroY - h else zeroY
                        val color = if (pt.signedRatio < 0f) negativeColor else seriesPalette[sIdx % seriesPalette.size]
                        drawRoundRect(
                            color = if (pt.signedRatio < 0f) color.copy(alpha = 0.28f) else color,
                            topLeft = Offset(left, top),
                            size = Size(subW - 2f, h),
                            cornerRadius = CornerRadius(4f, 4f),
                        )
                        if (pt.signedRatio < 0f) {
                            drawRoundRect(
                                color = negativeColor,
                                topLeft = Offset(left, top),
                                size = Size(subW - 2f, h),
                                cornerRadius = CornerRadius(4f, 4f),
                                style = Stroke(width = 1.dp.toPx()),
                            )
                        }
                    }
                }
                if (selectedIndex == c) {
                    val cx = c * catSlot + catSlot / 2f
                    drawLine(crosshairColor, Offset(cx, 0f), Offset(cx, size.height), strokeWidth = 1.dp.toPx())
                }
            }
        }
        DeterministicChartKind.LINE_TREND -> {
            val insetPx = 8.dp.toPx().coerceAtMost(minOf(size.width, size.height) * 0.2f)
            val plotW = (size.width - insetPx * 2f).coerceAtLeast(1f)
            val plotH = (size.height - insetPx * 2f).coerceAtLeast(1f)
            val zeroY = insetPx + plotH * (1f - zeroFraction)
            drawLine(axisColor, Offset(insetPx, zeroY), Offset(size.width - insetPx, zeroY), strokeWidth = 1.dp.toPx())
            val coords = points.mapIndexed { idx, pt ->
                val x = if (points.size == 1) size.width / 2f else insetPx + idx * (plotW / (points.size - 1))
                val y = if (pt.isZero || pt.signedRatio == 0f) {
                    zeroY
                } else if (pt.signedRatio >= 0f) {
                    zeroY - computeSignedSpanExtentPx(pt.signedRatio, isZero = false, plotH, totalRatioSpan)
                } else {
                    zeroY + computeSignedSpanExtentPx(pt.signedRatio, isZero = false, plotH, totalRatioSpan)
                }
                Offset(x, y.coerceIn(insetPx, size.height - insetPx))
            }
            if (coords.size >= 2) {
                val path = Path().apply {
                    moveTo(coords.first().x, coords.first().y)
                    for (i in 1 until coords.size) lineTo(coords[i].x, coords[i].y)
                }
                drawPath(path = path, color = positiveColor, style = Stroke(width = 2.dp.toPx()))
            }
            coords.forEachIndexed { idx, ptOffset ->
                val pt = points[idx]
                drawCircle(
                    color = if (pt.signedRatio < 0f) negativeColor else positiveColor,
                    radius = if (selectedIndex == idx) 6.dp.toPx() else 4.dp.toPx(),
                    center = ptOffset,
                )
                if (selectedIndex == idx) {
                    drawLine(crosshairColor, Offset(ptOffset.x, 0f), Offset(ptOffset.x, size.height), strokeWidth = 1.dp.toPx())
                }
            }
        }
        DeterministicChartKind.SCATTER -> {
            val insetPx = 8.dp.toPx().coerceAtMost(minOf(size.width, size.height) * 0.2f)
            val plotW = (size.width - insetPx * 2f).coerceAtLeast(1f)
            val plotH = (size.height - insetPx * 2f).coerceAtLeast(1f)
            val zeroY = insetPx + plotH * (1f - zeroFraction)
            drawLine(axisColor, Offset(insetPx, zeroY), Offset(size.width - insetPx, zeroY), strokeWidth = 1.dp.toPx())
            points.forEachIndexed { idx, pt ->
                val xFrac = pt.xProportion ?: if (points.size == 1) 0.5f else idx.toFloat() / (points.size - 1)
                val x = insetPx + (xFrac.coerceIn(0f, 1f)) * plotW
                val rawY = if (pt.signedRatio >= 0f) {
                    zeroY - computeSignedSpanExtentPx(pt.signedRatio, pt.isZero, plotH, totalRatioSpan)
                } else {
                    zeroY + computeSignedSpanExtentPx(pt.signedRatio, pt.isZero, plotH, totalRatioSpan)
                }
                val y = rawY.coerceIn(insetPx, size.height - insetPx)
                drawCircle(
                    color = if (pt.signedRatio < 0f) negativeColor else positiveColor,
                    radius = if (selectedIndex == idx) 7.dp.toPx() else 5.dp.toPx(),
                    center = Offset(x, y),
                )
                if (selectedIndex == idx) {
                    drawLine(crosshairColor, Offset(x, 0f), Offset(x, size.height), strokeWidth = 1.dp.toPx())
                }
            }
        }
        DeterministicChartKind.VALIDATED_DONUT -> {
            val sum = points.sumOf { if (it.isZero) 0.0 else abs(it.signedRatio.toDouble()) }.coerceAtLeast(1e-6)
            val diameter = minOf(size.width, size.height) * 0.78f
            val topLeft = Offset((size.width - diameter) / 2f, (size.height - diameter) / 2f)
            val strokeWidth = (diameter * 0.24f).coerceAtLeast(14f)
            var startAngle = -90f
            points.forEachIndexed { idx, pt ->
                val value = if (pt.isZero) 0.0 else abs(pt.signedRatio.toDouble())
                val sweep = ((value / sum) * 360.0).toFloat()
                if (sweep > 0f) {
                    drawArc(
                        color = seriesPalette[idx % seriesPalette.size],
                        startAngle = startAngle,
                        sweepAngle = sweep,
                        useCenter = false,
                        topLeft = topLeft,
                        size = Size(diameter, diameter),
                        style = Stroke(width = if (selectedIndex == idx) strokeWidth + 4f else strokeWidth),
                    )
                    startAngle += sweep
                }
            }
        }
    }
}
