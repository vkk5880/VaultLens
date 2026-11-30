import Foundation
import VaultLensContracts

public struct RedactionSpan: Codable, Sendable, Equatable, Hashable {
    public let startIndex: Int
    public let endIndex: Int
    public let placeholder: String
    public let category: String
    public let originalPreview: String

    public var startOffset: Int { startIndex }
    public var endOffset: Int { endIndex }

    public init(
        startIndex: Int,
        endIndex: Int,
        placeholder: String,
        category: String,
        originalPreview: String = "***"
    ) {
        self.startIndex = startIndex
        self.endIndex = endIndex
        self.placeholder = placeholder
        self.category = category
        self.originalPreview = originalPreview
    }
}

public struct RedactionResult: Codable, Sendable, Equatable, Hashable {
    public let sanitizedText: String
    public let redactions: [RedactionSpan]
    public let rehydrationMap: [String: String]

    public var hasRedactions: Bool { !redactions.isEmpty }

    public init(
        sanitizedText: String,
        redactions: [RedactionSpan],
        rehydrationMap: [String: String]
    ) {
        self.sanitizedText = sanitizedText
        self.redactions = redactions
        self.rehydrationMap = rehydrationMap
    }
}

/// Deterministic 3-pass local PII and credential redaction engine:
/// - Pass 1: Structural & credential extraction (PEM blocks, URLs, API tokens, `Bearer ...`, secret assignments -> `[URL_n]`, `[SECRET_n]`).
/// - Pass 2: Contact & identity scrubbing (emails -> `[EMAIL_n]`, SSNs/cards/account IDs -> `[ID_n]`, phone numbers -> `[PHONE_n]`).
/// - Pass 3: Custom omissions, deterministic placeholder indexing, and single-pass local rehydration.
public struct RedactionEngine: Sendable, Equatable {
    private struct PatternRule {
        let regex: NSRegularExpression
        let category: String
        let prefix: String
        let trimMode: TrimMode
        let minDigits: Int

        init(
            pattern: String,
            options: NSRegularExpression.Options = [],
            category: String,
            prefix: String,
            trimMode: TrimMode = .none,
            minDigits: Int = 0
        ) {
            self.regex = try! NSRegularExpression(pattern: pattern, options: options)
            self.category = category
            self.prefix = prefix
            self.trimMode = trimMode
            self.minDigits = minDigits
        }
    }

    private enum TrimMode {
        case none
        case trailingPunctuation
        case urlBalancedPunctuation
    }

    private struct CandidateMatch {
        let utf16Start: Int
        let utf16End: Int
        let range: Range<String.Index>
        let category: String
        let prefix: String
        let rawSlice: String
    }

    private static let trailingPunctuationChars: Set<Character> = [
        ".", ",", ";", ":", "!", "?", ")", "]", "'", "\""
    ]

    private static let existingPlaceholderRegex = try! NSRegularExpression(
        pattern: #"^(?:Bearer\s+)?\[[A-Z]+_[0-9]+\]$"#,
        options: [.caseInsensitive]
    )

    private static let placeholderTokenRegex = try! NSRegularExpression(
        pattern: #"\[[A-Z]+_[0-9]+\]"#,
        options: []
    )

    // Pass 1 rules: Structural blocks, URLs, API keys/tokens, and secret assignments.
    private static let pass1Rules: [PatternRule] = [
        PatternRule(
            pattern: #"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)"#,
            options: [.caseInsensitive],
            category: "SECRET",
            prefix: "SECRET"
        ),
        PatternRule(
            pattern: #"(?:https?|ftp|file)://[^\s<>"'\]]+"#,
            options: [.caseInsensitive],
            category: "URL",
            prefix: "URL",
            trimMode: .urlBalancedPunctuation
        ),
        PatternRule(
            pattern: #"\bBearer\s+(?!(?:<[^>]+>|\[[A-Z]+_[0-9]+\]|YOUR_[A-Z0-9_]+)\b)[A-Za-z0-9._~+/=-]{6,}"#,
            options: [.caseInsensitive],
            category: "SECRET",
            prefix: "SECRET",
            trimMode: .trailingPunctuation
        ),
        PatternRule(
            pattern: #"\b(?:api[_ -]?key|password|passwd|secret|access[_ -]?token|auth[_ -]?token|token)\s*[:=]\s*(?!(?:""|''|<[^>]+>|\[[A-Z]+_[0-9]+\]|\{[^}]+\}|YOUR_[A-Z0-9_]+|\*+|null|undefined|none|false|true)(?=$|[\s`"',;.)\]]))\S+"#,
            options: [.caseInsensitive],
            category: "SECRET",
            prefix: "SECRET",
            trimMode: .trailingPunctuation
        ),
        PatternRule(
            pattern: #"(?<![A-Za-z0-9_-])(?:AIza[0-9A-Za-z_-]{10,}|sk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,})(?![A-Za-z0-9_-])"#,
            options: [],
            category: "SECRET",
            prefix: "SECRET"
        ),
    ]

    // Pass 2 rules: Emails, SSNs, credit cards, phone numbers, and numeric account IDs.
    private static let pass2Rules: [PatternRule] = [
        PatternRule(
            pattern: #"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b"#,
            options: [.caseInsensitive],
            category: "EMAIL",
            prefix: "EMAIL"
        ),
        PatternRule(
            pattern: #"(?<!\d)\d{3}-\d{2}-\d{4}(?!\d)"#,
            options: [],
            category: "ID",
            prefix: "ID"
        ),
        PatternRule(
            pattern: #"(?<!\d)(?:\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{1,7}|\d{4}[ -]?\d{6}[ -]?\d{5})(?!\d)"#,
            options: [],
            category: "ID",
            prefix: "ID",
            minDigits: 13
        ),
        PatternRule(
            pattern: #"(?<!\w)(?:\+\d{1,3}[ .()-]{0,2})?(?:\(\d{2,4}\)[ .()-]{0,2}|\d{3}[ .-])\d{3}[ .-]\d{4}(?!\w)"#,
            options: [],
            category: "PHONE",
            prefix: "PHONE",
            minDigits: 10
        ),
        PatternRule(
            pattern: #"(?<!\w)\+\d{1,3}(?:[ .()-]{0,2}\d{2,5}){2,4}(?!\w)"#,
            options: [],
            category: "PHONE",
            prefix: "PHONE",
            minDigits: 8
        ),
        PatternRule(
            pattern: #"(?<!\w)\+\d{8,15}\b"#,
            options: [],
            category: "PHONE",
            prefix: "PHONE",
            minDigits: 8
        ),
        PatternRule(
            pattern: #"\b(?:acct|account|iban|routing|ein|ssn|tax[_ -]?id)\s*(?:id|no|number|#|:|=|-)?\s*#?\s*(?=[A-Z0-9-]*\d)[A-Z0-9-]{5,}\b"#,
            options: [.caseInsensitive],
            category: "ID",
            prefix: "ID"
        ),
        PatternRule(
            pattern: #"(?<!\d)\d{9,19}(?!\d)"#,
            options: [],
            category: "ID",
            prefix: "ID",
            minDigits: 9
        ),
    ]

    public init() {}

    /// Scrubs PII and credentials from `rawText` in 3 deterministic local passes,
    /// returning `sanitizedText`, `redactions`, and a `rehydrationMap` for local restoration.
    public static func redact(_ rawText: String, omissions: [String] = []) -> RedactionResult {
        guard !rawText.isEmpty else {
            return RedactionResult(sanitizedText: "", redactions: [], rehydrationMap: [:])
        }

        var accepted: [CandidateMatch] = []

        func overlapsExisting(_ start: Int, _ end: Int) -> Bool {
            accepted.contains { $0.utf16Start < end && start < $0.utf16End }
        }

        func applyRules(_ rules: [PatternRule]) {
            let fullRange = NSRange(location: 0, length: rawText.utf16.count)
            for rule in rules {
                let matches = rule.regex.matches(in: rawText, options: [], range: fullRange)
                for match in matches {
                    guard match.range.location != NSNotFound,
                          let baseRange = Range(match.range, in: rawText) else {
                        continue
                    }

                    let adjustedRange = trimRange(baseRange, in: rawText, mode: rule.trimMode)
                    guard !adjustedRange.isEmpty else { continue }

                    let nsAdjusted = NSRange(adjustedRange, in: rawText)
                    let utf16Start = nsAdjusted.location
                    let utf16End = nsAdjusted.location + nsAdjusted.length
                    guard utf16End > utf16Start else { continue }

                    let slice = String(rawText[adjustedRange])
                    if isAlreadyPlaceholder(slice) {
                        continue
                    }
                    if rule.minDigits > 0 {
                        let digitCount = slice.reduce(into: 0) { count, ch in
                            if ch.isNumber && ch.isASCII { count += 1 }
                        }
                        if digitCount < rule.minDigits {
                            continue
                        }
                    }

                    if !overlapsExisting(utf16Start, utf16End) {
                        accepted.append(
                            CandidateMatch(
                                utf16Start: utf16Start,
                                utf16End: utf16End,
                                range: adjustedRange,
                                category: rule.category,
                                prefix: rule.prefix,
                                rawSlice: slice
                            )
                        )
                    }
                }
            }
        }

        // Pass 1: Structural & credential extraction
        applyRules(pass1Rules)

        // Pass 2: Contact & identity scrubbing
        applyRules(pass2Rules)

        // Pass 3: Custom private omissions + deterministic placeholder indexing
        let fullRange = NSRange(location: 0, length: rawText.utf16.count)
        for omission in omissions.prefix(PublicQuestionGuard.maxOmissions) {
            let trimmed = String(omission.prefix(PublicQuestionGuard.maxOmissionChars))
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }
            let escaped = NSRegularExpression.escapedPattern(for: trimmed)
            guard let omissionRegex = try? NSRegularExpression(pattern: escaped, options: [.caseInsensitive]) else {
                continue
            }
            for match in omissionRegex.matches(in: rawText, options: [], range: fullRange) {
                guard match.range.location != NSNotFound,
                      let range = Range(match.range, in: rawText) else {
                    continue
                }
                let start = match.range.location
                let end = start + match.range.length
                if end > start && !overlapsExisting(start, end) {
                    accepted.append(
                        CandidateMatch(
                            utf16Start: start,
                            utf16End: end,
                            range: range,
                            category: "REDACTED",
                            prefix: "REDACTED",
                            rawSlice: String(rawText[range])
                        )
                    )
                }
            }
        }

        accepted.sort { $0.utf16Start < $1.utf16Start }

        var categoryCounters: [String: Int] = [:]
        var assignedPlaceholdersByValue: [String: String] = [:]
        var rehydrationMap: [String: String] = [:]
        var spans: [RedactionSpan] = []
        spans.reserveCapacity(accepted.count)

        var output = ""
        output.reserveCapacity(rawText.count)
        var cursor = rawText.startIndex

        for item in accepted {
            if item.range.lowerBound > cursor {
                output.append(contentsOf: rawText[cursor..<item.range.lowerBound])
            }

            let dedupKey = "\(item.prefix):\(item.rawSlice)"
            let placeholder: String
            if let existing = assignedPlaceholdersByValue[dedupKey] {
                placeholder = existing
            } else {
                let nextIndex = (categoryCounters[item.prefix] ?? 0) + 1
                categoryCounters[item.prefix] = nextIndex
                let fresh = "[\(item.prefix)_\(nextIndex)]"
                assignedPlaceholdersByValue[dedupKey] = fresh
                rehydrationMap[fresh] = item.rawSlice
                placeholder = fresh
            }

            output.append(contentsOf: placeholder)
            spans.append(
                RedactionSpan(
                    startIndex: item.utf16Start,
                    endIndex: item.utf16End,
                    placeholder: placeholder,
                    category: item.category,
                    originalPreview: maskPreview(item.rawSlice, prefix: item.prefix)
                )
            )
            cursor = item.range.upperBound
        }

        if cursor < rawText.endIndex {
            output.append(contentsOf: rawText[cursor..<rawText.endIndex])
        }

        return RedactionResult(
            sanitizedText: output,
            redactions: spans,
            rehydrationMap: rehydrationMap
        )
    }

    /// Rehydrates placeholders (e.g., `[EMAIL_1]`, `[PHONE_1]`, `[URL_1]`, `[SECRET_1]`, `[ID_1]`)
    /// in `text` using `map` in a single non-cascading pass.
    public static func rehydrate(_ text: String, map: [String: String]) -> String {
        guard !text.isEmpty, !map.isEmpty else { return text }

        let fullRange = NSRange(location: 0, length: text.utf16.count)
        let matches = placeholderTokenRegex.matches(in: text, options: [], range: fullRange)

        var result: String
        if matches.isEmpty {
            result = text
        } else {
            var builder = ""
            builder.reserveCapacity(text.count)
            var cursor = text.startIndex
            for match in matches {
                guard let range = Range(match.range, in: text), range.lowerBound >= cursor else { continue }
                builder.append(contentsOf: text[cursor..<range.lowerBound])
                let token = String(text[range])
                if let replacement = map[token] {
                    builder.append(contentsOf: replacement)
                } else {
                    builder.append(contentsOf: token)
                }
                cursor = range.upperBound
            }
            if cursor < text.endIndex {
                builder.append(contentsOf: text[cursor..<text.endIndex])
            }
            result = builder
        }

        // Also support any custom non-standard placeholder keys if caller passed custom keys in `map`.
        let customKeys = map.keys
            .filter { key in
                guard !key.isEmpty else { return false }
                let nsRange = NSRange(location: 0, length: key.utf16.count)
                guard let m = placeholderTokenRegex.firstMatch(in: key, options: [], range: nsRange) else {
                    return true
                }
                return m.range.location != 0 || m.range.length != nsRange.length
            }
            .sorted { $0.count > $1.count }

        for key in customKeys {
            if let value = map[key], result.contains(key) {
                result = result.replacingOccurrences(of: key, with: value)
            }
        }

        return result
    }

    public func redact(_ rawText: String, omissions: [String] = []) -> RedactionResult {
        Self.redact(rawText, omissions: omissions)
    }

    public func rehydrate(_ text: String, map: [String: String]) -> String {
        Self.rehydrate(text, map: map)
    }

    // MARK: - Internal Helpers

    private static func trimRange(
        _ range: Range<String.Index>,
        in text: String,
        mode: TrimMode
    ) -> Range<String.Index> {
        switch mode {
        case .none:
            return range

        case .trailingPunctuation:
            var end = range.upperBound
            while end > range.lowerBound {
                let prev = text.index(before: end)
                if trailingPunctuationChars.contains(text[prev]) {
                    end = prev
                } else {
                    break
                }
            }
            return range.lowerBound..<end

        case .urlBalancedPunctuation:
            var end = range.upperBound
            while end > range.lowerBound {
                let prev = text.index(before: end)
                let ch = text[prev]
                if ch == ")" {
                    let currentSlice = text[range.lowerBound..<end]
                    let openCount = currentSlice.reduce(into: 0) { if $1 == "(" { $0 += 1 } }
                    let closeCount = currentSlice.reduce(into: 0) { if $1 == ")" { $0 += 1 } }
                    if closeCount > openCount {
                        end = prev
                    } else {
                        break
                    }
                } else if trailingPunctuationChars.contains(ch) {
                    end = prev
                } else {
                    break
                }
            }
            return range.lowerBound..<end
        }
    }

    private static func isAlreadyPlaceholder(_ slice: String) -> Bool {
        let range = NSRange(location: 0, length: slice.utf16.count)
        return existingPlaceholderRegex.firstMatch(in: slice, options: [], range: range) != nil
    }

    private static func maskPreview(_ raw: String, prefix: String) -> String {
        switch prefix {
        case "EMAIL":
            if let atIndex = raw.firstIndex(of: "@"), atIndex > raw.startIndex, let first = raw.first {
                return "\(first)***\(raw[atIndex...])"
            }
            return "***"

        case "URL":
            if let schemeRange = raw.range(of: "://") {
                let afterScheme = raw[schemeRange.upperBound...]
                let authority = afterScheme.split(separator: "/", maxSplits: 1, omittingEmptySubsequences: true).first.map(String.init) ?? ""
                let host = authority.split(separator: "@").last.map(String.init) ?? authority
                if !host.isEmpty {
                    return "\(host)/***"
                }
            }
            return "***"

        case "PHONE", "ID":
            let digits = raw.filter { $0.isNumber && $0.isASCII }
            if digits.count >= 4 {
                return "***\(digits.suffix(4))"
            }
            return "***"

        case "SECRET":
            if raw.hasPrefix("AIza") { return "AIza***" }
            if raw.hasPrefix("sk-") { return "sk-***" }
            if raw.hasPrefix("ghp_") { return "ghp_***" }
            if raw.lowercased().hasPrefix("bearer ") { return "Bearer ***" }
            return "***"

        default:
            return "***"
        }
    }
}
