import Foundation
import VaultLensContracts
import VaultLensCrypto

/// Scope-isolated evidence retrieval enforcing pre-ranking privacy boundaries:
/// - `.localRead`: searches active Normal records (non-secret), plus unlocked `VaultRamSearchIndex`
///   matches ONLY when `vaultSession.isUnlocked && includeVault`.
/// - `.cloudEligible`: strictly restricts to `storageTier == .normal && egressPolicy == .approvedCloud`
///   via the isolated `normal_cloud_fts` index and NEVER reads `VaultRamSearchIndex`.
public final class ScopedRetrieval: Sendable {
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

    public func search(
        query: String,
        profileId: String,
        scope: RetrievalScope,
        includeVault: Bool = false,
        limit: Int = 12
    ) throws -> [RetrievedEvidenceSnippet] {
        let boundedLimit = max(1, min(limit, 100))
        let cloudEligibleOnly = (scope == .cloudEligible)

        let normalHits = try ftsIndex.search(
            query: query,
            profileId: profileId,
            cloudEligibleOnly: cloudEligibleOnly,
            limit: boundedLimit
        )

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

        // Strict Vault boundary: NEVER touch VaultRamSearchIndex in .cloudEligible scope,
        // and only read it in .localRead when VaultSession is unlocked AND includeVault is true.
        if scope == .localRead && includeVault {
            if vaultSession.isUnlocked {
                let vaultHits = vaultRamIndex.searchScored(
                    query: query,
                    profileId: profileId,
                    limit: boundedLimit
                )
                for vHit in vaultHits {
                    let item = vHit.item
                    guard item.profileId == profileId, item.kind != .secret else {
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
                    if byRecordId[item.id] == nil {
                        orderedIds.append(item.id)
                    }
                    byRecordId[item.id] = vaultSnippet
                }
            } else {
                // Fail-closed: ensure stale RAM entries cannot linger if VaultSession is locked.
                vaultRamIndex.clear()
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
        limit: Int = 12
    ) throws -> [RetrievedEvidenceSnippet] {
        try search(
            query: query,
            profileId: profileId,
            scope: scope,
            includeVault: includeVault,
            limit: limit
        )
    }
}
