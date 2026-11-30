import Foundation
import VaultLensContracts
import VaultLensPolicy

/// Generates concise, privacy-respecting thread titles with deterministic instant local derivation
/// (`deriveFastTitle`) and asynchronous Apple Intelligence / scrubbed Gemini Cloud refinement (`generateAiTitle`).
public enum SmartTitleGenerator {
    public static let defaultFallbackTitle = "New Chat"
    public static let defaultMaxWords = 6
    public static let defaultMaxChars = 48
    public static let minValidAiTitleChars = 2
    public static let maxValidAiTitleChars = 56
    public static let maxPromptSnippetChars = 360

    public static let titlePromptInstruction =
        "Generate a concise 3 to 6 word title summarizing the user's topic. Output plain text only, with no quotes, no markdown, and no trailing period."

    public static let onDeviceSystemPrompt =
        "Output only a short 3-6 word plain-text title."

    public static let cloudSystemInstruction =
        "Output only a concise 3-6 word plain-text title without quotes or markdown."

    // Ordered longest-first so compound prefixes ("can you please") match before shorter prefixes ("can you").
    private static let leadingFillerPhrases: [String] = [
        "can you please",
        "could you please",
        "tell me about",
        "can you",
        "could you",
        "what is",
        "what are",
        "how do i",
        "summarize",
        "explain",
        "please",
    ]

    private static let codeFenceHeaderRegex = try! NSRegularExpression(
        pattern: #"```[A-Za-z0-9_+.-]*"#,
        options: []
    )

    private static let markdownLinkRegex = try! NSRegularExpression(
        pattern: #"!?\[([^\]]*)\]\([^)]*\)"#,
        options: []
    )

    private static let aiTitleLabelPrefixRegex = try! NSRegularExpression(
        pattern: #"^(?:title|topic|subject)\s*:\s*"#,
        options: [.caseInsensitive]
    )

    private static let surroundingPunctuationCharacters = CharacterSet(
        charactersIn: "\"'“”‘’.,;:!?-–—"
    )

    /// Deterministically derives a clean, concise chat title synchronously with zero latency or network calls.
    public static func deriveFastTitle(
        from rawText: String,
        fallback: String = SmartTitleGenerator.defaultFallbackTitle,
        maxWords: Int = SmartTitleGenerator.defaultMaxWords,
        maxChars: Int = SmartTitleGenerator.defaultMaxChars
    ) -> String {
        let effectiveMaxWords = max(1, maxWords)
        let effectiveMaxChars = max(1, maxChars)

        var text = stripMarkupAndFormatting(from: rawText)
        text = collapseWhitespace(text)
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: surroundingPunctuationCharacters)
            .trimmingCharacters(in: .whitespacesAndNewlines)

        guard !text.isEmpty else {
            return fallback
        }

        text = stripLeadingFillerPhrases(from: text)
        text = text
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: surroundingPunctuationCharacters)
            .trimmingCharacters(in: .whitespacesAndNewlines)

        guard !text.isEmpty, containsMeaningfulCharacter(text) else {
            return fallback
        }

        let words = text
            .split(whereSeparator: { $0.isWhitespace })
            .prefix(effectiveMaxWords)
            .map { token in
                String(token).trimmingCharacters(in: CharacterSet(charactersIn: "\"'“”‘’`"))
            }
            .filter { !$0.isEmpty }

        guard !words.isEmpty else {
            return fallback
        }

        var candidate = words.joined(separator: " ")
            .trimmingCharacters(in: CharacterSet(charactersIn: ".,;:!?\"'“”‘’"))
            .trimmingCharacters(in: .whitespacesAndNewlines)

        if candidate.count > effectiveMaxChars {
            candidate = clipToMaxChars(candidate, maxChars: effectiveMaxChars)
        }

        candidate = candidate
            .trimmingCharacters(in: CharacterSet(charactersIn: ".,;:!?\"'“”‘’-–—"))
            .trimmingCharacters(in: .whitespacesAndNewlines)

        guard !candidate.isEmpty, containsMeaningfulCharacter(candidate) else {
            return fallback
        }

        return capitalizeFirstCharacter(candidate)
    }

    /// Builds a bounded plain-text title prompt for on-device or scrubbed cloud title generation.
    public static func buildTitlePrompt(for userText: String) -> String {
        let cleaned = collapseWhitespace(stripMarkupAndFormatting(from: userText))
        let clipped = cleaned.count > maxPromptSnippetChars
            ? String(cleaned.prefix(maxPromptSnippetChars)).trimmingCharacters(in: .whitespacesAndNewlines)
            : cleaned
        return "\(titlePromptInstruction)\n\nUser topic: \(clipped)"
    }

    /// Generates an AI-refined chat title, preferring on-device Apple Intelligence first, then policy-brokered
    /// redacted cloud inference when permitted (`!isDeviceOnly && !isProtected`), and always falling back cleanly
    /// to `deriveFastTitle(from:fallback:)`.
    public static func generateAiTitle(
        for rawText: String,
        fallback: String = SmartTitleGenerator.defaultFallbackTitle,
        isDeviceOnly: Bool = true,
        isProtected: Bool = false,
        modelName: String = CloudModelAllowlist.defaultLightweightModel,
        opContext: OperationContext? = nil,
        onDeviceManager: OnDeviceFoundationModelManager = OnDeviceFoundationModelManager(),
        cloudAdapter: HybridInferenceAdapter? = nil
    ) async -> String {
        let fast = deriveFastTitle(from: rawText, fallback: fallback)

        if Task.isCancelled {
            return fast
        }

        let trimmedInput = rawText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedInput.isEmpty else {
            return fast
        }

        if onDeviceManager.currentStatus().isFoundationModelAvailable {
            do {
                if let localTitle = try await onDeviceManager.generateOnDevice(
                    systemPrompt: onDeviceSystemPrompt,
                    userPrompt: buildTitlePrompt(for: rawText)
                ),
                   let sanitizedLocal = sanitizeAiGeneratedTitle(localTitle, enforceStrictBounds: true) {
                    return sanitizedLocal
                }
            } catch {
                return fast
            }
        } else if !isDeviceOnly && !isProtected, let opContext, let cloudAdapter {
            let scrubbed = RedactionEngine.redact(rawText).sanitizedText
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard !scrubbed.isEmpty else {
                return fast
            }

            let request = HybridCloudCallRequest(
                context: opContext,
                modelName: CloudModelAllowlist.resolve(modelName),
                systemInstruction: cloudSystemInstruction,
                promptText: buildTitlePrompt(for: scrubbed),
                recordPolicies: [],
                vaultActive: false,
                humanConfirmed: true
            )

            do {
                let result = try await cloudAdapter.generate(request)
                if let sanitizedCloud = sanitizeAiGeneratedTitle(result.text, enforceStrictBounds: false),
                   !sanitizedCloud.isEmpty {
                    return sanitizedCloud
                }
            } catch {
                return fast
            }
        }

        return fast
    }

    // MARK: - Internal Helpers

    private static func stripMarkupAndFormatting(from rawText: String) -> String {
        guard !rawText.isEmpty else { return "" }
        var current = SafeContentPolicy.stripHtmlAndScripts(rawText)
        current = current.replacingOccurrences(of: "[blocked-uri]", with: " ")

        let fenceRange = NSRange(current.startIndex..<current.endIndex, in: current)
        current = codeFenceHeaderRegex.stringByReplacingMatches(
            in: current,
            options: [],
            range: fenceRange,
            withTemplate: " "
        )

        let linkRange = NSRange(current.startIndex..<current.endIndex, in: current)
        current = markdownLinkRegex.stringByReplacingMatches(
            in: current,
            options: [],
            range: linkRange,
            withTemplate: "$1"
        )

        var stripped = ""
        stripped.reserveCapacity(current.count)
        for ch in current {
            switch ch {
            case "#", "*", "`", "~", "\r", "\n", "\t":
                stripped.append(" ")
            case ">":
                stripped.append(" ")
            default:
                stripped.append(ch)
            }
        }
        return stripped
    }

    private static func collapseWhitespace(_ text: String) -> String {
        text
            .split(whereSeparator: { $0.isWhitespace })
            .joined(separator: " ")
    }

    private static func stripLeadingFillerPhrases(from input: String) -> String {
        var current = input
        for _ in 0..<4 {
            let trimmed = current
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .trimmingCharacters(in: surroundingPunctuationCharacters)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { break }

            var matchedRemainder: String?

            for phrase in leadingFillerPhrases {
                guard let matchRange = trimmed.range(of: phrase, options: [.anchored, .caseInsensitive]) else {
                    continue
                }
                let afterIndex = matchRange.upperBound
                if afterIndex == trimmed.endIndex {
                    matchedRemainder = ""
                    break
                }
                let boundaryChar = trimmed[afterIndex]
                if boundaryChar.isWhitespace || boundaryChar == ":" || boundaryChar == "," || boundaryChar == "-" {
                    let remainder = String(trimmed[afterIndex...])
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                        .trimmingCharacters(in: surroundingPunctuationCharacters)
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                    matchedRemainder = remainder
                    break
                }
            }

            guard let remainder = matchedRemainder else {
                break
            }
            if remainder.isEmpty {
                return ""
            }
            current = remainder
        }
        return current
    }

    private static func clipToMaxChars(_ text: String, maxChars: Int) -> String {
        guard text.count > maxChars else { return text }
        let cutIndex = text.index(text.startIndex, offsetBy: maxChars)
        let rawPrefix = String(text[..<cutIndex])
        if text[cutIndex].isWhitespace {
            return rawPrefix.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if let lastSpace = rawPrefix.lastIndex(of: " "),
           rawPrefix.distance(from: rawPrefix.startIndex, to: lastSpace) >= max(4, maxChars / 2) {
            return String(rawPrefix[..<lastSpace]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return rawPrefix.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func sanitizeAiGeneratedTitle(
        _ rawCandidate: String,
        enforceStrictBounds: Bool
    ) -> String? {
        let htmlStripped = SafeContentPolicy.stripHtmlAndScripts(rawCandidate)
            .replacingOccurrences(of: "[blocked-uri]", with: "")
        let firstNonEmptyLine = htmlStripped
            .components(separatedBy: .newlines)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first(where: { !$0.isEmpty }) ?? ""
        guard !firstNonEmptyLine.isEmpty else { return nil }

        let labelRange = NSRange(firstNonEmptyLine.startIndex..<firstNonEmptyLine.endIndex, in: firstNonEmptyLine)
        var cleaned = aiTitleLabelPrefixRegex.stringByReplacingMatches(
            in: firstNonEmptyLine,
            options: [],
            range: labelRange,
            withTemplate: ""
        )

        cleaned = stripMarkupAndFormatting(from: cleaned)
        cleaned = collapseWhitespace(cleaned)
            .trimmingCharacters(in: surroundingPunctuationCharacters)
            .trimmingCharacters(in: .whitespacesAndNewlines)

        guard !cleaned.isEmpty, containsMeaningfulCharacter(cleaned) else {
            return nil
        }

        if enforceStrictBounds {
            guard (minValidAiTitleChars...maxValidAiTitleChars).contains(cleaned.count) else {
                return nil
            }
        } else {
            if cleaned.count > maxValidAiTitleChars {
                cleaned = clipToMaxChars(cleaned, maxChars: maxValidAiTitleChars)
                    .trimmingCharacters(in: surroundingPunctuationCharacters)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
            }
            guard cleaned.count >= minValidAiTitleChars else {
                return nil
            }
        }

        return capitalizeFirstCharacter(cleaned)
    }

    private static func containsMeaningfulCharacter(_ text: String) -> Bool {
        text.contains { $0.isLetter || $0.isNumber }
    }

    private static func capitalizeFirstCharacter(_ text: String) -> String {
        guard let first = text.first else { return text }
        return String(first).uppercased() + text.dropFirst()
    }
}
