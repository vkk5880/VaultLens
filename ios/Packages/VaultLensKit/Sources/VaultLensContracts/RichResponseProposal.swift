import Foundation

public enum RichProposalCaps {
    public static let supportedSchemaVersion = 1
    public static let maxProposalJsonBytes = 16 * 1024
    public static let maxBlocksPerTurn = 12
    public static let maxInlinePreviewRows = 8
    public static let maxInlineSheetCols = 6
    public static let maxChartSeries = 4
    public static let maxChartPoints = 50
    public static let maxPageRows = 100
    public static let maxTableColumns = 64
    public static let maxKpiTiles = 6
    public static let maxDiagramNodes = 24
    public static let maxDiagramEdges = 48
    public static let maxDiagramLabelChars = 80
    public static let maxComparisonRows = 8
    public static let maxIdChars = 64
    public static let maxTitleLabelChars = 256
    public static let maxCaptionChars = 1024
}

public enum ProposalGroundingMode: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case exactBigDecimal = "EXACT_BIG_DECIMAL"
    case illustrative = "ILLUSTRATIVE"
}

public enum ChartGeometryKind: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case horizontalBar = "HORIZONTAL_BAR"
    case verticalBar = "VERTICAL_BAR"
    case groupedBar = "GROUPED_BAR"
    case line = "LINE"
    case areaTrend = "AREA_TREND"
    case scatter = "SCATTER"
    case validatedDonut = "VALIDATED_DONUT"
}

public enum TableColumnTypeHint: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case text = "TEXT"
    case integer = "INTEGER"
    case decimal = "DECIMAL"
    case money = "MONEY"
    case dateOnly = "DATE_ONLY"
    case boolean = "BOOLEAN"
}

public enum DiagramKind: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case flowchart = "FLOWCHART"
    case sequence = "SEQUENCE"
    case hierarchy = "HIERARCHY"
    case comparison = "COMPARISON"
}

public struct KpiTileProposal: Codable, Sendable, Equatable, Hashable {
    public let label: String
    public let metricKey: String?
    public let illustrativeValue: String?
    public let unitOrCurrency: String?
    public let deltaLabel: String?

    public init(
        label: String,
        metricKey: String? = nil,
        illustrativeValue: String? = nil,
        unitOrCurrency: String? = nil,
        deltaLabel: String? = nil
    ) {
        self.label = label
        self.metricKey = metricKey
        self.illustrativeValue = illustrativeValue
        self.unitOrCurrency = unitOrCurrency
        self.deltaLabel = deltaLabel
    }
}

public struct ChartPointProposal: Codable, Sendable, Equatable, Hashable {
    public let label: String
    public let illustrativeValue: String
    public let secondaryIllustrativeValue: String?

    public init(
        label: String,
        illustrativeValue: String,
        secondaryIllustrativeValue: String? = nil
    ) {
        self.label = label
        self.illustrativeValue = illustrativeValue
        self.secondaryIllustrativeValue = secondaryIllustrativeValue
    }
}

public struct ChartSeriesProposal: Codable, Sendable, Equatable, Hashable {
    public let seriesName: String
    public let unitOrCurrency: String?
    public let points: [ChartPointProposal]

    public init(
        seriesName: String,
        unitOrCurrency: String? = nil,
        points: [ChartPointProposal] = []
    ) {
        self.seriesName = seriesName
        self.unitOrCurrency = unitOrCurrency
        self.points = points
    }
}

public struct TableColumnProposal: Codable, Sendable, Equatable, Hashable {
    public let name: String
    public let typeHint: TableColumnTypeHint

    public init(name: String, typeHint: TableColumnTypeHint = .text) {
        self.name = name
        self.typeHint = typeHint
    }
}

public struct DiagramNodeProposal: Codable, Sendable, Equatable, Hashable {
    public let nodeId: String
    public let label: String
    public let statusTag: String?

    public init(nodeId: String, label: String, statusTag: String? = nil) {
        self.nodeId = nodeId
        self.label = label
        self.statusTag = statusTag
    }
}

public struct DiagramEdgeProposal: Codable, Sendable, Equatable, Hashable {
    public let fromNodeId: String
    public let toNodeId: String
    public let label: String?
    public let directed: Bool

    public init(fromNodeId: String, toNodeId: String, label: String? = nil, directed: Bool = true) {
        self.fromNodeId = fromNodeId
        self.toNodeId = toNodeId
        self.label = label
        self.directed = directed
    }
}

public struct ComparisonRowProposal: Codable, Sendable, Equatable, Hashable {
    public let criterion: String
    public let leftValue: String
    public let rightValue: String

    public init(criterion: String, leftValue: String, rightValue: String) {
        self.criterion = criterion
        self.leftValue = leftValue
        self.rightValue = rightValue
    }
}

public enum RichResponseProposal: Codable, Sendable, Equatable, Hashable {
    case kpiMetrics(KpiMetricsProposal)
    case chart(ChartProposal)
    case dataTable(DataTableProposal)
    case sheetView(SheetViewProposal)
    case diagram(DiagramProposal)
    case comparisonCallout(ComparisonCalloutProposal)
    case sourcePreview(SourcePreviewProposal)

    public struct KpiMetricsProposal: Codable, Sendable, Equatable, Hashable {
        public let blockId: String
        public let title: String
        public let caption: String?
        public let groundingMode: ProposalGroundingMode
        public let evidenceHandle: String?
        public let resultHandle: String?
        public let tiles: [KpiTileProposal]

        public init(
            blockId: String,
            title: String,
            caption: String? = nil,
            groundingMode: ProposalGroundingMode = .exactBigDecimal,
            evidenceHandle: String? = nil,
            resultHandle: String? = nil,
            tiles: [KpiTileProposal] = []
        ) {
            self.blockId = blockId
            self.title = title
            self.caption = caption
            self.groundingMode = groundingMode
            self.evidenceHandle = evidenceHandle
            self.resultHandle = resultHandle
            self.tiles = tiles
        }
    }

    public struct ChartProposal: Codable, Sendable, Equatable, Hashable {
        public let blockId: String
        public let title: String
        public let caption: String?
        public let geometry: ChartGeometryKind
        public let groundingMode: ProposalGroundingMode
        public let evidenceHandle: String?
        public let resultHandle: String?
        public let xAxisLabel: String?
        public let yAxisLabel: String?
        public let series: [ChartSeriesProposal]

        public init(
            blockId: String,
            title: String,
            caption: String? = nil,
            geometry: ChartGeometryKind = .horizontalBar,
            groundingMode: ProposalGroundingMode = .exactBigDecimal,
            evidenceHandle: String? = nil,
            resultHandle: String? = nil,
            xAxisLabel: String? = nil,
            yAxisLabel: String? = nil,
            series: [ChartSeriesProposal] = []
        ) {
            self.blockId = blockId
            self.title = title
            self.caption = caption
            self.geometry = geometry
            self.groundingMode = groundingMode
            self.evidenceHandle = evidenceHandle
            self.resultHandle = resultHandle
            self.xAxisLabel = xAxisLabel
            self.yAxisLabel = yAxisLabel
            self.series = series
        }
    }

    public struct DataTableProposal: Codable, Sendable, Equatable, Hashable {
        public let blockId: String
        public let title: String
        public let caption: String?
        public let groundingMode: ProposalGroundingMode
        public let evidenceHandle: String?
        public let resultHandle: String?
        public let inlinePreviewRowCount: Int
        public let pageRowSize: Int
        public let columns: [TableColumnProposal]
        public let illustrativeRows: [[String?]]

        public init(
            blockId: String,
            title: String,
            caption: String? = nil,
            groundingMode: ProposalGroundingMode = .exactBigDecimal,
            evidenceHandle: String? = nil,
            resultHandle: String? = nil,
            inlinePreviewRowCount: Int = RichProposalCaps.maxInlinePreviewRows,
            pageRowSize: Int = RichProposalCaps.maxPageRows,
            columns: [TableColumnProposal] = [],
            illustrativeRows: [[String?]] = []
        ) {
            self.blockId = blockId
            self.title = title
            self.caption = caption
            self.groundingMode = groundingMode
            self.evidenceHandle = evidenceHandle
            self.resultHandle = resultHandle
            self.inlinePreviewRowCount = inlinePreviewRowCount
            self.pageRowSize = pageRowSize
            self.columns = columns
            self.illustrativeRows = illustrativeRows
        }
    }

    public struct SheetViewProposal: Codable, Sendable, Equatable, Hashable {
        public let blockId: String
        public let title: String
        public let caption: String?
        public let groundingMode: ProposalGroundingMode
        public let evidenceHandle: String?
        public let resultHandle: String?
        public let sheetName: String?
        public let inlinePreviewRowCount: Int
        public let inlineVisibleColumnCount: Int
        public let pageRowSize: Int
        public let columns: [String]
        public let illustrativeRows: [[String?]]

        public init(
            blockId: String,
            title: String,
            caption: String? = nil,
            groundingMode: ProposalGroundingMode = .exactBigDecimal,
            evidenceHandle: String? = nil,
            resultHandle: String? = nil,
            sheetName: String? = nil,
            inlinePreviewRowCount: Int = RichProposalCaps.maxInlinePreviewRows,
            inlineVisibleColumnCount: Int = RichProposalCaps.maxInlineSheetCols,
            pageRowSize: Int = RichProposalCaps.maxPageRows,
            columns: [String] = [],
            illustrativeRows: [[String?]] = []
        ) {
            self.blockId = blockId
            self.title = title
            self.caption = caption
            self.groundingMode = groundingMode
            self.evidenceHandle = evidenceHandle
            self.resultHandle = resultHandle
            self.sheetName = sheetName
            self.inlinePreviewRowCount = inlinePreviewRowCount
            self.inlineVisibleColumnCount = inlineVisibleColumnCount
            self.pageRowSize = pageRowSize
            self.columns = columns
            self.illustrativeRows = illustrativeRows
        }
    }

    public struct DiagramProposal: Codable, Sendable, Equatable, Hashable {
        public let blockId: String
        public let title: String
        public let caption: String?
        public let diagramKind: DiagramKind
        public let groundingMode: ProposalGroundingMode
        public let evidenceHandle: String?
        public let nodes: [DiagramNodeProposal]
        public let edges: [DiagramEdgeProposal]

        public init(
            blockId: String,
            title: String,
            caption: String? = nil,
            diagramKind: DiagramKind = .flowchart,
            groundingMode: ProposalGroundingMode = .illustrative,
            evidenceHandle: String? = nil,
            nodes: [DiagramNodeProposal] = [],
            edges: [DiagramEdgeProposal] = []
        ) {
            self.blockId = blockId
            self.title = title
            self.caption = caption
            self.diagramKind = diagramKind
            self.groundingMode = groundingMode
            self.evidenceHandle = evidenceHandle
            self.nodes = nodes
            self.edges = edges
        }
    }

    public struct ComparisonCalloutProposal: Codable, Sendable, Equatable, Hashable {
        public let blockId: String
        public let title: String
        public let caption: String?
        public let leftHeader: String
        public let rightHeader: String
        public let groundingMode: ProposalGroundingMode
        public let evidenceHandle: String?
        public let rows: [ComparisonRowProposal]

        public init(
            blockId: String,
            title: String,
            caption: String? = nil,
            leftHeader: String,
            rightHeader: String,
            groundingMode: ProposalGroundingMode = .illustrative,
            evidenceHandle: String? = nil,
            rows: [ComparisonRowProposal] = []
        ) {
            self.blockId = blockId
            self.title = title
            self.caption = caption
            self.leftHeader = leftHeader
            self.rightHeader = rightHeader
            self.groundingMode = groundingMode
            self.evidenceHandle = evidenceHandle
            self.rows = rows
        }
    }

    public struct SourcePreviewProposal: Codable, Sendable, Equatable, Hashable {
        public let blockId: String
        public let title: String
        public let caption: String?
        public let evidenceHandle: String
        public let page: Int?
        public let highlightOffsets: Utf16Offsets?

        public init(
            blockId: String,
            title: String,
            caption: String? = nil,
            evidenceHandle: String,
            page: Int? = nil,
            highlightOffsets: Utf16Offsets? = nil
        ) {
            self.blockId = blockId
            self.title = title
            self.caption = caption
            self.evidenceHandle = evidenceHandle
            self.page = page
            self.highlightOffsets = highlightOffsets
        }
    }

    private enum DiscriminatorKey: String, CodingKey {
        case kind
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: DiscriminatorKey.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "KPI_METRICS":
            self = .kpiMetrics(try KpiMetricsProposal(from: decoder))
        case "CHART":
            self = .chart(try ChartProposal(from: decoder))
        case "DATA_TABLE":
            self = .dataTable(try DataTableProposal(from: decoder))
        case "SHEET_VIEW":
            self = .sheetView(try SheetViewProposal(from: decoder))
        case "DIAGRAM":
            self = .diagram(try DiagramProposal(from: decoder))
        case "COMPARISON_CALLOUT":
            self = .comparisonCallout(try ComparisonCalloutProposal(from: decoder))
        case "SOURCE_PREVIEW":
            self = .sourcePreview(try SourcePreviewProposal(from: decoder))
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .kind,
                in: container,
                debugDescription: "Unknown RichResponseProposal kind: \(kind)"
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: DiscriminatorKey.self)
        switch self {
        case .kpiMetrics(let v):
            try container.encode("KPI_METRICS", forKey: .kind)
            try v.encode(to: encoder)
        case .chart(let v):
            try container.encode("CHART", forKey: .kind)
            try v.encode(to: encoder)
        case .dataTable(let v):
            try container.encode("DATA_TABLE", forKey: .kind)
            try v.encode(to: encoder)
        case .sheetView(let v):
            try container.encode("SHEET_VIEW", forKey: .kind)
            try v.encode(to: encoder)
        case .diagram(let v):
            try container.encode("DIAGRAM", forKey: .kind)
            try v.encode(to: encoder)
        case .comparisonCallout(let v):
            try container.encode("COMPARISON_CALLOUT", forKey: .kind)
            try v.encode(to: encoder)
        case .sourcePreview(let v):
            try container.encode("SOURCE_PREVIEW", forKey: .kind)
            try v.encode(to: encoder)
        }
    }

    public var blockId: String {
        switch self {
        case .kpiMetrics(let v): return v.blockId
        case .chart(let v): return v.blockId
        case .dataTable(let v): return v.blockId
        case .sheetView(let v): return v.blockId
        case .diagram(let v): return v.blockId
        case .comparisonCallout(let v): return v.blockId
        case .sourcePreview(let v): return v.blockId
        }
    }

    public var title: String {
        switch self {
        case .kpiMetrics(let v): return v.title
        case .chart(let v): return v.title
        case .dataTable(let v): return v.title
        case .sheetView(let v): return v.title
        case .diagram(let v): return v.title
        case .comparisonCallout(let v): return v.title
        case .sourcePreview(let v): return v.title
        }
    }

    public var caption: String? {
        switch self {
        case .kpiMetrics(let v): return v.caption
        case .chart(let v): return v.caption
        case .dataTable(let v): return v.caption
        case .sheetView(let v): return v.caption
        case .diagram(let v): return v.caption
        case .comparisonCallout(let v): return v.caption
        case .sourcePreview(let v): return v.caption
        }
    }

    public func toPlainMarkdownFallback() -> String {
        switch self {
        case .kpiMetrics(let b):
            var lines = ["### \(sanitizeProposalPlainText(b.title))"]
            if let cap = b.caption, !cap.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                lines.append(sanitizeProposalPlainText(cap))
            }
            for tile in b.tiles.prefix(RichProposalCaps.maxKpiTiles) {
                let valPart = tile.illustrativeValue.map { v in
                    let unit = tile.unitOrCurrency.map { " \(sanitizeProposalPlainText($0))" } ?? ""
                    return "\(sanitizeProposalPlainText(v))\(unit)"
                } ?? (tile.metricKey.map { "metric `\(sanitizeProposalPlainText($0))`" } ?? "computed metric")
                let delta = tile.deltaLabel.map { " (\(sanitizeProposalPlainText($0)))" } ?? ""
                lines.append("- \(sanitizeProposalPlainText(tile.label)): \(valPart)\(delta)")
            }
            return lines.joined(separator: "\n")

        case .chart(let b):
            var lines = ["### \(sanitizeProposalPlainText(b.title))"]
            if let cap = b.caption, !cap.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                lines.append(sanitizeProposalPlainText(cap))
            }
            for s in b.series.prefix(RichProposalCaps.maxChartSeries) {
                let unit = s.unitOrCurrency.map { " (\(sanitizeProposalPlainText($0)))" } ?? ""
                lines.append("- **\(sanitizeProposalPlainText(s.seriesName))**\(unit)")
                for pt in s.points.prefix(RichProposalCaps.maxInlinePreviewRows) {
                    lines.append("  - \(sanitizeProposalPlainText(pt.label)): \(sanitizeProposalPlainText(pt.illustrativeValue))")
                }
            }
            return lines.joined(separator: "\n")

        case .dataTable(let b):
            var lines = ["### \(sanitizeProposalPlainText(b.title))"]
            if !b.columns.isEmpty {
                let headers = b.columns.prefix(RichProposalCaps.maxTableColumns)
                    .map { sanitizeProposalPlainText($0.name) }
                    .joined(separator: " | ")
                lines.append("Columns: \(headers)")
            }
            for row in b.illustrativeRows.prefix(RichProposalCaps.maxInlinePreviewRows) {
                let rowStr = row.map { $0.map(sanitizeProposalPlainText) ?? "NULL" }.joined(separator: " | ")
                lines.append("- \(rowStr)")
            }
            return lines.joined(separator: "\n")

        case .sheetView(let b):
            var lines = ["### \(sanitizeProposalPlainText(b.title))"]
            if !b.columns.isEmpty {
                let headers = b.columns.prefix(RichProposalCaps.maxInlineSheetCols)
                    .map(sanitizeProposalPlainText)
                    .joined(separator: " | ")
                lines.append("Columns: \(headers)")
            }
            for row in b.illustrativeRows.prefix(RichProposalCaps.maxInlinePreviewRows) {
                let rowStr = row.prefix(RichProposalCaps.maxInlineSheetCols)
                    .map { $0.map(sanitizeProposalPlainText) ?? "NULL" }
                    .joined(separator: " | ")
                lines.append("- \(rowStr)")
            }
            return lines.joined(separator: "\n")

        case .diagram(let b):
            var lines = ["### \(sanitizeProposalPlainText(b.title))"]
            let labelMap = Dictionary(uniqueKeysWithValues: b.nodes.map { ($0.nodeId, sanitizeProposalPlainText($0.label)) })
            for (idx, node) in b.nodes.prefix(RichProposalCaps.maxDiagramNodes).enumerated() {
                lines.append("\(idx + 1). \(sanitizeProposalPlainText(node.label))")
            }
            for edge in b.edges.prefix(RichProposalCaps.maxDiagramEdges) {
                let from = labelMap[edge.fromNodeId] ?? sanitizeProposalPlainText(edge.fromNodeId)
                let to = labelMap[edge.toNodeId] ?? sanitizeProposalPlainText(edge.toNodeId)
                let arrow = edge.directed ? "->" : "--"
                lines.append("- \(from) \(arrow) \(to)")
            }
            return lines.joined(separator: "\n")

        case .comparisonCallout(let b):
            var lines = ["### \(sanitizeProposalPlainText(b.title))"]
            let left = sanitizeProposalPlainText(b.leftHeader)
            let right = sanitizeProposalPlainText(b.rightHeader)
            for row in b.rows.prefix(RichProposalCaps.maxComparisonRows) {
                lines.append("- **\(sanitizeProposalPlainText(row.criterion))**: \(left) = \(sanitizeProposalPlainText(row.leftValue)) | \(right) = \(sanitizeProposalPlainText(row.rightValue))")
            }
            return lines.joined(separator: "\n")

        case .sourcePreview(let b):
            let pageSuffix = b.page.map { " (p. \($0))" } ?? ""
            return "### \(sanitizeProposalPlainText(b.title))\n- Source reference: \(sanitizeProposalPlainText(b.evidenceHandle))\(pageSuffix)"
        }
    }
}

public struct RichResponseEnvelopeProposal: Codable, Sendable, Equatable, Hashable {
    public let schemaVersion: Int
    public let blocks: [RichResponseProposal]

    public init(schemaVersion: Int = RichProposalCaps.supportedSchemaVersion, blocks: [RichResponseProposal]) {
        self.schemaVersion = schemaVersion
        self.blocks = blocks
    }

    public func toPlainMarkdownFallback() -> String {
        blocks.prefix(RichProposalCaps.maxBlocksPerTurn)
            .map { $0.toPlainMarkdownFallback() }
            .joined(separator: "\n\n")
    }
}

public enum RichProposalValidationResult: Sendable, Equatable {
    case valid(RichResponseEnvelopeProposal)
    case rejected(errorCode: SafeErrorCode, reason: String)
}

public enum RichResponseProposalValidator {
    private static let forbiddenOverrideKeys: Set<String> = [
        "observedSource", "policyEpoch", "storageTier", "egressPolicy",
        "syncPolicy", "isVault", "vaultUnlocked", "trustLevel",
    ]

    public static func parseAndValidate(rawJson: String) -> RichProposalValidationResult {
        let utf8Count = rawJson.utf8.count
        if utf8Count > RichProposalCaps.maxProposalJsonBytes || utf8Count > ContractBudgets.chatResponseBytes {
            return .rejected(errorCode: .quota, reason: "Proposal JSON exceeds \(RichProposalCaps.maxProposalJsonBytes) bytes")
        }
        let trimmed = rawJson.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("{"), trimmed.hasSuffix("}"),
              let data = trimmed.data(using: .utf8) else {
            return .rejected(errorCode: .invalidInput, reason: "Proposal must be a JSON object")
        }

        // Reject forbidden security-override keys anywhere in the JSON tree
        if let jsonObj = try? JSONSerialization.jsonObject(with: data, options: []),
           containsForbiddenKey(jsonObj, depth: 1) {
            return .rejected(errorCode: .policyDenied, reason: "Forbidden security override key in proposal")
        }

        do {
            let envelope = try JSONDecoder().decode(RichResponseEnvelopeProposal.self, from: data)
            return validate(envelope)
        } catch {
            return .rejected(errorCode: .invalidInput, reason: "Schema decode rejected: \(error.localizedDescription)")
        }
    }

    public static func validate(_ envelope: RichResponseEnvelopeProposal) -> RichProposalValidationResult {
        guard envelope.schemaVersion == RichProposalCaps.supportedSchemaVersion else {
            return .rejected(errorCode: .invalidInput, reason: "Unsupported schemaVersion: \(envelope.schemaVersion)")
        }
        guard !envelope.blocks.isEmpty else {
            return .rejected(errorCode: .invalidInput, reason: "Proposal blocks must not be empty")
        }
        guard envelope.blocks.count <= RichProposalCaps.maxBlocksPerTurn else {
            return .rejected(errorCode: .quota, reason: "Block count exceeds \(RichProposalCaps.maxBlocksPerTurn)")
        }

        var seenIds = Set<String>()
        for block in envelope.blocks {
            if let err = checkSafeId(block.blockId, field: "blockId") { return err }
            if !seenIds.insert(block.blockId).inserted {
                return .rejected(errorCode: .invalidInput, reason: "Duplicate blockId: \(block.blockId)")
            }
            if let err = checkSafeText(block.title, maxChars: RichProposalCaps.maxTitleLabelChars, field: "title", allowBlank: false) {
                return err
            }
            if let cap = block.caption,
               let err = checkSafeText(cap, maxChars: RichProposalCaps.maxCaptionChars, field: "caption", allowBlank: true) {
                return err
            }
            if let err = validateBlock(block) {
                return err
            }
        }
        return .valid(envelope)
    }

    private static func validateBlock(_ block: RichResponseProposal) -> RichProposalValidationResult? {
        switch block {
        case .kpiMetrics(let b):
            if b.tiles.count > RichProposalCaps.maxKpiTiles {
                return .rejected(errorCode: .quota, reason: "KPI tiles exceed \(RichProposalCaps.maxKpiTiles)")
            }
            if b.groundingMode == .exactBigDecimal {
                if b.resultHandle == nil && b.evidenceHandle == nil {
                    return .rejected(errorCode: .invalidInput, reason: "EXACT_BIG_DECIMAL KPI requires an opaque handle")
                }
                if b.tiles.contains(where: { $0.illustrativeValue != nil }) {
                    return .rejected(errorCode: .invalidInput, reason: "EXACT_BIG_DECIMAL KPI cannot embed illustrative values")
                }
            } else if b.tiles.isEmpty {
                return .rejected(errorCode: .invalidInput, reason: "Illustrative KPI requires tiles")
            }
            for tile in b.tiles {
                if let err = checkSafeText(tile.label, maxChars: RichProposalCaps.maxTitleLabelChars, field: "tile.label", allowBlank: false) {
                    return err
                }
                if let iv = tile.illustrativeValue, let err = checkFiniteDecimal(iv, field: "tile.illustrativeValue") {
                    return err
                }
            }
            return nil

        case .chart(let b):
            if b.series.count > RichProposalCaps.maxChartSeries {
                return .rejected(errorCode: .quota, reason: "Chart series exceed \(RichProposalCaps.maxChartSeries)")
            }
            let totalPts = b.series.reduce(0) { $0 + $1.points.count }
            if totalPts > RichProposalCaps.maxChartPoints {
                return .rejected(errorCode: .quota, reason: "Chart points exceed \(RichProposalCaps.maxChartPoints)")
            }
            if b.groundingMode == .exactBigDecimal {
                if b.resultHandle == nil && b.evidenceHandle == nil {
                    return .rejected(errorCode: .invalidInput, reason: "EXACT_BIG_DECIMAL chart requires handle")
                }
                if b.series.contains(where: { !$0.points.isEmpty }) {
                    return .rejected(errorCode: .invalidInput, reason: "EXACT_BIG_DECIMAL chart cannot embed illustrative points")
                }
            } else if b.series.isEmpty || b.series.allSatisfy({ $0.points.isEmpty }) {
                return .rejected(errorCode: .invalidInput, reason: "Illustrative chart requires points")
            }
            for s in b.series {
                if let err = checkSafeText(s.seriesName, maxChars: RichProposalCaps.maxTitleLabelChars, field: "seriesName", allowBlank: false) {
                    return err
                }
                for pt in s.points {
                    if let err = checkSafeText(pt.label, maxChars: RichProposalCaps.maxTitleLabelChars, field: "point.label", allowBlank: false) {
                        return err
                    }
                    if let err = checkFiniteDecimal(pt.illustrativeValue, field: "point.illustrativeValue") {
                        return err
                    }
                }
            }
            return nil

        case .dataTable(let b):
            if b.columns.count > RichProposalCaps.maxTableColumns || b.illustrativeRows.count > RichProposalCaps.maxPageRows {
                return .rejected(errorCode: .quota, reason: "Table dimensions exceed caps")
            }
            if b.groundingMode == .exactBigDecimal && b.resultHandle == nil && b.evidenceHandle == nil {
                return .rejected(errorCode: .invalidInput, reason: "EXACT_BIG_DECIMAL table requires handle")
            }
            return nil

        case .sheetView(let b):
            if b.columns.count > RichProposalCaps.maxTableColumns || b.illustrativeRows.count > RichProposalCaps.maxPageRows {
                return .rejected(errorCode: .quota, reason: "Sheet dimensions exceed caps")
            }
            return nil

        case .diagram(let b):
            if b.nodes.isEmpty {
                return .rejected(errorCode: .invalidInput, reason: "Diagram requires >= 1 node")
            }
            if b.nodes.count > RichProposalCaps.maxDiagramNodes || b.edges.count > RichProposalCaps.maxDiagramEdges {
                return .rejected(errorCode: .quota, reason: "Diagram exceeds node/edge caps")
            }
            let ids = Set(b.nodes.map(\.nodeId))
            if ids.count != b.nodes.count {
                return .rejected(errorCode: .invalidInput, reason: "Duplicate diagram nodeId")
            }
            for e in b.edges where !ids.contains(e.fromNodeId) || !ids.contains(e.toNodeId) {
                return .rejected(errorCode: .invalidInput, reason: "Diagram edge references unknown node")
            }
            return nil

        case .comparisonCallout(let b):
            if b.rows.isEmpty {
                return .rejected(errorCode: .invalidInput, reason: "Comparison callout requires >= 1 row")
            }
            if b.rows.count > RichProposalCaps.maxComparisonRows {
                return .rejected(errorCode: .quota, reason: "Comparison rows exceed cap")
            }
            return nil

        case .sourcePreview(let b):
            if !(b.evidenceHandle.hasPrefix("ev_") || b.evidenceHandle.hasPrefix("res_") || b.evidenceHandle.hasPrefix("ds_")) {
                return .rejected(errorCode: .invalidInput, reason: "Source preview requires opaque handle")
            }
            return nil
        }
    }

    private static func containsForbiddenKey(_ obj: Any, depth: Int) -> Bool {
        if depth > 12 { return true }
        if let dict = obj as? [String: Any] {
            for (k, v) in dict {
                if forbiddenOverrideKeys.contains(k) { return true }
                if containsForbiddenKey(v, depth: depth + 1) { return true }
            }
        } else if let arr = obj as? [Any] {
            for item in arr where containsForbiddenKey(item, depth: depth + 1) {
                return true
            }
        }
        return false
    }

    private static func checkSafeId(_ value: String, field: String) -> RichProposalValidationResult? {
        guard !value.isEmpty && value.count <= RichProposalCaps.maxIdChars else {
            return .rejected(errorCode: .invalidInput, reason: "Invalid length for \(field)")
        }
        for scalar in value.unicodeScalars {
            let v = scalar.value
            let ok = (v >= 0x41 && v <= 0x5A) || (v >= 0x61 && v <= 0x7A) || (v >= 0x30 && v <= 0x39) || v == 0x5F || v == 0x2D
            if !ok {
                return .rejected(errorCode: .invalidInput, reason: "Invalid identifier character in \(field)")
            }
        }
        return nil
    }

    private static func checkFiniteDecimal(_ value: String, field: String) -> RichProposalValidationResult? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = trimmed.lowercased()
        if trimmed.isEmpty || trimmed.count > 64 || lower.contains("nan") || lower.contains("inf") {
            return .rejected(errorCode: .invalidInput, reason: "Non-finite decimal in \(field)")
        }
        guard let decimal = Decimal(string: trimmed, locale: Locale(identifier: "en_US_POSIX")),
              !decimal.isNaN else {
            return .rejected(errorCode: .invalidInput, reason: "Invalid Decimal string in \(field)")
        }
        return nil
    }

    private static func checkSafeText(
        _ value: String,
        maxChars: Int,
        field: String,
        allowBlank: Bool
    ) -> RichProposalValidationResult? {
        if !allowBlank && value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return .rejected(errorCode: .invalidInput, reason: "\(field) must not be blank")
        }
        if value.count > maxChars {
            return .rejected(errorCode: .quota, reason: "\(field) exceeds \(maxChars) chars")
        }
        let lower = value.lowercased()
        if lower.contains("<script") || lower.contains("javascript:") || lower.contains("vbscript:") || lower.contains("data:text/html") {
            return .rejected(errorCode: .invalidInput, reason: "Unsafe HTML/URI scheme in \(field)")
        }
        let trimmedLeading = value.drop(while: { $0 == " " || $0 == "\t" })
        if trimmedLeading.hasPrefix("=") || trimmedLeading.hasPrefix("@SUM(") || trimmedLeading.hasPrefix("@CMD") {
            return .rejected(errorCode: .invalidInput, reason: "Formula injection rejected in \(field)")
        }
        return nil
    }
}

public func sanitizeProposalPlainText(_ raw: String) -> String {
    let stripped = raw
        .replacingOccurrences(of: "<", with: "")
        .replacingOccurrences(of: ">", with: "")
        .replacingOccurrences(of: "\r", with: "")
    let trimmed = stripped.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.hasPrefix("=") || trimmed.hasPrefix("+") || trimmed.hasPrefix("-") || trimmed.hasPrefix("@") {
        return "'" + trimmed
    }
    return trimmed
}
