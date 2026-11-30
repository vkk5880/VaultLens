import Foundation
import SwiftUI
import UIKit
import VaultLensContracts
import VaultLensPolicy
import VaultLensTools

public struct SheetCellCoordinate: Sendable, Equatable, Hashable {
    public let row: Int
    public let column: Int

    public init(row: Int, column: Int) {
        self.row = max(0, row)
        self.column = max(0, column)
    }

    public var addressLabel: String {
        "\(SheetResultExplorer.columnLetters(for: column))\(row + 1)"
    }
}

public struct SheetCellSelectionRange: Sendable, Equatable, Hashable {
    public let anchor: SheetCellCoordinate
    public let focus: SheetCellCoordinate

    public init(anchor: SheetCellCoordinate, focus: SheetCellCoordinate? = nil) {
        self.anchor = anchor
        self.focus = focus ?? anchor
    }

    public var rowRange: ClosedRange<Int> {
        min(anchor.row, focus.row)...max(anchor.row, focus.row)
    }

    public var columnRange: ClosedRange<Int> {
        min(anchor.column, focus.column)...max(anchor.column, focus.column)
    }

    public var isSingleCell: Bool {
        anchor == focus
    }

    public func contains(row: Int, column: Int) -> Bool {
        rowRange.contains(row) && columnRange.contains(column)
    }

    public var rangeLabel: String {
        let topLeft = SheetCellCoordinate(row: rowRange.lowerBound, column: columnRange.lowerBound)
        let bottomRight = SheetCellCoordinate(row: rowRange.upperBound, column: columnRange.upperBound)
        return topLeft == bottomRight
            ? topLeft.addressLabel
            : "\(topLeft.addressLabel):\(bottomRight.addressLabel)"
    }
}

/// Interactive 2D spreadsheet explorer featuring sticky row numbers, `A..Z` column letters,
/// tap & drag cell range selection, live exact `Decimal` quick-stats (`Sum`, `Avg`, `Min`, `Max`, `Count`
/// via `DeterministicAnalyticsEngine.computeRangeQuickStats`), and formula-neutralized CSV export.
public struct SheetResultExplorer: View {
    @Environment(\.colorScheme) private var colorScheme

    public let dataset: ParsedCsvDataset
    public let title: String
    public let subtitle: String?
    public let isInlinePreview: Bool
    public let isEmbeddedInWorkspace: Bool
    public let onExpandWorkspace: (() -> Void)?

    @State private var selection: SheetCellSelectionRange?
    @State private var extendRangeOnTap: Bool = false
    @State private var currentPage: Int = 0
    @State private var copyBanner: String?

    private let cellWidth: CGFloat = 116
    private let cellHeight: CGFloat = 38
    private let rowGutterWidth: CGFloat = 46

    public init(
        dataset: ParsedCsvDataset,
        title: String = "Sheet Explorer",
        subtitle: String? = nil,
        isInlinePreview: Bool = false,
        isEmbeddedInWorkspace: Bool = false,
        onExpandWorkspace: (() -> Void)? = nil
    ) {
        self.dataset = dataset
        self.title = title
        self.subtitle = subtitle
        self.isInlinePreview = isInlinePreview
        self.isEmbeddedInWorkspace = isEmbeddedInWorkspace
        self.onExpandWorkspace = onExpandWorkspace
    }

    public init(
        artifact: BoundRichArtifact,
        isInlinePreview: Bool = false,
        isEmbeddedInWorkspace: Bool = false,
        onExpandWorkspace: ((BoundRichArtifact) -> Void)? = nil
    ) {
        self.dataset = artifact.resolvedDataset ?? ParsedCsvDataset(
            headers: [],
            columnTypes: [],
            rows: [],
            totalRowCount: 0,
            truncated: false
        )
        self.title = artifact.title
        self.subtitle = artifact.caption
        self.isInlinePreview = isInlinePreview
        self.isEmbeddedInWorkspace = isEmbeddedInWorkspace
        self.onExpandWorkspace = onExpandWorkspace.map { cb in { cb(artifact) } }
    }

    private var pageSize: Int {
        isInlinePreview ? RichProposalCaps.maxInlinePreviewRows : RichProposalCaps.maxPageRows
    }

    private var visibleColumnCount: Int {
        if isInlinePreview {
            return min(dataset.headers.count, RichProposalCaps.maxInlineSheetCols)
        }
        return min(dataset.headers.count, RichProposalCaps.maxTableColumns)
    }

    private var totalPages: Int {
        max(1, (dataset.rows.count + pageSize - 1) / pageSize)
    }

    private var safePage: Int {
        min(max(0, currentPage), totalPages - 1)
    }

    private var pageRowOffset: Int {
        isInlinePreview ? 0 : safePage * pageSize
    }

    private var visibleRows: [[String]] {
        guard !dataset.rows.isEmpty else { return [] }
        if isInlinePreview {
            return Array(dataset.rows.prefix(RichProposalCaps.maxInlinePreviewRows))
        }
        let start = pageRowOffset
        let end = min(dataset.rows.count, start + pageSize)
        guard start < end else { return [] }
        return Array(dataset.rows[start..<end])
    }

    private var quickStats: RangeQuickStats {
        if let selection {
            return DeterministicAnalyticsEngine.computeRangeQuickStats(
                dataset: dataset,
                rowRange: selection.rowRange,
                columnRange: selection.columnRange
            )
        }
        return DeterministicAnalyticsEngine.computeRangeQuickStats(dataset: dataset)
    }

    private var safeExportCsv: String {
        if let selection {
            return exportSelectionSafeCsv(selection)
        }
        return CsvDatasetParser.exportToCsv(dataset)
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        VStack(alignment: .leading, spacing: 10) {
            toolbarSection(trust: trust)

            formulaInspectorBar(trust: trust)

            if dataset.headers.isEmpty {
                Text("No spreadsheet columns available.")
                    .font(.subheadline)
                    .foregroundStyle(trust.secondaryInk)
                    .padding(.vertical, 12)
            } else {
                spreadsheetGrid(trust: trust)
            }

            quickStatsBar(trust: trust)

            bottomControls(trust: trust)
        }
        .modifier(ConditionalArtifactCardModifier(enabled: !isEmbeddedInWorkspace))
    }

    // MARK: - Sections

    @ViewBuilder
    private func toolbarSection(trust: TrustColors) -> some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 3) {
                if !isEmbeddedInWorkspace {
                    Text(title)
                        .font(.headline)
                        .foregroundStyle(trust.primaryInk)
                }
                Text(subtitle ?? "\(dataset.totalRowCount) rows × \(dataset.headers.count) cols · Exact Decimal Engine")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            }

            Spacer(minLength: 6)

            HStack(spacing: 6) {
                Button {
                    extendRangeOnTap.toggle()
                } label: {
                    Label(extendRangeOnTap ? "Range ON" : "Range", systemImage: "selection.pin.in.out")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .tint(extendRangeOnTap ? trust.safetyGreen : trust.secondaryInk)
                .controlSize(.small)

                if !dataset.headers.isEmpty {
                    ShareLink(
                        item: safeExportCsv,
                        subject: Text(title),
                        message: Text("Formula-neutralized CSV export from VaultLens")
                    ) {
                        Label("Export", systemImage: "square.and.arrow.up")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                    Button {
                        UIPasteboard.general.string = safeExportCsv
                        copyBanner = selection != nil
                            ? "Copied \(selection?.rangeLabel ?? "") safely"
                            : "Copied full sheet safely"
                    } label: {
                        Image(systemName: "doc.on.doc")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityLabel("Copy neutralized CSV cells")
                }
            }
        }

        if let copyBanner {
            Text(copyBanner)
                .font(.caption2)
                .foregroundStyle(trust.safetyGreen)
        }
    }

    @ViewBuilder
    private func formulaInspectorBar(trust: TrustColors) -> some View {
        HStack(spacing: 8) {
            let activeAddress = selection?.rangeLabel ?? "All Cells"
            Text(activeAddress)
                .font(.caption.monospaced().weight(.bold))
                .foregroundStyle(trust.safetyGreen)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .background(
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(trust.safetyGreenContainer)
                )

            let rawPreview: String = {
                guard let sel = selection else {
                    return "Tap a cell or drag across cells to inspect exact Decimal stats"
                }
                let r = sel.focus.row
                let c = sel.focus.column
                guard r < dataset.rows.count, c < dataset.rows[r].count else { return "" }
                let val = dataset.rows[r][c]
                return CsvDatasetParser.isMissingCell(val) ? "NULL (empty)" : SafeContentPolicy.neutralizeCsvCell(val)
            }()

            Text(rawPreview)
                .font(.caption.monospaced())
                .foregroundStyle(trust.primaryInk)
                .lineLimit(1)

            Spacer(minLength: 4)

            if selection != nil {
                Button("Clear") {
                    selection = nil
                    extendRangeOnTap = false
                }
                .font(.caption.weight(.semibold))
                .buttonStyle(.plain)
                .foregroundStyle(trust.cloudBlue)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(trust.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(trust.outlineSubtle, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func spreadsheetGrid(trust: TrustColors) -> some View {
        let maxGridHeight: CGFloat = isInlinePreview ? 260 : (isEmbeddedInWorkspace ? 420 : 320)

        ScrollView([.vertical], showsIndicators: true) {
            HStack(alignment: .top, spacing: 0) {
                // Sticky left row-number gutter
                VStack(spacing: 0) {
                    Text("#")
                        .font(.caption2.monospaced().weight(.bold))
                        .foregroundStyle(trust.secondaryInk)
                        .frame(width: rowGutterWidth, height: 44)
                        .background(trust.surfaceGrouped)
                        .overlay(Rectangle().stroke(trust.outlineSubtle, lineWidth: 0.5))

                    ForEach(0..<visibleRows.count, id: \.self) { localRowIdx in
                        let absoluteRow = pageRowOffset + localRowIdx
                        let rowSelected = selection?.rowRange.contains(absoluteRow) == true
                        Button {
                            guard visibleColumnCount > 0 else { return }
                            selection = SheetCellSelectionRange(
                                anchor: SheetCellCoordinate(row: absoluteRow, column: 0),
                                focus: SheetCellCoordinate(row: absoluteRow, column: visibleColumnCount - 1)
                            )
                        } label: {
                            Text("\(absoluteRow + 1)")
                                .font(.caption2.monospacedDigit().weight(rowSelected ? .bold : .regular))
                                .foregroundStyle(rowSelected ? trust.safetyGreen : trust.secondaryInk)
                                .frame(width: rowGutterWidth, height: cellHeight)
                                .background(rowSelected ? trust.safetyGreenContainer : trust.surfaceElevated)
                                .overlay(Rectangle().stroke(trust.outlineSubtle, lineWidth: 0.5))
                        }
                        .buttonStyle(.plain)
                    }
                }

                // Horizontally scrollable columns with drag-range gesture
                ScrollView(.horizontal, showsIndicators: true) {
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: 0) {
                            ForEach(0..<visibleColumnCount, id: \.self) { colIdx in
                                let header = dataset.headers[colIdx]
                                let hint = colIdx < dataset.columnTypes.count ? dataset.columnTypes[colIdx] : .text
                                let colSelected = selection?.columnRange.contains(colIdx) == true

                                Button {
                                    guard !visibleRows.isEmpty else { return }
                                    selection = SheetCellSelectionRange(
                                        anchor: SheetCellCoordinate(row: pageRowOffset, column: colIdx),
                                        focus: SheetCellCoordinate(row: pageRowOffset + visibleRows.count - 1, column: colIdx)
                                    )
                                } label: {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("\(Self.columnLetters(for: colIdx)) · \(header)")
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(colSelected ? trust.safetyGreen : trust.primaryInk)
                                            .lineLimit(1)
                                        Text(ResponseDataTable.typeBadge(for: hint))
                                            .font(.system(size: 9, weight: .medium, design: .monospaced))
                                            .foregroundStyle(trust.secondaryInk)
                                    }
                                    .padding(.horizontal, 8)
                                    .frame(width: cellWidth, height: 44, alignment: .leading)
                                    .background(colSelected ? trust.safetyGreenContainer : trust.surfaceGrouped)
                                    .overlay(Rectangle().stroke(trust.outlineSubtle, lineWidth: 0.5))
                                }
                                .buttonStyle(.plain)
                            }
                        }

                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(0..<visibleRows.count, id: \.self) { localRowIdx in
                                let absoluteRow = pageRowOffset + localRowIdx
                                let row = visibleRows[localRowIdx]

                                HStack(spacing: 0) {
                                    ForEach(0..<visibleColumnCount, id: \.self) { colIdx in
                                        let hint = colIdx < dataset.columnTypes.count ? dataset.columnTypes[colIdx] : .text
                                        let raw = colIdx < row.count ? row[colIdx] : ""
                                        let isNull = CsvDatasetParser.isMissingCell(raw)
                                        let isNumeric = (hint == .money || hint == .decimal || hint == .integer)
                                        let inRange = selection?.contains(row: absoluteRow, column: colIdx) == true
                                        let isAnchor = selection?.anchor == SheetCellCoordinate(row: absoluteRow, column: colIdx)

                                        Button {
                                            handleCellTap(row: absoluteRow, column: colIdx)
                                        } label: {
                                            Group {
                                                if isNull {
                                                    Text("NULL")
                                                        .font(.system(size: 10, weight: .semibold, design: .monospaced))
                                                        .foregroundStyle(trust.secondaryInk)
                                                } else {
                                                    Text(raw)
                                                        .font(isNumeric ? .caption.monospacedDigit() : .caption)
                                                        .foregroundStyle(trust.primaryInk)
                                                        .lineLimit(1)
                                                }
                                            }
                                            .padding(.horizontal, 8)
                                            .frame(
                                                width: cellWidth,
                                                height: cellHeight,
                                                alignment: isNumeric ? .trailing : .leading
                                            )
                                            .background(
                                                inRange
                                                    ? trust.safetyGreenContainer
                                                    : (localRowIdx.isMultiple(of: 2) ? trust.surfaceCard : trust.surfaceElevated.opacity(0.4))
                                            )
                                            .overlay(
                                                Rectangle().stroke(
                                                    inRange ? trust.safetyGreen : trust.outlineSubtle,
                                                    lineWidth: isAnchor ? 1.6 : (inRange ? 1.0 : 0.5)
                                                )
                                            )
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                            }
                        }
                        .gesture(
                            DragGesture(minimumDistance: 12)
                                .onChanged { drag in
                                    updateDragSelection(start: drag.startLocation, current: drag.location)
                                }
                        )
                    }
                }
            }
        }
        .frame(maxHeight: maxGridHeight)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(trust.outlineSubtle, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func quickStatsBar(trust: TrustColors) -> some View {
        let stats = quickStats
        let currencyPrefix = stats.currency.flatMap { $0 == "MIXED" ? nil : "\($0) " } ?? ""

        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 12) {
                statPill(label: "Count", value: "\(stats.cellCount) (\(stats.numericCount) #)", trust: trust)

                if stats.currency == "MIXED" {
                    Text("Mixed currencies — Sum/Avg omitted")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trust.vaultAmber)
                } else {
                    statPill(label: "Sum", value: stats.numericCount > 0 ? "\(currencyPrefix)\(stats.sum)" : "—", trust: trust)
                    statPill(label: "Avg", value: stats.numericCount > 0 ? "\(currencyPrefix)\(stats.average)" : "—", trust: trust)
                    statPill(label: "Min", value: stats.numericCount > 0 ? "\(currencyPrefix)\(stats.min)" : "—", trust: trust)
                    statPill(label: "Max", value: stats.numericCount > 0 ? "\(currencyPrefix)\(stats.max)" : "—", trust: trust)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(trust.safetyGreenContainer.opacity(trust.isDark ? 0.55 : 0.75))
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(trust.safetyGreenBorder, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func statPill(label: String, value: String, trust: TrustColors) -> some View {
        HStack(spacing: 4) {
            Text("\(label):")
                .font(.caption.weight(.medium))
                .foregroundStyle(trust.secondaryInk)
            Text(value)
                .font(.caption.monospacedDigit().weight(.bold))
                .foregroundStyle(trust.primaryInk)
        }
    }

    @ViewBuilder
    private func bottomControls(trust: TrustColors) -> some View {
        HStack {
            if !isInlinePreview && totalPages > 1 {
                HStack(spacing: 8) {
                    Button("Prev") {
                        if safePage > 0 {
                            currentPage = safePage - 1
                            selection = nil
                        }
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(safePage == 0)

                    Text("Page \(safePage + 1) of \(totalPages)")
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(trust.secondaryInk)

                    Button("Next") {
                        if safePage < totalPages - 1 {
                            currentPage = safePage + 1
                            selection = nil
                        }
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(safePage >= totalPages - 1)
                }
            }

            Spacer()

            if !isEmbeddedInWorkspace, let onExpandWorkspace {
                Button {
                    onExpandWorkspace()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                        Text("Expand in Workspace")
                    }
                    .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .tint(trust.safetyGreen)
            }
        }
    }

    // MARK: - Selection & Export Helpers

    private func handleCellTap(row: Int, column: Int) {
        let tapped = SheetCellCoordinate(row: row, column: column)
        if extendRangeOnTap, let existing = selection {
            selection = SheetCellSelectionRange(anchor: existing.anchor, focus: tapped)
        } else {
            selection = SheetCellSelectionRange(anchor: tapped, focus: tapped)
        }
    }

    private func updateDragSelection(start: CGPoint, current: CGPoint) {
        guard !visibleRows.isEmpty, visibleColumnCount > 0 else { return }
        let startCol = min(visibleColumnCount - 1, max(0, Int(start.x / cellWidth)))
        let startLocalRow = min(visibleRows.count - 1, max(0, Int(start.y / cellHeight)))
        let endCol = min(visibleColumnCount - 1, max(0, Int(current.x / cellWidth)))
        let endLocalRow = min(visibleRows.count - 1, max(0, Int(current.y / cellHeight)))

        selection = SheetCellSelectionRange(
            anchor: SheetCellCoordinate(row: pageRowOffset + startLocalRow, column: startCol),
            focus: SheetCellCoordinate(row: pageRowOffset + endLocalRow, column: endCol)
        )
    }

    private func exportSelectionSafeCsv(_ range: SheetCellSelectionRange) -> String {
        guard !dataset.headers.isEmpty, !dataset.rows.isEmpty else { return "" }
        let cLower = max(0, range.columnRange.lowerBound)
        let cUpper = min(dataset.headers.count - 1, range.columnRange.upperBound)
        let rLower = max(0, range.rowRange.lowerBound)
        let rUpper = min(dataset.rows.count - 1, range.rowRange.upperBound)
        guard cLower <= cUpper, rLower <= rUpper else { return "" }

        var lines: [String] = []
        let headerFields = (cLower...cUpper).map { dataset.headers[$0] }
        lines.append(SafeContentPolicy.encodeCsvRow(headerFields))
        for r in rLower...rUpper {
            let row = dataset.rows[r]
            let fields = (cLower...cUpper).map { c in
                c < row.count ? SafeContentPolicy.neutralizeCsvCell(row[c]) : ""
            }
            lines.append(SafeContentPolicy.encodeCsvRow(fields))
        }
        return lines.joined(separator: "\n")
    }

    /// Converts a 0-based column index into Excel-style column letters (`A`..`Z`, `AA`..`ZZ`).
    public static func columnLetters(for index: Int) -> String {
        var n = max(0, index)
        var chars: [Character] = []
        while n >= 0 {
            let rem = n % 26
            if let scalar = UnicodeScalar(65 + rem) {
                chars.append(Character(scalar))
            }
            n = (n / 26) - 1
        }
        return String(chars.reversed())
    }
}
