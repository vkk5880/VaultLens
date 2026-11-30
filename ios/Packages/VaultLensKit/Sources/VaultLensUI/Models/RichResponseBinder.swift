import Foundation
import VaultLensAI
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage
import VaultLensTools

/// Binds validated `[RichResponseProposal]` blocks alongside deterministic `[AnalyticsResultSummary]`
/// (`res_*` handles) and `[RetrievedEvidenceSnippet]` (`ev_*` handles) into `[BoundRichArtifact]` UI models.
public struct RichResponseBinder: Sendable, Equatable {
    public init() {}

    /// Binds an entire `ChatOrchestratorResponse` into `[BoundRichArtifact]`.
    public static func bind(response: ChatOrchestratorResponse) -> [BoundRichArtifact] {
        bind(
            proposals: response.richProposals,
            analyticsResults: response.analyticsResults,
            evidenceSnippets: response.evidenceSnippets
        )
    }

    /// Binds `[RichResponseProposal]` + `[AnalyticsResultSummary]` + `[RetrievedEvidenceSnippet]` into `[BoundRichArtifact]`,
    /// hydrating `res_*` handles with real `ParsedCsvDataset` rows and exact `Decimal` metrics.
    public static func bind(
        proposals: [RichResponseProposal],
        analyticsResults: [AnalyticsResultSummary] = [],
        evidenceSnippets: [RetrievedEvidenceSnippet] = []
    ) -> [BoundRichArtifact] {
        guard !proposals.isEmpty else { return [] }

        let analyticsByHandle: [String: AnalyticsResultSummary] = Dictionary(
            analyticsResults.map { ($0.handleId, $0) },
            uniquingKeysWith: { first, _ in first }
        )
        let snippetLookup = buildEvidenceLookup(from: evidenceSnippets)

        var seenIds = Set<String>()
        var bound: [BoundRichArtifact] = []
        bound.reserveCapacity(min(proposals.count, RichProposalCaps.maxBlocksPerTurn))

        for proposal in proposals {
            guard bound.count < RichProposalCaps.maxBlocksPerTurn else { break }
            let cleanId = proposal.blockId.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !cleanId.isEmpty, seenIds.insert(cleanId).inserted else { continue }

            let singleEnvelope = RichResponseEnvelopeProposal(
                schemaVersion: RichProposalCaps.supportedSchemaVersion,
                blocks: [proposal]
            )
            guard case .valid = RichResponseProposalValidator.validate(singleEnvelope) else {
                continue
            }

            let requestedResultHandle = extractResultHandle(from: proposal)
            let requestedEvidenceHandle = extractEvidenceHandle(from: proposal)

            let resolvedAnalytics: AnalyticsResultSummary? = {
                if let handle = requestedResultHandle {
                    if let exact = analyticsByHandle[handle] {
                        return exact
                    }
                    if analyticsResults.count == 1, handle.hasPrefix("res_") {
                        return analyticsResults.first
                    }
                }
                if let evHandle = requestedEvidenceHandle, let exact = analyticsByHandle[evHandle] {
                    return exact
                }
                return nil
            }()

            let resolvedSnippet: RetrievedEvidenceSnippet? = {
                guard let evHandle = requestedEvidenceHandle else { return nil }
                return snippetLookup[evHandle]
            }()

            // Fail-closed if an EXACT_BIG_DECIMAL block cannot resolve a deterministic analytics handle or dataset.
            if proposal.groundingMode == .exactBigDecimal {
                let canParseSnippetCsv: ParsedCsvDataset? = resolvedSnippet.flatMap {
                    try? CsvDatasetParser.parse($0.snippet)
                }
                if resolvedAnalytics == nil && canParseSnippetCsv == nil {
                    continue
                }
            }

            let resolvedDataset: ParsedCsvDataset? = resolvedAnalytics?.dataset
                ?? resolvedSnippet.flatMap { snippet in
                    guard snippet.kind == .dataset else { return nil }
                    return try? CsvDatasetParser.parse(snippet.snippet)
                }
                ?? synthesizeFallbackDataset(from: proposal)

            let artifact = BoundRichArtifact(
                id: cleanId,
                title: SafeContentPolicy.stripHtmlAndScripts(proposal.title),
                kind: proposal.blockKind,
                proposal: proposal,
                resolvedDataset: resolvedDataset,
                analyticsSummary: resolvedAnalytics,
                resolvedSnippet: resolvedSnippet
            )

            // Ensure charts and KPI strips have at least 1 displayable data item.
            if artifact.kind == .kpiMetrics && artifact.kpiItems.isEmpty {
                continue
            }
            if artifact.kind == .chart && artifact.chartSeries.allSatisfy({ $0.points.isEmpty }) {
                continue
            }

            bound.append(artifact)
        }

        return bound
    }

    public func bind(
        proposals: [RichResponseProposal],
        analyticsResults: [AnalyticsResultSummary] = [],
        evidenceSnippets: [RetrievedEvidenceSnippet] = []
    ) -> [BoundRichArtifact] {
        Self.bind(
            proposals: proposals,
            analyticsResults: analyticsResults,
            evidenceSnippets: evidenceSnippets
        )
    }

    public func bind(response: ChatOrchestratorResponse) -> [BoundRichArtifact] {
        Self.bind(response: response)
    }

    // MARK: - Hydration Helpers

    internal static func hydrateKpiItems(
        proposal: RichResponseProposal,
        analyticsSummary: AnalyticsResultSummary?
    ) -> [KpiMetricItem] {
        guard case .kpiMetrics(let kpiBlock) = proposal else { return [] }

        if kpiBlock.groundingMode == .exactBigDecimal {
            guard let summary = analyticsSummary else { return [] }
            let currency = summary.primaryColumnSummary?.currency ?? summary.metrics["currency"]

            if kpiBlock.tiles.isEmpty {
                return defaultKpiItems(from: summary)
            }

            var items: [KpiMetricItem] = []
            for (idx, tile) in kpiBlock.tiles.prefix(RichProposalCaps.maxKpiTiles).enumerated() {
                guard let resolved = resolveExactMetric(
                    key: tile.metricKey,
                    label: tile.label,
                    summary: summary
                ) else {
                    continue
                }
                items.append(
                    KpiMetricItem(
                        id: "\(kpiBlock.blockId)_kpi_\(idx)",
                        label: SafeContentPolicy.stripHtmlAndScripts(tile.label),
                        formattedValue: resolved.formatted,
                        exactDecimal: resolved.decimal,
                        unitOrCurrency: tile.unitOrCurrency ?? currency,
                        deltaLabel: tile.deltaLabel,
                        isGroundedExact: true
                    )
                )
            }
            return items.isEmpty ? defaultKpiItems(from: summary) : items
        }

        return kpiBlock.tiles.prefix(RichProposalCaps.maxKpiTiles).enumerated().compactMap { idx, tile in
            guard let rawVal = tile.illustrativeValue?.trimmingCharacters(in: .whitespacesAndNewlines),
                  let dec = Decimal(string: rawVal, locale: CsvDatasetParser.posixLocale),
                  !dec.isNaN else {
                return nil
            }
            let minFrac = (tile.unitOrCurrency?.isEmpty == false) ? 2 : 0
            let formatted = DeterministicAnalyticsEngine.formatDecimal(
                dec,
                maxFractionDigits: 4,
                minFractionDigits: minFrac
            )
            return KpiMetricItem(
                id: "\(kpiBlock.blockId)_kpi_\(idx)",
                label: SafeContentPolicy.stripHtmlAndScripts(tile.label),
                formattedValue: formatted,
                exactDecimal: dec,
                unitOrCurrency: tile.unitOrCurrency,
                deltaLabel: tile.deltaLabel,
                isGroundedExact: false
            )
        }
    }

    internal static func hydrateChart(
        proposal: RichResponseProposal,
        analyticsSummary: AnalyticsResultSummary?,
        resolvedDataset: ParsedCsvDataset?
    ) -> (series: [BoundChartSeries], style: BoundChartRenderStyle, isHorizontalBar: Bool) {
        guard case .chart(let chartBlock) = proposal else {
            return ([], .bar, true)
        }

        let mappedSeries: [BoundChartSeries]
        if chartBlock.groundingMode == .exactBigDecimal {
            mappedSeries = buildExactChartSeries(
                chartBlock: chartBlock,
                analyticsSummary: analyticsSummary,
                resolvedDataset: resolvedDataset
            )
        } else {
            mappedSeries = chartBlock.series.prefix(RichProposalCaps.maxChartSeries).enumerated().compactMap { sIdx, s in
                let seriesName = SafeContentPolicy.stripHtmlAndScripts(s.seriesName)
                let pts: [BoundChartPoint] = s.points.prefix(RichProposalCaps.maxChartPoints).enumerated().compactMap { pIdx, pt in
                    let raw = pt.illustrativeValue.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard let dec = Decimal(string: raw, locale: CsvDatasetParser.posixLocale),
                          !dec.isNaN else {
                        return nil
                    }
                    return BoundChartPoint(
                        id: "\(chartBlock.blockId)_s\(sIdx)_p\(pIdx)",
                        category: SafeContentPolicy.stripHtmlAndScripts(pt.label),
                        seriesName: seriesName,
                        exactDecimal: dec,
                        unitOrCurrency: s.unitOrCurrency
                    )
                }
                guard !pts.isEmpty else { return nil }
                return BoundChartSeries(
                    id: "\(chartBlock.blockId)_s\(sIdx)",
                    name: seriesName,
                    unitOrCurrency: s.unitOrCurrency,
                    points: pts
                )
            }
        }

        let resolvedStyleAndOrientation = resolveChartStyle(
            geometry: chartBlock.geometry,
            series: mappedSeries
        )
        return (mappedSeries, resolvedStyleAndOrientation.style, resolvedStyleAndOrientation.isHorizontalBar)
    }

    internal static func hydrateDiagram(
        from proposal: RichResponseProposal
    ) -> (nodes: [DiagramNode], edges: [DiagramEdge]) {
        guard case .diagram(let diag) = proposal else {
            return ([], [])
        }
        let boundedNodes = Array(diag.nodes.prefix(RichProposalCaps.maxDiagramNodes))
        let boundedEdges = Array(diag.edges.prefix(RichProposalCaps.maxDiagramEdges))
        return layoutDiagramNodesAndEdges(
            kind: diag.diagramKind,
            rawNodes: boundedNodes,
            rawEdges: boundedEdges
        )
    }

    /// Computes deterministic rank/lane layout for `DiagramNodeProposal` + `DiagramEdgeProposal`.
    public static func layoutDiagramNodesAndEdges(
        kind: DiagramKind,
        rawNodes: [DiagramNodeProposal],
        rawEdges: [DiagramEdgeProposal],
        horizontalFlow: Bool = false
    ) -> (nodes: [DiagramNode], edges: [DiagramEdge]) {
        guard !rawNodes.isEmpty else { return ([], []) }

        let edges: [DiagramEdge] = rawEdges.enumerated().map { idx, edge in
            DiagramEdge(
                id: "edge_\(idx)_\(edge.fromNodeId)_\(edge.toNodeId)",
                fromNodeId: edge.fromNodeId,
                toNodeId: edge.toNodeId,
                label: edge.label.map { SafeContentPolicy.stripHtmlAndScripts($0) },
                directed: edge.directed
            )
        }

        if kind == .sequence {
            let seqNodes = rawNodes.enumerated().map { idx, n in
                DiagramNode(
                    nodeId: n.nodeId,
                    label: SafeContentPolicy.stripHtmlAndScripts(n.label),
                    statusTag: n.statusTag,
                    rank: 0,
                    lane: idx
                )
            }
            return (seqNodes, edges)
        }

        if kind == .comparison {
            let cmpNodes = rawNodes.enumerated().map { idx, n in
                DiagramNode(
                    nodeId: n.nodeId,
                    label: SafeContentPolicy.stripHtmlAndScripts(n.label),
                    statusTag: n.statusTag,
                    rank: idx / 2,
                    lane: idx % 2
                )
            }
            return (cmpNodes, edges)
        }

        var depths: [String: Int] = Dictionary(uniqueKeysWithValues: rawNodes.map { ($0.nodeId, 0) })
        let hasCycle = detectDirectedCycle(nodes: rawNodes, edges: rawEdges)

        if !hasCycle {
            for _ in 0..<rawNodes.count {
                var changed = false
                for edge in rawEdges where edge.directed {
                    guard let fromDepth = depths[edge.fromNodeId],
                          let toDepth = depths[edge.toNodeId] else {
                        continue
                    }
                    if fromDepth + 1 > toDepth {
                        depths[edge.toNodeId] = fromDepth + 1
                        changed = true
                    }
                }
                if !changed { break }
            }
        } else {
            for (idx, node) in rawNodes.enumerated() {
                depths[node.nodeId] = idx / 2
            }
        }

        var slotCounters: [Int: Int] = [:]
        let positioned: [DiagramNode] = rawNodes.map { node in
            let d = depths[node.nodeId] ?? 0
            let slot = slotCounters[d, default: 0]
            slotCounters[d] = slot + 1
            return DiagramNode(
                nodeId: node.nodeId,
                label: SafeContentPolicy.stripHtmlAndScripts(node.label),
                statusTag: node.statusTag,
                rank: horizontalFlow ? slot : d,
                lane: horizontalFlow ? d : slot
            )
        }
        return (positioned, edges)
    }

    internal static func synthesizeFallbackDataset(from proposal: RichResponseProposal) -> ParsedCsvDataset? {
        switch proposal {
        case .dataTable(let b):
            guard !b.columns.isEmpty else { return nil }
            let headers = b.columns.prefix(RichProposalCaps.maxTableColumns).map {
                SafeContentPolicy.stripHtmlAndScripts($0.name)
            }
            let colTypes = b.columns.prefix(RichProposalCaps.maxTableColumns).map(\.typeHint)
            let rows: [[String]] = b.illustrativeRows.prefix(RichProposalCaps.maxPageRows).map { rawRow in
                (0..<headers.count).map { idx in
                    guard idx < rawRow.count, let cell = rawRow[idx] else { return "" }
                    return SafeContentPolicy.stripHtmlAndScripts(cell)
                }
            }
            return ParsedCsvDataset(
                headers: headers,
                columnTypes: Array(colTypes),
                rows: rows,
                totalRowCount: rows.count,
                truncated: false
            )

        case .sheetView(let b):
            guard !b.columns.isEmpty else { return nil }
            let headers = b.columns.prefix(RichProposalCaps.maxTableColumns).map {
                SafeContentPolicy.stripHtmlAndScripts($0)
            }
            let rows: [[String]] = b.illustrativeRows.prefix(RichProposalCaps.maxPageRows).map { rawRow in
                (0..<headers.count).map { idx in
                    guard idx < rawRow.count, let cell = rawRow[idx] else { return "" }
                    return SafeContentPolicy.stripHtmlAndScripts(cell)
                }
            }
            let colTypes: [TableColumnTypeHint] = (0..<headers.count).map { cIdx in
                inferIllustrativeColumnType(columnIndex: cIdx, rows: rows)
            }
            return ParsedCsvDataset(
                headers: headers,
                columnTypes: colTypes,
                rows: rows,
                totalRowCount: rows.count,
                truncated: false
            )

        default:
            return nil
        }
    }

    // MARK: - Private Helpers

    private static func buildEvidenceLookup(
        from snippets: [RetrievedEvidenceSnippet]
    ) -> [String: RetrievedEvidenceSnippet] {
        var map: [String: RetrievedEvidenceSnippet] = [:]
        for (idx, snippet) in snippets.enumerated() {
            map["ev_\(idx)_\(snippet.revision)"] = snippet
            map["ev_direct_\(snippet.revision)"] = snippet
            map[snippet.recordId] = snippet
        }
        return map
    }

    private static func extractResultHandle(from proposal: RichResponseProposal) -> String? {
        switch proposal {
        case .kpiMetrics(let b):
            return b.resultHandle
        case .chart(let b):
            return b.resultHandle
        case .dataTable(let b):
            return b.resultHandle
        case .sheetView(let b):
            return b.resultHandle
        case .diagram, .comparisonCallout, .sourcePreview:
            return nil
        }
    }

    private static func extractEvidenceHandle(from proposal: RichResponseProposal) -> String? {
        switch proposal {
        case .kpiMetrics(let b):
            return b.evidenceHandle
        case .chart(let b):
            return b.evidenceHandle
        case .dataTable(let b):
            return b.evidenceHandle
        case .sheetView(let b):
            return b.evidenceHandle
        case .diagram(let b):
            return b.evidenceHandle
        case .comparisonCallout(let b):
            return b.evidenceHandle
        case .sourcePreview(let b):
            return b.evidenceHandle
        }
    }

    private static func defaultKpiItems(from summary: AnalyticsResultSummary) -> [KpiMetricItem] {
        let currency = summary.primaryColumnSummary?.currency ?? summary.metrics["currency"]
        var result: [KpiMetricItem] = []

        if let col = summary.primaryColumnSummary {
            let minFrac = col.currency != nil ? 2 : 0
            result.append(KpiMetricItem(
                id: "\(summary.handleId)_sum",
                label: "Total \(col.columnName)",
                formattedValue: DeterministicAnalyticsEngine.formatDecimal(col.sum, maxFractionDigits: 4, minFractionDigits: minFrac),
                exactDecimal: col.sum,
                unitOrCurrency: currency,
                isGroundedExact: true
            ))
            if let mean = col.mean {
                result.append(KpiMetricItem(
                    id: "\(summary.handleId)_mean",
                    label: "Average \(col.columnName)",
                    formattedValue: DeterministicAnalyticsEngine.formatDecimal(mean, maxFractionDigits: 4, minFractionDigits: minFrac),
                    exactDecimal: mean,
                    unitOrCurrency: currency,
                    isGroundedExact: true
                ))
            }
            if let minVal = col.min {
                result.append(KpiMetricItem(
                    id: "\(summary.handleId)_min",
                    label: "Minimum",
                    formattedValue: DeterministicAnalyticsEngine.formatDecimal(minVal, maxFractionDigits: 4, minFractionDigits: minFrac),
                    exactDecimal: minVal,
                    unitOrCurrency: currency,
                    isGroundedExact: true
                ))
            }
            if let maxVal = col.max {
                result.append(KpiMetricItem(
                    id: "\(summary.handleId)_max",
                    label: "Maximum",
                    formattedValue: DeterministicAnalyticsEngine.formatDecimal(maxVal, maxFractionDigits: 4, minFractionDigits: minFrac),
                    exactDecimal: maxVal,
                    unitOrCurrency: currency,
                    isGroundedExact: true
                ))
            }
        } else if let rowCount = summary.metrics["row_count"] {
            result.append(KpiMetricItem(
                id: "\(summary.handleId)_rows",
                label: "Rows",
                formattedValue: rowCount,
                exactDecimal: Decimal(string: rowCount, locale: CsvDatasetParser.posixLocale),
                isGroundedExact: true
            ))
        }
        return result
    }

    private static func resolveExactMetric(
        key: String?,
        label: String,
        summary: AnalyticsResultSummary
    ) -> (decimal: Decimal?, formatted: String)? {
        let normalizedKey = (key?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()).flatMap {
            $0.isEmpty ? nil : $0
        } ?? inferMetricKey(fromLabel: label)

        if let col = summary.primaryColumnSummary {
            let minFrac = col.currency != nil ? 2 : 0
            switch normalizedKey {
            case "sum", "total":
                return (col.sum, DeterministicAnalyticsEngine.formatDecimal(col.sum, maxFractionDigits: 4, minFractionDigits: minFrac))
            case "mean", "avg", "average":
                if let mean = col.mean {
                    return (mean, DeterministicAnalyticsEngine.formatDecimal(mean, maxFractionDigits: 4, minFractionDigits: minFrac))
                }
            case "min", "minimum":
                if let minVal = col.min {
                    return (minVal, DeterministicAnalyticsEngine.formatDecimal(minVal, maxFractionDigits: 4, minFractionDigits: minFrac))
                }
            case "max", "maximum":
                if let maxVal = col.max {
                    return (maxVal, DeterministicAnalyticsEngine.formatDecimal(maxVal, maxFractionDigits: 4, minFractionDigits: minFrac))
                }
            case "count", "valid_rows":
                return (Decimal(col.count), "\(col.count)")
            case "null_count", "nulls":
                return (Decimal(col.nullCount), "\(col.nullCount)")
            case "zero_count", "zeros":
                return (Decimal(col.zeroCount), "\(col.zeroCount)")
            default:
                break
            }
        }

        if let rawMetric = summary.metrics[normalizedKey] {
            let parsedDec = Decimal(string: rawMetric, locale: CsvDatasetParser.posixLocale)
            return (parsedDec, rawMetric)
        }
        return nil
    }

    private static func inferMetricKey(fromLabel label: String) -> String {
        let lower = label.lowercased()
        if lower.contains("avg") || lower.contains("average") || lower.contains("mean") { return "mean" }
        if lower.contains("min") { return "min" }
        if lower.contains("max") { return "max" }
        if lower.contains("row") && !lower.contains("valid") { return "row_count" }
        if lower.contains("col") { return "column_count" }
        if lower.contains("count") || lower.contains("valid") { return "count" }
        return "sum"
    }

    private static func buildExactChartSeries(
        chartBlock: RichResponseProposal.ChartProposal,
        analyticsSummary: AnalyticsResultSummary?,
        resolvedDataset: ParsedCsvDataset?
    ) -> [BoundChartSeries] {
        let seriesName = chartBlock.series.first.map { SafeContentPolicy.stripHtmlAndScripts($0.seriesName) }
            ?? analyticsSummary?.primaryColumnSummary?.columnName
            ?? chartBlock.yAxisLabel
            ?? "Value"
        let currency = chartBlock.series.first?.unitOrCurrency
            ?? analyticsSummary?.primaryColumnSummary?.currency

        if let summary = analyticsSummary, !summary.groupTotals.isEmpty {
            let points = summary.groupTotals.prefix(RichProposalCaps.maxChartPoints).enumerated().map { idx, grp in
                BoundChartPoint(
                    id: "\(chartBlock.blockId)_grp_\(idx)",
                    category: SafeContentPolicy.stripHtmlAndScripts(grp.category),
                    seriesName: seriesName,
                    exactDecimal: grp.sum,
                    formattedValue: grp.formattedSum,
                    unitOrCurrency: grp.currency ?? currency,
                    count: grp.count
                )
            }
            return [
                BoundChartSeries(
                    id: "\(chartBlock.blockId)_s0",
                    name: seriesName,
                    unitOrCurrency: currency,
                    points: points
                )
            ]
        }

        guard let dataset = analyticsSummary?.dataset ?? resolvedDataset, !dataset.rows.isEmpty else {
            return []
        }

        let metricIdx = analyticsSummary?.primaryColumnSummary?.columnIndex
            ?? dataset.columnTypes.firstIndex(where: { $0 == .money || $0 == .decimal || $0 == .integer })
            ?? 0
        let labelIdx = dataset.headers.indices.first(where: { $0 != metricIdx })

        var points: [BoundChartPoint] = []
        for (rIdx, row) in dataset.rows.prefix(RichProposalCaps.maxChartPoints).enumerated() {
            guard metricIdx < row.count else { continue }
            let rawCell = row[metricIdx]
            guard !CsvDatasetParser.isMissingCell(rawCell),
                  let dec = CsvDatasetParser.parseDecimalCell(rawCell) else {
                continue
            }
            let rawCat = labelIdx.flatMap { $0 < row.count ? row[$0] : nil } ?? "Row \(rIdx + 1)"
            let catLabel = CsvDatasetParser.isMissingCell(rawCat) ? "Row \(rIdx + 1)" : SafeContentPolicy.stripHtmlAndScripts(rawCat)
            points.append(
                BoundChartPoint(
                    id: "\(chartBlock.blockId)_row_\(rIdx)",
                    category: catLabel,
                    seriesName: seriesName,
                    exactDecimal: dec,
                    unitOrCurrency: currency
                )
            )
        }

        guard !points.isEmpty else { return [] }
        return [
            BoundChartSeries(
                id: "\(chartBlock.blockId)_s0",
                name: seriesName,
                unitOrCurrency: currency,
                points: points
            )
        ]
    }

    private static func resolveChartStyle(
        geometry: ChartGeometryKind,
        series: [BoundChartSeries]
    ) -> (style: BoundChartRenderStyle, isHorizontalBar: Bool) {
        switch geometry {
        case .horizontalBar:
            return (.bar, true)
        case .verticalBar, .scatter:
            return (.bar, false)
        case .groupedBar:
            return (series.count > 1 ? .stackedBar : .bar, false)
        case .line:
            return (.line, false)
        case .areaTrend:
            return (.area, false)
        case .validatedDonut:
            let singleSeries = series.count == 1 ? series[0].points : []
            let validCount = (2...8).contains(singleSeries.count)
            let allNonNegative = singleSeries.allSatisfy { $0.exactDecimal >= .zero }
            let hasPositive = singleSeries.contains { $0.exactDecimal > .zero }
            if validCount && allNonNegative && hasPositive {
                return (.pieOrDonut, false)
            }
            return (.bar, true)
        }
    }

    private static func inferIllustrativeColumnType(columnIndex: Int, rows: [[String]]) -> TableColumnTypeHint {
        let cells = rows.compactMap { row -> String? in
            guard columnIndex < row.count else { return nil }
            let v = row[columnIndex]
            return CsvDatasetParser.isMissingCell(v) ? nil : v
        }
        guard !cells.isEmpty else { return .text }
        if cells.allSatisfy({ CsvDatasetParser.parseMoneyCell($0) != nil }) {
            return .money
        }
        if cells.allSatisfy({ CsvDatasetParser.parseDecimalCell($0) != nil }) {
            return .decimal
        }
        if cells.allSatisfy({ DateOnly.isValidIsoDate($0) }) {
            return .dateOnly
        }
        return .text
    }

    private static func detectDirectedCycle(
        nodes: [DiagramNodeProposal],
        edges: [DiagramEdgeProposal]
    ) -> Bool {
        var adj: [String: [String]] = Dictionary(uniqueKeysWithValues: nodes.map { ($0.nodeId, []) })
        for edge in edges where edge.directed {
            adj[edge.fromNodeId, default: []].append(edge.toNodeId)
        }
        var state: [String: Int] = [:] // 0 = unvisited, 1 = visiting, 2 = visited
        func dfs(_ id: String) -> Bool {
            state[id] = 1
            for next in adj[id] ?? [] {
                let s = state[next] ?? 0
                if s == 1 { return true }
                if s == 0 && dfs(next) { return true }
            }
            state[id] = 2
            return false
        }
        for node in nodes where (state[node.nodeId] ?? 0) == 0 {
            if dfs(node.nodeId) { return true }
        }
        return false
    }
}
