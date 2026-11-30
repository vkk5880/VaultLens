import Foundation
import VaultLensContracts

public final class NormalFtsIndex: Sendable {
    public static let maxQueryTokens = 16

    private static let ftsReservedWords: Set<String> = [
        "and", "or", "not", "near",
    ]

    public static let englishStopWords: Set<String> = [
        "a", "about", "above", "after", "all", "also", "am", "an", "analyse", "analyze",
        "and", "any", "are", "aren", "as", "at", "be", "because", "been", "before", "being",
        "between", "both", "but", "by", "can", "check", "compare", "could", "couldn", "describe",
        "did", "didn", "do", "does", "doesn", "doing", "don", "down", "during", "each", "explain",
        "find", "for", "from", "get", "give", "had", "hadn", "has", "hasn", "have", "haven",
        "having", "he", "her", "here", "hers", "him", "his", "how", "i", "if", "in", "into",
        "is", "isn", "it", "its", "just", "lets", "list", "look", "me", "more", "most", "much",
        "many", "mustn", "my", "no", "nor", "not", "now", "of", "off", "on", "once", "only",
        "or", "other", "our", "ours", "out", "over", "own", "please", "review", "same", "she",
        "should", "shouldn", "show", "so", "some", "such", "summarise", "summarize", "tell",
        "than", "that", "the", "their", "theirs", "them", "then", "there", "these", "they",
        "this", "those", "through", "to", "too", "under", "until", "up", "us", "very", "was",
        "wasn", "we", "were", "weren", "what", "whats", "when", "where", "which", "while",
        "who", "whom", "why", "will", "with", "won", "would", "wouldn", "you", "your", "yours",
    ]

    private static let cliticPattern: NSRegularExpression = {
        // Strips English clitic suffixes ('s, 're, 've, 'll, 'd, 'm, 't) before token splitting.
        try! NSRegularExpression(pattern: "['’‘](?:s|re|ve|ll|d|m|t)\\b", options: [.caseInsensitive])
    }()

    public let database: VaultLensDatabase

    public init(database: VaultLensDatabase) {
        self.database = database
    }

    /// Sanitizes natural-language questions and arbitrary user input into a crash-proof SQLite FTS5
    /// prefix query (`"token1"* OR "token2"*`), stripping FTS5 syntax-crashing punctuation
    /// (`?`, `*`, `:`, `"`, `(`, `)`, `-`, `'`, `/`, `[`, `]`, `^`) and conversational English stop-words.
    public static func sanitizeFtsQuery(_ rawPrompt: String) -> String {
        let keywords = extractKeywords(rawPrompt)
        guard !keywords.isEmpty else { return "" }

        let safeExpressions = keywords.compactMap { token -> String? in
            let cleaned = keepOnlyWordScalars(token)
            guard !cleaned.isEmpty, !ftsReservedWords.contains(cleaned) else {
                return nil
            }
            return "\"\(cleaned)\"*"
        }
        return safeExpressions.joined(separator: " OR ")
    }

    /// Extracts deduplicated, NFC-normalized, lowercase search keywords from `rawPrompt`.
    public static func extractKeywords(_ rawPrompt: String) -> [String] {
        let normalized = stripClitics(rawPrompt.precomposedStringWithCanonicalMapping)
        guard !normalized.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return []
        }

        let rawTokens = splitWordTokens(normalized)
        guard !rawTokens.isEmpty else { return [] }

        var meaningful: [String] = []
        var seenMeaningful = Set<String>()
        for token in rawTokens {
            let lower = token.lowercased()
            if ftsReservedWords.contains(lower) || englishStopWords.contains(lower) {
                continue
            }
            if !isIndexableToken(lower) {
                continue
            }
            if seenMeaningful.insert(lower).inserted {
                meaningful.append(lower)
                if meaningful.count >= maxQueryTokens {
                    break
                }
            }
        }

        if !meaningful.isEmpty {
            return meaningful
        }

        // Fallback if all words were conversational stop-words except non-reserved 2+ char words
        var fallback: [String] = []
        var seenFallback = Set<String>()
        for token in rawTokens {
            let lower = token.lowercased()
            if ftsReservedWords.contains(lower) || englishStopWords.contains(lower) {
                continue
            }
            if !lower.isEmpty && seenFallback.insert(lower).inserted {
                fallback.append(lower)
                if fallback.count >= maxQueryTokens {
                    break
                }
            }
        }
        return fallback
    }

    public func search(
        query: String,
        profileId: String,
        cloudEligibleOnly: Bool = false,
        limit: Int = 20
    ) throws -> [(record: NormalRecordEntity, snippet: String, score: Double)] {
        let boundedLimit = max(1, min(limit, 100))
        let keywords = Self.extractKeywords(query)
        let sanitized = Self.sanitizeFtsQuery(query)

        if !sanitized.isEmpty {
            let rawHits = try database.queryNormalFts(
                sanitizedMatchQuery: sanitized,
                profileId: profileId,
                cloudEligibleOnly: cloudEligibleOnly,
                limit: max(boundedLimit * 2, 24)
            )
            if !rawHits.isEmpty {
                return Self.rankHits(rawHits, keywords: keywords, limit: boundedLimit)
            }
        }

        if Self.containsCjk(query) && !keywords.isEmpty {
            return try database.queryNormalSubstringFallback(
                keywords: keywords,
                profileId: profileId,
                cloudEligibleOnly: cloudEligibleOnly,
                limit: boundedLimit
            )
        }

        return []
    }

    public func rebuild(profileId: String? = nil) throws {
        try database.rebuildNormalFts(profileId: profileId)
    }

    // MARK: - Unicode & Tokenization Helpers

    internal static func isCjkScalar(_ scalar: Unicode.Scalar) -> Bool {
        let v = scalar.value
        return (0x4E00...0x9FFF).contains(v)     // CJK Unified Ideographs
            || (0x3400...0x4DBF).contains(v)     // CJK Extension A
            || (0x20000...0x2A6DF).contains(v)   // CJK Extension B
            || (0x3040...0x309F).contains(v)     // Hiragana
            || (0x30A0...0x30FF).contains(v)     // Katakana
            || (0xAC00...0xD7AF).contains(v)     // Hangul Syllables
    }

    internal static func containsCjk(_ text: String) -> Bool {
        text.unicodeScalars.contains(where: isCjkScalar)
    }

    internal static func isWordScalar(_ scalar: Unicode.Scalar) -> Bool {
        if CharacterSet.alphanumerics.contains(scalar) {
            return true
        }
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
             .decimalNumber, .letterNumber, .otherNumber,
             .nonspacingMark, .spacingMark, .enclosingMark:
            return true
        default:
            return false
        }
    }

    internal static func isIndexableToken(_ lowerToken: String) -> Bool {
        if lowerToken.isEmpty { return false }
        if lowerToken.count >= 2 { return true }
        if containsCjk(lowerToken) { return true }
        return lowerToken.unicodeScalars.allSatisfy { CharacterSet.decimalDigits.contains($0) }
    }

    internal static func stripClitics(_ input: String) -> String {
        let nsRange = NSRange(input.startIndex..<input.endIndex, in: input)
        return cliticPattern.stringByReplacingMatches(in: input, options: [], range: nsRange, withTemplate: "")
    }

    internal static func splitWordTokens(_ text: String) -> [String] {
        var tokens: [String] = []
        var current = String.UnicodeScalarView()
        for scalar in text.unicodeScalars {
            if isWordScalar(scalar) {
                current.append(scalar)
            } else if !current.isEmpty {
                tokens.append(String(current))
                current.removeAll(keepingCapacity: true)
            }
        }
        if !current.isEmpty {
            tokens.append(String(current))
        }
        return tokens
    }

    private static func keepOnlyWordScalars(_ token: String) -> String {
        var out = String.UnicodeScalarView()
        for scalar in token.unicodeScalars where isWordScalar(scalar) {
            out.append(scalar)
        }
        return String(out)
    }

    private static func rankHits(
        _ hits: [(record: NormalRecordEntity, snippet: String, score: Double)],
        keywords: [String],
        limit: Int
    ) -> [(record: NormalRecordEntity, snippet: String, score: Double)] {
        guard keywords.count > 1 else {
            return Array(hits.prefix(limit))
        }

        let rescored = hits.map { entry -> (record: NormalRecordEntity, snippet: String, score: Double, matchedCount: Int) in
            let normTitle = entry.record.title.precomposedStringWithCanonicalMapping.lowercased()
            let normHaystack = "\(entry.record.title)\n\(entry.record.markdownBody)\n\(entry.record.tags.joined(separator: " "))"
                .precomposedStringWithCanonicalMapping
                .lowercased()
            let matchedCount = keywords.filter { normHaystack.contains($0) }.count
            let titleCount = keywords.filter { normTitle.contains($0) }.count
            let coverageBoost = Double(matchedCount) + (Double(titleCount) * 0.25)
            return (
                record: entry.record,
                snippet: entry.snippet,
                score: entry.score + coverageBoost,
                matchedCount: matchedCount
            )
        }

        return rescored
            .sorted { lhs, rhs in
                if lhs.matchedCount != rhs.matchedCount {
                    return lhs.matchedCount > rhs.matchedCount
                }
                if lhs.score != rhs.score {
                    return lhs.score > rhs.score
                }
                return lhs.record.updatedAt > rhs.record.updatedAt
            }
            .prefix(limit)
            .map { (record: $0.record, snippet: $0.snippet, score: $0.score) }
    }
}
