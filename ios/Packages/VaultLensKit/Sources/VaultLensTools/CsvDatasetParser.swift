import Foundation
import VaultLensContracts
import VaultLensPolicy

public enum VaultToolsError: Error, LocalizedError, Sendable, Equatable, Hashable {
    case invalidInput(String)
    case quotaExceeded(String)
    case policyDenied(String)
    case staleOperation(String)
    case capabilityUnavailable(String)

    public var safeErrorCode: SafeErrorCode {
        switch self {
        case .invalidInput:
            return .invalidInput
        case .quotaExceeded:
            return .quota
        case .policyDenied:
            return .policyDenied
        case .staleOperation:
            return .staleOperation
        case .capabilityUnavailable:
            return .capabilityUnavailable
        }
    }

    public var safeError: SafeError {
        SafeError.of(safeErrorCode)
    }

    public var errorDescription: String? {
        switch self {
        case .invalidInput(let message),
             .quotaExceeded(let message),
             .policyDenied(let message),
             .staleOperation(let message),
             .capabilityUnavailable(let message):
            return message
        }
    }
}

public struct ParsedCsvDataset: Codable, Sendable, Equatable, Hashable {
    public let headers: [String]
    public let columnTypes: [TableColumnTypeHint]
    public let rows: [[String]]
    public let totalRowCount: Int
    public let truncated: Bool

    public var columnCount: Int { headers.count }
    public var rowCount: Int { rows.count }

    public init(
        headers: [String],
        columnTypes: [TableColumnTypeHint],
        rows: [[String]],
        totalRowCount: Int,
        truncated: Bool
    ) {
        self.headers = headers
        self.columnTypes = columnTypes
        self.rows = rows
        self.totalRowCount = totalRowCount
        self.truncated = truncated
    }
}

/// Deterministic RFC-4180 CSV/TSV parser with UTF-8 BOM handling, quoted multi-line & escaped-quote fields,
/// exact `Foundation.Decimal` currency/percent/accounting-parentheses normalization, column type inference,
/// bounded row/column caps (`maxRows = 10_000`, `maxColumns = 64`), and export formula neutralization.
public struct CsvDatasetParser: Sendable, Equatable {
    public static let maxRows = 10_000
    public static let maxColumns = 64
    public static let maxCellBytes = 4_096
    public static let maxInputBytes = 25 * 1024 * 1024

    public static let posixLocale = Locale(identifier: "en_US_POSIX")

    private static let standardGroupedDigitsRegex = try! NSRegularExpression(
        pattern: #"^\d{1,3}(?:,\d{3})+(?:\.\d+)?$"#,
        options: []
    )
    private static let indianGroupedDigitsRegex = try! NSRegularExpression(
        pattern: #"^\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d+)?$"#,
        options: []
    )
    private static let plainDigitsRegex = try! NSRegularExpression(
        pattern: #"^\d+(?:\.\d+)?$"#,
        options: []
    )
    private static let leadingIsoCodeRegex = try! NSRegularExpression(
        pattern: #"^([A-Z]{3})(?:\s+|(?=[(\-+]))(.+)$"#,
        options: []
    )
    private static let trailingIsoCodeRegex = try! NSRegularExpression(
        pattern: #"^(.+?)\s+([A-Z]{3})$"#,
        options: []
    )

    private static let multiCharCurrencySymbols: [(prefix: String, code: String)] = [
        ("US$", "USD"),
        ("CA$", "CAD"),
        ("C$", "CAD"),
        ("AU$", "AUD"),
        ("A$", "AUD"),
        ("NZ$", "NZD"),
        ("HK$", "HKD"),
        ("S$", "SGD"),
    ]

    private static let singleCharCurrencySymbols: [Character: String] = [
        "$": "USD",
        "€": "EUR",
        "£": "GBP",
        "₹": "INR",
        "¥": "JPY",
    ]

    private static let iso4217Currencies: Set<String> = [
        "USD", "EUR", "GBP", "INR", "CAD", "AUD", "JPY", "CHF", "CNY", "HKD",
        "SGD", "NZD", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "RON", "BGN",
        "ISK", "TRY", "ILS", "AED", "SAR", "QAR", "KWD", "BHD", "OMR", "JOD",
        "EGP", "ZAR", "NGN", "KES", "GHS", "MAD", "TND", "MXN", "BRL", "ARS",
        "CLP", "COP", "PEN", "UYU", "KRW", "TWD", "THB", "MYR", "IDR", "PHP",
        "VND", "PKR", "BDT", "LKR", "NPR", "RUB", "UAH", "KZT",
    ]

    public init() {}

    // MARK: - Parsing Entry Points

    public static func parse(
        data: Data,
        delimiter: Character? = nil,
        maxRows: Int = CsvDatasetParser.maxRows,
        maxColumns: Int = CsvDatasetParser.maxColumns
    ) throws -> ParsedCsvDataset {
        guard !data.isEmpty else {
            throw VaultToolsError.invalidInput("CSV data must not be empty")
        }
        guard data.count <= maxInputBytes else {
            throw VaultToolsError.quotaExceeded("CSV input exceeds \(maxInputBytes) bytes")
        }
        if data.contains(0) {
            throw VaultToolsError.invalidInput("CSV contains invalid NUL byte")
        }
        guard let decoded = String(data: data, encoding: .utf8) else {
            throw VaultToolsError.invalidInput("CSV data is not valid UTF-8")
        }
        return try parse(decoded, delimiter: delimiter, maxRows: maxRows, maxColumns: maxColumns)
    }

    public static func parse(
        csv: String,
        delimiter: Character? = nil,
        maxRows: Int = CsvDatasetParser.maxRows,
        maxColumns: Int = CsvDatasetParser.maxColumns
    ) throws -> ParsedCsvDataset {
        try parse(csv, delimiter: delimiter, maxRows: maxRows, maxColumns: maxColumns)
    }

    public static func parse(
        _ csvText: String,
        delimiter: Character? = nil,
        maxRows: Int = CsvDatasetParser.maxRows,
        maxColumns: Int = CsvDatasetParser.maxColumns
    ) throws -> ParsedCsvDataset {
        guard maxRows >= 1, maxColumns >= 1 else {
            throw VaultToolsError.invalidInput("maxRows and maxColumns must be >= 1")
        }
        guard csvText.utf8.count <= maxInputBytes else {
            throw VaultToolsError.quotaExceeded("CSV text exceeds \(maxInputBytes) bytes")
        }

        var workingText = csvText
        while workingText.hasPrefix("\u{FEFF}") {
            workingText.removeFirst()
        }

        guard !workingText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            throw VaultToolsError.invalidInput("CSV input is empty")
        }

        let resolvedDelimiter = delimiter ?? detectDelimiter(in: workingText)
        guard let delimiterScalar = resolvedDelimiter.unicodeScalars.first,
              resolvedDelimiter.unicodeScalars.count == 1 else {
            throw VaultToolsError.invalidInput("Delimiter must be a single Unicode scalar")
        }

        let parsed = try parseDelimited(
            text: workingText,
            delimiter: delimiterScalar,
            maxRows: min(maxRows, Self.maxRows),
            maxColumns: min(maxColumns, Self.maxColumns)
        )

        let columnTypes = (0..<parsed.headers.count).map { colIdx in
            inferColumnType(columnIndex: colIdx, rows: parsed.rows)
        }

        return ParsedCsvDataset(
            headers: parsed.headers,
            columnTypes: columnTypes,
            rows: parsed.rows,
            totalRowCount: parsed.totalDataRowCount,
            truncated: parsed.truncated
        )
    }

    public func parse(
        _ csvText: String,
        delimiter: Character? = nil,
        maxRows: Int = CsvDatasetParser.maxRows,
        maxColumns: Int = CsvDatasetParser.maxColumns
    ) throws -> ParsedCsvDataset {
        try Self.parse(csvText, delimiter: delimiter, maxRows: maxRows, maxColumns: maxColumns)
    }

    public func parse(
        data: Data,
        delimiter: Character? = nil,
        maxRows: Int = CsvDatasetParser.maxRows,
        maxColumns: Int = CsvDatasetParser.maxColumns
    ) throws -> ParsedCsvDataset {
        try Self.parse(data: data, delimiter: delimiter, maxRows: maxRows, maxColumns: maxColumns)
    }

    // MARK: - Export & Formula-Injection Neutralization

    /// Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR, or leading whitespace + trigger)
    /// when exporting cells to CSV.
    public static func sanitizeCsvCellForExport(_ raw: String) -> String {
        SafeContentPolicy.neutralizeCsvCell(raw)
    }

    /// Neutralizes spreadsheet formula injection and applies RFC-4180 quoting for commas, quotes, and newlines.
    public static func encodeCsvFieldForExport(_ raw: String) -> String {
        SafeContentPolicy.sanitizeCsvField(raw)
    }

    /// Serializes a `ParsedCsvDataset` to RFC-4180 CSV with formula-injection neutralization on every cell.
    public static func exportToCsv(_ dataset: ParsedCsvDataset) -> String {
        var lines: [String] = []
        lines.reserveCapacity(dataset.rows.count + 1)
        lines.append(dataset.headers.map(encodeCsvFieldForExport).joined(separator: ","))
        for row in dataset.rows {
            let padded: [String]
            if row.count == dataset.headers.count {
                padded = row
            } else if row.count < dataset.headers.count {
                padded = row + Array(repeating: "", count: dataset.headers.count - row.count)
            } else {
                padded = Array(row.prefix(dataset.headers.count))
            }
            lines.append(padded.map(encodeCsvFieldForExport).joined(separator: ","))
        }
        return lines.joined(separator: "\n")
    }

    // MARK: - Exact Decimal & Currency Normalization

    /// Returns `true` when `raw` is empty or a standard missing-value sentinel (`N/A`, `#N/A`, `null`, `—`).
    public static func isMissingCell(_ raw: String?) -> Bool {
        guard let raw else { return true }
        let trimmed = normalizeCellWhitespace(raw)
        if trimmed.isEmpty { return true }
        let lower = trimmed.lowercased()
        return lower == "n/a" || lower == "#n/a" || lower == "null" || lower == "na" || lower == "—"
    }

    /// Normalizes currency, accounting parentheses, percentage, or comma-grouped numbers into an exact
    /// `Foundation.Decimal` parsed strictly under `en_US_POSIX`.
    public static func parseDecimalCell(_ raw: String) -> Decimal? {
        if let money = parseMoneyCell(raw) {
            return money.amount
        }
        if let plain = parsePlainNumericCell(raw) {
            return plain.amount
        }
        if let pct = parsePercentageCell(raw) {
            return pct
        }
        return nil
    }

    /// Normalizes a numeric/currency/accounting cell into its canonical POSIX decimal string
    /// (e.g., `"$1,234.50"` -> `"1234.50"`, `"(450.00)"` -> `"-450.00"`), or `nil` if non-numeric.
    public static func normalizeNumericString(_ raw: String) -> String? {
        var working = normalizeCellWhitespace(raw)
        guard !working.isEmpty else { return nil }

        var negativeCount = 0
        var sawPlus = false

        if working.count >= 2 && working.first == "(" && working.last == ")" {
            negativeCount += 1
            working = String(working.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if working.hasPrefix("-") {
            negativeCount += 1
            working = String(working.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
        } else if working.hasPrefix("+") {
            sawPlus = true
            working = String(working.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
        }

        if let currencyRemoved = extractCurrencyToken(from: working) {
            working = currencyRemoved.remainder.trimmingCharacters(in: .whitespacesAndNewlines)
            if working.count >= 2 && working.first == "(" && working.last == ")" {
                negativeCount += 1
                working = String(working.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
            }
            if working.hasPrefix("-") {
                negativeCount += 1
                working = String(working.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
            } else if working.hasPrefix("+") {
                if sawPlus { return nil }
                sawPlus = true
                working = String(working.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        } else if working.hasSuffix("%") {
            working = String(working.dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
            if working.count >= 2 && working.first == "(" && working.last == ")" {
                negativeCount += 1
                working = String(working.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }

        if negativeCount > 1 || (sawPlus && negativeCount > 0) || working.isEmpty {
            return nil
        }

        guard matchesGroupedOrPlainDigits(working) else {
            return nil
        }
        let cleanDigits = working.replacingOccurrences(of: ",", with: "")
        guard let parsed = Decimal(string: cleanDigits, locale: posixLocale), !parsed.isNaN else {
            return nil
        }
        if negativeCount == 1 && parsed != .zero {
            return "-" + cleanDigits
        }
        return cleanDigits
    }

    /// Parses monetary cells such as `"$1,234.50"`, `"($450.00)"`, `"USD 1,000.00"`, `"-€99.95"`
    /// into an exact `(amount: Decimal, currency: String)`.
    public static func parseMoneyCell(_ raw: String) -> (amount: Decimal, currency: String)? {
        var working = normalizeCellWhitespace(raw)
        guard !working.isEmpty else { return nil }

        var negativeCount = 0
        var sawPlus = false

        if working.count >= 2 && working.first == "(" && working.last == ")" {
            negativeCount += 1
            working = String(working.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if working.hasPrefix("-") {
            negativeCount += 1
            working = String(working.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
        } else if working.hasPrefix("+") {
            sawPlus = true
            working = String(working.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if negativeCount > 1 || (sawPlus && negativeCount > 0) || working.isEmpty {
            return nil
        }

        guard let extracted = extractCurrencyToken(from: working) else {
            return nil
        }
        var remainder = extracted.remainder.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !remainder.isEmpty else { return nil }

        if remainder.count >= 2 && remainder.first == "(" && remainder.last == ")" {
            negativeCount += 1
            remainder = String(remainder.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if remainder.hasPrefix("-") {
            negativeCount += 1
            remainder = String(remainder.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
        } else if remainder.hasPrefix("+") {
            if sawPlus { return nil }
            sawPlus = true
            remainder = String(remainder.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if negativeCount > 1 || (sawPlus && negativeCount > 0) || remainder.isEmpty {
            return nil
        }

        guard let (unsigned, _) = parseUnsignedGroupedNumber(remainder, allowLeadingZeroMultiDigit: true) else {
            return nil
        }
        let signed = (negativeCount == 1 && unsigned != .zero) ? (Decimal.zero - unsigned) : unsigned
        return (amount: signed, currency: extracted.currency)
    }

    /// Parses percentage cells such as `"12.5%"`, `"-3.2%"`, `"(4.25%)"`, `"(4.25)%"` into exact `Decimal` points.
    public static func parsePercentageCell(_ raw: String) -> Decimal? {
        var working = normalizeCellWhitespace(raw)
        guard working.contains("%") else { return nil }

        var negativeCount = 0
        var sawPlus = false

        if working.count >= 2 && working.first == "(" && working.last == ")" {
            negativeCount += 1
            working = String(working.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard working.hasSuffix("%") else { return nil }
        working = String(working.dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)

        if working.count >= 2 && working.first == "(" && working.last == ")" {
            negativeCount += 1
            working = String(working.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if working.hasPrefix("-") {
            negativeCount += 1
            working = String(working.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
        } else if working.hasPrefix("+") {
            sawPlus = true
            working = String(working.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if negativeCount > 1 || (sawPlus && negativeCount > 0) || working.isEmpty {
            return nil
        }

        guard let (unsigned, _) = parseUnsignedGroupedNumber(working, allowLeadingZeroMultiDigit: true) else {
            return nil
        }
        return (negativeCount == 1 && unsigned != .zero) ? (Decimal.zero - unsigned) : unsigned
    }

    /// Parses plain or comma-grouped numbers including accounting negatives `(450.00)` -> `-450.00`.
    /// Preserves leading-zero identifiers like ZIP codes (`"00501"`) as non-numeric (`nil`).
    public static func parsePlainNumericCell(_ raw: String) -> (amount: Decimal, hasDecimal: Bool)? {
        var working = normalizeCellWhitespace(raw)
        guard !working.isEmpty else { return nil }

        var isNegative = false
        var sawSign = false
        if working.count >= 2 && working.first == "(" && working.last == ")" {
            isNegative = true
            sawSign = true
            working = String(working.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if working.hasPrefix("-") {
            if sawSign { return nil }
            isNegative = true
            working = String(working.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
        } else if working.hasPrefix("+") {
            if sawSign { return nil }
            working = String(working.dropFirst()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard !working.isEmpty else { return nil }

        guard let (unsigned, hasDecimal) = parseUnsignedGroupedNumber(working, allowLeadingZeroMultiDigit: false) else {
            return nil
        }
        let signed = (isNegative && unsigned != .zero) ? (Decimal.zero - unsigned) : unsigned
        return (amount: signed, hasDecimal: hasDecimal)
    }

    /// Detects the single ISO-4217 currency code for a column when consistent (e.g. `"USD"`),
    /// `"MIXED"` when multiple currencies appear, or `nil` when none are present.
    public static func detectColumnCurrency(in dataset: ParsedCsvDataset, columnIndex: Int) -> String? {
        guard dataset.headers.indices.contains(columnIndex) else { return nil }
        var seen = Set<String>()
        for row in dataset.rows where columnIndex < row.count {
            let cell = row[columnIndex]
            if !isMissingCell(cell), let money = parseMoneyCell(cell) {
                seen.insert(money.currency)
                if seen.count > 1 {
                    return "MIXED"
                }
            }
        }
        return seen.first
    }

    // MARK: - Internal Column Inference & Delimited Tokenizer

    internal static func normalizeCellWhitespace(_ raw: String) -> String {
        raw.replacingOccurrences(of: "\u{00A0}", with: " ")
            .replacingOccurrences(of: "\u{202F}", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func isBareZeroCell(_ raw: String) -> Bool {
        guard let parsed = parsePlainNumericCell(raw) else { return false }
        return parsed.amount == .zero
    }

    private static func inferColumnType(columnIndex: Int, rows: [[String]]) -> TableColumnTypeHint {
        var nonNullValues: [String] = []
        nonNullValues.reserveCapacity(rows.count)
        for row in rows where columnIndex < row.count {
            let cell = row[columnIndex]
            if !isMissingCell(cell) {
                nonNullValues.append(cell)
            }
        }
        guard !nonNullValues.isEmpty else {
            return .text
        }

        // 1. Money check (all non-empty cells parse as money or bare zero, with at least 1 explicit currency token)
        var sawExplicitCurrency = false
        var allMoneyCompatible = true
        for cell in nonNullValues {
            if parseMoneyCell(cell) != nil {
                sawExplicitCurrency = true
            } else if !isBareZeroCell(cell) {
                allMoneyCompatible = false
                break
            }
        }
        if sawExplicitCurrency && allMoneyCompatible {
            return .money
        }

        // 2. Percentage check -> .decimal
        if nonNullValues.allSatisfy({ parsePercentageCell($0) != nil }) {
            return .decimal
        }

        // 3. Plain / comma-grouped / accounting-parentheses numeric check -> .integer or .decimal
        var allPlainNumeric = true
        var anyHasDecimal = false
        for cell in nonNullValues {
            if let parsed = parsePlainNumericCell(cell) {
                if parsed.hasDecimal {
                    anyHasDecimal = true
                }
            } else {
                allPlainNumeric = false
                break
            }
        }
        if allPlainNumeric {
            return anyHasDecimal ? .decimal : .integer
        }

        // 4. ISO calendar date check (`YYYY-MM-DD`)
        if nonNullValues.allSatisfy({ DateOnly.isValidIsoDate($0) }) {
            return .dateOnly
        }

        // 5. Boolean check (`true` / `false`)
        if nonNullValues.allSatisfy({
            let lower = $0.lowercased()
            return lower == "true" || lower == "false"
        }) {
            return .boolean
        }

        return .text
    }

    private static func detectDelimiter(in text: String) -> Character {
        let scalars = Array(text.unicodeScalars)
        var inQuotes = false
        var sawComma = false
        var sawTab = false
        var sawSemicolon = false
        var idx = 0

        while idx < scalars.count {
            let s = scalars[idx]
            if s == "\"" {
                if inQuotes && idx + 1 < scalars.count && scalars[idx + 1] == "\"" {
                    idx += 2
                    continue
                }
                inQuotes.toggle()
            } else if !inQuotes {
                switch s {
                case ",":
                    sawComma = true
                case "\t":
                    sawTab = true
                case ";":
                    sawSemicolon = true
                case "\r", "\n":
                    if sawComma || sawTab || sawSemicolon {
                        return chooseDelimiter(sawComma: sawComma, sawTab: sawTab, sawSemicolon: sawSemicolon)
                    }
                default:
                    break
                }
            }
            idx += 1
        }
        return chooseDelimiter(sawComma: sawComma, sawTab: sawTab, sawSemicolon: sawSemicolon)
    }

    private static func chooseDelimiter(sawComma: Bool, sawTab: Bool, sawSemicolon: Bool) -> Character {
        if sawTab && !sawComma {
            return "\t"
        }
        if sawComma {
            return ","
        }
        if sawSemicolon {
            return ";"
        }
        return ","
    }

    private static func parseDelimited(
        text: String,
        delimiter: UnicodeScalar,
        maxRows: Int,
        maxColumns: Int
    ) throws -> (headers: [String], rows: [[String]], totalDataRowCount: Int, truncated: Bool) {
        let scalars = Array(text.unicodeScalars)
        var headers: [String]?
        var rows: [[String]] = []
        var totalDataRowCount = 0
        var truncated = false

        var currentRow: [String] = []
        var cellScalars = String.UnicodeScalarView()
        var cellUtf8Bytes = 0
        var cellStarted = false
        var inQuotes = false
        var idx = 0

        func finishCell() throws {
            let rawCell = String(cellScalars)
            currentRow.append(normalizeCellWhitespace(rawCell))
            if currentRow.count > maxColumns {
                throw VaultToolsError.quotaExceeded("CSV exceeds maximum of \(maxColumns) columns")
            }
            cellScalars.removeAll(keepingCapacity: true)
            cellUtf8Bytes = 0
            cellStarted = false
        }

        func finishRow() throws {
            guard !currentRow.isEmpty || !cellScalars.isEmpty || cellStarted else {
                return
            }
            try finishCell()

            // Skip completely blank lines
            if currentRow.allSatisfy({ $0.isEmpty }) {
                currentRow.removeAll(keepingCapacity: true)
                return
            }

            if headers == nil {
                headers = try normalizeHeaders(currentRow, maxColumns: maxColumns)
            } else if let resolvedHeaders = headers {
                totalDataRowCount += 1
                if rows.count < maxRows {
                    let normalizedRow: [String]
                    if currentRow.count == resolvedHeaders.count {
                        normalizedRow = currentRow
                    } else if currentRow.count < resolvedHeaders.count {
                        normalizedRow = currentRow + Array(repeating: "", count: resolvedHeaders.count - currentRow.count)
                    } else {
                        throw VaultToolsError.invalidInput("CSV row has \(currentRow.count) columns, exceeding header count (\(resolvedHeaders.count))")
                    }
                    rows.append(normalizedRow)
                } else {
                    truncated = true
                }
            }
            currentRow.removeAll(keepingCapacity: true)
        }

        func appendScalar(_ s: UnicodeScalar) throws {
            cellUtf8Bytes += s.utf8.count
            if cellUtf8Bytes > maxCellBytes {
                throw VaultToolsError.quotaExceeded("CSV cell exceeds maximum of \(maxCellBytes) bytes")
            }
            cellScalars.append(s)
        }

        while idx < scalars.count {
            let s = scalars[idx]
            if inQuotes {
                if s == "\"" {
                    if idx + 1 < scalars.count && scalars[idx + 1] == "\"" {
                        try appendScalar("\"")
                        idx += 2
                        continue
                    } else {
                        inQuotes = false
                    }
                } else if s == "\r" {
                    if idx + 1 < scalars.count && scalars[idx + 1] == "\n" {
                        idx += 1
                    }
                    try appendScalar("\n")
                } else {
                    try appendScalar(s)
                }
            } else {
                if s == "\"" {
                    inQuotes = true
                    cellStarted = true
                } else if s == delimiter {
                    try finishCell()
                } else if s == "\r" {
                    if idx + 1 < scalars.count && scalars[idx + 1] == "\n" {
                        idx += 1
                    }
                    try finishRow()
                } else if s == "\n" {
                    try finishRow()
                } else {
                    try appendScalar(s)
                    cellStarted = true
                }
            }
            idx += 1
        }

        if inQuotes {
            throw VaultToolsError.invalidInput("Unclosed quoted field in CSV")
        }
        try finishRow()

        guard let finalHeaders = headers, !finalHeaders.isEmpty else {
            throw VaultToolsError.invalidInput("CSV does not contain a valid header row")
        }

        return (
            headers: finalHeaders,
            rows: rows,
            totalDataRowCount: totalDataRowCount,
            truncated: truncated
        )
    }

    private static func normalizeHeaders(_ rawHeaders: [String], maxColumns: Int) throws -> [String] {
        guard !rawHeaders.isEmpty else {
            throw VaultToolsError.invalidInput("CSV header row is empty")
        }
        guard rawHeaders.count <= maxColumns else {
            throw VaultToolsError.quotaExceeded("CSV header count (\(rawHeaders.count)) exceeds maximum of \(maxColumns)")
        }

        var result: [String] = []
        result.reserveCapacity(rawHeaders.count)
        var seen = Set<String>()

        for (idx, raw) in rawHeaders.enumerated() {
            var cleaned = raw
            if idx == 0 && cleaned.hasPrefix("\u{FEFF}") {
                cleaned.removeFirst()
            }
            cleaned = normalizeCellWhitespace(cleaned)
            if cleaned.isEmpty {
                cleaned = "Column \(idx + 1)"
            }
            var candidate = cleaned
            var suffix = 2
            while !seen.insert(candidate).inserted {
                candidate = "\(cleaned) (\(suffix))"
                suffix += 1
            }
            result.append(candidate)
        }
        return result
    }

    private static func extractCurrencyToken(from input: String) -> (currency: String, remainder: String)? {
        for entry in multiCharCurrencySymbols {
            if input.hasPrefix(entry.prefix) {
                let remainder = String(input.dropFirst(entry.prefix.count))
                return (entry.code, remainder)
            }
        }
        if let first = input.first, let code = singleCharCurrencySymbols[first] {
            return (code, String(input.dropFirst()))
        }
        if let last = input.last, let code = singleCharCurrencySymbols[last] {
            return (code, String(input.dropLast()))
        }

        let nsRange = NSRange(input.startIndex..<input.endIndex, in: input)
        if let m = leadingIsoCodeRegex.firstMatch(in: input, options: [], range: nsRange),
           let codeRange = Range(m.range(at: 1), in: input),
           let remRange = Range(m.range(at: 2), in: input) {
            let code = String(input[codeRange])
            if iso4217Currencies.contains(code) {
                return (code, String(input[remRange]))
            }
        }
        if let m = trailingIsoCodeRegex.firstMatch(in: input, options: [], range: nsRange),
           let remRange = Range(m.range(at: 1), in: input),
           let codeRange = Range(m.range(at: 2), in: input) {
            let code = String(input[codeRange])
            if iso4217Currencies.contains(code) {
                return (code, String(input[remRange]))
            }
        }
        return nil
    }

    private static func matchesGroupedOrPlainDigits(_ rawDigits: String) -> Bool {
        let nsRange = NSRange(rawDigits.startIndex..<rawDigits.endIndex, in: rawDigits)
        if rawDigits.contains(",") {
            return standardGroupedDigitsRegex.firstMatch(in: rawDigits, options: [], range: nsRange) != nil
                || indianGroupedDigitsRegex.firstMatch(in: rawDigits, options: [], range: nsRange) != nil
        }
        return plainDigitsRegex.firstMatch(in: rawDigits, options: [], range: nsRange) != nil
    }

    private static func parseUnsignedGroupedNumber(
        _ rawDigits: String,
        allowLeadingZeroMultiDigit: Bool
    ) -> (amount: Decimal, hasDecimal: Bool)? {
        guard matchesGroupedOrPlainDigits(rawDigits) else {
            return nil
        }
        let cleanDigits = rawDigits.replacingOccurrences(of: ",", with: "")
        let hasDecimal = cleanDigits.contains(".")
        if !hasDecimal && !allowLeadingZeroMultiDigit && cleanDigits.count > 1 && cleanDigits.hasPrefix("0") {
            return nil
        }
        guard let decimal = Decimal(string: cleanDigits, locale: posixLocale),
              !decimal.isNaN else {
            return nil
        }
        return (amount: decimal, hasDecimal: hasDecimal)
    }
}
