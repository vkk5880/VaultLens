import Foundation
import VaultLensContracts
import VaultLensCrypto
import VaultLensStorage

/// Authenticated encryption and decryption for Normal-tier `CIPHERTEXT_OPT_IN` Cloud Sync operations.
///
/// Security invariants:
/// - Strictly rejects `.vault`, `.secret`, `.never` sync policy, and `.never` egress policy records with
///   `SafeError.of(.policyDenied, message: "Vault records never enter Cloud Sync")`.
/// - Reserves `KeyUsageBudget` durably before every AES-256-GCM seal (`2^24` hard cap; read-only recovery keys denied).
/// - Double-binds inner `EnvelopeIdentity` AAD (`[1,"sync",...]`) inside outer sync header AAD
///   (`[baseAadString,uid,operationId,deviceId,generation,baseRevision,targetRevision,tombstone]`),
///   matching Web and Android `SyncCrypto` byte-for-byte.
public enum SyncCrypto {
    public static let vaultSyncDeniedMessage = "Vault records never enter Cloud Sync"

    public static func assertSyncEligible(_ record: NormalRecordEntity) throws {
        if record.storageTier == .vault || record.kind == .secret {
            throw SafeError.of(.policyDenied, message: vaultSyncDeniedMessage)
        }
        if record.syncPolicy != .ciphertextOptIn || record.egressPolicy == .never {
            throw SafeError.of(.policyDenied, message: vaultSyncDeniedMessage)
        }
        guard record.revision >= 1 && record.policyVersion >= 1 else {
            throw SafeError.of(.invalidInput, message: "NormalRecordEntity revision and policyVersion must be >= 1")
        }
        do {
            _ = try requireCanonicalUuid(record.id, fieldName: "recordId")
            _ = try requireCanonicalUuid(record.profileId, fieldName: "profileId")
        } catch {
            throw SafeError.of(.invalidInput, message: "NormalRecordEntity id and profileId must be canonical UUIDs")
        }
    }

    public static func assertVaultRecordNeverSynced(_ _: VaultSealedRecordEntity) throws -> Never {
        throw SafeError.of(.policyDenied, message: vaultSyncDeniedMessage)
    }

    /// Builds the cross-platform outer sync AAD wrapping the canonical inner `EnvelopeIdentity` AAD string.
    public static func computeSyncAad(
        identity: EnvelopeIdentity,
        uid: String,
        operationId: String,
        deviceId: String,
        generation: Int64,
        baseRevision: String?,
        targetRevision: String,
        tombstone: Bool,
        usesIntegerRevisions: Bool = false
    ) -> Data {
        let baseData = EnvelopeAad.authenticatedData(identity)
        let baseString = String(decoding: baseData, as: UTF8.self)

        if usesIntegerRevisions, let targetInt = Int64(targetRevision) {
            let baseInt = baseRevision.flatMap { Int64($0) }
            return EnvelopeAad.outerSyncAad(
                baseAadString: baseString,
                uid: uid,
                operationId: operationId,
                deviceId: deviceId,
                generation: generation,
                baseRevision: baseInt,
                targetRevision: targetInt,
                tombstone: tombstone
            )
        }

        return EnvelopeAad.outerSyncAad(
            baseAadString: baseString,
            uid: uid,
            operationId: operationId,
            deviceId: deviceId,
            generation: generation,
            baseRevision: baseRevision,
            targetRevision: targetRevision,
            tombstone: tombstone
        )
    }

    /// Serializes a `NormalRecordEntity` into the cross-platform Web/Android canonical record JSON structure.
    public static func canonicalPlaintextJson(for record: NormalRecordEntity) throws -> String {
        try assertSyncEligible(record)
        let canonicalId = try requireCanonicalUuid(record.id, fieldName: "id")
        let canonicalProfile = try requireCanonicalUuid(record.profileId, fieldName: "profileId")

        let tagsJson = "[" + record.tags.map(EnvelopeAad.jsonQuote).joined(separator: ",") + "]"
        let mimeJson = record.attachmentMimeType.map(EnvelopeAad.jsonQuote) ?? "null"
        let hashJson = record.contentHash.map(EnvelopeAad.jsonQuote) ?? "null"

        var fieldEntries: [String] = [
            "\"text\":\(EnvelopeAad.jsonQuote(record.markdownBody))"
        ]
        if record.kind == .chat {
            fieldEntries.append("\"turns\":[]")
        }
        if let blobHash = record.attachmentBlobHash {
            fieldEntries.append("\"attachmentBlobHash\":\(EnvelopeAad.jsonQuote(blobHash))")
        }
        if let fileName = record.attachmentFileName {
            fieldEntries.append("\"attachmentFileName\":\(EnvelopeAad.jsonQuote(fileName))")
        }
        if let colsJson = record.datasetColumnsJson {
            fieldEntries.append("\"datasetColumnsJson\":\(EnvelopeAad.jsonQuote(colsJson))")
        }
        if let rowCount = record.datasetRowCount {
            fieldEntries.append("\"datasetRowCount\":\(rowCount)")
        }
        let fieldsJson = "{" + fieldEntries.joined(separator: ",") + "}"

        let policyJson = "{\"storage\":\(EnvelopeAad.jsonQuote(record.storageTier.rawValue)),\"egress\":\(EnvelopeAad.jsonQuote(record.egressPolicy.rawValue)),\"sync\":\(EnvelopeAad.jsonQuote(record.syncPolicy.rawValue)),\"version\":\(record.policyVersion)}"
        let metadataJson = "{\"schemaVersion\":1,\"id\":\(EnvelopeAad.jsonQuote(canonicalId)),\"profileId\":\(EnvelopeAad.jsonQuote(canonicalProfile)),\"revision\":\(record.revision),\"kind\":\(EnvelopeAad.jsonQuote(record.kind.rawValue)),\"policy\":\(policyJson),\"createdAt\":\(EnvelopeAad.jsonQuote(record.createdAt)),\"updatedAt\":\(EnvelopeAad.jsonQuote(record.updatedAt)),\"state\":\(EnvelopeAad.jsonQuote(record.state.rawValue)),\"lineage\":[],\"origin\":\(EnvelopeAad.jsonQuote(record.origin.rawValue))}"
        let payloadJson = "{\"title\":\(EnvelopeAad.jsonQuote(record.title)),\"tags\":\(tagsJson),\"capturedAt\":\(EnvelopeAad.jsonQuote(record.createdAt)),\"mime\":\(mimeJson),\"hash\":\(hashJson),\"fields\":\(fieldsJson)}"

        return "{\"metadata\":\(metadataJson),\"payload\":\(payloadJson)}"
    }

    /// Seals an eligible Normal-tier `NormalRecordEntity` (`storageTier == .normal && syncPolicy == .ciphertextOptIn`)
    /// into a canonical `SyncOperationWire`.
    public static func sealRecord(
        _ record: NormalRecordEntity,
        uid: String,
        deviceId: String,
        generation: Int64,
        policyEpoch: Int64,
        baseRevision: String? = nil,
        targetRevision: String = UUID().uuidString.lowercased(),
        operationId: String = UUID().uuidString.lowercased(),
        key: UnlockedNormalSyncKey,
        keyUsageBudget: KeyUsageBudget,
        ivOverride: Data? = nil
    ) throws -> SyncOperationWire {
        try assertSyncEligible(record)

        if record.state == .deleted {
            return try sealTombstone(
                recordId: record.id,
                profileId: record.profileId,
                localRevision: record.revision,
                uid: uid,
                deviceId: deviceId,
                generation: generation,
                policyEpoch: policyEpoch,
                baseRevision: baseRevision,
                targetRevision: targetRevision,
                operationId: operationId,
                key: key,
                keyUsageBudget: keyUsageBudget,
                ivOverride: ivOverride
            )
        }

        let canonicalProfile = try requireCanonicalUuid(record.profileId, fieldName: "profileId")
        guard key.profileId == canonicalProfile && key.uid == uid else {
            throw SafeError.of(.policyDenied, message: "Sync key profileId or uid mismatch")
        }

        let plaintextJson = try canonicalPlaintextJson(for: record)
        var plaintextBytes = Data(plaintextJson.utf8)
        defer {
            if !plaintextBytes.isEmpty {
                plaintextBytes.resetBytes(in: 0..<plaintextBytes.count)
            }
        }

        return try sealPlaintextBytes(
            plaintextBytes,
            recordId: record.id,
            localRevision: record.revision,
            tombstone: false,
            uid: uid,
            deviceId: deviceId,
            generation: generation,
            policyEpoch: policyEpoch,
            baseRevision: baseRevision,
            targetRevision: targetRevision,
            operationId: operationId,
            key: key,
            keyUsageBudget: keyUsageBudget,
            ivOverride: ivOverride
        )
    }

    /// Seals an authenticated Normal-tier tombstone `SyncOperationWire`.
    public static func sealTombstone(
        recordId: String,
        profileId: String,
        localRevision: Int64,
        uid: String,
        deviceId: String,
        generation: Int64,
        policyEpoch: Int64,
        baseRevision: String? = nil,
        targetRevision: String = UUID().uuidString.lowercased(),
        operationId: String = UUID().uuidString.lowercased(),
        key: UnlockedNormalSyncKey,
        keyUsageBudget: KeyUsageBudget,
        ivOverride: Data? = nil
    ) throws -> SyncOperationWire {
        let canonicalRecordId: String
        let canonicalProfileId: String
        do {
            canonicalRecordId = try requireCanonicalUuid(recordId, fieldName: "recordId")
            canonicalProfileId = try requireCanonicalUuid(profileId, fieldName: "profileId")
        } catch {
            throw SafeError.of(.invalidInput, message: "Tombstone requires canonical UUID recordId and profileId")
        }
        guard key.profileId == canonicalProfileId && key.uid == uid else {
            throw SafeError.of(.policyDenied, message: "Sync key profileId or uid mismatch")
        }

        let tombstoneJson = "{\"metadata\":{\"id\":\(EnvelopeAad.jsonQuote(canonicalRecordId)),\"profileId\":\(EnvelopeAad.jsonQuote(canonicalProfileId)),\"revision\":\(localRevision),\"state\":\"deleted\"},\"tombstone\":true}"
        var plaintextBytes = Data(tombstoneJson.utf8)
        defer {
            if !plaintextBytes.isEmpty {
                plaintextBytes.resetBytes(in: 0..<plaintextBytes.count)
            }
        }

        return try sealPlaintextBytes(
            plaintextBytes,
            recordId: canonicalRecordId,
            localRevision: localRevision,
            tombstone: true,
            uid: uid,
            deviceId: deviceId,
            generation: generation,
            policyEpoch: policyEpoch,
            baseRevision: baseRevision,
            targetRevision: targetRevision,
            operationId: operationId,
            key: key,
            keyUsageBudget: keyUsageBudget,
            ivOverride: ivOverride
        )
    }

    /// Verifies and decrypts a `SyncOperationWire` to raw UTF-8 plaintext bytes.
    public static func openOperationData(
        _ op: SyncOperationWire,
        dek: Data,
        expectedUid: String? = nil,
        expectedNamespace: String? = nil,
        expectedKeyId: String? = nil,
        isCancelled: () -> Bool = { false }
    ) throws -> Data {
        if op.tier == .vault {
            throw SafeError.of(.policyDenied, message: vaultSyncDeniedMessage)
        }
        guard let sealed = op.sealed else {
            throw SafeError.of(.invalidInput, message: "SyncOperationWire has no sealed ciphertext payload")
        }
        if isCancelled() {
            throw SafeError.of(.staleOperation, message: "Sync decrypt cancelled before open")
        }
        if let expectedUid, op.uid != expectedUid {
            throw SafeError.of(.policyDenied, message: "SyncOperationWire uid mismatch")
        }
        if let expectedNamespace {
            let canonicalNs = (try? requireCanonicalUuid(expectedNamespace, fieldName: "namespace")) ?? ""
            guard op.namespace == canonicalNs else {
                throw SafeError.of(.policyDenied, message: "SyncOperationWire namespace mismatch")
            }
        }
        if let expectedKeyId {
            let canonicalKid = (try? requireCanonicalUuid(expectedKeyId, fieldName: "keyId")) ?? ""
            guard sealed.identity.keyId == canonicalKid else {
                throw SafeError.of(.policyDenied, message: "SyncOperationWire keyId mismatch")
            }
        }

        let identity = try sealed.identity.toEnvelopeIdentity()
        let aad = computeSyncAad(
            identity: identity,
            uid: op.uid,
            operationId: op.operationId,
            deviceId: op.deviceId,
            generation: op.generation,
            baseRevision: op.baseRevision,
            targetRevision: op.targetRevision,
            tombstone: op.tombstone,
            usesIntegerRevisions: op.usesIntegerRevisions
        )

        var plaintext: Data
        do {
            plaintext = try VaultCipher.open(
                ivBase64Url: sealed.iv,
                ciphertextAndTagBase64Url: sealed.ciphertext,
                key: dek,
                aad: aad
            )
        } catch {
            throw SafeError.of(.policyDenied, message: "SyncOperationWire AES-GCM authentication failed")
        }

        if isCancelled() {
            if !plaintext.isEmpty {
                plaintext.resetBytes(in: 0..<plaintext.count)
            }
            throw SafeError.of(.staleOperation, message: "Sync decrypt invalidated mid-flight")
        }

        return plaintext
    }

    /// Opens and validates a pulled `SyncRemoteRecordWire` into a local `NormalRecordEntity`.
    public static func openRemoteRecord(
        _ remote: SyncRemoteRecordWire,
        uid: String,
        targetProfileId: String,
        key: UnlockedNormalSyncKey,
        isCancelled: () -> Bool = { false }
    ) throws -> NormalRecordEntity {
        if remote.tier == .vault {
            throw SafeError.of(.policyDenied, message: vaultSyncDeniedMessage)
        }
        let canonicalProfile = try requireCanonicalUuid(targetProfileId, fieldName: "targetProfileId")
        let op = try remote.toOperationWire(uid: uid)

        guard op.recordId == remote.recordId,
              op.targetRevision == remote.revision,
              op.tombstone == remote.tombstone else {
            throw SafeError.of(.policyDenied, message: "Remote record metadata does not match signed SyncOperationWire")
        }

        return try openOperationRecord(
            op,
            dek: key.dek,
            expectedUid: uid,
            expectedNamespace: key.namespace,
            expectedKeyId: key.keyId,
            targetProfileId: canonicalProfile,
            isCancelled: isCancelled
        )
    }

    /// Opens a `SyncOperationWire` directly into a validated `NormalRecordEntity`.
    public static func openOperationRecord(
        _ op: SyncOperationWire,
        dek: Data,
        expectedUid: String? = nil,
        expectedNamespace: String? = nil,
        expectedKeyId: String? = nil,
        targetProfileId: String,
        isCancelled: () -> Bool = { false }
    ) throws -> NormalRecordEntity {
        let canonicalProfile = try requireCanonicalUuid(targetProfileId, fieldName: "targetProfileId")
        var plainBytes = try openOperationData(
            op,
            dek: dek,
            expectedUid: expectedUid,
            expectedNamespace: expectedNamespace,
            expectedKeyId: expectedKeyId,
            isCancelled: isCancelled
        )
        defer {
            if !plainBytes.isEmpty {
                plainBytes.resetBytes(in: 0..<plainBytes.count)
            }
        }

        guard let jsonString = String(data: plainBytes, encoding: .utf8),
              let jsonData = jsonString.data(using: .utf8),
              let root = try? JSONSerialization.jsonObject(with: jsonData, options: []) as? [String: Any] else {
            throw SafeError.of(.invalidInput, message: "Decrypted sync payload is not a valid JSON object")
        }

        let metaObj = root["metadata"] as? [String: Any]
        if let metaId = metaObj?["id"] as? String {
            let normalizedMetaId = (try? requireCanonicalUuid(metaId, fieldName: "metadata.id")) ?? ""
            guard normalizedMetaId == op.recordId else {
                throw SafeError.of(.policyDenied, message: "Decrypted record metadata.id mismatch")
            }
        }

        let nowIso = formatUtcInstant()
        if op.tombstone {
            let created = (metaObj?["createdAt"] as? String).flatMap { (try? parseUtcInstant($0)) != nil ? $0 : nil } ?? nowIso
            let updated = (metaObj?["updatedAt"] as? String).flatMap { (try? parseUtcInstant($0)) != nil ? $0 : nil } ?? nowIso
            return NormalRecordEntity(
                id: op.recordId,
                profileId: canonicalProfile,
                revision: op.localRevision,
                kind: .note,
                title: "",
                markdownBody: "",
                tags: [],
                storageTier: .normal,
                egressPolicy: .ciphertextOnly,
                syncPolicy: .ciphertextOptIn,
                policyVersion: 1,
                state: .deleted,
                origin: .captured,
                createdAt: created,
                updatedAt: updated
            )
        }

        let policyObj = metaObj?["policy"] as? [String: Any]
        if let storageRaw = policyObj?["storage"] as? String, storageRaw == StorageTier.vault.rawValue {
            throw SafeError.of(.policyDenied, message: vaultSyncDeniedMessage)
        }

        let kindRaw = (metaObj?["kind"] as? String)?.lowercased() ?? RecordKind.note.rawValue
        let kind = RecordKind(rawValue: kindRaw) ?? .note
        if kind == .secret {
            throw SafeError.of(.policyDenied, message: vaultSyncDeniedMessage)
        }

        let payloadObj = root["payload"] as? [String: Any]
        let fieldsObj = payloadObj?["fields"] as? [String: Any]

        let title = (payloadObj?["title"] as? String)
            ?? (root["title"] as? String)
            ?? ""
        let markdownBody = (fieldsObj?["text"] as? String)
            ?? (payloadObj?["text"] as? String)
            ?? (root["text"] as? String)
            ?? (root["body"] as? String)
            ?? ""
        let tags = (payloadObj?["tags"] as? [String]) ?? []

        let egressRaw = policyObj?["egress"] as? String
        let egressPolicy: EgressPolicy = (egressRaw == EgressPolicy.approvedCloud.rawValue)
            ? .approvedCloud
            : .ciphertextOnly
        let policyVersion = max(1, (policyObj?["version"] as? NSNumber)?.int64Value ?? 1)

        let originRaw = (metaObj?["origin"] as? String)?.lowercased() ?? RecordOrigin.captured.rawValue
        let origin = RecordOrigin(rawValue: originRaw) ?? .captured

        let createdAt = (metaObj?["createdAt"] as? String).flatMap { (try? parseUtcInstant($0)) != nil ? $0 : nil }
            ?? (payloadObj?["capturedAt"] as? String).flatMap { (try? parseUtcInstant($0)) != nil ? $0 : nil }
            ?? nowIso
        let updatedAt = (metaObj?["updatedAt"] as? String).flatMap { (try? parseUtcInstant($0)) != nil ? $0 : nil }
            ?? createdAt

        let contentHash = (payloadObj?["hash"] as? String).flatMap { isLowerHexSha256($0) ? $0 : nil }
        let mime = payloadObj?["mime"] as? String
        let attachmentBlobHash = (fieldsObj?["attachmentBlobHash"] as? String).flatMap { isLowerHexSha256($0) ? $0 : nil }
        let attachmentFileName = fieldsObj?["attachmentFileName"] as? String
        let datasetColumnsJson = fieldsObj?["datasetColumnsJson"] as? String
        let datasetRowCount = (fieldsObj?["datasetRowCount"] as? NSNumber)?.intValue

        return NormalRecordEntity(
            id: op.recordId,
            profileId: canonicalProfile,
            revision: op.localRevision,
            kind: kind,
            title: title,
            markdownBody: markdownBody,
            tags: tags,
            storageTier: .normal,
            egressPolicy: egressPolicy,
            syncPolicy: .ciphertextOptIn,
            policyVersion: policyVersion,
            state: .active,
            origin: origin,
            contentHash: contentHash,
            attachmentBlobHash: attachmentBlobHash,
            attachmentMimeType: mime,
            attachmentFileName: attachmentFileName,
            datasetColumnsJson: datasetColumnsJson,
            datasetRowCount: datasetRowCount,
            createdAt: createdAt,
            updatedAt: updatedAt
        )
    }

    // MARK: - Private Seal Helper

    private static func sealPlaintextBytes(
        _ plaintextBytes: Data,
        recordId: String,
        localRevision: Int64,
        tombstone: Bool,
        uid: String,
        deviceId: String,
        generation: Int64,
        policyEpoch: Int64,
        baseRevision: String?,
        targetRevision: String,
        operationId: String,
        key: UnlockedNormalSyncKey,
        keyUsageBudget: KeyUsageBudget,
        ivOverride: Data?
    ) throws -> SyncOperationWire {
        guard key.canEncrypt else {
            throw SafeError.of(.policyDenied, message: "Read-only recovery sync key cannot seal outbound operations")
        }
        guard plaintextBytes.count <= SyncWireCodec.maxPlaintextBytes else {
            throw SafeError.of(.quota, message: "Sync plaintext exceeds 90 KiB limit")
        }

        let canonicalRecordId = try requireCanonicalUuid(recordId, fieldName: "recordId")
        let canonicalDeviceId = try requireCanonicalUuid(deviceId, fieldName: "deviceId")
        let canonicalOperationId = try requireCanonicalUuid(operationId, fieldName: "operationId")
        let canonicalTargetRevision = try requireCanonicalUuid(targetRevision, fieldName: "targetRevision")
        let canonicalBaseRevision = try baseRevision.map { try requireCanonicalUuid($0, fieldName: "baseRevision") }

        let identity: EnvelopeIdentity
        do {
            identity = try EnvelopeIdentity(
                version: 1,
                purpose: .sync,
                namespace: key.namespace,
                tier: .normal,
                id: canonicalRecordId,
                revision: localRevision,
                schemaVersion: 1,
                keyId: key.keyId
            )
        } catch {
            throw SafeError.of(.invalidInput, message: "Invalid sync EnvelopeIdentity parameters")
        }

        do {
            _ = try keyUsageBudget.reserve(
                namespace: key.namespace,
                keyId: key.keyId,
                count: 1,
                isImportedRecoveryDefault: !key.canEncrypt
            )
        } catch let cryptoError as VaultCryptoError {
            throw cryptoError.safeError
        }

        let aad = computeSyncAad(
            identity: identity,
            uid: uid,
            operationId: canonicalOperationId,
            deviceId: canonicalDeviceId,
            generation: generation,
            baseRevision: canonicalBaseRevision,
            targetRevision: canonicalTargetRevision,
            tombstone: tombstone,
            usesIntegerRevisions: false
        )

        let sealedPair: (ivBase64Url: String, ciphertextAndTagBase64Url: String)
        do {
            sealedPair = try VaultCipher.seal(
                plaintext: plaintextBytes,
                key: key.dek,
                aad: aad,
                iv: ivOverride
            )
        } catch let cryptoError as VaultCryptoError {
            throw cryptoError.safeError
        }

        let sealedWire = try SyncSealedBoxWire(
            identity: SyncSealedIdentityWire(identity: identity),
            iv: sealedPair.ivBase64Url,
            ciphertext: sealedPair.ciphertextAndTagBase64Url
        )

        return try SyncOperationWire(
            version: 1,
            operationId: canonicalOperationId,
            uid: uid,
            namespace: key.namespace,
            tier: .normal,
            deviceId: canonicalDeviceId,
            generation: generation,
            policyEpoch: policyEpoch,
            recordId: canonicalRecordId,
            localRevision: localRevision,
            baseRevision: canonicalBaseRevision,
            targetRevision: canonicalTargetRevision,
            tombstone: tombstone,
            sealed: sealedWire
        )
    }
}
