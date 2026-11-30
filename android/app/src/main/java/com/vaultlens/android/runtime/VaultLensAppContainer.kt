package com.vaultlens.android.runtime

import android.content.Context
import com.google.firebase.FirebaseOptions
import com.vaultlens.android.bootstrap.BootstrapOutcome
import com.vaultlens.android.bootstrap.FirebaseBootstrap
import com.vaultlens.android.bootstrap.FirebaseEnv
import com.vaultlens.android.bootstrap.FirebasePairingConfig
import com.vaultlens.core.ai.FirebaseGroundedSearchPort
import com.vaultlens.core.ai.FirebaseLiveTransportHandle
import com.vaultlens.core.ai.GroundedCloudAdapter
import com.vaultlens.core.ai.HybridChatOrchestrator
import com.vaultlens.core.ai.HybridInferenceAdapter
import com.vaultlens.core.ai.LiveVoiceSessionController
import com.vaultlens.core.ai.NanoReadinessManager
import com.vaultlens.core.ai.RemoteRoutingConfigManager
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.VaultLockCoordinator
import com.vaultlens.core.crypto.VaultSession
import com.vaultlens.core.policy.DeviceOnlyStore
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.policy.StrictState
import com.vaultlens.core.storage.AttachmentBlobStore
import com.vaultlens.core.storage.CanonicalBudgetLedger
import com.vaultlens.core.storage.NormalFtsIndex
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.ScopedRetrieval
import com.vaultlens.core.storage.TierTransitionEngine
import com.vaultlens.core.storage.VaultLensDatabase
import com.vaultlens.core.storage.VaultRamSearchIndex
import com.vaultlens.core.sync.AccountScopeManager
import com.vaultlens.core.sync.DurableSyncOutbox
import com.vaultlens.core.sync.FirestoreSyncStore
import com.vaultlens.core.sync.GoogleCredentialAuthAdapter
import com.vaultlens.core.sync.NormalKeyStore
import com.vaultlens.core.sync.SyncEngine
import com.vaultlens.core.tools.BoundedToolRegistry
import com.vaultlens.core.tools.DocumentIngestor
import com.vaultlens.core.tools.speech.AndroidSpeechRecognizerPort
import com.vaultlens.core.tools.speech.LocalTtsController
import com.vaultlens.core.tools.speech.OfflineSpeechController
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob

/**
 * Lazily constructed runtime dependency graph for `:app`.
 * All local storage/crypto/policy components stay offline-only at startup;
 * Firebase initialization happens exclusively when [ensureOnlineFirebaseReady] is invoked.
 */
class VaultLensAppContainer(
    context: Context,
    private val firebaseBootstrap: FirebaseBootstrap,
) {
    val appContext: Context = context.applicationContext ?: context
    val profileId: String = DEFAULT_PROFILE_ID
    val namespace: String = DEFAULT_NAMESPACE

    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    val hasFirebaseConfig: Boolean = runCatching {
        FirebaseOptions.fromResource(appContext) != null
    }.getOrDefault(false)

    val db: VaultLensDatabase = VaultLensDatabase.build(appContext)

    val writerLock = ProfileWriterLock()
    val epochStore = PolicyEpochStore(db, writerLock)
    val deviceOnlyStore = DeviceOnlyStore(db, writerLock)
    val vaultSession = VaultSession()

    val vaultLockCoordinator = VaultLockCoordinator(
        vaultSession = vaultSession,
        scope = appScope,
        onEpochBump = { epochStore.bump(profileId) },
    )

    val normalKeyStore: NormalKeyStore by lazy {
        NormalKeyStore(
            db = db,
            writerLock = writerLock,
            defaultProfileId = profileId,
            defaultNamespace = namespace,
        )
    }

    val accountScopeManager: AccountScopeManager by lazy {
        AccountScopeManager(
            initialProfileId = profileId,
            db = db,
            writerLock = writerLock,
            epochStore = epochStore,
            onClearSyncKeys = { normalKeyStore.clearCachedKeys() },
        )
    }

    val broker = NetworkAdmissionBroker(
        deviceOnlyStore = deviceOnlyStore,
        epochStore = epochStore,
        accountGenerationProvider = { accountScopeManager.currentGeneration() },
        unlockGenerationProvider = { vaultSession.currentGeneration() },
    )

    val googleAuthAdapter: GoogleCredentialAuthAdapter by lazy {
        GoogleCredentialAuthAdapter(
            broker = broker,
            accountScopeManager = accountScopeManager,
            isStrictDeviceOnlyProvider = { deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED },
        )
    }

    val ftsIndex = NormalFtsIndex(db)
    val vaultRamIndex = VaultRamSearchIndex(vaultSession, appScope)
    val scopedRetrieval = ScopedRetrieval(db, ftsIndex, vaultRamIndex, vaultSession)
    val budgetLedger = CanonicalBudgetLedger(db, writerLock)

    val keyUsageBudget: KeyUsageBudget = object : KeyUsageBudget {
        override suspend fun reserve(
            profileId: String,
            namespace: String,
            keyId: String,
            policyEpoch: Long,
            isCancelled: () -> Boolean,
        ): Long = budgetLedger.reserveKeyInvocation(namespace, keyId)
    }

    val vaultCipher = VaultCipher(keyUsageBudget)

    val blobStore = AttachmentBlobStore(appContext)
    val tierTransitionEngine = TierTransitionEngine(
        db = db,
        writerLock = writerLock,
        ftsIndex = ftsIndex,
        vaultRamIndex = vaultRamIndex,
        vaultSession = vaultSession,
        activeEpochProvider = { epochStore.epoch.value },
        blobStore = blobStore,
    )
    val documentIngestor = DocumentIngestor(appContext, blobStore)

    val nanoReadinessManager = NanoReadinessManager(broker)
    val remoteRoutingConfigManager = RemoteRoutingConfigManager(broker)
    val groundedCloudAdapter = GroundedCloudAdapter(
        broker = broker,
        port = FirebaseGroundedSearchPort,
        groundingGateEnabled = hasFirebaseConfig,
        urlContextGateEnabled = hasFirebaseConfig,
    )
    val liveVoiceSessionController = LiveVoiceSessionController(
        broker = broker,
        transport = FirebaseLiveTransportHandle(),
        liveGateEnabled = hasFirebaseConfig,
    )
    val hybridInferenceAdapter = HybridInferenceAdapter(
        broker = broker,
        nanoReadinessManager = nanoReadinessManager,
        activeEpochProvider = { epochStore.epoch.value },
    )
    val toolRegistry = BoundedToolRegistry(
        db = db,
        writerLock = writerLock,
        retrieval = scopedRetrieval,
        activeEpochProvider = { epochStore.epoch.value },
    )
    val orchestrator = HybridChatOrchestrator(
        db = db,
        writerLock = writerLock,
        adapter = hybridInferenceAdapter,
        nanoReadinessManager = nanoReadinessManager,
        toolRegistry = toolRegistry,
        activeEpochProvider = { epochStore.epoch.value },
    )

    val syncOutbox = DurableSyncOutbox(db, writerLock)
    val firestoreSyncStore = FirestoreSyncStore()
    val syncEngine = SyncEngine(
        outbox = syncOutbox,
        broker = broker,
        gateway = firestoreSyncStore,
        syncReleaseEnabled = hasFirebaseConfig,
        isRecordSyncAllowed = { targetProfileId, targetRecordId, isTombstone ->
            if (isTombstone) {
                true
            } else {
                val row = db.normalRecordDao().getById(targetProfileId, targetRecordId)
                row != null &&
                    row.storageTier == "NORMAL" &&
                    !row.kind.equals("secret", ignoreCase = true) &&
                    row.syncPolicy == SyncPolicy.CIPHERTEXT_OPT_IN.name
            }
        },
    )

    val localTtsController: LocalTtsController by lazy {
        LocalTtsController(appContext)
    }

    val offlineSpeechController = OfflineSpeechController(
        port = AndroidSpeechRecognizerPort(
            appContext = appContext,
            allowStandardRecognizerWhenPermitted = true,
            strictOfflineOnlyProvider = {
                deviceOnlyStore.state.value != StrictState.ONLINE_ALLOWED || vaultSession.isUnlocked.value
            },
        ),
        speechGateEnabled = true,
    )

    fun resolveWebClientId(): String? {
        val resId = appContext.resources.getIdentifier("default_web_client_id", "string", appContext.packageName)
        if (resId == 0) return null
        return runCatching { appContext.getString(resId).trim() }
            .getOrNull()
            ?.takeIf { it.isNotEmpty() }
    }

    fun ensureOnlineFirebaseReady(): BootstrapOutcome {
        val options = FirebaseOptions.fromResource(appContext)
            ?: return BootstrapOutcome.Failed("MISSING_GOOGLE_SERVICES")
        val pairing = FirebasePairingConfig(
            environment = FirebaseEnv.DEV,
            projectId = options.projectId.orEmpty(),
            applicationId = options.applicationId,
            apiKey = options.apiKey,
        )
        return firebaseBootstrap.ensureInitialized(appContext, pairing)
    }

    companion object {
        const val DEFAULT_PROFILE_ID = "11111111-1111-4111-8111-111111111111"
        const val DEFAULT_NAMESPACE = "22222222-2222-4222-8222-222222222222"
    }
}
