import Foundation
import VaultLensContracts

public enum EnvelopePurpose: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case record = "record"
    case blobManifest = "blob-manifest"
    case blobChunk = "blob-chunk"
    case backup = "backup"
    case sync = "sync"
}

public struct EnvelopeIdentity: Codable, Sendable, Equatable, Hashable {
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
        purpose: EnvelopePurpose,
        namespace: String,
        tier: StorageTier,
        id: String,
        revision: Int64,
        schemaVersion: Int = 1,
        keyId: String,
        manifestId: String? = nil,
        chunkIndex: Int? = nil,
        chunkCount: Int? = nil
    ) throws {
        guard version == 1 else {
            throw VaultCryptoError.invalidInput("Unsupported EnvelopeIdentity version: \(version)")
        }
        guard schemaVersion == 1 else {
            throw VaultCryptoError.invalidInput("Unsupported EnvelopeIdentity schemaVersion: \(schemaVersion)")
        }
        let canonicalNamespace = try Self.validateUuid(namespace, field: "namespace")
        let canonicalId = try Self.validateUuid(id, field: "id")
        let canonicalKeyId = try Self.validateUuid(keyId, field: "keyId")
        guard revision >= 1 else {
            throw VaultCryptoError.invalidInput("EnvelopeIdentity revision must be >= 1")
        }

        let canonicalManifestId: String?
        if let manifestId {
            canonicalManifestId = try Self.validateUuid(manifestId, field: "manifestId")
        } else {
            canonicalManifestId = nil
        }

        if let chunkIndex, !(0...63).contains(chunkIndex) {
            throw VaultCryptoError.invalidInput("chunkIndex must be in 0...63")
        }
        if let chunkCount, !(1...64).contains(chunkCount) {
            throw VaultCryptoError.invalidInput("chunkCount must be in 1...64")
        }

        let validShape: Bool
        switch purpose {
        case .blobChunk:
            if let chunkIndex, let chunkCount {
                validShape = canonicalManifestId != nil && chunkIndex < chunkCount
            } else {
                validShape = false
            }
        case .blobManifest:
            validShape = canonicalManifestId != nil && chunkCount != nil && chunkIndex == nil
        case .record, .backup, .sync:
            validShape = canonicalManifestId == nil && chunkCount == nil && chunkIndex == nil
        }
        guard validShape else {
            throw VaultCryptoError.invalidInput("Invalid EnvelopeIdentity shape for purpose \(purpose.rawValue)")
        }

        self.version = version
        self.purpose = purpose
        self.namespace = canonicalNamespace
        self.tier = tier
        self.id = canonicalId
        self.revision = revision
        self.schemaVersion = schemaVersion
        self.keyId = canonicalKeyId
        self.manifestId = canonicalManifestId
        self.chunkIndex = chunkIndex
        self.chunkCount = chunkCount
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let version = try container.decode(Int.self, forKey: .version)
        let purpose = try container.decode(EnvelopePurpose.self, forKey: .purpose)
        let namespace = try container.decode(String.self, forKey: .namespace)
        let tier = try container.decode(StorageTier.self, forKey: .tier)
        let id = try container.decode(String.self, forKey: .id)
        let revision = try container.decode(Int64.self, forKey: .revision)
        let schemaVersion = try container.decode(Int.self, forKey: .schemaVersion)
        let keyId = try container.decode(String.self, forKey: .keyId)
        let manifestId = try container.decodeIfPresent(String.self, forKey: .manifestId)
        let chunkIndex = try container.decodeIfPresent(Int.self, forKey: .chunkIndex)
        let chunkCount = try container.decodeIfPresent(Int.self, forKey: .chunkCount)
        try self.init(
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
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(version, forKey: .version)
        try container.encode(purpose, forKey: .purpose)
        try container.encode(namespace, forKey: .namespace)
        try container.encode(tier, forKey: .tier)
        try container.encode(id, forKey: .id)
        try container.encode(revision, forKey: .revision)
        try container.encode(schemaVersion, forKey: .schemaVersion)
        try container.encode(keyId, forKey: .keyId)
        if let manifestId {
            try container.encode(manifestId, forKey: .manifestId)
        } else {
            try container.encodeNil(forKey: .manifestId)
        }
        if let chunkIndex {
            try container.encode(chunkIndex, forKey: .chunkIndex)
        } else {
            try container.encodeNil(forKey: .chunkIndex)
        }
        if let chunkCount {
            try container.encode(chunkCount, forKey: .chunkCount)
        } else {
            try container.encodeNil(forKey: .chunkCount)
        }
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

    public func toCanonicalJsonString() -> String {
        let manifestJson = manifestId.map(EnvelopeAad.jsonQuote) ?? "null"
        let chunkIndexJson = chunkIndex.map(String.init) ?? "null"
        let chunkCountJson = chunkCount.map(String.init) ?? "null"
        return "{\"version\":\(version),\"purpose\":\(EnvelopeAad.jsonQuote(purpose.rawValue)),\"namespace\":\(EnvelopeAad.jsonQuote(namespace)),\"tier\":\(EnvelopeAad.jsonQuote(tier.rawValue)),\"id\":\(EnvelopeAad.jsonQuote(id)),\"revision\":\(revision),\"schemaVersion\":\(schemaVersion),\"keyId\":\(EnvelopeAad.jsonQuote(keyId)),\"manifestId\":\(manifestJson),\"chunkIndex\":\(chunkIndexJson),\"chunkCount\":\(chunkCountJson)}"
    }

    private static func validateUuid(_ value: String, field: String) throws -> String {
        do {
            return try requireCanonicalUuid(value, fieldName: field)
        } catch {
            throw VaultCryptoError.invalidInput("Invalid UUID for \(field): \(value)")
        }
    }
}

public enum EnvelopeAad {
    public static func wrappingAad(
        version: Int = 1,
        namespace: String,
        keyId: String,
        kdfVersion: Int = 1,
        iterations: Int,
        saltBase64Url: String
    ) -> Data {
        let json = "[\(version),\"wrap\",\(jsonQuote(namespace)),\(jsonQuote(keyId)),\(kdfVersion),\(iterations),\(jsonQuote(saltBase64Url))]"
        return Data(json.utf8)
    }

    public static func canaryAad(
        version: Int = 1,
        namespace: String,
        keyId: String
    ) -> Data {
        let json = "[\(version),\"canary\",\(jsonQuote(namespace)),\(jsonQuote(keyId))]"
        return Data(json.utf8)
    }

    public static func recordAad(
        version: Int = 1,
        purpose: String = "record",
        namespace: String,
        tier: StorageTier,
        recordId: String,
        revision: Int64,
        schemaVersion: Int = 1,
        keyId: String,
        manifestId: String? = nil,
        chunkIndex: Int? = nil,
        chunkCount: Int? = nil
    ) -> Data {
        let manifestJson = manifestId.map(jsonQuote) ?? "null"
        let chunkIndexJson = chunkIndex.map(String.init) ?? "null"
        let chunkCountJson = chunkCount.map(String.init) ?? "null"
        let json = "[\(version),\(jsonQuote(purpose)),\(jsonQuote(namespace)),\(jsonQuote(tier.rawValue)),\(jsonQuote(recordId)),\(revision),\(schemaVersion),\(jsonQuote(keyId)),\(manifestJson),\(chunkIndexJson),\(chunkCountJson)]"
        return Data(json.utf8)
    }

    public static func authenticatedData(_ identity: EnvelopeIdentity) -> Data {
        recordAad(
            version: identity.version,
            purpose: identity.purpose.rawValue,
            namespace: identity.namespace,
            tier: identity.tier,
            recordId: identity.id,
            revision: identity.revision,
            schemaVersion: identity.schemaVersion,
            keyId: identity.keyId,
            manifestId: identity.manifestId,
            chunkIndex: identity.chunkIndex,
            chunkCount: identity.chunkCount
        )
    }

    public static func outerSyncAad(
        baseAadString: String,
        uid: String,
        operationId: String,
        deviceId: String,
        generation: Int64,
        baseRevision: Int64?,
        targetRevision: Int64,
        tombstone: Bool
    ) -> Data {
        let baseRevJson = baseRevision.map(String.init) ?? "null"
        let tombstoneJson = tombstone ? "true" : "false"
        let json = "[\(jsonQuote(baseAadString)),\(jsonQuote(uid)),\(jsonQuote(operationId)),\(jsonQuote(deviceId)),\(generation),\(baseRevJson),\(targetRevision),\(tombstoneJson)]"
        return Data(json.utf8)
    }

    public static func outerSyncAad(
        baseAadString: String,
        uid: String,
        operationId: String,
        deviceId: String,
        generation: Int64,
        baseRevision: String?,
        targetRevision: String,
        tombstone: Bool
    ) -> Data {
        let baseRevJson = baseRevision.map(jsonQuote) ?? "null"
        let tombstoneJson = tombstone ? "true" : "false"
        let json = "[\(jsonQuote(baseAadString)),\(jsonQuote(uid)),\(jsonQuote(operationId)),\(jsonQuote(deviceId)),\(generation),\(baseRevJson),\(jsonQuote(targetRevision)),\(tombstoneJson)]"
        return Data(json.utf8)
    }

    public static func jsonQuote(_ value: String) -> String {
        var result = "\""
        result.reserveCapacity(value.utf8.count + 2)
        for scalar in value.unicodeScalars {
            switch scalar.value {
            case 0x22: // "
                result.append("\\\"")
            case 0x5C: // \
                result.append("\\\\")
            case 0x08:
                result.append("\\b")
            case 0x0C:
                result.append("\\f")
            case 0x0A:
                result.append("\\n")
            case 0x0D:
                result.append("\\r")
            case 0x09:
                result.append("\\t")
            case 0x00...0x1F:
                result.append(String(format: "\\u%04x", scalar.value))
            default:
                result.unicodeScalars.append(scalar)
            }
        }
        result.append("\"")
        return result
    }
}
