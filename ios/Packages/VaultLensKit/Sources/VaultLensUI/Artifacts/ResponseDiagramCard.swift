import Foundation
import SwiftUI
import VaultLensContracts
import VaultLensPolicy

/// Parsed output from bounded Mermaid (`graph TD`, `flowchart LR`, `sequenceDiagram`) syntax.
public struct ParsedMermaidDiagram: Sendable, Equatable, Hashable {
    public let title: String
    public let kind: DiagramKind
    public let isHorizontalFlow: Bool
    public let nodes: [DiagramNode]
    public let edges: [DiagramEdge]

    public init(
        title: String,
        kind: DiagramKind,
        isHorizontalFlow: Bool = false,
        nodes: [DiagramNode],
        edges: [DiagramEdge]
    ) {
        self.title = title
        self.kind = kind
        self.isHorizontalFlow = isHorizontalFlow
        self.nodes = nodes
        self.edges = edges
    }
}

/// Safe, zero-WebView parser for Mermaid `graph TD`/`flowchart LR` and `sequenceDiagram` fences.
public enum MermaidDiagramParser {
    private static let flowchartHeaderRegex = try! NSRegularExpression(
        pattern: #"^(?:flowchart|graph)(?:\s+(TD|TB|BT|LR|RL))?\s*$"#,
        options: [.caseInsensitive]
    )
    private static let sequenceHeaderRegex = try! NSRegularExpression(
        pattern: #"^sequenceDiagram\s*$"#,
        options: [.caseInsensitive]
    )
    private static let directionRegex = try! NSRegularExpression(
        pattern: #"^direction\s+(TD|TB|BT|LR|RL)\s*$"#,
        options: [.caseInsensitive]
    )
    private static let ignoredFlowDirectiveRegex = try! NSRegularExpression(
        pattern: #"^(?:subgraph\b.*|end|style\s+.*|classDef\s+.*|class\s+.*|linkStyle\s+.*|click\s+.*)$"#,
        options: [.caseInsensitive]
    )
    private static let participantRegex = try! NSRegularExpression(
        pattern: #"^(?:participant|actor)\s+("[^"]+"|'[^']+'|[^\s]+)(?:\s+as\s+(.+))?$"#,
        options: [.caseInsensitive]
    )
    private static let sequenceMsgRegex = try! NSRegularExpression(
        pattern: #"^("[^"]+"|'[^']+'|[A-Za-z0-9_.-]+)\s*(<--?>>?|--?>>|--?>|--?[xX)])\s*[+-]?\s*("[^"]+"|'[^']+'|[A-Za-z0-9_.-]+)\s*(?::\s*(.*))?$"#,
        options: []
    )
    private static let nodeTokenRegex = try! NSRegularExpression(
        pattern: #"^([A-Za-z0-9_.-]+)\s*(.*?)(?::::([A-Za-z0-9_-]+))?$"#,
        options: []
    )

    private static let reservedKeywords: Set<String> = [
        "flowchart", "graph", "subgraph", "end", "direction", "sequencediagram"
    ]

    public static func parse(
        _ rawMermaid: String,
        titleHint: String? = nil
    ) -> ParsedMermaidDiagram? {
        let trimmed = rawMermaid.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.utf8.count <= RichProposalCaps.maxProposalJsonBytes else {
            return nil
        }

        let rawLines = trimmed
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
            .components(separatedBy: "\n")

        var statements: [String] = []
        var extractedTitle = titleHint.map(cleanLabel).flatMap { $0.isEmpty ? nil : $0 }

        var idx = 0
        if idx < rawLines.count, rawLines[idx].trimmingCharacters(in: .whitespaces) == "---" {
            idx += 1
            while idx < rawLines.count, rawLines[idx].trimmingCharacters(in: .whitespaces) != "---" {
                let fm = rawLines[idx].trimmingCharacters(in: .whitespaces)
                if fm.lowercased().hasPrefix("title:") {
                    let val = cleanLabel(String(fm.dropFirst("title:".count)))
                    if !val.isEmpty { extractedTitle = val }
                }
                idx += 1
            }
            if idx < rawLines.count { idx += 1 }
        }

        while idx < rawLines.count {
            let line = rawLines[idx].trimmingCharacters(in: .whitespaces)
            idx += 1
            guard !line.isEmpty, !line.hasPrefix("%%") else { continue }
            for part in splitSemicolonStatements(line) {
                let clean = part.trimmingCharacters(in: .whitespaces)
                if !clean.isEmpty, !clean.hasPrefix("%%") {
                    statements.append(clean)
                }
            }
        }

        guard let header = statements.first else { return nil }

        var kind: DiagramKind = .flowchart
        var direction = "TD"
        var startStmtIndex = 0

        if let m = firstMatch(flowchartHeaderRegex, in: header) {
            kind = .flowchart
            let dirGroup = group(m, at: 1, in: header).uppercased()
            direction = dirGroup.isEmpty ? "TD" : dirGroup
            startStmtIndex = 1
        } else if firstMatch(sequenceHeaderRegex, in: header) != nil {
            kind = .sequence
            startStmtIndex = 1
        } else {
            return nil
        }

        var orderedIds: [String] = []
        var labelsById: [String: String] = [:]
        var tagsById: [String: String] = [:]
        var edges: [DiagramEdgeProposal] = []

        func registerNode(id: String, explicitLabel: String?, tag: String? = nil) -> Bool {
            let safeId = sanitizeNodeId(id)
            guard !safeId.isEmpty else { return false }
            let cleanExplicit = explicitLabel.map(cleanLabel).flatMap { $0.isEmpty ? nil : $0 }

            if labelsById[safeId] != nil {
                if let cleanExplicit { labelsById[safeId] = cleanExplicit }
                if let tag { tagsById[safeId] = cleanLabel(tag) }
                return true
            }
            guard orderedIds.count < RichProposalCaps.maxDiagramNodes else { return false }
            orderedIds.append(safeId)
            labelsById[safeId] = cleanExplicit ?? cleanLabel(id)
            if let tag { tagsById[safeId] = cleanLabel(tag) }
            return true
        }

        func registerEdge(from: String, to: String, label: String?, directed: Bool) -> Bool {
            guard edges.count < RichProposalCaps.maxDiagramEdges else { return false }
            let cleanEdgeLabel = label.map(cleanLabel).flatMap { $0.isEmpty ? nil : $0 }
            edges.append(
                DiagramEdgeProposal(
                    fromNodeId: sanitizeNodeId(from),
                    toNodeId: sanitizeNodeId(to),
                    label: cleanEdgeLabel,
                    directed: directed
                )
            )
            return true
        }

        for stmt in statements.dropFirst(startStmtIndex) {
            if stmt.lowercased().hasPrefix("title ") || stmt.lowercased().hasPrefix("title:") {
                let rawTitle = stmt.drop(while: { $0 != " " && $0 != ":" }).dropFirst()
                let cleaned = cleanLabel(String(rawTitle))
                if !cleaned.isEmpty { extractedTitle = cleaned }
                continue
            }

            if kind == .sequence {
                if let pm = firstMatch(participantRegex, in: stmt) {
                    let rawActor = unquote(group(pm, at: 1, in: stmt))
                    let aliasRaw = group(pm, at: 2, in: stmt)
                    let alias = aliasRaw.isEmpty ? nil : unquote(aliasRaw)
                    guard registerNode(id: rawActor, explicitLabel: alias) else { return nil }
                    continue
                }
                if let mm = firstMatch(sequenceMsgRegex, in: stmt) {
                    let fromRaw = unquote(group(mm, at: 1, in: stmt))
                    let arrow = group(mm, at: 2, in: stmt)
                    let toRaw = unquote(group(mm, at: 3, in: stmt))
                    let msg = group(mm, at: 4, in: stmt)
                    guard registerNode(id: fromRaw, explicitLabel: nil),
                          registerNode(id: toRaw, explicitLabel: nil),
                          registerEdge(from: fromRaw, to: toRaw, label: msg, directed: !arrow.hasPrefix("<")) else {
                        return nil
                    }
                }
                continue
            }

            if let dm = firstMatch(directionRegex, in: stmt) {
                let d = group(dm, at: 1, in: stmt).uppercased()
                if !d.isEmpty { direction = d }
                continue
            }
            if firstMatch(ignoredFlowDirectiveRegex, in: stmt) != nil {
                continue
            }

            guard let parsedChain = parseFlowchartStatement(stmt) else {
                continue
            }
            for groupNodes in parsedChain.groups {
                for token in groupNodes {
                    guard registerNode(id: token.id, explicitLabel: token.label, tag: token.tag) else {
                        return nil
                    }
                }
            }
            for idxEdge in 0..<parsedChain.arrows.count {
                let arrow = parsedChain.arrows[idxEdge]
                let leftGroup = parsedChain.groups[idxEdge]
                let rightGroup = parsedChain.groups[idxEdge + 1]
                for l in leftGroup {
                    for r in rightGroup {
                        guard registerEdge(from: l.id, to: r.id, label: arrow.label, directed: arrow.directed) else {
                            return nil
                        }
                    }
                }
            }
        }

        guard !orderedIds.isEmpty else { return nil }

        let nodeProposals: [DiagramNodeProposal] = orderedIds.map { id in
            DiagramNodeProposal(
                nodeId: id,
                label: labelsById[id] ?? id,
                statusTag: tagsById[id]
            )
        }
        let isHorizontal = (kind == .flowchart) && (direction == "LR" || direction == "RL")
        let laidOut = RichResponseBinder.layoutDiagramNodesAndEdges(
            kind: kind,
            rawNodes: nodeProposals,
            rawEdges: edges,
            horizontalFlow: isHorizontal
        )
        let defaultTitle = (kind == .sequence) ? "Sequence Diagram" : "Flowchart Diagram"

        return ParsedMermaidDiagram(
            title: extractedTitle ?? defaultTitle,
            kind: kind,
            isHorizontalFlow: isHorizontal,
            nodes: laidOut.nodes,
            edges: laidOut.edges
        )
    }

    // MARK: - Internal Mermaid Tokenizers

    private struct NodeToken {
        let id: String
        let label: String?
        let tag: String?
    }

    private struct ArrowSpec {
        let label: String?
        let directed: Bool
    }

    private static func parseFlowchartStatement(
        _ stmt: String
    ) -> (groups: [[NodeToken]], arrows: [ArrowSpec])? {
        let chars = Array(stmt)
        var inQuotes = false
        var bracketDepth = 0
        var groups: [[NodeToken]] = []
        var arrows: [ArrowSpec] = []
        var segmentStart = 0
        var i = 0

        let arrowTokens: [(token: String, directed: Bool)] = [
            ("<-->", false), ("<-.->", false), ("<==>", false),
            ("-.->", true), ("--->", true), ("===>", true),
            ("-->", true), ("==>", true), ("---", false),
            ("-.-", false), ("===", false), ("->", true),
        ]

        while i < chars.count {
            let ch = chars[i]
            if ch == "\"" {
                inQuotes.toggle()
                i += 1
                continue
            }
            if !inQuotes {
                if ch == "[" || ch == "(" || ch == "{" {
                    bracketDepth += 1
                    i += 1
                    continue
                }
                if ch == "]" || ch == ")" || ch == "}" {
                    bracketDepth = max(0, bracketDepth - 1)
                    i += 1
                    continue
                }

                if bracketDepth == 0 {
                    // Check inline `-- text -->` style
                    if i > 0, chars[i - 1].isWhitespace, i + 2 < chars.count, chars[i] == "-", chars[i + 1] == "-", chars[i + 2] != ">" && chars[i + 2] != "-" {
                        let remainder = String(chars[(i + 2)...])
                        if let closeRange = remainder.range(of: "-->") ?? remainder.range(of: "---") {
                            let seg = String(chars[segmentStart..<i]).trimmingCharacters(in: .whitespaces)
                            guard let parsedSeg = parseAmpersandGroup(seg) else { return nil }
                            groups.append(parsedSeg)

                            let edgeLabel = String(remainder[..<closeRange.lowerBound]).trimmingCharacters(in: .whitespaces)
                            let closeToken = String(remainder[closeRange])
                            arrows.append(ArrowSpec(label: edgeLabel.isEmpty ? nil : edgeLabel, directed: closeToken == "-->"))

                            let consumed = remainder.distance(from: remainder.startIndex, to: closeRange.upperBound)
                            i += 2 + consumed
                            segmentStart = i
                            continue
                        }
                    }

                    var matched: (token: String, directed: Bool)?
                    for candidate in arrowTokens {
                        let len = candidate.token.count
                        if i + len <= chars.count, String(chars[i..<(i + len)]) == candidate.token {
                            matched = candidate
                            break
                        }
                    }

                    if let matched {
                        let seg = String(chars[segmentStart..<i]).trimmingCharacters(in: .whitespaces)
                        guard let parsedSeg = parseAmpersandGroup(seg) else { return nil }
                        groups.append(parsedSeg)

                        var nextIdx = i + matched.token.count
                        while nextIdx < chars.count && chars[nextIdx] == " " { nextIdx += 1 }
                        var pipeLabel: String?
                        if nextIdx < chars.count, chars[nextIdx] == "|" {
                            var closePipe = nextIdx + 1
                            while closePipe < chars.count && chars[closePipe] != "|" { closePipe += 1 }
                            if closePipe < chars.count {
                                pipeLabel = String(chars[(nextIdx + 1)..<closePipe]).trimmingCharacters(in: .whitespaces)
                                nextIdx = closePipe + 1
                            }
                        }
                        arrows.append(ArrowSpec(label: pipeLabel, directed: matched.directed))
                        i = nextIdx
                        segmentStart = i
                        continue
                    }
                }
            }
            i += 1
        }

        let tail = String(chars[segmentStart...]).trimmingCharacters(in: .whitespaces)
        guard let tailGroup = parseAmpersandGroup(tail) else { return nil }
        groups.append(tailGroup)
        return (groups, arrows)
    }

    private static func parseAmpersandGroup(_ segment: String) -> [NodeToken]? {
        guard !segment.isEmpty else { return nil }
        let parts = segment.split(separator: "&", omittingEmptySubsequences: true)
        var tokens: [NodeToken] = []
        for rawPart in parts {
            guard let t = parseSingleNodeToken(String(rawPart)) else { return nil }
            tokens.append(t)
        }
        return tokens.isEmpty ? nil : tokens
    }

    private static func parseSingleNodeToken(_ raw: String) -> NodeToken? {
        let trimmed = raw.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, let m = firstMatch(nodeTokenRegex, in: trimmed) else { return nil }
        let id = group(m, at: 1, in: trimmed)
        let shapeRaw = group(m, at: 2, in: trimmed).trimmingCharacters(in: .whitespaces)
        let tagRaw = group(m, at: 3, in: trimmed)
        guard !id.isEmpty else { return nil }
        if shapeRaw.isEmpty {
            guard !reservedKeywords.contains(id.lowercased()) else { return nil }
            return NodeToken(id: id, label: nil, tag: tagRaw.isEmpty ? nil : tagRaw)
        }
        let unwrapped = unwrapShape(shapeRaw)
        return NodeToken(id: id, label: unquote(unwrapped), tag: tagRaw.isEmpty ? nil : tagRaw)
    }

    private static func unwrapShape(_ raw: String) -> String {
        let doublePairs: [(String, String)] = [
            ("[[", "]]"), ("[(", ")]"), ("([", "])"), ("((", "))"), ("{{", "}}"), ("[/","/]"),
        ]
        for (open, close) in doublePairs where raw.hasPrefix(open) && raw.hasSuffix(close) && raw.count >= open.count + close.count {
            return String(raw.dropFirst(open.count).dropLast(close.count))
        }
        let singlePairs: [(Character, Character)] = [("[", "]"), ("(", ")"), ("{", "}"), (">", "]")]
        if raw.count >= 2, let f = raw.first, let l = raw.last,
           singlePairs.contains(where: { $0.0 == f && $0.1 == l }) {
            return String(raw.dropFirst().dropLast())
        }
        return raw
    }

    private static func splitSemicolonStatements(_ line: String) -> [String] {
        var result: [String] = []
        var current = ""
        var inQuote = false
        var depth = 0
        for ch in line {
            if ch == "\"" { inQuote.toggle() }
            if !inQuote {
                if ch == "[" || ch == "(" || ch == "{" { depth += 1 }
                if ch == "]" || ch == ")" || ch == "}" { depth = max(0, depth - 1) }
                if ch == ";" && depth == 0 {
                    result.append(current)
                    current = ""
                    continue
                }
            }
            current.append(ch)
        }
        if !current.isEmpty { result.append(current) }
        return result
    }

    private static func sanitizeNodeId(_ raw: String) -> String {
        let scalars = raw.unicodeScalars.filter { s in
            let v = s.value
            return (v >= 0x41 && v <= 0x5A) || (v >= 0x61 && v <= 0x7A) || (v >= 0x30 && v <= 0x39) || v == 0x5F || v == 0x2D
        }
        let cleaned = String(String.UnicodeScalarView(scalars))
        return String(cleaned.prefix(RichProposalCaps.maxIdChars))
    }

    private static func unquote(_ raw: String) -> String {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if t.count >= 2, (t.hasPrefix("\"") && t.hasSuffix("\"")) || (t.hasPrefix("'") && t.hasSuffix("'")) {
            return String(t.dropFirst().dropLast())
        }
        return t
    }

    private static func cleanLabel(_ raw: String) -> String {
        let withoutBr = raw
            .replacingOccurrences(of: "<br/>", with: " ", options: .caseInsensitive)
            .replacingOccurrences(of: "<br>", with: " ", options: .caseInsensitive)
        let stripped = SafeContentPolicy.stripHtmlAndScripts(unquote(withoutBr))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return String(stripped.prefix(RichProposalCaps.maxDiagramLabelChars))
    }

    private static func firstMatch(_ regex: NSRegularExpression, in text: String) -> NSTextCheckingResult? {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.firstMatch(in: text, options: [], range: range)
    }

    private static func group(_ match: NSTextCheckingResult, at index: Int, in text: String) -> String {
        guard index < match.numberOfRanges else { return "" }
        let nsRange = match.range(at: index)
        guard nsRange.location != NSNotFound, let r = Range(nsRange, in: text) else { return "" }
        return String(text[r])
    }
}

/// Native SwiftUI `Canvas` flowchart & sequence diagram renderer (zero `WKWebView`)
/// supporting both `BoundRichArtifact` (`DiagramNode` + `DiagramEdge`) and inline Mermaid syntax.
public struct ResponseDiagramCard: View {
    @Environment(\.colorScheme) private var colorScheme

    public let title: String
    public let caption: String?
    public let diagramKind: DiagramKind
    public let nodes: [DiagramNode]
    public let edges: [DiagramEdge]
    public let observedSource: ObservedInferenceSource?
    public let isEmbeddedInWorkspace: Bool
    public let onExpandWorkspace: (() -> Void)?

    @State private var showOutlineMode: Bool = false
    @State private var zoomScale: CGFloat = 1.0

    private let nodeWidth: CGFloat = 148
    private let nodeHeight: CGFloat = 54
    private let horizontalGap: CGFloat = 44
    private let verticalGap: CGFloat = 44
    private let canvasPadding: CGFloat = 20
    private let sequenceStepY: CGFloat = 46

    public init(
        title: String,
        caption: String? = nil,
        diagramKind: DiagramKind = .flowchart,
        nodes: [DiagramNode],
        edges: [DiagramEdge],
        observedSource: ObservedInferenceSource? = nil,
        isEmbeddedInWorkspace: Bool = false,
        onExpandWorkspace: (() -> Void)? = nil
    ) {
        self.title = title
        self.caption = caption
        self.diagramKind = diagramKind
        self.nodes = nodes
        self.edges = edges
        self.observedSource = observedSource
        self.isEmbeddedInWorkspace = isEmbeddedInWorkspace
        self.onExpandWorkspace = onExpandWorkspace
    }

    public init(
        artifact: BoundRichArtifact,
        observedSource: ObservedInferenceSource = .onDevice,
        isEmbeddedInWorkspace: Bool = false,
        onExpandWorkspace: ((BoundRichArtifact) -> Void)? = nil
    ) {
        let kind: DiagramKind = {
            if case .diagram(let d) = artifact.proposal { return d.diagramKind }
            return .flowchart
        }()
        self.init(
            title: artifact.title,
            caption: artifact.caption,
            diagramKind: kind,
            nodes: artifact.diagramNodes,
            edges: artifact.diagramEdges,
            observedSource: observedSource,
            isEmbeddedInWorkspace: isEmbeddedInWorkspace,
            onExpandWorkspace: onExpandWorkspace.map { cb in { cb(artifact) } }
        )
    }

    public init(parsedMermaid: ParsedMermaidDiagram) {
        self.init(
            title: parsedMermaid.title,
            caption: nil,
            diagramKind: parsedMermaid.kind,
            nodes: parsedMermaid.nodes,
            edges: parsedMermaid.edges,
            observedSource: nil,
            isEmbeddedInWorkspace: false,
            onExpandWorkspace: nil
        )
    }

    public static func parseMermaid(_ raw: String, titleHint: String? = nil) -> ParsedMermaidDiagram? {
        MermaidDiagramParser.parse(raw, titleHint: titleHint)
    }

    private var canvasSize: CGSize {
        let maxLane = max(0, nodes.map(\.lane).max() ?? 0) + 1
        let maxRank = max(0, nodes.map(\.rank).max() ?? 0) + 1
        let width = canvasPadding * 2 + CGFloat(maxLane) * nodeWidth + CGFloat(max(0, maxLane - 1)) * horizontalGap
        let height: CGFloat
        if diagramKind == .sequence {
            height = canvasPadding * 2 + nodeHeight + 36 + CGFloat(max(1, edges.count)) * sequenceStepY
        } else {
            height = canvasPadding * 2 + CGFloat(maxRank) * nodeHeight + CGFloat(max(0, maxRank - 1)) * verticalGap
        }
        return CGSize(width: max(280, width), height: max(170, height))
    }

    private func rect(for node: DiagramNode) -> CGRect {
        let x = canvasPadding + CGFloat(node.lane) * (nodeWidth + horizontalGap)
        let y = canvasPadding + CGFloat(node.rank) * (nodeHeight + verticalGap)
        return CGRect(x: x, y: y, width: nodeWidth, height: nodeHeight)
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    if !isEmbeddedInWorkspace {
                        Text(title)
                            .font(.headline)
                            .foregroundStyle(trust.primaryInk)
                    }
                    if let caption, !caption.isEmpty {
                        Text(caption)
                            .font(.caption)
                            .foregroundStyle(trust.secondaryInk)
                    }
                }

                Spacer(minLength: 6)

                Picker("View", selection: $showOutlineMode) {
                    Text("Diagram").tag(false)
                    Text("Outline").tag(true)
                }
                .pickerStyle(.segmented)
                .frame(maxWidth: 156)
            }

            if showOutlineMode || nodes.isEmpty {
                outlineListView(trust: trust)
            } else {
                zoomControls(trust: trust)
                canvasViewport(trust: trust)
            }

            if observedSource != nil || onExpandWorkspace != nil {
                HStack(spacing: 8) {
                    if let observedSource {
                        TrustBadgePill(
                            label: observedSource.badgeLabel,
                            systemImage: observedSource.badgeSystemImage,
                            tone: observedSource.badgeTone
                        )
                    }
                    TrustBadgePill(
                        label: "\(nodes.count) nodes · \(edges.count) edges",
                        systemImage: "point.3.connected.trianglepath.dotted",
                        tone: .neutral
                    )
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
        }
        .modifier(ConditionalArtifactCardModifier(enabled: !isEmbeddedInWorkspace))
    }

    // MARK: - Subviews

    @ViewBuilder
    private func zoomControls(trust: TrustColors) -> some View {
        HStack(spacing: 8) {
            Button {
                zoomScale = max(0.65, zoomScale - 0.2)
            } label: {
                Image(systemName: "minus.magnifyingglass")
            }
            .buttonStyle(.bordered)
            .controlSize(.mini)

            Text("\(Int((zoomScale * 100).rounded()))%")
                .font(.caption2.monospacedDigit())
                .foregroundStyle(trust.secondaryInk)

            Button {
                zoomScale = min(2.0, zoomScale + 0.2)
            } label: {
                Image(systemName: "plus.magnifyingglass")
            }
            .buttonStyle(.bordered)
            .controlSize(.mini)

            if abs(zoomScale - 1.0) > 0.01 {
                Button("Reset") {
                    zoomScale = 1.0
                }
                .font(.caption2.weight(.semibold))
                .buttonStyle(.plain)
                .foregroundStyle(trust.cloudBlue)
            }
            Spacer()
        }
    }

    @ViewBuilder
    private func canvasViewport(trust: TrustColors) -> some View {
        let baseSize = canvasSize
        let nodeRectMap: [String: CGRect] = Dictionary(
            uniqueKeysWithValues: nodes.map { ($0.nodeId, rect(for: $0)) }
        )

        ScrollView([.horizontal, .vertical], showsIndicators: true) {
            Canvas { context, _ in
                context.scaleBy(x: zoomScale, y: zoomScale)

                if diagramKind == .sequence {
                    drawSequenceDiagram(context: &context, nodeRects: nodeRectMap, size: baseSize, trust: trust)
                } else {
                    drawFlowchartEdges(context: &context, nodeRects: nodeRectMap, trust: trust)
                }

                for node in nodes {
                    guard let box = nodeRectMap[node.nodeId] else { continue }
                    drawNodeBox(context: &context, node: node, rect: box, trust: trust)
                }
            }
            .frame(
                width: baseSize.width * zoomScale,
                height: baseSize.height * zoomScale
            )
        }
        .frame(maxHeight: isEmbeddedInWorkspace ? 400 : 250)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(trust.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(trust.outlineSubtle, lineWidth: 1)
        )
    }

    private func drawNodeBox(
        context: inout GraphicsContext,
        node: DiagramNode,
        rect: CGRect,
        trust: TrustColors
    ) {
        let rounded = Path(roundedRect: rect, cornerRadius: 12)
        let borderColor = resolveStatusColor(tag: node.statusTag, trust: trust)

        context.fill(rounded, with: .color(trust.surfaceCard))
        context.stroke(rounded, with: .color(borderColor), lineWidth: 1.6)

        let textRect = rect.insetBy(dx: 8, dy: 6)
        let resolvedText = context.resolve(
            Text(node.label)
                .font(.caption.weight(.semibold))
                .foregroundStyle(trust.primaryInk)
        )
        context.draw(resolvedText, in: textRect)
    }

    private func drawFlowchartEdges(
        context: inout GraphicsContext,
        nodeRects: [String: CGRect],
        trust: TrustColors
    ) {
        for edge in edges {
            guard let fromRect = nodeRects[edge.fromNodeId],
                  let toRect = nodeRects[edge.toNodeId] else {
                continue
            }

            let start: CGPoint
            let end: CGPoint
            let control1: CGPoint
            let control2: CGPoint

            if abs(fromRect.midY - toRect.midY) < 4 {
                let goRight = toRect.midX >= fromRect.midX
                start = CGPoint(x: goRight ? fromRect.maxX : fromRect.minX, y: fromRect.midY)
                end = CGPoint(x: goRight ? toRect.minX : toRect.maxX, y: toRect.midY)
                let dx = (end.x - start.x) * 0.45
                control1 = CGPoint(x: start.x + dx, y: start.y)
                control2 = CGPoint(x: end.x - dx, y: end.y)
            } else if toRect.midY >= fromRect.midY {
                start = CGPoint(x: fromRect.midX, y: fromRect.maxY)
                end = CGPoint(x: toRect.midX, y: toRect.minY)
                let dy = (end.y - start.y) * 0.48
                control1 = CGPoint(x: start.x, y: start.y + dy)
                control2 = CGPoint(x: end.x, y: end.y - dy)
            } else {
                start = CGPoint(x: fromRect.midX, y: fromRect.minY)
                end = CGPoint(x: toRect.midX, y: toRect.maxY)
                let dy = (start.y - end.y) * 0.48
                control1 = CGPoint(x: start.x, y: start.y - dy)
                control2 = CGPoint(x: end.x, y: end.y + dy)
            }

            var bezier = Path()
            bezier.move(to: start)
            bezier.addCurve(to: end, control1: control1, control2: control2)
            context.stroke(
                bezier,
                with: .color(trust.cloudBlue),
                style: StrokeStyle(lineWidth: 1.8, lineCap: .round)
            )

            if edge.directed {
                drawArrowHead(context: &context, from: control2, to: end, color: trust.cloudBlue)
            }

            if let label = edge.label, !label.isEmpty {
                let midPoint = CGPoint(x: (start.x + end.x) * 0.5, y: (start.y + end.y) * 0.5)
                drawEdgeLabel(context: &context, text: label, center: midPoint, trust: trust)
            }
        }
    }

    private func drawSequenceDiagram(
        context: inout GraphicsContext,
        nodeRects: [String: CGRect],
        size: CGSize,
        trust: TrustColors
    ) {
        let bottomY = size.height - canvasPadding
        for node in nodes {
            guard let rect = nodeRects[node.nodeId] else { continue }
            var lifeline = Path()
            lifeline.move(to: CGPoint(x: rect.midX, y: rect.maxY))
            lifeline.addLine(to: CGPoint(x: rect.midX, y: bottomY))
            context.stroke(
                lifeline,
                with: .color(trust.outlineStrong),
                style: StrokeStyle(lineWidth: 1.3, dash: [6, 5])
            )
        }

        for (idx, edge) in edges.enumerated() {
            guard let fromRect = nodeRects[edge.fromNodeId],
                  let toRect = nodeRects[edge.toNodeId] else {
                continue
            }
            let y = canvasPadding + nodeHeight + 26 + CGFloat(idx) * sequenceStepY
            let start = CGPoint(x: fromRect.midX, y: y)
            let end = CGPoint(x: toRect.midX, y: y)

            var line = Path()
            line.move(to: start)
            line.addLine(to: end)
            context.stroke(line, with: .color(trust.safetyGreen), lineWidth: 1.8)

            if edge.directed {
                drawArrowHead(context: &context, from: start, to: end, color: trust.safetyGreen)
            }
            if let label = edge.label, !label.isEmpty {
                let mid = CGPoint(x: (start.x + end.x) * 0.5, y: y - 11)
                drawEdgeLabel(context: &context, text: label, center: mid, trust: trust)
            }
        }
    }

    private func drawArrowHead(
        context: inout GraphicsContext,
        from: CGPoint,
        to: CGPoint,
        color: Color
    ) {
        let dx = to.x - from.x
        let dy = to.y - from.y
        let angle = (abs(dx) < 0.01 && abs(dy) < 0.01) ? (.pi / 2) : atan2(dy, dx)
        let arrowLength: CGFloat = 9
        let spread: CGFloat = .pi / 6

        let p1 = CGPoint(
            x: to.x - arrowLength * cos(angle - spread),
            y: to.y - arrowLength * sin(angle - spread)
        )
        let p2 = CGPoint(
            x: to.x - arrowLength * cos(angle + spread),
            y: to.y - arrowLength * sin(angle + spread)
        )
        var head = Path()
        head.move(to: p1)
        head.addLine(to: to)
        head.addLine(to: p2)
        context.stroke(head, with: .color(color), style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
    }

    private func drawEdgeLabel(
        context: inout GraphicsContext,
        text: String,
        center: CGPoint,
        trust: TrustColors
    ) {
        let pillWidth = min(120, max(44, CGFloat(text.count) * 6.8 + 14))
        let pillRect = CGRect(x: center.x - pillWidth / 2, y: center.y - 10, width: pillWidth, height: 20)
        let pillPath = Path(roundedRect: pillRect, cornerRadius: 6)
        context.fill(pillPath, with: .color(trust.surfaceCard))
        context.stroke(pillPath, with: .color(trust.outlineSubtle), lineWidth: 1)

        let resolved = context.resolve(
            Text(text)
                .font(.system(size: 10, weight: .medium))
                .foregroundStyle(trust.secondaryInk)
        )
        context.draw(resolved, in: pillRect.insetBy(dx: 4, dy: 2))
    }

    private func resolveStatusColor(tag: String?, trust: TrustColors) -> Color {
        guard let lower = tag?.lowercased() else { return trust.cloudBlue }
        if lower.contains("safe") || lower.contains("local") || lower.contains("ok") {
            return trust.safetyGreen
        }
        if lower.contains("vault") || lower.contains("warn") {
            return trust.vaultAmber
        }
        if lower.contains("block") || lower.contains("deny") || lower.contains("err") {
            return trust.dangerRed
        }
        return trust.cloudBlue
    }

    @ViewBuilder
    private func outlineListView(trust: TrustColors) -> some View {
        let labelsById = Dictionary(uniqueKeysWithValues: nodes.map { ($0.nodeId, $0.label) })
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(nodes.enumerated()), id: \.element.id) { idx, node in
                HStack {
                    Text("\(idx + 1). \(node.label)")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(trust.primaryInk)
                    Spacer()
                    if let tag = node.statusTag, !tag.isEmpty {
                        TrustBadgePill(label: tag, tone: .vaultAmber)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(trust.surfaceElevated)
                )
            }

            if !edges.isEmpty {
                Divider().overlay(trust.outlineSubtle)
                ForEach(edges) { edge in
                    let from = labelsById[edge.fromNodeId] ?? edge.fromNodeId
                    let to = labelsById[edge.toNodeId] ?? edge.toNodeId
                    let arrow = edge.directed ? "→" : "↔"
                    let suffix = edge.label.map { " (\($0))" } ?? ""
                    Text("\(from) \(arrow) \(to)\(suffix)")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }
            }
        }
    }
}
