import Foundation
import Security
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy
import VaultLensStorage

/// Unlocked Normal-tier sync key material bound to a specific `(profileId, uid, namespace, keyId)`.
public struct UnlockedNormalSyncKey: Sendable, Equatable, Hashable {
    public let profileId: String
    public let uid: String
    public let namespace: String
    public let keyId: String
    public let envelope: KeyEnvelope
    public let dek: Data
    public let accessMode: KeyAccessMode

    public init(
        profileId: String,
        uid: String,
        namespace: String,
        keyId: String,
        envelope: KeyEnvelope,
        dek: Data,
        accessMode: KeyAccessMode = .writer
    ) throws {
        let cleanUid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        guard AccountScope.isValidUid(cleanUid) else {
            throw SafeError.of(.invalidInput, message: "Invalid UID for UnlockedNormalSyncKey")
        }
        guard dek.count == VaultCipher.keyByteCount else {
            throw SafeError.of(.invalidInput, message: "Normal sync DEK must be 32 bytes")
        }
        let canonicalProfile = try requireCanonicalUuid(profileId, fieldName: "profileId")
        let canonicalNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
        let canonicalKeyId = try requireCanonicalUuid(keyId, fieldName: "keyId")
        try envelope.validate()
        guard envelope.namespace == canonicalNamespace && envelope.keyId == canonicalKeyId else {
            throw SafeError.of(.policyDenied, message: "UnlockedNormalSyncKey identity does not match KeyEnvelope")
        }
        try KeyEnvelopeCodec.verifyCanary(envelope: envelope, dek: dek)

        self.profileId = canonicalProfile
        self.uid = cleanUid
        self.namespace = canonicalNamespace
        self.keyId = canonicalKeyId
        self.envelope = envelope
        self.dek = dek
        self.accessMode = accessMode
    }

    public var canEncrypt: Bool {
        accessMode == .writer
    }
}

/// Durable `KeyUsageBudgetStore` backed by `VaultLensDatabase` `app_settings` so the `2^24` AES-GCM
/// invocation cap and read-only recovery posture persist across app restarts.
public final class DatabaseKeyUsageBudgetStore: KeyUsageBudgetStore, @unchecked Sendable {
    public let database: VaultLensDatabase

    public init(database: VaultLensDatabase) {
        self.database = database
    }

    public func loadState(namespace: String, keyId: String) throws -> KeyBudgetState? {
        let key = Self.settingKey(namespace: namespace, keyId: keyId)
        guard let raw = try database.getSetting(key: key),
              let data = raw.data(using: .utf8) else {
            return nil
        }
        return try? JSONDecoder().decode(KeyBudgetState.self, from: data)
    }

    public func saveState(_ state: KeyBudgetState) throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let data = try encoder.encode(state)
        guard let json = String(data: data, encoding: .utf8) else {
            throw SafeError.of(.internalError, message: "Failed to encode KeyBudgetState")
        }
        try database.setSetting(
            key: Self.settingKey(namespace: state.namespace, keyId: state.keyId),
            value: json
        )
    }

    private static func settingKey(namespace: String, keyId: String) -> String {
        "sync:key_budget:\(namespace.lowercased()):\(keyId.lowercased())"
    }
}

/// Stores Normal-tier sync DEK + `KeyEnvelope` in iOS Keychain
/// (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`, `kSecAttrSynchronizable = false`)
/// with automatic in-memory fallback when operating on a `:memory:` `VaultLensDatabase`
/// or in unsigned unit-test environments lacking Keychain entitlements.
public final class NormalKeyStore: @unchecked Sendable {
    public static let defaultKeychainService = "com.vaultlens.ios.sync.normalkeys"

    private struct KeychainPayload: Codable, Sendable, Equatable {
        let version: Int
        let profileId: String
        let uid: String
        let namespace: String
        let keyId: String
        let accessMode: KeyAccessMode
        let dekBase64Url: String
        let envelope: KeyEnvelope
    }

    public let database: VaultLensDatabase?
    public let service: String
    public let isInMemoryMode: Bool
    public let keyUsageBudget: KeyUsageBudget

    private let lock = NSLock()
    private var memoryPayloads: [String: KeychainPayload] = [:]
    private var cachedUnlocked: [String: UnlockedNormalSyncKey] = [:]

    public init(
        database: VaultLensDatabase? = nil,
        service: String = NormalKeyStore.defaultKeychainService,
        forceInMemory: Bool = false
    ) {
        self.database = database
        self.service = service
        let dbIsMemory = database.map { $0.path == ":memory:" || $0.path.contains("mode=memory") } ?? true
        self.isInMemoryMode = forceInMemory || dbIsMemory
        if let database {
            self.keyUsageBudget = KeyUsageBudget(persistence: DatabaseKeyUsageBudgetStore(database: database))
        } else {
            self.keyUsageBudget = KeyUsageBudget()
        }
    }

    @discardableResult
    public func saveKey(
        dek: Data,
        envelope: KeyEnvelope,
        uid: String,
        profileId: String = PolicyEpochStore.defaultProfileId,
        accessMode: KeyAccessMode = .writer
    ) throws -> UnlockedNormalSyncKey {
        let unlocked = try UnlockedNormalSyncKey(
            profileId: profileId,
            uid: uid,
            namespace: envelope.namespace,
            keyId: envelope.keyId,
            envelope: envelope,
            dek: dek,
            accessMode: accessMode
        )

        if accessMode == .readOnlyRecovery {
            try keyUsageBudget.registerImportedRecoveryKey(
                namespace: unlocked.namespace,
                keyId: unlocked.keyId
            )
        } else {
            try keyUsageBudget.registerLocalWriterKey(
                namespace: unlocked.namespace,
                keyId: unlocked.keyId
            )
        }

        let payload = KeychainPayload(
            version: 1,
            profileId: unlocked.profileId,
            uid: unlocked.uid,
            namespace: unlocked.namespace,
            keyId: unlocked.keyId,
            accessMode: accessMode,
            dekBase64Url: Base64Url.encode(dek),
            envelope: envelope
        )
        let accountKey = Self.accountKey(profileId: unlocked.profileId, uid: unlocked.uid)

        try lock.withLock {
            try writePayloadLocked(payload, account: accountKey)
            if let database {
                let envelopeJson = RecoveryTransferCodec.canonicalEnvelopeJson(envelope)
                try database.setSetting(
                    key: Self.envelopeSettingKey(profileId: unlocked.profileId, uid: unlocked.uid),
                    value: envelopeJson
                )
            }
            cachedUnlocked[accountKey] = unlocked
        }

        return unlocked
    }

    public func loadKey(
        uid: String,
        profileId: String = PolicyEpochStore.defaultProfileId
    ) throws -> UnlockedNormalSyncKey? {
        let cleanUid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        guard AccountScope.isValidUid(cleanUid),
              let canonicalProfile = try? requireCanonicalUuid(profileId, fieldName: "profileId") else {
            return nil
        }
        let accountKey = Self.accountKey(profileId: canonicalProfile, uid: cleanUid)

        return try lock.withLock {
            if let cached = cachedUnlocked[accountKey] {
                return cached
            }
            guard let payload = try readPayloadLocked(account: accountKey),
                  payload.version == 1,
                  payload.profileId == canonicalProfile,
                  payload.uid == cleanUid else {
                return nil
            }
            let dekData = try Base64Url.decode(
                payload.dekBase64Url,
                minBytes: VaultCipher.keyByteCount,
                maxBytes: VaultCipher.keyByteCount
            )
            let resolvedMode = keyUsageBudget.state(
                namespace: payload.namespace,
                keyId: payload.keyId
            )?.accessMode ?? payload.accessMode

            let unlocked = try UnlockedNormalSyncKey(
                profileId: canonicalProfile,
                uid: cleanUid,
                namespace: payload.namespace,
                keyId: payload.keyId,
                envelope: payload.envelope,
                dek: dekData,
                accessMode: resolvedMode
            )
            cachedUnlocked[accountKey] = unlocked
            return unlocked
        }
    }

    public func loadEnvelope(
        uid: String,
        profileId: String = PolicyEpochStore.defaultProfileId
    ) throws -> KeyEnvelope? {
        if let unlocked = try loadKey(uid: uid, profileId: profileId) {
            return unlocked.envelope
        }
        let cleanUid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        guard AccountScope.isValidUid(cleanUid),
              let canonicalProfile = try? requireCanonicalUuid(profileId, fieldName: "profileId"),
              let database,
              let rawJson = try database.getSetting(
                  key: Self.envelopeSettingKey(profileId: canonicalProfile, uid: cleanUid)
              ),
              let data = rawJson.data(using: .utf8) else {
            return nil
        }
        return try? JSONDecoder().decode(KeyEnvelope.self, from: data)
    }

    @discardableResult
    public func promoteToWriter(
        uid: String,
        profileId: String = PolicyEpochStore.defaultProfileId,
        startingUsedInvocations: Int64 = 0
    ) throws -> UnlockedNormalSyncKey {
        guard let existing = try loadKey(uid: uid, profileId: profileId) else {
            throw SafeError.of(.invalidInput, message: "No Normal sync key found to promote")
        }
        do {
            try keyUsageBudget.promoteRecoveryKeyToWriter(
                namespace: existing.namespace,
                keyId: existing.keyId,
                startingUsedInvocations: startingUsedInvocations
            )
        } catch let cryptoError as VaultCryptoError {
            throw cryptoError.safeError
        }
        return try saveKey(
            dek: existing.dek,
            envelope: existing.envelope,
            uid: existing.uid,
            profileId: existing.profileId,
            accessMode: .writer
        )
    }

    public func clearInMemoryCache() {
        lock.withLock {
            cachedUnlocked.removeAll()
        }
    }

    public func deleteKey(
        uid: String,
        profileId: String = PolicyEpochStore.defaultProfileId
    ) throws {
        let cleanUid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        guard AccountScope.isValidUid(cleanUid) else { return }
        let canonicalProfile = try requireCanonicalUuid(profileId, fieldName: "profileId")
        let accountKey = Self.accountKey(profileId: canonicalProfile, uid: cleanUid)

        try lock.withLock {
            cachedUnlocked.removeValue(forKey: accountKey)
            memoryPayloads.removeValue(forKey: accountKey)
            if !isInMemoryMode {
                let query: [String: Any] = [
                    kSecClass as String: kSecClassGenericPassword,
                    kSecAttrService as String: service,
                    kSecAttrAccount as String: accountKey,
                    kSecAttrSynchronizable as String: false,
                ]
                let status = SecItemDelete(query as CFDictionary)
                if status != errSecSuccess && status != errSecItemNotFound && status != -34018 {
                    throw SafeError.of(.storageUnavailable, message: "Keychain delete failed (\(status))")
                }
            }
            if let database {
                try database.deleteSetting(key: Self.envelopeSettingKey(profileId: canonicalProfile, uid: cleanUid))
            }
        }
    }

    public func deleteAllKeys() throws {
        try lock.withLock {
            cachedUnlocked.removeAll()
            memoryPayloads.removeAll()
            if !isInMemoryMode {
                let query: [String: Any] = [
                    kSecClass as String: kSecClassGenericPassword,
                    kSecAttrService as String: service,
                    kSecAttrSynchronizable as String: false,
                ]
                let status = SecItemDelete(query as CFDictionary)
                if status != errSecSuccess && status != errSecItemNotFound && status != -34018 {
                    throw SafeError.of(.storageUnavailable, message: "Keychain wipe failed (\(status))")
                }
            }
        }
    }

    // MARK: - Private Keychain & In-Memory Persistence

    private func writePayloadLocked(_ payload: KeychainPayload, account: String) throws {
        if isInMemoryMode {
            memoryPayloads[account] = payload
            return
        }

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        let encoded = try encoder.encode(payload)

        let deleteQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
        ]
        _ = SecItemDelete(deleteQuery as CFDictionary)

        let addQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecAttrSynchronizable as String: false,
            kSecValueData as String: encoded,
        ]
        let status = SecItemAdd(addQuery as CFDictionary, nil)
        if status == -34018 {
            // errSecMissingEntitlement in unsigned test hosts: fall back cleanly to in-memory storage.
            memoryPayloads[account] = payload
            return
        }
        guard status == errSecSuccess else {
            throw SafeError.of(.storageUnavailable, message: "Keychain write failed (\(status))")
        }
    }

    private func readPayloadLocked(account: String) throws -> KeychainPayload? {
        if isInMemoryMode {
            return memoryPayloads[account]
        }
        if let fallback = memoryPayloads[account] {
            return fallback
        }

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecItemNotFound || status == -34018 {
            return memoryPayloads[account]
        }
        guard status == errSecSuccess, let data = result as? Data else {
            throw SafeError.of(.storageUnavailable, message: "Keychain read failed (\(status))")
        }
        return try? JSONDecoder().decode(KeychainPayload.self, from: data)
    }

    private static func accountKey(profileId: String, uid: String) -> String {
        "normal-sync-key.\(profileId).\(uid)"
    }

    private static func envelopeSettingKey(profileId: String, uid: String) -> String {
        "sync:normal_envelope:\(profileId):\(uid)"
    }
}
