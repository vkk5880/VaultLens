import Foundation
import VaultLensContracts
import VaultLensCrypto

/// Strictly RAM-only O(1) inverted-token lexical search index for unlocked `VaultUnlockedItem` records.
/// Never touches SQLite or disk, excludes `RecordKind.secret` by default unless `includeSecrets == true`
/// is explicitly passed for authorized Local AI access, and automatically purges all entries and
/// inverted token maps immediately when bound to a `VaultSession` that locks.
public final class VaultRamSearchIndex: @unchecked Sendable {
    private struct IndexedVaultEntry {
        let key: String
        let item: VaultUnlockedItem
        let normalizedTitle: String
        let normalizedBody: String
        let normalizedTags: String
        let normalizedHaystack: String
        let tokens: Set<String>
        let prefixes3: Set<String>
        let snippet: String
    }

    private struct PreparedKeyword {
        let raw: String
        let isCjk: Bool
        let prefix3: String?
    }

    private let lock = NSLock()
    private var entries: [String: IndexedVaultEntry] = [:]
    private var tokenToItemKeys: [String: Set<String>] = [:]
    private var prefix3ToItemKeys: [String: Set<String>] = [:]
    private var keysByProfile: [String: Set<String>] = [:]
    private weak var boundSession: VaultSession?
    private var lockListenerId: UUID?

    public init(vaultSession: VaultSession? = nil) {
        if let vaultSession {
            bind(to: vaultSession)
        }
    }

    deinit {
        if let listenerId = lockListenerId {
            boundSession?.removeLockListener(listenerId)
        }
    }

    public func bind(to vaultSession: VaultSession) {
        lock.lock()
        if let oldListener = lockListenerId {
            boundSession?.removeLockListener(oldListener)
        }
        boundSession = vaultSession
        lock.unlock()

        let id = vaultSession.addLockListener { [weak self] _ in
            self?.clear()
        }

        lock.lock()
        lockListenerId = id
        lock.unlock()
    }

    public var count: Int {
        lock.lock()
        defer { lock.unlock() }
        return entries.count
    }

    public func size() -> Int {
        count
    }

    public func replaceItems(_ items: [VaultUnlockedItem], includeSecrets: Bool = false) {
        var nextEntries: [String: IndexedVaultEntry] = [:]
        var nextTokenToItemKeys: [String: Set<String>] = [:]
        var nextPrefix3ToItemKeys: [String: Set<String>] = [:]
        var nextKeysByProfile: [String: Set<String>] = [:]
        nextEntries.reserveCapacity(items.count)

        for item in items {
            if !includeSecrets && item.kind == .secret {
                continue
            }
            let key = Self.makeItemKey(profileId: item.profileId, id: item.id)
            if let previous = nextEntries[key] {
                for token in previous.tokens {
                    nextTokenToItemKeys[token]?.remove(key)
                    if nextTokenToItemKeys[token]?.isEmpty == true {
                        nextTokenToItemKeys.removeValue(forKey: token)
                    }
                }
                for prefix in previous.prefixes3 {
                    nextPrefix3ToItemKeys[prefix]?.remove(key)
                    if nextPrefix3ToItemKeys[prefix]?.isEmpty == true {
                        nextPrefix3ToItemKeys.removeValue(forKey: prefix)
                    }
                }
            }

            let built = Self.buildEntry(for: item, key: key)
            nextEntries[key] = built
            nextKeysByProfile[item.profileId, default: []].insert(key)
            for token in built.tokens {
                nextTokenToItemKeys[token, default: []].insert(key)
            }
            for prefix in built.prefixes3 {
                nextPrefix3ToItemKeys[prefix, default: []].insert(key)
            }
        }

        lock.lock()
        entries = nextEntries
        tokenToItemKeys = nextTokenToItemKeys
        prefix3ToItemKeys = nextPrefix3ToItemKeys
        keysByProfile = nextKeysByProfile
        lock.unlock()
    }

    public func upsert(_ item: VaultUnlockedItem, includeSecrets: Bool = false) {
        let key = Self.makeItemKey(profileId: item.profileId, id: item.id)
        if !includeSecrets && item.kind == .secret {
            lock.lock()
            if let existing = entries[key] {
                unindexEntryLocked(existing)
            }
            lock.unlock()
            return
        }

        let built = Self.buildEntry(for: item, key: key)
        lock.lock()
        insertEntryLocked(built)
        lock.unlock()
    }

    public func remove(id: String) {
        lock.lock()
        let matchingEntries = entries.values.filter { $0.item.id == id }
        for entry in matchingEntries {
            unindexEntryLocked(entry)
        }
        lock.unlock()
    }

    public func remove(_ id: String) {
        remove(id: id)
    }

    public func remove(id: String, profileId: String) {
        let key = Self.makeItemKey(profileId: profileId, id: id)
        lock.lock()
        if let existing = entries[key] {
            unindexEntryLocked(existing)
        }
        lock.unlock()
    }

    public func clear() {
        lock.lock()
        entries.removeAll(keepingCapacity: false)
        tokenToItemKeys.removeAll(keepingCapacity: false)
        prefix3ToItemKeys.removeAll(keepingCapacity: false)
        keysByProfile.removeAll(keepingCapacity: false)
        lock.unlock()
    }

    public func allItems(
        profileId: String,
        includeSecrets: Bool = false,
        limit: Int = 20
    ) -> [VaultUnlockedItem] {
        let boundedLimit = max(1, min(limit, 100))
        let snapshot: [VaultUnlockedItem] = {
            lock.lock()
            defer { lock.unlock() }
            guard let profileKeys = keysByProfile[profileId], !profileKeys.isEmpty else {
                return []
            }
            var items: [VaultUnlockedItem] = []
            items.reserveCapacity(profileKeys.count)
            for key in profileKeys {
                if let entry = entries[key],
                   entry.item.profileId == profileId,
                   (includeSecrets || entry.item.kind != .secret) {
                    items.append(entry.item)
                }
            }
            return items
        }()
        guard !snapshot.isEmpty else { return [] }
        return Array(
            snapshot
                .sorted { lhs, rhs in
                    if lhs.updatedAt != rhs.updatedAt {
                        return lhs.updatedAt > rhs.updatedAt
                    }
                    return lhs.id < rhs.id
                }
                .prefix(boundedLimit)
        )
    }

    public func search(
        query: String,
        profileId: String,
        includeSecrets: Bool = false,
        limit: Int = 20
    ) -> [VaultUnlockedItem] {
        searchScored(
            query: query,
            profileId: profileId,
            includeSecrets: includeSecrets,
            limit: limit
        ).map(\.item)
    }

    public func searchScored(
        query: String,
        profileId: String,
        includeSecrets: Bool = false,
        limit: Int = 20
    ) -> [(item: VaultUnlockedItem, snippet: String, score: Double)] {
        let boundedLimit = max(1, min(limit, 100))
        let rawKeywords = NormalFtsIndex.extractKeywords(query)
        guard !rawKeywords.isEmpty else { return [] }

        let preparedKeywords: [PreparedKeyword] = rawKeywords.map { kw in
            let isCjk = NormalFtsIndex.containsCjk(kw)
            let prefix3 = (!isCjk && kw.count >= 3) ? String(kw.prefix(3)) : nil
            return PreparedKeyword(raw: kw, isCjk: isCjk, prefix3: prefix3)
        }

        let candidateEntries: [IndexedVaultEntry] = {
            lock.lock()
            defer { lock.unlock() }

            guard let profileKeys = keysByProfile[profileId], !profileKeys.isEmpty else {
                return []
            }

            var candidateKeys = Set<String>()
            for kw in preparedKeywords {
                // 1. O(1) inverted token lookup first
                if let exactHits = tokenToItemKeys[kw.raw] {
                    for key in exactHits where profileKeys.contains(key) {
                        candidateKeys.insert(key)
                    }
                }

                // 2. Fast prefix / CJK candidate fallback
                if kw.isCjk {
                    if kw.raw.unicodeScalars.count > 1,
                       let cjkHits = lookupCjkSubstringCandidateKeysLocked(for: kw.raw, profileKeys: profileKeys) {
                        candidateKeys.formUnion(cjkHits)
                    }
                } else if let prefix3 = kw.prefix3,
                          let prefixHits = prefix3ToItemKeys[prefix3] {
                    for key in prefixHits where profileKeys.contains(key) {
                        candidateKeys.insert(key)
                    }
                }
            }

            guard !candidateKeys.isEmpty else { return [] }
            var resolved: [IndexedVaultEntry] = []
            resolved.reserveCapacity(candidateKeys.count)
            for key in candidateKeys {
                if let entry = entries[key],
                   entry.item.profileId == profileId,
                   (includeSecrets || entry.item.kind != .secret) {
                    resolved.append(entry)
                }
            }
            return resolved
        }()

        guard !candidateEntries.isEmpty else { return [] }

        let keywordCount = Double(preparedKeywords.count)
        var scored: [(item: VaultUnlockedItem, snippet: String, score: Double, matchedCount: Int)] = []
        scored.reserveCapacity(candidateEntries.count)

        for entry in candidateEntries {
            var matchedCount = 0
            var titleMatches = 0

            for kw in preparedKeywords {
                let termMatched: Bool
                if kw.isCjk {
                    termMatched = entry.tokens.contains(kw.raw) || entry.normalizedHaystack.contains(kw.raw)
                } else if let prefix3 = kw.prefix3 {
                    if kw.raw.count == 3 {
                        termMatched = entry.prefixes3.contains(prefix3)
                    } else {
                        termMatched = entry.tokens.contains(kw.raw)
                            || (entry.prefixes3.contains(prefix3)
                                && entry.tokens.contains(where: { $0.hasPrefix(kw.raw) }))
                    }
                } else {
                    termMatched = entry.tokens.contains(kw.raw)
                }

                if termMatched {
                    matchedCount += 1
                    if entry.normalizedTitle.contains(kw.raw) {
                        titleMatches += 1
                    }
                }
            }

            guard matchedCount > 0 else { continue }
            let coverage = Double(matchedCount) / keywordCount
            let score = coverage + Double(matchedCount) + (Double(titleMatches) * 0.25)
            scored.append((
                item: entry.item,
                snippet: entry.snippet,
                score: score,
                matchedCount: matchedCount
            ))
        }

        // Prefer entries matching ALL keywords when available; otherwise rank by coverage & score.
        let fullMatches = scored.filter { $0.matchedCount == preparedKeywords.count }
        let pool = fullMatches.isEmpty ? scored : fullMatches

        return pool
            .sorted { lhs, rhs in
                if lhs.matchedCount != rhs.matchedCount {
                    return lhs.matchedCount > rhs.matchedCount
                }
                if lhs.score != rhs.score {
                    return lhs.score > rhs.score
                }
                if lhs.item.updatedAt != rhs.item.updatedAt {
                    return lhs.item.updatedAt > rhs.item.updatedAt
                }
                return lhs.item.id < rhs.item.id
            }
            .prefix(boundedLimit)
            .map { (item: $0.item, snippet: $0.snippet, score: $0.score) }
    }

    // MARK: - Private Indexing Helpers

    private static func makeItemKey(profileId: String, id: String) -> String {
        "\(profileId)\u{001F}\(id)"
    }

    private func insertEntryLocked(_ entry: IndexedVaultEntry) {
        if let existing = entries[entry.key] {
            unindexEntryLocked(existing)
        }
        entries[entry.key] = entry
        keysByProfile[entry.item.profileId, default: []].insert(entry.key)
        for token in entry.tokens {
            tokenToItemKeys[token, default: []].insert(entry.key)
        }
        for prefix in entry.prefixes3 {
            prefix3ToItemKeys[prefix, default: []].insert(entry.key)
        }
    }

    private func unindexEntryLocked(_ entry: IndexedVaultEntry) {
        entries.removeValue(forKey: entry.key)
        keysByProfile[entry.item.profileId]?.remove(entry.key)
        if keysByProfile[entry.item.profileId]?.isEmpty == true {
            keysByProfile.removeValue(forKey: entry.item.profileId)
        }
        for token in entry.tokens {
            tokenToItemKeys[token]?.remove(entry.key)
            if tokenToItemKeys[token]?.isEmpty == true {
                tokenToItemKeys.removeValue(forKey: token)
            }
        }
        for prefix in entry.prefixes3 {
            prefix3ToItemKeys[prefix]?.remove(entry.key)
            if prefix3ToItemKeys[prefix]?.isEmpty == true {
                prefix3ToItemKeys.removeValue(forKey: prefix)
            }
        }
    }

    private func lookupCjkSubstringCandidateKeysLocked(
        for kw: String,
        profileKeys: Set<String>
    ) -> Set<String>? {
        var intersected: Set<String>?
        for scalar in kw.unicodeScalars where NormalFtsIndex.isCjkScalar(scalar) {
            let unigram = String(scalar)
            guard let matchingKeys = tokenToItemKeys[unigram] else {
                return nil
            }
            if var current = intersected {
                current.formIntersection(matchingKeys)
                if current.isEmpty {
                    return nil
                }
                intersected = current
            } else {
                var initial = matchingKeys
                initial.formIntersection(profileKeys)
                if initial.isEmpty {
                    return nil
                }
                intersected = initial
            }
        }
        return intersected
    }

    private static func buildEntry(for item: VaultUnlockedItem, key: String) -> IndexedVaultEntry {
        let normTitle = item.title.precomposedStringWithCanonicalMapping.lowercased()
        let normTags = item.tags.joined(separator: " ").precomposedStringWithCanonicalMapping.lowercased()
        let normBody = item.secretOrBody.precomposedStringWithCanonicalMapping.lowercased()
        let combined = "\(normTitle)\n\(normTags)\n\(normBody)"
        let tokens = tokenize(combined)
        var prefixes3 = Set<String>()
        prefixes3.reserveCapacity(tokens.count)
        for token in tokens where token.count >= 3 && !NormalFtsIndex.containsCjk(token) {
            prefixes3.insert(String(token.prefix(3)))
        }
        let snippet = makeSnippet(from: item)
        return IndexedVaultEntry(
            key: key,
            item: item,
            normalizedTitle: normTitle,
            normalizedBody: normBody,
            normalizedTags: normTags,
            normalizedHaystack: combined,
            tokens: tokens,
            prefixes3: prefixes3,
            snippet: snippet
        )
    }

    private static func tokenize(_ normalizedLowerText: String) -> Set<String> {
        let stripped = NormalFtsIndex.stripClitics(normalizedLowerText)
        let rawWords = NormalFtsIndex.splitWordTokens(stripped)
        var tokenSet = Set<String>()
        for word in rawWords {
            if NormalFtsIndex.isIndexableToken(word) {
                tokenSet.insert(word)
            }
            if NormalFtsIndex.containsCjk(word) {
                addCjkUnigramsAndBigrams(from: word, into: &tokenSet)
            }
        }
        return tokenSet
    }

    private static func addCjkUnigramsAndBigrams(from word: String, into out: inout Set<String>) {
        var cjkChars: [String] = []
        for ch in word {
            let str = String(ch)
            if str.unicodeScalars.contains(where: NormalFtsIndex.isCjkScalar) {
                cjkChars.append(str)
            } else {
                flushCjkRun(&cjkChars, into: &out)
            }
        }
        flushCjkRun(&cjkChars, into: &out)
    }

    private static func flushCjkRun(_ run: inout [String], into out: inout Set<String>) {
        guard !run.isEmpty else { return }
        for idx in run.indices {
            out.insert(run[idx])
            if idx + 1 < run.count {
                out.insert(run[idx] + run[idx + 1])
            }
        }
        run.removeAll(keepingCapacity: true)
    }

    private static func makeSnippet(from item: VaultUnlockedItem) -> String {
        let trimmed = item.secretOrBody.trimmingCharacters(in: .whitespacesAndNewlines)
        let source = trimmed.isEmpty ? item.title : trimmed
        if source.count <= 240 {
            return source
        }
        return String(source.prefix(240)) + "…"
    }
}
