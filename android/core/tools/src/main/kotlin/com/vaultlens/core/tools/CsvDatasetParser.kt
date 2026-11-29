package com.vaultlens.core.tools

import com.vaultlens.core.contracts.DateOnly
import java.math.BigDecimal
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.time.LocalDate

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
    val isPercentage: Boolean = false,
)

data class CsvParsedTable(
    val columns: List<CsvColumnSchema>,
    val rows: List<List<String?>>,
    val totalRowCount: Int,
    val truncated: Boolean,
)

class AnalyticsException(message: String) : RuntimeException(message)

/**
 * Deterministic RFC-4180 CSV/TSV parser with strict row/column/cell bounds,
 * UTF-8 BOM stripping, CRLF & trailing empty-line cleanup, explicit null vs zero tracking,
 * real-world bank/QuickBooks/Excel currency/thousand-separator/parentheses-negative/percentage
 * parsing, and export formula escaping.
 */
object CsvDatasetParser {
    const val MAX_ROWS = 100_000
    const val MAX_COLUMNS = 64
    const val MAX_CELL_BYTES = 4096

    private val DATE_REGEX = Regex("""^\d{4}-\d{2}-\d{2}$""")
    private val STANDARD_GROUPED_DIGITS = Regex("""^\d{1,3}(?:,\d{3})+(?:\.\d+)?$""")
    private val INDIAN_GROUPED_DIGITS = Regex("""^\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?$""")
    private val PLAIN_DIGITS = Regex("""^\d+(?:\.\d+)?$""")
    private val LEADING_ISO_CODE = Regex("""^([A-Z]{3})(?:\s+|(?=[(\-+]))(.+)$""")
    private val TRAILING_ISO_CODE = Regex("""^(.+?)\s+([A-Z]{3})$""")
    private val FORMULA_PREFIXES = setOf('=', '+', '-', '@', '\t', '\r')

    private val MULTI_CHAR_CURRENCY_SYMBOLS = listOf(
        "US$" to "USD",
        "CA$" to "CAD",
        "C$" to "CAD",
        "AU$" to "AUD",
        "A$" to "AUD",
        "NZ$" to "NZD",
        "HK$" to "HKD",
        "S$" to "SGD",
    )

    private val SINGLE_CHAR_CURRENCY_SYMBOLS = mapOf(
        '$' to "USD",
        '€' to "EUR",
        '£' to "GBP",
        '₹' to "INR",
        '¥' to "JPY",
    )

    private val ISO_4217_CURRENCIES = setOf(
        "USD", "EUR", "GBP", "INR", "CAD", "AUD", "JPY", "CHF", "CNY", "HKD",
        "SGD", "NZD", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "RON", "BGN",
        "ISK", "TRY", "ILS", "AED", "SAR", "QAR", "KWD", "BHD", "OMR", "JOD",
        "EGP", "ZAR", "NGN", "KES", "GHS", "MAD", "TND", "MXN", "BRL", "ARS",
        "CLP", "COP", "PEN", "UYU", "KRW", "TWD", "THB", "MYR", "IDR", "PHP",
        "VND", "PKR", "BDT", "LKR", "NPR", "RUB", "UAH", "KZT",
    )

    fun sanitizeExportCell(raw: String): String =
        if (raw.isNotEmpty() && raw[0] in FORMULA_PREFIXES) "'$raw" else raw

    fun parse(bytes: ByteArray, defaultZone: String = "UTC"): CsvParsedTable =
        parse(bytes = bytes, defaultZone = defaultZone, delimiter = null)

    fun parse(bytes: ByteArray, defaultZone: String, delimiter: Char?): CsvParsedTable {
        if (bytes.isEmpty()) throw AnalyticsException("INVALID_INPUT")
        val decoder = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        var text = runCatching { decoder.decode(ByteBuffer.wrap(bytes)).toString() }
            .getOrElse { throw AnalyticsException("INVALID_INPUT") }
        while (text.startsWith("\uFEFF")) {
            text = text.substring(1)
        }

        val resolvedDelimiter = delimiter ?: detectDelimiter(text)
        val rawRecords = parseDelimited(text, resolvedDelimiter)
        val nonBlankRecords = rawRecords.filterNot { row ->
            row.all { cell -> cell == null || normalizeCellWhitespace(cell).isEmpty() }
        }
        if (nonBlankRecords.isEmpty()) throw AnalyticsException("INVALID_INPUT")

        val headers = nonBlankRecords.first()
        if (headers.isEmpty() || headers.size > MAX_COLUMNS) throw AnalyticsException("INVALID_INPUT")
        val cleanHeaders = headers.mapIndexed { idx, rawHeader ->
            val stripped = if (idx == 0) rawHeader?.removePrefix("\uFEFF") else rawHeader
            val h = stripped?.let(::normalizeCellWhitespace).orEmpty()
            if (h.isEmpty()) throw AnalyticsException("INVALID_INPUT")
            h
        }
        if (cleanHeaders.toSet().size != cleanHeaders.size) throw AnalyticsException("INVALID_INPUT")

        val dataRowsRaw = nonBlankRecords.drop(1)
        val truncated = dataRowsRaw.size > MAX_ROWS
        val boundedRows = dataRowsRaw.take(MAX_ROWS).map { row ->
            if (row.size > MAX_COLUMNS) throw AnalyticsException("INVALID_INPUT")
            List(cleanHeaders.size) { colIdx ->
                val rawCell = row.getOrNull(colIdx)?.let(::normalizeCellWhitespace)
                if (isNullSentinel(rawCell)) {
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

    private fun isNullSentinel(cell: String?): Boolean {
        if (cell == null || cell.isEmpty()) return true
        return cell.equals("N/A", ignoreCase = true) ||
            cell.equals("#N/A", ignoreCase = true) ||
            cell.equals("null", ignoreCase = true)
    }

    private fun normalizeCellWhitespace(raw: String): String =
        raw.replace('\u00A0', ' ').replace('\u202F', ' ').trim()

    private fun detectDelimiter(text: String): Char {
        var inQuotes = false
        var sawTab = false
        var sawComma = false
        var sawSemicolon = false
        var i = 0
        while (i < text.length) {
            val ch = text[i]
            if (ch == '"') {
                if (inQuotes && i + 1 < text.length && text[i + 1] == '"') {
                    i += 2
                    continue
                }
                inQuotes = !inQuotes
            } else if (!inQuotes) {
                when (ch) {
                    ',' -> sawComma = true
                    '\t' -> sawTab = true
                    ';' -> sawSemicolon = true
                    '\r', '\n' -> if (sawComma || sawTab || sawSemicolon) break
                }
            }
            i++
        }
        return when {
            sawTab && !sawComma -> '\t'
            sawComma -> ','
            sawSemicolon -> ';'
            else -> ','
        }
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
        val parsedMoneyCurrencies = moneyMatches.mapNotNull { it?.second }.distinct()
        if (parsedMoneyCurrencies.isNotEmpty() &&
            nonNull.indices.all { idx -> moneyMatches[idx] != null || isBareZeroCell(nonNull[idx]) }
        ) {
            val bareZeroCount = nonNull.indices.count { idx -> moneyMatches[idx] == null && isBareZeroCell(nonNull[idx]) }
            zeroCount = moneyMatches.count { it != null && it.first.compareTo(BigDecimal.ZERO) == 0 } + bareZeroCount
            val singleCurrency = if (parsedMoneyCurrencies.size == 1) parsedMoneyCurrencies.single() else "MIXED"
            return CsvColumnSchema(
                name = name,
                type = CsvColumnType.MONEY,
                currency = singleCurrency,
                nullCount = nullCount,
                zeroCount = zeroCount,
            )
        }

        val percentMatches = nonNull.map { parsePercentageCell(it) }
        if (percentMatches.all { it != null }) {
            zeroCount = percentMatches.count { it!!.compareTo(BigDecimal.ZERO) == 0 }
            return CsvColumnSchema(
                name = name,
                type = CsvColumnType.DECIMAL,
                nullCount = nullCount,
                zeroCount = zeroCount,
                isPercentage = true,
            )
        }

        val numericMatches = nonNull.map { parsePlainNumericCell(it) }
        if (numericMatches.all { it != null }) {
            zeroCount = numericMatches.count { it!!.first.compareTo(BigDecimal.ZERO) == 0 }
            val allIntegers = numericMatches.all { !it!!.second }
            return CsvColumnSchema(
                name = name,
                type = if (allIntegers) CsvColumnType.INTEGER else CsvColumnType.DECIMAL,
                nullCount = nullCount,
                zeroCount = zeroCount,
            )
        }

        if (nonNull.all { DATE_REGEX.matches(it) && runCatching { DateOnly(it, defaultZone); LocalDate.parse(it) }.isSuccess }) {
            return CsvColumnSchema(name, CsvColumnType.DATE_ONLY, nullCount = nullCount, zeroCount = 0)
        }
        if (nonNull.all { it.equals("true", true) || it.equals("false", true) }) {
            return CsvColumnSchema(name, CsvColumnType.BOOLEAN, nullCount = nullCount, zeroCount = 0)
        }
        return CsvColumnSchema(name, CsvColumnType.TEXT, nullCount = nullCount, zeroCount = 0)
    }

    /**
     * Parses real-world monetary cells into exact `(BigDecimal, ISO-4217 currency)`, supporting:
     * - Symbols: `$`, `US$`, `CA$`, `A$`, `€`, `£`, `₹`, `¥` (prefix or suffix)
     * - ISO-4217 codes: `USD 4.50`, `EUR 12.00`, `-USD 45.00`, `(USD 1,250.50)`, `1,250.50 USD`
     * - Thousand separators: `$1,250.50`, `₹1,25,000.50`
     * - Accounting negative parentheses & leading signs: `($1,250.50)`, `$ (1,250.50)`, `-$1,250.50`, `+$50.00`
     */
    internal fun parseMoneyCell(cell: String): Pair<BigDecimal, String>? {
        var working = normalizeCellWhitespace(cell)
        if (working.isEmpty()) return null

        var negativeCount = 0
        var sawPlus = false

        if (working.length >= 2 && working.first() == '(' && working.last() == ')') {
            negativeCount++
            working = working.substring(1, working.length - 1).trim()
        }
        if (working.startsWith('-')) {
            negativeCount++
            working = working.substring(1).trim()
        } else if (working.startsWith('+')) {
            sawPlus = true
            working = working.substring(1).trim()
        }
        if (negativeCount > 1 || (sawPlus && negativeCount > 0) || working.isEmpty()) {
            return null
        }

        val extracted = extractCurrencyToken(working) ?: return null
        val currency = extracted.first
        var remainder = extracted.second.trim()
        if (remainder.isEmpty()) return null

        if (remainder.length >= 2 && remainder.first() == '(' && remainder.last() == ')') {
            negativeCount++
            remainder = remainder.substring(1, remainder.length - 1).trim()
        }
        if (remainder.startsWith('-')) {
            negativeCount++
            remainder = remainder.substring(1).trim()
        } else if (remainder.startsWith('+')) {
            if (sawPlus) return null
            sawPlus = true
            remainder = remainder.substring(1).trim()
        }
        if (negativeCount > 1 || (sawPlus && negativeCount > 0) || remainder.isEmpty()) {
            return null
        }

        val unsigned = parseUnsignedGroupedNumber(remainder, allowLeadingZeroMultiDigit = true)?.first ?: return null
        val signed = if (negativeCount == 1 && unsigned.compareTo(BigDecimal.ZERO) != 0) {
            unsigned.negate()
        } else {
            unsigned
        }
        return signed to currency
    }

    private fun extractCurrencyToken(input: String): Pair<String, String>? {
        for ((prefix, code) in MULTI_CHAR_CURRENCY_SYMBOLS) {
            if (input.startsWith(prefix)) {
                return code to input.substring(prefix.length)
            }
        }
        SINGLE_CHAR_CURRENCY_SYMBOLS[input.first()]?.let { code ->
            return code to input.substring(1)
        }
        SINGLE_CHAR_CURRENCY_SYMBOLS[input.last()]?.let { code ->
            return code to input.substring(0, input.length - 1)
        }
        LEADING_ISO_CODE.matchEntire(input)?.let { m ->
            val code = m.groupValues[1]
            if (code in ISO_4217_CURRENCIES) {
                return code to m.groupValues[2]
            }
        }
        TRAILING_ISO_CODE.matchEntire(input)?.let { m ->
            val code = m.groupValues[2]
            if (code in ISO_4217_CURRENCIES) {
                return code to m.groupValues[1]
            }
        }
        return null
    }

    /**
     * Parses percentage cells like `"12.5%"`, `"-3.2%"`, `"(4.25%)"`, `"(4.25)%"`, `"1,250.5%"`
     * into exact percentage-point [BigDecimal] values (e.g. `($4.25)` style `(4.25%)` -> `-4.25`).
     */
    internal fun parsePercentageCell(cell: String): BigDecimal? {
        var working = normalizeCellWhitespace(cell)
        if (!working.contains('%')) return null

        var negativeCount = 0
        var sawPlus = false

        if (working.length >= 2 && working.first() == '(' && working.last() == ')') {
            negativeCount++
            working = working.substring(1, working.length - 1).trim()
        }
        if (!working.endsWith('%')) return null
        working = working.substring(0, working.length - 1).trim()

        if (working.length >= 2 && working.first() == '(' && working.last() == ')') {
            negativeCount++
            working = working.substring(1, working.length - 1).trim()
        }
        if (working.startsWith('-')) {
            negativeCount++
            working = working.substring(1).trim()
        } else if (working.startsWith('+')) {
            sawPlus = true
            working = working.substring(1).trim()
        }
        if (negativeCount > 1 || (sawPlus && negativeCount > 0) || working.isEmpty()) {
            return null
        }

        val unsigned = parseUnsignedGroupedNumber(working, allowLeadingZeroMultiDigit = true)?.first ?: return null
        return if (negativeCount == 1 && unsigned.compareTo(BigDecimal.ZERO) != 0) {
            unsigned.negate()
        } else {
            unsigned
        }
    }

    internal fun isBareZeroCell(cell: String): Boolean {
        val parsed = parsePlainNumericCell(cell) ?: return false
        return parsed.first.compareTo(BigDecimal.ZERO) == 0
    }

    /**
     * Parses plain or comma-grouped numeric cells (including accounting parentheses like `(1,250.50)`),
     * returning `(BigDecimal, hasDecimalPoint)` or `null` if not a valid numeric literal.
     * Preserves leading-zero identifiers like ZIP codes (`"00501"`) as non-numeric (`null`).
     */
    internal fun parsePlainNumericCell(cell: String): Pair<BigDecimal, Boolean>? {
        var working = normalizeCellWhitespace(cell)
        if (working.isEmpty()) return null

        var isNegative = false
        var sawSign = false
        if (working.length >= 2 && working.first() == '(' && working.last() == ')') {
            isNegative = true
            sawSign = true
            working = working.substring(1, working.length - 1).trim()
        }
        if (working.startsWith('-')) {
            if (sawSign) return null
            isNegative = true
            working = working.substring(1)
        } else if (working.startsWith('+')) {
            if (sawSign) return null
            working = working.substring(1)
        }
        if (working.isEmpty()) return null

        val (unsigned, hasDecimal) = parseUnsignedGroupedNumber(working, allowLeadingZeroMultiDigit = false)
            ?: return null
        val signed = if (isNegative && unsigned.compareTo(BigDecimal.ZERO) != 0) {
            unsigned.negate()
        } else {
            unsigned
        }
        return signed to hasDecimal
    }

    private fun parseUnsignedGroupedNumber(
        rawDigits: String,
        allowLeadingZeroMultiDigit: Boolean,
    ): Pair<BigDecimal, Boolean>? {
        val matchesGrouping = if (rawDigits.contains(',')) {
            STANDARD_GROUPED_DIGITS.matches(rawDigits) || INDIAN_GROUPED_DIGITS.matches(rawDigits)
        } else {
            PLAIN_DIGITS.matches(rawDigits)
        }
        if (!matchesGrouping) return null

        val cleanDigits = rawDigits.replace(",", "")
        val hasDecimal = cleanDigits.contains('.')
        if (!hasDecimal && !allowLeadingZeroMultiDigit && cleanDigits.length > 1 && cleanDigits.startsWith('0')) {
            return null
        }
        val decimal = runCatching { BigDecimal(cleanDigits) }.getOrNull() ?: return null
        return decimal to hasDecimal
    }

    private fun parseDelimited(text: String, delimiter: Char): List<List<String?>> {
        val rows = mutableListOf<List<String?>>()
        var currentRow = mutableListOf<String?>()
        val cell = StringBuilder()
        var cellStarted = false
        var inQuotes = false
        var i = 0

        fun finishCell() {
            val s = cell.toString()
            if (s.toByteArray(Charsets.UTF_8).size > MAX_CELL_BYTES) {
                throw AnalyticsException("QUOTA")
            }
            currentRow.add(s)
            cell.setLength(0)
            cellStarted = false
        }

        fun finishRow() {
            if (currentRow.isNotEmpty() || cell.isNotEmpty() || cellStarted) {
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
                    '"' -> {
                        inQuotes = true
                        cellStarted = true
                    }
                    delimiter -> finishCell()
                    '\r' -> {
                        if (i + 1 < text.length && text[i + 1] == '\n') i++
                        finishRow()
                    }
                    '\n' -> finishRow()
                    else -> {
                        cell.append(ch)
                        cellStarted = true
                    }
                }
            }
            i++
        }
        if (inQuotes) throw AnalyticsException("INVALID_INPUT")
        finishRow()
        return rows
    }
}
