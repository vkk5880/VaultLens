import Foundation
import VaultLensContracts

/// Thread-safe monotonic policy epoch and active profile tracker.
/// Bumps `currentEpoch` whenever privacy posture tightens or the active profile switches,
/// invalidating any stale in-flight permits or operations.
public final class PolicyEpochStore: @unchecked Sendable {
    public static let defaultProfileId = "00000000-0000-4000-8000-000000000001"
    public static let epochKey = "com.vaultlens.policy.currentEpoch"
    public static let activeProfileIdKey = "com.vaultlens.policy.activeProfileId"

    private let lock = NSLock()
    private let userDefaults: UserDefaults?
    private let persistedEpochKey: String
    private let persistedProfileIdKey: String
    private var _currentEpoch: Int64
    private var _activeProfileId: String

    public init(
        initialEpoch: Int64 = 1,
        activeProfileId: String = PolicyEpochStore.defaultProfileId,
        userDefaults: UserDefaults? = nil,
        epochKey: String = PolicyEpochStore.epochKey,
        activeProfileIdKey: String = PolicyEpochStore.activeProfileIdKey
    ) {
        self.userDefaults = userDefaults
        self.persistedEpochKey = epochKey
        self.persistedProfileIdKey = activeProfileIdKey

        let baselineEpoch = max(1, initialEpoch)
        if let defaults = userDefaults,
           let storedNumber = defaults.object(forKey: epochKey) as? NSNumber {
            self._currentEpoch = max(baselineEpoch, storedNumber.int64Value)
        } else {
            self._currentEpoch = baselineEpoch
        }

        let candidateProfile = userDefaults?.string(forKey: activeProfileIdKey) ?? activeProfileId
        self._activeProfileId = (try? requireCanonicalUuid(candidateProfile, fieldName: "profileId"))
            ?? Self.defaultProfileId
    }

    public var currentEpoch: Int64 {
        lock.withLock { _currentEpoch }
    }

    public var activeProfileId: String {
        lock.withLock { _activeProfileId }
    }

    /// Atomically returns a consistent `(epoch, profileId)` snapshot.
    public func snapshot() -> (epoch: Int64, profileId: String) {
        lock.withLock { (_currentEpoch, _activeProfileId) }
    }

    /// Monotonically increments `currentEpoch` and returns the new epoch.
    @discardableResult
    public func bumpEpoch() -> Int64 {
        lock.withLock {
            _currentEpoch += 1
            userDefaults?.set(NSNumber(value: _currentEpoch), forKey: persistedEpochKey)
            return _currentEpoch
        }
    }

    /// Validates `profileId` as a canonical UUID, updates `activeProfileId`, bumps `currentEpoch`,
    /// and returns the new epoch.
    @discardableResult
    public func switchProfile(_ profileId: String) throws -> Int64 {
        let canonical = try requireCanonicalUuid(profileId, fieldName: "profileId")
        return lock.withLock {
            _activeProfileId = canonical
            _currentEpoch += 1
            userDefaults?.set(canonical, forKey: persistedProfileIdKey)
            userDefaults?.set(NSNumber(value: _currentEpoch), forKey: persistedEpochKey)
            return _currentEpoch
        }
    }

    /// Builds an `OperationContext` bound to the current atomic `(activeProfileId, currentEpoch)`.
    public func makeOperationContext(
        operationId: String = UUID().uuidString.lowercased(),
        purpose: OperationPurpose,
        configVersion: Int64 = 1,
        capabilityVersion: Int64 = 1,
        deadlineElapsedMs: Int64? = nil
    ) throws -> OperationContext {
        let state = snapshot()
        return try OperationContext(
            operationId: operationId,
            profileId: state.profileId,
            policyEpoch: state.epoch,
            configVersion: configVersion,
            capabilityVersion: capabilityVersion,
            purpose: purpose,
            deadlineElapsedMs: deadlineElapsedMs
        )
    }
}
