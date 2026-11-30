import Foundation
import VaultLensContracts

public struct SanitizedLink: Codable, Sendable, Equatable, Hashable {
    public let displayText: String
    public let resolvedHref: String?
    public let isInternalSource: Bool
    public let isClickable: Bool
    public let blockedReason: String?

    public init(
        displayText: String,
        resolvedHref: String?,
        isInternalSource: Bool,
        isClickable: Bool,
        blockedReason: String? = nil
    ) {
        self.displayText = displayText
        self.resolvedHref = resolvedHref
        self.isInternalSource = isInternalSource
        self.isClickable = isClickable
        self.blockedReason = blockedReason
    }
}

public struct SanitizedMarkdownResult: Codable, Sendable, Equatable, Hashable {
    public let safeMarkdown: String
    public let links: [SanitizedLink]
    public let blockedElementsCount: Int

    public init(
        safeMarkdown: String,
        links: [SanitizedLink],
        blockedElementsCount: Int
    ) {
        self.safeMarkdown = safeMarkdown
        self.links = links
        self.blockedElementsCount = blockedElementsCount
    }
}

public struct ClipboardTransferDecision: Codable, Sendable, Equatable, Hashable {
    public let allowed: Bool
    public let osClipboardRetentionWarning: Bool
    public let deniedReason: String?
    public let userMessage: String?

    public init(
        allowed: Bool,
        osClipboardRetentionWarning: Bool,
        deniedReason: String? = nil,
        userMessage: String? = nil
    ) {
        self.allowed = allowed
        self.osClipboardRetentionWarning = osClipboardRetentionWarning
        self.deniedReason = deniedReason
        self.userMessage = userMessage
    }
}

/// Enforces safe URI schemes, HTML/script tag stripping, remote media blocking,
/// clipboard privacy boundaries, and CSV spreadsheet formula injection neutralization.
public enum SafeContentPolicy {
    private static let dangerousPairedTagsRegex = try! NSRegularExpression(
        pattern: #"<(script|iframe|svg|object|embed|style|audio|video)\b[^>]*>[\s\S]*?</\1>"#,
        options: [.caseInsensitive]
    )
    private static let dangerousStandaloneTagsRegex = try! NSRegularExpression(
        pattern: #"<(script|iframe|svg|object|embed|style|img|audio|video|link|meta|base|form|input)\b[^>]*>"#,
        options: [.caseInsensitive]
    )
    private static let htmlCommentRegex = try! NSRegularExpression(
        pattern: #"<!--[\s\S]*?-->"#,
        options: []
    )
    private static let anyHtmlTagRegex = try! NSRegularExpression(
        pattern: #"<[A-Za-z!/?][^>]*>"#,
        options: []
    )
    private static let eventAttributeRegex = try! NSRegularExpression(
        pattern: #"\bon[a-z]+\s*="#,
        options: [.caseInsensitive]
    )
    private static let unsafeInlineSchemeRegex = try! NSRegularExpression(
        pattern: #"\b(?:javascript\s*:|vbscript\s*:|data\s*:\s*text/html[^\s)"']*|\bfile\s*://[^\s)"']*)"#,
        options: [.caseInsensitive]
    )
    private static let markdownImageRegex = try! NSRegularExpression(
        pattern: #"!\[([^\]]*)\]\(([^)]+)\)"#,
        options: []
    )
    private static let markdownLinkRegex = try! NSRegularExpression(
        pattern: #"\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+(?:\s+"[^"]*")?)\)"#,
        options: []
    )
    private static let hexEntityRegex = try! NSRegularExpression(
        pattern: #"&#x([0-9a-fA-F]+);?"#,
        options: []
    )
    private static let decEntityRegex = try! NSRegularExpression(
        pattern: #"&#([0-9]+);?"#,
        options: []
    )
    private static let internalSourceRegex = try! NSRegularExpression(
        pattern: #"^vaultlens-source:[A-Za-z0-9_.:#-]{1,128}$"#,
        options: []
    )

    private static let csvDangerousLeadingChars: Set<Character> = ["=", "+", "-", "@"]

    /// Returns `true` only when `rawUrl` uses an allowed safe scheme (`https://` with valid host
    /// and no embedded credentials, or `vaultlens-source:` when `allowInternalSource` is `true`).
    /// Rejects `javascript:`, `vbscript:`, `data:text/html`, `data:`, `file://`, `http://`, and obfuscated schemes.
    public static func isSafeUrl(
        _ rawUrl: String,
        allowInternalSource: Bool = true,
        allowLoopbackHttpForTest: Bool = false
    ) -> Bool {
        let link = evaluateUrl(
            rawUrl,
            deviceOnly: false,
            hostConfirmed: true,
            allowLoopbackHttpForTest: allowLoopbackHttpForTest
        )
        guard link.resolvedHref != nil else { return false }
        if link.isInternalSource && !allowInternalSource {
            return false
        }
        return true
    }

    public static func evaluateUrl(
        _ rawUrl: String,
        deviceOnly: Bool = true,
        hostConfirmed: Bool = false,
        allowLoopbackHttpForTest: Bool = false
    ) -> SanitizedLink {
        let rawTrimmed = rawUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        let normalized = normalizeUrlCandidate(rawTrimmed)
        if normalized.isEmpty {
            return SanitizedLink(
                displayText: "",
                resolvedHref: nil,
                isInternalSource: false,
                isClickable: false,
                blockedReason: "EMPTY_URL"
            )
        }

        guard let colonIdx = normalized.firstIndex(of: ":"), colonIdx > normalized.startIndex else {
            return SanitizedLink(
                displayText: rawUrl,
                resolvedHref: nil,
                isInternalSource: false,
                isClickable: false,
                blockedReason: "MISSING_SCHEME"
            )
        }

        let scheme = String(normalized[..<colonIdx]).lowercased()

        if scheme == "vaultlens-source" {
            let fullRange = NSRange(rawTrimmed.startIndex..<rawTrimmed.endIndex, in: rawTrimmed)
            guard internalSourceRegex.firstMatch(in: rawTrimmed, options: [], range: fullRange) != nil else {
                return SanitizedLink(
                    displayText: rawUrl,
                    resolvedHref: nil,
                    isInternalSource: false,
                    isClickable: false,
                    blockedReason: "INVALID_INTERNAL_SOURCE"
                )
            }
            return SanitizedLink(
                displayText: rawUrl,
                resolvedHref: rawTrimmed,
                isInternalSource: true,
                isClickable: true,
                blockedReason: nil
            )
        }

        let isLoopbackHttp = scheme == "http" && allowLoopbackHttpForTest && isLoopbackUri(rawTrimmed)
        if scheme != "https" && !isLoopbackHttp {
            return SanitizedLink(
                displayText: rawUrl,
                resolvedHref: nil,
                isInternalSource: false,
                isClickable: false,
                blockedReason: "DISALLOWED_SCHEME:\(scheme)"
            )
        }

        let lowerRaw = rawTrimmed.lowercased()
        guard lowerRaw.hasPrefix("\(scheme)://"),
              let components = URLComponents(string: rawTrimmed),
              components.scheme?.lowercased() == scheme else {
            return SanitizedLink(
                displayText: rawUrl,
                resolvedHref: nil,
                isInternalSource: false,
                isClickable: false,
                blockedReason: "INVALID_HOST"
            )
        }

        if components.user != nil || components.password != nil {
            return SanitizedLink(
                displayText: rawUrl,
                resolvedHref: nil,
                isInternalSource: false,
                isClickable: false,
                blockedReason: "DISALLOWED_USERINFO"
            )
        }

        guard let host = components.host, !host.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            return SanitizedLink(
                displayText: rawUrl,
                resolvedHref: nil,
                isInternalSource: false,
                isClickable: false,
                blockedReason: "INVALID_HOST"
            )
        }

        if deviceOnly {
            return SanitizedLink(
                displayText: rawUrl,
                resolvedHref: rawTrimmed,
                isInternalSource: false,
                isClickable: false,
                blockedReason: "DEVICE_ONLY_INERT"
            )
        }

        return SanitizedLink(
            displayText: rawUrl,
            resolvedHref: rawTrimmed,
            isInternalSource: false,
            isClickable: hostConfirmed,
            blockedReason: hostConfirmed ? nil : "HOST_CONFIRMATION_REQUIRED"
        )
    }

    public static func explainBlockedReason(_ reason: String?) -> String? {
        guard let reason else { return nil }
        switch reason {
        case "EMPTY_URL":
            return "Link destination is empty."
        case "MISSING_SCHEME":
            return "Link is missing a valid https:// scheme."
        case "INVALID_HOST":
            return "Link does not specify a valid web host."
        case "DISALLOWED_USERINFO":
            return "Links containing embedded credentials are blocked."
        case "INVALID_INTERNAL_SOURCE":
            return "Invalid internal source reference."
        case "DEVICE_ONLY_INERT":
            return "External links are disabled while Device-Only Shield is active."
        case "HOST_CONFIRMATION_REQUIRED":
            return "Confirm opening this external site before navigating."
        default:
            if reason.hasPrefix("DISALLOWED_SCHEME:") {
                let scheme = reason.dropFirst("DISALLOWED_SCHEME:".count)
                return "Blocked unsafe link scheme (\(scheme))."
            }
            return "Link blocked by privacy policy."
        }
    }

    /// Strips raw HTML/script blocks, event attributes, and inline unsafe URI schemes (`javascript:`,
    /// `vbscript:`, `data:text/html`, `file://`).
    public static func stripHtmlAndScripts(_ text: String) -> String {
        guard !text.isEmpty else { return text }
        var current = replaceMatches(of: dangerousPairedTagsRegex, in: text, with: "")
        current = replaceMatches(of: dangerousStandaloneTagsRegex, in: current, with: "")
        current = replaceMatches(of: htmlCommentRegex, in: current, with: "")
        current = replaceMatches(of: eventAttributeRegex, in: current, with: "")
        current = replaceMatches(of: anyHtmlTagRegex, in: current, with: "")
        current = replaceMatches(of: unsafeInlineSchemeRegex, in: current, with: "[blocked-uri]")
        return current
    }

    public static func stripHtml(_ text: String) -> String {
        stripHtmlAndScripts(text)
    }

    public static func sanitizeText(_ text: String) -> String {
        stripHtmlAndScripts(text)
    }

    public static func sanitizeMarkdown(
        _ markdown: String,
        deviceOnly: Bool = true,
        hostConfirmed: Bool = false,
        allowLoopbackHttpForTest: Bool = false
    ) -> SanitizedMarkdownResult {
        var blockedCount = 0
        var extractedLinks: [SanitizedLink] = []

        var text = replaceMatchesCounting(of: dangerousPairedTagsRegex, in: markdown, counter: &blockedCount) { _ in "" }
        text = replaceMatchesCounting(of: dangerousStandaloneTagsRegex, in: text, counter: &blockedCount) { _ in "" }
        text = replaceMatchesCounting(of: htmlCommentRegex, in: text, counter: &blockedCount) { _ in "" }
        text = replaceMatchesCounting(of: eventAttributeRegex, in: text, counter: &blockedCount) { _ in "data-blocked-attr=" }

        text = replaceMatchesWithGroups(of: markdownImageRegex, in: text) { groups in
            blockedCount += 1
            let rawAlt = groups.count > 1 ? groups[1].trimmingCharacters(in: .whitespacesAndNewlines) : ""
            let alt = rawAlt.isEmpty ? "remote media" : rawAlt
            return "[Image blocked: \(alt)]"
        }

        text = replaceMatchesCounting(of: anyHtmlTagRegex, in: text, counter: &blockedCount) { _ in "" }

        text = replaceMatchesWithGroups(of: markdownLinkRegex, in: text) { groups in
            let label = groups.count > 1 ? groups[1] : ""
            let rawTargetFull = groups.count > 2 ? groups[2].trimmingCharacters(in: .whitespacesAndNewlines) : ""
            let targetRaw = rawTargetFull.split(separator: " ", maxSplits: 1, omittingEmptySubsequences: true).first.map(String.init) ?? ""
            let evaluated = evaluateUrl(
                targetRaw,
                deviceOnly: deviceOnly,
                hostConfirmed: hostConfirmed,
                allowLoopbackHttpForTest: allowLoopbackHttpForTest
            )
            let link = SanitizedLink(
                displayText: label,
                resolvedHref: evaluated.resolvedHref,
                isInternalSource: evaluated.isInternalSource,
                isClickable: evaluated.isClickable,
                blockedReason: evaluated.blockedReason
            )
            extractedLinks.append(link)
            guard let resolvedHref = link.resolvedHref else {
                blockedCount += 1
                return "\(label) [blocked link]"
            }
            if !link.isClickable {
                return "\(label) (\(resolvedHref)) [inert]"
            }
            return "[\(label)](\(resolvedHref))"
        }

        return SanitizedMarkdownResult(
            safeMarkdown: text,
            links: extractedLinks,
            blockedElementsCount: blockedCount
        )
    }

    /// Neutralizes spreadsheet/CSV formula injection (`=`, `+`, `-`, `@`, as well as leading
    /// whitespace/tab/CR/LF followed by a formula trigger) by prepending a literal single quote `'`.
    public static func neutralizeCsvCell(_ value: String) -> String {
        guard !value.isEmpty else { return value }
        let withoutNul = value.replacingOccurrences(of: "\0", with: "")
        guard let firstRaw = withoutNul.first else { return "" }

        if csvDangerousLeadingChars.contains(firstRaw) || firstRaw == "\t" || firstRaw == "\r" {
            return "'" + withoutNul
        }
        let trimmedLeading = withoutNul.drop(while: { $0.isWhitespace })
        if let firstTrimmed = trimmedLeading.first, csvDangerousLeadingChars.contains(firstTrimmed) {
            return "'" + withoutNul
        }
        return withoutNul
    }

    /// Neutralizes CSV formula injection and escapes quotes, commas, and newlines per RFC 4180.
    public static func sanitizeCsvField(_ value: String) -> String {
        let neutralized = neutralizeCsvCell(value)
        if neutralized.contains(",") || neutralized.contains("\"") || neutralized.contains("\n") || neutralized.contains("\r") {
            let escapedQuotes = neutralized.replacingOccurrences(of: "\"", with: "\"\"")
            return "\"\(escapedQuotes)\""
        }
        return neutralized
    }

    public static func encodeCsvRow(_ fields: [String]) -> String {
        fields.map(sanitizeCsvField).joined(separator: ",")
    }

    public static func evaluateClipboardCopy(
        policy: RecordPolicy,
        isSecret: Bool = false,
        deviceOnly: Bool,
        vaultUnlocked: Bool = false,
        humanConfirmed: Bool = false,
        explicitSecretRevealConfirmed: Bool = false
    ) -> ClipboardTransferDecision {
        if policy.egress == .never {
            return ClipboardTransferDecision(
                allowed: false,
                osClipboardRetentionWarning: false,
                deniedReason: SafeErrorCode.policyDenied.rawValue,
                userMessage: "This item's privacy policy does not allow copying to the clipboard."
            )
        }

        if isSecret || policy.storage == .vault {
            if deviceOnly || !vaultUnlocked || !humanConfirmed || !explicitSecretRevealConfirmed {
                let message: String
                if deviceOnly {
                    message = "Device-Only Shield prevents copying protected items to the system clipboard."
                } else if !vaultUnlocked {
                    message = "Unlock the Vault before copying protected content."
                } else if !explicitSecretRevealConfirmed {
                    message = "Reveal the protected item explicitly before copying to the clipboard."
                } else {
                    message = "Confirm clipboard copy before transferring protected content."
                }
                return ClipboardTransferDecision(
                    allowed: false,
                    osClipboardRetentionWarning: false,
                    deniedReason: SafeErrorCode.policyDenied.rawValue,
                    userMessage: message
                )
            }
            return ClipboardTransferDecision(
                allowed: true,
                osClipboardRetentionWarning: true,
                deniedReason: nil,
                userMessage: "Copied to clipboard. Other apps may read clipboard contents until cleared."
            )
        }

        if policy.storage == .normal && policy.egress == .approvedCloud && !deviceOnly && humanConfirmed {
            return ClipboardTransferDecision(
                allowed: true,
                osClipboardRetentionWarning: true,
                deniedReason: nil,
                userMessage: "Copied to clipboard. Other apps may read clipboard contents until cleared."
            )
        }

        let message = (policy.egress == .approvedCloud && deviceOnly)
            ? "Turn off Device-Only Shield to allow copying to the system clipboard."
            : "This item's privacy policy does not allow copying to the clipboard."
        return ClipboardTransferDecision(
            allowed: false,
            osClipboardRetentionWarning: false,
            deniedReason: SafeErrorCode.policyDenied.rawValue,
            userMessage: message
        )
    }

    // MARK: - Internal Helpers

    private static func normalizeUrlCandidate(_ raw: String) -> String {
        var current = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        current = current.replacingOccurrences(of: "&colon;", with: ":", options: .caseInsensitive)
        current = current.replacingOccurrences(of: "&tab;", with: "\t", options: .caseInsensitive)
        current = current.replacingOccurrences(of: "&newline;", with: "\n", options: .caseInsensitive)

        current = replaceMatchesWithGroups(of: hexEntityRegex, in: current) { groups in
            guard groups.count > 1,
                  let code = UInt32(groups[1], radix: 16),
                  code >= 1,
                  let scalar = UnicodeScalar(code) else {
                return ""
            }
            return String(scalar)
        }

        current = replaceMatchesWithGroups(of: decEntityRegex, in: current) { groups in
            guard groups.count > 1,
                  let code = UInt32(groups[1], radix: 10),
                  code >= 1,
                  let scalar = UnicodeScalar(code) else {
                return ""
            }
            return String(scalar)
        }

        for _ in 0..<3 {
            guard let decoded = current.removingPercentEncoding, decoded != current else {
                break
            }
            current = decoded
        }

        var scalars = String.UnicodeScalarView()
        for scalar in current.unicodeScalars {
            if scalar.value > 0x20 && scalar.value != 0x7F {
                scalars.append(scalar)
            }
        }
        return String(scalars)
    }

    private static func isLoopbackUri(_ raw: String) -> Bool {
        guard let host = URLComponents(string: raw)?.host?.lowercased() else { return false }
        return host == "127.0.0.1" || host == "localhost"
    }

    private static func replaceMatches(
        of regex: NSRegularExpression,
        in text: String,
        with template: String
    ) -> String {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.stringByReplacingMatches(in: text, options: [], range: range, withTemplate: template)
    }

    private static func replaceMatchesCounting(
        of regex: NSRegularExpression,
        in text: String,
        counter: inout Int,
        transform: (String) -> String
    ) -> String {
        let fullRange = NSRange(text.startIndex..<text.endIndex, in: text)
        let matches = regex.matches(in: text, options: [], range: fullRange)
        guard !matches.isEmpty else { return text }

        var output = ""
        var cursor = text.startIndex
        for match in matches {
            guard let range = Range(match.range, in: text), range.lowerBound >= cursor else { continue }
            output.append(contentsOf: text[cursor..<range.lowerBound])
            counter += 1
            output.append(contentsOf: transform(String(text[range])))
            cursor = range.upperBound
        }
        output.append(contentsOf: text[cursor..<text.endIndex])
        return output
    }

    private static func replaceMatchesWithGroups(
        of regex: NSRegularExpression,
        in text: String,
        transform: ([String]) -> String
    ) -> String {
        let fullRange = NSRange(text.startIndex..<text.endIndex, in: text)
        let matches = regex.matches(in: text, options: [], range: fullRange)
        guard !matches.isEmpty else { return text }

        var output = ""
        var cursor = text.startIndex
        for match in matches {
            guard let fullMatchRange = Range(match.range, in: text), fullMatchRange.lowerBound >= cursor else {
                continue
            }
            output.append(contentsOf: text[cursor..<fullMatchRange.lowerBound])
            var groups: [String] = []
            groups.reserveCapacity(match.numberOfRanges)
            for idx in 0..<match.numberOfRanges {
                let nsRange = match.range(at: idx)
                if nsRange.location != NSNotFound, let r = Range(nsRange, in: text) {
                    groups.append(String(text[r]))
                } else {
                    groups.append("")
                }
            }
            output.append(contentsOf: transform(groups))
            cursor = fullMatchRange.upperBound
        }
        output.append(contentsOf: text[cursor..<text.endIndex])
        return output
    }
}
