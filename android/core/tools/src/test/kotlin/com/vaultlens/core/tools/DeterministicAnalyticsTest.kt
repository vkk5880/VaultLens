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
    fun `parses real-world bank and QuickBooks CSV with BOM, CRLF, commas, accounting negatives, symbols, and percentages`() {
        val bankCsv = (
            "\uFEFFDepartment,NetAmount,Units,MarginPct,ZipCode\r\n" +
                "Ops,\"$2,500.75\",\"1,200\",12.5%,00501\r\n" +
                "Ops,\"($1,250.50)\",(200),(2.5%),02139\r\n" +
                "Sales,-$250.25,500,-1.0%,94105\r\n" +
                "Sales,+$100.00,0,0%,10001\r\n" +
                ",,,,\r\n" +
                "   \r\n"
            ).toByteArray(Charsets.UTF_8)

        val table = CsvDatasetParser.parse(bankCsv)
        assertEquals(4, table.totalRowCount)

        val amountCol = table.columns.single { it.name == "NetAmount" }
        assertEquals(CsvColumnType.MONEY, amountCol.type)
        assertEquals("USD", amountCol.currency)

        val unitsCol = table.columns.single { it.name == "Units" }
        assertEquals(CsvColumnType.INTEGER, unitsCol.type)
        assertEquals(1, unitsCol.zeroCount)

        val marginCol = table.columns.single { it.name == "MarginPct" }
        assertEquals(CsvColumnType.DECIMAL, marginCol.type)
        assertTrue(marginCol.isPercentage)
        assertEquals(1, marginCol.zeroCount)

        // Leading-zero postal code stays TEXT instead of stripping leading zeros as INTEGER
        val zipCol = table.columns.single { it.name == "ZipCode" }
        assertEquals(CsvColumnType.TEXT, zipCol.type)

        // 2500.75 - 1250.50 - 250.25 + 100.00 = 1100.00
        val netSum = DeterministicAnalyticsEngine.evaluate(
            table = table,
            plan = AnalyticsQueryPlan(
                datasetRevision = 1L,
                metricColumn = "NetAmount",
                operation = AggregateOp.SUM,
                groupByColumn = "Department",
            ),
        )
        assertEquals("USD", netSum.currency)
        assertEquals(0, BigDecimal("1100.00").compareTo(netSum.totalValue!!))
        assertEquals(0, BigDecimal("1250.25").compareTo(netSum.series.single { it.label == "Ops" }.value))
        assertEquals(0, BigDecimal("-150.25").compareTo(netSum.series.single { it.label == "Sales" }.value))

        // Units SUM: 1200 - 200 + 500 + 0 = 1500
        val unitsSum = DeterministicAnalyticsEngine.evaluate(
            table = table,
            plan = AnalyticsQueryPlan(1L, "Units", AggregateOp.SUM),
        )
        assertEquals(0, BigDecimal("1500").compareTo(unitsSum.totalValue!!))

        // MarginPct AVG: (12.5 - 2.5 - 1.0 + 0) / 4 = 2.25
        val marginAvg = DeterministicAnalyticsEngine.evaluate(
            table = table,
            plan = AnalyticsQueryPlan(1L, "MarginPct", AggregateOp.AVG),
        )
        assertEquals(0, BigDecimal("2.25").compareTo(marginAvg.totalValue!!))
    }

    @Test
    fun `supports EUR, GBP, INR lakh grouping, and TSV tab-delimited exports`() {
        val eurTable = CsvDatasetParser.parse("Vendor,Cost\nCloud,\"€1,200.50\"\nRefund,(€200.50)\n".toByteArray(Charsets.UTF_8))
        val eurSum = DeterministicAnalyticsEngine.evaluate(eurTable, AnalyticsQueryPlan(1L, "Cost", AggregateOp.SUM))
        assertEquals("EUR", eurSum.currency)
        assertEquals(0, BigDecimal("1000.00").compareTo(eurSum.totalValue!!))

        val gbpTable = CsvDatasetParser.parse("Vendor,Cost\nRail,£85.20\nTaxi,-£15.20\n".toByteArray(Charsets.UTF_8))
        val gbpSum = DeterministicAnalyticsEngine.evaluate(gbpTable, AnalyticsQueryPlan(1L, "Cost", AggregateOp.SUM))
        assertEquals("GBP", gbpSum.currency)
        assertEquals(0, BigDecimal("70.00").compareTo(gbpSum.totalValue!!))

        val inrTsv = "Office\tExpense\r\nBengaluru\t₹1,25,000.50\r\nMumbai\t(₹25,000.50)\r\n".toByteArray(Charsets.UTF_8)
        val inrTable = CsvDatasetParser.parse(inrTsv)
        val inrSum = DeterministicAnalyticsEngine.evaluate(inrTable, AnalyticsQueryPlan(1L, "Expense", AggregateOp.SUM))
        assertEquals("INR", inrSum.currency)
        assertEquals(0, BigDecimal("100000.00").compareTo(inrSum.totalValue!!))
    }

    @Test
    fun `rejects mixed-currency SUM, malformed DateRange bounds, and enforces timezone DateOnly filtering`() {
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

        // Malformed DateRange throws AnalyticsException instead of uncaught DateTimeParseException
        assertThrows(AnalyticsException::class.java) {
            DeterministicAnalyticsEngine.evaluate(
                mixedTable,
                AnalyticsQueryPlan(
                    datasetRevision = 1L,
                    metricColumn = "price",
                    operation = AggregateOp.SUM,
                    filters = listOf(AnalyticsFilter.DateRange("date", "not-a-date", "2026-11-01", "UTC")),
                ),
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
