package com.vaultlens.core.tools

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.math.BigDecimal

class DeterministicAnalyticsTest {

    @Test
    fun `BigDecimal preserves exact decimal precision and separates nullCount from zeroCount`() {
        val csv = """
            category,amount,date
            food,0.1,2026-11-01
            food,0.2,2026-11-02
            food,0,2026-11-03
            food,,2026-11-04
            travel,N/A,2026-11-05
        """.trimIndent().toByteArray(Charsets.UTF_8)

        val table = CsvDatasetParser.parse(csv)
        assertEquals(5, table.totalRowCount)
        assertFalse(table.truncated)

        val amountCol = table.columns.single { it.name == "amount" }
        assertEquals(2, amountCol.nullCount)
        assertEquals(1, amountCol.zeroCount)

        val result = DeterministicAnalyticsEngine.evaluate(
            table = table,
            plan = AnalyticsQueryPlan(
                datasetRevision = 3L,
                metricColumn = "amount",
                operation = AggregateOp.SUM,
                groupByColumn = "category",
            ),
        )
        // Exact 0.1 + 0.2 + 0 = 0.3 (never IEEE-754 0.30000000000000004)
        assertEquals(0, BigDecimal("0.3").compareTo(result.totalValue!!))
        assertEquals(2, result.nullCount)
        assertEquals(1, result.zeroCount)
        assertEquals(3L, result.datasetRevision)
        assertEquals("food", result.series[0].label)
        assertEquals(0, BigDecimal("0.3").compareTo(result.series[0].value))
    }

    @Test
    fun `rejects mixed-currency SUM and enforces timezone DateOnly filtering`() {
        val mixedCsv = """
            item,price,date
            coffee,USD 4.50,2026-11-01
            train,EUR 12.00,2026-11-02
        """.trimIndent().toByteArray(Charsets.UTF_8)

        val mixedTable = CsvDatasetParser.parse(mixedCsv)
        assertThrows(AnalyticsException::class.java) {
            DeterministicAnalyticsEngine.evaluate(
                mixedTable,
                AnalyticsQueryPlan(1L, "price", AggregateOp.SUM),
            )
        }

        // Filtered strictly to USD rows passes cleanly
        val usdOnly = DeterministicAnalyticsEngine.evaluate(
            mixedTable,
            AnalyticsQueryPlan(
                datasetRevision = 1L,
                metricColumn = "price",
                operation = AggregateOp.SUM,
                filters = listOf(
                    AnalyticsFilter.DateRange("date", "2026-11-01", "2026-11-01", "America/New_York")
                ),
            ),
        )
        assertEquals("USD", usdOnly.currency)
        assertEquals(0, BigDecimal("4.50").compareTo(usdOnly.totalValue!!))
        assertEquals(1, usdOnly.rowCount)
    }

    @Test
    fun `neutralizes formula-injection prefixes and sets truncated flag past MAX_ROWS`() {
        assertEquals("'=CMD()", CsvDatasetParser.sanitizeExportCell("=CMD()"))
        assertEquals("'+1+1", CsvDatasetParser.sanitizeExportCell("+1+1"))
        assertEquals("'-2+3", CsvDatasetParser.sanitizeExportCell("-2+3"))
        assertEquals("'@SUM(A1)", CsvDatasetParser.sanitizeExportCell("@SUM(A1)"))
        assertEquals("safe", CsvDatasetParser.sanitizeExportCell("safe"))

        val sb = StringBuilder("col\n")
        for (i in 1..(CsvDatasetParser.MAX_ROWS + 2)) {
            sb.append(i).append('\n')
        }
        val capped = CsvDatasetParser.parse(sb.toString().toByteArray(Charsets.UTF_8))
        assertTrue(capped.truncated)
        assertEquals(CsvDatasetParser.MAX_ROWS, capped.totalRowCount)
    }
}
