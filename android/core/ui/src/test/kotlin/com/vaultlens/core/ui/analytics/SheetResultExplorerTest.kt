package com.vaultlens.core.ui.analytics

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.TableColumnTypeHint
import com.vaultlens.core.ui.artifact.ArtifactGroundingKind
import com.vaultlens.core.ui.artifact.ArtifactProvenanceFooterUi
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceTabKind
import com.vaultlens.core.ui.artifact.DataTableCellUi
import com.vaultlens.core.ui.artifact.DataTableColumnUi
import com.vaultlens.core.ui.artifact.DataTableRowUi
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import com.vaultlens.core.ui.artifact.SheetTabSummaryUi
import com.vaultlens.core.ui.theme.VaultLensTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.math.BigDecimal

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h915dp")
class SheetResultExplorerTest {

    @get:Rule
    val composeRule = createComposeRule()

    private fun sampleProvenance(isTruncated: Boolean = false) = ArtifactProvenanceFooterUi(
        observedSource = ObservedInferenceSource.ON_DEVICE,
        groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
        storageTier = StorageTier.NORMAL,
        sourceLineageSummary = "Quarterly_Sheet.csv · rev 2",
        sourceRecordId = "rec_sheet_1",
        sourceRevision = 2L,
        isTruncated = isTruncated,
        truncationNotice = if (isTruncated) "Truncated to first 100,000 rows" else null,
        policyEpoch = 4L,
    )

    private fun sampleSingleSheetBlock(): RichArtifactBlockUi.SheetViewBlockUi {
        val columns = listOf(
            DataTableColumnUi(name = "Category", typeHint = TableColumnTypeHint.TEXT),
            DataTableColumnUi(name = "Amount", typeHint = TableColumnTypeHint.MONEY, unitOrCurrency = "USD"),
            DataTableColumnUi(name = "Foreign", typeHint = TableColumnTypeHint.MONEY, unitOrCurrency = "GBP"),
        )
        val rows = listOf(
            DataTableRowUi(
                rowIndex = 0,
                cells = listOf(
                    DataTableCellUi("Hardware", "Hardware"),
                    DataTableCellUi("0.00", "USD 0.00", BigDecimal("0.00")),
                    DataTableCellUi("20.00", "GBP 20.00", BigDecimal("20.00")),
                ),
            ),
            DataTableRowUi(
                rowIndex = 1,
                cells = listOf(
                    DataTableCellUi("Travel", "Travel"),
                    DataTableCellUi("55.00", "USD 55.00", BigDecimal("55.00")),
                    DataTableCellUi("40.00", "GBP 40.00", BigDecimal("40.00")),
                ),
            ),
            DataTableRowUi(
                rowIndex = 2,
                cells = listOf(
                    DataTableCellUi("Software", "Software"),
                    DataTableCellUi(rawText = null, formattedText = "", numericValue = null, isNull = true),
                    DataTableCellUi("15.00", "GBP 15.00", BigDecimal("15.00")),
                ),
            ),
            DataTableRowUi(
                rowIndex = 3,
                cells = listOf(
                    DataTableCellUi("Cloud", "Cloud"),
                    DataTableCellUi("145.25", "USD 145.25", BigDecimal("145.25")),
                    DataTableCellUi("80.00", "GBP 80.00", BigDecimal("80.00")),
                ),
            ),
        )
        return RichArtifactBlockUi.SheetViewBlockUi(
            blockId = "sheet_q3",
            title = "Q3 Expense Sheet",
            caption = "Read-only dataset grid",
            activeSheetName = "Expenses",
            columns = columns,
            rows = rows,
            totalRowCount = rows.size,
            workbookSheets = listOf(
                SheetTabSummaryUi("sh_expenses", "Expenses", rowCount = 4, columnCount = 3),
            ),
            provenance = sampleProvenance(isTruncated = true),
            availableTabs = listOf(ArtifactWorkspaceTabKind.SHEET, ArtifactWorkspaceTabKind.TABLE, ArtifactWorkspaceTabKind.SOURCE),
        )
    }

    @Test
    fun `pinned row gutter synced column headers NULL distinction and TalkBack cell coordinates render cleanly`() {
        val block = sampleSingleSheetBlock()

        composeRule.setContent {
            VaultLensTheme {
                SheetResultExplorer(block = block)
            }
        }

        composeRule.waitForIdle()
        // Column letter + schema headers
        composeRule.onNodeWithText("A · Category").assertIsDisplayed()
        composeRule.onNodeWithText("B · Amount").assertIsDisplayed()
        composeRule.onNodeWithText("C · Foreign").assertIsDisplayed()

        // Pinned row-index gutter (1..4)
        composeRule.onNodeWithTag("sheet_gutter_row_sheet_q3_0").assertIsDisplayed()
        composeRule.onNodeWithTag("sheet_gutter_row_sheet_q3_1").assertIsDisplayed()
        composeRule.onNodeWithTag("sheet_gutter_row_sheet_q3_2").assertIsDisplayed()

        // NULL cell in row 3 col B is visually & semantically distinct from 0.00 in row 1 col B
        composeRule.onNodeWithTag("sheet_null_chip_sheet_q3_2_1", useUnmergedTree = true).assertIsDisplayed()
        composeRule.onNodeWithContentDescription("Row 3, Column B, Amount: NULL (missing value)").assertIsDisplayed()
        composeRule.onNodeWithText("USD 0.00").assertIsDisplayed()

        // Single-sheet input hides workbook tab bar and shows dataset dimension badge
        composeRule.onNodeWithTag("sheet_workbook_tabs_sheet_q3").assertDoesNotExist()
        composeRule.onNodeWithText("Expenses · 4 rows × 3 cols", substring = true).assertIsDisplayed()

        // TalkBack cell coordinates ("Row 2, Column B, Amount: USD 55.00")
        composeRule.onNodeWithContentDescription("Row 2, Column B, Amount: USD 55.00")
            .assertIsDisplayed()
            .assertWidthIsAtLeast(48.dp)
            .assertHeightIsAtLeast(48.dp)
    }

    @Test
    fun `multi-sheet input renders workbook tab bar and switches bounded sheets cleanly`() {
        val summaryCols = listOf(
            DataTableColumnUi("Region", TableColumnTypeHint.TEXT),
            DataTableColumnUi("Total", TableColumnTypeHint.MONEY, unitOrCurrency = "USD"),
        )
        val summaryRows = listOf(
            DataTableRowUi(
                rowIndex = 0,
                cells = listOf(
                    DataTableCellUi("EMEA", "EMEA"),
                    DataTableCellUi("920.00", "USD 920.00", BigDecimal("920.00")),
                ),
            ),
        )
        val baseBlock = sampleSingleSheetBlock().copy(
            blockId = "sheet_multi",
            workbookSheets = listOf(
                SheetTabSummaryUi("sh_expenses", "Expenses", rowCount = 4, columnCount = 3),
                SheetTabSummaryUi("sh_summary", "Summary", rowCount = 1, columnCount = 2),
            ),
        )
        val pages = mapOf(
            "sh_expenses" to SheetPageDataUi(
                sheetId = "sh_expenses",
                sheetName = "Expenses",
                columns = baseBlock.columns,
                rows = baseBlock.rows,
                totalRowCount = baseBlock.totalRowCount,
            ),
            "sh_summary" to SheetPageDataUi(
                sheetId = "sh_summary",
                sheetName = "Summary",
                columns = summaryCols,
                rows = summaryRows,
                totalRowCount = 1,
            ),
        )
        var selectedCallbackId: String? = null

        composeRule.setContent {
            VaultLensTheme {
                SheetResultExplorer(
                    block = baseBlock,
                    sheetPages = pages,
                    onSelectSheet = { selectedCallbackId = it },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sheet_workbook_tabs_sheet_multi").assertIsDisplayed()
        composeRule.onNodeWithText("Hardware").assertIsDisplayed()

        composeRule.onNodeWithTag("sheet_workbook_tab_sheet_multi_sh_summary")
            .assertHeightIsAtLeast(48.dp)
            .performClick()
        composeRule.waitForIdle()

        assertEquals("sh_summary", selectedCallbackId)
        composeRule.onNodeWithText("EMEA").assertIsDisplayed()
        composeRule.onNodeWithText("USD 920.00").assertIsDisplayed()
        composeRule.onNodeWithText("Hardware").assertDoesNotExist()
    }

    @Test
    fun `selecting numeric range computes exact BigDecimal Count NonNull Sum Min and Max ignoring NULLs`() {
        val block = sampleSingleSheetBlock()

        // Pure helper check over B1:B4 -> values [0.00, 55.00, NULL, 145.25]
        val stats = computeSelectionQuickStats(
            columns = block.columns,
            rows = block.rows,
            range = SheetCellRange(
                start = SheetCellCoord(rowIndex = 0, columnIndex = 1),
                end = SheetCellCoord(rowIndex = 3, columnIndex = 1),
            ),
        )
        assertTrue(stats.hasNumericAggregates)
        assertEquals(4, stats.selectedCount)
        assertEquals(3, stats.nonNullCount)
        assertEquals(1, stats.nullCount)
        assertEquals("USD", stats.unitOrCurrency)
        // Crucial: NULL is ignored (not coerced to 0), while 0.00 is preserved as Min!
        assertEquals(BigDecimal("200.25"), stats.sum)
        assertEquals(BigDecimal("66.75"), stats.avg)
        assertEquals(BigDecimal("0.00"), stats.min)
        assertEquals(BigDecimal("145.25"), stats.max)

        // Sub-range B2:B4 -> values [55.00, NULL, 145.25] proves NULL is NOT coerced to 0.00 in Min!
        val nonZeroStats = computeSelectionQuickStats(
            columns = block.columns,
            rows = block.rows,
            range = SheetCellRange(
                start = SheetCellCoord(rowIndex = 1, columnIndex = 1),
                end = SheetCellCoord(rowIndex = 3, columnIndex = 1),
            ),
        )
        assertEquals(3, nonZeroStats.selectedCount)
        assertEquals(2, nonZeroStats.nonNullCount)
        assertEquals(1, nonZeroStats.nullCount)
        assertEquals(BigDecimal("200.25"), nonZeroStats.sum)
        assertEquals(BigDecimal("55.00"), nonZeroStats.min)
        assertEquals(BigDecimal("145.25"), nonZeroStats.max)

        // Interactive UI range selection check
        composeRule.setContent {
            VaultLensTheme {
                SheetResultExplorer(block = block)
            }
        }

        composeRule.waitForIdle()
        // Tap B2 (rowIndex=1, colIndex=1), enable Range Select, then tap B4 (rowIndex=3, colIndex=1)
        composeRule.onNodeWithTag("sheet_cell_sheet_q3_1_1").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sheet_cell_sheet_q3_1_1").assert(
            SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Selected"),
        )

        composeRule.onNodeWithTag("sheet_range_mode_toggle_sheet_q3").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sheet_cell_sheet_q3_3_1").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithText("Selected: 3 · Non-Null: 2", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Sum: USD 200.25", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Min: USD 55.00", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Max: USD 145.25", substring = true).assertIsDisplayed()
    }

    @Test
    fun `selecting mixed currency cells USD and GBP suppresses Sum Min Max with explicit mixed currency notice`() {
        val block = sampleSingleSheetBlock()

        val mixedStats = computeSelectionQuickStats(
            columns = block.columns,
            rows = block.rows,
            range = SheetCellRange(
                start = SheetCellCoord(rowIndex = 1, columnIndex = 1), // USD 55.00
                end = SheetCellCoord(rowIndex = 1, columnIndex = 2),   // GBP 40.00
            ),
        )
        assertFalse(mixedStats.hasNumericAggregates)
        assertEquals(2, mixedStats.selectedCount)
        assertEquals(2, mixedStats.nonNullCount)
        assertNull(mixedStats.sum)
        assertNull(mixedStats.min)
        assertNull(mixedStats.max)
        assertEquals(SelectionStatsOmissionReason.MIXED_CURRENCIES, mixedStats.omissionReason)

        composeRule.setContent {
            VaultLensTheme {
                SheetResultExplorer(block = block)
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("sheet_cell_sheet_q3_1_1").performClick()
        composeRule.onNodeWithTag("sheet_range_mode_toggle_sheet_q3").performClick()
        composeRule.onNodeWithTag("sheet_cell_sheet_q3_1_2").performClick()
        composeRule.waitForIdle()

        composeRule.onNodeWithText("Selected: 2 · Non-Null: 2", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Mixed currencies/types — sum omitted", substring = true).assertIsDisplayed()
        composeRule.onNodeWithText("Sum:", substring = true).assertDoesNotExist()
    }
}
