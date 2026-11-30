import Foundation
import SwiftUI
import UIKit
import VaultLensContracts
import VaultLensPolicy

/// Parsed block segments emitted by `SafeMarkdownBlockSplitter`.
public enum SafeMarkdownSegment: Sendable, Equatable, Identifiable {
    case heading(id: String, level: Int, text: String)
    case paragraph(id: String, text: String)
    case bulletList(id: String, items: [String])
    case numberedList(id: String, items: [(number: Int, text: String)])
    case blockquote(id: String, text: String)
    case codeBlock(id: String, language: String?, code: String)
    case mermaidDiagram(id: String, diagram: ParsedMermaidDiagram, rawSource: String)
    case table(id: String, headers: [String], rows: [[String]])
    case divider(id: String)

    public var id: String {
        switch self {
        case .heading(let id, _, _),
             .paragraph(let id, _),
             .bulletList(let id, _),
             .numberedList(let id, _),
             .blockquote(let id, _),
             .codeBlock(let id, _, _),
             .mermaidDiagram(let id, _, _),
             .table(let id, _, _),
             .divider(let id):
            return id
        }
    }

    public static func == (lhs: SafeMarkdownSegment, rhs: SafeMarkdownSegment) -> Bool {
        switch (lhs, rhs) {
        case (.heading(let i1, let l1, let t1), .heading(let i2, let l2, let t2)):
            return i1 == i2 && l1 == l2 && t1 == t2
        case (.paragraph(let i1, let t1), .paragraph(let i2, let t2)):
            return i1 == i2 && t1 == t2
        case (.bulletList(let i1, let a1), .bulletList(let i2, let a2)):
            return i1 == i2 && a1 == a2
        case (.numberedList(let i1, let a1), .numberedList(let i2, let a2)):
            guard i1 == i2, a1.count == a2.count else { return false }
            return zip(a1, a2).allSatisfy { $0.number == $1.number && $0.text == $1.text }
        case (.blockquote(let i1, let t1), .blockquote(let i2, let t2)):
            return i1 == i2 && t1 == t2
        case (.codeBlock(let i1, let l1, let c1), .codeBlock(let i2, let l2, let c2)):
            return i1 == i2 && l1 == l2 && c1 == c2
        case (.mermaidDiagram(let i1, let d1, let r1), .mermaidDiagram(let i2, let d2, let r2)):
            return i1 == i2 && d1 == d2 && r1 == r2
        case (.table(let i1, let h1, let r1), .table(let i2, let h2, let r2)):
            return i1 == i2 && h1 == h2 && r1 == r2
        case (.divider(let i1), .divider(let i2)):
            return i1 == i2
        default:
            return false
        }
    }
}

/// Deterministic Markdown block parser splitting sanitized Markdown into prose, lists, tables,
/// fenced code blocks, and inline ```mermaid``` diagrams.
public enum SafeMarkdownBlockSplitter {
    private static let tableSeparatorRegex = try! NSRegularExpression(
        pattern: #"^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$"#,
        options: []
    )
    private static let numberedItemRegex = try! NSRegularExpression(
        pattern: #"^\s*(\d+)\.\s+(.*)$"#,
        options: []
    )
    private static let horizontalRuleRegex = try! NSRegularExpression(
        pattern: #"^\s*(?:---+|\*\*\*+|___+)\s*$"#,
        options: []
    )

    public static func split(_ rawMarkdown: String) -> [SafeMarkdownSegment] {
        guard !rawMarkdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return []
        }
        let normalized = rawMarkdown
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.components(separatedBy: "\n")

        var segments: [SafeMarkdownSegment] = []
        var idx = 0
        var blockCounter = 0

        func nextId(_ prefix: String) -> String {
            defer { blockCounter += 1 }
            return "\(prefix)_\(blockCounter)"
        }

        while idx < lines.count {
            let line = lines[idx]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                idx += 1
                continue
            }

            // 1. Fenced code block or inline ```mermaid``` diagram
            if trimmed.hasPrefix("```") {
                let fenceInfo = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                let langToken = fenceInfo.split(separator: " ", maxSplits: 1).first.map { String($0).lowercased() }
                let titleHint: String? = {
                    let parts = fenceInfo.split(separator: " ", maxSplits: 1)
                    return parts.count > 1 ? String(parts[1]).trimmingCharacters(in: .whitespaces) : nil
                }()

                var bodyLines: [String] = []
                idx += 1
                while idx < lines.count && !lines[idx].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                    bodyLines.append(lines[idx])
                    idx += 1
                }
                let hasClosing = idx < lines.count && lines[idx].trimmingCharacters(in: .whitespaces).hasPrefix("```")
                if hasClosing { idx += 1 }

                let codeContent = bodyLines.joined(separator: "\n")
                if hasClosing,
                   (langToken == "mermaid" || langToken == "diagram"),
                   let parsedDiagram = MermaidDiagramParser.parse(codeContent, titleHint: titleHint) {
                    segments.append(.mermaidDiagram(
                        id: nextId("mermaid"),
                        diagram: parsedDiagram,
                        rawSource: codeContent
                    ))
                } else {
                    segments.append(.codeBlock(
                        id: nextId("code"),
                        language: (langToken?.isEmpty == false) ? langToken : nil,
                        code: codeContent
                    ))
                }
                continue
            }

            // 2. Markdown Pipe Table
            if trimmed.hasPrefix("|") && trimmed.contains("|") {
                var parsedRows: [[String]] = []
                while idx < lines.count {
                    let candidate = lines[idx].trimmingCharacters(in: .whitespaces)
                    guard candidate.hasPrefix("|") && candidate.contains("|") else { break }
                    let nsRange = NSRange(candidate.startIndex..<candidate.endIndex, in: candidate)
                    if tableSeparatorRegex.firstMatch(in: candidate, options: [], range: nsRange) == nil {
                        let inner = candidate.trimmingCharacters(in: CharacterSet(charactersIn: "|"))
                        let cells = inner.components(separatedBy: "|").map {
                            $0.trimmingCharacters(in: .whitespaces)
                        }
                        parsedRows.append(cells)
                    }
                    idx += 1
                }
                if let firstRow = parsedRows.first {
                    let dataRows = Array(parsedRows.dropFirst())
                    segments.append(.table(
                        id: nextId("tbl"),
                        headers: firstRow,
                        rows: dataRows
                    ))
                }
                continue
            }

            // 3. Horizontal rule
            let hrRange = NSRange(line.startIndex..<line.endIndex, in: line)
            if horizontalRuleRegex.firstMatch(in: line, options: [], range: hrRange) != nil {
                segments.append(.divider(id: nextId("hr")))
                idx += 1
                continue
            }

            // 4. Heading (# .. ######)
            if trimmed.hasPrefix("#") {
                let hashes = trimmed.prefix(while: { $0 == "#" })
                let after = trimmed.dropFirst(hashes.count)
                if (1...6).contains(hashes.count), after.first == " " {
                    segments.append(.heading(
                        id: nextId("h"),
                        level: hashes.count,
                        text: after.trimmingCharacters(in: .whitespaces)
                    ))
                    idx += 1
                    continue
                }
            }

            // 5. Blockquote (> ...)
            if trimmed.hasPrefix(">") {
                var quoteLines: [String] = []
                while idx < lines.count {
                    let qLine = lines[idx].trimmingCharacters(in: .whitespaces)
                    guard qLine.hasPrefix(">") else { break }
                    let stripped = qLine.dropFirst().trimmingCharacters(in: .whitespaces)
                    quoteLines.append(stripped)
                    idx += 1
                }
                segments.append(.blockquote(id: nextId("quote"), text: quoteLines.joined(separator: "\n")))
                continue
            }

            // 6. Bulleted list (- or * )
            if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") {
                var items: [String] = []
                while idx < lines.count {
                    let bLine = lines[idx].trimmingCharacters(in: .whitespaces)
                    guard bLine.hasPrefix("- ") || bLine.hasPrefix("* ") else { break }
                    items.append(String(bLine.dropFirst(2)).trimmingCharacters(in: .whitespaces))
                    idx += 1
                }
                segments.append(.bulletList(id: nextId("ul"), items: items))
                continue
            }

            // 7. Numbered list (1. ...)
            if let numMatch = matchNumberedItem(line) {
                var items: [(number: Int, text: String)] = [numMatch]
                idx += 1
                while idx < lines.count, let nextMatch = matchNumberedItem(lines[idx]) {
                    items.append(nextMatch)
                    idx += 1
                }
                segments.append(.numberedList(id: nextId("ol"), items: items))
                continue
            }

            // 8. Prose paragraph (collect consecutive plain lines)
            var paragraphLines: [String] = []
            while idx < lines.count {
                let pLine = lines[idx]
                let pTrimmed = pLine.trimmingCharacters(in: .whitespaces)
                if pTrimmed.isEmpty
                    || pTrimmed.hasPrefix("```")
                    || (pTrimmed.hasPrefix("|") && pTrimmed.contains("|"))
                    || pTrimmed.hasPrefix("#")
                    || pTrimmed.hasPrefix(">")
                    || pTrimmed.hasPrefix("- ")
                    || pTrimmed.hasPrefix("* ")
                    || matchNumberedItem(pLine) != nil {
                    break
                }
                let pRange = NSRange(pLine.startIndex..<pLine.endIndex, in: pLine)
                if horizontalRuleRegex.firstMatch(in: pLine, options: [], range: pRange) != nil {
                    break
                }
                paragraphLines.append(pTrimmed)
                idx += 1
            }
            if !paragraphLines.isEmpty {
                segments.append(.paragraph(id: nextId("p"), text: paragraphLines.joined(separator: " ")))
            } else {
                idx += 1
            }
        }

        return segments
    }

    private static func matchNumberedItem(_ line: String) -> (number: Int, text: String)? {
        let nsRange = NSRange(line.startIndex..<line.endIndex, in: line)
        guard let m = numberedItemRegex.firstMatch(in: line, options: [], range: nsRange),
              m.numberOfRanges >= 3,
              let r1 = Range(m.range(at: 1), in: line),
              let r2 = Range(m.range(at: 2), in: line),
              let num = Int(line[r1]) else {
            return nil
        }
        return (num, String(line[r2]).trimmingCharacters(in: .whitespaces))
    }
}

/// Safe SwiftUI Markdown renderer (zero `WKWebView`, zero raw HTML/script execution, zero remote media loads).
/// Sanitizes all inline spans via `SafeContentPolicy.sanitizeMarkdown`, renders inline ```mermaid``` fences
/// through `ResponseDiagramCard`'s native `Canvas`, and gates external `https://` links behind user confirmation.
public struct SafeMarkdownView: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.openURL) private var systemOpenURL

    public let markdown: String
    public let isDeviceOnly: Bool
    public let onInternalSourceTap: ((String) -> Void)?
    public let onExternalUrlConfirmed: ((URL) -> Void)?

    @State private var copiedBlockId: String?
    @State private var pendingExternalURL: URL?

    public init(
        markdown: String,
        isDeviceOnly: Bool = true,
        onInternalSourceTap: ((String) -> Void)? = nil,
        onExternalUrlConfirmed: ((URL) -> Void)? = nil
    ) {
        self.markdown = markdown
        self.isDeviceOnly = isDeviceOnly
        self.onInternalSourceTap = onInternalSourceTap
        self.onExternalUrlConfirmed = onExternalUrlConfirmed
    }

    private var segments: [SafeMarkdownSegment] {
        SafeMarkdownBlockSplitter.split(markdown)
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        VStack(alignment: .leading, spacing: 10) {
            ForEach(segments) { segment in
                renderSegment(segment, trust: trust)
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            handleLinkActivation(url)
        })
        .alert(
            "Open External Website?",
            isPresented: Binding(
                get: { pendingExternalURL != nil },
                set: { if !$0 { pendingExternalURL = nil } }
            ),
            presenting: pendingExternalURL
        ) { targetURL in
            Button("Cancel", role: .cancel) {
                pendingExternalURL = nil
            }
            Button("Open in Safari") {
                pendingExternalURL = nil
                if let onExternalUrlConfirmed {
                    onExternalUrlConfirmed(targetURL)
                } else {
                    systemOpenURL(targetURL)
                }
            }
        } message: { targetURL in
            Text("VaultLens will open \(targetURL.absoluteString) outside the app.")
        }
    }

    // MARK: - Segment Rendering

    @ViewBuilder
    private func renderSegment(_ segment: SafeMarkdownSegment, trust: TrustColors) -> some View {
        switch segment {
        case .heading(_, let level, let text):
            Text(formatInlineAttributed(text))
                .font(headingFont(for: level))
                .foregroundStyle(trust.primaryInk)
                .textSelection(.enabled)

        case .paragraph(_, let text):
            Text(formatInlineAttributed(text))
                .font(.body)
                .foregroundStyle(trust.primaryInk)
                .textSelection(.enabled)

        case .bulletList(_, let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("•")
                            .font(.body.weight(.bold))
                            .foregroundStyle(trust.safetyGreen)
                        Text(formatInlineAttributed(item))
                            .font(.body)
                            .foregroundStyle(trust.primaryInk)
                            .textSelection(.enabled)
                    }
                }
            }

        case .numberedList(_, let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, entry in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text("\(entry.number).")
                            .font(.subheadline.monospacedDigit().weight(.semibold))
                            .foregroundStyle(trust.safetyGreen)
                        Text(formatInlineAttributed(entry.text))
                            .font(.body)
                            .foregroundStyle(trust.primaryInk)
                            .textSelection(.enabled)
                    }
                }
            }

        case .blockquote(_, let text):
            HStack(spacing: 10) {
                RoundedRectangle(cornerRadius: 2, style: .continuous)
                    .fill(trust.safetyGreen)
                    .frame(width: 3)
                Text(formatInlineAttributed(text))
                    .font(.subheadline)
                    .foregroundStyle(trust.secondaryInk)
                    .padding(.vertical, 4)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .background(
                RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(trust.surfaceElevated)
            )

        case .codeBlock(let blockId, let language, let code):
            VStack(alignment: .leading, spacing: 0) {
                HStack {
                    Text((language?.isEmpty == false ? language! : "code").uppercased())
                        .font(.caption2.monospaced().weight(.semibold))
                        .foregroundStyle(trust.secondaryInk)
                    Spacer()
                    Button {
                        UIPasteboard.general.string = code
                        copiedBlockId = blockId
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: copiedBlockId == blockId ? "checkmark" : "doc.on.doc")
                            Text(copiedBlockId == blockId ? "Copied" : "Copy")
                        }
                        .font(.caption2.weight(.semibold))
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(copiedBlockId == blockId ? trust.safetyGreen : trust.cloudBlue)
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(trust.surfaceGrouped)

                ScrollView(.horizontal, showsIndicators: true) {
                    Text(code)
                        .font(.system(.caption, design: .monospaced))
                        .foregroundStyle(trust.primaryInk)
                        .textSelection(.enabled)
                        .padding(12)
                }
                .background(trust.surfaceElevated)
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(trust.outlineSubtle, lineWidth: 1)
            )

        case .mermaidDiagram(_, let diagram, _):
            ResponseDiagramCard(parsedMermaid: diagram)

        case .table(_, let headers, let rows):
            ScrollView(.horizontal, showsIndicators: true) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 0) {
                        ForEach(Array(headers.enumerated()), id: \.offset) { _, header in
                            Text(formatInlineAttributed(header))
                                .font(.caption.weight(.bold))
                                .foregroundStyle(trust.primaryInk)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 8)
                                .frame(minWidth: 100, maxWidth: 200, alignment: .leading)
                        }
                    }
                    .background(trust.surfaceGrouped)

                    ForEach(Array(rows.enumerated()), id: \.offset) { rIdx, row in
                        Divider().overlay(trust.outlineSubtle)
                        HStack(spacing: 0) {
                            ForEach(0..<headers.count, id: \.self) { cIdx in
                                let cell = cIdx < row.count ? row[cIdx] : ""
                                Text(formatInlineAttributed(cell))
                                    .font(.caption)
                                    .foregroundStyle(trust.primaryInk)
                                    .padding(.horizontal, 10)
                                    .padding(.vertical, 7)
                                    .frame(minWidth: 100, maxWidth: 200, alignment: .leading)
                            }
                        }
                        .background(rIdx.isMultiple(of: 2) ? trust.surfaceCard : trust.surfaceElevated.opacity(0.45))
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(trust.outlineSubtle, lineWidth: 1)
            )

        case .divider:
            Divider().overlay(trust.outlineSubtle)
        }
    }

    // MARK: - Inline Sanitization & Link Policy

    private func formatInlineAttributed(_ rawLine: String) -> AttributedString {
        let sanitized = SafeContentPolicy.sanitizeMarkdown(
            rawLine,
            deviceOnly: isDeviceOnly,
            hostConfirmed: !isDeviceOnly
        )
        let options = AttributedString.MarkdownParsingOptions(
            interpretedSyntax: .inlineOnlyPreservingWhitespace
        )
        if let parsed = try? AttributedString(markdown: sanitized.safeMarkdown, options: options) {
            return parsed
        }
        return AttributedString(sanitized.safeMarkdown)
    }

    private func handleLinkActivation(_ url: URL) -> OpenURLAction.Result {
        let raw = url.absoluteString
        let linkDecision = SafeContentPolicy.evaluateUrl(
            raw,
            deviceOnly: isDeviceOnly,
            hostConfirmed: !isDeviceOnly
        )
        if linkDecision.isInternalSource, let href = linkDecision.resolvedHref {
            onInternalSourceTap?(href)
            return .handled
        }
        guard !isDeviceOnly,
              linkDecision.isClickable,
              let safeHref = linkDecision.resolvedHref,
              let verifiedURL = URL(string: safeHref) else {
            return .discarded
        }
        pendingExternalURL = verifiedURL
        return .handled
    }

    private func headingFont(for level: Int) -> Font {
        switch level {
        case 1:
            return .title2.weight(.bold)
        case 2:
            return .title3.weight(.bold)
        case 3:
            return .headline
        default:
            return .subheadline.weight(.semibold)
        }
    }
}
