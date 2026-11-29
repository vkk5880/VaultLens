package com.vaultlens.core.ui.analytics

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h915dp")
class InteractiveCanvasChartTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `zero values compute zero extent while constant non-zero values render full bars`() {
        assertEquals(0f, computeBarExtentPx(signedRatio = 0f, isZero = true, positiveRangePx = 240f), 0.0001f)
        assertEquals(0f, computeBarExtentPx(signedRatio = 0f, isZero = false, positiveRangePx = 240f), 0.0001f)
        assertEquals(240f, computeBarExtentPx(signedRatio = 1.0f, isZero = false, positiveRangePx = 240f), 0.0001f)

        composeRule.setContent {
            VaultLensTheme {
                DeterministicChartCard(
                    state = DeterministicChartUiState(
                        chartId = "const_zero",
                        title = "Monthly Retainer",
                        summaryStatement = "Constant non-zero series",
                        metricLabel = "USD",
                        bars = listOf(
                            ChartSeriesBarUi("Jan", "100.00", 1.0f, signedRatio = 1.0f, isZero = false),
                            ChartSeriesBarUi("Feb", "100.00", 1.0f, signedRatio = 1.0f, isZero = false),
                            ChartSeriesBarUi("Mar", "0.00", 0.0f, signedRatio = 0.0f, isZero = true),
                        ),
                        nullCount = 2,
                        zeroCount = 1,
                    )
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart_canvas_const_zero").assertIsDisplayed()
        composeRule.onNodeWithTag("chart_null_badge_const_zero").assertIsDisplayed()
        composeRule.onNodeWithText("Nulls: 2").assertIsDisplayed()
        composeRule.onNodeWithTag("chart_zero_badge_const_zero").assertIsDisplayed()
        composeRule.onNodeWithText("Zeros: 1").assertIsDisplayed()
    }

    @Test
    fun `negative values preserve minus sign and signed zero-axis fraction`() {
        val points = listOf(
            ChartSeriesBarUi("Refund", "-42.50", 0.425f, signedRatio = -0.425f, isZero = false),
            ChartSeriesBarUi("Sales", "100.00", 1.0f, signedRatio = 1.0f, isZero = false),
        )
        val zeroAxis = computeSignedZeroAxisFraction(points)
        assertTrue(zeroAxis in 0.25f..0.35f)

        composeRule.setContent {
            VaultLensTheme {
                DeterministicChartCard(
                    state = DeterministicChartUiState(
                        chartId = "signed_1",
                        title = "Net Cashflow",
                        summaryStatement = "Net = 57.50 USD",
                        metricLabel = "USD",
                        bars = points,
                        chartKind = DeterministicChartKind.VERTICAL_BAR,
                    )
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("-42.50 USD", substring = true).assertIsDisplayed()
    }

    @Test
    fun `negative or oversized donut inputs fall back safely to horizontal bar mode`() {
        val negativeSliceResult = resolveEffectiveChartKind(
            requestedKind = DeterministicChartKind.VALIDATED_DONUT,
            bars = listOf(
                ChartSeriesBarUi("A", "-10.00", 0.2f, signedRatio = -0.2f, isZero = false),
                ChartSeriesBarUi("B", "50.00", 1.0f, signedRatio = 1.0f, isZero = false),
            ),
            seriesGroups = emptyList(),
            metricLabel = "USD",
        )
        assertEquals(DeterministicChartKind.HORIZONTAL_BAR, negativeSliceResult)

        val oversizedSliceResult = resolveEffectiveChartKind(
            requestedKind = DeterministicChartKind.VALIDATED_DONUT,
            bars = (1..9).map {
                ChartSeriesBarUi("Item $it", "10.00", 1.0f, signedRatio = 1.0f, isZero = false)
            },
            seriesGroups = emptyList(),
            metricLabel = "USD",
        )
        assertEquals(DeterministicChartKind.HORIZONTAL_BAR, oversizedSliceResult)

        composeRule.setContent {
            VaultLensTheme {
                DeterministicChartCard(
                    state = DeterministicChartUiState(
                        chartId = "donut_fallback",
                        title = "Category Share",
                        summaryStatement = "Contains negative adjustment",
                        metricLabel = "USD",
                        bars = listOf(
                            ChartSeriesBarUi("Adjust", "-10.00", 0.2f, signedRatio = -0.2f, isZero = false),
                            ChartSeriesBarUi("Core", "50.00", 1.0f, signedRatio = 1.0f, isZero = false),
                        ),
                        chartKind = DeterministicChartKind.VALIDATED_DONUT,
                    )
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart_donut_fallback_notice_donut_fallback").assertIsDisplayed()
    }

    @Test
    fun `scrubbing or stepping reveals exact BigDecimal callout and Table toggle exposes all rows`() {
        composeRule.setContent {
            VaultLensTheme {
                DeterministicChartCard(
                    state = DeterministicChartUiState(
                        chartId = "scrub_1",
                        title = "Q3 Spend",
                        summaryStatement = "Total = 142.50 USD",
                        metricLabel = "USD",
                        bars = listOf(
                            ChartSeriesBarUi("Travel", "55.00", 1.0f, signedRatio = 1.0f, count = 2),
                            ChartSeriesBarUi("Meals", "87.50", 1.0f, signedRatio = 1.0f, count = 5),
                        ),
                        chartKind = DeterministicChartKind.LINE_TREND,
                        nullCount = 1,
                        zeroCount = 0,
                    )
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart_next_point_scrub_1").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart_scrub_callout_scrub_1").assertIsDisplayed()
        composeRule.onNodeWithText("55.00 USD", substring = true).assertIsDisplayed()

        composeRule.onNodeWithTag("chart_next_point_scrub_1").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("87.50 USD", substring = true).assertIsDisplayed()

        composeRule.onNodeWithTag("chart_clear_point_scrub_1").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithTag("table_view_tab_scrub_1").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("chart_table_view_scrub_1").assertIsDisplayed()
        composeRule.onNodeWithText("Travel").assertIsDisplayed()
        composeRule.onNodeWithText("55.00 USD", substring = true).assertIsDisplayed()

        // Verify polar slice hit-testing on VALIDATED_DONUT (2 equal slices: right half = index 0, left half = index 1)
        val donutSlices = listOf(
            ChartSeriesBarUi("East", "50.00", 0.5f, signedRatio = 0.5f),
            ChartSeriesBarUi("West", "50.00", 0.5f, signedRatio = 0.5f),
        )
        assertEquals(
            0,
            resolvePointIndexFromOffset(Offset(180f, 100f), 200f, 200f, donutSlices, DeterministicChartKind.VALIDATED_DONUT),
        )
        assertEquals(
            1,
            resolvePointIndexFromOffset(Offset(20f, 100f), 200f, 200f, donutSlices, DeterministicChartKind.VALIDATED_DONUT),
        )
    }
}
