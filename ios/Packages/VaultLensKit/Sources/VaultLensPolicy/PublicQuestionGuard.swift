import Foundation
import VaultLensContracts

/// Guards public or grounded cloud prompts against accidental PII, secret, private URL,
/// hidden control/format character, or private omission leakage prior to network egress.
public enum PublicQuestionGuard {
    public static let maxQuestionUtf8Bytes = 2_048
    public static let maxChatPromptUtf8Bytes = ContractBudgets.chatPromptLimit
    public static let maxOmissions = 64
    public static let maxOmissionChars = 512

    private static let emailRegex = try! NSRegularExpression(
        pattern: #"[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}"#,
        options: [.caseInsensitive]
    )

    private static let phoneOrAccountRegex = try! NSRegularExpression(
        pattern: #"(?<!\w)\+\d{1,3}(?:[ .-]?\(\d{1,4}\)|[ .-]\d{2,4}){2,4}\b|\(\d{2,4}\)[ .-]?\d{2,4}[ .-]?\d{3,4}(?!\.\d)\b|\b\d{3,4}-\d{2,4}-\d{3,4}(?:-\d{4})?\b|\b\d{3}[ .]\d{3}[ .]\d{4}(?!\.\d)\b|\b\d{8,}\b"#,
        options: []
    )

    private static let secretAssignmentRegex = try! NSRegularExpression(
        pattern: #"(?:bearer\s+|(?:api[_ -]?key|password|passwd|token|secret)\s*[:=]\s*)(?!(?:""|''|<[^>]+>|\[[^\]]+\]|\{[^}]+\}|YOUR_[A-Z0-9_]+|\*+|null|undefined|none|false|true)(?=$|[\s`"',;.)\]]))\S+"#,
        options: [.caseInsensitive]
    )

    private static let rawSecretRegex = try! NSRegularExpression(
        pattern: #"(?:-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?<![A-Za-z0-9_-])(?:sk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,}|gh[pousr]_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,})(?![A-Za-z0-9_-]))"#,
        options: []
    )

    private static let urlUserInfoRegex = try! NSRegularExpression(
        pattern: #"https?://[^\s/]+@"#,
        options: [.caseInsensitive]
    )

    private static let urlQueryOrFragmentRegex = try! NSRegularExpression(
        pattern: #"https?://[^\s?#]+[?#]\S"#,
        options: [.caseInsensitive]
    )

    private static let privateOrCleartextUrlRegex = try! NSRegularExpression(
        pattern: #"(?:(?:http|ws|ftp|file)://[^\s/]+|(?:https|wss)://(?:localhost\.?|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[::1\]|\[::ffff:[^\]]+\]|[^\s/:]+\.(?:local|internal|lan|home|corp|intranet))(?::\d+)?(?:/[^\s]*)?)"#,
        options: [.caseInsensitive]
    )

    private static let anyUrlRegex = try! NSRegularExpression(
        pattern: #"https?://[^\s/]+"#,
        options: [.caseInsensitive]
    )

    private static let unsafeSchemeRegex = try! NSRegularExpression(
        pattern: #"\b(?:javascript|vbscript|data)\s*:"#,
        options: [.caseInsensitive]
    )

    private static let whitespaceCollapseRegex = try! NSRegularExpression(
        pattern: #"\s+"#,
        options: []
    )

    /// Returns `true` when `prompt` is safe to send as a public or grounded cloud query.
    public static func isPublicQuestionValid(
        _ prompt: String,
        omissions: [String] = [],
        maxUtf8Bytes: Int = PublicQuestionGuard.maxQuestionUtf8Bytes,
        allowPublicHttpsUrls: Bool = true
    ) -> Bool {
        explainViolation(
            prompt,
            omissions: omissions,
            maxUtf8Bytes: maxUtf8Bytes,
            allowPublicHttpsUrls: allowPublicHttpsUrls
        ) == nil
    }

    /// Returns a human-readable explanation of why `prompt` violates public query safety,
    /// or `nil` when `prompt` passes all checks.
    public static func explainViolation(
        _ prompt: String,
        omissions: [String] = [],
        maxUtf8Bytes: Int = PublicQuestionGuard.maxQuestionUtf8Bytes,
        allowPublicHttpsUrls: Bool = true
    ) -> String? {
        if prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "Enter a question before sending."
        }

        let effectiveLimit = min(max(1, maxUtf8Bytes), ContractBudgets.chatPromptLimit)
        if prompt.utf8.count > effectiveLimit {
            return "Question exceeds the \(effectiveLimit)-byte limit for cloud review."
        }

        let normalized = prompt.precomposedStringWithCompatibilityMapping
        if hasControlOrFormatScalars(prompt) || hasControlOrFormatScalars(normalized) {
            return "Question contains hidden formatting or unsupported control characters."
        }

        if containsMatch(emailRegex, in: prompt) || containsMatch(emailRegex, in: normalized) {
            return "Remove email addresses before sending to the cloud."
        }

        if containsMatch(phoneOrAccountRegex, in: prompt) || containsMatch(phoneOrAccountRegex, in: normalized) {
            return "Remove phone numbers, SSNs, card numbers, or long numeric identifiers before sending to the cloud."
        }

        if containsMatch(secretAssignmentRegex, in: prompt)
            || containsMatch(secretAssignmentRegex, in: normalized)
            || containsMatch(rawSecretRegex, in: prompt)
            || containsMatch(rawSecretRegex, in: normalized) {
            return "Remove API keys, passwords, tokens, or private keys before sending to the cloud."
        }

        if containsMatch(unsafeSchemeRegex, in: prompt)
            || containsMatch(unsafeSchemeRegex, in: normalized)
            || containsMatch(urlUserInfoRegex, in: prompt)
            || containsMatch(urlUserInfoRegex, in: normalized)
            || containsMatch(urlQueryOrFragmentRegex, in: prompt)
            || containsMatch(urlQueryOrFragmentRegex, in: normalized)
            || containsMatch(privateOrCleartextUrlRegex, in: prompt)
            || containsMatch(privateOrCleartextUrlRegex, in: normalized)
            || (!allowPublicHttpsUrls && (containsMatch(anyUrlRegex, in: prompt) || containsMatch(anyUrlRegex, in: normalized))) {
            return "Remove private, unencrypted, unsafe, or parameterized links before sending to the cloud."
        }

        if omissions.count > maxOmissions || omissions.contains(where: { $0.count > maxOmissionChars }) {
            return "Too many private omission rules (max \(maxOmissions)) or an omission item is too long."
        }

        if !omissions.isEmpty {
            let collapsedPrompt = collapseWhitespace(normalized).lowercased()
            for item in omissions {
                let normItem = collapseWhitespace(item.precomposedStringWithCompatibilityMapping)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                    .lowercased()
                if !normItem.isEmpty && collapsedPrompt.contains(normItem) {
                    return "Question still references a marked private item; rephrase before sending."
                }
            }
        }

        return nil
    }

    private static func hasControlOrFormatScalars(_ text: String) -> Bool {
        for scalar in text.unicodeScalars {
            let v = scalar.value
            if (v <= 0x08) || v == 0x0B || v == 0x0C || (v >= 0x0E && v <= 0x1F) || v == 0x7F {
                return true
            }
            if scalar.properties.generalCategory == .format {
                return true
            }
        }
        return false
    }

    private static func containsMatch(_ regex: NSRegularExpression, in text: String) -> Bool {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.firstMatch(in: text, options: [], range: range) != nil
    }

    private static func collapseWhitespace(_ text: String) -> String {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return whitespaceCollapseRegex.stringByReplacingMatches(in: text, options: [], range: range, withTemplate: " ")
    }
}
