import Foundation
import VaultLensContracts
import VaultLensPolicy

public enum RequestIntentKind: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case analyticsCsv = "ANALYTICS_CSV"
    case noteLookup = "NOTE_LOOKUP"
    case generalReasoning = "GENERAL_REASONING"
    case webCurrentEvents = "WEB_CURRENT_EVENTS"
    case vaultSynthesis = "VAULT_SYNTHESIS"
}

public enum PromptSensitivityLevel: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case publicSafe = "PUBLIC"
    case privateWorkspace = "PRIVATE"
    case secretRestricted = "SECRET"
}

public struct LocalPromptClassification: Codable, Sendable, Equatable, Hashable {
    public let intent: RequestIntentKind
    public let needsRetrieval: Bool
    public let needsAnalytics: Bool
    public let needsGroundedWebSearch: Bool
    public let requestsVisualArtifact: Bool
    public let sensitivity: PromptSensitivityLevel
    public let searchKeywords: [String]

    public init(
        intent: RequestIntentKind,
        needsRetrieval: Bool,
        needsAnalytics: Bool,
        needsGroundedWebSearch: Bool,
        requestsVisualArtifact: Bool,
        sensitivity: PromptSensitivityLevel,
        searchKeywords: [String]
    ) {
        self.intent = intent
        self.needsRetrieval = needsRetrieval
        self.needsAnalytics = needsAnalytics
        self.needsGroundedWebSearch = needsGroundedWebSearch
        self.requestsVisualArtifact = requestsVisualArtifact
        self.sensitivity = sensitivity
        self.searchKeywords = searchKeywords
    }
}

/// Pure, zero-network local prompt classifier determining intent (CSV/Decimal analytics,
/// workspace note lookup, general reasoning, live web current events, or Vault synthesis),
/// sensitivity, and sanitized FTS5 search keywords.
public enum LocalRequestClassifier {
    private static let tokenRegex = try! NSRegularExpression(
        pattern: #"[\p{L}\p{N}_-]+"#,
        options: []
    )

    private static let hasDigitRegex = try! NSRegularExpression(
        pattern: #"\d"#,
        options: []
    )

    private static let currentEventPhrases: [String] = [
        "today", "latest", "current", "news", "weather", "forecast",
        "live", "right now", "currently", "stock price", "exchange rate",
        "headline", "headlines", "breaking", "this week"
    ]

    private static let contextualCurrentWords: Set<String> = [
        "2026", "2027", "price", "prices", "score", "scores", "election", "market"
    ]

    private static let liveWebDomainCues: [String] = [
        "today", "latest", "news", "weather", "forecast", "live",
        "right now", "currently", "stock", "stocks", "crypto", "bitcoin",
        "exchange rate", "headline", "headlines"
    ]

    private static let personalCorpusTokens: Set<String> = [
        "my", "mine", "our", "note", "notes", "receipt", "receipts",
        "dataset", "datasets", "csv", "tsv", "spreadsheet", "pdf",
        "vault", "attached", "attachment", "file", "files",
        "document", "documents", "record", "records", "workspace"
    ]

    private static let analyticsCues: [String] = [
        "csv", "tsv", "spreadsheet", "dataset", "sum", "total",
        "average", "avg", "mean", "median", "min", "max", "minimum", "maximum",
        "rows", "columns", "column", "group by", "breakdown", "kpi",
        "revenue", "expense", "expenses", "spending", "budget", "profit"
    ]

    private static let visualArtifactCues: [String] = [
        "chart", "graph", "plot", "bar chart", "line chart", "donut",
        "diagram", "flowchart", "sequence diagram", "table", "kpi", "compare", "comparison"
    ]

    private static let noteLookupCues: [String] = [
        "note", "notes", "document", "documents", "receipt", "receipts",
        "record", "records", "file", "files", "pdf", "summarize", "summary",
        "workspace", "saved", "wrote", "captured"
    ]

    private static let secretCues: [String] = [
        "password", "passphrase", "secret", "api key", "api_key",
        "private key", "seed phrase", "recovery key", "bearer "
    ]

    private static let stopWords: Set<String> = [
        "the", "and", "for", "with", "from", "into", "onto", "about", "above", "below",
        "under", "over", "between", "what", "when", "where", "which", "who", "whom",
        "whose", "why", "how", "are", "was", "were", "been", "being", "have", "has",
        "had", "does", "did", "can", "could", "would", "should", "will", "shall",
        "may", "might", "must", "this", "that", "these", "those", "there", "their",
        "them", "they", "your", "ours", "our", "mine", "please", "tell", "show",
        "give", "find", "explain", "analyze", "compare", "summarize", "summary",
        "just", "also", "very", "more", "most", "some", "any", "all", "each", "both"
    ]

    public static func classify(
        prompt: String,
        hasCsvContext: Bool = false,
        vaultUnlocked: Bool = false
    ) -> LocalPromptClassification {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = trimmed.lowercased()
        let tokens = extractTokens(from: lower)
        let tokenSet = Set(tokens)

        let mentionsSecret = secretCues.contains { lower.contains($0) }
        let mentionsVault = tokenSet.contains("vault") || mentionsSecret
        let hasPersonalCorpusCue = vaultUnlocked
            || hasCsvContext
            || tokens.contains(where: { personalCorpusTokens.contains($0) })

        let hasAnalyticsKeyword = analyticsCues.contains { containsCue(in: lower, cue: $0) }
        let requestsVisual = visualArtifactCues.contains { containsCue(in: lower, cue: $0) }
        let needsAnalytics = hasCsvContext || hasAnalyticsKeyword

        let hasStrongCurrent = currentEventPhrases.contains { containsWordBoundaryPhrase(in: lower, phrase: $0) }
        let hasLiveWebCue = liveWebDomainCues.contains { containsWordBoundaryPhrase(in: lower, phrase: $0) }
        let hasContextualCurrent = tokens.contains(where: { contextualCurrentWords.contains($0) }) && hasLiveWebCue
        let needsGroundedWeb = !hasPersonalCorpusCue && !mentionsSecret && (hasStrongCurrent || hasContextualCurrent)

        let hasNoteCue = noteLookupCues.contains { containsCue(in: lower, cue: $0) }
            || tokens.contains(where: { personalCorpusTokens.contains($0) })
        let needsRetrieval = !needsGroundedWeb && (needsAnalytics || vaultUnlocked || hasNoteCue)

        let intent: RequestIntentKind
        if vaultUnlocked && (mentionsVault || hasPersonalCorpusCue) && !needsAnalytics {
            intent = .vaultSynthesis
        } else if needsAnalytics {
            intent = .analyticsCsv
        } else if needsGroundedWeb {
            intent = .webCurrentEvents
        } else if hasNoteCue || hasPersonalCorpusCue {
            intent = .noteLookup
        } else {
            intent = .generalReasoning
        }

        let sensitivity: PromptSensitivityLevel
        if mentionsSecret {
            sensitivity = .secretRestricted
        } else if vaultUnlocked || hasPersonalCorpusCue {
            sensitivity = .privateWorkspace
        } else {
            sensitivity = .publicSafe
        }

        let candidateTokens = deduplicatePreservingOrder(
            tokens.filter { token in
                token.count >= 3 || (token.count == 2 && containsDigit(token))
            }
        )
        let nonStopTokens = candidateTokens.filter { !stopWords.contains($0) }
        let keywords = Array((nonStopTokens.isEmpty ? candidateTokens : nonStopTokens).prefix(8))

        return LocalPromptClassification(
            intent: intent,
            needsRetrieval: needsRetrieval,
            needsAnalytics: needsAnalytics,
            needsGroundedWebSearch: needsGroundedWeb,
            requestsVisualArtifact: requestsVisual,
            sensitivity: sensitivity,
            searchKeywords: keywords
        )
    }

    private static func extractTokens(from lowerText: String) -> [String] {
        let nsRange = NSRange(lowerText.startIndex..<lowerText.endIndex, in: lowerText)
        return tokenRegex.matches(in: lowerText, options: [], range: nsRange).compactMap { match in
            guard let range = Range(match.range, in: lowerText) else { return nil }
            return String(lowerText[range])
        }
    }

    private static func containsDigit(_ token: String) -> Bool {
        let nsRange = NSRange(token.startIndex..<token.endIndex, in: token)
        return hasDigitRegex.firstMatch(in: token, options: [], range: nsRange) != nil
    }

    private static func containsCue(in lowerText: String, cue: String) -> Bool {
        if cue.contains(" ") {
            return lowerText.contains(cue)
        }
        return containsWordBoundaryPhrase(in: lowerText, phrase: cue)
    }

    private static func containsWordBoundaryPhrase(in lowerText: String, phrase: String) -> Bool {
        let escaped = NSRegularExpression.escapedPattern(for: phrase)
        guard let regex = try? NSRegularExpression(
            pattern: #"(?<![\p{L}\p{N}_])"# + escaped + #"(?![\p{L}\p{N}_])"#,
            options: []
        ) else {
            return lowerText.contains(phrase)
        }
        let nsRange = NSRange(lowerText.startIndex..<lowerText.endIndex, in: lowerText)
        return regex.firstMatch(in: lowerText, options: [], range: nsRange) != nil
    }

    private static func deduplicatePreservingOrder(_ items: [String]) -> [String] {
        var seen = Set<String>()
        var ordered: [String] = []
        ordered.reserveCapacity(items.count)
        for item in items where seen.insert(item).inserted {
            ordered.append(item)
        }
        return ordered
    }
}
