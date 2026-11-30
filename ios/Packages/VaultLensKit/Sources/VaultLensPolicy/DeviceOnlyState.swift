import Foundation

/// Thread-safe runtime posture for VaultLens's Device-Only Shield.
/// Defaults cold-boot `isDeviceOnly` to `true` so zero external network egress can occur
/// unless the user explicitly disables Device-Only mode and `emergencyLocalOnly` is off.
public final class DeviceOnlyState: @unchecked Sendable {
    public static let deviceOnlyKey = "com.vaultlens.policy.isDeviceOnly"
    public static let emergencyLocalOnlyKey = "com.vaultlens.policy.emergencyLocalOnly"

    private let lock = NSLock()
    private let userDefaults: UserDefaults?
    private let persistedDeviceOnlyKey: String
    private let persistedEmergencyKey: String
    private var _isDeviceOnly: Bool
    private var _emergencyLocalOnly: Bool

    /// Initializes `DeviceOnlyState`, reading persisted values from `userDefaults` when present
    /// and defaulting cold-boot `isDeviceOnly` to `true`.
    public init(
        userDefaults: UserDefaults? = nil,
        deviceOnlyKey: String = DeviceOnlyState.deviceOnlyKey,
        emergencyLocalOnlyKey: String = DeviceOnlyState.emergencyLocalOnlyKey
    ) {
        self.userDefaults = userDefaults
        self.persistedDeviceOnlyKey = deviceOnlyKey
        self.persistedEmergencyKey = emergencyLocalOnlyKey

        if let defaults = userDefaults, defaults.object(forKey: deviceOnlyKey) != nil {
            self._isDeviceOnly = defaults.bool(forKey: deviceOnlyKey)
        } else {
            self._isDeviceOnly = true
        }

        if let defaults = userDefaults, defaults.object(forKey: emergencyLocalOnlyKey) != nil {
            self._emergencyLocalOnly = defaults.bool(forKey: emergencyLocalOnlyKey)
        } else {
            self._emergencyLocalOnly = false
        }
    }

    /// Initializes `DeviceOnlyState` with an explicit initial posture.
    public init(
        isDeviceOnly: Bool,
        emergencyLocalOnly: Bool = false,
        userDefaults: UserDefaults? = nil,
        deviceOnlyKey: String = DeviceOnlyState.deviceOnlyKey,
        emergencyLocalOnlyKey: String = DeviceOnlyState.emergencyLocalOnlyKey
    ) {
        self.userDefaults = userDefaults
        self.persistedDeviceOnlyKey = deviceOnlyKey
        self.persistedEmergencyKey = emergencyLocalOnlyKey
        self._isDeviceOnly = isDeviceOnly
        self._emergencyLocalOnly = emergencyLocalOnly
        userDefaults?.set(isDeviceOnly, forKey: deviceOnlyKey)
        userDefaults?.set(emergencyLocalOnly, forKey: emergencyLocalOnlyKey)
    }

    public var isDeviceOnly: Bool {
        get {
            lock.withLock { _isDeviceOnly }
        }
        set {
            setDeviceOnly(newValue)
        }
    }

    public var emergencyLocalOnly: Bool {
        get {
            lock.withLock { _emergencyLocalOnly }
        }
        set {
            setEmergencyLocalOnly(newValue)
        }
    }

    public var effectiveDeviceOnly: Bool {
        lock.withLock { _isDeviceOnly || _emergencyLocalOnly }
    }

    public func setDeviceOnly(_ enabled: Bool) {
        lock.withLock {
            _isDeviceOnly = enabled
            userDefaults?.set(enabled, forKey: persistedDeviceOnlyKey)
        }
    }

    public func setEmergencyLocalOnly(_ enabled: Bool) {
        lock.withLock {
            _emergencyLocalOnly = enabled
            userDefaults?.set(enabled, forKey: persistedEmergencyKey)
        }
    }
}
