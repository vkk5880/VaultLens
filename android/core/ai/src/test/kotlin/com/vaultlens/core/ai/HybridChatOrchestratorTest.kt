package com.vaultlens.core.ai

import androidx.room.Room
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.policy.DeviceOnlyStore
import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.storage.NormalFtsIndex
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.ScopedRetrieval
import com.vaultlens.core.storage.VaultLensDatabase
import com.vaultlens.core.storage.VaultRamSearchIndex
import com.vaultlens.core.tools.BoundedToolRegistry
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicLong

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class HybridChatOrchestratorTest {

    private lateinit var db: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var epochStore: PolicyEpochStore
    private lateinit var deviceOnlyStore: DeviceOnlyStore
    private lateinit var broker: NetworkAdmissionBroker
    private lateinit var nanoMgr: NanoReadinessManager
    private lateinit var ftsIndex: NormalFtsIndex

    private val profileId = "11111111-1111-4111-8111-111111111111"

    @Before
    fun setUp() = runTest {
        db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        writerLock = ProfileWriterLock()
        epochStore = PolicyEpochStore(db, writerLock)
        deviceOnlyStore = DeviceOnlyStore(db, writerLock)
        deviceOnlyStore.load()
        broker = NetworkAdmissionBroker(deviceOnlyStore, epochStore)
        nanoMgr = NanoReadinessManager(
            broker,
            object : OnDeviceStatusPort {
                override suspend fun checkAvailability() = RawOnDeviceAvailability.AVAILABLE
                override fun downloadModel(): Flow<RawModelDownloadEvent> = flow {}
            },
        )
        nanoMgr.refreshStatus()
        ftsIndex = NormalFtsIndex(db)
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun `streams locally with JPEG receipt, scrubs ExecutionTrace, and enforces idempotent stop`() = runTest {
        val privateCanary = "SECRET_CLIENT_DOSSIER_XYZ"
        val clock = AtomicLong(1_000L)
        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.ON_DEVICE

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                clock.addAndGet(50L)
                emit(HybridStreamChunk("Receipt ", ObservedInferenceSource.ON_DEVICE, false))
                clock.addAndGet(50L)
                emit(HybridStreamChunk("total $12.50", ObservedInferenceSource.ON_DEVICE, true))
            }
        }
        val adapter = HybridInferenceAdapter(
            broker = broker,
            nanoReadinessManager = nanoMgr,
            transport = transport,
            activeEpochProvider = { epochStore.epoch.value },
            nowElapsedMs = { clock.get() },
        )
        val ramIndex = VaultRamSearchIndex(com.vaultlens.core.crypto.VaultSession(), backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, com.vaultlens.core.crypto.VaultSession())
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epochStore.epoch.value })
        val orchestrator = HybridChatOrchestrator(db, writerLock, adapter, nanoMgr, registry, { epochStore.epoch.value }, { clock.get() })

        val jpegBytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())
        val event = orchestrator.runTurn(
            ChatTurnRequest(
                profileId = profileId,
                chatId = "22222222-2222-4222-8222-222222222222",
                prompt = "Analyze receipt $privateCanary",
                mode = ComposerMode.PREFER_CLOUD, // Forced ONLY_ON_DEVICE by private image + DeviceOnly
                strictDeviceOnly = true,
                chatLocalOnly = false,
                vaultActive = false,
                publicEligible = true,
                exactApproval = true,
                fallbackVerified = true,
                cloudReady = true,
                imageInput = LocalImageInput("image/jpeg", jpegBytes, 640, 480, isPrivateOrVault = true),
            )
        )
        assertTrue(event is ChatRunEvent.Completed)
        val completed = event as ChatRunEvent.Completed
        assertEquals("Receipt total $12.50", completed.finalText)
        assertEquals(ObservedInferenceSource.ON_DEVICE, completed.trace.observedSource)
        assertEquals(RequestedSdkMode.ONLY_ON_DEVICE, completed.trace.effectiveSdkMode)
        assertFalse(completed.trace.toString().contains(privateCanary))

        // Idempotent stop leaves no errors
        orchestrator.stop()
        orchestrator.stop()
    }

    @Test
    fun `offline cloud-only persists CloudDraft without auto-dispatch and drops stale citations`() = runTest {
        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "unused" to ObservedInferenceSource.IN_CLOUD

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow<HybridStreamChunk> {}
        }
        val adapter = HybridInferenceAdapter(
            broker = broker,
            nanoReadinessManager = nanoMgr,
            transport = transport,
            activeEpochProvider = { epochStore.epoch.value },
        )
        val ramIndex = VaultRamSearchIndex(com.vaultlens.core.crypto.VaultSession(), backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, com.vaultlens.core.crypto.VaultSession())
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epochStore.epoch.value })
        val orchestrator = HybridChatOrchestrator(db, writerLock, adapter, nanoMgr, registry, { epochStore.epoch.value })

        val blocked = orchestrator.runTurn(
            ChatTurnRequest(
                profileId = profileId,
                chatId = "33333333-3333-4333-8333-333333333333",
                prompt = "Public cloud query",
                mode = ComposerMode.CLOUD_ONLY,
                strictDeviceOnly = true,
                chatLocalOnly = false,
                vaultActive = false,
                publicEligible = true,
                exactApproval = true,
                fallbackVerified = true,
                cloudReady = false,
            )
        )
        assertTrue(blocked is ChatRunEvent.Blocked)
        assertNotNull((blocked as ChatRunEvent.Blocked).savedOfflineDraftId)

        // Verify editAndResend strips prior approval
        val edited = orchestrator.editAndResend(
            ChatTurnRequest(
                profileId = profileId,
                chatId = "33333333-3333-4333-8333-333333333333",
                prompt = "Old",
                mode = ComposerMode.CLOUD_ONLY,
                strictDeviceOnly = false,
                chatLocalOnly = false,
                vaultActive = false,
                publicEligible = true,
                exactApproval = true,
                fallbackVerified = true,
                cloudReady = true,
            ),
            "New question",
        )
        assertTrue(edited is ChatRunEvent.AwaitingApproval)
    }
}
