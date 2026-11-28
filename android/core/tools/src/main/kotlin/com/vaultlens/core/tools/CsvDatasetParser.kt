package com.vaultlens.core.tools

import com.vaultlens.core.contracts.DateOnly
import java.math.BigDecimal
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.time.LocalDate
import java.time.ZoneId

enum class CsvColumnType {
    TEXT,
    INTEGER,
    DECIMAL,
    MONEY,
    DATE_ONLY,
    BOOLEAN,
}

data class CsvColumnSchema(
    val name: String,
    val type: CsvColumnType,
    val currency: String? = null,
    val nullCount: Int = 0,
    val zeroCount: Int = 0,
)

data class CsvParsedTable(
    val columns: List<CsvColumnSchema>,
    val rows: List<List<String?>>,
    val totalRowCount: Int,
    val truncated: Boolean,
)

class AnalyticsException(message: String) : RuntimeException(message)

/**
 * Deterministic RFC-4180 CSV parser with strict row/column/cell bounds,
 * explicit null vs zero tracking, currency detection, and export formula escaping.
 */
object CsvDatasetParser {
    const val MAX_ROWS = 100_000
    const val MAX_COLUMNS = 64
    const val MAX_CELL_BYTES = 4096

    private val CURRENCY_PREFIX_REGEX = Regex("""^([A-Z]{3})\s+(-?\d+(?:\.\d+)?)$""")
    private val CURRENCY_SYMBOL_REGEX = Regex("""^(\$)\s*(-?\d+(?:\.\d+)?)$""")
    private val INT_REGEX = Regex("""^-?\d+$""")
    private val DEC_REGEX = Regex("""^-?\d+\.\d+$""")
    private val DATE_REGEX = Regex("""^\d{4}-\d{2}-\d{2}$""")
    private val FORMULA_PREFIXES = setOf('=', '+', '-', '@', '\t', '\r')

    fun sanitizeExportCell(raw: String): String =
        if (raw.isNotEmpty() && raw[0] in FORMULA_PREFIXES) "'$raw" else raw

    fun parse(bytes: ByteArray, defaultZone: String = "UTC"): CsvParsedTable {
        if (bytes.isEmpty()) throw AnalyticsException("INVALID_INPUT")
        val decoder = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        var text = runCatching { decoder.decode(ByteBuffer.wrap(bytes)).toString() }
            .getOrElse { throw AnalyticsException("INVALID_INPUT") }
        if (text.startsWith("\uFEFF")) {
            text = text.substring(1)
        }

        val allRecords = parseRfc4180(text)
        if (allRecords.isEmpty()) throw AnalyticsException("INVALID_INPUT")
        val headers = allRecords.first()
        if (headers.isEmpty() || headers.size > MAX_COLUMNS) throw AnalyticsException("INVALID_INPUT")
        val cleanHeaders = headers.map {
            val h = it?.trim().orEmpty()
            if (h.isEmpty()) throw AnalyticsException("INVALID_INPUT")
            h
        }
        if (cleanHeaders.toSet().size != cleanHeaders.size) throw AnalyticsException("INVALID_INPUT")

        val dataRowsRaw = allRecords.drop(1)
        val truncated = dataRowsRaw.size > MAX_ROWS
        val boundedRows = dataRowsRaw.take(MAX_ROWS).map { row ->
            if (row.size > MAX_COLUMNS) throw AnalyticsException("INVALID_INPUT")
            List(cleanHeaders.size) { colIdx ->
                val rawCell = row.getOrNull(colIdx)?.trim()
                if (rawCell == null || rawCell.isEmpty() || rawCell.equals("N/A", ignoreCase = true) || rawCell.equals("null", ignoreCase = true)) {
                    null
                } else {
                    rawCell
                }
            }
        }

        val schemas = cleanHeaders.indices.map { colIdx ->
            inferColumn(cleanHeaders[colIdx], boundedRows.map { it[colIdx] }, defaultZone)
        }

        return CsvParsedTable(
            columns = schemas,
            rows = boundedRows,
            totalRowCount = boundedRows.size,
            truncated = truncated,
        )
    }

    private fun inferColumn(name: String, values: List<String?>, defaultZone: String): CsvColumnSchema {
        var nullCount = 0
        var zeroCount = 0
        val nonNull = mutableListOf<String>()
        for (v in values) {
            if (v == null) {
                nullCount++
            } else {
                nonNull.add(v)
            }
        }
        if (nonNull.isEmpty()) {
            return CsvColumnSchema(name, CsvColumnType.TEXT, nullCount = nullCount, zeroCount = 0)
        }

        val moneyMatches = nonNull.map { parseMoneyCell(it) }
        if (moneyMatches.all { it != null }) {
            val currencies = moneyMatches.map { it!!.second }.distinct()
            zeroCount = moneyMatches.count { it!!.first.compareTo(BigDecimal.ZERO) == 0 }
            val singleCurrency = if (currencies.size == 1) currencies.single() else "MIXED"
            return CsvColumnSchema(name, CsvColumnType.MONEY, currency = singleCurrency, nullCount = nullCount, zeroCount = zeroCount)
        }

        if (nonNull.all { INT_REGEX.matches(it) }) {
            zeroCount = nonNull.count { BigDecimal(it).compareTo(BigDecimal.ZERO) == 0 }
            return CsvColumnSchema(name, CsvColumnType.INTEGER, nullCount = nullCount, zeroCount = zeroCount)
        }
        if (nonNull.all { INT_REGEX.matches(it) || DEC_REGEX.matches(it) }) {
            zeroCount = nonNull.count { BigDecimal(it).compareTo(BigDecimal.ZERO) == 0 }
            return CsvColumnSchema(name, CsvColumnType.DECIMAL, nullCount = nullCount, zeroCount = zeroCount)
        }
        if (nonNull.all { DATE_REGEX.matches(it) && runCatching { DateOnly(it, defaultZone); LocalDate.parse(it) }.isSuccess }) {
            return CsvColumnSchema(name, CsvColumnType.DATE_ONLY, nullCount = nullCount, zeroCount = 0)
        }
        if (nonNull.all { it.equals("true", true) || it.equals("false", true) }) {
            return CsvColumnSchema(name, CsvColumnType.BOOLEAN, nullCount = nullCount, zeroCount = 0)
        }
        return CsvColumnSchema(name, CsvColumnType.TEXT, nullCount = nullCount, zeroCount = 0)
    }

    internal fun parseMoneyCell(cell: String): Pair<BigDecimal, String>? {
        CURRENCY_PREFIX_REGEX.matchEntire(cell)?.let { m ->
            return BigDecimal(m.groupValues[2]) to m.groupValues[1]
        }
        CURRENCY_SYMBOL_REGEX.matchEntire(cell)?.let { m ->
            return BigDecimal(m.groupValues[2]) to "USD"
        }
        return null
    }

    private fun parseRfc4180(text: String): List<List<String?>> {
        val rows = mutableListOf<List<String?>>()
        var currentRow = mutableListOf<String?>()
        val cell = StringBuilder()
        var inQuotes = false
        var i = 0

        fun finishCell() {
            val s = cell.toString()
            if (s.toByteArray(Charsets.UTF_8).size > MAX_CELL_BYTES) {
                throw AnalyticsException("QUOTA")
            }
            currentRow.add(s)
            cell.setLength(0)
        }

        fun finishRow() {
            if (currentRow.isNotEmpty() || cell.isNotEmpty()) {
                finishCell()
                rows.add(currentRow)
                currentRow = mutableListOf()
            }
        }

        while (i < text.length) {
            val ch = text[i]
            if (inQuotes) {
                if (ch == '"') {
                    if (i + 1 < text.length && text[i + 1] == '"') {
                        cell.append('"')
                        i += 2
                        continue
                    } else {
                        inQuotes = false
                    }
                } else {
                    cell.append(ch)
                }
            } else {
                when (ch) {
                    '"' -> inQuotes = true
                    ',' -> finishCell()
                    '\r' -> {
                        if (i + 1 < text.length && text[i + 1] == '\n') i++
                        finishRow()
                    }
                    '\n' -> finishRow()
                    else -> cell.append(ch)
                }
            }
            i++
        }
        if (inQuotes) throw AnalyticsException("INVALID_INPUT")
        finishRow()
        return rows
    }
}
