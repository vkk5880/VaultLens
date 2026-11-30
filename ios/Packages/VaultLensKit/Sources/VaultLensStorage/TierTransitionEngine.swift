import Foundation
import VaultLensContracts
import VaultLensCrypto

public enum TransitionStage: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case fenced = "FENCED"
    case staged = "STAGED"
    case committed = "COMMITTED"
    case cleaned = "CLEANED"
}

/// 4-stage crash-recoverable privacy-tier transition engine (`FENCED -> STAGED -> COMMITTED -> CLEANED`).
/// Guarantees immediate Normal FTS removal at `FENCED`, authenticated AES-256-GCM sealing at `STAGED`,
/// atomic `VaultSealedRecordEntity` commit at `COMMITTED`, and complete plaintext + outbox cleanup at `CLEANED`.
public final class TierTransitionEngine: @unchecked Sendable {
    public let database: VaultLensDatabase
    public let blobStore: AttachmentBlobStore?

    public init(
        database: VaultLensDatabase,
        blobStore: AttachmentBlobStore? = nil
    ) {
        self.database = database
        self.blobStore = blobStore
    }

    @discardableResult
    public func moveNormalRecordToVault(
        recordId: String,
        profileId: String,
        namespace: String? = nil,
        vaultSession: VaultSession,
        ramIndex: VaultRamSearchIndex? = nil,
        onStagePersisted: ((TransitionStage) throws -> Void)? = nil
    ) throws -> VaultSealedRecordEntity {
        let canonicalRecordId: String
        let canonicalProfileId: String
        let resolvedNamespace: String
        do {
            canonicalRecordId = try requireCanonicalUuid(recordId, fieldName: "recordId")
            canonicalProfileId = try requireCanonicalUuid(profileId, fieldName: "profileId")
            guard let candidateNamespace = namespace ?? vaultSession.activeNamespace else {
                throw VaultCryptoError.vaultLocked
            }
            resolvedNamespace = try requireCanonicalUuid(candidateNamespace, fieldName: "namespace")
        } catch let cryptoErr as VaultCryptoError {
            throw cryptoErr
        } catch {
            throw VaultStorageError.invalidInput("recordId, profileId, and namespace must be canonical UUIDs")
        }

        guard vaultSession.isUnlocked else {
            throw VaultCryptoError.vaultLocked
        }
        guard !vaultSession.isReadOnly else {
            throw VaultStorageError.policyDenied("Vault session is unlocked in read-only recovery mode")
        }

        guard let normalRecord = try database.getNormalRecord(id: canonicalRecordId, profileId: canonicalProfileId),
              normalRecord.state == .active else {
            throw VaultStorageError.notFound("Active Normal record not found for transition: \(canonicalRecordId)")
        }

        // Preflight bounds before mutating FTS or writing journal state.
        guard normalRecord.title.count <= VaultPackageEntry.maxTitleChars,
              normalRecord.markdownBody.count <= VaultPackageEntry.maxTextChars,
              normalRecord.tags.count <= VaultPackageEntry.maxTags,
              normalRecord.tags.allSatisfy({ $0.count <= VaultPackageEntry.maxTagChars }) else {
            throw VaultStorageError.quotaExceeded("Record exceeds Vault payload size limits")
        }

        let operationId = UUID().uuidString.lowercased()
        let startingEpoch = vaultSession.lockEpoch
        let targetRevision = max(1, normalRecord.revision)
        let nextPolicyVersion = max(1, normalRecord.policyVersion) + 1

        // Stage 1: FENCED — journal transition intent and scrub Normal/Cloud FTS immediately.
        try database.inTransaction {
            try database.upsertTransitionJournal(
                operationId: operationId,
                profileId: canonicalProfileId,
                recordId: canonicalRecordId,
                direction: "NORMAL_TO_VAULT",
                stage: TransitionStage.fenced.rawValue,
                revision: targetRevision
            )
            try database.removeFromNormalFts(recordId: canonicalRecordId, profileId: canonicalProfileId)
        }
        try onStagePersisted?(.fenced)

        // Stage 2: STAGED — seal attachment chunks (if present), seal VaultUnlockedPayload, check Vault quota.
        var migratedChunkCount: Int? = nil
        if let blobHash = normalRecord.attachmentBlobHash,
           let blobStore,
           blobStore.hasBlob(hash: blobHash) {
            var plainAttachment = try blobStore.readBlob(hash: blobHash)
            defer {
                if !plainAttachment.isEmpty {
                    plainAttachment.resetBytes(in: 0..<plainAttachment.count)
                }
            }
            let sealedBlob = try blobStore.sealVaultBlob(
                plainAttachment,
                recordId: canonicalRecordId,
                revision: targetRevision,
                namespace: resolvedNamespace,
                vaultSession: vaultSession
            )
            migratedChunkCount = sealedBlob.chunkCount
        }

        let payload = VaultUnlockedPayload(
            title: normalRecord.title,
            secretOrBody: normalRecord.markdownBody,
            tags: normalRecord.tags,
            origin: normalRecord.origin,
            contentHash: normalRecord.contentHash,
            attachmentBlobHash: normalRecord.attachmentBlobHash,
            attachmentMimeType: normalRecord.attachmentMimeType,
            attachmentFileName: normalRecord.attachmentFileName,
            vaultAttachmentChunkCount: migratedChunkCount,
            datasetColumnsJson: normalRecord.datasetColumnsJson,
            datasetRowCount: normalRecord.datasetRowCount
        )

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        var payloadBytes = try encoder.encode(payload)
        defer {
            if !payloadBytes.isEmpty {
                payloadBytes.resetBytes(in: 0..<payloadBytes.count)
            }
        }

        let sealedFields = try vaultSession.sealRecord(
            recordId: canonicalRecordId,
            revision: targetRevision,
            plaintext: payloadBytes,
            namespace: resolvedNamespace
        )

        let existingBytes = try database.totalVaultCiphertextBytes(
            profileId: canonicalProfileId,
            excludingRecordId: canonicalRecordId
        )
        let projectedBytes = existingBytes + Int64(sealedFields.ciphertextBase64Url.utf8.count)
        guard projectedBytes <= VaultPackageCodec.maxVaultBytesPerProfile else {
            throw VaultStorageError.quotaExceeded("Vault storage quota exceeded for profile")
        }

        try database.upsertTransitionJournal(
            operationId: operationId,
            profileId: canonicalProfileId,
            recordId: canonicalRecordId,
            direction: "NORMAL_TO_VAULT",
            stage: TransitionStage.staged.rawValue,
            revision: targetRevision
        )
        try onStagePersisted?(.staged)

        // Stage 3: COMMITTED — verify session remained unlocked in same epoch & commit VaultSealedRecordEntity.
        guard vaultSession.isUnlocked, vaultSession.lockEpoch == startingEpoch else {
            throw VaultStorageError.staleOperation("Vault session locked during transition before commit")
        }

        let updatedTimestamp = Self.monotonicUpdatedTimestamp(after: normalRecord.createdAt)
        let sealedEntity = VaultSealedRecordEntity(
            id: canonicalRecordId,
            profileId: canonicalProfileId,
            revision: targetRevision,
            kind: normalRecord.kind,
            keyId: sealedFields.keyId,
            ivBase64Url: sealedFields.ivBase64Url,
            ciphertextBase64Url: sealedFields.ciphertextBase64Url,
            policyVersion: nextPolicyVersion,
            state: .active,
            createdAt: normalRecord.createdAt,
            updatedAt: updatedTimestamp
        )

        try database.inTransaction {
            guard let latestNormal = try database.getNormalRecord(id: canonicalRecordId, profileId: canonicalProfileId) else {
                throw VaultStorageError.staleOperation("Source Normal record disappeared during transition")
            }
            guard latestNormal.revision == normalRecord.revision else {
                throw VaultStorageError.conflict("Source Normal record was modified concurrently during transition")
            }
            try database.upsertVaultRecord(sealedEntity)
            try database.upsertTransitionJournal(
                operationId: operationId,
                profileId: canonicalProfileId,
                recordId: canonicalRecordId,
                direction: "NORMAL_TO_VAULT",
                stage: TransitionStage.committed.rawValue,
                revision: targetRevision
            )
        }
        try onStagePersisted?(.committed)

        // Stage 4: CLEANED — purge Normal plaintext record, FTS rows, Normal sync outbox, and unreferenced blob.
        try purgeNormalPlaintextAndComplete(
            operationId: operationId,
            profileId: canonicalProfileId,
            recordId: canonicalRecordId,
            revision: targetRevision,
            attachmentBlobHash: normalRecord.attachmentBlobHash
        )

        if let ramIndex,
           vaultSession.isUnlocked,
           vaultSession.lockEpoch == startingEpoch,
           sealedEntity.kind != .secret {
            let unlockedItem = VaultUnlockedItem(sealed: sealedEntity, payload: payload)
            ramIndex.upsert(unlockedItem)
        }

        try onStagePersisted?(.cleaned)
        return sealedEntity
    }

    @discardableResult
    public func restoreVaultRecordToNormal(
        recordId: String,
        profileId: String,
        namespace: String? = nil,
        vaultSession: VaultSession,
        ramIndex: VaultRamSearchIndex? = nil,
        egressPolicy: EgressPolicy = .never,
        syncPolicy: SyncPolicy = .never,
        explicitUserConfirmation: Bool = true,
        onStagePersisted: ((TransitionStage) throws -> Void)? = nil
    ) throws -> NormalRecordEntity {
        guard explicitUserConfirmation else {
            throw VaultStorageError.policyDenied("Explicit user confirmation is required to restore a Vault record to Normal")
        }

        let canonicalRecordId: String
        let canonicalProfileId: String
        let resolvedNamespace: String
        do {
            canonicalRecordId = try requireCanonicalUuid(recordId, fieldName: "recordId")
            canonicalProfileId = try requireCanonicalUuid(profileId, fieldName: "profileId")
            guard let candidateNamespace = namespace ?? vaultSession.activeNamespace else {
                throw VaultCryptoError.vaultLocked
            }
            resolvedNamespace = try requireCanonicalUuid(candidateNamespace, fieldName: "namespace")
        } catch let cryptoErr as VaultCryptoError {
            throw cryptoErr
        } catch {
            throw VaultStorageError.invalidInput("recordId, profileId, and namespace must be canonical UUIDs")
        }

        guard vaultSession.isUnlocked else {
            throw VaultCryptoError.vaultLocked
        }

        guard let sealedRecord = try database.getVaultRecord(id: canonicalRecordId, profileId: canonicalProfileId),
              sealedRecord.state == .active else {
            throw VaultStorageError.notFound("Active Vault record not found: \(canonicalRecordId)")
        }

        guard sealedRecord.kind != .secret else {
            throw VaultStorageError.policyDenied("Secret records cannot be downgraded to Normal storage")
        }

        // Validate target RecordPolicy combination (e.g., NEVER egress requires NEVER sync).
        let nextPolicyVersion = max(1, sealedRecord.policyVersion) + 1
        do {
            _ = try RecordPolicy(
                storage: .normal,
                egress: egressPolicy,
                sync: syncPolicy,
                version: nextPolicyVersion
            )
        } catch {
            throw VaultStorageError.policyDenied("Invalid Normal RecordPolicy for restored record")
        }

        let operationId = UUID().uuidString.lowercased()
        let startingEpoch = vaultSession.lockEpoch
        let nextRevision = max(1, sealedRecord.revision) + 1

        // Stage 1: FENCED — remove from Vault RAM search immediately and journal transition.
        ramIndex?.remove(id: canonicalRecordId, profileId: canonicalProfileId)
        try database.upsertTransitionJournal(
            operationId: operationId,
            profileId: canonicalProfileId,
            recordId: canonicalRecordId,
            direction: "VAULT_TO_NORMAL",
            stage: TransitionStage.fenced.rawValue,
            revision: nextRevision
        )
        try onStagePersisted?(.fenced)

        // Stage 2: STAGED — decrypt Vault payload (and any encrypted attachment blob).
        let (_, payload) = try openVaultRecord(
            sealedRecord,
            namespace: resolvedNamespace,
            vaultSession: vaultSession
        )

        if let blobHash = payload.attachmentBlobHash,
           let chunkCount = payload.vaultAttachmentChunkCount,
           let blobStore {
            var plainBlob = try blobStore.openVaultBlob(
                hash: blobHash,
                recordId: canonicalRecordId,
                revision: sealedRecord.revision,
                chunkCount: chunkCount,
                namespace: resolvedNamespace,
                vaultSession: vaultSession
            )
            defer {
                if !plainBlob.isEmpty {
                    plainBlob.resetBytes(in: 0..<plainBlob.count)
                }
            }
            _ = try blobStore.putBlob(plainBlob)
        }

        try database.upsertTransitionJournal(
            operationId: operationId,
            profileId: canonicalProfileId,
            recordId: canonicalRecordId,
            direction: "VAULT_TO_NORMAL",
            stage: TransitionStage.staged.rawValue,
            revision: nextRevision
        )
        try onStagePersisted?(.staged)

        // Stage 3: COMMITTED — verify session remained unlocked and atomically write NormalRecordEntity + FTS.
        guard vaultSession.isUnlocked, vaultSession.lockEpoch == startingEpoch else {
            throw VaultStorageError.staleOperation("Vault session locked during restore before commit")
        }

        let updatedTimestamp = Self.monotonicUpdatedTimestamp(after: sealedRecord.createdAt)
        let restoredNormal = NormalRecordEntity(
            id: canonicalRecordId,
            profileId: canonicalProfileId,
            revision: nextRevision,
            kind: sealedRecord.kind,
            title: payload.title,
            markdownBody: payload.secretOrBody,
            tags: payload.tags,
            storageTier: .normal,
            egressPolicy: egressPolicy,
            syncPolicy: syncPolicy,
            policyVersion: nextPolicyVersion,
            state: .active,
            origin: payload.origin,
            contentHash: payload.contentHash,
            attachmentBlobHash: payload.attachmentBlobHash,
            attachmentMimeType: payload.attachmentMimeType,
            attachmentFileName: payload.attachmentFileName,
            datasetColumnsJson: payload.datasetColumnsJson,
            datasetRowCount: payload.datasetRowCount,
            createdAt: sealedRecord.createdAt,
            updatedAt: updatedTimestamp
        )

        try database.inTransaction {
            try database.upsertNormalRecord(restoredNormal)
            try database.upsertTransitionJournal(
                operationId: operationId,
                profileId: canonicalProfileId,
                recordId: canonicalRecordId,
                direction: "VAULT_TO_NORMAL",
                stage: TransitionStage.committed.rawValue,
                revision: nextRevision
            )
        }
        try onStagePersisted?(.committed)

        // Stage 4: CLEANED — remove VaultSealedRecordEntity, Vault sync outbox, and Vault ciphertext blob chunks.
        try database.inTransaction {
            try database.deleteVaultRecord(id: canonicalRecordId, profileId: canonicalProfileId)
            try database.removeOutboxForRecord(
                recordId: canonicalRecordId,
                profileId: canonicalProfileId,
                tier: .vault
            )
            try database.upsertTransitionJournal(
                operationId: operationId,
                profileId: canonicalProfileId,
                recordId: canonicalRecordId,
                direction: "VAULT_TO_NORMAL",
                stage: TransitionStage.cleaned.rawValue,
                revision: nextRevision
            )
        }

        if let blobHash = payload.attachmentBlobHash {
            _ = blobStore?.deleteVaultBlob(hash: blobHash, recordId: canonicalRecordId)
        }
        ramIndex?.remove(id: canonicalRecordId, profileId: canonicalProfileId)

        try onStagePersisted?(.cleaned)
        return restoredNormal
    }

    // MARK: - Vault Record Sealing, Opening & Crash Recovery Helpers

    public func openVaultRecord(
        _ sealed: VaultSealedRecordEntity,
        namespace: String? = nil,
        vaultSession: VaultSession
    ) throws -> (item: VaultUnlockedItem, payload: VaultUnlockedPayload) {
        guard let resolvedNamespace = namespace ?? vaultSession.activeNamespace else {
            throw VaultCryptoError.vaultLocked
        }
        var plainBytes = try vaultSession.openRecord(
            recordId: sealed.id,
            revision: sealed.revision,
            keyId: sealed.keyId,
            ivBase64Url: sealed.ivBase64Url,
            ciphertextBase64Url: sealed.ciphertextBase64Url,
            namespace: resolvedNamespace
        )
        defer {
            if !plainBytes.isEmpty {
                plainBytes.resetBytes(in: 0..<plainBytes.count)
            }
        }

        let payload: VaultUnlockedPayload
        do {
            payload = try JSONDecoder().decode(VaultUnlockedPayload.self, from: plainBytes)
        } catch {
            throw VaultStorageError.corruptData("Malformed decrypted VaultUnlockedPayload JSON")
        }

        let item = VaultUnlockedItem(sealed: sealed, payload: payload)
        return (item: item, payload: payload)
    }

    public func unlockVaultItem(
        _ sealed: VaultSealedRecordEntity,
        namespace: String? = nil,
        vaultSession: VaultSession
    ) throws -> VaultUnlockedItem {
        try openVaultRecord(sealed, namespace: namespace, vaultSession: vaultSession).item
    }

    @discardableResult
    public func saveVaultRecord(
        id: String = UUID().uuidString.lowercased(),
        profileId: String,
        revision: Int64 = 1,
        kind: RecordKind = .note,
        payload: VaultUnlockedPayload,
        policyVersion: Int64 = 1,
        createdAt: String? = nil,
        updatedAt: String? = nil,
        namespace: String? = nil,
        vaultSession: VaultSession,
        ramIndex: VaultRamSearchIndex? = nil
    ) throws -> VaultSealedRecordEntity {
        let canonicalId = try requireCanonicalUuid(id, fieldName: "id")
        let canonicalProfileId = try requireCanonicalUuid(profileId, fieldName: "profileId")
        guard let candidateNamespace = namespace ?? vaultSession.activeNamespace else {
            throw VaultCryptoError.vaultLocked
        }
        let resolvedNamespace = try requireCanonicalUuid(candidateNamespace, fieldName: "namespace")

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        var plainBytes = try encoder.encode(payload)
        defer {
            if !plainBytes.isEmpty {
                plainBytes.resetBytes(in: 0..<plainBytes.count)
            }
        }

        let sealedFields = try vaultSession.sealRecord(
            recordId: canonicalId,
            revision: revision,
            plaintext: plainBytes,
            namespace: resolvedNamespace
        )

        let resolvedCreated = createdAt ?? formatUtcInstant()
        let resolvedUpdated = updatedAt ?? Self.monotonicUpdatedTimestamp(after: resolvedCreated)

        let entity = VaultSealedRecordEntity(
            id: canonicalId,
            profileId: canonicalProfileId,
            revision: revision,
            kind: kind,
            keyId: sealedFields.keyId,
            ivBase64Url: sealedFields.ivBase64Url,
            ciphertextBase64Url: sealedFields.ciphertextBase64Url,
            policyVersion: policyVersion,
            state: .active,
            createdAt: resolvedCreated,
            updatedAt: resolvedUpdated
        )

        try database.upsertVaultRecord(entity)

        if let ramIndex, vaultSession.isUnlocked, kind != .secret {
            ramIndex.upsert(VaultUnlockedItem(sealed: entity, payload: payload))
        }
        return entity
    }

    /// Startup crash-recovery sweep for incomplete `transition_journal` rows.
    /// Completes `COMMITTED` cleanup even while `VaultSession` is locked, and resumes `FENCED`/`STAGED`
    /// transitions when an unlocked `VaultSession` is provided.
    @discardableResult
    public func recoverPendingTransitions(
        profileId: String,
        namespace: String? = nil,
        vaultSession: VaultSession? = nil,
        ramIndex: VaultRamSearchIndex? = nil
    ) throws -> Int {
        let incomplete = try database.listIncompleteTransitions(profileId: profileId)
        guard !incomplete.isEmpty else { return 0 }

        var recoveredCount = 0
        for entry in incomplete {
            if entry.direction == "NORMAL_TO_VAULT" {
                try database.removeFromNormalFts(recordId: entry.recordId, profileId: profileId)

                switch entry.stage {
                case TransitionStage.committed.rawValue:
                    let existingNormal = try database.getNormalRecord(id: entry.recordId, profileId: profileId)
                    try purgeNormalPlaintextAndComplete(
                        operationId: entry.operationId,
                        profileId: profileId,
                        recordId: entry.recordId,
                        revision: entry.revision,
                        attachmentBlobHash: existingNormal?.attachmentBlobHash
                    )
                    recoveredCount += 1

                case TransitionStage.fenced.rawValue, TransitionStage.staged.rawValue:
                    let existingNormal = try database.getNormalRecord(id: entry.recordId, profileId: profileId)
                    if existingNormal == nil {
                        try database.upsertTransitionJournal(
                            operationId: entry.operationId,
                            profileId: profileId,
                            recordId: entry.recordId,
                            direction: entry.direction,
                            stage: TransitionStage.cleaned.rawValue,
                            revision: entry.revision
                        )
                        recoveredCount += 1
                    } else if let vaultSession, vaultSession.isUnlocked, !vaultSession.isReadOnly {
                        _ = try moveNormalRecordToVault(
                            recordId: entry.recordId,
                            profileId: profileId,
                            namespace: namespace,
                            vaultSession: vaultSession,
                            ramIndex: ramIndex
                        )
                        try database.upsertTransitionJournal(
                            operationId: entry.operationId,
                            profileId: profileId,
                            recordId: entry.recordId,
                            direction: entry.direction,
                            stage: TransitionStage.cleaned.rawValue,
                            revision: entry.revision
                        )
                        recoveredCount += 1
                    }
                default:
                    break
                }
            } else if entry.direction == "VAULT_TO_NORMAL" {
                if entry.stage == TransitionStage.committed.rawValue {
                    try database.inTransaction {
                        try database.deleteVaultRecord(id: entry.recordId, profileId: profileId)
                        try database.removeOutboxForRecord(
                            recordId: entry.recordId,
                            profileId: profileId,
                            tier: .vault
                        )
                        try database.upsertTransitionJournal(
                            operationId: entry.operationId,
                            profileId: profileId,
                            recordId: entry.recordId,
                            direction: entry.direction,
                            stage: TransitionStage.cleaned.rawValue,
                            revision: entry.revision
                        )
                    }
                    ramIndex?.remove(id: entry.recordId, profileId: profileId)
                    recoveredCount += 1
                } else if (try database.getVaultRecord(id: entry.recordId, profileId: profileId)) == nil {
                    try database.upsertTransitionJournal(
                        operationId: entry.operationId,
                        profileId: profileId,
                        recordId: entry.recordId,
                        direction: entry.direction,
                        stage: TransitionStage.cleaned.rawValue,
                        revision: entry.revision
                    )
                    recoveredCount += 1
                }
            }
        }
        return recoveredCount
    }

    // MARK: - Private Cleanup Helpers

    private func purgeNormalPlaintextAndComplete(
        operationId: String,
        profileId: String,
        recordId: String,
        revision: Int64,
        attachmentBlobHash: String?
    ) throws {
        try database.inTransaction {
            try database.deleteNormalRecord(id: recordId, profileId: profileId)
            try database.removeOutboxForRecord(
                recordId: recordId,
                profileId: profileId,
                tier: .normal
            )
            try database.upsertTransitionJournal(
                operationId: operationId,
                profileId: profileId,
                recordId: recordId,
                direction: "NORMAL_TO_VAULT",
                stage: TransitionStage.cleaned.rawValue,
                revision: revision
            )
        }

        if let blobHash = attachmentBlobHash,
           let blobStore {
            let remainingRefs = (try? database.countActiveNormalRecordsReferencingBlob(hash: blobHash)) ?? 0
            if remainingRefs == 0 {
                _ = blobStore.deleteBlob(hash: blobHash)
            }
        }
    }

    private static func monotonicUpdatedTimestamp(after createdAt: String) -> String {
        let now = Date()
        if let createdDate = try? parseUtcInstant(createdAt), createdDate > now {
            return createdAt
        }
        return formatUtcInstant(now)
    }
}
