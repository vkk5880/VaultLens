import Foundation
import VaultLensContracts
import VaultLensPolicy

public enum AnalyticsAggregateOp: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case count = "COUNT"
    case sum = "SUM"
    case mean = "MEAN"
    case min = "MIN"
    case max = "MAX"
}

public struct ColumnDecimalSummary: Codable, Sendable, Equatable, Hashable {
    public let columnName: String
    public let columnIndex: Int
    public let columnType: TableColumnTypeHint
    public let count: Int
    public let nullCount: Int
    public let zeroCount: Int
    public let sum: Decimal
    public let min: Decimal?
    public let max: Decimal?
    public let mean: Decimal?
    public let currency: String?

    public init(
        columnName: String,
        columnIndex: Int,
        columnType: TableColumnTypeHint,
        count: Int,
        nullCount: Int,
        zeroCount: Int,
        sum: Decimal,
        min: Decimal?,
        max: Decimal?,
        mean: Decimal?,
        currency: String? = nil
    ) {
        self.columnName = columnName
        self.columnIndex = columnIndex
        self.columnType = columnType
        self.count = count
        self.nullCount = nullCount
        self.zeroCount = zeroCount
        self.sum = sum
        self.min = min
        self.max = max
        self.mean = mean
        self.currency = currency
    }
}

public struct GroupCategoryTotal: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String { category }

    public let category: String
    public let count: Int
    public let sum: Decimal
    public let mean: Decimal
    public let formattedSum: String
    public let currency: String?

    public init(
        category: String,
        count: Int,
        sum: Decimal,
        mean: Decimal,
        formattedSum: String,
        currency: String? = nil
    ) {
        self.category = category
        self.count = count
        self.sum = sum
        self.mean = mean
        self.formattedSum = formattedSum
        self.currency = currency
    }
}

public struct RangeQuickStats: Codable, Sendable, Equatable, Hashable {
    public let cellCount: Int
    public let numericCount: Int
    public let sum: String
    public let average: String
    public let min: String
    public let max: String
    public let currency: String?

    public init(
        cellCount: Int,
        numericCount: Int,
        sum: String,
        average: String,
        min: String,
        max: String,
        currency: String? = nil
    ) {
        self.cellCount = cellCount
        self.numericCount = numericCount
        self.sum = sum
        self.average = average
        self.min = min
        self.max = max
        self.currency = currency
    }
}

public struct AnalyticsResultSummary: Codable, Sendable, Equatable, Hashable {
    public let handleId: String
    public let title: String
    public let metrics: [String: String]
    public let markdownSummary: String
    public let dataset: ParsedCsvDataset
    public let richBlocks: [RichResponseProposal]
    public let primaryColumnSummary: ColumnDecimalSummary?
    public let groupTotals: [GroupCategoryTotal]

    public init(
        handleId: String,
        title: String,
        metrics: [String: String],
        markdownSummary: String,
        dataset: ParsedCsvDataset,
        richBlocks: [RichResponseProposal],
        primaryColumnSummary: ColumnDecimalSummary? = nil,
        groupTotals: [GroupCategoryTotal] = []
    ) {
        self.handleId = handleId
        self.title = title
        self.metrics = metrics
        self.markdownSummary = markdownSummary
        self.dataset = dataset
        self.richBlocks = richBlocks
        self.primaryColumnSummary = primaryColumnSummary
        self.groupTotals = groupTotals
    }
}

/// Deterministic base-10 analytics engine powered strictly by `Foundation.Decimal` and `NSDecimalNumber`.
/// Never uses binary `Double` for sums, averages, min/max, group-by totals, or spreadsheet quick-stats.
public struct DeterministicAnalyticsEngine: Sendable, Equatable {
    public static let posixLocale = Locale(identifier: "en_US_POSIX")
    public static let defaultMeanScale = 4

    public init() {}

    // MARK: - Exact Decimal Formatting & Arithmetic

    /// Formats a `Foundation.Decimal` cleanly via `NSDecimalNumber` in `en_US_POSIX` without touching `Double`.
    public static func formatDecimal(
        _ value: Decimal,
        maxFractionDigits: Int = 4,
        minFractionDigits: Int = 0
    ) -> String {
        let clampedMax = max(0, min(maxFractionDigits, 18))
        let clampedMin = max(0, min(minFractionDigits, clampedMax))
        let behavior = NSDecimalNumberHandler(
            roundingMode: .bankers,
            scale: Int16(clampedMax),
            raiseOnExactness: false,
            raiseOnOverflow: false,
            raiseOnUnderflow: false,
            raiseOnDivideByZero: false
        )
        let rounded = NSDecimalNumber(decimal: value).rounding(accordingToBehavior: behavior)
        let raw = rounded.description(withLocale: posixLocale)
        guard clampedMin > 0 else { return raw }

        if let dotIndex = raw.firstIndex(of: ".") {
            let existingFrac = raw.distance(from: raw.index(after: dotIndex), to: raw.endIndex)
            if existingFrac < clampedMin {
                return raw + String(repeating: "0", count: clampedMin - existingFrac)
            }
            return raw
        }
        return raw + "." + String(repeating: "0", count: clampedMin)
    }

    /// Computes exact base-10 division rounded with banker's rounding (`HALF_EVEN`).
    public static func divideExact(
        _ numerator: Decimal,
        by denominator: Decimal,
        scale: Int = defaultMeanScale
    ) throws -> Decimal {
        guard denominator != .zero else {
            throw VaultToolsError.invalidInput("Cannot divide Decimal by zero")
        }
        let behavior = NSDecimalNumberHandler(
            roundingMode: .bankers,
            scale: Int16(max(0, min(scale, 18))),
            raiseOnExactness: false,
            raiseOnOverflow: false,
            raiseOnUnderflow: false,
            raiseOnDivideByZero: false
        )
        let result = NSDecimalNumber(decimal: numerator).dividing(
            by: NSDecimalNumber(decimal: denominator),
            withBehavior: behavior
        )
        let decimalValue = result.decimalValue
        guard !decimalValue.isNaN else {
            throw VaultToolsError.invalidInput("Decimal division overflow or NaN")
        }
        return decimalValue
    }

    /// Computes the exact `Decimal` sum of an array of `Decimal` values.
    public static func exactSum(_ values: [Decimal]) -> Decimal {
        var total = Decimal.zero
        for v in values {
            total += v
        }
        return total
    }

    // MARK: - Column Summary & Group-By Category Totals

    public static func computeColumnSummary(
        dataset: ParsedCsvDataset,
        columnIndex: Int
    ) throws -> ColumnDecimalSummary {
        guard dataset.headers.indices.contains(columnIndex) else {
            throw VaultToolsError.invalidInput("Column index \(columnIndex) out of bounds")
        }
        let colName = dataset.headers[columnIndex]
        let colType = columnIndex < dataset.columnTypes.count ? dataset.columnTypes[columnIndex] : .text

        var count = 0
        var nullCount = 0
        var zeroCount = 0
        var sum = Decimal.zero
        var minVal: Decimal?
        var maxVal: Decimal?
        var currenciesSeen = Set<String>()

        for row in dataset.rows {
            let raw = columnIndex < row.count ? row[columnIndex] : ""
            if CsvDatasetParser.isMissingCell(raw) {
                nullCount += 1
                continue
            }

            if let money = CsvDatasetParser.parseMoneyCell(raw) {
                currenciesSeen.insert(money.currency)
                if currenciesSeen.count > 1 {
                    throw VaultToolsError.invalidInput("Mixed currencies in column '\(colName)' cannot be aggregated together")
                }
                let v = money.amount
                count += 1
                sum += v
                if v == .zero { zeroCount += 1 }
                minVal = minVal.map { Swift.min($0, v) } ?? v
                maxVal = maxVal.map { Swift.max($0, v) } ?? v
            } else if let numeric = CsvDatasetParser.parseDecimalCell(raw) {
                count += 1
                sum += numeric
                if numeric == .zero { zeroCount += 1 }
                minVal = minVal.map { Swift.min($0, numeric) } ?? numeric
                maxVal = maxVal.map { Swift.max($0, numeric) } ?? numeric
            } else if colType == .money || colType == .decimal || colType == .integer {
                throw VaultToolsError.invalidInput("Invalid numeric value '\(raw)' in column '\(colName)'")
            } else {
                // Non-numeric column: count non-missing rows
                count += 1
            }
        }

        let isNumericCol = (colType == .money || colType == .decimal || colType == .integer) || minVal != nil
        let meanVal: Decimal?
        if isNumericCol && count > 0, minVal != nil {
            meanVal = try divideExact(sum, by: Decimal(count), scale: defaultMeanScale)
        } else {
            meanVal = nil
        }

        return ColumnDecimalSummary(
            columnName: colName,
            columnIndex: columnIndex,
            columnType: colType,
            count: count,
            nullCount: nullCount,
            zeroCount: zeroCount,
            sum: isNumericCol ? sum : .zero,
            min: minVal,
            max: maxVal,
            mean: meanVal,
            currency: currenciesSeen.first
        )
    }

    public static func computeColumnSummary(
        dataset: ParsedCsvDataset,
        columnName: String
    ) throws -> ColumnDecimalSummary {
        guard let idx = dataset.headers.firstIndex(where: { $0.caseInsensitiveCompare(columnName) == .orderedSame }) else {
            throw VaultToolsError.invalidInput("Column '\(columnName)' not found in dataset")
        }
        return try computeColumnSummary(dataset: dataset, columnIndex: idx)
    }

    public static func computeGroupTotals(
        dataset: ParsedCsvDataset,
        categoryColumnIndex: Int,
        valueColumnIndex: Int
    ) throws -> [GroupCategoryTotal] {
        guard dataset.headers.indices.contains(categoryColumnIndex),
              dataset.headers.indices.contains(valueColumnIndex) else {
            throw VaultToolsError.invalidInput("Group-by or metric column index out of bounds")
        }

        var buckets: [String: [Decimal]] = [:]
        var currenciesSeen = Set<String>()

        for row in dataset.rows {
            let rawCategory = categoryColumnIndex < row.count ? row[categoryColumnIndex] : ""
            let category = CsvDatasetParser.isMissingCell(rawCategory) ? "(empty)" : rawCategory
            let rawVal = valueColumnIndex < row.count ? row[valueColumnIndex] : ""
            guard !CsvDatasetParser.isMissingCell(rawVal) else { continue }

            if let money = CsvDatasetParser.parseMoneyCell(rawVal) {
                currenciesSeen.insert(money.currency)
                if currenciesSeen.count > 1 {
                    throw VaultToolsError.invalidInput("Mixed currencies in grouped value column")
                }
                buckets[category, default: []].append(money.amount)
            } else if let dec = CsvDatasetParser.parseDecimalCell(rawVal) {
                buckets[category, default: []].append(dec)
            } else {
                throw VaultToolsError.invalidInput("Non-numeric cell '\(rawVal)' in value column")
            }
        }

        let resolvedCurrency = currenciesSeen.first
        let minScale = resolvedCurrency != nil ? 2 : 0

        let totals: [GroupCategoryTotal] = try buckets.keys.sorted().compactMap { key in
            guard let values = buckets[key], !values.isEmpty else { return nil }
            let sum = exactSum(values)
            let mean = try divideExact(sum, by: Decimal(values.count), scale: defaultMeanScale)
            return GroupCategoryTotal(
                category: key,
                count: values.count,
                sum: sum,
                mean: mean,
                formattedSum: formatDecimal(sum, maxFractionDigits: 4, minFractionDigits: minScale),
                currency: resolvedCurrency
            )
        }

        // Order descending by exact sum, breaking ties alphabetically by category
        return totals.sorted { lhs, rhs in
            if lhs.sum != rhs.sum {
                return lhs.sum > rhs.sum
            }
            return lhs.category < rhs.category
        }
    }

    // MARK: - Spreadsheet Range Quick-Stats

    public static func computeRangeQuickStats(
        dataset: ParsedCsvDataset,
        rowRange: ClosedRange<Int>? = nil,
        columnRange: ClosedRange<Int>? = nil
    ) -> RangeQuickStats {
        guard !dataset.rows.isEmpty, !dataset.headers.isEmpty else {
            return RangeQuickStats(
                cellCount: 0,
                numericCount: 0,
                sum: "—",
                average: "—",
                min: "—",
                max: "—"
            )
        }

        let rLower = max(0, rowRange?.lowerBound ?? 0)
        let rUpper = min(dataset.rows.count - 1, rowRange?.upperBound ?? (dataset.rows.count - 1))
        let cLower = max(0, columnRange?.lowerBound ?? 0)
        let cUpper = min(dataset.headers.count - 1, columnRange?.upperBound ?? (dataset.headers.count - 1))

        guard rLower <= rUpper, cLower <= cUpper else {
            return RangeQuickStats(
                cellCount: 0,
                numericCount: 0,
                sum: "—",
                average: "—",
                min: "—",
                max: "—"
            )
        }

        var selectedCells: [String] = []
        selectedCells.reserveCapacity((rUpper - rLower + 1) * (cUpper - cLower + 1))
        for r in rLower...rUpper {
            let row = dataset.rows[r]
            for c in cLower...cUpper {
                selectedCells.append(c < row.count ? row[c] : "")
            }
        }
        return computeRangeQuickStats(cells: selectedCells)
    }

    public static func computeRangeQuickStats(cells: [String]) -> RangeQuickStats {
        guard !cells.isEmpty else {
            return RangeQuickStats(
                cellCount: 0,
                numericCount: 0,
                sum: "—",
                average: "—",
                min: "—",
                max: "—"
            )
        }

        var numericValues: [Decimal] = []
        numericValues.reserveCapacity(cells.count)
        var currenciesSeen = Set<String>()

        for cell in cells {
            guard !CsvDatasetParser.isMissingCell(cell) else { continue }
            if let money = CsvDatasetParser.parseMoneyCell(cell) {
                currenciesSeen.insert(money.currency)
                numericValues.append(money.amount)
            } else if let dec = CsvDatasetParser.parseDecimalCell(cell) {
                numericValues.append(dec)
            }
        }

        if currenciesSeen.count > 1 {
            return RangeQuickStats(
                cellCount: cells.count,
                numericCount: numericValues.count,
                sum: "—",
                average: "—",
                min: "—",
                max: "—",
                currency: "MIXED"
            )
        }

        guard !numericValues.isEmpty else {
            return RangeQuickStats(
                cellCount: cells.count,
                numericCount: 0,
                sum: "—",
                average: "—",
                min: "—",
                max: "—"
            )
        }

        let sumVal = exactSum(numericValues)
        var minVal = numericValues[0]
        var maxVal = numericValues[0]
        for v in numericValues.dropFirst() {
            if v < minVal { minVal = v }
            if v > maxVal { maxVal = v }
        }
        let avgVal = (try? divideExact(sumVal, by: Decimal(numericValues.count), scale: defaultMeanScale)) ?? .zero
        let resolvedCurrency = currenciesSeen.first
        let minFrac = resolvedCurrency != nil ? 2 : 0

        return RangeQuickStats(
            cellCount: cells.count,
            numericCount: numericValues.count,
            sum: formatDecimal(sumVal, maxFractionDigits: 4, minFractionDigits: minFrac),
            average: formatDecimal(avgVal, maxFractionDigits: 4, minFractionDigits: minFrac),
            min: formatDecimal(minVal, maxFractionDigits: 4, minFractionDigits: minFrac),
            max: formatDecimal(maxVal, maxFractionDigits: 4, minFractionDigits: minFrac),
            currency: resolvedCurrency
        )
    }

    // MARK: - Full Grounded Dataset Analysis & RichResponseProposal Generation

    public static func analyze(
        csvText: String,
        title: String = "Dataset Analysis",
        handleId: String? = nil,
        preferredMetricColumn: String? = nil,
        preferredGroupByColumn: String? = nil
    ) throws -> AnalyticsResultSummary {
        let dataset = try CsvDatasetParser.parse(csvText)
        return try analyze(
            dataset: dataset,
            title: title,
            handleId: handleId,
            preferredMetricColumn: preferredMetricColumn,
            preferredGroupByColumn: preferredGroupByColumn
        )
    }

    public static func analyze(
        dataset: ParsedCsvDataset,
        title: String = "Dataset Analysis",
        handleId: String? = nil,
        preferredMetricColumn: String? = nil,
        preferredGroupByColumn: String? = nil
    ) throws -> AnalyticsResultSummary {
        guard !dataset.headers.isEmpty else {
            throw VaultToolsError.invalidInput("Cannot analyze dataset without headers")
        }

        let resolvedHandle = normalizeResultHandle(handleId)
        let blockPrefix = safeBlockIdPrefix(from: resolvedHandle)
        let safeTitle = safeProposalTitle(title, fallback: "Dataset Analysis")

        // Identify primary numeric column (preferred or first .money / .decimal / .integer column)
        let numericColIndices = dataset.headers.indices.filter { idx in
            let hint = idx < dataset.columnTypes.count ? dataset.columnTypes[idx] : .text
            return hint == .money || hint == .decimal || hint == .integer
        }

        let chosenMetricIndex: Int?
        if let preferredMetricColumn,
           let explicitIdx = dataset.headers.firstIndex(where: { $0.caseInsensitiveCompare(preferredMetricColumn) == .orderedSame }) {
            chosenMetricIndex = explicitIdx
        } else {
            chosenMetricIndex = numericColIndices.first
        }

        let primarySummary: ColumnDecimalSummary?
        if let metricIdx = chosenMetricIndex {
            primarySummary = try computeColumnSummary(dataset: dataset, columnIndex: metricIdx)
        } else {
            primarySummary = nil
        }

        // Identify optional categorical / date group-by column
        let chosenGroupIndex: Int?
        if let preferredGroupByColumn,
           let explicitGroupIdx = dataset.headers.firstIndex(where: { $0.caseInsensitiveCompare(preferredGroupByColumn) == .orderedSame }),
           explicitGroupIdx != chosenMetricIndex {
            chosenGroupIndex = explicitGroupIdx
        } else if chosenMetricIndex != nil {
            chosenGroupIndex = dataset.headers.indices.first { idx in
                guard idx != chosenMetricIndex else { return false }
                let hint = idx < dataset.columnTypes.count ? dataset.columnTypes[idx] : .text
                return hint == .text || hint == .dateOnly || hint == .boolean
            }
        } else {
            chosenGroupIndex = nil
        }

        let groupTotals: [GroupCategoryTotal]
        if let groupIdx = chosenGroupIndex, let metricIdx = chosenMetricIndex {
            groupTotals = (try? computeGroupTotals(
                dataset: dataset,
                categoryColumnIndex: groupIdx,
                valueColumnIndex: metricIdx
            )) ?? []
        } else {
            groupTotals = []
        }

        // Build exact metrics dictionary
        var metrics: [String: String] = [
            "row_count": "\(dataset.rows.count)",
            "total_row_count": "\(dataset.totalRowCount)",
            "column_count": "\(dataset.headers.count)",
            "truncated": dataset.truncated ? "true" : "false",
        ]

        if let summary = primarySummary {
            let minFrac = summary.currency != nil ? 2 : 0
            let sumStr = formatDecimal(summary.sum, maxFractionDigits: 4, minFractionDigits: minFrac)
            metrics["metric_column"] = summary.columnName
            metrics["count"] = "\(summary.count)"
            metrics["null_count"] = "\(summary.nullCount)"
            metrics["zero_count"] = "\(summary.zeroCount)"
            metrics["sum"] = sumStr
            if let mean = summary.mean {
                metrics["mean"] = formatDecimal(mean, maxFractionDigits: 4, minFractionDigits: minFrac)
            }
            if let minVal = summary.min {
                metrics["min"] = formatDecimal(minVal, maxFractionDigits: 4, minFractionDigits: minFrac)
            }
            if let maxVal = summary.max {
                metrics["max"] = formatDecimal(maxVal, maxFractionDigits: 4, minFractionDigits: minFrac)
            }
            if let currency = summary.currency {
                metrics["currency"] = currency
            }
        } else {
            metrics["count"] = "\(dataset.rows.count)"
        }

        for (idx, group) in groupTotals.prefix(RichProposalCaps.maxChartPoints).enumerated() {
            metrics["group_\(idx)_label"] = group.category
            metrics["group_\(idx)_sum"] = group.formattedSum
            metrics["group_\(idx)_count"] = "\(group.count)"
        }

        // Build grounded RichResponseProposal blocks (.kpiMetrics, .chart, .dataTable, .sheetView)
        var richBlocks: [RichResponseProposal] = []

        // 1. KPI Metrics block (EXACT_BIG_DECIMAL grounded via resultHandle + metricKey)
        var kpiTiles: [KpiTileProposal] = []
        if let summary = primarySummary {
            let safeColLabel = safeProposalTitle(summary.columnName, fallback: "Metric")
            kpiTiles.append(KpiTileProposal(
                label: "Total \(safeColLabel)",
                metricKey: "sum",
                illustrativeValue: nil,
                unitOrCurrency: summary.currency
            ))
            if summary.mean != nil {
                kpiTiles.append(KpiTileProposal(
                    label: "Average \(safeColLabel)",
                    metricKey: "mean",
                    illustrativeValue: nil,
                    unitOrCurrency: summary.currency
                ))
            }
            if summary.min != nil {
                kpiTiles.append(KpiTileProposal(
                    label: "Minimum \(safeColLabel)",
                    metricKey: "min",
                    illustrativeValue: nil,
                    unitOrCurrency: summary.currency
                ))
            }
            if summary.max != nil {
                kpiTiles.append(KpiTileProposal(
                    label: "Maximum \(safeColLabel)",
                    metricKey: "max",
                    illustrativeValue: nil,
                    unitOrCurrency: summary.currency
                ))
            }
            kpiTiles.append(KpiTileProposal(
                label: "Valid Rows",
                metricKey: "count",
                illustrativeValue: nil
            ))
        } else {
            kpiTiles.append(KpiTileProposal(
                label: "Rows",
                metricKey: "row_count",
                illustrativeValue: nil
            ))
            kpiTiles.append(KpiTileProposal(
                label: "Columns",
                metricKey: "column_count",
                illustrativeValue: nil
            ))
        }

        richBlocks.append(.kpiMetrics(RichResponseProposal.KpiMetricsProposal(
            blockId: "\(blockPrefix)_kpi",
            title: "\(safeTitle) — Key Metrics",
            caption: dataset.truncated
                ? "Exact Decimal metrics over first \(dataset.rows.count) of \(dataset.totalRowCount) rows."
                : "Exact Decimal metrics over \(dataset.rows.count) rows.",
            groundingMode: .exactBigDecimal,
            resultHandle: resolvedHandle,
            tiles: Array(kpiTiles.prefix(RichProposalCaps.maxKpiTiles))
        )))

        // 2. Chart block (when numeric summary exists)
        if let summary = primarySummary {
            let groupHeader = chosenGroupIndex.map { dataset.headers[$0] } ?? "Row"
            let groupHint = chosenGroupIndex.flatMap { $0 < dataset.columnTypes.count ? dataset.columnTypes[$0] : nil }
            let geometry: ChartGeometryKind = (groupHint == .dateOnly) ? .line : .horizontalBar
            let safeMetricLabel = safeProposalTitle(summary.columnName, fallback: "Value")
            let safeGroupLabel = safeProposalTitle(groupHeader, fallback: "Category")

            richBlocks.append(.chart(RichResponseProposal.ChartProposal(
                blockId: "\(blockPrefix)_chart",
                title: "\(safeMetricLabel) by \(safeGroupLabel)",
                caption: "Deterministic \(summary.currency ?? "Decimal") breakdown.",
                geometry: geometry,
                groundingMode: .exactBigDecimal,
                resultHandle: resolvedHandle,
                xAxisLabel: safeGroupLabel,
                yAxisLabel: safeMetricLabel,
                series: [
                    ChartSeriesProposal(
                        seriesName: safeMetricLabel,
                        unitOrCurrency: summary.currency,
                        points: []
                    )
                ]
            )))
        }

        // 3. DataTable block & 4. SheetView block
        let boundedColCount = min(dataset.headers.count, RichProposalCaps.maxTableColumns)
        let safeHeaderNames = dataset.headers.prefix(boundedColCount).map {
            safeProposalTitle($0, fallback: "Column")
        }
        let tableColumns: [TableColumnProposal] = (0..<boundedColCount).map { idx in
            let hint = idx < dataset.columnTypes.count ? dataset.columnTypes[idx] : .text
            return TableColumnProposal(name: safeHeaderNames[idx], typeHint: hint)
        }
        let previewRowCount = min(dataset.rows.count, RichProposalCaps.maxPageRows)
        let previewRows: [[String?]] = dataset.rows.prefix(previewRowCount).map { row in
            (0..<boundedColCount).map { colIdx in
                guard colIdx < row.count else { return nil }
                let val = row[colIdx]
                return CsvDatasetParser.isMissingCell(val) ? nil : sanitizeProposalPlainText(val)
            }
        }

        richBlocks.append(.dataTable(RichResponseProposal.DataTableProposal(
            blockId: "\(blockPrefix)_table",
            title: "\(safeTitle) — Table",
            caption: "Showing \(previewRowCount) of \(dataset.totalRowCount) rows.",
            groundingMode: .exactBigDecimal,
            resultHandle: resolvedHandle,
            inlinePreviewRowCount: min(max(1, dataset.rows.count), RichProposalCaps.maxInlinePreviewRows),
            pageRowSize: RichProposalCaps.maxPageRows,
            columns: tableColumns,
            illustrativeRows: previewRows
        )))

        richBlocks.append(.sheetView(RichResponseProposal.SheetViewProposal(
            blockId: "\(blockPrefix)_sheet",
            title: "\(safeTitle) — Sheet Explorer",
            caption: "Interactive range quick-stats backed by exact Decimal math.",
            groundingMode: .exactBigDecimal,
            resultHandle: resolvedHandle,
            sheetName: safeTitle,
            inlinePreviewRowCount: min(max(1, dataset.rows.count), RichProposalCaps.maxInlinePreviewRows),
            inlineVisibleColumnCount: min(max(1, boundedColCount), RichProposalCaps.maxInlineSheetCols),
            pageRowSize: RichProposalCaps.maxPageRows,
            columns: safeHeaderNames,
            illustrativeRows: previewRows
        )))

        let markdownSummary = buildMarkdownSummary(
            title: safeTitle,
            dataset: dataset,
            primarySummary: primarySummary,
            metrics: metrics,
            groupTotals: groupTotals
        )

        return AnalyticsResultSummary(
            handleId: resolvedHandle,
            title: safeTitle,
            metrics: metrics,
            markdownSummary: markdownSummary,
            dataset: dataset,
            richBlocks: richBlocks,
            primaryColumnSummary: primarySummary,
            groupTotals: groupTotals
        )
    }

    // MARK: - Instance Forwarding Methods

    public func computeColumnSummary(dataset: ParsedCsvDataset, columnIndex: Int) throws -> ColumnDecimalSummary {
        try Self.computeColumnSummary(dataset: dataset, columnIndex: columnIndex)
    }

    public func computeColumnSummary(dataset: ParsedCsvDataset, columnName: String) throws -> ColumnDecimalSummary {
        try Self.computeColumnSummary(dataset: dataset, columnName: columnName)
    }

    public func computeGroupTotals(
        dataset: ParsedCsvDataset,
        categoryColumnIndex: Int,
        valueColumnIndex: Int
    ) throws -> [GroupCategoryTotal] {
        try Self.computeGroupTotals(
            dataset: dataset,
            categoryColumnIndex: categoryColumnIndex,
            valueColumnIndex: valueColumnIndex
        )
    }

    public func computeRangeQuickStats(
        dataset: ParsedCsvDataset,
        rowRange: ClosedRange<Int>? = nil,
        columnRange: ClosedRange<Int>? = nil
    ) -> RangeQuickStats {
        Self.computeRangeQuickStats(dataset: dataset, rowRange: rowRange, columnRange: columnRange)
    }

    public func computeRangeQuickStats(cells: [String]) -> RangeQuickStats {
        Self.computeRangeQuickStats(cells: cells)
    }

    public func analyze(
        dataset: ParsedCsvDataset,
        title: String = "Dataset Analysis",
        handleId: String? = nil,
        preferredMetricColumn: String? = nil,
        preferredGroupByColumn: String? = nil
    ) throws -> AnalyticsResultSummary {
        try Self.analyze(
            dataset: dataset,
            title: title,
            handleId: handleId,
            preferredMetricColumn: preferredMetricColumn,
            preferredGroupByColumn: preferredGroupByColumn
        )
    }

    public func analyze(
        csvText: String,
        title: String = "Dataset Analysis",
        handleId: String? = nil,
        preferredMetricColumn: String? = nil,
        preferredGroupByColumn: String? = nil
    ) throws -> AnalyticsResultSummary {
        try Self.analyze(
            csvText: csvText,
            title: title,
            handleId: handleId,
            preferredMetricColumn: preferredMetricColumn,
            preferredGroupByColumn: preferredGroupByColumn
        )
    }

    // MARK: - Private Formatting & Validation Helpers

    private static func normalizeResultHandle(_ candidate: String?) -> String {
        if let candidate {
            let trimmed = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
            let stripped = trimmed.hasPrefix("res_") ? String(trimmed.dropFirst(4)) : trimmed
            let safeChars = stripped.unicodeScalars.filter { scalar in
                let v = scalar.value
                return (v >= 0x41 && v <= 0x5A)
                    || (v >= 0x61 && v <= 0x7A)
                    || (v >= 0x30 && v <= 0x39)
                    || v == 0x5F
                    || v == 0x2D
            }
            let safeSuffix = String(String.UnicodeScalarView(safeChars).prefix(48))
            if !safeSuffix.isEmpty {
                return "res_\(safeSuffix)"
            }
        }
        let generated = UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
        return "res_\(generated.prefix(16))"
    }

    private static func safeBlockIdPrefix(from handleId: String) -> String {
        let allowed = handleId.unicodeScalars.filter { scalar in
            let v = scalar.value
            return (v >= 0x41 && v <= 0x5A)
                || (v >= 0x61 && v <= 0x7A)
                || (v >= 0x30 && v <= 0x39)
                || v == 0x5F
                || v == 0x2D
        }
        let cleaned = String(String.UnicodeScalarView(allowed).prefix(32))
        return cleaned.isEmpty ? "res_block" : cleaned
    }

    private static func safeProposalTitle(_ raw: String, fallback: String) -> String {
        var cleaned = SafeContentPolicy.stripHtmlAndScripts(raw)
            .replacingOccurrences(of: "<", with: "")
            .replacingOccurrences(of: ">", with: "")
            .replacingOccurrences(of: "\r", with: " ")
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        while let first = cleaned.first, first == "=" || first == "@" || first == "+" || first == "-" {
            cleaned.removeFirst()
            cleaned = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if cleaned.isEmpty {
            return fallback
        }
        if cleaned.count > 120 {
            return String(cleaned.prefix(120))
        }
        return cleaned
    }

    private static func buildMarkdownSummary(
        title: String,
        dataset: ParsedCsvDataset,
        primarySummary: ColumnDecimalSummary?,
        metrics: [String: String],
        groupTotals: [GroupCategoryTotal]
    ) -> String {
        var lines: [String] = []
        lines.append("### \(title)")
        if dataset.truncated {
            lines.append("- **Rows analyzed:** \(dataset.rows.count) of \(dataset.totalRowCount) (bounded at \(CsvDatasetParser.maxRows))")
        } else {
            lines.append("- **Rows analyzed:** \(dataset.rows.count)")
        }
        lines.append("- **Columns (\(dataset.headers.count)):** \(dataset.headers.map(sanitizeProposalPlainText).joined(separator: ", "))")

        if let summary = primarySummary {
            let unitPrefix = summary.currency.map { "\($0) " } ?? ""
            lines.append("- **\(sanitizeProposalPlainText(summary.columnName)) Sum:** \(unitPrefix)\(metrics["sum"] ?? "0")")
            if let meanStr = metrics["mean"] {
                lines.append("- **\(sanitizeProposalPlainText(summary.columnName)) Mean:** \(unitPrefix)\(meanStr)")
            }
            if let minStr = metrics["min"], let maxStr = metrics["max"] {
                lines.append("- **Range:** \(unitPrefix)\(minStr) to \(unitPrefix)\(maxStr) (\(summary.count) numeric, \(summary.nullCount) missing)")
            }
        }

        if !groupTotals.isEmpty {
            lines.append("")
            lines.append("#### Category Totals")
            for group in groupTotals.prefix(8) {
                let unitPrefix = group.currency.map { "\($0) " } ?? ""
                lines.append("- **\(sanitizeProposalPlainText(group.category))**: \(unitPrefix)\(group.formattedSum) (\(group.count) rows)")
            }
        }

        return lines.joined(separator: "\n")
    }
}
