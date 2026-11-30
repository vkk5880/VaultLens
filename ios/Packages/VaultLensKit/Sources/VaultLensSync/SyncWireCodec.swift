import Foundation
import VaultLensContracts
import VaultLensCrypto
import VaultLensStorage

/// Wire representation of `sealed.identity` inside `SyncOperationWire`, serialized in exact Web/Android field order.
public struct SyncSealedIdentityWire: Codable, Sendable, Equatable, Hashable {
    public let version: Int
    public let purpose: EnvelopePurpose
    public let namespace: String
    public let tier: StorageTier
    public let id: String
    public let revision: Int64
    public let schemaVersion: Int
    public let keyId: String
    public let manifestId: String?
    public let chunkIndex: Int?
    public let chunkCount: Int?

    public init(
        version: Int = 1,
        purpose: EnvelopePurpose = .sync,
        namespace: String,
        tier: StorageTier = .normal,
        id: String,
        revision: Int64,
        schemaVersion: Int = 1,
        keyId: String,
        manifestId: String? = nil,
        chunkIndex: Int? = nil,
        chunkCount: Int? = nil
    ) throws {
        let validated: EnvelopeIdentity
        do {
            validated = try EnvelopeIdentity(
                version: version,
                purpose: purpose,
                namespace: namespace,
                tier: tier,
                id: id,
                revision: revision,
                schemaVersion: schemaVersion,
                keyId: keyId,
                manifestId: manifestId,
                chunkIndex: chunkIndex,
                chunkCount: chunkCount
            )
        } catch {
            throw SafeError.of(.invalidInput, message: "Invalid SyncSealedIdentityWire fields")
        }
        self.version = validated.version
        self.purpose = validated.purpose
        self.namespace = validated.namespace
        self.tier = validated.tier
        self.id = validated.id
        self.revision = validated.revision
        self.schemaVersion = validated.schemaVersion
        self.keyId = validated.keyId
        self.manifestId = validated.manifestId
        self.chunkIndex = validated.chunkIndex
        self.chunkCount = validated.chunkCount
    }

    public init(identity: EnvelopeIdentity) {
        self.version = identity.version
        self.purpose = identity.purpose
        self.namespace = identity.namespace
        self.tier = identity.tier
        self.id = identity.id
        self.revision = identity.revision
        self.schemaVersion = identity.schemaVersion
        self.keyId = identity.keyId
        self.manifestId = identity.manifestId
        self.chunkIndex = identity.chunkIndex
        self.chunkCount = identity.chunkCount
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            version: try container.decode(Int.self, forKey: .version),
            purpose: try container.decode(EnvelopePurpose.self, forKey: .purpose),
            namespace: try container.decode(String.self, forKey: .namespace),
            tier: try container.decode(StorageTier.self, forKey: .tier),
            id: try container.decode(String.self, forKey: .id),
            revision: try container.decode(Int64.self, forKey: .revision),
            schemaVersion: try container.decode(Int.self, forKey: .schemaVersion),
            keyId: try container.decode(String.self, forKey: .keyId),
            manifestId: try container.decodeIfPresent(String.self, forKey: .manifestId),
            chunkIndex: try container.decodeIfPresent(Int.self, forKey: .chunkIndex),
            chunkCount: try container.decodeIfPresent(Int.self, forKey: .chunkCount)
        )
    }

    public func toEnvelopeIdentity() throws -> EnvelopeIdentity {
        do {
            return try EnvelopeIdentity(
                version: version,
                purpose: purpose,
                namespace: namespace,
                tier: tier,
                id: id,
                revision: revision,
                schemaVersion: schemaVersion,
                keyId: keyId,
                manifestId: manifestId,
                chunkIndex: chunkIndex,
                chunkCount: chunkCount
            )
        } catch {
            throw SafeError.of(.invalidInput, message: "Invalid EnvelopeIdentity conversion")
        }
    }

    public func canonicalJson() -> String {
        let manifestJson = manifestId.map(EnvelopeAad.jsonQuote) ?? "null"
        let chunkIdxJson = chunkIndex.map(String.init) ?? "null"
        let chunkCntJson = chunkCount.map(String.init) ?? "null"
        return "{\"version\":\(version),\"purpose\":\(EnvelopeAad.jsonQuote(purpose.rawValue)),\"namespace\":\(EnvelopeAad.jsonQuote(namespace)),\"tier\":\(EnvelopeAad.jsonQuote(tier.rawValue)),\"id\":\(EnvelopeAad.jsonQuote(id)),\"revision\":\(revision),\"schemaVersion\":\(schemaVersion),\"keyId\":\(EnvelopeAad.jsonQuote(keyId)),\"manifestId\":\(manifestJson),\"chunkIndex\":\(chunkIdxJson),\"chunkCount\":\(chunkCntJson)}"
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case purpose
        case namespace
        case tier
        case id
        case revision
        case schemaVersion
        case keyId
        case manifestId
        case chunkIndex
        case chunkCount
    }
}

/// Wire representation of `sealed` box (`identity`, `iv`, `ciphertext`) inside `SyncOperationWire`.
public struct SyncSealedBoxWire: Codable, Sendable, Equatable, Hashable {
    public let identity: SyncSealedIdentityWire
    public let iv: String
    public let ciphertext: String

    public init(
        identity: SyncSealedIdentityWire,
        iv: String,
        ciphertext: String
    ) throws {
        do {
            _ = try Base64Url.decode(iv, minBytes: VaultCipher.ivByteCount, maxBytes: VaultCipher.ivByteCount)
            _ = try Base64Url.decode(
                ciphertext,
                minBytes: VaultCipher.tagByteCount,
                maxBytes: ContractBudgets.syncCanonicalWireLimitBytes
            )
        } catch {
            throw SafeError.of(.invalidInput, message: "Invalid Base64URL IV or ciphertext in SyncSealedBoxWire")
        }
        self.identity = identity
        self.iv = iv
        self.ciphertext = ciphertext
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            identity: try container.decode(SyncSealedIdentityWire.self, forKey: .identity),
            iv: try container.decode(String.self, forKey: .iv),
            ciphertext: try container.decode(String.self, forKey: .ciphertext)
        )
    }

    public func canonicalJson() -> String {
        "{\"identity\":\(identity.canonicalJson()),\"iv\":\(EnvelopeAad.jsonQuote(iv)),\"ciphertext\":\(EnvelopeAad.jsonQuote(ciphertext))}"
    }

    private enum CodingKeys: String, CodingKey {
        case identity
        case iv
        case ciphertext
    }
}

/// Cross-platform `SyncOperation` v1 wire structure with byte-for-byte canonical JSON & SHA-256 digest parity
/// across Web (`/src/core/sync/sync-envelope.ts`), Android (`SyncWireCodec.kt`), and iOS.
public struct SyncOperationWire: Codable, Sendable, Equatable, Hashable {
    public let version: Int
    public let operationId: String
    public let uid: String
    public let namespace: String
    public let tier: StorageTier
    public let deviceId: String
    public let generation: Int64
    public let policyEpoch: Int64
    public let recordId: String
    public let localRevision: Int64
    public let baseRevision: String?
    public let targetRevision: String
    public let tombstone: Bool
    public let sealed: SyncSealedBoxWire?
    public let usesIntegerRevisions: Bool

    public var baseRevisionNumber: Int64? {
        baseRevision.flatMap { Int64($0) }
    }

    public var targetRevisionNumber: Int64? {
        Int64(targetRevision)
    }

    public init(
        version: Int = 1,
        operationId: String,
        uid: String,
        namespace: String,
        tier: StorageTier = .normal,
        deviceId: String,
        generation: Int64,
        policyEpoch: Int64,
        recordId: String,
        localRevision: Int64,
        baseRevision: String? = nil,
        targetRevision: String,
        tombstone: Bool,
        sealed: SyncSealedBoxWire?,
        usesIntegerRevisions: Bool = false
    ) throws {
        guard version == 1 else {
            throw SafeError.of(.invalidInput, message: "Unsupported SyncOperationWire version: \(version)")
        }
        guard AccountScope.isValidUid(uid) else {
            throw SafeError.of(.invalidInput, message: "Invalid SyncOperationWire uid")
        }
        guard generation >= 1 && policyEpoch >= 0 && localRevision >= 1 else {
            throw SafeError.of(.invalidInput, message: "Invalid SyncOperationWire generation/epoch/revision bounds")
        }

        let canonicalOpId: String
        let canonicalNamespace: String
        let canonicalDeviceId: String
        let canonicalRecordId: String
        do {
            canonicalOpId = try requireCanonicalUuid(operationId, fieldName: "operationId")
            canonicalNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
            canonicalDeviceId = try requireCanonicalUuid(deviceId, fieldName: "deviceId")
            canonicalRecordId = try requireCanonicalUuid(recordId, fieldName: "recordId")
        } catch {
            throw SafeError.of(.invalidInput, message: "SyncOperationWire requires canonical UUID identifiers")
        }

        let normalizedBaseRevision: String?
        let normalizedTargetRevision: String

        if usesIntegerRevisions {
            guard let targetInt = Int64(targetRevision), targetInt >= 1 else {
                throw SafeError.of(.invalidInput, message: "Numeric targetRevision must be an integer >= 1")
            }
            normalizedTargetRevision = String(targetInt)
            if let baseRevision {
                guard let baseInt = Int64(baseRevision), baseInt >= 1 else {
                    throw SafeError.of(.invalidInput, message: "Numeric baseRevision must be an integer >= 1")
                }
                normalizedBaseRevision = String(baseInt)
            } else {
                normalizedBaseRevision = nil
            }
        } else {
            do {
                normalizedTargetRevision = try requireCanonicalUuid(targetRevision, fieldName: "targetRevision")
                if let baseRevision {
                    normalizedBaseRevision = try requireCanonicalUuid(baseRevision, fieldName: "baseRevision")
                } else {
                    normalizedBaseRevision = nil
                }
            } catch {
                throw SafeError.of(.invalidInput, message: "targetRevision and baseRevision must be canonical UUIDs")
            }
        }

        guard normalizedTargetRevision != normalizedBaseRevision else {
            throw SafeError.of(.invalidInput, message: "targetRevision cannot equal baseRevision")
        }

        if !tombstone && sealed == nil {
            throw SafeError.of(.invalidInput, message: "Non-tombstone SyncOperationWire requires sealed payload")
        }

        if let sealed {
            let id = sealed.identity
            guard id.purpose == .sync,
                  id.namespace == canonicalNamespace,
                  id.tier == tier,
                  id.id == canonicalRecordId,
                  id.revision == localRevision else {
                throw SafeError.of(.invalidInput, message: "SyncOperationWire sealed identity binding mismatch")
            }
        }

        self.version = version
        self.operationId = canonicalOpId
        self.uid = uid
        self.namespace = canonicalNamespace
        self.tier = tier
        self.deviceId = canonicalDeviceId
        self.generation = generation
        self.policyEpoch = policyEpoch
        self.recordId = canonicalRecordId
        self.localRevision = localRevision
        self.baseRevision = normalizedBaseRevision
        self.targetRevision = normalizedTargetRevision
        self.tombstone = tombstone
        self.sealed = sealed
        self.usesIntegerRevisions = usesIntegerRevisions

        let wireByteCount = SyncWireCodec.buildCanonicalJson(self, zeroPolicyEpochForDigest: false).utf8.count
        guard wireByteCount <= ContractBudgets.syncCanonicalWireLimitBytes else {
            throw SafeError.of(.quota, message: "Canonical SyncOperationWire exceeds 128 KiB limit")
        }
    }

    public init(
        version: Int = 1,
        operationId: String,
        uid: String,
        namespace: String,
        tier: StorageTier = .normal,
        deviceId: String,
        generation: Int64,
        policyEpoch: Int64,
        recordId: String,
        localRevision: Int64,
        baseRevision: Int64? = nil,
        targetRevision: Int64,
        tombstone: Bool,
        sealed: SyncSealedBoxWire?
    ) throws {
        try self.init(
            version: version,
            operationId: operationId,
            uid: uid,
            namespace: namespace,
            tier: tier,
            deviceId: deviceId,
            generation: generation,
            policyEpoch: policyEpoch,
            recordId: recordId,
            localRevision: localRevision,
            baseRevision: baseRevision.map(String.init),
            targetRevision: String(targetRevision),
            tombstone: tombstone,
            sealed: sealed,
            usesIntegerRevisions: true
        )
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let version = try container.decode(Int.self, forKey: .version)
        let operationId = try container.decode(String.self, forKey: .operationId)
        let uid = try container.decode(String.self, forKey: .uid)
        let namespace = try container.decode(String.self, forKey: .namespace)
        let tier = try container.decode(StorageTier.self, forKey: .tier)
        let deviceId = try container.decode(String.self, forKey: .deviceId)
        let generation = try container.decode(Int64.self, forKey: .generation)
        let policyEpoch = try container.decode(Int64.self, forKey: .policyEpoch)
        let recordId = try container.decode(String.self, forKey: .recordId)
        let localRevision = try container.decode(Int64.self, forKey: .localRevision)
        let tombstone = try container.decode(Bool.self, forKey: .tombstone)
        let sealed = try container.decodeIfPresent(SyncSealedBoxWire.self, forKey: .sealed)

        let targetString: String
        let numericMode: Bool
        if let strTarget = try? container.decode(String.self, forKey: .targetRevision) {
            targetString = strTarget
            numericMode = false
        } else if let intTarget = try? container.decode(Int64.self, forKey: .targetRevision) {
            targetString = String(intTarget)
            numericMode = true
        } else {
            throw SafeError.of(.invalidInput, message: "Malformed targetRevision in SyncOperationWire")
        }

        let baseString: String?
        if try container.decodeNil(forKey: .baseRevision) {
            baseString = nil
        } else if numericMode {
            let intBase = try container.decode(Int64.self, forKey: .baseRevision)
            baseString = String(intBase)
        } else {
            baseString = try container.decode(String.self, forKey: .baseRevision)
        }

        try self.init(
            version: version,
            operationId: operationId,
            uid: uid,
            namespace: namespace,
            tier: tier,
            deviceId: deviceId,
            generation: generation,
            policyEpoch: policyEpoch,
            recordId: recordId,
            localRevision: localRevision,
            baseRevision: baseString,
            targetRevision: targetString,
            tombstone: tombstone,
            sealed: sealed,
            usesIntegerRevisions: numericMode
        )
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(version, forKey: .version)
        try container.encode(operationId, forKey: .operationId)
        try container.encode(uid, forKey: .uid)
        try container.encode(namespace, forKey: .namespace)
        try container.encode(tier, forKey: .tier)
        try container.encode(deviceId, forKey: .deviceId)
        try container.encode(generation, forKey: .generation)
        try container.encode(policyEpoch, forKey: .policyEpoch)
        try container.encode(recordId, forKey: .recordId)
        try container.encode(localRevision, forKey: .localRevision)
        if let baseRevision {
            if usesIntegerRevisions, let baseInt = Int64(baseRevision) {
                try container.encode(baseInt, forKey: .baseRevision)
            } else {
                try container.encode(baseRevision, forKey: .baseRevision)
            }
        } else {
            try container.encodeNil(forKey: .baseRevision)
        }
        if usesIntegerRevisions, let targetInt = Int64(targetRevision) {
            try container.encode(targetInt, forKey: .targetRevision)
        } else {
            try container.encode(targetRevision, forKey: .targetRevision)
        }
        try container.encode(tombstone, forKey: .tombstone)
        if let sealed {
            try container.encode(sealed, forKey: .sealed)
        } else {
            try container.encodeNil(forKey: .sealed)
        }
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case operationId
        case uid
        case namespace
        case tier
        case deviceId
        case generation
        case policyEpoch
        case recordId
        case localRevision
        case baseRevision
        case targetRevision
        case tombstone
        case sealed
    }
}

/// Remote encrypted record document stored at `/users/{uid}/records/{recordId}`.
public struct SyncRemoteRecordWire: Codable, Sendable, Equatable, Hashable {
    public let recordId: String
    public let namespace: String
    public let tier: StorageTier
    public let revision: String
    public let localRevision: Int64
    public let baseRevision: String?
    public let operationId: String
    public let deviceId: String
    public let generation: Int64
    public let keyId: String
    public let tombstone: Bool
    public let iv: String
    public let ciphertext: String
    public let digestHex: String?
    public let wireJson: String?

    public init(
        recordId: String,
        namespace: String,
        tier: StorageTier = .normal,
        revision: String,
        localRevision: Int64,
        baseRevision: String? = nil,
        operationId: String,
        deviceId: String,
        generation: Int64,
        keyId: String,
        tombstone: Bool,
        iv: String,
        ciphertext: String,
        digestHex: String? = nil,
        wireJson: String? = nil
    ) {
        self.recordId = recordId
        self.namespace = namespace
        self.tier = tier
        self.revision = revision
        self.localRevision = localRevision
        self.baseRevision = baseRevision
        self.operationId = operationId
        self.deviceId = deviceId
        self.generation = generation
        self.keyId = keyId
        self.tombstone = tombstone
        self.iv = iv
        self.ciphertext = ciphertext
        self.digestHex = digestHex
        self.wireJson = wireJson
    }

    public func toOperationWire(uid: String) throws -> SyncOperationWire {
        if let wireJson, !wireJson.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let parsed = try SyncWireCodec.parseOperation(wireJson)
            if let digestHex, SyncWireCodec.computeOperationDigest(parsed) != digestHex {
                throw SafeError.of(.conflict, message: "Remote SyncOperationWire digest mismatch")
            }
            return parsed
        }
        return try SyncWireCodec.reconstructFromRemoteFields(
            uid: uid,
            recordId: recordId,
            namespace: namespace,
            tier: tier,
            revision: revision,
            operationId: operationId,
            deviceId: deviceId,
            generation: generation,
            keyId: keyId,
            localRevision: localRevision,
            baseRevision: baseRevision,
            tombstone: tombstone,
            iv: iv,
            ciphertext: ciphertext,
            expectedDigestHex: digestHex
        )
    }
}

public enum SyncConflictResolutionChoice: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case keepLocal = "KEEP_LOCAL"
    case acceptRemote = "ACCEPT_REMOTE"
    case keepBothSiblings = "KEEP_BOTH_SIBLINGS"
}

/// Detected sync revision conflict between a local `NormalRecordEntity` and a remote ciphertext snapshot.
public struct SyncConflictItem: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String { recordId }

    public let operationId: String
    public let recordId: String
    public let profileId: String
    public let localRevision: Int64
    public let remoteRevision: String
    public let remoteLocalRevision: Int64?
    public let remoteTombstone: Bool
    public let localRecord: NormalRecordEntity?
    public let remoteRecord: NormalRecordEntity?
    public let remoteWire: SyncRemoteRecordWire?
    public let detectedAtIso: String

    public init(
        operationId: String,
        recordId: String,
        profileId: String,
        localRevision: Int64,
        remoteRevision: String,
        remoteLocalRevision: Int64? = nil,
        remoteTombstone: Bool = false,
        localRecord: NormalRecordEntity? = nil,
        remoteRecord: NormalRecordEntity? = nil,
        remoteWire: SyncRemoteRecordWire? = nil,
        detectedAtIso: String = formatUtcInstant()
    ) {
        self.operationId = operationId
        self.recordId = recordId
        self.profileId = profileId
        self.localRevision = localRevision
        self.remoteRevision = remoteRevision
        self.remoteLocalRevision = remoteLocalRevision
        self.remoteTombstone = remoteTombstone
        self.localRecord = localRecord
        self.remoteRecord = remoteRecord
        self.remoteWire = remoteWire
        self.detectedAtIso = detectedAtIso
    }
}

/// Deterministic manual JSON serializer, parser, and SHA-256 operation digest calculator
/// matching Web (`/src/core/sync/sync-envelope.ts`) and Android (`SyncWireCodec.kt`) byte-for-byte.
public enum SyncWireCodec {
    public static let maxPlaintextBytes = ContractBudgets.syncPlaintextLimitBytes
    public static let maxCanonicalWireBytes = ContractBudgets.syncCanonicalWireLimitBytes
    public static let maxBrokerEnvelopeChars = ContractBudgets.syncBrokerEnvelopeMaxChars

    /// Emits `SyncOperationWire` JSON with keys in the exact Web/Android insertion order:
    /// 1. `version`, `operationId`, `uid`, `namespace`, `tier`, `deviceId`, `generation`,
    ///    `policyEpoch`, `recordId`, `localRevision`, `baseRevision`, `targetRevision`, `tombstone`, `sealed`
    /// 2. `sealed`: `identity`, `iv`, `ciphertext`
    /// 3. `sealed.identity`: `version`, `purpose`, `namespace`, `tier`, `id`, `revision`,
    ///    `schemaVersion`, `keyId`, `manifestId`, `chunkIndex`, `chunkCount`
    public static func canonicalOperationJson(
        _ op: SyncOperationWire,
        zeroPolicyEpochForDigest: Bool = false
    ) -> String {
        buildCanonicalJson(op, zeroPolicyEpochForDigest: zeroPolicyEpochForDigest)
    }

    /// Computes the cross-platform 64-character lowercase SHA-256 hex digest over
    /// `canonicalOperationJson(op, zeroPolicyEpochForDigest: true)`.
    public static func computeOperationDigest(_ op: SyncOperationWire) -> String {
        let zeroEpochJson = canonicalOperationJson(op, zeroPolicyEpochForDigest: true)
        return VaultCipher.sha256Hex(zeroEpochJson)
    }

    public static func computeOperationDigest(wireJson: String) throws -> String {
        let parsed = try parseOperation(wireJson)
        return computeOperationDigest(parsed)
    }

    public static func parseOperation(_ wireJson: String) throws -> SyncOperationWire {
        let byteLength = wireJson.utf8.count
        guard byteLength > 0 else {
            throw SafeError.of(.invalidInput, message: "Empty SyncOperationWire JSON")
        }
        guard byteLength <= maxCanonicalWireBytes else {
            throw SafeError.of(.quota, message: "SyncOperationWire exceeds 128 KiB limit")
        }
        guard let data = wireJson.data(using: .utf8) else {
            throw SafeError.of(.invalidInput, message: "SyncOperationWire is not valid UTF-8")
        }

        let decoded: SyncOperationWire
        do {
            decoded = try JSONDecoder().decode(SyncOperationWire.self, from: data)
        } catch let safeError as SafeError {
            throw safeError
        } catch {
            throw SafeError.of(.invalidInput, message: "Malformed SyncOperationWire JSON")
        }

        guard canonicalOperationJson(decoded, zeroPolicyEpochForDigest: false) == wireJson else {
            throw SafeError.of(.invalidInput, message: "Non-canonical SyncOperationWire key ordering or formatting")
        }
        return decoded
    }

    public static func brokerEnvelope(_ op: SyncOperationWire) throws -> String {
        let wire = canonicalOperationJson(op, zeroPolicyEpochForDigest: false)
        let encoded = Data(wire.utf8).base64EncodedString()
        guard encoded.utf8.count <= maxBrokerEnvelopeChars else {
            throw SafeError.of(.quota, message: "Broker Base64 envelope exceeds 180,000 chars")
        }
        return encoded
    }

    public static func parseBrokerEnvelope(_ encoded: String) throws -> SyncOperationWire {
        guard !encoded.isEmpty && encoded.utf8.count <= maxBrokerEnvelopeChars else {
            throw SafeError.of(.invalidInput, message: "Invalid broker envelope length")
        }
        guard let decodedData = Data(base64Encoded: encoded, options: []),
              (1...maxCanonicalWireBytes).contains(decodedData.count),
              decodedData.base64EncodedString() == encoded,
              let wire = String(data: decodedData, encoding: .utf8) else {
            throw SafeError.of(.invalidInput, message: "Invalid standard Base64 in broker envelope")
        }
        return try parseOperation(wire)
    }

    public static func reconstructFromRemoteFields(
        uid: String,
        recordId: String,
        namespace: String,
        tier: StorageTier,
        revision: String,
        operationId: String,
        deviceId: String,
        generation: Int64,
        keyId: String,
        localRevision: Int64,
        baseRevision: String?,
        tombstone: Bool,
        iv: String,
        ciphertext: String,
        expectedDigestHex: String? = nil
    ) throws -> SyncOperationWire {
        let identity = try SyncSealedIdentityWire(
            version: 1,
            purpose: .sync,
            namespace: namespace,
            tier: tier,
            id: recordId,
            revision: localRevision,
            schemaVersion: 1,
            keyId: keyId
        )
        let sealed = try SyncSealedBoxWire(identity: identity, iv: iv, ciphertext: ciphertext)
        let usesNumeric = Int64(revision) != nil && (baseRevision == nil || Int64(baseRevision ?? "") != nil)
        let op = try SyncOperationWire(
            version: 1,
            operationId: operationId,
            uid: uid,
            namespace: namespace,
            tier: tier,
            deviceId: deviceId,
            generation: generation,
            policyEpoch: 0,
            recordId: recordId,
            localRevision: localRevision,
            baseRevision: baseRevision,
            targetRevision: revision,
            tombstone: tombstone,
            sealed: sealed,
            usesIntegerRevisions: usesNumeric
        )
        if let expectedDigestHex, computeOperationDigest(op) != expectedDigestHex {
            throw SafeError.of(.conflict, message: "Reconstructed remote SyncOperationWire digest mismatch")
        }
        return op
    }

    fileprivate static func buildCanonicalJson(
        _ op: SyncOperationWire,
        zeroPolicyEpochForDigest: Bool
    ) -> String {
        let epochValue: Int64 = zeroPolicyEpochForDigest ? 0 : op.policyEpoch
        let baseRevJson: String
        if let baseRevision = op.baseRevision {
            baseRevJson = op.usesIntegerRevisions ? baseRevision : EnvelopeAad.jsonQuote(baseRevision)
        } else {
            baseRevJson = "null"
        }
        let targetRevJson = op.usesIntegerRevisions
            ? op.targetRevision
            : EnvelopeAad.jsonQuote(op.targetRevision)
        let tombstoneJson = op.tombstone ? "true" : "false"
        let sealedJson = op.sealed.map { $0.canonicalJson() } ?? "null"

        return "{\"version\":\(op.version),\"operationId\":\(EnvelopeAad.jsonQuote(op.operationId)),\"uid\":\(EnvelopeAad.jsonQuote(op.uid)),\"namespace\":\(EnvelopeAad.jsonQuote(op.namespace)),\"tier\":\(EnvelopeAad.jsonQuote(op.tier.rawValue)),\"deviceId\":\(EnvelopeAad.jsonQuote(op.deviceId)),\"generation\":\(op.generation),\"policyEpoch\":\(epochValue),\"recordId\":\(EnvelopeAad.jsonQuote(op.recordId)),\"localRevision\":\(op.localRevision),\"baseRevision\":\(baseRevJson),\"targetRevision\":\(targetRevJson),\"tombstone\":\(tombstoneJson),\"sealed\":\(sealedJson)}"
    }
}
