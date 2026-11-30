package com.vaultlens.core.ai

import android.graphics.Bitmap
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
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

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

    private fun createValidPngBytes(width: Int = 16, height: Int = 16): ByteArray {
        val bmp = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val out = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, out)
        bmp.recycle()
        return out.toByteArray()
    }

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

    @Test
    fun `cloud stream emits chunks live before upstream finishes, supports gemini-3_5-flash-lite, and aborts on DeviceOnly toggle`() = runTest {
        deviceOnlyStore.load()
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)

        val statusPort = object : OnDeviceStatusPort {
            override suspend fun checkAvailability() = RawOnDeviceAvailability.UNAVAILABLE
            override fun downloadModel(): Flow<RawModelDownloadEvent> = flow {}
        }
        val nanoMgr = NanoReadinessManager(broker, statusPort)
        nanoMgr.refreshStatus()

        val firstChunkObservedByUi = CompletableDeferred<Unit>()
        val allowSecondChunk = CompletableDeferred<Unit>()

        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.IN_CLOUD

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                emit(HybridStreamChunk("Live token 1 ", ObservedInferenceSource.IN_CLOUD, false))
                // Wait until downstream collector actually receives chunk 1 before emitting chunk 2!
                allowSecondChunk.await()
                emit(HybridStreamChunk("Live token 2", ObservedInferenceSource.IN_CLOUD, true))
            }
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, transport, { epochStore.epoch.value })
        val cloudPolicy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.NEVER, 1L)
        val grant1 = EffectRequest.mint(
            "44444444-4444-4444-8444-444444444444",
            profileId,
            epochStore.epoch.value,
            0L,
            0L,
            EffectKind.CLOUD_AI,
            true,
        )

        val received = mutableListOf<String>()
        adapter.stream(
            HybridInferenceRequest(
                context = makeCtx(),
                requestedMode = RequestedSdkMode.ONLY_IN_CLOUD,
                modelId = "gemini-3.5-flash-lite",
                prompt = "Stream live",
                inputPolicy = cloudPolicy,
            ),
            grant = grant1,
        ).collect { chunk ->
            received.add(chunk.textDelta)
            if (received.size == 1) {
                firstChunkObservedByUi.complete(Unit)
                allowSecondChunk.complete(Unit)
            }
        }
        assertTrue(firstChunkObservedByUi.isCompleted)
        assertEquals(listOf("Live token 1 ", "Live token 2"), received)

        // Deprecated Gemini 2.x model is rejected fail-closed
        var deprecatedRejected = false
        try {
            adapter.generate(
                HybridInferenceRequest(makeCtx(), RequestedSdkMode.ONLY_IN_CLOUD, "gemini-2.5-flash", "hi", cloudPolicy),
                grant = EffectRequest.mint("55555555-5555-4555-8555-555555555555", profileId, epochStore.epoch.value, 0L, 0L, EffectKind.CLOUD_AI, true),
            )
        } catch (e: PolicyDeniedException) {
            deprecatedRejected = e.message == "INVALID_INPUT"
        }
        assertTrue(deprecatedRejected)

        // Entering strict DeviceOnly mid-stream cancels active cloud stream before next chunk
        val strictTransport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.IN_CLOUD

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                emit(HybridStreamChunk("partial", ObservedInferenceSource.IN_CLOUD, false))
                broker.enterStrict(profileId)
                emit(HybridStreamChunk("leaked-after-strict", ObservedInferenceSource.IN_CLOUD, true))
            }
        }
        val strictAdapter = HybridInferenceAdapter(broker, nanoMgr, strictTransport, { epochStore.epoch.value })
        val strictChunks = mutableListOf<String>()
        var strictAborted = false
        try {
            strictAdapter.stream(
                HybridInferenceRequest(
                    context = makeCtx(),
                    requestedMode = RequestedSdkMode.ONLY_IN_CLOUD,
                    modelId = "gemini-3-flash-preview",
                    prompt = "Stream before strict",
                    inputPolicy = cloudPolicy,
                ),
                grant = EffectRequest.mint("66666666-6666-4666-8666-666666666666", profileId, epochStore.epoch.value, 0L, 0L, EffectKind.CLOUD_AI, true),
            ).collect { strictChunks.add(it.textDelta) }
        } catch (_: CancellationException) {
            strictAborted = true
        } catch (_: PolicyDeniedException) {
            strictAborted = true
        }
        assertTrue(strictAborted)
        assertEquals(listOf("partial"), strictChunks)
    }

    @Test
    fun `multimodal imageInput forwards bytes to generateWithImage and streamWithImage, validates real Bitmap, and blocks private images on cloud`() = runTest {
        deviceOnlyStore.load()
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)

        val statusPort = object : OnDeviceStatusPort {
            override suspend fun checkAvailability() = RawOnDeviceAvailability.AVAILABLE
            override fun downloadModel(): Flow<RawModelDownloadEvent> = flow {}
        }
        val nanoMgr = NanoReadinessManager(broker, statusPort)
        nanoMgr.refreshStatus()

        val pngBytes = createValidPngBytes(24, 18)
        val publicImg = LocalImageInput("image/png", pngBytes, 24, 18, isPrivateOrVault = false)
        val decoded = FirebaseHybridTransportPort.decodeValidatedBitmap(publicImg)
        assertNotNull(decoded)
        assertEquals(24, decoded.width)
        assertEquals(18, decoded.height)
        decoded.recycle()

        // Corrupted payload with PNG header fails decode cleanly instead of NPE
        val bogusPng = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x01)
        var decodeRejected = false
        try {
            FirebaseHybridTransportPort.decodeValidatedBitmap(
                LocalImageInput("image/png", bogusPng, 16, 16, isPrivateOrVault = false)
            )
        } catch (e: IllegalArgumentException) {
            decodeRejected = e.message == "INVALID_IMAGE_DECODE"
        }
        assertTrue(decodeRejected)

        val capturedGenImage = AtomicReference<LocalImageInput?>(null)
        val capturedStreamImage = AtomicReference<LocalImageInput?>(null)
        val visionTransport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "text-only" to ObservedInferenceSource.IN_CLOUD

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                emit(HybridStreamChunk("text-only", ObservedInferenceSource.IN_CLOUD, true))
            }

            override suspend fun generateWithImage(
                mode: RequestedSdkMode,
                modelId: String,
                prompt: String,
                imageInput: LocalImageInput,
            ): Pair<String, ObservedInferenceSource> {
                capturedGenImage.set(imageInput)
                return "vision-gen" to ObservedInferenceSource.IN_CLOUD
            }

            override fun streamWithImage(
                mode: RequestedSdkMode,
                modelId: String,
                prompt: String,
                imageInput: LocalImageInput,
            ): Flow<HybridStreamChunk> = flow {
                capturedStreamImage.set(imageInput)
                emit(HybridStreamChunk("vision-stream", ObservedInferenceSource.IN_CLOUD, true))
            }
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, visionTransport, { epochStore.epoch.value })
        val cloudPolicy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.NEVER, 1L)

        val genRes = adapter.generate(
            HybridInferenceRequest(
                context = makeCtx(),
                requestedMode = RequestedSdkMode.ONLY_IN_CLOUD,
                modelId = "gemini-3.1-pro-preview",
                prompt = "Describe chart",
                inputPolicy = cloudPolicy,
                imageInput = publicImg,
            ),
            grant = EffectRequest.mint("77777777-7777-4777-8777-777777777777", profileId, epochStore.epoch.value, 0L, 0L, EffectKind.CLOUD_AI, true),
        )
        assertEquals("vision-gen", genRes.text)
        assertArrayEquals(pngBytes, capturedGenImage.get()!!.bytes)

        val streamedText = StringBuilder()
        adapter.stream(
            HybridInferenceRequest(
                context = makeCtx(),
                requestedMode = RequestedSdkMode.ONLY_IN_CLOUD,
                modelId = "gemini-3-flash-preview",
                prompt = "Read whiteboard",
                inputPolicy = cloudPolicy,
                imageInput = publicImg,
            ),
            grant = EffectRequest.mint("88888888-8888-4888-8888-888888888888", profileId, epochStore.epoch.value, 0L, 0L, EffectKind.CLOUD_AI, true),
        ).collect { streamedText.append(it.textDelta) }
        assertEquals("vision-stream", streamedText.toString())
        assertArrayEquals(pngBytes, capturedStreamImage.get()!!.bytes)

        // Private/Vault image is strictly blocked from cloud/prefer modes even if inputPolicy says APPROVED_CLOUD
        val privateImg = LocalImageInput("image/png", pngBytes, 24, 18, isPrivateOrVault = true)
        var privateBlocked = false
        try {
            adapter.generate(
                HybridInferenceRequest(
                    context = makeCtx(),
                    requestedMode = RequestedSdkMode.ONLY_IN_CLOUD,
                    modelId = "gemini-3-flash-preview",
                    prompt = "Leak attempt",
                    inputPolicy = cloudPolicy,
                    imageInput = privateImg,
                ),
                grant = EffectRequest.mint("99999999-9999-4999-8999-999999999999", profileId, epochStore.epoch.value, 0L, 0L, EffectKind.CLOUD_AI, true),
            )
        } catch (e: PolicyDeniedException) {
            privateBlocked = e.message == "POLICY_DENIED"
        }
        assertTrue(privateBlocked)
    }

    @Test
    fun `ONLY_ON_DEVICE stream allows empty UNKNOWN metadata chunk but rejects non-empty UNKNOWN, IN_CLOUD, and UNKNOWN generate`() = runTest {
        deviceOnlyStore.load()
        val statusPort = object : OnDeviceStatusPort {
            override suspend fun checkAvailability() = RawOnDeviceAvailability.AVAILABLE
            override fun downloadModel(): Flow<RawModelDownloadEvent> = flow {}
        }
        val nanoMgr = NanoReadinessManager(broker, statusPort)
        assertEquals(NanoReadinessState.Ready, nanoMgr.refreshStatus())

        val normalPolicy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L)

        // 1) Trailing empty UNKNOWN metadata chunk is skipped without aborting ONLY_ON_DEVICE stream
        val trailingMetadataTransport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "" to ObservedInferenceSource.UNKNOWN

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                emit(HybridStreamChunk("On-device ", ObservedInferenceSource.ON_DEVICE, false))
                emit(HybridStreamChunk("answer", ObservedInferenceSource.ON_DEVICE, false))
                emit(HybridStreamChunk("", ObservedInferenceSource.UNKNOWN, true))
            }
        }
        val metadataAdapter = HybridInferenceAdapter(broker, nanoMgr, trailingMetadataTransport, { epochStore.epoch.value })
        val streamedChunks = mutableListOf<HybridStreamChunk>()
        metadataAdapter.stream(
            HybridInferenceRequest(makeCtx(), RequestedSdkMode.ONLY_ON_DEVICE, "gemini-3-flash-preview", "hi", normalPolicy)
        ).collect { streamedChunks.add(it) }
        assertEquals(2, streamedChunks.size)
        assertEquals("On-device answer", streamedChunks.joinToString("") { it.textDelta })
        assertTrue(streamedChunks.all { it.observedSource == ObservedInferenceSource.ON_DEVICE })

        // generate() still rejects UNKNOWN source
        var generateUnknownDenied = false
        try {
            metadataAdapter.generate(
                HybridInferenceRequest(makeCtx(), RequestedSdkMode.ONLY_ON_DEVICE, "gemini-3-flash-preview", "hi", normalPolicy)
            )
        } catch (e: PolicyDeniedException) {
            generateUnknownDenied = e.message == "POLICY_DENIED"
        }
        assertTrue(generateUnknownDenied)

        // 2) Non-empty UNKNOWN chunk in stream still throws POLICY_DENIED
        val nonEmptyUnknownTransport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.ON_DEVICE

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                emit(HybridStreamChunk("partial", ObservedInferenceSource.ON_DEVICE, false))
                emit(HybridStreamChunk("unverified-text", ObservedInferenceSource.UNKNOWN, false))
            }
        }
        val nonEmptyUnknownAdapter = HybridInferenceAdapter(broker, nanoMgr, nonEmptyUnknownTransport, { epochStore.epoch.value })
        var nonEmptyUnknownDenied = false
        try {
            nonEmptyUnknownAdapter.stream(
                HybridInferenceRequest(makeCtx(), RequestedSdkMode.ONLY_ON_DEVICE, "gemini-3-flash-preview", "hi", normalPolicy)
            ).collect {}
        } catch (e: PolicyDeniedException) {
            nonEmptyUnknownDenied = e.message == "POLICY_DENIED"
        }
        assertTrue(nonEmptyUnknownDenied)

        // 3) Empty or non-empty IN_CLOUD chunk in ONLY_ON_DEVICE stream always throws POLICY_DENIED
        val emptyCloudTransport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.ON_DEVICE

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                emit(HybridStreamChunk("", ObservedInferenceSource.IN_CLOUD, true))
            }
        }
        val emptyCloudAdapter = HybridInferenceAdapter(broker, nanoMgr, emptyCloudTransport, { epochStore.epoch.value })
        var emptyCloudDenied = false
        try {
            emptyCloudAdapter.stream(
                HybridInferenceRequest(makeCtx(), RequestedSdkMode.ONLY_ON_DEVICE, "gemini-3-flash-preview", "hi", normalPolicy)
            ).collect {}
        } catch (e: PolicyDeniedException) {
            emptyCloudDenied = e.message == "POLICY_DENIED"
        }
        assertTrue(emptyCloudDenied)
    }

    @Test
    fun `supports Nov 2026 Gemini 4 and 3_8 models and keeps allowlists synchronized`() = runTest {
        assertEquals(RemoteRoutingConfig.ALLOWED_CLOUD_MODELS, HybridInferenceAdapter.ALLOWED_CLOUD_MODELS)
        val expectedModels = setOf(
            "gemini-4-hydrogen",
            "gemini-4-neon",
            "gemini-4-carbon",
            "gemini-4-argon",
            "gemini-3.8-flash",
            "gemini-3.5-flash-lite",
            "gemini-3-flash-preview",
            "gemini-3.1-pro-preview",
            "gemini-3.1-flash-lite-preview",
        )
        assertEquals(expectedModels, HybridInferenceAdapter.ALLOWED_CLOUD_MODELS)

        deviceOnlyStore.load()
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)

        val statusPort = object : OnDeviceStatusPort {
            override suspend fun checkAvailability() = RawOnDeviceAvailability.UNAVAILABLE
            override fun downloadModel(): Flow<RawModelDownloadEvent> = flow {}
        }
        val nanoMgr = NanoReadinessManager(broker, statusPort)
        nanoMgr.refreshStatus()

        val observedModelIds = mutableListOf<String>()
        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String): Pair<String, ObservedInferenceSource> {
                observedModelIds.add(modelId)
                return "ack-$modelId" to ObservedInferenceSource.IN_CLOUD
            }

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String): Flow<HybridStreamChunk> = flow {
                observedModelIds.add(modelId)
                emit(HybridStreamChunk("stream-$modelId", ObservedInferenceSource.IN_CLOUD, true))
            }
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, transport, { epochStore.epoch.value })
        val cloudPolicy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.NEVER, 1L)

        for ((idx, modelId) in listOf("gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-4-argon", "gemini-3.8-flash").withIndex()) {
            val grant = EffectRequest.mint(
                "a0000000-0000-4000-8000-00000000000${idx + 1}",
                profileId,
                epochStore.epoch.value,
                0L,
                0L,
                EffectKind.CLOUD_AI,
                true,
            )
            val res = adapter.generate(
                HybridInferenceRequest(makeCtx(), RequestedSdkMode.ONLY_IN_CLOUD, modelId, "ping", cloudPolicy),
                grant = grant,
            )
            assertEquals("ack-$modelId", res.text)
        }
        assertEquals(
            listOf("gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon", "gemini-4-argon", "gemini-3.8-flash"),
            observedModelIds,
        )
    }
}
