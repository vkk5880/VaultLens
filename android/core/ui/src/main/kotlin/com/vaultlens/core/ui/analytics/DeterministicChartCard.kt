package com.vaultlens.core.ui.analytics

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors

@Immutable
data class ChartSeriesBarUi(
    val label: String,
    val formattedValue: String,
    val proportion: Float,
)

@Immutable
data class DeterministicChartUiState(
    val chartId: String,
    val title: String,
    val summaryStatement: String,
    val metricLabel: String,
    val bars: List<ChartSeriesBarUi>,
    val isZeroVarianceOrEmpty: Boolean = false,
)

/**
 * Offline Compose Canvas bar chart displaying exact pre-computed values and accessible text summaries.
 */
@Composable
fun DeterministicChartCard(
    state: DeterministicChartUiState,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current

    Card(
        modifier = modifier
            .fillMaxWidth()
            .padding(8.dp)
            .testTag("deterministic_chart_${state.chartId}"),
        colors = CardDefaults.cardColors(containerColor = trust.responseSurface),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(state.title, style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
            Text(state.summaryStatement, style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)

            if (state.isZeroVarianceOrEmpty || state.bars.isEmpty()) {
                Text(
                    text = "No numeric rows available for chart.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = trust.mutedMetadata,
                )
            } else {
                val accessibilitySummary = buildString {
                    append(state.title)
                    append(": ")
                    state.bars.forEach { bar ->
                        append("${bar.label} = ${bar.formattedValue} ${state.metricLabel}; ")
                    }
                }
                Canvas(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height((state.bars.size * 28).coerceIn(56, 220).dp)
                        .semantics { contentDescription = accessibilitySummary },
                ) {
                    val count = state.bars.size.coerceAtLeast(1)
                    val rowHeight = size.height / count
                    val barHeight = (rowHeight * 0.62f).coerceAtLeast(8f)
                    state.bars.forEachIndexed { index, bar ->
                        val top = index * rowHeight + (rowHeight - barHeight) / 2f
                        val width = (size.width * bar.proportion.coerceIn(0f, 1f)).coerceAtLeast(4f)
                        drawRoundRect(
                            color = trust.onDeviceTeal,
                            topLeft = Offset(0f, top),
                            size = Size(width, barHeight),
                            cornerRadius = CornerRadius(8f, 8f),
                        )
                    }
                }

                state.bars.forEach { bar ->
                    Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(bar.label, style = MaterialTheme.typography.labelMedium, color = trust.primaryInk)
                        Text(
                            text = "${bar.formattedValue} ${state.metricLabel}".trim(),
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.onDeviceTeal,
                        )
                    }
                }
            }
        }
    }
}
