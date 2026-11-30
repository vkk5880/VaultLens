import Foundation
import FirebaseCore
import FirebaseRemoteConfig
import VaultLensContracts
import VaultLensPolicy

/// Strict allowlist of supported Gemini 3 / Gemini 4 cloud models across Web, Android, and iOS.
public enum CloudModelAllowlist {
    public static let fallbackModel = "gemini-3-flash-preview"
    public static let defaultPrimaryModel = "gemini-4-neon"
    public static let defaultLightweightModel = "gemini-4-hydrogen"
    public static let defaultAdvancedModel = "gemini-4-carbon"

    public static let allowedModels: [String] = [
        "gemini-4-hydrogen",
        "gemini-4-neon",
        "gemini-4-carbon",
        "gemini-4-argon",
        "gemini-3.8-flash",
        "gemini-3.5-flash-lite",
        "gemini-3-flash-preview",
        "gemini-3.1-pro-preview",
        "gemini-3.1-flash-lite-preview",
    ]

    public static let allowedSet: Set<String> = Set(allowedModels)

    public static func isAllowed(_ modelName: String?) -> Bool {
        guard let trimmed = modelName?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty else {
            return false
        }
        return allowedSet.contains(trimmed)
    }

    /// Resolves `rawModelName` against `allowedModels`, falling back to `"gemini-3-flash-preview"`
    /// whenever Remote Config or an override provides a blank or unrecognized model identifier.
    public static func resolve(
        _ rawModelName: String?,
        fallback: String = CloudModelAllowlist.fallbackModel
    ) -> String {
        let safeFallback = isAllowed(fallback) ? fallback.trimmingCharacters(in: .whitespacesAndNewlines) : fallbackModel
        guard let trimmed = rawModelName?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmed.isEmpty,
              allowedSet.contains(trimmed) else {
            return safeFallback
        }
        return trimmed
    }
}

/// Immutable, `Sendable` snapshot of Firebase Remote Config routing parameters and kill-switches.
public struct CloudRoutingSnapshot: Codable, Sendable, Equatable, Hashable {
    public static let allowedModels: [String] = CloudModelAllowlist.allowedModels
    public static let fallbackModel: String = CloudModelAllowlist.fallbackModel

    public let emergencyLocalOnly: Bool
    public let cloudEnabled: Bool
    public let searchEnabled: Bool
    public let defaultCloudModel: String
    public let lightweightCloudModel: String
    public let advancedCloudModel: String
    public let fallbackCloudModel: String
    public let fetchedAtMs: Int64?

    public init(
        emergencyLocalOnly: Bool = false,
        cloudEnabled: Bool = true,
        searchEnabled: Bool = true,
        defaultCloudModel: String = CloudModelAllowlist.defaultPrimaryModel,
        lightweightCloudModel: String = CloudModelAllowlist.defaultLightweightModel,
        advancedCloudModel: String = CloudModelAllowlist.defaultAdvancedModel,
        fallbackCloudModel: String = CloudModelAllowlist.fallbackModel,
        fetchedAtMs: Int64? = nil
    ) {
        self.emergencyLocalOnly = emergencyLocalOnly
        self.cloudEnabled = cloudEnabled
        self.searchEnabled = searchEnabled
        self.defaultCloudModel = CloudModelAllowlist.resolve(defaultCloudModel)
        self.lightweightCloudModel = CloudModelAllowlist.resolve(lightweightCloudModel)
        self.advancedCloudModel = CloudModelAllowlist.resolve(advancedCloudModel)
        self.fallbackCloudModel = CloudModelAllowlist.resolve(fallbackCloudModel)
        self.fetchedAtMs = fetchedAtMs
    }

    public static let defaultSnapshot = CloudRoutingSnapshot()
}

/// Injectable Remote Config backend abstraction so unit tests run deterministically
/// without `FirebaseApp.configure()`, while production uses live `RemoteConfig.remoteConfig()`.
public protocol RemoteConfigBackend: Sendable {
    func ensureDefaultsLoaded()
    func fetchAndActivate() async throws -> Bool
    func readSnapshot(fetchedAtMs: Int64?) -> CloudRoutingSnapshot
}

/// Live `FirebaseRemoteConfig` backend guarded strictly by `FirebaseApp.app() != nil`.
public final class FirebaseRemoteConfigBackend: RemoteConfigBackend, @unchecked Sendable {
    public static let defaultsPlistName = "RemoteConfigDefaults"
    public static let defaultMinimumFetchInterval: TimeInterval = 60

    public enum Keys {
        public static let emergencyLocalOnly = "emergency_local_only"
        public static let cloudEnabled = "cloud_enabled"
        public static let searchEnabled = "search_enabled"
        public static let googleSearchEnabled = "google_search_enabled"
        public static let cloudModel = "cloud_model"
        public static let cloudDefaultModel = "cloud_default_model"
        public static let cloudLightweightModel = "cloud_lightweight_model"
        public static let cloudAdvancedModel = "cloud_advanced_model"
    }

    private let lock = NSLock()
    private var defaultsConfigured = false
    private let minimumFetchInterval: TimeInterval

    public init(minimumFetchInterval: TimeInterval = FirebaseRemoteConfigBackend.defaultMinimumFetchInterval) {
        self.minimumFetchInterval = max(0, minimumFetchInterval)
    }

    public static var defaultParameters: [String: NSObject] {
        [
            Keys.emergencyLocalOnly: NSNumber(value: false),
            Keys.cloudEnabled: NSNumber(value: true),
            Keys.searchEnabled: NSNumber(value: true),
            Keys.googleSearchEnabled: NSNumber(value: true),
            Keys.cloudModel: CloudModelAllowlist.fallbackModel as NSString,
            Keys.cloudDefaultModel: CloudModelAllowlist.defaultPrimaryModel as NSString,
            Keys.cloudLightweightModel: CloudModelAllowlist.defaultLightweightModel as NSString,
            Keys.cloudAdvancedModel: CloudModelAllowlist.defaultAdvancedModel as NSString,
        ]
    }

    public func ensureDefaultsLoaded() {
        guard FirebaseApp.app() != nil else { return }
        lock.lock()
        defer { lock.unlock() }
        guard !defaultsConfigured else { return }

        let rc = RemoteConfig.remoteConfig()
        let settings = RemoteConfigSettings()
        settings.minimumFetchInterval = minimumFetchInterval
        rc.configSettings = settings

        rc.setDefaults(Self.defaultParameters)
        if Bundle.main.path(forResource: Self.defaultsPlistName, ofType: "plist") != nil {
            rc.setDefaults(fromPlist: Self.defaultsPlistName)
        }
        defaultsConfigured = true
    }

    public func fetchAndActivate() async throws -> Bool {
        guard FirebaseApp.app() != nil else {
            return false
        }
        ensureDefaultsLoaded()
        let rc = RemoteConfig.remoteConfig()
        let status = try await rc.fetchAndActivate()
        switch status {
        case .successFetchedFromRemote, .successUsingPreFetchedData:
            return true
        case .error:
            return false
        @unknown default:
            return false
        }
    }

    public func readSnapshot(fetchedAtMs: Int64?) -> CloudRoutingSnapshot {
        guard FirebaseApp.app() != nil else {
            return CloudRoutingSnapshot(fetchedAtMs: fetchedAtMs)
        }
        ensureDefaultsLoaded()
        let rc = RemoteConfig.remoteConfig()

        let emergency = Self.readBool(rc, key: Keys.emergencyLocalOnly, fallback: false)
        let cloudEnabled = Self.readBool(rc, key: Keys.cloudEnabled, fallback: true)

        let hasSearchKey = rc.configValue(forKey: Keys.searchEnabled).source != .static
        let hasGoogleSearchKey = rc.configValue(forKey: Keys.googleSearchEnabled).source != .static
        let searchEnabled: Bool
        if hasSearchKey || hasGoogleSearchKey {
            let s1 = hasSearchKey ? rc.configValue(forKey: Keys.searchEnabled).boolValue : false
            let s2 = hasGoogleSearchKey ? rc.configValue(forKey: Keys.googleSearchEnabled).boolValue : false
            searchEnabled = s1 || s2
        } else {
            searchEnabled = true
        }

        let rawDefault = Self.readString(rc, key: Keys.cloudDefaultModel)
        let rawLightweight = Self.readString(rc, key: Keys.cloudLightweightModel)
        let rawAdvanced = Self.readString(rc, key: Keys.cloudAdvancedModel)
        let rawFallback = Self.readString(rc, key: Keys.cloudModel)

        return CloudRoutingSnapshot(
            emergencyLocalOnly: emergency,
            cloudEnabled: cloudEnabled,
            searchEnabled: searchEnabled,
            defaultCloudModel: CloudModelAllowlist.resolve(rawDefault),
            lightweightCloudModel: CloudModelAllowlist.resolve(rawLightweight),
            advancedCloudModel: CloudModelAllowlist.resolve(rawAdvanced),
            fallbackCloudModel: CloudModelAllowlist.resolve(rawFallback),
            fetchedAtMs: fetchedAtMs
        )
    }

    private static func readBool(_ rc: RemoteConfig, key: String, fallback: Bool) -> Bool {
        let value = rc.configValue(forKey: key)
        guard value.source != .static else { return fallback }
        return value.boolValue
    }

    private static func readString(_ rc: RemoteConfig, key: String) -> String? {
        let value = rc.configValue(forKey: key)
        guard value.source != .static else { return nil }
        guard let decoded = String(data: value.dataValue, encoding: .utf8)?
            .trimmingCharacters(in: .whitespacesAndNewlines),
              !decoded.isEmpty else {
            return nil
        }
        return decoded
    }
}

/// Policy-gated Remote Config routing service.
/// Enforces a `NetworkAdmissionBroker` `.remoteConfig` permit prior to network fetch and
/// automatically engages `DeviceOnlyState.setEmergencyLocalOnly(...)` if the remote kill-switch activates.
public final class RemoteRoutingConfigService: @unchecked Sendable {
    private static let fetchPayloadBytes = 32

    public let broker: NetworkAdmissionBroker
    public let deviceOnlyState: DeviceOnlyState
    public let epochStore: PolicyEpochStore

    private let backend: RemoteConfigBackend
    private let nowEpochMsProvider: @Sendable () -> Int64
    private let lock = NSLock()
    private var _snapshot: CloudRoutingSnapshot

    public init(
        broker: NetworkAdmissionBroker,
        deviceOnlyState: DeviceOnlyState? = nil,
        epochStore: PolicyEpochStore? = nil,
        backend: RemoteConfigBackend = FirebaseRemoteConfigBackend(),
        initialSnapshot: CloudRoutingSnapshot = .defaultSnapshot,
        nowEpochMsProvider: @escaping @Sendable () -> Int64 = {
            Int64(Date().timeIntervalSince1970 * 1_000.0)
        }
    ) {
        self.broker = broker
        self.deviceOnlyState = deviceOnlyState ?? broker.deviceOnlyState
        self.epochStore = epochStore ?? broker.epochStore
        self.backend = backend
        self.nowEpochMsProvider = nowEpochMsProvider
        self._snapshot = initialSnapshot

        if initialSnapshot.emergencyLocalOnly {
            self.deviceOnlyState.setEmergencyLocalOnly(true)
            self.epochStore.bumpEpoch()
            self.broker.revokeAllPermits()
        }
    }

    public var currentSnapshot: CloudRoutingSnapshot {
        lock.withLock { _snapshot }
    }

    /// Loads cached/default Remote Config parameters locally without making any network call.
    @discardableResult
    public func loadCachedOrDefault() -> CloudRoutingSnapshot {
        backend.ensureDefaultsLoaded()
        let existingFetchedAt = lock.withLock { _snapshot.fetchedAtMs }
        let loaded = backend.readSnapshot(fetchedAtMs: existingFetchedAt)
        applySnapshot(loaded)
        return loaded
    }

    /// Overrides the active `CloudRoutingSnapshot` (e.g., in deterministic tests or admin diagnostics)
    /// and enforces the emergency kill-switch invariant immediately.
    public func updateSnapshot(_ snapshot: CloudRoutingSnapshot) {
        applySnapshot(snapshot)
    }

    /// Fetches and activates Remote Config strictly under a `.remoteConfig` `NetworkAdmissionBroker` permit.
    @discardableResult
    public func refresh(context: OperationContext? = nil) async throws -> CloudRoutingSnapshot {
        let opContext: OperationContext
        if let context {
            opContext = context
        } else {
            opContext = try epochStore.makeOperationContext(purpose: .probe)
        }

        let request = EffectRequest(
            kind: .remoteConfig,
            context: opContext,
            recordPolicies: [],
            vaultActive: false,
            humanConfirmed: true,
            payloadBytes: Self.fetchPayloadBytes
        )

        let fetched = try await broker.executeEffect(request) { [self] permit in
            try broker.verifyActive(permit)
            backend.ensureDefaultsLoaded()
            _ = try await backend.fetchAndActivate()
            try broker.verifyActive(permit)
            return backend.readSnapshot(fetchedAtMs: nowEpochMsProvider())
        }

        applySnapshot(fetched)
        return fetched
    }

    private func applySnapshot(_ next: CloudRoutingSnapshot) {
        let previousEmergency = deviceOnlyState.emergencyLocalOnly
        lock.withLock {
            _snapshot = next
        }
        deviceOnlyState.setEmergencyLocalOnly(next.emergencyLocalOnly)
        if next.emergencyLocalOnly {
            if !previousEmergency {
                epochStore.bumpEpoch()
            }
            broker.revokeAllPermits()
        }
    }
}
