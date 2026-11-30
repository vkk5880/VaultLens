import Foundation
import VaultLensPolicy

/// Extracts and formats strictly validated public `https://` URLs for Gemini Cloud URL context grounding,
/// rejecting cleartext schemes, embedded credentials, loopback/private IPs, and internal hostnames.
public enum UrlContextGrounding {
    public static let defaultMaxUrls: Int = 3

    private static let candidateUrlRegex = try! NSRegularExpression(
        pattern: #"https?://[^\s<>"'`]+"#,
        options: [.caseInsensitive]
    )

    private static let trailingTrimCharacters: Set<Character> = [
        ".", ",", ";", ":", "!", "?", "'", "\"", ">", "`"
    ]

    private static let blockedHostExact: Set<String> = [
        "localhost",
        "localhost.localdomain",
        "broadcasthost",
        "0.0.0.0"
    ]

    private static let blockedHostSuffixes: [String] = [
        ".localhost",
        ".local",
        ".localdomain",
        ".internal",
        ".intranet",
        ".corp",
        ".home",
        ".lan",
        ".arpa"
    ]

    private static let sensitiveQueryKeyNames: Set<String> = [
        "api_key",
        "apikey",
        "api-key",
        "access_token",
        "accesstoken",
        "auth_token",
        "authtoken",
        "id_token",
        "refresh_token",
        "token",
        "secret",
        "client_secret",
        "password",
        "passwd",
        "pwd",
        "private_key",
        "bearer",
        "session_key",
        "sig",
        "x-goog-signature",
        "x-amz-signature"
    ]

    private static let rawTokenValueRegex = try! NSRegularExpression(
        pattern: #"(?<![A-Za-z0-9_-])(?:sk-(?:proj-|live-|test-|ant-)?[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{10,}|gh[pousr]_[A-Za-z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{12,})(?![A-Za-z0-9_-])"#,
        options: []
    )

    /// Extracts valid public `https://` URLs from `text` (deduplicated, up to `maxUrls`), strictly rejecting:
    /// - `http://` and all non-`https` schemes
    /// - URLs with `user` or `password` credentials
    /// - `localhost`, `.local`, `.internal`, and single-label/intranet hosts
    /// - IPv4 loopback, private, link-local, CGNAT, and reserved ranges (`127.*`, `10.*`, `192.168.*`, `169.254.*`, `172.16.*..172.31.*`, `0.*`)
    /// - IPv6 loopback (`::1`), unspecified (`::`), link-local (`fe80::/10`), unique-local (`fc00::/7`), and IPv4-mapped addresses.
    public static func extractSafePublicHttpsUrls(from text: String, maxUrls: Int = 3) -> [URL] {
        guard maxUrls > 0, !text.isEmpty else {
            return []
        }

        let nsRange = NSRange(text.startIndex..<text.endIndex, in: text)
        let matches = candidateUrlRegex.matches(in: text, options: [], range: nsRange)
        guard !matches.isEmpty else {
            return []
        }

        var results: [URL] = []
        var seenCanonical = Set<String>()

        for match in matches {
            if results.count >= maxUrls {
                break
            }
            guard match.range.location != NSNotFound,
                  let rawRange = Range(match.range, in: text) else {
                continue
            }

            let trimmedRange = trimTrailingUrlPunctuation(rawRange, in: text)
            guard !trimmedRange.isEmpty else {
                continue
            }

            let candidate = String(text[trimmedRange])
            guard let validUrl = validateSinglePublicHttpsUrl(candidate) else {
                continue
            }

            let dedupKey = validUrl.absoluteString
            if seenCanonical.insert(dedupKey).inserted {
                results.append(validUrl)
            }
        }

        return results
    }

    /// Formats a concise grounding directive listing verified public HTTPS URLs for Gemini Cloud link context inspection.
    public static func buildUrlContextPromptPrefix(urls: [URL]) -> String {
        guard !urls.isEmpty else {
            return ""
        }

        var safeUrls: [URL] = []
        var seen = Set<String>()
        for url in urls {
            guard let verified = validateSinglePublicHttpsUrl(url.absoluteString),
                  seen.insert(verified.absoluteString).inserted else {
                continue
            }
            safeUrls.append(verified)
        }

        guard !safeUrls.isEmpty else {
            return ""
        }

        let bulletLines = safeUrls
            .map { "- \($0.absoluteString)" }
            .joined(separator: "\n")

        return """
        [URL Context Grounding]
        Inspect and ground your response using the following public HTTPS URL(s):
        \(bulletLines)
        """
    }

    // MARK: - Internal Validation Helpers

    internal static func validateSinglePublicHttpsUrl(_ rawCandidate: String) -> URL? {
        let trimmed = rawCandidate.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              trimmed.utf8.count <= 2_048,
              trimmed.lowercased().hasPrefix("https://") else {
            return nil
        }

        for scalar in trimmed.unicodeScalars {
            let v = scalar.value
            if v <= 0x20 || v == 0x7F || scalar.properties.generalCategory == .format {
                return nil
            }
        }

        // Reject any `@` before the first path/query/fragment delimiter to prevent credential/authority confusion.
        let afterSchemeStart = trimmed.index(trimmed.startIndex, offsetBy: "https://".count)
        let afterScheme = trimmed[afterSchemeStart...]
        let authorityEnd = afterScheme.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) ?? afterScheme.endIndex
        let rawAuthority = String(afterScheme[..<authorityEnd])
        guard !rawAuthority.isEmpty,
              !rawAuthority.contains("@"),
              !rawAuthority.contains("\\") else {
            return nil
        }

        guard let components = URLComponents(string: trimmed),
              components.scheme?.lowercased() == "https",
              components.user == nil,
              components.password == nil,
              let rawHost = components.host,
              !rawHost.isEmpty else {
            return nil
        }

        if let port = components.port, !(1...65_535).contains(port) {
            return nil
        }

        guard isPublicRoutableHost(rawHost, rawAuthority: rawAuthority) else {
            return nil
        }

        if hasSensitiveCredentialsInQueryOrFragment(components: components, fullUrlString: trimmed) {
            return nil
        }

        guard SafeContentPolicy.isSafeUrl(trimmed, allowInternalSource: false),
              let url = components.url,
              url.scheme?.lowercased() == "https" else {
            return nil
        }

        return url
    }

    private static func isPublicRoutableHost(_ rawHost: String, rawAuthority: String) -> Bool {
        var host = rawHost.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if host.hasPrefix("[") && host.hasSuffix("]") && host.count >= 2 {
            host.removeFirst()
            host.removeLast()
        }
        while host.hasSuffix(".") {
            host.removeLast()
        }
        guard !host.isEmpty else {
            return false
        }

        // IPv6 literal check (either bracketed in authority or containing `:`)
        if rawAuthority.hasPrefix("[") || host.contains(":") {
            guard rawAuthority.hasPrefix("["),
                  let closingBracket = rawAuthority.firstIndex(of: "]") else {
                return false
            }
            let bracketedLiteral = String(rawAuthority[rawAuthority.index(after: rawAuthority.startIndex)..<closingBracket])
                .lowercased()
            return isPublicIpv6Address(bracketedLiteral)
        }

        if blockedHostExact.contains(host) {
            return false
        }

        for suffix in blockedHostSuffixes {
            if host.hasSuffix(suffix) {
                return false
            }
        }

        // Check IPv4 dotted-quad or numeric/hex IPv4 obfuscations
        if let octets = parseStandardIpv4Octets(host) {
            return isPublicIpv4Octets(octets)
        }
        if looksLikeNumericOrHexIpLiteral(host) {
            return false
        }

        // Require at least two valid DNS labels with an alphabetic TLD of length >= 2
        let labels = host.split(separator: ".", omittingEmptySubsequences: false)
        guard labels.count >= 2 else {
            return false
        }
        for label in labels {
            guard !label.isEmpty,
                  label.count <= 63,
                  label.first != "-",
                  label.last != "-",
                  label.allSatisfy({ ($0 >= "a" && $0 <= "z") || ($0 >= "0" && $0 <= "9") || $0 == "-" }) else {
                return false
            }
        }
        guard let tld = labels.last,
              tld.count >= 2,
              tld.contains(where: { $0 >= "a" && $0 <= "z" }) else {
            return false
        }

        return true
    }

    private static func parseStandardIpv4Octets(_ host: String) -> [Int]? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else {
            return nil
        }
        var octets: [Int] = []
        octets.reserveCapacity(4)
        for part in parts {
            guard !part.isEmpty,
                  part.count <= 3,
                  part.allSatisfy({ $0 >= "0" && $0 <= "9" }),
                  !(part.count > 1 && part.first == "0"),
                  let value = Int(part),
                  (0...255).contains(value) else {
                return nil
            }
            octets.append(value)
        }
        return octets
    }

    private static func isPublicIpv4Octets(_ octets: [Int]) -> Bool {
        guard octets.count == 4 else { return false }
        let a = octets[0]
        let b = octets[1]
        let c = octets[2]

        // 0.0.0.0/8 (this-network / unspecified)
        if a == 0 { return false }
        // 10.0.0.0/8 (RFC 1918 private)
        if a == 10 { return false }
        // 100.64.0.0/10 (Carrier-grade NAT)
        if a == 100 && (64...127).contains(b) { return false }
        // 127.0.0.0/8 (Loopback)
        if a == 127 { return false }
        // 169.254.0.0/16 (Link-local)
        if a == 169 && b == 254 { return false }
        // 172.16.0.0/12 (RFC 1918 private: 172.16.* .. 172.31.*)
        if a == 172 && (16...31).contains(b) { return false }
        // 192.0.0.0/24 & TEST-NET-1 192.0.2.0/24
        if a == 192 && b == 0 && (c == 0 || c == 2) { return false }
        // 192.168.0.0/16 (RFC 1918 private)
        if a == 192 && b == 168 { return false }
        // 198.18.0.0/15 (Benchmarking) & 198.51.100.0/24 (TEST-NET-2)
        if a == 198 && (b == 18 || b == 19 || (b == 51 && c == 100)) { return false }
        // 203.0.113.0/24 (TEST-NET-3)
        if a == 203 && b == 0 && c == 113 { return false }
        // 224.0.0.0/4 (Multicast) & 240.0.0.0/4 (Reserved / Broadcast)
        if a >= 224 { return false }

        return true
    }

    private static func looksLikeNumericOrHexIpLiteral(_ host: String) -> Bool {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard !parts.isEmpty else { return true }
        return parts.allSatisfy { part in
            guard !part.isEmpty else { return false }
            if part.allSatisfy({ $0 >= "0" && $0 <= "9" }) {
                return true
            }
            if part.hasPrefix("0x"), part.count > 2 {
                return part.dropFirst(2).allSatisfy {
                    ($0 >= "0" && $0 <= "9") || ($0 >= "a" && $0 <= "f")
                }
            }
            return false
        }
    }

    private static func isPublicIpv6Address(_ literal: String) -> Bool {
        // Reject zone indices (e.g., fe80::1%en0)
        if literal.contains("%") {
            return false
        }

        guard let groups = parseIpv6Hextets(literal), groups.count == 8 else {
            return false
        }

        // Unspecified :: (all zeros)
        if groups.allSatisfy({ $0 == 0 }) {
            return false
        }
        // Loopback ::1
        if groups.dropLast().allSatisfy({ $0 == 0 }) && groups[7] == 1 {
            return false
        }
        // IPv4-mapped ::ffff:x:y or IPv4-compatible ::x:y
        if groups[0...4].allSatisfy({ $0 == 0 }) && (groups[5] == 0xFFFF || groups[5] == 0) {
            let octets = [
                Int((groups[6] >> 8) & 0xFF),
                Int(groups[6] & 0xFF),
                Int((groups[7] >> 8) & 0xFF),
                Int(groups[7] & 0xFF)
            ]
            return isPublicIpv4Octets(octets)
        }
        // Unique-local fc00::/7 (fc00..fdff)
        if (groups[0] & 0xFE00) == 0xFC00 {
            return false
        }
        // Link-local fe80::/10 (fe80..febf)
        if (groups[0] & 0xFFC0) == 0xFE80 {
            return false
        }
        // Multicast ff00::/8
        if (groups[0] & 0xFF00) == 0xFF00 {
            return false
        }
        // Documentation 2001:db8::/32
        if groups[0] == 0x2001 && groups[1] == 0x0DB8 {
            return false
        }

        return true
    }

    private static func parseIpv6Hextets(_ raw: String) -> [UInt16]? {
        var working = raw
        var trailingIpv4Hextets: [UInt16] = []

        if working.contains(".") {
            guard let lastColon = working.lastIndex(of: ":") else {
                return nil
            }
            let ipv4Part = String(working[working.index(after: lastColon)...])
            guard let octets = parseStandardIpv4Octets(ipv4Part) else {
                return nil
            }
            trailingIpv4Hextets = [
                UInt16((octets[0] << 8) | octets[1]),
                UInt16((octets[2] << 8) | octets[3])
            ]
            working = String(working[..<lastColon])
            if working.hasSuffix(":") {
                // Keep `::` marker intact when original was e.g. `::ffff:127.0.0.1` -> `::ffff` or `::127.0.0.1` -> `::`
                working.append(":")
            }
        }

        let targetCount = 8 - trailingIpv4Hextets.count
        let doubleColonParts = working.components(separatedBy: "::")
        if doubleColonParts.count > 2 {
            return nil
        }

        func parseGroupList(_ segment: String) -> [UInt16]? {
            if segment.isEmpty { return [] }
            let tokens = segment.split(separator: ":", omittingEmptySubsequences: false)
            var out: [UInt16] = []
            out.reserveCapacity(tokens.count)
            for token in tokens {
                guard (1...4).contains(token.count),
                      let val = UInt16(token, radix: 16) else {
                    return nil
                }
                out.append(val)
            }
            return out
        }

        let expanded: [UInt16]
        if doubleColonParts.count == 2 {
            guard let left = parseGroupList(doubleColonParts[0]),
                  let right = parseGroupList(doubleColonParts[1]) else {
                return nil
            }
            let zeroFillCount = targetCount - (left.count + right.count)
            guard zeroFillCount >= 1 else {
                return nil
            }
            expanded = left + Array(repeating: 0, count: zeroFillCount) + right
        } else {
            guard let full = parseGroupList(working), full.count == targetCount else {
                return nil
            }
            expanded = full
        }

        return expanded + trailingIpv4Hextets
    }

    private static func hasSensitiveCredentialsInQueryOrFragment(
        components: URLComponents,
        fullUrlString: String
    ) -> Bool {
        let range = NSRange(fullUrlString.startIndex..<fullUrlString.endIndex, in: fullUrlString)
        if rawTokenValueRegex.firstMatch(in: fullUrlString, options: [], range: range) != nil {
            return true
        }

        if let items = components.queryItems {
            for item in items {
                let lowerKey = item.name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                if sensitiveQueryKeyNames.contains(lowerKey) {
                    if let val = item.value?.trimmingCharacters(in: .whitespacesAndNewlines), !val.isEmpty {
                        return true
                    }
                }
                if let val = item.value, val.contains("@") && val.contains(".") {
                    return true
                }
            }
        }

        if let fragment = components.fragment?.lowercased(), !fragment.isEmpty {
            for key in sensitiveQueryKeyNames {
                if fragment.contains("\(key)=") {
                    return true
                }
            }
        }

        return false
    }

    private static func trimTrailingUrlPunctuation(
        _ range: Range<String.Index>,
        in text: String
    ) -> Range<String.Index> {
        var end = range.upperBound
        while end > range.lowerBound {
            let prev = text.index(before: end)
            let ch = text[prev]
            if ch == ")" {
                let slice = text[range.lowerBound..<end]
                let openCount = slice.reduce(into: 0) { if $1 == "(" { $0 += 1 } }
                let closeCount = slice.reduce(into: 0) { if $1 == ")" { $0 += 1 } }
                if closeCount > openCount {
                    end = prev
                } else {
                    break
                }
            } else if ch == "]" {
                let slice = text[range.lowerBound..<end]
                let openCount = slice.reduce(into: 0) { if $1 == "[" { $0 += 1 } }
                let closeCount = slice.reduce(into: 0) { if $1 == "]" { $0 += 1 } }
                if closeCount > openCount {
                    end = prev
                } else {
                    break
                }
            } else if trailingTrimCharacters.contains(ch) {
                end = prev
            } else {
                break
            }
        }
        return range.lowerBound..<end
    }
}
