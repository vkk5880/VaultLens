import Foundation
import VaultLensContracts
import VaultLensCrypto

public struct TieredRagResult: Sendable, Equatable {
    public let allLocalSnippets: [RetrievedEvidenceSnippet]
    public let cloudEligibleSnippets: [RetrievedEvidenceSnippet]
    public let protectedOnlySnippets: [RetrievedEvidenceSnippet]

    public init(
        allLocalSnippets: [RetrievedEvidenceSnippet] = [],
        cloudEligibleSnippets: [RetrievedEvidenceSnippet] = [],
        protectedOnlySnippets: [RetrievedEvidenceSnippet] = []
    ) {
        self.allLocalSnippets = allLocalSnippets
        self.cloudEligibleSnippets = cloudEligibleSnippets
        self.protectedOnlySnippets = protectedOnlySnippets
    }
}

/// Scope-isolated evidence retrieval enforcing pre-ranking privacy boundaries:
/// - `.localRead`: searches active Normal records with zero-error SQLite FTS wrapping and automatic
///   recent-record fallback when FTS returns empty or encounters punctuation-only / broad queries,
///   plus unlocked `VaultRamSearchIndex` matches ONLY when `vaultSession.isUnlocked && (includeVault || includeProtectedSecrets)`
///   (allowing `.secret` items ONLY when `includeProtectedSecrets == true`).
/// - `.cloudEligible`: strictly restricts to `storageTier == .normal && egressPolicy == .approvedCloud && kind != .secret`
///   via the isolated `normal_cloud_fts` index and NEVER reads `VaultRamSearchIndex` or returns `.secret`, `.vault`, or `.never` records.
public final class ScopedRetrieval: Sendable {
    private static let broadWorkspaceOverviewTokens: Set<String> = [
        "note", "notes", "document", "documents", "file", "files",
        "saved", "workspace", "everything", "data", "record", "records",
        "vault", "item", "items", "summary", "overview", "content",
        "contents", "knowledge", "library", "stored", "information",
        "info", "recent", "here",
    ]

    public let database: VaultLensDatabase
    public let ftsIndex: NormalFtsIndex
    public let vaultRamIndex: VaultRamSearchIndex
    public let vaultSession: VaultSession

    public init(
        database: VaultLensDatabase,
        ftsIndex: NormalFtsIndex? = nil,
        vaultRamIndex: VaultRamSearchIndex,
        vaultSession: VaultSession
    ) {
        self.database = database
        self.ftsIndex = ftsIndex ?? NormalFtsIndex(database: database)
        self.vaultRamIndex = vaultRamIndex
        self.vaultSession = vaultSession
    }

    public convenience init(
        database: VaultLensDatabase,
        vaultSession: VaultSession,
        vaultRamIndex: VaultRamSearchIndex
    ) {
        self.init(
            database: database,
            ftsIndex: nil,
            vaultRamIndex: vaultRamIndex,
            vaultSession: vaultSession
        )
    }

    public static func isBroadWorkspaceOverviewQuery(_ query: String) -> Bool {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let keywords = NormalFtsIndex.extractKeywords(trimmed)
        if keywords.isEmpty {
            return true
        }
        return keywords.allSatisfy { broadWorkspaceOverviewTokens.contains($0) }
    }

    public func retrieveTiered(
        query: String,
        profileId: String,
        includeVault: Bool = false,
        includeProtectedSecrets: Bool = false,
        limit: Int = 8
    ) throws -> TieredRagResult {
        let allLocal = try search(
            query: query,
            profileId: profileId,
            scope: .localRead,
            includeVault: includeVault,
            includeProtectedSecrets: includeProtectedSecrets,
            limit: limit
        )
        let cloudEligible = allLocal.filter {
            $0.storageTier == .normal && $0.egressPolicy == .approvedCloud && $0.kind != .secret
        }
        let protectedOnly = allLocal.filter {
            ($0.storageTier == .vault || $0.egressPolicy != .approvedCloud || $0.kind == .secret)
                && (includeProtectedSecrets || $0.kind != .secret)
        }
        return TieredRagResult(
            allLocalSnippets: allLocal,
            cloudEligibleSnippets: cloudEligible,
            protectedOnlySnippets: protectedOnly
        )
    }

    public func search(
        query: String,
        profileId: String,
        scope: RetrievalScope,
        includeVault: Bool = false,
        includeProtectedSecrets: Bool = false,
        limit: Int = 12
    ) throws -> [RetrievedEvidenceSnippet] {
        let boundedLimit = max(1, min(limit, 100))
        let cloudEligibleOnly = (scope == .cloudEligible)

        let normalHits: [(record: NormalRecordEntity, snippet: String, score: Double)]
        if scope == .localRead {
            // Zero-error Local AI guarantee: malformed/special-character queries never throw unhandled FTS errors.
            normalHits = (try? ftsIndex.search(
                query: query,
                profileId: profileId,
                cloudEligibleOnly: false,
                limit: boundedLimit
            )) ?? []
        } else {
            normalHits = try ftsIndex.search(
                query: query,
                profileId: profileId,
                cloudEligibleOnly: true,
                limit: boundedLimit
            )
        }

        var byRecordId: [String: RetrievedEvidenceSnippet] = [:]
        var orderedIds: [String] = []

        for hit in normalHits {
            let record = hit.record
            guard record.profileId == profileId,
                  record.state == .active,
                  record.storageTier == .normal,
                  record.kind != .secret else {
                continue
            }
            if cloudEligibleOnly && record.egressPolicy != .approvedCloud {
                continue
            }

            let candidate = RetrievedEvidenceSnippet(
                recordId: record.id,
                title: record.title,
                kind: record.kind,
                snippet: hit.snippet,
                score: hit.score,
                egressPolicy: record.egressPolicy,
                contentHash: record.contentHash,
                attachmentBlobHash: record.attachmentBlobHash,
                attachmentMimeType: record.attachmentMimeType,
                storageTier: .normal,
                revision: record.revision,
                policyVersion: record.policyVersion
            )

            if let existing = byRecordId[record.id] {
                if candidate.score > existing.score {
                    byRecordId[record.id] = candidate
                }
            } else {
                byRecordId[record.id] = candidate
                orderedIds.append(record.id)
            }
        }

        // Strict Vault & Secret boundary: NEVER touch VaultRamSearchIndex in .cloudEligible scope,
        // and only read it in .localRead when VaultSession is unlocked AND (includeVault || includeProtectedSecrets).
        if scope == .localRead && (includeVault || includeProtectedSecrets) {
            if vaultSession.isUnlocked {
                let vaultHits = vaultRamIndex.searchScored(
                    query: query,
                    profileId: profileId,
                    includeSecrets: includeProtectedSecrets,
                    limit: boundedLimit
                )
                for vHit in vaultHits {
                    let item = vHit.item
                    guard item.profileId == profileId,
                          includeProtectedSecrets || item.kind != .secret else {
                        continue
                    }
                    let vaultSnippet = RetrievedEvidenceSnippet(
                        recordId: item.id,
                        title: item.title,
                        kind: item.kind,
                        snippet: vHit.snippet,
                        score: vHit.score,
                        egressPolicy: .never,
                        contentHash: nil,
                        attachmentBlobHash: nil,
                        attachmentMimeType: nil,
                        storageTier: .vault,
                        revision: item.revision,
                        policyVersion: 1
                    )
                    if let existing = byRecordId[item.id] {
                        if vaultSnippet.score >= existing.score {
                            byRecordId[item.id] = vaultSnippet
                        }
                    } else {
                        orderedIds.append(item.id)
                        byRecordId[item.id] = vaultSnippet
                    }
                }
            } else {
                // Fail-closed: ensure stale RAM entries cannot linger if VaultSession is locked.
                vaultRamIndex.clear()
            }
        }

        // Fallback when no lexical matches hit:
        // - In .localRead: always fall back gracefully to recent active records (plus unlocked Vault / authorized Secret items)
        //   when FTS/RAM lexical lookup returns 0 matches, empty/punctuation-only input, or broad overview queries.
        // - In .cloudEligible: strictly fall back only on broad workspace overview queries using cloud-approved Normal records.
        if byRecordId.isEmpty {
            if scope == .localRead || Self.isBroadWorkspaceOverviewQuery(query) {
                return try fallbackBroadOverview(
                    profileId: profileId,
                    scope: scope,
                    includeVault: includeVault,
                    includeProtectedSecrets: includeProtectedSecrets,
                    boundedLimit: boundedLimit
                )
            }
        }

        let merged = orderedIds.compactMap { byRecordId[$0] }
        return Array(
            merged.sorted { lhs, rhs in
                if lhs.score != rhs.score {
                    return lhs.score > rhs.score
                }
                return lhs.recordId < rhs.recordId
            }.prefix(boundedLimit)
        )
    }

    public func retrieve(
        query: String,
        profileId: String,
        scope: RetrievalScope,
        includeVault: Bool = false,
        includeProtectedSecrets: Bool = false,
        limit: Int = 12
    ) throws -> [RetrievedEvidenceSnippet] {
        try search(
            query: query,
            profileId: profileId,
            scope: scope,
            includeVault: includeVault,
            includeProtectedSecrets: includeProtectedSecrets,
            limit: limit
        )
    }

    // MARK: - Private Helpers

    private func fallbackBroadOverview(
        profileId: String,
        scope: RetrievalScope,
        includeVault: Bool,
        includeProtectedSecrets: Bool,
        boundedLimit: Int
    ) throws -> [RetrievedEvidenceSnippet] {
        switch scope {
        case .cloudEligible:
            let records = try database.listCloudEligibleNormalRecords(profileId: profileId)
            var snippets: [RetrievedEvidenceSnippet] = []
            snippets.reserveCapacity(min(boundedLimit, records.count))
            for record in records {
                guard record.profileId == profileId,
                      record.state == .active,
                      record.storageTier == .normal,
                      record.egressPolicy == .approvedCloud,
                      record.kind != .secret else {
                    continue
                }
                snippets.append(
                    RetrievedEvidenceSnippet(
                        recordId: record.id,
                        title: record.title,
                        kind: record.kind,
                        snippet: Self.makeOverviewSnippet(body: record.markdownBody, fallbackTitle: record.title),
                        score: 0.5,
                        egressPolicy: .approvedCloud,
                        contentHash: record.contentHash,
                        attachmentBlobHash: record.attachmentBlobHash,
                        attachmentMimeType: record.attachmentMimeType,
                        storageTier: .normal,
                        revision: record.revision,
                        policyVersion: record.policyVersion
                    )
                )
                if snippets.count >= boundedLimit {
                    break
                }
            }
            return snippets

        case .localRead:
            var normalCandidates: [(updatedAt: String, snippet: RetrievedEvidenceSnippet)] = []
            var vaultCandidates: [(updatedAt: String, snippet: RetrievedEvidenceSnippet)] = []
            var seenIds = Set<String>()

            let normalRecords = (try? database.listNormalRecords(profileId: profileId)) ?? []
            for record in normalRecords {
                guard record.profileId == profileId,
                      record.state == .active,
                      record.storageTier == .normal,
                      record.kind != .secret else {
                    continue
                }
                if seenIds.insert(record.id).inserted {
                    normalCandidates.append((
                        updatedAt: record.updatedAt,
                        snippet: RetrievedEvidenceSnippet(
                            recordId: record.id,
                            title: record.title,
                            kind: record.kind,
                            snippet: Self.makeOverviewSnippet(body: record.markdownBody, fallbackTitle: record.title),
                            score: 0.5,
                            egressPolicy: record.egressPolicy,
                            contentHash: record.contentHash,
                            attachmentBlobHash: record.attachmentBlobHash,
                            attachmentMimeType: record.attachmentMimeType,
                            storageTier: .normal,
                            revision: record.revision,
                            policyVersion: record.policyVersion
                        )
                    ))
                }
            }

            if includeVault || includeProtectedSecrets {
                if vaultSession.isUnlocked {
                    let vaultItems = vaultRamIndex.allItems(
                        profileId: profileId,
                        includeSecrets: includeProtectedSecrets,
                        limit: boundedLimit
                    )
                    for item in vaultItems {
                        guard item.profileId == profileId,
                              includeProtectedSecrets || item.kind != .secret else {
                            continue
                        }
                        if seenIds.insert(item.id).inserted {
                            vaultCandidates.append((
                                updatedAt: item.updatedAt,
                                snippet: RetrievedEvidenceSnippet(
                                    recordId: item.id,
                                    title: item.title,
                                    kind: item.kind,
                                    snippet: Self.makeOverviewSnippet(body: item.secretOrBody, fallbackTitle: item.title),
                                    score: 0.5,
                                    egressPolicy: .never,
                                    contentHash: nil,
                                    attachmentBlobHash: nil,
                                    attachmentMimeType: nil,
                                    storageTier: .vault,
                                    revision: item.revision,
                                    policyVersion: 1
                                )
                            ))
                        }
                    }
                } else {
                    vaultRamIndex.clear()
                }
            }

            let allCandidates = (normalCandidates + vaultCandidates).sorted { lhs, rhs in
                if lhs.updatedAt != rhs.updatedAt {
                    return lhs.updatedAt > rhs.updatedAt
                }
                return lhs.snippet.recordId < rhs.snippet.recordId
            }

            if allCandidates.count <= boundedLimit || vaultCandidates.isEmpty {
                return Array(allCandidates.prefix(boundedLimit).map(\.snippet))
            }

            // Ensure unlocked Vault / authorized Secret items remain visible in Local AI overview
            // even when many newer Normal notes exist.
            let reservedVaultCount = min(vaultCandidates.count, max(1, boundedLimit / 2))
            let topVault = Array(
                vaultCandidates.sorted { lhs, rhs in
                    if lhs.updatedAt != rhs.updatedAt {
                        return lhs.updatedAt > rhs.updatedAt
                    }
                    return lhs.snippet.recordId < rhs.snippet.recordId
                }.prefix(reservedVaultCount)
            )
            let reservedIds = Set(topVault.map { $0.snippet.recordId })
            var selected = topVault
            selected.reserveCapacity(boundedLimit)
            for candidate in allCandidates where !reservedIds.contains(candidate.snippet.recordId) {
                if selected.count >= boundedLimit {
                    break
                }
                selected.append(candidate)
            }
            return selected.sorted { lhs, rhs in
                if lhs.updatedAt != rhs.updatedAt {
                    return lhs.updatedAt > rhs.updatedAt
                }
                return lhs.snippet.recordId < rhs.snippet.recordId
            }.map(\.snippet)
        }
    }

    private static func makeOverviewSnippet(body: String, fallbackTitle: String) -> String {
        let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
        let source = trimmed.isEmpty ? fallbackTitle : trimmed
        if source.count <= 240 {
            return source
        }
        return String(source.prefix(240)) + "…"
    }
}
