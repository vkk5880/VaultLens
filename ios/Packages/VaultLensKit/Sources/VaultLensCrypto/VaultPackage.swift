import Foundation
import VaultLensContracts

public struct VaultAttachmentRef: Codable, Sendable, Equatable, Hashable {
    public let id: String
    public let sourceId: String
    public let revision: Int64
    public let mime: String
    public let checksumSha256: String
    public let bytes: Int64
    public let chunkCount: Int

    public init(
        id: String,
        sourceId: String,
        revision: Int64,
        mime: String,
        checksumSha256: String,
        bytes: Int64,
        chunkCount: Int
    ) throws {
        let canonicalId: String
        let canonicalSourceId: String
        do {
            canonicalId = try requireCanonicalUuid(id, fieldName: "id")
            canonicalSourceId = try requireCanonicalUuid(sourceId, fieldName: "sourceId")
        } catch {
            throw VaultCryptoError.invalidInput("VaultAttachmentRef requires canonical UUIDs")
        }
        guard revision >= 1 else {
            throw VaultCryptoError.invalidInput("VaultAttachmentRef revision must be >= 1")
        }
        let trimmedMime = mime.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedMime.isEmpty && mime.count <= 128 else {
            throw VaultCryptoError.invalidInput("VaultAttachmentRef mime length invalid")
        }
        guard isLowerHexSha256(checksumSha256) else {
            throw VaultCryptoError.invalidInput("VaultAttachmentRef checksumSha256 must be 64-char lowercase hex")
        }
        guard bytes >= 0 else {
            throw VaultCryptoError.invalidInput("VaultAttachmentRef bytes must be >= 0")
        }
        guard (1...64).contains(chunkCount) else {
            throw VaultCryptoError.invalidInput("VaultAttachmentRef chunkCount must be in 1...64")
        }

        self.id = canonicalId
        self.sourceId = canonicalSourceId
        self.revision = revision
        self.mime = mime
        self.checksumSha256 = checksumSha256
        self.bytes = bytes
        self.chunkCount = chunkCount
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            id: try container.decode(String.self, forKey: .id),
            sourceId: try container.decode(String.self, forKey: .sourceId),
            revision: try container.decode(Int64.self, forKey: .revision),
            mime: try container.decode(String.self, forKey: .mime),
            checksumSha256: try container.decode(String.self, forKey: .checksumSha256),
            bytes: try container.decode(Int64.self, forKey: .bytes),
            chunkCount: try container.decode(Int.self, forKey: .chunkCount)
        )
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case sourceId
        case revision
        case mime
        case checksumSha256
        case bytes
        case chunkCount
    }
}

public struct VaultPackageEntry: Codable, Sendable, Equatable, Hashable {
    public static let maxTitleChars = 256
    public static let maxTags = 32
    public static let maxTagChars = 64
    public static let maxTextChars = 131_072

    public let metadata: RecordMetadata
    public let title: String
    public let tags: [String]
    public let capturedAt: String
    public let mime: String?
    public let hash: String?
    public let text: String
    public let attachmentIds: [String]

    public init(
        metadata: RecordMetadata,
        title: String,
        tags: [String] = [],
        capturedAt: String,
        mime: String? = nil,
        hash: String? = nil,
        text: String,
        attachmentIds: [String] = []
    ) throws {
        guard title.count <= Self.maxTitleChars else {
            throw VaultCryptoError.invalidInput("VaultPackageEntry title exceeds \(Self.maxTitleChars) chars")
        }
        guard tags.count <= Self.maxTags && tags.allSatisfy({ $0.count <= Self.maxTagChars }) else {
            throw VaultCryptoError.invalidInput("VaultPackageEntry tags exceed bounds")
        }
        do {
            _ = try parseUtcInstant(capturedAt)
        } catch {
            throw VaultCryptoError.invalidInput("VaultPackageEntry capturedAt must be UTC ISO-8601 instant")
        }
        guard text.count <= Self.maxTextChars else {
            throw VaultCryptoError.invalidInput("VaultPackageEntry text exceeds \(Self.maxTextChars) chars")
        }
        if let hash, !isLowerHexSha256(hash) {
            throw VaultCryptoError.invalidInput("VaultPackageEntry hash must be 64-char lowercase hex")
        }
        if metadata.kind == .secret {
            guard metadata.lineage.isEmpty &&
                    metadata.origin == .captured &&
                    mime == nil &&
                    hash == nil &&
                    attachmentIds.isEmpty else {
                throw VaultCryptoError.invalidInput("Secret VaultPackageEntry violates secret invariants")
            }
        }

        self.metadata = metadata
        self.title = title
        self.tags = tags
        self.capturedAt = capturedAt
        self.mime = mime
        self.hash = hash
        self.text = text
        self.attachmentIds = attachmentIds
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            metadata: try container.decode(RecordMetadata.self, forKey: .metadata),
            title: try container.decode(String.self, forKey: .title),
            tags: try container.decodeIfPresent([String].self, forKey: .tags) ?? [],
            capturedAt: try container.decode(String.self, forKey: .capturedAt),
            mime: try container.decodeIfPresent(String.self, forKey: .mime),
            hash: try container.decodeIfPresent(String.self, forKey: .hash),
            text: try container.decode(String.self, forKey: .text),
            attachmentIds: try container.decodeIfPresent([String].self, forKey: .attachmentIds) ?? []
        )
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(metadata, forKey: .metadata)
        try container.encode(title, forKey: .title)
        try container.encode(tags, forKey: .tags)
        try container.encode(capturedAt, forKey: .capturedAt)
        if let mime {
            try container.encode(mime, forKey: .mime)
        } else {
            try container.encodeNil(forKey: .mime)
        }
        if let hash {
            try container.encode(hash, forKey: .hash)
        } else {
            try container.encodeNil(forKey: .hash)
        }
        try container.encode(text, forKey: .text)
        try container.encode(attachmentIds, forKey: .attachmentIds)
    }

    private enum CodingKeys: String, CodingKey {
        case metadata
        case title
        case tags
        case capturedAt
        case mime
        case hash
        case text
        case attachmentIds
    }
}

public struct DeferredCloudIntent: Codable, Sendable, Equatable, Hashable {
    public let tier: StorageTier
    public let selectedTurnIds: [String]

    public init(tier: StorageTier = .vault, selectedTurnIds: [String]) throws {
        guard tier == .vault else {
            throw VaultCryptoError.invalidInput("DeferredCloudIntent tier must be VAULT")
        }
        self.tier = tier
        self.selectedTurnIds = selectedTurnIds
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            tier: try container.decode(StorageTier.self, forKey: .tier),
            selectedTurnIds: try container.decode([String].self, forKey: .selectedTurnIds)
        )
    }

    private enum CodingKeys: String, CodingKey {
        case tier
        case selectedTurnIds
    }
}

public struct VaultPackage: Codable, Sendable, Equatable, Hashable {
    public static let maxHistoryEntries = 256
    public static let maxAttachments = 10

    public let version: Int
    public let value: VaultPackageEntry
    public let history: [VaultPackageEntry]
    public let attachments: [VaultAttachmentRef]
    public let deferredCloudIntent: DeferredCloudIntent?

    public init(
        version: Int = 1,
        value: VaultPackageEntry,
        history: [VaultPackageEntry] = [],
        attachments: [VaultAttachmentRef] = [],
        deferredCloudIntent: DeferredCloudIntent? = nil
    ) throws {
        guard version == 1 else {
            throw VaultCryptoError.invalidInput("Unsupported VaultPackage version: \(version)")
        }
        let m = value.metadata
        guard m.policy.storage == .vault &&
                m.policy.egress != .approvedCloud &&
                m.state == .active else {
            throw VaultCryptoError.policyDenied("VaultPackage value must be an active VAULT-tier record")
        }
        guard history.count <= Self.maxHistoryEntries else {
            throw VaultCryptoError.invalidInput("VaultPackage history exceeds \(Self.maxHistoryEntries) entries")
        }
        guard attachments.count <= Self.maxAttachments else {
            throw VaultCryptoError.invalidInput("VaultPackage attachments exceed \(Self.maxAttachments)")
        }
        guard history.allSatisfy({
            $0.metadata.id == m.id &&
                $0.metadata.profileId == m.profileId &&
                $0.metadata.revision < m.revision &&
                $0.metadata.kind == m.kind
        }) else {
            throw VaultCryptoError.invalidInput("Invalid history entry in VaultPackage")
        }
        let uniqueRevisions = Set(history.map { $0.metadata.revision })
        guard uniqueRevisions.count == history.count else {
            throw VaultCryptoError.invalidInput("Duplicate revision in VaultPackage history")
        }
        let uniqueAttachmentIds = Set(attachments.map(\.id))
        guard uniqueAttachmentIds.count == attachments.count else {
            throw VaultCryptoError.invalidInput("Duplicate attachment id in VaultPackage")
        }
        let uniqueSourceIds = Set(attachments.map(\.sourceId))
        guard uniqueSourceIds.count == attachments.count else {
            throw VaultCryptoError.invalidInput("Duplicate attachment sourceId in VaultPackage")
        }
        guard attachments.allSatisfy({ $0.revision <= m.revision }) else {
            throw VaultCryptoError.invalidInput("Attachment revision exceeds VaultPackage revision")
        }

        switch m.kind {
        case .document, .dataset:
            let allEntries = [value] + history
            let hasAll = allEntries.allSatisfy { entry in
                entry.attachmentIds.allSatisfy { uniqueSourceIds.contains($0) }
            }
            guard hasAll else {
                throw VaultCryptoError.invalidInput("Missing attachment reference in VaultPackage")
            }
        default:
            guard attachments.isEmpty else {
                throw VaultCryptoError.invalidInput("Unexpected attachments for record kind \(m.kind.rawValue)")
            }
        }

        self.version = version
        self.value = value
        self.history = history
        self.attachments = attachments
        self.deferredCloudIntent = deferredCloudIntent
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            version: try container.decodeIfPresent(Int.self, forKey: .version) ?? 1,
            value: try container.decode(VaultPackageEntry.self, forKey: .value),
            history: try container.decodeIfPresent([VaultPackageEntry].self, forKey: .history) ?? [],
            attachments: try container.decodeIfPresent([VaultAttachmentRef].self, forKey: .attachments) ?? [],
            deferredCloudIntent: try container.decodeIfPresent(DeferredCloudIntent.self, forKey: .deferredCloudIntent)
        )
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(version, forKey: .version)
        try container.encode(value, forKey: .value)
        try container.encode(history, forKey: .history)
        try container.encode(attachments, forKey: .attachments)
        if let deferredCloudIntent {
            try container.encode(deferredCloudIntent, forKey: .deferredCloudIntent)
        } else {
            try container.encodeNil(forKey: .deferredCloudIntent)
        }
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case value
        case history
        case attachments
        case deferredCloudIntent
    }
}

public enum VaultPackageCodec {
    public static let maxVaultBytesPerProfile: Int64 = 128 * 1024 * 1024

    public static func sealPackage(
        _ pkg: VaultPackage,
        session: VaultSession,
        namespace: String? = nil
    ) throws -> Data {
        guard let resolvedNamespace = namespace ?? session.activeNamespace,
              let keyId = session.activeKeyId else {
            throw VaultCryptoError.vaultLocked
        }
        let m = pkg.value.metadata
        let identity = try EnvelopeIdentity(
            version: 1,
            purpose: .record,
            namespace: resolvedNamespace,
            tier: .vault,
            id: m.id,
            revision: m.revision,
            schemaVersion: 1,
            keyId: keyId
        )

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        var plainBytes = try encoder.encode(pkg)
        defer {
            if !plainBytes.isEmpty {
                plainBytes.resetBytes(in: 0..<plainBytes.count)
            }
        }

        let sealedEnvelope = try session.sealEnvelope(identity: identity, plaintext: plainBytes)
        return Data(sealedEnvelope.toCanonicalJsonString().utf8)
    }

    public static func openPackage(
        id: String,
        revision: Int64,
        sealedBytes: Data,
        session: VaultSession,
        namespace: String? = nil,
        expectedProfileId: String? = nil
    ) throws -> VaultPackage {
        let maxJsonBytes = CiphertextEnvelope.maxCiphertextBase64Chars + 2_048
        guard !sealedBytes.isEmpty && sealedBytes.count <= maxJsonBytes else {
            throw VaultCryptoError.invalidInput("Sealed VaultPackage JSON size out of bounds")
        }
        guard let resolvedNamespace = namespace ?? session.activeNamespace,
              let keyId = session.activeKeyId else {
            throw VaultCryptoError.vaultLocked
        }

        let envelope: CiphertextEnvelope
        do {
            envelope = try JSONDecoder().decode(CiphertextEnvelope.self, from: sealedBytes)
        } catch {
            throw VaultCryptoError.invalidInput("Malformed CiphertextEnvelope JSON")
        }

        let expectedIdentity = try EnvelopeIdentity(
            version: 1,
            purpose: .record,
            namespace: resolvedNamespace,
            tier: .vault,
            id: id,
            revision: revision,
            schemaVersion: 1,
            keyId: keyId
        )

        var plainBytes = try session.openEnvelope(expectedIdentity: expectedIdentity, envelope: envelope)
        defer {
            if !plainBytes.isEmpty {
                plainBytes.resetBytes(in: 0..<plainBytes.count)
            }
        }

        let pkg: VaultPackage
        do {
            pkg = try JSONDecoder().decode(VaultPackage.self, from: plainBytes)
        } catch {
            throw VaultCryptoError.invalidInput("Malformed decrypted VaultPackage JSON")
        }

        let m = pkg.value.metadata
        let canonicalId = try requireCanonicalUuid(id, fieldName: "id")
        guard m.id == canonicalId && m.revision == revision else {
            throw VaultCryptoError.policyDenied("Decrypted VaultPackage identity mismatch")
        }
        if let expectedProfileId {
            let canonicalProfileId = try requireCanonicalUuid(expectedProfileId, fieldName: "profileId")
            guard m.profileId == canonicalProfileId else {
                throw VaultCryptoError.policyDenied("Decrypted VaultPackage profileId mismatch")
            }
        }
        return pkg
    }
}

public struct SerializedVaultEnvelopeItem: Codable, Sendable, Equatable, Hashable {
    public static let maxItemBase64Chars = ((CiphertextEnvelope.maxCiphertextBase64Chars + 2_048) * 4 + 2) / 3 + 16

    public let id: String
    public let revision: Int64
    public let envelopeVersion: Int
    public let ciphertextBase64: String

    public init(
        id: String,
        revision: Int64,
        envelopeVersion: Int = 1,
        ciphertextBase64: String
    ) throws {
        let canonicalId: String
        do {
            canonicalId = try requireCanonicalUuid(id, fieldName: "id")
        } catch {
            throw VaultCryptoError.invalidInput("Invalid UUID in SerializedVaultEnvelopeItem")
        }
        guard revision >= 1 else {
            throw VaultCryptoError.invalidInput("SerializedVaultEnvelopeItem revision must be >= 1")
        }
        guard envelopeVersion == 1 else {
            throw VaultCryptoError.invalidInput("Unsupported envelopeVersion: \(envelopeVersion)")
        }
        let trimmed = ciphertextBase64.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty && ciphertextBase64.utf8.count <= Self.maxItemBase64Chars else {
            throw VaultCryptoError.invalidInput("SerializedVaultEnvelopeItem ciphertextBase64 length out of bounds")
        }

        self.id = canonicalId
        self.revision = revision
        self.envelopeVersion = envelopeVersion
        self.ciphertextBase64 = ciphertextBase64
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            id: try container.decode(String.self, forKey: .id),
            revision: try container.decode(Int64.self, forKey: .revision),
            envelopeVersion: try container.decodeIfPresent(Int.self, forKey: .envelopeVersion) ?? 1,
            ciphertextBase64: try container.decode(String.self, forKey: .ciphertextBase64)
        )
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case revision
        case envelopeVersion
        case ciphertextBase64
    }
}

public struct EncryptedVaultBackupArchive: Codable, Sendable, Equatable, Hashable {
    public static let maxArchiveEnvelopes = 2_000

    public let formatVersion: Int
    public let exportedAt: String
    public let namespace: String
    public let keyEnvelope: KeyEnvelope
    public let envelopes: [SerializedVaultEnvelopeItem]

    public init(
        formatVersion: Int = 1,
        exportedAt: String = formatUtcInstant(),
        namespace: String,
        keyEnvelope: KeyEnvelope,
        envelopes: [SerializedVaultEnvelopeItem]
    ) throws {
        guard formatVersion == 1 else {
            throw VaultCryptoError.invalidInput("Unsupported archive formatVersion: \(formatVersion)")
        }
        do {
            _ = try parseUtcInstant(exportedAt)
        } catch {
            throw VaultCryptoError.invalidInput("Invalid archive exportedAt UTC instant")
        }
        let canonicalNamespace: String
        do {
            canonicalNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
        } catch {
            throw VaultCryptoError.invalidInput("Invalid archive namespace UUID")
        }
        try keyEnvelope.validate()
        guard keyEnvelope.namespace.caseInsensitiveCompare(canonicalNamespace) == .orderedSame else {
            throw VaultCryptoError.invalidInput("Archive namespace does not match keyEnvelope.namespace")
        }
        guard envelopes.count <= Self.maxArchiveEnvelopes else {
            throw VaultCryptoError.invalidInput("Archive exceeds \(Self.maxArchiveEnvelopes) envelopes")
        }
        let uniqueIds = Set(envelopes.map(\.id))
        guard uniqueIds.count == envelopes.count else {
            throw VaultCryptoError.invalidInput("Duplicate record id in EncryptedVaultBackupArchive")
        }

        self.formatVersion = formatVersion
        self.exportedAt = exportedAt
        self.namespace = canonicalNamespace
        self.keyEnvelope = keyEnvelope
        self.envelopes = envelopes
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        try self.init(
            formatVersion: try container.decodeIfPresent(Int.self, forKey: .formatVersion) ?? 1,
            exportedAt: try container.decode(String.self, forKey: .exportedAt),
            namespace: try container.decode(String.self, forKey: .namespace),
            keyEnvelope: try container.decode(KeyEnvelope.self, forKey: .keyEnvelope),
            envelopes: try container.decode([SerializedVaultEnvelopeItem].self, forKey: .envelopes)
        )
    }

    private enum CodingKeys: String, CodingKey {
        case formatVersion
        case exportedAt
        case namespace
        case keyEnvelope
        case envelopes
    }
}

public enum VaultBackupArchiveCodec {
    public static let fileExtension = ".vaultlens.json"
    public static let maxArchiveJsonChars = 64 * 1024 * 1024

    public static func toSerializedItem(
        id: String,
        revision: Int64,
        sealedEnvelopeBytes: Data,
        envelopeVersion: Int = 1
    ) throws -> SerializedVaultEnvelopeItem {
        let maxJsonBytes = CiphertextEnvelope.maxCiphertextBase64Chars + 2_048
        guard !sealedEnvelopeBytes.isEmpty &&
                sealedEnvelopeBytes.count <= maxJsonBytes &&
                envelopeVersion == 1 else {
            throw VaultCryptoError.invalidInput("Invalid sealed envelope bytes for archive item")
        }
        return try SerializedVaultEnvelopeItem(
            id: id,
            revision: revision,
            envelopeVersion: envelopeVersion,
            ciphertextBase64: Base64Url.encode(sealedEnvelopeBytes)
        )
    }

    public static func encodeArchive(_ archive: EncryptedVaultBackupArchive) throws -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let data = try encoder.encode(archive)
        guard let jsonString = String(data: data, encoding: .utf8),
              jsonString.utf8.count <= maxArchiveJsonChars else {
            throw VaultCryptoError.invalidInput("Encoded backup archive exceeds maximum size")
        }
        return jsonString
    }

    public static func encodeArchive(
        namespace: String,
        keyEnvelope: KeyEnvelope,
        envelopes: [SerializedVaultEnvelopeItem],
        exportedAt: String = formatUtcInstant()
    ) throws -> String {
        let archive = try EncryptedVaultBackupArchive(
            formatVersion: 1,
            exportedAt: exportedAt,
            namespace: namespace,
            keyEnvelope: keyEnvelope,
            envelopes: envelopes
        )
        return try encodeArchive(archive)
    }

    public static func encodeArchive(
        entries: [VaultPackageEntry],
        passphrase: String,
        namespace: String = UUID().uuidString.lowercased(),
        exportedAt: String = formatUtcInstant(),
        iterations: Int = KeyDerivation.defaultIterations
    ) throws -> String {
        let packages = try entries.map { try VaultPackage(version: 1, value: $0) }
        return try encodeArchive(
            packages: packages,
            passphrase: passphrase,
            namespace: namespace,
            exportedAt: exportedAt,
            iterations: iterations
        )
    }

    public static func encodeArchive(
        packages: [VaultPackage],
        passphrase: String,
        namespace: String = UUID().uuidString.lowercased(),
        exportedAt: String = formatUtcInstant(),
        iterations: Int = KeyDerivation.defaultIterations
    ) throws -> String {
        guard packages.count <= EncryptedVaultBackupArchive.maxArchiveEnvelopes else {
            throw VaultCryptoError.invalidInput("Too many Vault packages for single backup archive")
        }
        let created = try KeyEnvelopeCodec.create(
            passphrase: passphrase,
            namespace: namespace,
            iterations: iterations
        )
        var dek = created.dek
        defer {
            if !dek.isEmpty {
                dek.resetBytes(in: 0..<dek.count)
            }
        }

        let tempSession = VaultSession()
        try tempSession.unlockWithRawDek(
            dek: dek,
            keyId: created.envelope.keyId,
            namespace: created.envelope.namespace,
            envelope: created.envelope,
            readOnly: false
        )
        defer { tempSession.lock() }

        var serializedItems: [SerializedVaultEnvelopeItem] = []
        serializedItems.reserveCapacity(packages.count)
        for pkg in packages {
            let m = pkg.value.metadata
            let sealedBytes = try VaultPackageCodec.sealPackage(
                pkg,
                session: tempSession,
                namespace: created.envelope.namespace
            )
            let item = try toSerializedItem(
                id: m.id,
                revision: m.revision,
                sealedEnvelopeBytes: sealedBytes
            )
            serializedItems.append(item)
        }

        return try encodeArchive(
            namespace: created.envelope.namespace,
            keyEnvelope: created.envelope,
            envelopes: serializedItems,
            exportedAt: exportedAt
        )
    }

    public static func decodeAndVerifyArchive(
        jsonString: String,
        passphrase: String,
        profileId: String? = nil
    ) throws -> [VaultPackageEntry] {
        try decodeAndVerifyPackages(
            jsonString: jsonString,
            passphrase: passphrase,
            profileId: profileId
        ).map(\.value)
    }

    public static func decodeAndVerifyPackages(
        jsonString: String,
        passphrase: String,
        profileId: String? = nil
    ) throws -> [VaultPackage] {
        let canonicalProfileId: String?
        if let profileId {
            do {
                canonicalProfileId = try requireCanonicalUuid(profileId, fieldName: "profileId")
            } catch {
                throw VaultCryptoError.invalidInput("Invalid target profileId UUID")
            }
        } else {
            canonicalProfileId = nil
        }

        guard jsonString.utf8.count <= maxArchiveJsonChars + 16 else {
            throw VaultCryptoError.invalidInput("Backup archive JSON exceeds maximum length")
        }

        var cleaned = jsonString
        if cleaned.hasPrefix("\u{FEFF}") {
            cleaned.removeFirst()
        }
        cleaned = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty && cleaned.utf8.count <= maxArchiveJsonChars else {
            throw VaultCryptoError.invalidInput("Backup archive JSON is empty or exceeds size limit")
        }
        guard !passphrase.isEmpty else {
            throw VaultCryptoError.policyDenied("Backup archive passphrase must not be empty")
        }

        guard let archiveData = cleaned.data(using: .utf8) else {
            throw VaultCryptoError.invalidInput("Backup archive is not valid UTF-8")
        }

        let archive: EncryptedVaultBackupArchive
        do {
            archive = try JSONDecoder().decode(EncryptedVaultBackupArchive.self, from: archiveData)
        } catch let cryptoError as VaultCryptoError {
            throw cryptoError
        } catch {
            throw VaultCryptoError.invalidInput("Malformed EncryptedVaultBackupArchive JSON")
        }

        // Verify and unlock archive DEK in read-only recovery mode by default.
        let readOnlySession = VaultSession()
        try readOnlySession.unlockReadOnly(envelope: archive.keyEnvelope, passphrase: passphrase)
        defer { readOnlySession.lock() }

        var results: [VaultPackage] = []
        results.reserveCapacity(archive.envelopes.count)

        for item in archive.envelopes {
            var sealedBytes = try decodeSerializedItemBytes(item)
            defer {
                if !sealedBytes.isEmpty {
                    sealedBytes.resetBytes(in: 0..<sealedBytes.count)
                }
            }

            let pkg = try VaultPackageCodec.openPackage(
                id: item.id,
                revision: item.revision,
                sealedBytes: sealedBytes,
                session: readOnlySession,
                namespace: archive.namespace,
                expectedProfileId: nil
            )

            if let canonicalProfileId {
                results.append(try rebindPackage(pkg, targetProfileId: canonicalProfileId))
            } else {
                results.append(pkg)
            }
        }

        return results
    }

    public static func restoreArchiveIntoSession(
        jsonString: String,
        passphrase: String,
        targetProfileId: String,
        session: VaultSession
    ) throws -> [(package: VaultPackage, sealedBytes: Data)] {
        let packages = try decodeAndVerifyPackages(
            jsonString: jsonString,
            passphrase: passphrase,
            profileId: targetProfileId
        )
        return try packages.map { pkg in
            let sealed = try VaultPackageCodec.sealPackage(pkg, session: session)
            return (package: pkg, sealedBytes: sealed)
        }
    }

    public static func rebindPackage(_ pkg: VaultPackage, targetProfileId: String) throws -> VaultPackage {
        let canonicalTarget = try requireCanonicalUuid(targetProfileId, fieldName: "targetProfileId")
        let reboundValue = try rebindEntry(pkg.value, targetProfileId: canonicalTarget)
        let reboundHistory = try pkg.history.map { try rebindEntry($0, targetProfileId: canonicalTarget) }
        return try VaultPackage(
            version: pkg.version,
            value: reboundValue,
            history: reboundHistory,
            attachments: pkg.attachments,
            deferredCloudIntent: pkg.deferredCloudIntent
        )
    }

    private static func rebindEntry(_ entry: VaultPackageEntry, targetProfileId: String) throws -> VaultPackageEntry {
        let m = entry.metadata
        if m.profileId == targetProfileId && m.lineage.allSatisfy({ $0.profileId == targetProfileId }) {
            return entry
        }
        let reboundLineage = try m.lineage.map { ref in
            try SourceRef(
                id: ref.id,
                profileId: targetProfileId,
                revision: ref.revision,
                policyVersion: ref.policyVersion,
                extractionVersion: ref.extractionVersion,
                chunkVersion: ref.chunkVersion,
                contentHash: ref.contentHash,
                page: ref.page,
                offsets: ref.offsets
            )
        }
        let reboundMetadata = try RecordMetadata(
            schemaVersion: m.schemaVersion,
            id: m.id,
            profileId: targetProfileId,
            revision: m.revision,
            kind: m.kind,
            policy: m.policy,
            createdAt: m.createdAt,
            updatedAt: m.updatedAt,
            state: m.state,
            effective: m.effective,
            lineage: reboundLineage,
            origin: m.origin
        )
        return try VaultPackageEntry(
            metadata: reboundMetadata,
            title: entry.title,
            tags: entry.tags,
            capturedAt: entry.capturedAt,
            mime: entry.mime,
            hash: entry.hash,
            text: entry.text,
            attachmentIds: entry.attachmentIds
        )
    }

    private static func decodeSerializedItemBytes(_ item: SerializedVaultEnvelopeItem) throws -> Data {
        let maxJsonBytes = CiphertextEnvelope.maxCiphertextBase64Chars + 2_048
        let encoded = item.ciphertextBase64
        if encoded.contains("+") || encoded.contains("/") || encoded.contains("=") {
            guard let decoded = Data(base64Encoded: encoded, options: []),
                  !decoded.isEmpty,
                  decoded.count <= maxJsonBytes else {
                throw VaultCryptoError.invalidInput("Malformed standard Base64 in SerializedVaultEnvelopeItem")
            }
            return decoded
        }
        return try Base64Url.decode(encoded, minBytes: 1, maxBytes: maxJsonBytes)
    }
}
