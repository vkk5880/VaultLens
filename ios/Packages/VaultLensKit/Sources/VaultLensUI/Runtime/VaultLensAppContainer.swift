import Foundation
import VaultLensAI
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy
import VaultLensStorage
import VaultLensSync
import VaultLensTools

/// Complete runtime dependency container for VaultLens on iOS.
///
/// Wires policy (`DeviceOnlyState`, `PolicyEpochStore`, `PolicyEvaluator`, `NetworkAdmissionBroker`),
/// storage (`VaultLensDatabase`, `AttachmentBlobStore`, `NormalFtsIndex`, `VaultRamSearchIndex`,
/// `ScopedRetrieval`, `TierTransitionEngine`), crypto (`KeyUsageBudget`, `VaultKeychainBiometrics`,
/// `VaultSession`), local tools (`CsvDatasetParser`, `DeterministicAnalyticsEngine`, `DocumentIngestor`,
/// `BoundedToolRegistry`), hybrid AI (`RemoteRoutingConfigService`, `OnDeviceFoundationModelManager`,
/// `HybridChatOrchestrator`), and E2EE sync (`AccountScope`, `GoogleAuthAdapter`, `NormalKeyStore`,
/// `DurableSyncOutbox`, `SyncEngine`).
///
/// Cold-boot posture stays offline-safe (`DeviceOnlyState.isDeviceOnly == true` by default) and never
/// eagerly touches Firebase singletons prior to `FirebaseApp.configure()`.
public final class VaultLensAppContainer: @unchecked Sendable {
    public let isInMemoryTesting: Bool

    // Policy & Network Admission
    public let deviceOnlyState: DeviceOnlyState
    public let epochStore: PolicyEpochStore
    public let policyEvaluator: PolicyEvaluator
    public let broker: NetworkAdmissionBroker

    // Storage, Crypto & Scoped Retrieval
    public let database: VaultLensDatabase
    public let blobStore: AttachmentBlobStore
    public let keyUsageBudget: KeyUsageBudget
    public let biometrics: VaultKeychainBiometrics
    public let vaultSession: VaultSession
    public let vaultRamIndex: VaultRamSearchIndex
    public let ftsIndex: NormalFtsIndex
    public let scopedRetrieval: ScopedRetrieval
    public let tierTransitionEngine: TierTransitionEngine

    // Deterministic Local Tools
    public let csvParser: CsvDatasetParser
    public let analyticsEngine: DeterministicAnalyticsEngine
    public let documentIngestor: DocumentIngestor
    public let toolRegistry: BoundedToolRegistry

    // Hybrid AI & Remote Routing
    public let routingService: RemoteRoutingConfigService
    public let onDeviceModelManager: OnDeviceFoundationModelManager
    public let chatOrchestrator: HybridChatOrchestrator

    // Google Auth & E2EE Normal Sync
    public let accountScope: AccountScope
    public let googleAuthAdapter: GoogleAuthAdapter
    public let authProvider: any SyncAuthProviding
    public let normalKeyStore: NormalKeyStore
    public let syncOutbox: DurableSyncOutbox
    public let syncEngine: SyncEngine

    // Ergonomic aliases for app & test callers
    public var db: VaultLensDatabase { database }
    public var evaluator: PolicyEvaluator { policyEvaluator }
    public var onDeviceManager: OnDeviceFoundationModelManager { onDeviceModelManager }
    public var orchestrator: HybridChatOrchestrator { chatOrchestrator }

    public init(
        isInMemoryTesting: Bool = false,
        deviceOnlyState: DeviceOnlyState,
        epochStore: PolicyEpochStore,
        policyEvaluator: PolicyEvaluator? = nil,
        broker: NetworkAdmissionBroker? = nil,
        database: VaultLensDatabase,
        blobStore: AttachmentBlobStore,
        keyUsageBudget: KeyUsageBudget? = nil,
        biometrics: VaultKeychainBiometrics = VaultKeychainBiometrics(),
        vaultSession: VaultSession? = nil,
        vaultRamIndex: VaultRamSearchIndex? = nil,
        ftsIndex: NormalFtsIndex? = nil,
        scopedRetrieval: ScopedRetrieval? = nil,
        tierTransitionEngine: TierTransitionEngine? = nil,
        csvParser: CsvDatasetParser = CsvDatasetParser(),
        analyticsEngine: DeterministicAnalyticsEngine = DeterministicAnalyticsEngine(),
        documentIngestor: DocumentIngestor = DocumentIngestor(),
        toolRegistry: BoundedToolRegistry? = nil,
        routingService: RemoteRoutingConfigService? = nil,
        onDeviceModelManager: OnDeviceFoundationModelManager = OnDeviceFoundationModelManager(),
        chatOrchestrator: HybridChatOrchestrator? = nil,
        normalKeyStore: NormalKeyStore? = nil,
        accountScope: AccountScope? = nil,
        googleAuthAdapter: GoogleAuthAdapter? = nil,
        authProvider: (any SyncAuthProviding)? = nil,
        syncOutbox: DurableSyncOutbox? = nil,
        syncEngine: SyncEngine? = nil
    ) {
        self.isInMemoryTesting = isInMemoryTesting
        self.deviceOnlyState = deviceOnlyState
        self.epochStore = epochStore

        let resolvedEvaluator = policyEvaluator ?? PolicyEvaluator(
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore
        )
        self.policyEvaluator = resolvedEvaluator

        let resolvedBroker = broker ?? NetworkAdmissionBroker(
            evaluator: resolvedEvaluator,
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore
        )
        self.broker = resolvedBroker

        self.database = database
        self.blobStore = blobStore

        let resolvedBudget = keyUsageBudget ?? KeyUsageBudget(
            persistence: DatabaseKeyUsageBudgetStore(database: database)
        )
        self.keyUsageBudget = resolvedBudget
        self.biometrics = biometrics

        let resolvedVaultSession = vaultSession ?? VaultSession(keyUsageBudget: resolvedBudget)
        self.vaultSession = resolvedVaultSession

        let resolvedRamIndex = vaultRamIndex ?? VaultRamSearchIndex(vaultSession: resolvedVaultSession)
        self.vaultRamIndex = resolvedRamIndex

        let resolvedFts = ftsIndex ?? NormalFtsIndex(database: database)
        self.ftsIndex = resolvedFts

        let resolvedRetrieval = scopedRetrieval ?? ScopedRetrieval(
            database: database,
            ftsIndex: resolvedFts,
            vaultRamIndex: resolvedRamIndex,
            vaultSession: resolvedVaultSession
        )
        self.scopedRetrieval = resolvedRetrieval

        let resolvedTransitions = tierTransitionEngine ?? TierTransitionEngine(
            database: database,
            blobStore: blobStore
        )
        self.tierTransitionEngine = resolvedTransitions

        self.csvParser = csvParser
        self.analyticsEngine = analyticsEngine
        self.documentIngestor = documentIngestor

        let resolvedTools = toolRegistry ?? BoundedToolRegistry(
            retrieval: resolvedRetrieval,
            database: database,
            blobStore: blobStore,
            analyticsEngine: analyticsEngine,
            epochStore: epochStore
        )
        self.toolRegistry = resolvedTools

        let resolvedRouting = routingService ?? RemoteRoutingConfigService(
            broker: resolvedBroker,
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore
        )
        self.routingService = resolvedRouting
        self.onDeviceModelManager = onDeviceModelManager

        let resolvedOrchestrator = chatOrchestrator ?? HybridChatOrchestrator(
            database: database,
            retrieval: resolvedRetrieval,
            blobStore: blobStore,
            toolRegistry: resolvedTools,
            analyticsEngine: analyticsEngine,
            broker: resolvedBroker,
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore,
            routingService: resolvedRouting,
            onDeviceManager: onDeviceModelManager
        )
        self.chatOrchestrator = resolvedOrchestrator

        let resolvedKeyStore = normalKeyStore ?? NormalKeyStore(
            database: database,
            forceInMemory: isInMemoryTesting
        )
        self.normalKeyStore = resolvedKeyStore

        let resolvedAccountScope = accountScope ?? AccountScope(
            database: database,
            epochStore: epochStore,
            onClearSyncKeys: {
                resolvedKeyStore.clearInMemoryCache()
            }
        )
        self.accountScope = resolvedAccountScope

        let resolvedGoogleAuth = googleAuthAdapter ?? GoogleAuthAdapter(
            broker: resolvedBroker,
            accountScope: resolvedAccountScope
        )
        self.googleAuthAdapter = resolvedGoogleAuth
        self.authProvider = authProvider ?? resolvedGoogleAuth

        let resolvedOutbox = syncOutbox ?? DurableSyncOutbox(database: database)
        self.syncOutbox = resolvedOutbox

        self.syncEngine = syncEngine ?? SyncEngine(
            database: database,
            outbox: resolvedOutbox,
            broker: resolvedBroker,
            accountScope: resolvedAccountScope,
            keyStore: resolvedKeyStore,
            vaultSession: resolvedVaultSession,
            syncReleaseEnabled: true
        )

        // Complete any crash-interrupted COMMITTED tier transitions on startup without unlocking Vault.
        _ = try? resolvedTransitions.recoverPendingTransitions(profileId: epochStore.activeProfileId)
    }

    // MARK: - Live Production & In-Memory Testing Factories

    /// Constructs the persistent on-disk production `VaultLensAppContainer`.
    public static func makeLive(
        databasePath: String = VaultLensDatabase.defaultDatabasePath(),
        blobRootDirectory: URL = AttachmentBlobStore.defaultRootDirectory(),
        userDefaults: UserDefaults = .standard
    ) -> VaultLensAppContainer {
        let deviceOnly = DeviceOnlyState(userDefaults: userDefaults)
        let epochStore = PolicyEpochStore(userDefaults: userDefaults)

        let database = (try? VaultLensDatabase(path: databasePath))
            ?? (try! VaultLensDatabase(path: ":memory:"))

        let fallbackTempBlobs = FileManager.default.temporaryDirectory
            .appendingPathComponent("VaultLensFallbackBlobs", isDirectory: true)
        let blobStore = (try? AttachmentBlobStore(rootDirectory: blobRootDirectory))
            ?? (try! AttachmentBlobStore(rootDirectory: fallbackTempBlobs))

        return VaultLensAppContainer(
            isInMemoryTesting: false,
            deviceOnlyState: deviceOnly,
            epochStore: epochStore,
            database: database,
            blobStore: blobStore
        )
    }

    /// Constructs a deterministic, isolated `:memory:` `VaultLensAppContainer` for unit and UI tests
    /// without touching `UserDefaults.standard`, iOS Keychain, or live Firebase services.
    public static func makeInMemoryForTesting(
        isDeviceOnly: Bool = true,
        activeProfileId: String = PolicyEpochStore.defaultProfileId,
        initialEpoch: Int64 = 1,
        initialRoutingSnapshot: CloudRoutingSnapshot = .defaultSnapshot,
        remoteConfigBackend: (any RemoteConfigBackend)? = nil,
        onDeviceStatusOverride: OnDeviceFoundationModelManager.StatusProvider? = nil,
        onDeviceGeneratorOverride: OnDeviceFoundationModelManager.OnDeviceGenerator? = nil,
        cloudTransport: (any CloudTransportClient)? = nil,
        syncTransport: (any SyncTransportStore)? = nil,
        authProvider: (any SyncAuthProviding)? = nil
    ) -> VaultLensAppContainer {
        let deviceOnlyState = DeviceOnlyState(
            isDeviceOnly: isDeviceOnly,
            emergencyLocalOnly: initialRoutingSnapshot.emergencyLocalOnly,
            userDefaults: nil
        )
        let epochStore = PolicyEpochStore(
            initialEpoch: initialEpoch,
            activeProfileId: activeProfileId,
            userDefaults: nil
        )
        let evaluator = PolicyEvaluator(deviceOnlyState: deviceOnlyState, epochStore: epochStore)
        let broker = NetworkAdmissionBroker(
            evaluator: evaluator,
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore
        )

        let database = try! VaultLensDatabase(path: ":memory:")
        let isolatedBlobDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("VaultLensTestBlobs-\(UUID().uuidString.lowercased())", isDirectory: true)
        let blobStore = try! AttachmentBlobStore(rootDirectory: isolatedBlobDir)

        let budget = KeyUsageBudget(persistence: DatabaseKeyUsageBudgetStore(database: database))
        let vaultSession = VaultSession(keyUsageBudget: budget)
        let vaultRamIndex = VaultRamSearchIndex(vaultSession: vaultSession)
        let ftsIndex = NormalFtsIndex(database: database)
        let retrieval = ScopedRetrieval(
            database: database,
            ftsIndex: ftsIndex,
            vaultRamIndex: vaultRamIndex,
            vaultSession: vaultSession
        )
        let transitions = TierTransitionEngine(database: database, blobStore: blobStore)
        let analytics = DeterministicAnalyticsEngine()
        let tools = BoundedToolRegistry(
            retrieval: retrieval,
            database: database,
            blobStore: blobStore,
            analyticsEngine: analytics,
            epochStore: epochStore
        )

        let routingService = RemoteRoutingConfigService(
            broker: broker,
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore,
            backend: remoteConfigBackend ?? FirebaseRemoteConfigBackend(),
            initialSnapshot: initialRoutingSnapshot
        )

        let onDeviceManager = OnDeviceFoundationModelManager(
            statusOverride: onDeviceStatusOverride,
            generatorOverride: onDeviceGeneratorOverride
        )

        let orchestrator = HybridChatOrchestrator(
            database: database,
            retrieval: retrieval,
            blobStore: blobStore,
            toolRegistry: tools,
            analyticsEngine: analytics,
            broker: broker,
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore,
            routingService: routingService,
            onDeviceManager: onDeviceManager,
            cloudTransport: cloudTransport ?? FirebaseAiLogicTransportClient()
        )

        let normalKeyStore = NormalKeyStore(database: database, forceInMemory: true)
        let accountScope = AccountScope(
            database: database,
            epochStore: epochStore,
            onClearSyncKeys: { normalKeyStore.clearInMemoryCache() }
        )
        let googleAuth = GoogleAuthAdapter(broker: broker, accountScope: accountScope)
        let outbox = DurableSyncOutbox(database: database)
        let syncEngine = SyncEngine(
            database: database,
            outbox: outbox,
            broker: broker,
            accountScope: accountScope,
            keyStore: normalKeyStore,
            transport: syncTransport ?? FirestoreSyncStore(),
            vaultSession: vaultSession,
            syncReleaseEnabled: true
        )

        return VaultLensAppContainer(
            isInMemoryTesting: true,
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore,
            policyEvaluator: evaluator,
            broker: broker,
            database: database,
            blobStore: blobStore,
            keyUsageBudget: budget,
            biometrics: VaultKeychainBiometrics(
                service: "com.vaultlens.ios.tests.biometrics.\(UUID().uuidString.lowercased())"
            ),
            vaultSession: vaultSession,
            vaultRamIndex: vaultRamIndex,
            ftsIndex: ftsIndex,
            scopedRetrieval: retrieval,
            tierTransitionEngine: transitions,
            analyticsEngine: analytics,
            toolRegistry: tools,
            routingService: routingService,
            onDeviceModelManager: onDeviceManager,
            chatOrchestrator: orchestrator,
            normalKeyStore: normalKeyStore,
            accountScope: accountScope,
            googleAuthAdapter: googleAuth,
            authProvider: authProvider ?? googleAuth,
            syncOutbox: outbox,
            syncEngine: syncEngine
        )
    }

    /// Forwards OAuth redirect URLs to `GoogleSignIn` via `SyncAuthProviding`.
    public func handleOpenUrl(_ url: URL) -> Bool {
        authProvider.handleOpenUrl(url)
    }
}
