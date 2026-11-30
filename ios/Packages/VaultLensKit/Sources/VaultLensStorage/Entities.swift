import Foundation
import VaultLensContracts

public enum VaultStorageError: Error, LocalizedError, Equatable, Sendable {
    case sqliteError(code: Int32, message: String)
    case invalidInput(String)
    case notFound(String)
    case policyDenied(String)
    case staleOperation(String)
    case conflict(String)
    case quotaExceeded(String)
    case storageFull(String)
    case storageUnavailable(String)
    case corruptData(String)

    public var safeErrorCode: SafeErrorCode {
        switch self {
        case .invalidInput:
            return .invalidInput
        case .notFound:
            return .invalidInput
        case .policyDenied:
            return .policyDenied
        case .staleOperation:
            return .staleOperation
        case .conflict:
            return .conflict
        case .quotaExceeded:
            return .quota
        case .storageFull:
            return .storageFull
        case .storageUnavailable:
            return .storageUnavailable
        case .corruptData, .sqliteError:
            return .internalError
        }
    }

    public var safeError: SafeError {
        SafeError.of(safeErrorCode)
    }

    public var errorDescription: String? {
        switch self {
        case .sqliteError(let code, let message):
            return "SQLite error (\(code)): \(message)"
        case .invalidInput(let msg),
             .notFound(let msg),
             .policyDenied(let msg),
             .staleOperation(let msg),
             .conflict(let msg),
             .quotaExceeded(let msg),
             .storageFull(let msg),
             .storageUnavailable(let msg),
             .corruptData(let msg):
            return msg
        }
    }
}

public struct NormalRecordEntity: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let profileId: String
    public let revision: Int64
    public let kind: RecordKind
    public let title: String
    public let markdownBody: String
    public let tags: [String]
    public let storageTier: StorageTier
    public let egressPolicy: EgressPolicy
    public let syncPolicy: SyncPolicy
    public let policyVersion: Int64
    public let state: RecordState
    public let origin: RecordOrigin
    public let contentHash: String?
    public let attachmentBlobHash: String?
    public let attachmentMimeType: String?
    public let attachmentFileName: String?
    public let datasetColumnsJson: String?
    public let datasetRowCount: Int?
    public let createdAt: String
    public let updatedAt: String

    public init(
        id: String,
        profileId: String,
        revision: Int64 = 1,
        kind: RecordKind = .note,
        title: String,
        markdownBody: String,
        tags: [String] = [],
        storageTier: StorageTier = .normal,
        egressPolicy: EgressPolicy = .never,
        syncPolicy: SyncPolicy = .never,
        policyVersion: Int64 = 1,
        state: RecordState = .active,
        origin: RecordOrigin = .captured,
        contentHash: String? = nil,
        attachmentBlobHash: String? = nil,
        attachmentMimeType: String? = nil,
        attachmentFileName: String? = nil,
        datasetColumnsJson: String? = nil,
        datasetRowCount: Int? = nil,
        createdAt: String = formatUtcInstant(),
        updatedAt: String = formatUtcInstant()
    ) {
        self.id = id
        self.profileId = profileId
        self.revision = revision
        self.kind = kind
        self.title = title
        self.markdownBody = markdownBody
        self.tags = tags
        self.storageTier = storageTier
        self.egressPolicy = egressPolicy
        self.syncPolicy = syncPolicy
        self.policyVersion = policyVersion
        self.state = state
        self.origin = origin
        self.contentHash = contentHash
        self.attachmentBlobHash = attachmentBlobHash
        self.attachmentMimeType = attachmentMimeType
        self.attachmentFileName = attachmentFileName
        self.datasetColumnsJson = datasetColumnsJson
        self.datasetRowCount = datasetRowCount
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    public var recordPolicy: RecordPolicy {
        (try? RecordPolicy(
            storage: storageTier,
            egress: egressPolicy,
            sync: syncPolicy,
            version: max(1, policyVersion)
        )) ?? RecordPolicy.defaultLocalOnly(tier: storageTier, version: max(1, policyVersion))
    }
}

/// Sealed Vault persistence entity.
/// Strictly contains ZERO plaintext title, tags, preview, or body fields on disk.
public struct VaultSealedRecordEntity: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let profileId: String
    public let revision: Int64
    public let kind: RecordKind
    public let keyId: String
    public let ivBase64Url: String
    public let ciphertextBase64Url: String
    public let policyVersion: Int64
    public let state: RecordState
    public let createdAt: String
    public let updatedAt: String

    public init(
        id: String,
        profileId: String,
        revision: Int64 = 1,
        kind: RecordKind = .note,
        keyId: String,
        ivBase64Url: String,
        ciphertextBase64Url: String,
        policyVersion: Int64 = 1,
        state: RecordState = .active,
        createdAt: String = formatUtcInstant(),
        updatedAt: String = formatUtcInstant()
    ) {
        self.id = id
        self.profileId = profileId
        self.revision = revision
        self.kind = kind
        self.keyId = keyId
        self.ivBase64Url = ivBase64Url
        self.ciphertextBase64Url = ciphertextBase64Url
        self.policyVersion = policyVersion
        self.state = state
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

/// Decrypted payload encoded inside `VaultSealedRecordEntity.ciphertextBase64Url`.
/// Lives exclusively in RAM while `VaultSession` is unlocked.
public struct VaultUnlockedPayload: Codable, Sendable, Equatable, Hashable {
    public let title: String
    public let secretOrBody: String
    public let tags: [String]
    public let origin: RecordOrigin
    public let contentHash: String?
    public let attachmentBlobHash: String?
    public let attachmentMimeType: String?
    public let attachmentFileName: String?
    public let vaultAttachmentChunkCount: Int?
    public let datasetColumnsJson: String?
    public let datasetRowCount: Int?

    public var body: String {
        secretOrBody
    }

    public init(
        title: String,
        secretOrBody: String,
        tags: [String] = [],
        origin: RecordOrigin = .captured,
        contentHash: String? = nil,
        attachmentBlobHash: String? = nil,
        attachmentMimeType: String? = nil,
        attachmentFileName: String? = nil,
        vaultAttachmentChunkCount: Int? = nil,
        datasetColumnsJson: String? = nil,
        datasetRowCount: Int? = nil
    ) {
        self.title = title
        self.secretOrBody = secretOrBody
        self.tags = tags
        self.origin = origin
        self.contentHash = contentHash
        self.attachmentBlobHash = attachmentBlobHash
        self.attachmentMimeType = attachmentMimeType
        self.attachmentFileName = attachmentFileName
        self.vaultAttachmentChunkCount = vaultAttachmentChunkCount
        self.datasetColumnsJson = datasetColumnsJson
        self.datasetRowCount = datasetRowCount
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.title = try container.decode(String.self, forKey: .title)
        self.secretOrBody = try container.decode(String.self, forKey: .secretOrBody)
        self.tags = try container.decodeIfPresent([String].self, forKey: .tags) ?? []
        self.origin = try container.decodeIfPresent(RecordOrigin.self, forKey: .origin) ?? .captured
        self.contentHash = try container.decodeIfPresent(String.self, forKey: .contentHash)
        self.attachmentBlobHash = try container.decodeIfPresent(String.self, forKey: .attachmentBlobHash)
        self.attachmentMimeType = try container.decodeIfPresent(String.self, forKey: .attachmentMimeType)
        self.attachmentFileName = try container.decodeIfPresent(String.self, forKey: .attachmentFileName)
        self.vaultAttachmentChunkCount = try container.decodeIfPresent(Int.self, forKey: .vaultAttachmentChunkCount)
        self.datasetColumnsJson = try container.decodeIfPresent(String.self, forKey: .datasetColumnsJson)
        self.datasetRowCount = try container.decodeIfPresent(Int.self, forKey: .datasetRowCount)
    }

    private enum CodingKeys: String, CodingKey {
        case title
        case secretOrBody
        case tags
        case origin
        case contentHash
        case attachmentBlobHash
        case attachmentMimeType
        case attachmentFileName
        case vaultAttachmentChunkCount
        case datasetColumnsJson
        case datasetRowCount
    }
}

/// In-memory representation of an unlocked Vault record. Never persisted in plaintext to SQLite.
public struct VaultUnlockedItem: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let profileId: String
    public let revision: Int64
    public let kind: RecordKind
    public let title: String
    public let secretOrBody: String
    public let tags: [String]
    public let createdAt: String
    public let updatedAt: String

    public init(
        id: String,
        profileId: String,
        revision: Int64 = 1,
        kind: RecordKind = .note,
        title: String,
        secretOrBody: String,
        tags: [String] = [],
        createdAt: String = formatUtcInstant(),
        updatedAt: String = formatUtcInstant()
    ) {
        self.id = id
        self.profileId = profileId
        self.revision = revision
        self.kind = kind
        self.title = title
        self.secretOrBody = secretOrBody
        self.tags = tags
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }

    public init(sealed: VaultSealedRecordEntity, payload: VaultUnlockedPayload) {
        self.init(
            id: sealed.id,
            profileId: sealed.profileId,
            revision: sealed.revision,
            kind: sealed.kind,
            title: payload.title,
            secretOrBody: payload.secretOrBody,
            tags: payload.tags,
            createdAt: sealed.createdAt,
            updatedAt: sealed.updatedAt
        )
    }
}

/// Persistent metadata for NORMAL (non-Vault) chat threads.
public struct ChatThreadEntity: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String { chatId }

    public let profileId: String
    public let chatId: String
    public let title: String
    public let selectedModeId: String
    public let createdAt: String
    public let updatedAt: String

    public init(
        profileId: String,
        chatId: String,
        title: String,
        selectedModeId: String = "AUTO",
        createdAt: String = formatUtcInstant(),
        updatedAt: String = formatUtcInstant()
    ) {
        self.profileId = profileId
        self.chatId = chatId
        self.title = title
        self.selectedModeId = selectedModeId
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

/// Persistent conversation turn for NORMAL (non-Vault) chat threads.
public struct ChatTurnEntity: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String { turnId }

    public let profileId: String
    public let turnId: String
    public let chatId: String
    public let sequenceIndex: Int
    public let isUser: Bool
    public let markdownBody: String
    public let observedSource: ObservedInferenceSource
    public let durationLabel: String?
    public let requestedModeLabel: String?
    public let routeFallbackReason: String?
    public let attachedImageLabel: String?
    public let citationsJson: String?
    public let createdAt: String

    public init(
        profileId: String,
        turnId: String,
        chatId: String,
        sequenceIndex: Int,
        isUser: Bool,
        markdownBody: String,
        observedSource: ObservedInferenceSource = .unknown,
        durationLabel: String? = nil,
        requestedModeLabel: String? = nil,
        routeFallbackReason: String? = nil,
        attachedImageLabel: String? = nil,
        citationsJson: String? = nil,
        createdAt: String = formatUtcInstant()
    ) {
        self.profileId = profileId
        self.turnId = turnId
        self.chatId = chatId
        self.sequenceIndex = sequenceIndex
        self.isUser = isUser
        self.markdownBody = markdownBody
        self.observedSource = observedSource
        self.durationLabel = durationLabel
        self.requestedModeLabel = requestedModeLabel
        self.routeFallbackReason = routeFallbackReason
        self.attachedImageLabel = attachedImageLabel
        self.citationsJson = citationsJson
        self.createdAt = createdAt
    }
}

public struct PersistedChatCitation: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String { handle }

    public let handle: String
    public let label: String
    public let isStaleOrRestricted: Bool

    public init(handle: String, label: String, isStaleOrRestricted: Bool = false) {
        self.handle = handle
        self.label = label
        self.isStaleOrRestricted = isStaleOrRestricted
    }
}

public enum ChatCitationCodec {
    public static func encode(_ citations: [PersistedChatCitation]) -> String {
        guard !citations.isEmpty else { return "[]" }
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        guard let data = try? encoder.encode(citations),
              let json = String(data: data, encoding: .utf8) else {
            return "[]"
        }
        return json
    }

    public static func decode(_ rawJson: String?) -> [PersistedChatCitation] {
        guard let trimmed = rawJson?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty,
              trimmed != "[]",
              let data = trimmed.data(using: .utf8) else {
            return []
        }
        return (try? JSONDecoder().decode([PersistedChatCitation].self, from: data)) ?? []
    }
}

/// Pending encrypted sync operation queued locally before Firestore commit.
public struct SyncOutboxEntity: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String { operationId }

    public let operationId: String
    public let profileId: String
    public let uid: String
    public let recordId: String
    public let tier: StorageTier
    public let targetRevision: Int64
    public let baseRevision: Int64?
    public let tombstone: Bool
    public let canonicalJson: String
    public let digestHex: String
    public let createdAt: String
    public let attemptCount: Int

    public init(
        operationId: String,
        profileId: String,
        uid: String,
        recordId: String,
        tier: StorageTier,
        targetRevision: Int64,
        baseRevision: Int64? = nil,
        tombstone: Bool = false,
        canonicalJson: String,
        digestHex: String,
        createdAt: String = formatUtcInstant(),
        attemptCount: Int = 0
    ) {
        self.operationId = operationId
        self.profileId = profileId
        self.uid = uid
        self.recordId = recordId
        self.tier = tier
        self.targetRevision = targetRevision
        self.baseRevision = baseRevision
        self.tombstone = tombstone
        self.canonicalJson = canonicalJson
        self.digestHex = digestHex
        self.createdAt = createdAt
        self.attemptCount = attemptCount
    }
}

public enum RetrievalScope: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case localRead = "LOCAL_READ"
    case cloudEligible = "CLOUD_ELIGIBLE"
}

public struct RetrievedEvidenceSnippet: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String { recordId }

    public let recordId: String
    public let title: String
    public let kind: RecordKind
    public let snippet: String
    public let score: Double
    public let egressPolicy: EgressPolicy
    public let contentHash: String?
    public let attachmentBlobHash: String?
    public let attachmentMimeType: String?
    public let storageTier: StorageTier
    public let revision: Int64
    public let policyVersion: Int64

    public init(
        recordId: String,
        title: String,
        kind: RecordKind,
        snippet: String,
        score: Double,
        egressPolicy: EgressPolicy,
        contentHash: String? = nil,
        attachmentBlobHash: String? = nil,
        attachmentMimeType: String? = nil,
        storageTier: StorageTier = .normal,
        revision: Int64 = 1,
        policyVersion: Int64 = 1
    ) {
        self.recordId = recordId
        self.title = title
        self.kind = kind
        self.snippet = snippet
        self.score = score
        self.egressPolicy = egressPolicy
        self.contentHash = contentHash
        self.attachmentBlobHash = attachmentBlobHash
        self.attachmentMimeType = attachmentMimeType
        self.storageTier = storageTier
        self.revision = revision
        self.policyVersion = policyVersion
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.recordId = try container.decode(String.self, forKey: .recordId)
        self.title = try container.decode(String.self, forKey: .title)
        self.kind = try container.decode(RecordKind.self, forKey: .kind)
        self.snippet = try container.decode(String.self, forKey: .snippet)
        self.score = try container.decode(Double.self, forKey: .score)
        self.egressPolicy = try container.decode(EgressPolicy.self, forKey: .egressPolicy)
        self.contentHash = try container.decodeIfPresent(String.self, forKey: .contentHash)
        self.attachmentBlobHash = try container.decodeIfPresent(String.self, forKey: .attachmentBlobHash)
        self.attachmentMimeType = try container.decodeIfPresent(String.self, forKey: .attachmentMimeType)
        self.storageTier = try container.decodeIfPresent(StorageTier.self, forKey: .storageTier) ?? .normal
        self.revision = try container.decodeIfPresent(Int64.self, forKey: .revision) ?? 1
        self.policyVersion = try container.decodeIfPresent(Int64.self, forKey: .policyVersion) ?? 1
    }

    private enum CodingKeys: String, CodingKey {
        case recordId
        case title
        case kind
        case snippet
        case score
        case egressPolicy
        case contentHash
        case attachmentBlobHash
        case attachmentMimeType
        case storageTier
        case revision
        case policyVersion
    }
}
