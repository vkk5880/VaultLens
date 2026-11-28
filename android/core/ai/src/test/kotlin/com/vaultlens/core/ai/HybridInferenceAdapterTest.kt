package com.vaultlens.core.ai

import androidx.room.Room
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.OperationContext
import com.vaultlens.core.contracts.OperationPurpose
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.policy.DeviceOnlyStore
import com.vaultlens.core.policy.EffectKind
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class HybridInferenceAdapterTest {

    private lateinit var db: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var epochStore: PolicyEpochStore
    private lateinit var deviceOnlyStore: DeviceOnlyStore
    private lateinit var broker: NetworkAdmissionBroker

    private val profileId = "11111111-1111-4111-8111-111111111111"

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        writerLock = ProfileWriterLock()
        epochStore = PolicyEpochStore(db, writerLock)
        deviceOnlyStore = DeviceOnlyStore(db, writerLock)
        broker = NetworkAdmissionBroker(deviceOnlyStore, epochStore)
    }

    @After
    fun tearDown() {
        db.close()
    }

    private fun makeCtx() = OperationContext(
        operationId = "22222222-2222-4222-8222-222222222222",
        profileId = profileId,
        policyEpoch = epochStore.epoch.value,
        configVersion = 1L,
        capabilityVersion = 1L,
        purpose = OperationPurpose.INFER,
    )

    @Test
    fun `ONLY_ON_DEVICE works offline without broker permit when Nano Ready, while PREFER and CLOUD require EffectRequest`() = runTest {
        deviceOnlyStore.load()
        val statusPort = object : OnDeviceStatusPort {
            override suspend fun checkAvailability() = RawOnDeviceAvailability.AVAILABLE
            override fun downloadModel(): Flow<RawModelDownloadEvent> = flow {}
        }
        val nanoMgr = NanoReadinessManager(broker, statusPort)
        assertEquals(NanoReadinessState.Ready, nanoMgr.refreshStatus())

        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "local-answer" to ObservedInferenceSource.ON_DEVICE

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                emit(HybridStreamChunk("local", ObservedInferenceSource.ON_DEVICE, true))
            }
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, transport, { epochStore.epoch.value })
        val vaultPolicy = RecordPolicy(StorageTier.VAULT, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.NEVER, 1L)
        val cloudPolicy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.NEVER, 1L)

        // Works offline in DeviceOnly with VAULT input under ONLY_ON_DEVICE
        val res = adapter.generate(
            HybridInferenceRequest(makeCtx(), RequestedSdkMode.ONLY_ON_DEVICE, "gemini-3-flash-preview", "hello", vaultPolicy)
        )
        assertEquals(ObservedInferenceSource.ON_DEVICE, res.observedSource)

        // PREFER_ON_DEVICE fails closed without EffectRequest AND rejects VAULT input
        var vaultPreferDenied = false
        try {
            adapter.generate(
                HybridInferenceRequest(makeCtx(), RequestedSdkMode.PREFER_ON_DEVICE, "gemini-3-flash-preview", "hello", vaultPolicy)
            )
        } catch (e: PolicyDeniedException) {
            vaultPreferDenied = e.message == "POLICY_DENIED"
        }
        assertTrue(vaultPreferDenied)

        var missingGrantDenied = false
        try {
            adapter.generate(
                HybridInferenceRequest(makeCtx(), RequestedSdkMode.ONLY_IN_CLOUD, "gemini-3-flash-preview", "hello", cloudPolicy),
                grant = null,
            )
        } catch (e: PolicyDeniedException) {
            missingGrantDenied = e.message == "POLICY_DENIED"
        }
        assertTrue(missingGrantDenied)
    }

    @Test
    fun `unexpected IN_CLOUD source under ONLY_ON_DEVICE throws POLICY_DENIED and Nano download blocks in DeviceOnly`() = runTest {
        deviceOnlyStore.load()
        val downloadCalls = AtomicInteger(0)
        val statusPort = object : OnDeviceStatusPort {
            override suspend fun checkAvailability() = RawOnDeviceAvailability.AVAILABLE
            override fun downloadModel(): Flow<RawModelDownloadEvent> = flow {
                downloadCalls.incrementAndGet()
                emit(RawModelDownloadEvent.Completed)
            }
        }
        val nanoMgr = NanoReadinessManager(broker, statusPort)
        nanoMgr.refreshStatus()

        val dlGrant = EffectRequest.mint(
            "33333333-3333-4333-8333-333333333333",
            profileId,
            epochStore.epoch.value,
            0L,
            0L,
            EffectKind.USER_TRANSFER,
            true,
        )
        var dlBlocked = false
        try {
            nanoMgr.prepareOnDeviceModel(dlGrant)
        } catch (e: PolicyDeniedException) {
            dlBlocked = e.message == "POLICY_DENIED"
        }
        assertTrue(dlBlocked)
        assertEquals(0, downloadCalls.get())

        val lyingTransport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "cloud-leak" to ObservedInferenceSource.IN_CLOUD

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow<HybridStreamChunk> {}
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, lyingTransport, { epochStore.epoch.value })
        val normalPolicy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L)
        var sourceDenied = false
        try {
            adapter.generate(
                HybridInferenceRequest(makeCtx(), RequestedSdkMode.ONLY_ON_DEVICE, "gemini-3-flash-preview", "hi", normalPolicy)
            )
        } catch (e: PolicyDeniedException) {
            sourceDenied = e.message == "POLICY_DENIED"
        }
        assertTrue(sourceDenied)
    }

    @Test
    fun `coroutine cancellation or epoch bump stops stream emission immediately`() = runTest {
        deviceOnlyStore.load()
        val statusPort = object : OnDeviceStatusPort {
            override suspend fun checkAvailability() = RawOnDeviceAvailability.AVAILABLE
            override fun downloadModel(): Flow<RawModelDownloadEvent> = flow {}
        }
        val nanoMgr = NanoReadinessManager(broker, statusPort)
        nanoMgr.refreshStatus()

        val cancelled = AtomicBoolean(false)
        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.ON_DEVICE

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                emit(HybridStreamChunk("chunk1", ObservedInferenceSource.ON_DEVICE, false))
                cancelled.set(true)
                emit(HybridStreamChunk("chunk2", ObservedInferenceSource.ON_DEVICE, true))
            }
        }
        val adapter = HybridInferenceAdapter(
            broker = broker,
            nanoReadinessManager = nanoMgr,
            transport = transport,
            activeEpochProvider = { epochStore.epoch.value },
            isCancelledProvider = { cancelled.get() },
        )
        val chunks = mutableListOf<String>()
        var stopped = false
        try {
            adapter.stream(
                HybridInferenceRequest(
                    makeCtx(),
                    RequestedSdkMode.ONLY_ON_DEVICE,
                    "gemini-3-flash-preview",
                    "hi",
                    RecordPolicy(StorageTier.NORMAL, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L),
                )
            ).collect { chunks.add(it.textDelta) }
        } catch (_: CancellationException) {
            stopped = true
        }
        assertTrue(stopped)
        assertEquals(listOf("chunk1"), chunks)
    }
}
