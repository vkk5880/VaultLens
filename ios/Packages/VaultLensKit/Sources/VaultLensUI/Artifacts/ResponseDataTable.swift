import Foundation
import SwiftUI
import UIKit
import VaultLensContracts
import VaultLensPolicy
import VaultLensTools

public enum DataTableSortDirection: String, Sendable, Equatable, Hashable {
    case none
    case ascending
    case descending

    public func next() -> DataTableSortDirection {
        switch self {
        case .none:
            return .ascending
        case .ascending:
            return .descending
        case .descending:
            return .none
        }
    }

    public var symbolName: String {
        switch self {
        case .none:
            return "arrow.up.arrow.down"
        case .ascending:
            return "arrow.up"
        case .descending:
            return "arrow.down"
        }
    }
}

/// Sortable, searchable tabular data card backed by exact `Decimal` numeric comparison,
/// explicit `NULL` cell chips, pagination, workspace expansion, and formula-safe CSV export.
public struct ResponseDataTable: View {
    @Environment(\.colorScheme) private var colorScheme

    public let artifact: BoundRichArtifact
    public let observedSource: ObservedInferenceSource
    public let isInlinePreview: Bool
    public let isEmbeddedInWorkspace: Bool
    public let onExpandWorkspace: ((BoundRichArtifact) -> Void)?

    @State private var searchQuery: String = ""
    @State private var sortColumnIndex: Int?
    @State private var sortDirection: DataTableSortDirection = .none
    @State private var currentPage: Int = 0
    @State private var copyFeedback: String?

    public init(
        artifact: BoundRichArtifact,
        observedSource: ObservedInferenceSource = .onDevice,
        isInlinePreview: Bool = true,
        isEmbeddedInWorkspace: Bool = false,
        onExpandWorkspace: ((BoundRichArtifact) -> Void)? = nil
    ) {
        self.artifact = artifact
        self.observedSource = observedSource
        self.isInlinePreview = isInlinePreview
        self.isEmbeddedInWorkspace = isEmbeddedInWorkspace
        self.onExpandWorkspace = onExpandWorkspace
    }

    private var dataset: ParsedCsvDataset {
        artifact.resolvedDataset ?? ParsedCsvDataset(
            headers: [],
            columnTypes: [],
            rows: [],
            totalRowCount: 0,
            truncated: false
        )
    }

    private var inlinePreviewCap: Int {
        if case .dataTable(let b) = artifact.proposal {
            return max(1, min(b.inlinePreviewRowCount, RichProposalCaps.maxInlinePreviewRows))
        }
        return RichProposalCaps.maxInlinePreviewRows
    }

    private var pageSize: Int {
        if case .dataTable(let b) = artifact.proposal {
            return max(1, min(b.pageRowSize, RichProposalCaps.maxPageRows))
        }
        return 25
    }

    private var filteredIndexedRows: [(originalIndex: Int, cells: [String])] {
        let indexed: [(originalIndex: Int, cells: [String])] = dataset.rows.enumerated().map {
            (originalIndex: $0.offset, cells: $0.element)
        }
        let trimmed = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !trimmed.isEmpty else { return indexed }
        return indexed.filter { entry in
            entry.cells.contains { cell in
                if CsvDatasetParser.isMissingCell(cell) {
                    return "null".contains(trimmed)
                }
                return cell.lowercased().contains(trimmed)
            }
        }
    }

    private var sortedRows: [(originalIndex: Int, cells: [String])] {
        guard let colIdx = sortColumnIndex,
              sortDirection != .none,
              dataset.headers.indices.contains(colIdx) else {
            return filteredIndexedRows
        }
        let hint = colIdx < dataset.columnTypes.count ? dataset.columnTypes[colIdx] : .text
        let descending = (sortDirection == .descending)

        return filteredIndexedRows.sorted { lhs, rhs in
            let leftRaw = colIdx < lhs.cells.count ? lhs.cells[colIdx] : ""
            let rightRaw = colIdx < rhs.cells.count ? rhs.cells[colIdx] : ""
            let leftMissing = CsvDatasetParser.isMissingCell(leftRaw)
            let rightMissing = CsvDatasetParser.isMissingCell(rightRaw)

            if leftMissing && rightMissing { return lhs.originalIndex < rhs.originalIndex }
            if leftMissing { return false } // Always place NULL cells last
            if rightMissing { return true }

            let cmp = Self.compareCells(leftRaw, rightRaw, hint: hint)
            if cmp == .orderedSame {
                return lhs.originalIndex < rhs.originalIndex
            }
            return descending ? (cmp == .orderedDescending) : (cmp == .orderedAscending)
        }
    }

    private var totalPages: Int {
        max(1, (sortedRows.count + pageSize - 1) / pageSize)
    }

    private var clampedPage: Int {
        min(max(0, currentPage), totalPages - 1)
    }

    private var visibleRows: [(originalIndex: Int, cells: [String])] {
        if isInlinePreview && searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return Array(sortedRows.prefix(inlinePreviewCap))
        }
        let start = clampedPage * pageSize
        let end = min(sortedRows.count, start + pageSize)
        guard start < end else { return [] }
        return Array(sortedRows[start..<end])
    }

    private var formulaSafeExportCsv: String {
        CsvDatasetParser.exportToCsv(dataset)
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        VStack(alignment: .leading, spacing: 12) {
            headerBar(trust: trust)

            searchField(trust: trust)

            if !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "line.3.horizontal.decrease.circle.fill")
                        .foregroundStyle(trust.vaultAmber)
                    Text("Filtered view (\(filteredIndexedRows.count) of \(dataset.rows.count) rows) — dataset totals unchanged")
                        .font(.caption)
                        .foregroundStyle(trust.vaultAmber)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(trust.vaultAmberContainer)
                )
            }

            if dataset.headers.isEmpty {
                Text("No columns available in table.")
                    .font(.subheadline)
                    .foregroundStyle(trust.secondaryInk)
            } else {
                tableGrid(trust: trust)
            }

            paginationAndFooter(trust: trust)
        }
        .modifier(ConditionalArtifactCardModifier(enabled: !isEmbeddedInWorkspace))
    }

    // MARK: - Subviews

    @ViewBuilder
    private func headerBar(trust: TrustColors) -> some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                if !isEmbeddedInWorkspace {
                    Text(artifact.title)
                        .font(.headline)
                        .foregroundStyle(trust.primaryInk)
                }
                let reportedTotal = max(dataset.totalRowCount, dataset.rows.count)
                Text("\(reportedTotal) rows × \(dataset.headers.count) columns\(dataset.truncated ? " · Truncated" : "")")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(trust.secondaryInk)
            }

            Spacer(minLength: 6)

            if !dataset.headers.isEmpty {
                HStack(spacing: 6) {
                    ShareLink(
                        item: formulaSafeExportCsv,
                        subject: Text(artifact.title),
                        message: Text("Exported safely from VaultLens with formula neutralization")
                    ) {
                        Label("CSV", systemImage: "square.and.arrow.up")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)

                    Button {
                        UIPasteboard.general.string = formulaSafeExportCsv
                        copyFeedback = "Safe CSV copied"
                    } label: {
                        Image(systemName: "doc.on.doc")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityLabel("Copy neutralized CSV")
                }
            }
        }

        if let copyFeedback {
            Text(copyFeedback)
                .font(.caption2)
                .foregroundStyle(trust.safetyGreen)
        }
    }

    @ViewBuilder
    private func searchField(trust: TrustColors) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(trust.secondaryInk)
            TextField("Search rows or filter values…", text: $searchQuery)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.subheadline)
                .onChange(of: searchQuery) { _, _ in
                    currentPage = 0
                }
            if !searchQuery.isEmpty {
                Button {
                    searchQuery = ""
                    currentPage = 0
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .foregroundStyle(trust.secondaryInk)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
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
    private func tableGrid(trust: TrustColors) -> some View {
        ScrollView(.horizontal, showsIndicators: true) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 0) {
                    ForEach(Array(dataset.headers.enumerated()), id: \.offset) { colIdx, header in
                        let hint = colIdx < dataset.columnTypes.count ? dataset.columnTypes[colIdx] : .text
                        let activeDir: DataTableSortDirection = (sortColumnIndex == colIdx) ? sortDirection : .none

                        Button {
                            let next = activeDir.next()
                            if next == .none {
                                sortColumnIndex = nil
                                sortDirection = .none
                            } else {
                                sortColumnIndex = colIdx
                                sortDirection = next
                            }
                            currentPage = 0
                        } label: {
                            HStack(spacing: 6) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(header)
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(trust.primaryInk)
                                        .lineLimit(1)
                                    Text(Self.typeBadge(for: hint))
                                        .font(.system(size: 10, weight: .medium, design: .monospaced))
                                        .foregroundStyle(trust.secondaryInk)
                                }
                                Spacer(minLength: 4)
                                Image(systemName: activeDir.symbolName)
                                    .font(.caption2.weight(.bold))
                                    .foregroundStyle(activeDir == .none ? trust.secondaryInk.opacity(0.6) : trust.safetyGreen)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                            .frame(width: 138, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .background(trust.surfaceElevated)

                Divider().overlay(trust.outlineSubtle)

                if visibleRows.isEmpty {
                    Text(searchQuery.isEmpty ? "No rows in dataset." : "No rows match filter.")
                        .font(.subheadline)
                        .foregroundStyle(trust.secondaryInk)
                        .padding(14)
                } else {
                    ForEach(Array(visibleRows.enumerated()), id: \.element.originalIndex) { vIdx, row in
                        if vIdx > 0 {
                            Divider().overlay(trust.outlineSubtle.opacity(0.6))
                        }
                        HStack(spacing: 0) {
                            ForEach(0..<dataset.headers.count, id: \.self) { colIdx in
                                let hint = colIdx < dataset.columnTypes.count ? dataset.columnTypes[colIdx] : .text
                                let rawVal = colIdx < row.cells.count ? row.cells[colIdx] : ""
                                let isMissing = CsvDatasetParser.isMissingCell(rawVal)
                                let isNumeric = (hint == .money || hint == .decimal || hint == .integer)

                                Group {
                                    if isMissing {
                                        Text("NULL")
                                            .font(.caption2.monospaced().weight(.semibold))
                                            .foregroundStyle(trust.secondaryInk)
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 2)
                                            .background(
                                                RoundedRectangle(cornerRadius: 5, style: .continuous)
                                                    .fill(trust.surfaceElevated)
                                            )
                                    } else {
                                        Text(rawVal)
                                            .font(isNumeric ? .caption.monospacedDigit() : .caption)
                                            .foregroundStyle(trust.primaryInk)
                                            .lineLimit(2)
                                    }
                                }
                                .padding(.horizontal, 10)
                                .padding(.vertical, 8)
                                .frame(width: 138, alignment: isNumeric ? .trailing : .leading)
                            }
                        }
                        .background(vIdx.isMultiple(of: 2) ? trust.surfaceCard : trust.surfaceElevated.opacity(0.45))
                    }
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(trust.outlineSubtle, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func paginationAndFooter(trust: TrustColors) -> some View {
        HStack(spacing: 8) {
            TrustBadgePill(
                label: observedSource.badgeLabel,
                systemImage: observedSource.badgeSystemImage,
                tone: observedSource.badgeTone
            )

            if !isInlinePreview && totalPages > 1 {
                HStack(spacing: 6) {
                    Button {
                        if clampedPage > 0 { currentPage = clampedPage - 1 }
                    } label: {
                        Image(systemName: "chevron.left")
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.mini)
                    .disabled(clampedPage == 0)

                    Text("Page \(clampedPage + 1)/\(totalPages)")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(trust.secondaryInk)

                    Button {
                        if clampedPage < totalPages - 1 { currentPage = clampedPage + 1 }
                    } label: {
                        Image(systemName: "chevron.right")
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.mini)
                    .disabled(clampedPage >= totalPages - 1)
                }
            }

            Spacer(minLength: 4)

            if !isEmbeddedInWorkspace, let onExpandWorkspace {
                Button {
                    onExpandWorkspace(artifact)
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

    // MARK: - Helpers

    internal static func typeBadge(for hint: TableColumnTypeHint) -> String {
        switch hint {
        case .money:
            return "$ MONEY"
        case .decimal:
            return "# DECIMAL"
        case .integer:
            return "# INT"
        case .dateOnly:
            return "DATE"
        case .boolean:
            return "BOOL"
        case .text:
            return "Aa TEXT"
        }
    }

    internal static func compareCells(
        _ lhs: String,
        _ rhs: String,
        hint: TableColumnTypeHint
    ) -> ComparisonResult {
        switch hint {
        case .money, .decimal, .integer:
            let lDec = CsvDatasetParser.parseDecimalCell(lhs)
            let rDec = CsvDatasetParser.parseDecimalCell(rhs)
            if let lDec, let rDec {
                if lDec < rDec { return .orderedAscending }
                if lDec > rDec { return .orderedDescending }
                return .orderedSame
            }
            return lhs.localizedStandardCompare(rhs)

        case .dateOnly:
            return lhs.compare(rhs)

        case .boolean:
            let lb = lhs.lowercased() == "true"
            let rb = rhs.lowercased() == "true"
            if lb == rb { return .orderedSame }
            return lb ? .orderedDescending : .orderedAscending

        case .text:
            return lhs.localizedCaseInsensitiveCompare(rhs)
        }
    }
}
