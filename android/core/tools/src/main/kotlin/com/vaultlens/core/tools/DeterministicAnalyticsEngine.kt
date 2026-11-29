package com.vaultlens.core.tools

import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

enum class AggregateOp {
    COUNT,
    SUM,
    AVG,
    MIN,
    MAX,
}

sealed class AnalyticsFilter {
    data class Equals(val column: String, val value: String) : AnalyticsFilter()
    data class DateRange(
        val column: String,
        val fromInclusive: String,
        val toInclusive: String,
        val zoneId: String = "UTC",
    ) : AnalyticsFilter()
}

data class AnalyticsQueryPlan(
    val datasetRevision: Long,
    val metricColumn: String,
    val operation: AggregateOp,
    val groupByColumn: String? = null,
    val filters: List<AnalyticsFilter> = emptyList(),
)

data class ChartSeriesPoint(
    val label: String,
    val value: BigDecimal,
    val count: Int,
)

data class ChartDataset(
    val title: String,
    val currency: String?,
    val series: List<ChartSeriesPoint>,
    val totalValue: BigDecimal?,
    val rowCount: Int,
    val nullCount: Int,
    val zeroCount: Int,
    val datasetRevision: Long,
    val truncated: Boolean,
)

object DeterministicAnalyticsEngine {

    fun evaluate(table: CsvParsedTable, plan: AnalyticsQueryPlan): ChartDataset {
        val metricIdx = table.columns.indexOfFirst { it.name == plan.metricColumn }
        if (metricIdx < 0) throw AnalyticsException("INVALID_INPUT")
        val metricCol = table.columns[metricIdx]

        val groupIdx = plan.groupByColumn?.let { colName ->
            table.columns.indexOfFirst { it.name == colName }.also {
                if (it < 0) throw AnalyticsException("INVALID_INPUT")
            }
        }

        val filteredRows = table.rows.filter { row ->
            plan.filters.all { filter -> matchesFilter(table, row, filter) }
        }

        var nullCount = 0
        var zeroCount = 0
        val currenciesSeen = mutableSetOf<String>()
        val grouped = sortedMapOf<String, MutableList<BigDecimal>>()

        for (row in filteredRows) {
            val groupKey = if (groupIdx != null) row[groupIdx] ?: "(empty)" else plan.metricColumn
            val bucket = grouped.getOrPut(groupKey) { mutableListOf() }

            if (plan.operation == AggregateOp.COUNT) {
                if (row[metricIdx] == null) {
                    nullCount++
                } else {
                    bucket.add(BigDecimal.ONE)
                }
                continue
            }

            val raw = row[metricIdx]
            if (raw == null) {
                nullCount++
                continue
            }
            val num = parseNumeric(metricCol, raw, currenciesSeen)
            if (num.compareTo(BigDecimal.ZERO) == 0) {
                zeroCount++
            }
            bucket.add(num)
        }

        if (currenciesSeen.size > 1 && plan.operation in setOf(AggregateOp.SUM, AggregateOp.AVG, AggregateOp.MIN, AggregateOp.MAX)) {
            throw AnalyticsException("INVALID_INPUT")
        }

        val series = grouped.entries
            .filter { (_, values) ->
                values.isNotEmpty() ||
                    plan.operation == AggregateOp.SUM ||
                    plan.operation == AggregateOp.COUNT
            }
            .map { (key, values) ->
                val agg = aggregateValues(plan.operation, values)
                ChartSeriesPoint(label = key, value = agg, count = values.size)
            }

        val allValues = grouped.values.flatten()
        val overallTotal = if (allValues.isEmpty()) null else aggregateValues(plan.operation, allValues)

        return ChartDataset(
            title = "${plan.operation.name} of ${plan.metricColumn}",
            currency = currenciesSeen.singleOrNull(),
            series = series,
            totalValue = overallTotal,
            rowCount = filteredRows.size,
            nullCount = nullCount,
            zeroCount = zeroCount,
            datasetRevision = plan.datasetRevision,
            truncated = table.truncated,
        )
    }

    private fun matchesFilter(table: CsvParsedTable, row: List<String?>, filter: AnalyticsFilter): Boolean =
        when (filter) {
            is AnalyticsFilter.Equals -> {
                val idx = table.columns.indexOfFirst { it.name == filter.column }
                if (idx < 0) throw AnalyticsException("INVALID_INPUT")
                row[idx] == filter.value
            }
            is AnalyticsFilter.DateRange -> {
                val idx = table.columns.indexOfFirst { it.name == filter.column }
                if (idx < 0) throw AnalyticsException("INVALID_INPUT")
                val zone = runCatching { ZoneId.of(filter.zoneId) }
                    .getOrElse { throw AnalyticsException("INVALID_INPUT") }
                val fromLocal = runCatching { LocalDate.parse(filter.fromInclusive) }
                    .getOrElse { throw AnalyticsException("INVALID_INPUT") }
                val toLocal = runCatching { LocalDate.parse(filter.toInclusive) }
                    .getOrElse { throw AnalyticsException("INVALID_INPUT") }
                if (toLocal.isBefore(fromLocal)) {
                    throw AnalyticsException("INVALID_INPUT")
                }
                val raw = row[idx] ?: return false
                val valueDate = runCatching { LocalDate.parse(raw).atStartOfDay(zone) }
                    .getOrElse { return false }
                val fromDate = ZonedDateTime.of(fromLocal.atStartOfDay(), zone)
                val toDate = ZonedDateTime.of(toLocal.atStartOfDay(), zone)
                !valueDate.isBefore(fromDate) && !valueDate.isAfter(toDate)
            }
        }

    private fun parseNumeric(
        column: CsvColumnSchema,
        raw: String,
        currenciesSeen: MutableSet<String>,
    ): BigDecimal {
        CsvDatasetParser.parseMoneyCell(raw)?.let { (amount, currency) ->
            currenciesSeen.add(currency)
            return amount
        }
        if (column.isPercentage) {
            CsvDatasetParser.parsePercentageCell(raw)?.let { return it }
        }
        return when (column.type) {
            CsvColumnType.MONEY -> {
                if (CsvDatasetParser.isBareZeroCell(raw)) {
                    val colCurrency = column.currency
                    if (!colCurrency.isNullOrBlank() && colCurrency != "MIXED") {
                        currenciesSeen.add(colCurrency)
                    }
                    BigDecimal.ZERO
                } else {
                    throw AnalyticsException("INVALID_INPUT")
                }
            }
            CsvColumnType.INTEGER, CsvColumnType.DECIMAL -> {
                CsvDatasetParser.parsePlainNumericCell(raw)?.first
                    ?: CsvDatasetParser.parsePercentageCell(raw)
                    ?: runCatching { BigDecimal(raw) }.getOrElse { throw AnalyticsException("INVALID_INPUT") }
            }
            else -> throw AnalyticsException("INVALID_INPUT")
        }
    }

    private fun aggregateValues(op: AggregateOp, values: List<BigDecimal>): BigDecimal {
        if (values.isEmpty()) return BigDecimal.ZERO
        return when (op) {
            AggregateOp.COUNT -> BigDecimal(values.size)
            AggregateOp.SUM -> values.fold(BigDecimal.ZERO) { acc, v -> acc.add(v) }
            AggregateOp.AVG -> {
                val sum = values.fold(BigDecimal.ZERO) { acc, v -> acc.add(v) }
                sum.divide(BigDecimal(values.size), MathContext(16, RoundingMode.HALF_EVEN))
                    .setScale(4, RoundingMode.HALF_EVEN)
                    .stripTrailingZeros()
            }
            AggregateOp.MIN -> values.minWith(Comparator { a, b -> a.compareTo(b) })
            AggregateOp.MAX -> values.maxWith(Comparator { a, b -> a.compareTo(b) })
        }
    }
}
