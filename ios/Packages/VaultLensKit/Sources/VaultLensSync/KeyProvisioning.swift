import Foundation
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy

/// Descriptor of a Normal-tier sync key stored locally or in Firestore (`/users/{uid}/keys/{keyId}`).
public struct RemoteSyncKeyDescriptor: Codable, Sendable, Equatable, Hashable {
    public let version: Int
    public let namespace: String
    public let keyId: String
    public let tier: StorageTier
    public let writerDeviceId: String?
    public let envelope: KeyEnvelope?

    public init(
        version: Int = 1,
        namespace: String,
        keyId: String,
        tier: StorageTier = .normal,
        writerDeviceId: String? = nil,
        envelope: KeyEnvelope? = nil
    ) throws {
        guard version == 1 else {
            throw SafeError.of(.invalidInput, message: "Unsupported RemoteSyncKeyDescriptor version")
        }
        let canonicalNs = try requireCanonicalUuid(namespace, fieldName: "namespace")
        let canonicalKeyId = try requireCanonicalUuid(keyId, fieldName: "keyId")
        let canonicalDevice: String?
        if let writerDeviceId, !writerDeviceId.isEmpty {
            canonicalDevice = try requireCanonicalUuid(writerDeviceId, fieldName: "writerDeviceId")
        } else {
            canonicalDevice = nil
        }
        if let envelope {
            try envelope.validate()
            guard envelope.namespace == canonicalNs && envelope.keyId == canonicalKeyId else {
                throw SafeError.of(.policyDenied, message: "RemoteSyncKeyDescriptor envelope identity mismatch")
            }
        }
        self.version = version
        self.namespace = canonicalNs
        self.keyId = canonicalKeyId
        self.tier = tier
        self.writerDeviceId = canonicalDevice
        self.envelope = envelope
    }
}

public enum KeyProvisioningDecision: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case create = "CREATE"
    case sameKey = "SAME_KEY"
    case recoveryRequired = "RECOVERY_REQUIRED"
    case namespaceMismatch = "NAMESPACE_MISMATCH"
}

public enum KeyProvisioningOutcome: Sendable, Equatable {
    case ready(key: UnlockedNormalSyncKey, decision: KeyProvisioningDecision)
    case recoveryRequired(remote: RemoteSyncKeyDescriptor)
    case namespaceMismatch(localNamespace: String, remoteNamespace: String)
}

/// Deterministic Normal-tier sync key provisioning and remote envelope unlock coordinator.
///
/// Security invariants:
/// - Never overwrites an existing remote `keyId` or merges mismatched namespaces or storage tiers.
/// - Never derives a DEK from Firebase UID or OAuth tokens; wraps a random 256-bit DEK inside `KeyEnvelope` v1.
/// - Imported/recovered foreign keys default to `.readOnlyRecovery` until explicitly promoted to `.writer`.
public enum KeyProvisioning {
    public static func decideProvisioning(
        local: RemoteSyncKeyDescriptor?,
        remote: RemoteSyncKeyDescriptor?
    ) -> KeyProvisioningDecision {
        guard let remote else {
            return .create
        }
        guard remote.version == 1 else {
            return .namespaceMismatch
        }
        guard let local else {
            return .recoveryRequired
        }
        guard local.version == 1,
              local.tier == remote.tier,
              local.namespace == remote.namespace else {
            return .namespaceMismatch
        }
        return local.keyId == remote.keyId ? .sameKey : .recoveryRequired
    }

    public static func verifyRecoveryIdentity(
        envelope: KeyEnvelope,
        expectedNamespace: String,
        expectedKeyId: String
    ) -> Bool {
        guard envelope.version == 1,
              let ns = try? requireCanonicalUuid(expectedNamespace, fieldName: "namespace"),
              let kid = try? requireCanonicalUuid(expectedKeyId, fieldName: "keyId") else {
            return false
        }
        return envelope.namespace == ns && envelope.keyId == kid
    }

    /// Provisions a fresh Normal-tier `KeyEnvelope` + 256-bit random DEK wrapped under `passphrase`
    /// (or a cryptographically random 32-byte Base64URL secret when `passphrase` is `nil`)
    /// and persists it in `keyStore`.
    @discardableResult
    public static func provisionFreshNormalKey(
        passphrase: String? = nil,
        uid: String,
        profileId: String = PolicyEpochStore.defaultProfileId,
        namespace: String? = nil,
        keyId: String = UUID().uuidString.lowercased(),
        keyStore: NormalKeyStore,
        iterations: Int = KeyDerivation.defaultIterations
    ) throws -> UnlockedNormalSyncKey {
        let cleanUid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        guard AccountScope.isValidUid(cleanUid) else {
            throw SafeError.of(.invalidInput, message: "Invalid UID for key provisioning")
        }
        let canonicalProfile = try requireCanonicalUuid(profileId, fieldName: "profileId")
        let resolvedNamespace: String
        if let namespace {
            resolvedNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
        } else {
            resolvedNamespace = try AccountScope.deriveNamespace(uid: cleanUid, profileId: canonicalProfile)
        }

        let wrappingSecret: String
        if let passphrase {
            guard (1...KeyDerivation.maxPasswordUtf8Bytes).contains(passphrase.utf8.count) else {
                throw SafeError.of(.invalidInput, message: "Sync passphrase UTF-8 byte length must be 1...1024")
            }
            wrappingSecret = passphrase
        } else {
            let randomBytes = try KeyEnvelopeCodec.generateDek()
            wrappingSecret = Base64Url.encode(randomBytes)
        }

        let created: (envelope: KeyEnvelope, dek: Data)
        do {
            created = try KeyEnvelopeCodec.create(
                passphrase: wrappingSecret,
                namespace: resolvedNamespace,
                keyId: keyId,
                iterations: iterations
            )
        } catch let cryptoError as VaultCryptoError {
            throw cryptoError.safeError
        }

        var dek = created.dek
        defer {
            if !dek.isEmpty {
                dek.resetBytes(in: 0..<dek.count)
            }
        }

        return try keyStore.saveKey(
            dek: dek,
            envelope: created.envelope,
            uid: cleanUid,
            profileId: canonicalProfile,
            accessMode: .writer
        )
    }

    /// Unlocks an existing remote or imported `KeyEnvelope` with the user's sync `passphrase`,
    /// verifies canary authentication and expected namespace/keyId, and saves into `keyStore`.
    @discardableResult
    public static func unlockRemoteEnvelope(
        _ envelope: KeyEnvelope,
        passphrase: String,
        uid: String,
        profileId: String = PolicyEpochStore.defaultProfileId,
        expectedNamespace: String? = nil,
        expectedKeyId: String? = nil,
        accessMode: KeyAccessMode = .readOnlyRecovery,
        keyStore: NormalKeyStore
    ) throws -> UnlockedNormalSyncKey {
        let cleanUid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        guard AccountScope.isValidUid(cleanUid) else {
            throw SafeError.of(.invalidInput, message: "Invalid UID for key unlock")
        }
        let canonicalProfile = try requireCanonicalUuid(profileId, fieldName: "profileId")
        let targetNs = try expectedNamespace.map { try requireCanonicalUuid($0, fieldName: "namespace") } ?? envelope.namespace
        let targetKeyId = try expectedKeyId.map { try requireCanonicalUuid($0, fieldName: "keyId") } ?? envelope.keyId

        guard verifyRecoveryIdentity(
            envelope: envelope,
            expectedNamespace: targetNs,
            expectedKeyId: targetKeyId
        ) else {
            throw SafeError.of(.policyDenied, message: "KeyEnvelope namespace or keyId mismatch")
        }

        var rawDek: Data
        do {
            rawDek = try KeyEnvelopeCodec.unlock(envelope: envelope, passphrase: passphrase)
        } catch let cryptoError as VaultCryptoError {
            throw cryptoError.safeError
        }
        defer {
            if !rawDek.isEmpty {
                rawDek.resetBytes(in: 0..<rawDek.count)
            }
        }

        return try keyStore.saveKey(
            dek: rawDek,
            envelope: envelope,
            uid: cleanUid,
            profileId: canonicalProfile,
            accessMode: accessMode
        )
    }

    /// Coordinates local `NormalKeyStore` state with optional remote Firestore `RemoteSyncKeyDescriptor`:
    /// - Reuses local key on `.sameKey` or `.create` when already provisioned for `namespace`.
    /// - Provisions a fresh Normal key ONLY when `remoteDescriptor == nil` and no local key exists.
    /// - Unlocks `remoteDescriptor.envelope` when `passphrase` is supplied on `.recoveryRequired`.
    /// - Fails closed with `.recoveryRequired` or `.namespaceMismatch` otherwise.
    public static func provisionOrUnlock(
        uid: String,
        profileId: String = PolicyEpochStore.defaultProfileId,
        namespace: String? = nil,
        deviceId: String? = nil,
        passphrase: String? = nil,
        keyStore: NormalKeyStore,
        remoteDescriptor: RemoteSyncKeyDescriptor?,
        iterations: Int = KeyDerivation.defaultIterations
    ) throws -> KeyProvisioningOutcome {
        let cleanUid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        guard AccountScope.isValidUid(cleanUid) else {
            throw SafeError.of(.invalidInput, message: "Invalid UID")
        }
        let canonicalProfile = try requireCanonicalUuid(profileId, fieldName: "profileId")
        let expectedNamespace: String
        if let namespace {
            expectedNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
        } else {
            expectedNamespace = try AccountScope.deriveNamespace(uid: cleanUid, profileId: canonicalProfile)
        }

        if let remoteDescriptor, remoteDescriptor.tier != .normal {
            return .namespaceMismatch(
                localNamespace: expectedNamespace,
                remoteNamespace: remoteDescriptor.namespace
            )
        }

        let localUnlocked = try keyStore.loadKey(uid: cleanUid, profileId: canonicalProfile)
        let localDescriptor: RemoteSyncKeyDescriptor?
        if let localUnlocked {
            localDescriptor = try RemoteSyncKeyDescriptor(
                version: 1,
                namespace: localUnlocked.namespace,
                keyId: localUnlocked.keyId,
                tier: .normal,
                writerDeviceId: deviceId,
                envelope: localUnlocked.envelope
            )
        } else {
            localDescriptor = nil
        }

        let decision = decideProvisioning(local: localDescriptor, remote: remoteDescriptor)
        switch decision {
        case .create:
            if let localUnlocked {
                guard localUnlocked.namespace == expectedNamespace else {
                    return .namespaceMismatch(
                        localNamespace: localUnlocked.namespace,
                        remoteNamespace: expectedNamespace
                    )
                }
                return .ready(key: localUnlocked, decision: .create)
            }
            let provisioned = try provisionFreshNormalKey(
                passphrase: passphrase,
                uid: cleanUid,
                profileId: canonicalProfile,
                namespace: expectedNamespace,
                keyStore: keyStore,
                iterations: iterations
            )
            return .ready(key: provisioned, decision: .create)

        case .sameKey:
            if let localUnlocked {
                return .ready(key: localUnlocked, decision: .sameKey)
            }
            guard let remoteDescriptor else {
                throw SafeError.of(.internalError, message: "Missing remote descriptor for SAME_KEY")
            }
            return .recoveryRequired(remote: remoteDescriptor)

        case .recoveryRequired:
            guard let remoteDescriptor else {
                throw SafeError.of(.internalError, message: "Missing remote descriptor for RECOVERY_REQUIRED")
            }
            if let remoteEnvelope = remoteDescriptor.envelope, let passphrase, !passphrase.isEmpty {
                let unlocked = try unlockRemoteEnvelope(
                    remoteEnvelope,
                    passphrase: passphrase,
                    uid: cleanUid,
                    profileId: canonicalProfile,
                    expectedNamespace: remoteDescriptor.namespace,
                    expectedKeyId: remoteDescriptor.keyId,
                    accessMode: .readOnlyRecovery,
                    keyStore: keyStore
                )
                return .ready(key: unlocked, decision: .recoveryRequired)
            }
            return .recoveryRequired(remote: remoteDescriptor)

        case .namespaceMismatch:
            return .namespaceMismatch(
                localNamespace: localDescriptor?.namespace ?? expectedNamespace,
                remoteNamespace: remoteDescriptor?.namespace ?? ""
            )
        }
    }
}
