import CryptoKit
import Foundation
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage

extension SafeError {
    /// Creates a `SafeError` carrying its canonical retryability while documenting diagnostic context at the call site.
    public static func of(_ code: SafeErrorCode, message _: String) -> SafeError {
        SafeError.of(code)
    }
}

/// Verified non-anonymous Google identity eligible for ciphertext Cloud Sync.
public struct SignedInAccount: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String { uid }

    public let uid: String
    public let email: String?
    public let displayName: String?
    public let photoUrl: String?
    public let providerId: String

    public init(
        uid: String,
        email: String? = nil,
        displayName: String? = nil,
        photoUrl: String? = nil,
        providerId: String = AccountScope.googleProviderId
    ) {
        self.uid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanEmail = email?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.email = (cleanEmail?.isEmpty == false) ? cleanEmail : nil
        let cleanName = displayName?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.displayName = (cleanName?.isEmpty == false) ? cleanName : nil
        let cleanPhoto = photoUrl?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.photoUrl = (cleanPhoto?.isEmpty == false) ? cleanPhoto : nil
        self.providerId = providerId.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public var isEligibleGoogleAccount: Bool {
        AccountScope.isValidUid(uid) && providerId == AccountScope.googleProviderId
    }

    public var accountLabel: String {
        if let email, !email.isEmpty {
            return email
        }
        if let displayName, !displayName.isEmpty {
            return displayName
        }
        return uid
    }
}

/// Snapshot of generation-fenced sync identity, namespace, persistent device ID, and explicit sync opt-in state.
public struct AccountScopeState: Codable, Sendable, Equatable, Hashable {
    public let profileId: String
    public let account: SignedInAccount?
    public let namespace: String?
    public let deviceId: String
    public let accountGeneration: Int64
    public let policyEpoch: Int64
    public let normalSyncOptIn: Bool

    public init(
        profileId: String,
        account: SignedInAccount? = nil,
        namespace: String? = nil,
        deviceId: String,
        accountGeneration: Int64 = 0,
        policyEpoch: Int64 = 1,
        normalSyncOptIn: Bool = false
    ) {
        self.profileId = profileId
        self.account = account
        self.namespace = namespace
        self.deviceId = deviceId
        self.accountGeneration = accountGeneration
        self.policyEpoch = policyEpoch
        self.normalSyncOptIn = normalSyncOptIn
    }

    public var uid: String? {
        account?.uid
    }

    public var providerId: String? {
        account?.providerId
    }

    public var isSignedIn: Bool {
        guard let account else { return false }
        return account.isEligibleGoogleAccount
    }

    public var accountLabel: String? {
        account?.accountLabel
    }
}

/// Derives deterministic per-(uid, profileId) sync namespaces, manages persistent canonical `deviceId`,
/// validates non-anonymous Google account eligibility, and fences account/opt-in transitions.
///
/// Sign-in NEVER auto-enables sync uploads: `normalSyncOptIn` defaults to `false` on sign-in
/// and resets to `false` on sign-out or account switch.
public final class AccountScope: @unchecked Sendable {
    public static let googleProviderId = "google.com"
    public static let deviceIdSettingKey = "sync:device_id"

    public let database: VaultLensDatabase
    public let epochStore: PolicyEpochStore

    private let lock = NSLock()
    private let onClearSyncKeys: (@Sendable () -> Void)?
    private var cachedState: AccountScopeState?

    public init(
        database: VaultLensDatabase,
        epochStore: PolicyEpochStore,
        onClearSyncKeys: (@Sendable () -> Void)? = nil
    ) {
        self.database = database
        self.epochStore = epochStore
        self.onClearSyncKeys = onClearSyncKeys
    }

    // MARK: - Deterministic Namespace, Device ID & Eligibility Helpers

    public static func isValidUid(_ uid: String) -> Bool {
        guard !uid.isEmpty && uid.utf8.count <= 128 else {
            return false
        }
        for scalar in uid.unicodeScalars {
            let v = scalar.value
            let isUpper = v >= 0x41 && v <= 0x5A
            let isLower = v >= 0x61 && v <= 0x7A
            let isDigit = v >= 0x30 && v <= 0x39
            let isHyphen = v == 0x2D
            let isUnderscore = v == 0x5F
            if !(isUpper || isLower || isDigit || isHyphen || isUnderscore) {
                return false
            }
        }
        return true
    }

    public static func validateEligibleAccount(
        _ account: SignedInAccount,
        isAnonymous: Bool = false
    ) throws {
        if isAnonymous {
            throw SafeError.of(.policyDenied, message: "Anonymous accounts are ineligible for Cloud Sync")
        }
        guard account.providerId == googleProviderId else {
            throw SafeError.of(.policyDenied, message: "Cloud Sync requires google.com authentication provider")
        }
        guard isValidUid(account.uid) else {
            throw SafeError.of(.invalidInput, message: "Invalid Firebase UID format")
        }
    }

    /// Derives a deterministic, canonical lowercase RFC-4122 v4-formatted UUID namespace
    /// from `(uid, profileId)` so the same user profile resolves to a stable namespace across restarts
    /// while isolating distinct UIDs and profiles.
    public static func deriveNamespace(uid: String, profileId: String) throws -> String {
        let cleanUid = uid.trimmingCharacters(in: .whitespacesAndNewlines)
        guard isValidUid(cleanUid) else {
            throw SafeError.of(.invalidInput, message: "UID must match ^[A-Za-z0-9_-]{1,128}$")
        }
        let canonicalProfileId: String
        do {
            canonicalProfileId = try requireCanonicalUuid(profileId, fieldName: "profileId")
        } catch {
            throw SafeError.of(.invalidInput, message: "profileId must be a canonical UUID")
        }

        let material = Data("VaultLens:sync-namespace:v1:\(cleanUid):\(canonicalProfileId)".utf8)
        var bytes = Array(SHA256.hash(data: material).prefix(16))
        // Set RFC-4122 version 4 nibble and variant 10xx bits for cross-platform UUID validator compatibility.
        bytes[6] = (bytes[6] & 0x0F) | 0x40
        bytes[8] = (bytes[8] & 0x3F) | 0x80

        return String(
            format: "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
            bytes[0], bytes[1], bytes[2], bytes[3],
            bytes[4], bytes[5],
            bytes[6], bytes[7],
            bytes[8], bytes[9],
            bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
        )
    }

    /// Returns the persistent canonical UUIDv4 `deviceId` stored in `VaultLensDatabase` `app_settings`,
    /// generating and persisting one on first access.
    public func getOrCreateDeviceId() throws -> String {
        try lock.withLock {
            try getOrCreateDeviceIdLocked()
        }
    }

    public func namespace(for account: SignedInAccount, profileId: String? = nil) throws -> String {
        try Self.validateEligibleAccount(account)
        let resolvedProfile = profileId ?? epochStore.activeProfileId
        return try Self.deriveNamespace(uid: account.uid, profileId: resolvedProfile)
    }

    // MARK: - Persisted State & Lifecycle Transitions

    public func loadPersistedState(profileId: String? = nil) throws -> AccountScopeState {
        try lock.withLock {
            try loadPersistedStateLocked(profileId: profileId)
        }
    }

    public func currentState() throws -> AccountScopeState {
        try lock.withLock {
            let activeProfile = epochStore.activeProfileId
            if let cached = cachedState, cached.profileId == activeProfile {
                return cached
            }
            return try loadPersistedStateLocked(profileId: activeProfile)
        }
    }

    @discardableResult
    public func onAuthenticated(
        _ account: SignedInAccount,
        isAnonymous: Bool = false
    ) throws -> AccountScopeState {
        try Self.validateEligibleAccount(account, isAnonymous: isAnonymous)

        return try lock.withLock {
            let prev = try loadPersistedStateLocked(profileId: epochStore.activeProfileId)
            let profileId = prev.profileId
            let switchedUid = prev.uid != nil && prev.uid != account.uid

            if switchedUid, let previousUid = prev.uid {
                try clearOldAccountArtifactsLocked(profileId: profileId, uid: previousUid)
                onClearSyncKeys?()
            }

            let nextEpoch = epochStore.bumpEpoch()
            let nextGeneration = max(0, prev.accountGeneration) + 1
            let resolvedEmail = account.email ?? (prev.uid == account.uid ? prev.account?.email : nil)
            let resolvedName = account.displayName ?? (prev.uid == account.uid ? prev.account?.displayName : nil)
            let resolvedPhoto = account.photoUrl ?? (prev.uid == account.uid ? prev.account?.photoUrl : nil)

            let mergedAccount = SignedInAccount(
                uid: account.uid,
                email: resolvedEmail,
                displayName: resolvedName,
                photoUrl: resolvedPhoto,
                providerId: Self.googleProviderId
            )
            let derivedNamespace = try Self.deriveNamespace(uid: mergedAccount.uid, profileId: profileId)

            let nextState = AccountScopeState(
                profileId: profileId,
                account: mergedAccount,
                namespace: derivedNamespace,
                deviceId: prev.deviceId,
                accountGeneration: nextGeneration,
                policyEpoch: nextEpoch,
                normalSyncOptIn: false
            )
            try persistStateLocked(nextState)
            cachedState = nextState
            return nextState
        }
    }

    @discardableResult
    public func refreshIdentityMetadata(_ account: SignedInAccount) throws -> AccountScopeState {
        try Self.validateEligibleAccount(account)
        return try lock.withLock {
            let prev = try loadPersistedStateLocked(profileId: epochStore.activeProfileId)
            guard prev.isSignedIn, prev.uid == account.uid else {
                return prev
            }
            let updatedAccount = SignedInAccount(
                uid: account.uid,
                email: account.email ?? prev.account?.email,
                displayName: account.displayName ?? prev.account?.displayName,
                photoUrl: account.photoUrl ?? prev.account?.photoUrl,
                providerId: Self.googleProviderId
            )
            if updatedAccount == prev.account {
                return prev
            }
            let nextState = AccountScopeState(
                profileId: prev.profileId,
                account: updatedAccount,
                namespace: prev.namespace,
                deviceId: prev.deviceId,
                accountGeneration: prev.accountGeneration,
                policyEpoch: epochStore.currentEpoch,
                normalSyncOptIn: prev.normalSyncOptIn
            )
            try persistStateLocked(nextState)
            cachedState = nextState
            return nextState
        }
    }

    @discardableResult
    public func setNormalSyncOptIn(_ enabled: Bool) throws -> AccountScopeState {
        try lock.withLock {
            let prev = try loadPersistedStateLocked(profileId: epochStore.activeProfileId)
            if enabled && !prev.isSignedIn {
                throw SafeError.of(.policyDenied, message: "Cannot enable Cloud Sync without a signed-in Google account")
            }
            let nextGeneration: Int64
            if prev.normalSyncOptIn != enabled && prev.accountGeneration == 0 {
                nextGeneration = 1
            } else {
                nextGeneration = prev.accountGeneration
            }
            let nextState = AccountScopeState(
                profileId: prev.profileId,
                account: prev.account,
                namespace: prev.namespace,
                deviceId: prev.deviceId,
                accountGeneration: nextGeneration,
                policyEpoch: epochStore.currentEpoch,
                normalSyncOptIn: enabled
            )
            try persistStateLocked(nextState)
            cachedState = nextState
            return nextState
        }
    }

    @discardableResult
    public func signOut() throws -> AccountScopeState {
        try lock.withLock {
            let prev = try loadPersistedStateLocked(profileId: epochStore.activeProfileId)
            if let oldUid = prev.uid {
                try clearOldAccountArtifactsLocked(profileId: prev.profileId, uid: oldUid)
            }
            onClearSyncKeys?()

            let nextEpoch = epochStore.bumpEpoch()
            let nextState = AccountScopeState(
                profileId: prev.profileId,
                account: nil,
                namespace: nil,
                deviceId: prev.deviceId,
                accountGeneration: max(0, prev.accountGeneration) + 1,
                policyEpoch: nextEpoch,
                normalSyncOptIn: false
            )
            try persistStateLocked(nextState)
            cachedState = nextState
            return nextState
        }
    }

    // MARK: - Private Storage Helpers

    private func getOrCreateDeviceIdLocked() throws -> String {
        if let existing = try database.getSetting(key: Self.deviceIdSettingKey),
           let canonical = try? requireCanonicalUuid(existing, fieldName: "deviceId") {
            return canonical
        }
        let generated = UUID().uuidString.lowercased()
        try database.setSetting(key: Self.deviceIdSettingKey, value: generated)
        return generated
    }

    private func loadPersistedStateLocked(profileId: String?) throws -> AccountScopeState {
        let snapshot = epochStore.snapshot()
        let rawProfile = profileId ?? snapshot.profileId
        let canonicalProfile = (try? requireCanonicalUuid(rawProfile, fieldName: "profileId")) ?? snapshot.profileId
        let deviceId = try getOrCreateDeviceIdLocked()

        let persistedUid = try database.getSetting(key: Self.uidKey(canonicalProfile))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let persistedProvider = try database.getSetting(key: Self.providerKey(canonicalProfile))?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let persistedEmail = try database.getSetting(key: Self.emailKey(canonicalProfile))
        let persistedName = try database.getSetting(key: Self.displayNameKey(canonicalProfile))
        let persistedPhoto = try database.getSetting(key: Self.photoUrlKey(canonicalProfile))
        let persistedGen = try database.getSetting(key: Self.generationKey(canonicalProfile))
            .flatMap { Int64($0) } ?? 0
        let persistedOptIn = (try database.getSetting(key: Self.normalOptInKey(canonicalProfile))) == "true"

        let currentGen = cachedState?.profileId == canonicalProfile ? (cachedState?.accountGeneration ?? 0) : 0
        let resolvedGen = max(currentGen, persistedGen)

        if let uid = persistedUid,
           !uid.isEmpty,
           persistedProvider == Self.googleProviderId,
           Self.isValidUid(uid) {
            let account = SignedInAccount(
                uid: uid,
                email: persistedEmail,
                displayName: persistedName,
                photoUrl: persistedPhoto,
                providerId: Self.googleProviderId
            )
            let namespace = try Self.deriveNamespace(uid: uid, profileId: canonicalProfile)
            let restored = AccountScopeState(
                profileId: canonicalProfile,
                account: account,
                namespace: namespace,
                deviceId: deviceId,
                accountGeneration: max(1, resolvedGen),
                policyEpoch: snapshot.epoch,
                normalSyncOptIn: persistedOptIn
            )
            cachedState = restored
            return restored
        }

        let signedOut = AccountScopeState(
            profileId: canonicalProfile,
            account: nil,
            namespace: nil,
            deviceId: deviceId,
            accountGeneration: resolvedGen,
            policyEpoch: snapshot.epoch,
            normalSyncOptIn: false
        )
        cachedState = signedOut
        return signedOut
    }

    private func persistStateLocked(_ state: AccountScopeState) throws {
        try database.inTransaction {
            if let account = state.account {
                try database.setSetting(key: Self.uidKey(state.profileId), value: account.uid)
                try database.setSetting(key: Self.providerKey(state.profileId), value: account.providerId)
                if let email = account.email {
                    try database.setSetting(key: Self.emailKey(state.profileId), value: email)
                } else {
                    try database.deleteSetting(key: Self.emailKey(state.profileId))
                }
                if let displayName = account.displayName {
                    try database.setSetting(key: Self.displayNameKey(state.profileId), value: displayName)
                } else {
                    try database.deleteSetting(key: Self.displayNameKey(state.profileId))
                }
                if let photoUrl = account.photoUrl {
                    try database.setSetting(key: Self.photoUrlKey(state.profileId), value: photoUrl)
                } else {
                    try database.deleteSetting(key: Self.photoUrlKey(state.profileId))
                }
            } else {
                try database.deleteSetting(key: Self.uidKey(state.profileId))
                try database.deleteSetting(key: Self.providerKey(state.profileId))
                try database.deleteSetting(key: Self.emailKey(state.profileId))
                try database.deleteSetting(key: Self.displayNameKey(state.profileId))
                try database.deleteSetting(key: Self.photoUrlKey(state.profileId))
            }
            try database.setSetting(
                key: Self.generationKey(state.profileId),
                value: String(state.accountGeneration)
            )
            try database.setSetting(
                key: Self.normalOptInKey(state.profileId),
                value: state.normalSyncOptIn ? "true" : "false"
            )
        }
    }

    private func clearOldAccountArtifactsLocked(profileId: String, uid: String) throws {
        let pending = try database.listPendingOutbox(profileId: profileId, uid: uid, limit: 1_000)
        try database.inTransaction {
            for item in pending {
                try database.removeOutbox(operationId: item.operationId)
            }
        }
    }

    private static func uidKey(_ profileId: String) -> String {
        "sync:account_uid:\(profileId)"
    }

    private static func providerKey(_ profileId: String) -> String {
        "sync:account_provider:\(profileId)"
    }

    private static func emailKey(_ profileId: String) -> String {
        "sync:account_email:\(profileId)"
    }

    private static func displayNameKey(_ profileId: String) -> String {
        "sync:account_display_name:\(profileId)"
    }

    private static func photoUrlKey(_ profileId: String) -> String {
        "sync:account_photo_url:\(profileId)"
    }

    private static func generationKey(_ profileId: String) -> String {
        "sync:account_generation:\(profileId)"
    }

    private static func normalOptInKey(_ profileId: String) -> String {
        "sync:normal_opt_in:\(profileId)"
    }
}

public typealias AccountScopeManager = AccountScope
