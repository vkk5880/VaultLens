import Foundation
import VaultLensContracts
import VaultLensCrypto

/// Strictly RAM-only lexical search index for unlocked non-secret `VaultUnlockedItem` records.
/// Never touches SQLite or disk, excludes `RecordKind.secret`, and automatically purges
/// all entries when bound to a `VaultSession` that locks.
public final class VaultRamSearchIndex: @unchecked Sendable {
    private struct CompositeKey: Hashable {
        let profileId: String
        let id: String
    }

    private struct IndexedVaultEntry {
        let item: VaultUnlockedItem
        let normalizedTitle: String
        let normalizedHaystack: String
        let tokens: Set<String>
    }

    private let lock = NSLock()
    private var entries: [CompositeKey: IndexedVaultEntry] = [:]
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

    public func replaceItems(_ items: [VaultUnlockedItem]) {
        var nextEntries: [CompositeKey: IndexedVaultEntry] = [:]
        nextEntries.reserveCapacity(items.count)
        for item in items where item.kind != .secret {
            let key = CompositeKey(profileId: item.profileId, id: item.id)
            nextEntries[key] = Self.buildEntry(for: item)
        }

        lock.lock()
        entries = nextEntries
        lock.unlock()
    }

    public func upsert(_ item: VaultUnlockedItem) {
        guard item.kind != .secret else { return }
        let key = CompositeKey(profileId: item.profileId, id: item.id)
        let built = Self.buildEntry(for: item)

        lock.lock()
        entries[key] = built
        lock.unlock()
    }

    public func remove(id: String) {
        lock.lock()
        entries = entries.filter { $0.key.id != id }
        lock.unlock()
    }

    public func remove(_ id: String) {
        remove(id: id)
    }

    public func remove(id: String, profileId: String) {
        let key = CompositeKey(profileId: profileId, id: id)
        lock.lock()
        entries.removeValue(forKey: key)
        lock.unlock()
    }

    public func clear() {
        lock.lock()
        entries.removeAll(keepingCapacity: false)
        lock.unlock()
    }

    public func allItems(
        profileId: String,
        limit: Int = 20
    ) -> [VaultUnlockedItem] {
        let boundedLimit = max(1, min(limit, 100))
        let snapshot: [VaultUnlockedItem] = {
            lock.lock()
            defer { lock.unlock() }
            return entries.values
                .map(\.item)
                .filter { $0.profileId == profileId && $0.kind != .secret }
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
        limit: Int = 20
    ) -> [VaultUnlockedItem] {
        searchScored(query: query, profileId: profileId, limit: limit).map(\.item)
    }

    public func searchScored(
        query: String,
        profileId: String,
        limit: Int = 20
    ) -> [(item: VaultUnlockedItem, snippet: String, score: Double)] {
        let boundedLimit = max(1, min(limit, 100))
        let keywords = NormalFtsIndex.extractKeywords(query)
        guard !keywords.isEmpty else { return [] }

        let snapshot: [IndexedVaultEntry] = {
            lock.lock()
            defer { lock.unlock() }
            return entries.values.filter { $0.item.profileId == profileId && $0.item.kind != .secret }
        }()
        guard !snapshot.isEmpty else { return [] }

        var scored: [(item: VaultUnlockedItem, snippet: String, score: Double, matchedCount: Int)] = []
        for entry in snapshot {
            var matchedCount = 0
            var titleMatches = 0

            for kw in keywords {
                let termMatched: Bool
                if NormalFtsIndex.containsCjk(kw) {
                    termMatched = entry.tokens.contains(kw) || entry.normalizedHaystack.contains(kw)
                } else if kw.count >= 3 {
                    termMatched = entry.tokens.contains(where: { $0.hasPrefix(kw) })
                } else {
                    termMatched = entry.tokens.contains(kw)
                }

                if termMatched {
                    matchedCount += 1
                    if entry.normalizedTitle.contains(kw) {
                        titleMatches += 1
                    }
                }
            }

            guard matchedCount > 0 else { continue }
            let coverage = Double(matchedCount) / Double(keywords.count)
            let score = coverage + Double(matchedCount) + (Double(titleMatches) * 0.25)
            let snippet = Self.makeSnippet(from: entry.item)
            scored.append((
                item: entry.item,
                snippet: snippet,
                score: score,
                matchedCount: matchedCount
            ))
        }

        // Prefer entries matching ALL keywords when available; otherwise rank by coverage & score.
        let fullMatches = scored.filter { $0.matchedCount == keywords.count }
        let pool = fullMatches.isEmpty ? scored : fullMatches

        return pool
            .sorted { lhs, rhs in
                if lhs.matchedCount != rhs.matchedCount {
                    return lhs.matchedCount > rhs.matchedCount
                }
                if lhs.score != rhs.score {
                    return lhs.score > rhs.score
                }
                return lhs.item.updatedAt > rhs.item.updatedAt
            }
            .prefix(boundedLimit)
            .map { (item: $0.item, snippet: $0.snippet, score: $0.score) }
    }

    // MARK: - Private Indexing Helpers

    private static func buildEntry(for item: VaultUnlockedItem) -> IndexedVaultEntry {
        let normTitle = item.title.precomposedStringWithCanonicalMapping.lowercased()
        let normTags = item.tags.joined(separator: " ").precomposedStringWithCanonicalMapping.lowercased()
        let normBody = item.secretOrBody.precomposedStringWithCanonicalMapping.lowercased()
        let combined = "\(normTitle)\n\(normTags)\n\(normBody)"
        let tokens = tokenize(combined)
        return IndexedVaultEntry(
            item: item,
            normalizedTitle: normTitle,
            normalizedHaystack: combined,
            tokens: tokens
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
