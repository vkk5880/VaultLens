package com.vaultlens.core.ui.analytics

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.assert
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.unit.Density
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
@Config(sdk = [34], qualifiers = "w411dp-h915dp")
class ResponseDataTableTest {

    @get:Rule
    val composeRule = createComposeRule()

    private fun sampleProvenance() = ArtifactProvenanceFooterUi(
        observedSource = ObservedInferenceSource.ON_DEVICE,
        groundingKind = ArtifactGroundingKind.EXACT_BIG_DECIMAL,
        storageTier = StorageTier.NORMAL,
        sourceLineageSummary = "Ledger_Q4.csv · rev 3 · 135 rows",
        sourceRecordId = "rec_ledger_q4",
        sourceRevision = 3L,
        policyEpoch = 7L,
    )

    private fun buildLargeTable(rowCount: Int = 135): RichArtifactBlockUi.DataTableBlockUi {
        val columns = listOf(
            DataTableColumnUi(name = "Vendor", typeHint = TableColumnTypeHint.TEXT),
            DataTableColumnUi(name = "Amount", typeHint = TableColumnTypeHint.MONEY, unitOrCurrency = "USD"),
            DataTableColumnUi(name = "Date", typeHint = TableColumnTypeHint.DATE_ONLY),
        )
        val rows = (1..rowCount).map { idx ->
            val amt = BigDecimal.valueOf(idx.toLong() * 10L).setScale(2)
            DataTableRowUi(
                rowIndex = idx - 1,
                cells = listOf(
                    DataTableCellUi(rawText = "Vendor_$idx", formattedText = "Vendor_$idx"),
                    DataTableCellUi(rawText = amt.toPlainString(), formattedText = amt.toPlainString(), numericValue = amt),
                    DataTableCellUi(
                        rawText = "2026-10-%02d".format(((idx - 1) % 28) + 1),
                        formattedText = "2026-10-%02d".format(((idx - 1) % 28) + 1),
                    ),
                ),
            )
        }
        return RichArtifactBlockUi.DataTableBlockUi(
            blockId = "tbl_large",
            title = "Q4 Vendor Spend",
            caption = "Deterministic ledger rows",
            columns = columns,
            rows = rows,
            totalRowCount = rowCount,
            inlinePreviewRowCount = 8,
            pageRowSize = 100,
            nullCount = 0,
            zeroCount = 0,
            provenance = sampleProvenance(),
            availableTabs = listOf(ArtifactWorkspaceTabKind.TABLE, ArtifactWorkspaceTabKind.SOURCE),
        )
    }

    @Test
    fun `inline mode caps rendered rows at 8 while workspace mode paginates at 100 rows per page`() {
        val block = buildLargeTable(rowCount = 135)
        var openedWorkspace = false

        composeRule.setContent {
            VaultLensTheme {
                ResponseDataTable(
                    block = block,
                    mode = DataTablePresentationMode.INLINE_PREVIEW,
                    onOpenWorkspace = { openedWorkspace = true },
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Vendor_1").assertIsDisplayed()
        composeRule.onNodeWithTag("response_table_body_tbl_large").performScrollToIndex(7)
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Vendor_8").assertIsDisplayed()
        composeRule.onNodeWithText("Vendor_9").assertDoesNotExist()
        composeRule.onNodeWithText("View all 135 rows in Workspace", substring = true).assertIsDisplayed()
        composeRule.onNodeWithTag("response_table_open_workspace_tbl_large").performClick()
        assertTrue(openedWorkspace)
    }

    @Test
    fun `workspace mode paginates 100 rows per page with Prev and Next controls`() {
        val block = buildLargeTable(rowCount = 135)

        composeRule.setContent {
            VaultLensTheme {
                ResponseDataTable(
                    block = block,
                    mode = DataTablePresentationMode.WORKSPACE_FULL,
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("Showing 1–100 of 135 rows").assertIsDisplayed()
        composeRule.onNodeWithTag("response_table_prev_page_tbl_large").assertIsNotEnabled()
        composeRule.onNodeWithTag("response_table_next_page_tbl_large").assertIsEnabled()

        composeRule.onNodeWithTag("response_table_body_tbl_large").performScrollToIndex(99)
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Vendor_100").assertIsDisplayed()
        composeRule.onNodeWithText("Vendor_101").assertDoesNotExist()

        composeRule.onNodeWithTag("response_table_next_page_tbl_large").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Showing 101–135 of 135 rows").assertIsDisplayed()
        composeRule.onNodeWithText("Vendor_101").assertIsDisplayed()
        composeRule.onNodeWithTag("response_table_prev_page_tbl_large").assertIsEnabled()
        composeRule.onNodeWithTag("response_table_next_page_tbl_large").assertIsNotEnabled()
    }

    @Test
    fun `numeric sort uses exact BigDecimal ordering not lexical strings and places NULL last distinct from zero`() {
        val columns = listOf(
            DataTableColumnUi(name = "Item", typeHint = TableColumnTypeHint.TEXT),
            DataTableColumnUi(name = "Delta", typeHint = TableColumnTypeHint.MONEY, unitOrCurrency = "USD", nullCount = 1, zeroCount = 1),
            DataTableColumnUi(name = "Posted", typeHint = TableColumnTypeHint.DATE_ONLY),
        )
        val rows = listOf(
            DataTableRowUi(
                rowIndex = 0,
                cells = listOf(
                    DataTableCellUi("RowHundred", "RowHundred"),
                    DataTableCellUi("100.00", "100.00", BigDecimal("100.00")),
                    DataTableCellUi("2026-03-15", "2026-03-15"),
                ),
            ),
            DataTableRowUi(
                rowIndex = 1,
                cells = listOf(
                    DataTableCellUi("RowNull", "RowNull"),
                    DataTableCellUi(rawText = null, formattedText = "", numericValue = null, isNull = true),
                    DataTableCellUi("2026-01-02", "2026-01-02"),
                ),
            ),
            DataTableRowUi(
                rowIndex = 2,
                cells = listOf(
                    DataTableCellUi("RowNine", "RowNine"),
                    DataTableCellUi("9.99", "9.99", BigDecimal("9.99")),
                    DataTableCellUi("2026-02-10", "2026-02-10"),
                ),
            ),
            DataTableRowUi(
                rowIndex = 3,
                cells = listOf(
                    DataTableCellUi("RowNeg", "RowNeg"),
                    DataTableCellUi("-12.50", "-12.50", BigDecimal("-12.50")),
                    DataTableCellUi("2026-01-20", "2026-01-20"),
                ),
            ),
            DataTableRowUi(
                rowIndex = 4,
                cells = listOf(
                    DataTableCellUi("RowZero", "RowZero"),
                    DataTableCellUi("0.00", "0.00", BigDecimal("0.00")),
                    DataTableCellUi("2026-04-01", "2026-04-01"),
                ),
            ),
        )

        val ascSorted = sortDataTableRows(
            rows = rows,
            columns = columns,
            sortState = TableSortState(columnIndex = 1, direction = TableSortDirection.ASCENDING),
        )
        assertEquals(
            listOf("RowNeg", "RowZero", "RowNine", "RowHundred", "RowNull"),
            ascSorted.map { it.cells[0].formattedText },
        )

        val descSorted = sortDataTableRows(
            rows = rows,
            columns = columns,
            sortState = TableSortState(columnIndex = 1, direction = TableSortDirection.DESCENDING),
        )
        assertEquals(
            listOf("RowHundred", "RowNine", "RowZero", "RowNeg", "RowNull"),
            descSorted.map { it.cells[0].formattedText },
        )

        val dateAsc = sortDataTableRows(
            rows = rows,
            columns = columns,
            sortState = TableSortState(columnIndex = 2, direction = TableSortDirection.ASCENDING),
        )
        assertEquals(
            listOf("RowNull", "RowNeg", "RowNine", "RowHundred", "RowZero"),
            dateAsc.map { it.cells[0].formattedText },
        )

        // Currency-symbol & comma-formatted cells without pre-parsed numericValue still sort by exact BigDecimal
        val symbolRows = listOf(
            DataTableRowUi(0, listOf(DataTableCellUi("Big", "Big"), DataTableCellUi("$1,200.00", "$1,200.00"), DataTableCellUi("2026-01-01", "2026-01-01"))),
            DataTableRowUi(1, listOf(DataTableCellUi("Small", "Small"), DataTableCellUi("$9.99", "$9.99"), DataTableCellUi("2026-01-01", "2026-01-01"))),
            DataTableRowUi(2, listOf(DataTableCellUi("Debit", "Debit"), DataTableCellUi("-$45.00", "-$45.00"), DataTableCellUi("2026-01-01", "2026-01-01"))),
        )
        val symbolAsc = sortDataTableRows(
            rows = symbolRows,
            columns = columns,
            sortState = TableSortState(columnIndex = 1, direction = TableSortDirection.ASCENDING),
        )
        assertEquals(listOf("Debit", "Small", "Big"), symbolAsc.map { it.cells[0].formattedText })

        val block = RichArtifactBlockUi.DataTableBlockUi(
            blockId = "tbl_sort",
            title = "Balance Adjustments",
            columns = columns,
            rows = rows,
            totalRowCount = rows.size,
            nullCount = 1,
            zeroCount = 1,
            provenance = sampleProvenance(),
            availableTabs = listOf(ArtifactWorkspaceTabKind.TABLE),
        )

        composeRule.setContent {
            VaultLensTheme {
                ResponseDataTable(
                    block = block,
                    mode = DataTablePresentationMode.WORKSPACE_FULL,
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithTag("response_table_null_chip_tbl_sort_1_1").assertIsDisplayed()
        composeRule.onNodeWithText("0.00").assertIsDisplayed()

        // Tap column 1 header: Unsorted -> Ascending -> Descending -> Unsorted
        val deltaHeader = composeRule.onNodeWithTag("response_table_header_tbl_sort_1")
        deltaHeader.assert(
            SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Unsorted"),
        )
        deltaHeader.performClick()
        composeRule.waitForIdle()
        deltaHeader.assert(
            SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Sorted ascending"),
        )

        deltaHeader.performClick()
        composeRule.waitForIdle()
        deltaHeader.assert(
            SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Sorted descending"),
        )

        deltaHeader.performClick()
        composeRule.waitForIdle()
        deltaHeader.assert(
            SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Unsorted"),
        )
    }

    @Test
    fun `view filter narrows visible rows shows full query notice and preserves summary totals`() {
        val columns = listOf(
            DataTableColumnUi(name = "Category", typeHint = TableColumnTypeHint.TEXT),
            DataTableColumnUi(name = "Spend", typeHint = TableColumnTypeHint.MONEY, unitOrCurrency = "USD"),
        )
        val rows = listOf(
            DataTableRowUi(0, listOf(DataTableCellUi("Travel", "Travel"), DataTableCellUi("120.00", "USD 120.00", BigDecimal("120.00")))),
            DataTableRowUi(1, listOf(DataTableCellUi("Meals", "Meals"), DataTableCellUi("45.00", "USD 45.00", BigDecimal("45.00")))),
            DataTableRowUi(2, listOf(DataTableCellUi("Lodging", "Lodging"), DataTableCellUi("310.00", "USD 310.00", BigDecimal("310.00")))),
        )
        val summaryMetrics = listOf(
            KpiTileUi(label = "Total Spend", formattedValue = "USD 475.00", exactValue = BigDecimal("475.00"), unitOrCurrency = "USD"),
        )
        val block = RichArtifactBlockUi.DataTableBlockUi(
            blockId = "tbl_filter",
            title = "Expense Breakdown",
            columns = columns,
            rows = rows,
            totalRowCount = 3,
            provenance = sampleProvenance(),
            availableTabs = listOf(ArtifactWorkspaceTabKind.TABLE),
        )

        composeRule.setContent {
            VaultLensTheme {
                ResponseDataTable(
                    block = block,
                    mode = DataTablePresentationMode.WORKSPACE_FULL,
                    summaryMetrics = summaryMetrics,
                )
            }
        }

        composeRule.waitForIdle()
        composeRule.onNodeWithText("USD 475.00", substring = true).assertIsDisplayed()

        composeRule.onNodeWithTag("response_table_filter_input_tbl_filter").performTextInput("Trav")
        composeRule.waitForIdle()

        composeRule.onNodeWithText("Travel").assertIsDisplayed()
        composeRule.onNodeWithText("USD 120.00").assertIsDisplayed()
        composeRule.onNodeWithText("Meals").assertDoesNotExist()
        composeRule.onNodeWithText("Lodging").assertDoesNotExist()
        composeRule.onNodeWithText("View filter (1 of 3 rows shown) — totals reflect full query").assertIsDisplayed()
        // Summary metric total remains unaltered by view-only filter
        composeRule.onNodeWithText("USD 475.00", substring = true).assertIsDisplayed()

        // Clear filter restores full rows
        composeRule.onNodeWithTag("response_table_filter_clear_tbl_filter").performClick()
        composeRule.waitForIdle()
        composeRule.onNodeWithText("Meals").assertIsDisplayed()
    }

    @Test
    fun `2x fontScale preserves 48dp header touch targets and TalkBack collection semantics`() {
        val block = buildLargeTable(rowCount = 4)

        composeRule.setContent {
            val baseDensity = LocalDensity.current
            CompositionLocalProvider(
                LocalDensity provides Density(density = baseDensity.density, fontScale = 2.0f),
            ) {
                VaultLensTheme(darkTheme = false) {
                    ResponseDataTable(
                        block = block,
                        mode = DataTablePresentationMode.WORKSPACE_FULL,
                    )
                }
            }
        }

        composeRule.waitForIdle()
        for (colIdx in block.columns.indices) {
            composeRule.onNodeWithTag("response_table_header_tbl_large_$colIdx")
                .assertIsDisplayed()
                .assertWidthIsAtLeast(48.dp)
                .assertHeightIsAtLeast(48.dp)
        }
        composeRule.onNodeWithTag("response_table_body_tbl_large").assert(
            SemanticsMatcher.keyIsDefined(SemanticsProperties.CollectionInfo),
        )
        composeRule.onNodeWithText("Exact · BigDecimal").assertIsDisplayed()
        composeRule.onNodeWithText("ON_DEVICE").assertIsDisplayed()
    }
}
