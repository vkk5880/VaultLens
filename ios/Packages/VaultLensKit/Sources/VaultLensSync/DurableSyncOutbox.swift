import Foundation
import VaultLensContracts
import VaultLensCrypto
import VaultLensStorage

/// Crash-atomic SQLite-backed durable sync outbox enforcing `maxOutboxOperations = 1,000`,
/// `maxOutboxBytes = 32 MiB`, Normal-tier `CIPHERTEXT_OPT_IN` eligibility, per-record remote
/// `baseRevision` tracking, and `uncertain` pre-dispatch markers for idempotent receipt reconciliation.
public final class DurableSyncOutbox: @unchecked Sendable {
    public static let maxOutboxOperations = 1_000
    public static let maxOutboxBytes = 32 * 1024 * 1024
    public static let maxForegroundAttempts = 5

    public let database: VaultLensDatabase

    public init(database: VaultLensDatabase) {
        self.database = database
    }

    @discardableResult
    public func enqueueRecord(
        _ record: NormalRecordEntity,
        uid: String,
        deviceId: String,
        generation: Int64,
        policyEpoch: Int64,
        key: UnlockedNormalSyncKey,
        keyUsageBudget: KeyUsageBudget,
        baseRevisionOverride: String?? = nil,
        targetRevision: String = UUID().uuidString.lowercased(),
        operationId: String = UUID().uuidString.lowercased()
    ) throws -> SyncOutboxEntity {
        try SyncCrypto.assertSyncEligible(record)

        let cleanUid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        let canonicalProfile = try requireCanonicalUuid(record.profileId, fieldName: "profileId")
        let canonicalRecordId = try requireCanonicalUuid(record.id, fieldName: "recordId")

        let resolvedBaseRevision: String?
        if let baseRevisionOverride {
            resolvedBaseRevision = baseRevisionOverride
        } else {
            resolvedBaseRevision = try latestBaseRevision(
                profileId: canonicalProfile,
                uid: cleanUid,
                recordId: canonicalRecordId
            )
        }

        let op = try SyncCrypto.sealRecord(
            record,
            uid: cleanUid,
            deviceId: deviceId,
            generation: generation,
            policyEpoch: policyEpoch,
            baseRevision: resolvedBaseRevision,
            targetRevision: targetRevision,
            operationId: operationId,
            key: key,
            keyUsageBudget: keyUsageBudget
        )

        let knownLocalRev = try knownRemoteLocalRevision(
            profileId: canonicalProfile,
            uid: cleanUid,
            recordId: canonicalRecordId
        )
        return try persistOperation(
            op,
            profileId: canonicalProfile,
            localBaseRevision: knownLocalRev,
            coalesceUnflightedForRecord: true
        )
    }

    @discardableResult
    public func enqueueTombstone(
        recordId: String,
        profileId: String,
        localRevision: Int64,
        uid: String,
        deviceId: String,
        generation: Int64,
        policyEpoch: Int64,
        key: UnlockedNormalSyncKey,
        keyUsageBudget: KeyUsageBudget,
        baseRevisionOverride: String?? = nil,
        targetRevision: String = UUID().uuidString.lowercased(),
        operationId: String = UUID().uuidString.lowercased()
    ) throws -> SyncOutboxEntity {
        let cleanUid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        let canonicalProfile = try requireCanonicalUuid(profileId, fieldName: "profileId")
        let canonicalRecordId = try requireCanonicalUuid(recordId, fieldName: "recordId")

        let resolvedBaseRevision: String?
        if let baseRevisionOverride {
            resolvedBaseRevision = baseRevisionOverride
        } else {
            resolvedBaseRevision = try latestBaseRevision(
                profileId: canonicalProfile,
                uid: cleanUid,
                recordId: canonicalRecordId
            )
        }

        let op = try SyncCrypto.sealTombstone(
            recordId: canonicalRecordId,
            profileId: canonicalProfile,
            localRevision: localRevision,
            uid: cleanUid,
            deviceId: deviceId,
            generation: generation,
            policyEpoch: policyEpoch,
            baseRevision: resolvedBaseRevision,
            targetRevision: targetRevision,
            operationId: operationId,
            key: key,
            keyUsageBudget: keyUsageBudget
        )

        let knownLocalRev = try knownRemoteLocalRevision(
            profileId: canonicalProfile,
            uid: cleanUid,
            recordId: canonicalRecordId
        )
        return try persistOperation(
            op,
            profileId: canonicalProfile,
            localBaseRevision: knownLocalRev,
            coalesceUnflightedForRecord: true
        )
    }

    @discardableResult
    public func enqueueOperation(
        _ op: SyncOperationWire,
        profileId: String,
        localBaseRevision: Int64? = nil
    ) throws -> SyncOutboxEntity {
        if op.tier == .vault {
            throw SafeError.of(.policyDenied, message: SyncCrypto.vaultSyncDeniedMessage)
        }
        let canonicalProfile = try requireCanonicalUuid(profileId, fieldName: "profileId")
        return try persistOperation(
            op,
            profileId: canonicalProfile,
            localBaseRevision: localBaseRevision,
            coalesceUnflightedForRecord: false
        )
    }

    public func listPending(
        profileId: String,
        uid: String? = nil,
        limit: Int = 100
    ) throws -> [SyncOutboxEntity] {
        let canonicalProfile = try requireCanonicalUuid(profileId, fieldName: "profileId")
        let rows = try database.listPendingOutbox(
            profileId: canonicalProfile,
            uid: uid,
            limit: max(1, min(limit, Self.maxOutboxOperations))
        )
        return rows.sorted { lhs, rhs in
            if lhs.targetRevision != rhs.targetRevision {
                return lhs.targetRevision < rhs.targetRevision
            }
            if lhs.createdAt != rhs.createdAt {
                return lhs.createdAt < rhs.createdAt
            }
            return lhs.operationId < rhs.operationId
        }
    }

    public func hasPendingOperations(
        profileId: String,
        uid: String? = nil,
        recordId: String
    ) throws -> Bool {
        let pending = try listPending(profileId: profileId, uid: uid, limit: Self.maxOutboxOperations)
        return pending.contains(where: { $0.recordId == recordId })
    }

    /// Persists an `uncertain` in-flight marker and increments `attempt_count` BEFORE network dispatch
    /// so lost ACKs trigger server receipt reconciliation rather than blind replay.
    public func markUncertainBeforeDispatch(operationId: String) throws {
        try database.inTransaction {
            try database.incrementOutboxAttempt(operationId: operationId)
            try database.setSetting(key: Self.uncertainKey(operationId), value: "1")
        }
    }

    public func isUncertain(operationId: String) throws -> Bool {
        (try database.getSetting(key: Self.uncertainKey(operationId))) == "1"
    }

    public func restorePendingFromUncertain(operationId: String) throws {
        try database.deleteSetting(key: Self.uncertainKey(operationId))
    }

    public func markConfirmed(
        operationId: String,
        profileId: String,
        uid: String,
        recordId: String,
        remoteRevision: String,
        localRevision: Int64
    ) throws {
        try database.inTransaction {
            try database.removeOutbox(operationId: operationId)
            try database.deleteSetting(key: Self.uncertainKey(operationId))
            try setKnownRemoteRevision(
                profileId: profileId,
                uid: uid,
                recordId: recordId,
                revision: remoteRevision,
                localRevision: localRevision
            )
        }
    }

    public func remove(operationId: String) throws {
        try database.inTransaction {
            try database.removeOutbox(operationId: operationId)
            try database.deleteSetting(key: Self.uncertainKey(operationId))
        }
    }

    public func removeForRecord(recordId: String, profileId: String) throws {
        let existing = try listPending(profileId: profileId, limit: Self.maxOutboxOperations)
            .filter { $0.recordId == recordId }
        try database.inTransaction {
            for item in existing {
                try database.deleteSetting(key: Self.uncertainKey(item.operationId))
            }
            try database.removeOutboxForRecord(recordId: recordId, profileId: profileId, tier: .normal)
        }
    }

    public func clearAllPending(profileId: String, uid: String? = nil) throws {
        let existing = try listPending(profileId: profileId, uid: uid, limit: Self.maxOutboxOperations)
        try database.inTransaction {
            for item in existing {
                try database.removeOutbox(operationId: item.operationId)
                try database.deleteSetting(key: Self.uncertainKey(item.operationId))
            }
        }
    }

    public func knownRemoteRevision(
        profileId: String,
        uid: String,
        recordId: String
    ) throws -> String? {
        try database.getSetting(key: Self.remoteRevKey(profileId: profileId, uid: uid, recordId: recordId))
    }

    public func knownRemoteLocalRevision(
        profileId: String,
        uid: String,
        recordId: String
    ) throws -> Int64? {
        guard let raw = try database.getSetting(
            key: Self.remoteLocalRevKey(profileId: profileId, uid: uid, recordId: recordId)
        ) else {
            return nil
        }
        return Int64(raw)
    }

    public func setKnownRemoteRevision(
        profileId: String,
        uid: String,
        recordId: String,
        revision: String?,
        localRevision: Int64?
    ) throws {
        let revKey = Self.remoteRevKey(profileId: profileId, uid: uid, recordId: recordId)
        let localRevKey = Self.remoteLocalRevKey(profileId: profileId, uid: uid, recordId: recordId)
        if let revision, !revision.isEmpty {
            try database.setSetting(key: revKey, value: revision)
        } else {
            try database.deleteSetting(key: revKey)
        }
        if let localRevision {
            try database.setSetting(key: localRevKey, value: String(localRevision))
        } else {
            try database.deleteSetting(key: localRevKey)
        }
    }

    // MARK: - Private Helpers

    private func latestBaseRevision(
        profileId: String,
        uid: String,
        recordId: String
    ) throws -> String? {
        let pendingForRecord = try listPending(profileId: profileId, uid: uid, limit: Self.maxOutboxOperations)
            .filter { $0.recordId == recordId }
        for row in pendingForRecord.reversed() {
            if try isUncertain(operationId: row.operationId),
               let parsed = try? SyncWireCodec.parseOperation(row.canonicalJson) {
                return parsed.targetRevision
            }
        }
        return try knownRemoteRevision(profileId: profileId, uid: uid, recordId: recordId)
    }

    private func persistOperation(
        _ op: SyncOperationWire,
        profileId: String,
        localBaseRevision: Int64?,
        coalesceUnflightedForRecord: Bool
    ) throws -> SyncOutboxEntity {
        let canonicalJson = SyncWireCodec.canonicalOperationJson(op, zeroPolicyEpochForDigest: false)
        let digestHex = SyncWireCodec.computeOperationDigest(op)
        let newBytes = canonicalJson.utf8.count

        let entity = SyncOutboxEntity(
            operationId: op.operationId,
            profileId: profileId,
            uid: op.uid,
            recordId: op.recordId,
            tier: op.tier,
            targetRevision: op.localRevision,
            baseRevision: localBaseRevision ?? op.baseRevisionNumber,
            tombstone: op.tombstone,
            canonicalJson: canonicalJson,
            digestHex: digestHex,
            createdAt: formatUtcInstant(),
            attemptCount: 0
        )

        try database.inTransaction {
            var active = try database.listPendingOutbox(
                profileId: profileId,
                uid: nil,
                limit: Self.maxOutboxOperations
            )

            if coalesceUnflightedForRecord {
                var retained: [SyncOutboxEntity] = []
                retained.reserveCapacity(active.count)
                for row in active {
                    if row.uid == op.uid &&
                        row.recordId == op.recordId &&
                        row.operationId != op.operationId {
                        let uncertain = try isUncertain(operationId: row.operationId)
                        if !uncertain {
                            try database.removeOutbox(operationId: row.operationId)
                        } else {
                            retained.append(row)
                        }
                    } else {
                        retained.append(row)
                    }
                }
                active = retained
            }

            let filtered = active.filter { $0.operationId != op.operationId }
            guard filtered.count < Self.maxOutboxOperations else {
                throw SafeError.of(.quota, message: "Sync outbox operation cap (\(Self.maxOutboxOperations)) reached")
            }
            let existingBytes = filtered.reduce(0) { $0 + $1.canonicalJson.utf8.count }
            guard existingBytes + newBytes <= Self.maxOutboxBytes else {
                throw SafeError.of(.quota, message: "Sync outbox byte budget (32 MiB) exceeded")
            }

            try database.enqueueOutbox(entity)
        }

        return entity
    }

    private static func uncertainKey(_ operationId: String) -> String {
        "sync:uncertain_op:\(operationId)"
    }

    private static func remoteRevKey(profileId: String, uid: String, recordId: String) -> String {
        "sync:remote_rev:\(profileId):\(uid):\(recordId)"
    }

    private static func remoteLocalRevKey(profileId: String, uid: String, recordId: String) -> String {
        "sync:remote_local_rev:\(profileId):\(uid):\(recordId)"
    }
}
