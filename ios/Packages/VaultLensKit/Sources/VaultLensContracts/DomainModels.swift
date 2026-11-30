import Foundation

public enum VaultLensContractError: Error, LocalizedError, Equatable, Sendable {
    case validationFailed(String)

    public var errorDescription: String? {
        switch self {
        case .validationFailed(let message):
            return message
        }
    }
}

public enum RecordKind: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case note = "note"
    case fact = "fact"
    case contact = "contact"
    case event = "event"
    case task = "task"
    case receipt = "receipt"
    case project = "project"
    case document = "document"
    case dataset = "dataset"
    case chat = "chat"
    case secret = "secret"
}

public enum RecordState: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case active = "active"
    case superseded = "superseded"
    case deleted = "deleted"
}

public enum RecordOrigin: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case captured = "captured"
    case derived = "derived"
}

public enum StorageTier: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case normal = "NORMAL"
    case vault = "VAULT"
}

public enum EgressPolicy: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case never = "NEVER"
    case ciphertextOnly = "CIPHERTEXT_ONLY"
    case approvedCloud = "APPROVED_CLOUD"
}

public enum SyncPolicy: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case never = "NEVER"
    case ciphertextOptIn = "CIPHERTEXT_OPT_IN"
}

public struct RecordPolicy: Codable, Sendable, Equatable, Hashable {
    public let storage: StorageTier
    public let egress: EgressPolicy
    public let sync: SyncPolicy
    public let version: Int64

    public init(
        storage: StorageTier,
        egress: EgressPolicy,
        sync: SyncPolicy,
        version: Int64 = 1
    ) throws {
        guard version >= 1 else {
            throw VaultLensContractError.validationFailed("Policy version must be >= 1")
        }
        if storage == .vault && egress == .approvedCloud {
            throw VaultLensContractError.validationFailed("VAULT storage cannot use APPROVED_CLOUD egress")
        }
        if egress == .never && sync != .never {
            throw VaultLensContractError.validationFailed("NEVER egress requires NEVER sync")
        }
        self.storage = storage
        self.egress = egress
        self.sync = sync
        self.version = version
    }

    public static func defaultLocalOnly(tier: StorageTier = .normal, version: Int64 = 1) -> RecordPolicy {
        // Guaranteed valid combination
        try! RecordPolicy(storage: tier, egress: .never, sync: .never, version: version)
    }
}

public struct DateOnly: Codable, Sendable, Equatable, Hashable {
    public let date: String
    public let zone: String

    public init(date: String, zone: String) throws {
        guard Self.isValidIsoDate(date) else {
            throw VaultLensContractError.validationFailed("Invalid ISO calendar date: \(date)")
        }
        guard !zone.isEmpty && zone.count <= 128 && TimeZone(identifier: zone) != nil else {
            throw VaultLensContractError.validationFailed("Unknown IANA time zone: \(zone)")
        }
        self.date = date
        self.zone = zone
    }

    public static func isValidIsoDate(_ value: String) -> Bool {
        let parts = value.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3,
              parts[0].count == 4,
              parts[1].count == 2,
              parts[2].count == 2,
              let year = Int(parts[0]),
              let month = Int(parts[1]),
              let day = Int(parts[2]),
              (1...12).contains(month),
              (1...31).contains(day) else {
            return false
        }
        var comps = DateComponents()
        comps.calendar = Calendar(identifier: .gregorian)
        comps.timeZone = TimeZone(secondsFromGMT: 0)
        comps.year = year
        comps.month = month
        comps.day = day
        return comps.isValidDate
    }
}

public struct Utf16Offsets: Codable, Sendable, Equatable, Hashable {
    public let start: Int64
    public let end: Int64

    public init(start: Int64, end: Int64) throws {
        guard start >= 0 else {
            throw VaultLensContractError.validationFailed("Offset start must be >= 0")
        }
        guard start < end else {
            throw VaultLensContractError.validationFailed("Offset range must satisfy start < end")
        }
        self.start = start
        self.end = end
    }

    public func isValid(for text: String) -> Bool {
        let utf16 = Array(text.utf16)
        guard end <= Int64(utf16.count) else { return false }
        let s = Int(start)
        let e = Int(end)
        return !Self.splitsSurrogatePair(utf16, at: s) && !Self.splitsSurrogatePair(utf16, at: e)
    }

    private static func splitsSurrogatePair(_ units: [UInt16], at index: Int) -> Bool {
        guard index > 0 && index < units.count else { return false }
        let prev = units[index - 1]
        let curr = units[index]
        return (0xD800...0xDBFF).contains(prev) && (0xDC00...0xDFFF).contains(curr)
    }
}

public struct EffectiveWindow: Codable, Sendable, Equatable, Hashable {
    public let from: String
    public let to: String?

    public init(from: String, to: String? = nil) throws {
        let fromDate = try parseUtcInstant(from)
        if let to {
            let toDate = try parseUtcInstant(to)
            guard fromDate < toDate else {
                throw VaultLensContractError.validationFailed("Effective window must satisfy from < to")
            }
        }
        self.from = from
        self.to = to
    }
}

public struct SourceRef: Codable, Sendable, Equatable, Hashable {
    public let id: String
    public let profileId: String
    public let revision: Int64
    public let policyVersion: Int64
    public let extractionVersion: Int64?
    public let chunkVersion: Int64?
    public let contentHash: String?
    public let page: Int?
    public let offsets: Utf16Offsets?

    public init(
        id: String,
        profileId: String,
        revision: Int64,
        policyVersion: Int64,
        extractionVersion: Int64? = nil,
        chunkVersion: Int64? = nil,
        contentHash: String? = nil,
        page: Int? = nil,
        offsets: Utf16Offsets? = nil
    ) throws {
        _ = try requireCanonicalUuid(id, fieldName: "id")
        _ = try requireCanonicalUuid(profileId, fieldName: "profileId")
        guard revision >= 1 else {
            throw VaultLensContractError.validationFailed("revision must be >= 1")
        }
        guard policyVersion >= 1 else {
            throw VaultLensContractError.validationFailed("policyVersion must be >= 1")
        }
        if let extractionVersion, extractionVersion < 1 {
            throw VaultLensContractError.validationFailed("extractionVersion must be >= 1")
        }
        if let chunkVersion, chunkVersion < 1 {
            throw VaultLensContractError.validationFailed("chunkVersion must be >= 1")
        }
        if let contentHash, !isLowerHexSha256(contentHash) {
            throw VaultLensContractError.validationFailed("Invalid SHA-256 hex hash")
        }
        if let page, !(1...100_000).contains(page) {
            throw VaultLensContractError.validationFailed("page must be in 1..100000")
        }
        self.id = id
        self.profileId = profileId
        self.revision = revision
        self.policyVersion = policyVersion
        self.extractionVersion = extractionVersion
        self.chunkVersion = chunkVersion
        self.contentHash = contentHash
        self.page = page
        self.offsets = offsets
    }
}

public struct RecordMetadata: Codable, Sendable, Equatable, Hashable {
    public static let maxLineageEntries = 128

    public let schemaVersion: Int
    public let id: String
    public let profileId: String
    public let revision: Int64
    public let kind: RecordKind
    public let policy: RecordPolicy
    public let createdAt: String
    public let updatedAt: String
    public let state: RecordState
    public let effective: EffectiveWindow?
    public let lineage: [SourceRef]
    public let origin: RecordOrigin

    public init(
        schemaVersion: Int = 1,
        id: String,
        profileId: String,
        revision: Int64,
        kind: RecordKind,
        policy: RecordPolicy,
        createdAt: String,
        updatedAt: String,
        state: RecordState = .active,
        effective: EffectiveWindow? = nil,
        lineage: [SourceRef] = [],
        origin: RecordOrigin = .captured
    ) throws {
        guard schemaVersion == 1 else {
            throw VaultLensContractError.validationFailed("Unsupported schemaVersion: \(schemaVersion)")
        }
        _ = try requireCanonicalUuid(id, fieldName: "id")
        _ = try requireCanonicalUuid(profileId, fieldName: "profileId")
        guard revision >= 1 else {
            throw VaultLensContractError.validationFailed("revision must be >= 1")
        }
        let createdDate = try parseUtcInstant(createdAt)
        let updatedDate = try parseUtcInstant(updatedAt)
        guard createdDate <= updatedDate else {
            throw VaultLensContractError.validationFailed("createdAt must be <= updatedAt")
        }
        guard lineage.count <= Self.maxLineageEntries else {
            throw VaultLensContractError.validationFailed("lineage exceeds \(Self.maxLineageEntries) entries")
        }
        if kind == .secret {
            guard policy.storage == .vault && policy.egress != .approvedCloud && policy.sync == .never else {
                throw VaultLensContractError.validationFailed("Invalid secret policy")
            }
        }
        if origin == .derived && lineage.isEmpty {
            throw VaultLensContractError.validationFailed("Derived records require non-empty lineage")
        }
        if lineage.contains(where: { $0.profileId != profileId || $0.id == id }) {
            throw VaultLensContractError.validationFailed("Invalid source scope in lineage")
        }
        self.schemaVersion = schemaVersion
        self.id = id
        self.profileId = profileId
        self.revision = revision
        self.kind = kind
        self.policy = policy
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.state = state
        self.effective = effective
        self.lineage = lineage
        self.origin = origin
    }
}

public func requireCanonicalUuid(_ value: String, fieldName: String = "id") throws -> String {
    guard value.count == 36, let parsed = UUID(uuidString: value),
          parsed.uuidString.caseInsensitiveCompare(value) == .orderedSame else {
        throw VaultLensContractError.validationFailed("Invalid UUID for \(fieldName): \(value)")
    }
    return value.lowercased()
}

public func isLowerHexSha256(_ value: String) -> Bool {
    guard value.count == 64 else { return false }
    for scalar in value.unicodeScalars {
        let v = scalar.value
        let isDigit = v >= 0x30 && v <= 0x39
        let isLowerHex = v >= 0x61 && v <= 0x66
        if !isDigit && !isLowerHex { return false }
    }
    return true
}

public func parseUtcInstant(_ value: String) throws -> Date {
    guard value.hasSuffix("Z") else {
        throw VaultLensContractError.validationFailed("Instant must be UTC ISO-8601 ending in Z: \(value)")
    }
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = fractional.date(from: value) {
        return d
    }
    let standard = ISO8601DateFormatter()
    standard.formatOptions = [.withInternetDateTime]
    if let d = standard.date(from: value) {
        return d
    }
    throw VaultLensContractError.validationFailed("Invalid UTC instant: \(value)")
}

public func formatUtcInstant(_ date: Date = Date()) -> String {
    let formatter = ISO8601DateFormatter()
    formatter.timeZone = TimeZone(secondsFromGMT: 0)
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.string(from: date)
}
