import Foundation
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy
import VaultLensStorage

/// Summary of an online Cloud Sync execution cycle (`push` + `pull` + conflict detection).
public struct SyncSummary: Codable, Sendable, Equatable, Hashable {
    public let pushedCount: Int
    public let pulledCount: Int
    public let conflictCount: Int
    public let skippedCount: Int
    public let syncedAtIso: String

    public init(
        pushedCount: Int,
        pulledCount: Int,
        conflictCount: Int,
        skippedCount: Int,
        syncedAtIso: String = formatUtcInstant()
    ) {
        self.pushedCount = pushedCount
        self.pulledCount = pulledCount
        self.conflictCount = conflictCount
        self.skippedCount = skippedCount
        self.syncedAtIso = syncedAtIso
    }
}

/// Fail-closed ciphertext Cloud Sync coordinator gated exclusively through `NetworkAdmissionBroker` (`.cloudSync`).
///
/// Security & consistency invariants:
/// - Acquires and mid-flight verifies a `.cloudSync` `AdmissionPermit` on every remote operation.
/// - Blocks all sync network activity whenever `DeviceOnlyState.effectiveDeviceOnly` is ON or `VaultSession` is unlocked.
/// - Rejects `.vault` and `.never` records immediately (`SafeError.of(.policyDenied, message: "Vault records never enter Cloud Sync")`).
/// - Pushes queued `DurableSyncOutbox` entries atomically with idempotency receipt reconciliation on lost ACKs.
/// - Pulls remote Normal ciphertext records, detects revision/tombstone conflicts, and resolves via `.keepLocal`, `.acceptRemote`, or `.keepBothSiblings`.
public final class SyncEngine: @unchecked Sendable {
    public let database: VaultLensDatabase
    public let outbox: DurableSyncOutbox
    public let broker: NetworkAdmissionBroker
    public let accountScope: AccountScope
    public let keyStore: NormalKeyStore
    public let transport: any SyncTransportStore
    public let vaultSession: VaultSession?
    public var syncReleaseEnabled: Bool

    private let conflictLock = NSLock()
    private var conflictsByProfile: [String: [String: SyncConflictItem]] = [:]

    public init(
        database: VaultLensDatabase,
        outbox: DurableSyncOutbox? = nil,
        broker: NetworkAdmissionBroker,
        accountScope: AccountScope,
        keyStore: NormalKeyStore,
        transport: any SyncTransportStore = FirestoreSyncStore(),
        vaultSession: VaultSession? = nil,
        syncReleaseEnabled: Bool = true
    ) {
        self.database = database
        self.outbox = outbox ?? DurableSyncOutbox(database: database)
        self.broker = broker
        self.accountScope = accountScope
        self.keyStore = keyStore
        self.transport = transport
        self.vaultSession = vaultSession
        self.syncReleaseEnabled = syncReleaseEnabled
    }

    // MARK: - Local Outbox Enqueue APIs

    @discardableResult
    public func enqueueUpsert(_ record: NormalRecordEntity) throws -> SyncOutboxEntity {
        try SyncCrypto.assertSyncEligible(record)
        let scopeState = try requireEligibleSyncScope(expectedProfileId: record.profileId)
        guard let uid = scopeState.uid else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync requires a signed-in Google account")
        }
        guard let key = try keyStore.loadKey(uid: uid, profileId: scopeState.profileId) else {
            throw SafeError.of(.policyDenied, message: "Normal sync key is not unlocked")
        }

        let generation = max(1, scopeState.accountGeneration)
        return try outbox.enqueueRecord(
            record,
            uid: uid,
            deviceId: scopeState.deviceId,
            generation: generation,
            policyEpoch: broker.epochStore.currentEpoch,
            key: key,
            keyUsageBudget: keyStore.keyUsageBudget
        )
    }

    @discardableResult
    public func enqueueDelete(
        recordId: String,
        profileId: String,
        localRevision: Int64
    ) throws -> SyncOutboxEntity {
        let scopeState = try requireEligibleSyncScope(expectedProfileId: profileId)
        guard let uid = scopeState.uid else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync requires a signed-in Google account")
        }
        guard let key = try keyStore.loadKey(uid: uid, profileId: scopeState.profileId) else {
            throw SafeError.of(.policyDenied, message: "Normal sync key is not unlocked")
        }

        let generation = max(1, scopeState.accountGeneration)
        return try outbox.enqueueTombstone(
            recordId: recordId,
            profileId: scopeState.profileId,
            localRevision: max(1, localRevision),
            uid: uid,
            deviceId: scopeState.deviceId,
            generation: generation,
            policyEpoch: broker.epochStore.currentEpoch,
            key: key,
            keyUsageBudget: keyStore.keyUsageBudget
        )
    }

    // MARK: - Full Sync Cycle (Push + Pull)

    public func syncNow(
        enrollRemoteDeviceIfNeeded: Bool = false
    ) async throws -> SyncSummary {
        guard syncReleaseEnabled else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync release flag is disabled")
        }

        let scopeState = try requireEligibleSyncScope(expectedProfileId: nil)
        guard let uid = scopeState.uid else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync requires a signed-in Google account")
        }
        guard let key = try keyStore.loadKey(uid: uid, profileId: scopeState.profileId) else {
            throw SafeError.of(.policyDenied, message: "Normal sync key is not provisioned or unlocked")
        }

        var effectiveGeneration = max(1, scopeState.accountGeneration)
        if enrollRemoteDeviceIfNeeded && key.canEncrypt {
            effectiveGeneration = try await executeCloudSyncEffect(
                recordPolicies: [Self.syncAdmissionPolicy],
                payloadBytes: 256
            ) { _ in
                try await self.transport.enrollNormalSyncDevice(
                    uid: uid,
                    deviceId: scopeState.deviceId,
                    namespace: key.namespace,
                    keyId: key.keyId,
                    envelope: key.envelope
                )
            }
        }

        let pushStats = try await pushPendingInternal(
            profileId: scopeState.profileId,
            uid: uid,
            deviceId: scopeState.deviceId,
            generation: effectiveGeneration,
            key: key
        )
        let pullStats = try await pullRemoteInternal(
            profileId: scopeState.profileId,
            uid: uid,
            key: key
        )

        let syncedAt = formatUtcInstant()
        try? database.setSetting(
            key: "sync:last_synced_at:\(scopeState.profileId):\(uid)",
            value: syncedAt
        )

        return SyncSummary(
            pushedCount: pushStats.pushed,
            pulledCount: pullStats.pulled,
            conflictCount: pushStats.conflicts + pullStats.conflicts,
            skippedCount: pushStats.skipped + pullStats.skipped,
            syncedAtIso: syncedAt
        )
    }

    public func pushPending() async throws -> SyncSummary {
        guard syncReleaseEnabled else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync release flag is disabled")
        }
        let scopeState = try requireEligibleSyncScope(expectedProfileId: nil)
        guard let uid = scopeState.uid else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync requires a signed-in Google account")
        }
        guard let key = try keyStore.loadKey(uid: uid, profileId: scopeState.profileId) else {
            throw SafeError.of(.policyDenied, message: "Normal sync key is not unlocked")
        }

        let stats = try await pushPendingInternal(
            profileId: scopeState.profileId,
            uid: uid,
            deviceId: scopeState.deviceId,
            generation: max(1, scopeState.accountGeneration),
            key: key
        )
        return SyncSummary(
            pushedCount: stats.pushed,
            pulledCount: 0,
            conflictCount: stats.conflicts,
            skippedCount: stats.skipped,
            syncedAtIso: formatUtcInstant()
        )
    }

    public func pullRemote() async throws -> SyncSummary {
        guard syncReleaseEnabled else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync release flag is disabled")
        }
        let scopeState = try requireEligibleSyncScope(expectedProfileId: nil)
        guard let uid = scopeState.uid else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync requires a signed-in Google account")
        }
        guard let key = try keyStore.loadKey(uid: uid, profileId: scopeState.profileId) else {
            throw SafeError.of(.policyDenied, message: "Normal sync key is not unlocked")
        }

        let stats = try await pullRemoteInternal(
            profileId: scopeState.profileId,
            uid: uid,
            key: key
        )
        return SyncSummary(
            pushedCount: 0,
            pulledCount: stats.pulled,
            conflictCount: stats.conflicts,
            skippedCount: stats.skipped,
            syncedAtIso: formatUtcInstant()
        )
    }

    // MARK: - Conflict Inspection & Resolution

    public func activeConflicts(profileId: String? = nil) -> [SyncConflictItem] {
        let targetProfile = profileId ?? broker.epochStore.activeProfileId
        return conflictLock.withLock {
            guard let map = conflictsByProfile[targetProfile] else {
                return []
            }
            return map.values.sorted { lhs, rhs in
                if lhs.detectedAtIso != rhs.detectedAtIso {
                    return lhs.detectedAtIso > rhs.detectedAtIso
                }
                return lhs.recordId < rhs.recordId
            }
        }
    }

    /// Resolves a detected `SyncConflictItem` using `.keepLocal`, `.acceptRemote`, or `.keepBothSiblings`.
    public func resolveConflict(
        recordId: String,
        choice: SyncConflictResolutionChoice,
        profileId: String? = nil
    ) throws {
        let resolvedProfile = try requireCanonicalUuid(
            profileId ?? broker.epochStore.activeProfileId,
            fieldName: "profileId"
        )
        let canonicalRecordId = try requireCanonicalUuid(recordId, fieldName: "recordId")

        guard let conflict = conflictLock.withLock({ conflictsByProfile[resolvedProfile]?[canonicalRecordId] }) else {
            throw SafeError.of(.invalidInput, message: "No active sync conflict found for recordId: \(canonicalRecordId)")
        }

        let scopeState = try accountScope.currentState()

        switch choice {
        case .acceptRemote:
            try database.inTransaction {
                try outbox.removeForRecord(recordId: canonicalRecordId, profileId: resolvedProfile)
                if conflict.remoteTombstone {
                    try database.deleteNormalRecord(id: canonicalRecordId, profileId: resolvedProfile)
                } else if let remoteRecord = conflict.remoteRecord {
                    try database.upsertNormalRecord(remoteRecord)
                }
                if let uid = scopeState.uid {
                    try outbox.setKnownRemoteRevision(
                        profileId: resolvedProfile,
                        uid: uid,
                        recordId: canonicalRecordId,
                        revision: conflict.remoteRevision,
                        localRevision: conflict.remoteLocalRevision ?? conflict.remoteRecord?.revision
                    )
                }
            }
            removeConflict(profileId: resolvedProfile, recordId: canonicalRecordId)

        case .keepBothSiblings:
            let nowIso = formatUtcInstant()
            let currentLocal: NormalRecordEntity?
            if let existingLocal = conflict.localRecord {
                currentLocal = existingLocal
            } else {
                currentLocal = try database.getNormalRecord(id: canonicalRecordId, profileId: resolvedProfile)
            }

            if let currentLocal, currentLocal.storageTier == .vault || currentLocal.kind == .secret {
                throw SafeError.of(.policyDenied, message: SyncCrypto.vaultSyncDeniedMessage)
            }

            let clonedLocal: NormalRecordEntity? = currentLocal.map { localRecord in
                NormalRecordEntity(
                    id: UUID().uuidString.lowercased(),
                    profileId: resolvedProfile,
                    revision: 1,
                    kind: localRecord.kind,
                    title: localRecord.title + " (Local Copy)",
                    markdownBody: localRecord.markdownBody,
                    tags: localRecord.tags,
                    storageTier: .normal,
                    egressPolicy: localRecord.egressPolicy,
                    syncPolicy: localRecord.syncPolicy,
                    policyVersion: max(1, localRecord.policyVersion),
                    state: .active,
                    origin: localRecord.origin,
                    contentHash: localRecord.contentHash,
                    attachmentBlobHash: localRecord.attachmentBlobHash,
                    attachmentMimeType: localRecord.attachmentMimeType,
                    attachmentFileName: localRecord.attachmentFileName,
                    datasetColumnsJson: localRecord.datasetColumnsJson,
                    datasetRowCount: localRecord.datasetRowCount,
                    createdAt: localRecord.createdAt,
                    updatedAt: nowIso
                )
            }

            let resolvedRemoteRecord: NormalRecordEntity?
            if conflict.remoteTombstone {
                resolvedRemoteRecord = nil
            } else if let remoteRecord = conflict.remoteRecord {
                resolvedRemoteRecord = remoteRecord
            } else if let remoteWire = conflict.remoteWire,
                      let uid = scopeState.uid,
                      let key = try keyStore.loadKey(uid: uid, profileId: resolvedProfile) {
                resolvedRemoteRecord = try? SyncCrypto.openRemoteRecord(
                    remoteWire,
                    uid: uid,
                    targetProfileId: resolvedProfile,
                    key: key
                )
            } else {
                resolvedRemoteRecord = nil
            }

            try database.inTransaction {
                try outbox.removeForRecord(recordId: canonicalRecordId, profileId: resolvedProfile)
                if let clonedLocal {
                    try database.upsertNormalRecord(clonedLocal)
                }
                if conflict.remoteTombstone {
                    try database.deleteNormalRecord(id: canonicalRecordId, profileId: resolvedProfile)
                } else if let resolvedRemoteRecord {
                    try database.upsertNormalRecord(resolvedRemoteRecord)
                }
                if let uid = scopeState.uid {
                    try outbox.setKnownRemoteRevision(
                        profileId: resolvedProfile,
                        uid: uid,
                        recordId: canonicalRecordId,
                        revision: conflict.remoteRevision,
                        localRevision: conflict.remoteLocalRevision ?? resolvedRemoteRecord?.revision
                    )
                }
            }

            if let clonedLocal,
               clonedLocal.syncPolicy == .ciphertextOptIn,
               clonedLocal.egressPolicy != .never,
               scopeState.isSignedIn,
               scopeState.normalSyncOptIn,
               let uid = scopeState.uid,
               let key = try keyStore.loadKey(uid: uid, profileId: resolvedProfile),
               key.canEncrypt {
                _ = try outbox.enqueueRecord(
                    clonedLocal,
                    uid: uid,
                    deviceId: scopeState.deviceId,
                    generation: max(1, scopeState.accountGeneration),
                    policyEpoch: broker.epochStore.currentEpoch,
                    key: key,
                    keyUsageBudget: keyStore.keyUsageBudget,
                    baseRevisionOverride: .some(nil)
                )
            }

            removeConflict(profileId: resolvedProfile, recordId: canonicalRecordId)

        case .keepLocal:
            let currentLocal = try database.getNormalRecord(id: canonicalRecordId, profileId: resolvedProfile)
                ?? conflict.localRecord
            guard let localRecord = currentLocal else {
                try outbox.removeForRecord(recordId: canonicalRecordId, profileId: resolvedProfile)
                removeConflict(profileId: resolvedProfile, recordId: canonicalRecordId)
                return
            }

            try SyncCrypto.assertSyncEligible(localRecord)
            try outbox.removeForRecord(recordId: canonicalRecordId, profileId: resolvedProfile)

            if scopeState.isSignedIn,
               scopeState.normalSyncOptIn,
               let uid = scopeState.uid,
               let key = try keyStore.loadKey(uid: uid, profileId: resolvedProfile),
               key.canEncrypt {
                if conflict.remoteTombstone {
                    // Remote tombstones are immutable for their recordId in Firestore rules;
                    // preserve local content under a fresh canonical UUID and queue initial upload.
                    let clonedRecord = NormalRecordEntity(
                        id: UUID().uuidString.lowercased(),
                        profileId: resolvedProfile,
                        revision: 1,
                        kind: localRecord.kind,
                        title: localRecord.title,
                        markdownBody: localRecord.markdownBody,
                        tags: localRecord.tags,
                        storageTier: .normal,
                        egressPolicy: localRecord.egressPolicy,
                        syncPolicy: localRecord.syncPolicy,
                        policyVersion: localRecord.policyVersion,
                        state: .active,
                        origin: localRecord.origin,
                        contentHash: localRecord.contentHash,
                        attachmentBlobHash: localRecord.attachmentBlobHash,
                        attachmentMimeType: localRecord.attachmentMimeType,
                        attachmentFileName: localRecord.attachmentFileName,
                        datasetColumnsJson: localRecord.datasetColumnsJson,
                        datasetRowCount: localRecord.datasetRowCount,
                        createdAt: localRecord.createdAt,
                        updatedAt: formatUtcInstant()
                    )
                    try database.inTransaction {
                        try database.deleteNormalRecord(id: canonicalRecordId, profileId: resolvedProfile)
                        try database.upsertNormalRecord(clonedRecord)
                    }
                    _ = try outbox.enqueueRecord(
                        clonedRecord,
                        uid: uid,
                        deviceId: scopeState.deviceId,
                        generation: max(1, scopeState.accountGeneration),
                        policyEpoch: broker.epochStore.currentEpoch,
                        key: key,
                        keyUsageBudget: keyStore.keyUsageBudget,
                        baseRevisionOverride: .some(nil)
                    )
                } else {
                    let nextRevision = max(localRecord.revision, conflict.remoteLocalRevision ?? 0) + 1
                    let rebasedLocal = NormalRecordEntity(
                        id: canonicalRecordId,
                        profileId: resolvedProfile,
                        revision: nextRevision,
                        kind: localRecord.kind,
                        title: localRecord.title,
                        markdownBody: localRecord.markdownBody,
                        tags: localRecord.tags,
                        storageTier: .normal,
                        egressPolicy: localRecord.egressPolicy,
                        syncPolicy: localRecord.syncPolicy,
                        policyVersion: localRecord.policyVersion,
                        state: .active,
                        origin: localRecord.origin,
                        contentHash: localRecord.contentHash,
                        attachmentBlobHash: localRecord.attachmentBlobHash,
                        attachmentMimeType: localRecord.attachmentMimeType,
                        attachmentFileName: localRecord.attachmentFileName,
                        datasetColumnsJson: localRecord.datasetColumnsJson,
                        datasetRowCount: localRecord.datasetRowCount,
                        createdAt: localRecord.createdAt,
                        updatedAt: formatUtcInstant()
                    )
                    try database.inTransaction {
                        try database.upsertNormalRecord(rebasedLocal)
                        try outbox.setKnownRemoteRevision(
                            profileId: resolvedProfile,
                            uid: uid,
                            recordId: canonicalRecordId,
                            revision: conflict.remoteRevision,
                            localRevision: conflict.remoteLocalRevision
                        )
                    }
                    _ = try outbox.enqueueRecord(
                        rebasedLocal,
                        uid: uid,
                        deviceId: scopeState.deviceId,
                        generation: max(1, scopeState.accountGeneration),
                        policyEpoch: broker.epochStore.currentEpoch,
                        key: key,
                        keyUsageBudget: keyStore.keyUsageBudget,
                        baseRevisionOverride: .some(conflict.remoteRevision)
                    )
                }
            }

            removeConflict(profileId: resolvedProfile, recordId: canonicalRecordId)
        }
    }

    public func deleteRemoteRecord(recordId: String) async throws {
        guard syncReleaseEnabled else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync release flag is disabled")
        }
        let scopeState = try accountScope.currentState()
        guard scopeState.isSignedIn, let uid = scopeState.uid else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync requires a signed-in Google account")
        }
        let canonicalRecordId = try requireCanonicalUuid(recordId, fieldName: "recordId")

        try await executeCloudSyncEffect(
            recordPolicies: [Self.syncAdmissionPolicy],
            payloadBytes: 128
        ) { _ in
            try await self.transport.deleteRemoteNormalRecord(uid: uid, recordId: canonicalRecordId)
        }
        try outbox.removeForRecord(recordId: canonicalRecordId, profileId: scopeState.profileId)
        try outbox.setKnownRemoteRevision(
            profileId: scopeState.profileId,
            uid: uid,
            recordId: canonicalRecordId,
            revision: nil,
            localRevision: nil
        )
    }

    public func revokeSync(enterDeviceOnly: Bool = true) async throws {
        let scopeState = try accountScope.currentState()
        if !broker.deviceOnlyState.effectiveDeviceOnly,
           syncReleaseEnabled,
           scopeState.isSignedIn,
           let uid = scopeState.uid,
           !(vaultSession?.isUnlocked ?? false) {
            _ = try? await executeCloudSyncEffect(
                recordPolicies: [Self.syncAdmissionPolicy],
                payloadBytes: 64
            ) { _ in
                try await self.transport.revokeRemoteSyncGrant(uid: uid)
            }
        }
        try outbox.clearAllPending(profileId: scopeState.profileId, uid: scopeState.uid)
        _ = try? accountScope.setNormalSyncOptIn(false)
        if enterDeviceOnly {
            broker.deviceOnlyState.setDeviceOnly(true)
            broker.epochStore.bumpEpoch()
            broker.revokeAllPermits()
        }
    }

    // MARK: - Internal Push & Pull Execution

    private func pushPendingInternal(
        profileId: String,
        uid: String,
        deviceId _: String,
        generation: Int64,
        key: UnlockedNormalSyncKey
    ) async throws -> (pushed: Int, conflicts: Int, skipped: Int) {
        let pendingRows = try outbox.listPending(
            profileId: profileId,
            uid: uid,
            limit: DurableSyncOutbox.maxOutboxOperations
        )
        guard !pendingRows.isEmpty else {
            return (0, 0, 0)
        }
        guard key.canEncrypt else {
            return (0, 0, pendingRows.count)
        }

        var pushed = 0
        var conflicts = 0
        var skipped = 0

        for row in pendingRows {
            if row.tier == .vault {
                try outbox.remove(operationId: row.operationId)
                throw SafeError.of(.policyDenied, message: SyncCrypto.vaultSyncDeniedMessage)
            }

            let parsedOp: SyncOperationWire
            do {
                parsedOp = try SyncWireCodec.parseOperation(row.canonicalJson)
            } catch {
                try outbox.remove(operationId: row.operationId)
                skipped += 1
                continue
            }

            if !parsedOp.tombstone {
                guard let currentLocal = try database.getNormalRecord(id: parsedOp.recordId, profileId: profileId),
                      currentLocal.storageTier == .normal,
                      currentLocal.syncPolicy == .ciphertextOptIn,
                      currentLocal.egressPolicy != .never,
                      currentLocal.kind != .secret else {
                    try outbox.remove(operationId: row.operationId)
                    skipped += 1
                    continue
                }
            }

            // Reconcile uncertain in-flight operation via server receipt before attempting any replay.
            if try outbox.isUncertain(operationId: row.operationId) {
                let receipt = try await executeCloudSyncEffect(
                    recordPolicies: [Self.syncAdmissionPolicy],
                    payloadBytes: 64
                ) { _ in
                    try await self.transport.lookupOperationReceipt(uid: uid, operationId: row.operationId)
                }

                if let receipt {
                    if receipt.digestHex == row.digestHex {
                        if receipt.result == "conflict" {
                            try outbox.remove(operationId: row.operationId)
                            let localRec = try database.getNormalRecord(id: parsedOp.recordId, profileId: profileId)
                            recordConflict(
                                SyncConflictItem(
                                    operationId: parsedOp.operationId,
                                    recordId: parsedOp.recordId,
                                    profileId: profileId,
                                    localRevision: parsedOp.localRevision,
                                    remoteRevision: "",
                                    remoteTombstone: false,
                                    localRecord: localRec
                                )
                            )
                            conflicts += 1
                        } else {
                            try outbox.markConfirmed(
                                operationId: row.operationId,
                                profileId: profileId,
                                uid: uid,
                                recordId: parsedOp.recordId,
                                remoteRevision: parsedOp.targetRevision,
                                localRevision: parsedOp.localRevision
                            )
                            pushed += 1
                        }
                    } else {
                        try outbox.remove(operationId: row.operationId)
                        conflicts += 1
                    }
                    continue
                }

                if row.attemptCount >= DurableSyncOutbox.maxForegroundAttempts {
                    try outbox.remove(operationId: row.operationId)
                    skipped += 1
                    continue
                }
                try outbox.restorePendingFromUncertain(operationId: row.operationId)
            }

            if row.attemptCount >= DurableSyncOutbox.maxForegroundAttempts {
                try outbox.remove(operationId: row.operationId)
                skipped += 1
                continue
            }

            // Rebind generation if remote enrollment advanced generation since enqueue.
            let dispatchOp: SyncOperationWire
            let dispatchDigest: String
            if parsedOp.generation != generation, parsedOp.sealed != nil {
                if parsedOp.tombstone {
                    dispatchOp = try SyncCrypto.sealTombstone(
                        recordId: parsedOp.recordId,
                        profileId: profileId,
                        localRevision: parsedOp.localRevision,
                        uid: uid,
                        deviceId: parsedOp.deviceId,
                        generation: generation,
                        policyEpoch: broker.epochStore.currentEpoch,
                        baseRevision: parsedOp.baseRevision,
                        targetRevision: parsedOp.targetRevision,
                        operationId: parsedOp.operationId,
                        key: key,
                        keyUsageBudget: keyStore.keyUsageBudget
                    )
                } else if let localRecord = try database.getNormalRecord(id: parsedOp.recordId, profileId: profileId) {
                    dispatchOp = try SyncCrypto.sealRecord(
                        localRecord,
                        uid: uid,
                        deviceId: parsedOp.deviceId,
                        generation: generation,
                        policyEpoch: broker.epochStore.currentEpoch,
                        baseRevision: parsedOp.baseRevision,
                        targetRevision: parsedOp.targetRevision,
                        operationId: parsedOp.operationId,
                        key: key,
                        keyUsageBudget: keyStore.keyUsageBudget
                    )
                } else {
                    dispatchOp = parsedOp
                }
                dispatchDigest = SyncWireCodec.computeOperationDigest(dispatchOp)
                _ = try outbox.enqueueOperation(dispatchOp, profileId: profileId, localBaseRevision: row.baseRevision)
            } else {
                dispatchOp = parsedOp
                dispatchDigest = row.digestHex
            }

            let wireBytes = SyncWireCodec.canonicalOperationJson(dispatchOp, zeroPolicyEpochForDigest: false).utf8.count
            try outbox.markUncertainBeforeDispatch(operationId: dispatchOp.operationId)

            var transportInvoked = false
            let outcome: SyncPushOutcome
            do {
                outcome = try await executeCloudSyncEffect(
                    recordPolicies: [Self.syncAdmissionPolicy],
                    payloadBytes: wireBytes
                ) { _ in
                    transportInvoked = true
                    return try await self.transport.pushOperation(dispatchOp, digestHex: dispatchDigest)
                }
            } catch {
                if !transportInvoked {
                    try? outbox.restorePendingFromUncertain(operationId: dispatchOp.operationId)
                }
                throw error
            }

            switch outcome {
            case .applied, .alreadyConfirmedByReceipt:
                try outbox.markConfirmed(
                    operationId: dispatchOp.operationId,
                    profileId: profileId,
                    uid: uid,
                    recordId: dispatchOp.recordId,
                    remoteRevision: dispatchOp.targetRevision,
                    localRevision: dispatchOp.localRevision
                )
                removeConflict(profileId: profileId, recordId: dispatchOp.recordId)
                pushed += 1

            case .conflict(let remoteRevision, let remoteTombstone, let remoteWire):
                try outbox.remove(operationId: dispatchOp.operationId)
                let localRec = try database.getNormalRecord(id: dispatchOp.recordId, profileId: profileId)
                let decryptedRemote: NormalRecordEntity?
                if let remoteWire, !remoteTombstone {
                    decryptedRemote = try? SyncCrypto.openRemoteRecord(
                        remoteWire,
                        uid: uid,
                        targetProfileId: profileId,
                        key: key
                    )
                } else {
                    decryptedRemote = nil
                }
                recordConflict(
                    SyncConflictItem(
                        operationId: dispatchOp.operationId,
                        recordId: dispatchOp.recordId,
                        profileId: profileId,
                        localRevision: dispatchOp.localRevision,
                        remoteRevision: remoteRevision,
                        remoteLocalRevision: remoteWire?.localRevision,
                        remoteTombstone: remoteTombstone,
                        localRecord: localRec,
                        remoteRecord: decryptedRemote,
                        remoteWire: remoteWire
                    )
                )
                conflicts += 1

            case .rejected:
                try outbox.remove(operationId: dispatchOp.operationId)
                skipped += 1
            }
        }

        return (pushed, conflicts, skipped)
    }

    private func pullRemoteInternal(
        profileId: String,
        uid: String,
        key: UnlockedNormalSyncKey
    ) async throws -> (pulled: Int, conflicts: Int, skipped: Int) {
        let startingEpoch = broker.epochStore.currentEpoch
        let remoteSnapshots = try await executeCloudSyncEffect(
            recordPolicies: [Self.syncAdmissionPolicy],
            payloadBytes: 0
        ) { _ in
            try await self.transport.pullRemoteRecords(uid: uid)
        }

        var pulled = 0
        var conflicts = 0
        var skipped = 0

        for remote in remoteSnapshots {
            guard !broker.deviceOnlyState.effectiveDeviceOnly,
                  !(vaultSession?.isUnlocked ?? false) else {
                throw SafeError.of(.policyDenied, message: "Sync halted because Device-Only or Vault became active")
            }
            guard broker.epochStore.currentEpoch == startingEpoch else {
                throw SafeError.of(.staleOperation, message: "Policy epoch changed during remote pull")
            }

            if remote.tier != .normal ||
                remote.namespace != key.namespace ||
                remote.keyId != key.keyId {
                skipped += 1
                continue
            }

            // Do not overwrite records currently residing in Sealed Vault.
            if (try database.getVaultRecord(id: remote.recordId, profileId: profileId)) != nil {
                skipped += 1
                continue
            }

            let knownRemoteRev = try outbox.knownRemoteRevision(
                profileId: profileId,
                uid: uid,
                recordId: remote.recordId
            )
            if knownRemoteRev == remote.revision {
                continue
            }

            let unsealed: NormalRecordEntity
            do {
                unsealed = try SyncCrypto.openRemoteRecord(
                    remote,
                    uid: uid,
                    targetProfileId: profileId,
                    key: key,
                    isCancelled: {
                        self.broker.deviceOnlyState.effectiveDeviceOnly ||
                            self.broker.epochStore.currentEpoch != startingEpoch ||
                            (self.vaultSession?.isUnlocked ?? false)
                    }
                )
            } catch let safeError as SafeError where safeError.code == .staleOperation {
                throw safeError
            } catch {
                skipped += 1
                continue
            }

            let hasPendingLocal = try outbox.hasPendingOperations(
                profileId: profileId,
                uid: uid,
                recordId: remote.recordId
            )
            let existingLocal = try database.getNormalRecord(id: remote.recordId, profileId: profileId)
            let knownLocalRev = try outbox.knownRemoteLocalRevision(
                profileId: profileId,
                uid: uid,
                recordId: remote.recordId
            )

            let localHasUnsyncedChanges: Bool
            if hasPendingLocal {
                localHasUnsyncedChanges = true
            } else if let existingLocal, existingLocal.state == .active {
                if let knownLocalRev {
                    localHasUnsyncedChanges = existingLocal.revision > knownLocalRev
                } else {
                    localHasUnsyncedChanges = (knownRemoteRev == nil && remote.baseRevision != nil)
                        || (knownRemoteRev == nil && (existingLocal.title != unsealed.title || existingLocal.markdownBody != unsealed.markdownBody))
                }
            } else {
                localHasUnsyncedChanges = false
            }

            if localHasUnsyncedChanges {
                recordConflict(
                    SyncConflictItem(
                        operationId: remote.operationId,
                        recordId: remote.recordId,
                        profileId: profileId,
                        localRevision: existingLocal?.revision ?? 1,
                        remoteRevision: remote.revision,
                        remoteLocalRevision: remote.localRevision,
                        remoteTombstone: remote.tombstone,
                        localRecord: existingLocal,
                        remoteRecord: remote.tombstone ? nil : unsealed,
                        remoteWire: remote
                    )
                )
                conflicts += 1
                continue
            }

            try database.inTransaction {
                if remote.tombstone {
                    try database.deleteNormalRecord(id: remote.recordId, profileId: profileId)
                } else {
                    try database.upsertNormalRecord(unsealed)
                }
                try outbox.setKnownRemoteRevision(
                    profileId: profileId,
                    uid: uid,
                    recordId: remote.recordId,
                    revision: remote.revision,
                    localRevision: remote.localRevision
                )
            }
            removeConflict(profileId: profileId, recordId: remote.recordId)
            pulled += 1
        }

        return (pulled, conflicts, skipped)
    }

    // MARK: - Broker Admission & Scope Helpers

    private static let syncAdmissionPolicy: RecordPolicy = try! RecordPolicy(
        storage: .normal,
        egress: .ciphertextOnly,
        sync: .ciphertextOptIn,
        version: 1
    )

    private func requireEligibleSyncScope(expectedProfileId: String?) throws -> AccountScopeState {
        let scopeState = try accountScope.currentState()
        if let expectedProfileId {
            let canonicalExpected = try requireCanonicalUuid(expectedProfileId, fieldName: "profileId")
            guard scopeState.profileId == canonicalExpected else {
                throw SafeError.of(.staleOperation, message: "Active profile changed")
            }
        }
        guard scopeState.isSignedIn, let account = scopeState.account else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync requires a signed-in Google account")
        }
        try AccountScope.validateEligibleAccount(account)
        guard scopeState.normalSyncOptIn else {
            throw SafeError.of(.policyDenied, message: "Normal Cloud Sync opt-in is disabled")
        }
        return scopeState
    }

    private func executeCloudSyncEffect<T>(
        recordPolicies: [RecordPolicy],
        payloadBytes: Int,
        operation: (AdmissionPermit) async throws -> T
    ) async throws -> T {
        let context = try broker.epochStore.makeOperationContext(purpose: .sync)
        let isVaultUnlocked = vaultSession?.isUnlocked ?? false
        let request = EffectRequest(
            kind: .cloudSync,
            context: context,
            recordPolicies: recordPolicies,
            vaultActive: isVaultUnlocked,
            humanConfirmed: true,
            payloadBytes: payloadBytes
        )
        return try await broker.executeEffect(request, operation: operation)
    }

    private func recordConflict(_ item: SyncConflictItem) {
        conflictLock.withLock {
            var map = conflictsByProfile[item.profileId] ?? [:]
            map[item.recordId] = item
            conflictsByProfile[item.profileId] = map
        }
    }

    private func removeConflict(profileId: String, recordId: String) {
        conflictLock.withLock {
            conflictsByProfile[profileId]?.removeValue(forKey: recordId)
        }
    }
}
