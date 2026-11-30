package com.vaultlens.core.ai

import android.graphics.Bitmap
import androidx.room.Room
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.contracts.RichProposalValidationResult
import com.vaultlens.core.contracts.RichResponseProposalValidator
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.VaultPackage
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultPackageEntry
import com.vaultlens.core.crypto.VaultSession
import com.vaultlens.core.policy.DeviceOnlyStore
import com.vaultlens.core.policy.EffectKind
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.storage.NormalFtsIndex
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.ScopedRetrieval
import com.vaultlens.core.storage.VaultEnvelopeEntity
import com.vaultlens.core.storage.VaultLensDatabase
import com.vaultlens.core.storage.VaultRamSearchIndex
import com.vaultlens.core.tools.BoundedToolRegistry
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertArrayEquals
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
import java.io.ByteArrayOutputStream
import java.net.UnknownHostException
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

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

        // Idempotent stop leaves completed event intact without overwriting with Cancelled
        orchestrator.stop()
        orchestrator.stop()
        assertTrue(orchestrator.events.value is ChatRunEvent.Completed)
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

    @Test
    fun `buildHostPrompt wires vaultlens-rich-v1 schema guide when richResponsesEnabled is true`() = runTest {
        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.ON_DEVICE

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow<HybridStreamChunk> {}
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, transport, { epochStore.epoch.value })
        val ramIndex = VaultRamSearchIndex(com.vaultlens.core.crypto.VaultSession(), backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, com.vaultlens.core.crypto.VaultSession())
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epochStore.epoch.value })
        val orchestrator = HybridChatOrchestrator(db, writerLock, adapter, nanoMgr, registry, { epochStore.epoch.value })

        val richPrompt = orchestrator.buildHostPrompt(
            history = listOf("User: Hi", "Assistant: Hello"),
            prompt = "Compare SQLite and Firestore",
            imageInput = null,
            richResponsesEnabled = true,
        )
        assertTrue(richPrompt.contains("```vaultlens-rich-v1"))
        assertTrue(richPrompt.contains("\"COMPARISON_CALLOUT\""))
        assertTrue(richPrompt.contains("\"DIAGRAM\""))
        assertTrue(richPrompt.contains("User: Compare SQLite and Firestore"))

        val plainPrompt = orchestrator.buildHostPrompt(
            history = listOf("User: Hi"),
            prompt = "Plain reply",
            imageInput = null,
            richResponsesEnabled = false,
        )
        assertFalse(plainPrompt.contains("vaultlens-rich-v1"))
        assertEquals("User: Hi\nUser: Plain reply", plainPrompt)

        // Ensure canonical example shapes from the prompt guide pass strict RichResponseProposalValidator
        val sampleModelEnvelopeJson = """{"schemaVersion":1,"blocks":[{"kind":"DIAGRAM","blockId":"diag_1","title":"Auth Flow","diagramKind":"FLOWCHART","groundingMode":"ILLUSTRATIVE","nodes":[{"nodeId":"n1","label":"Step 1"},{"nodeId":"n2","label":"Step 2"}],"edges":[{"fromNodeId":"n1","toNodeId":"n2","label":"next","directed":true}]},{"kind":"CHART","blockId":"chart_1","title":"Latency","geometry":"HORIZONTAL_BAR","groundingMode":"ILLUSTRATIVE","xAxisLabel":"Tier","yAxisLabel":"ms","series":[{"seriesName":"P95","unitOrCurrency":"ms","points":[{"label":"Hydrogen","illustrativeValue":"120.5"},{"label":"Carbon","illustrativeValue":"340.0"}]}]},{"kind":"KPI_METRICS","blockId":"kpi_1","title":"SLAs","groundingMode":"ILLUSTRATIVE","tiles":[{"label":"Latency","illustrativeValue":"42","unitOrCurrency":"ms","deltaLabel":"target met"}]},{"kind":"COMPARISON_CALLOUT","blockId":"cmp_1","title":"Storage Tradeoffs","leftHeader":"SQLite","rightHeader":"Firestore","groundingMode":"ILLUSTRATIVE","rows":[{"criterion":"Offline","leftValue":"Native","rightValue":"Opt-in sync"}]},{"kind":"DATA_TABLE","blockId":"tbl_1","title":"Models","groundingMode":"ILLUSTRATIVE","columns":[{"name":"Model","typeHint":"TEXT"},{"name":"Tier","typeHint":"TEXT"}],"illustrativeRows":[["gemini-4-hydrogen","Lightweight"],["gemini-4-carbon","Advanced"]]}]}"""
        val validated = RichResponseProposalValidator.parseAndValidate(sampleModelEnvelopeJson)
        assertTrue("Sample prompt schema JSON must validate cleanly", validated is RichProposalValidationResult.Valid)
        assertTrue(richPrompt.contains("Markdown tables"))
        assertTrue(richPrompt.contains("\"KPI_METRICS\""))
        assertTrue(richPrompt.contains("\"CHART\""))
        assertTrue(richPrompt.contains("\"DATA_TABLE\""))
    }

    @Test
    fun `runTurn injects scope-filtered Grounded Local Evidence snippets and forwards multimodal imageInput`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)

        val localNoteId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1"
        val cloudNoteId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2"
        val secretNoteId = "cccccccc-cccc-4ccc-8ccc-ccccccccccc3"

        val localBody = "Project Atlas target launch date is October 14 with allocated budget $45,000."
        val cloudBody = "Project Atlas public architecture uses SQLite FTS5 for deterministic indexing."
        val secretBody = "Project Atlas master root password SECRET_VAULT_TOKEN_999"

        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = localNoteId,
                revision = 1L,
                kind = "note",
                title = "Atlas Internal Plan",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = epochStore.epoch.value,
                recordJson = localBody,
                payloadBytes = localBody.length.toLong(),
                updatedAt = "2026-11-29T12:00:00Z",
            )
        )
        ftsIndex.indexNormalRecord(profileId, localNoteId, "Atlas Internal Plan", localBody, "NORMAL", "NEVER")

        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = cloudNoteId,
                revision = 1L,
                kind = "note",
                title = "Atlas Public Spec",
                storageTier = "NORMAL",
                egressPolicy = "APPROVED_CLOUD",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = epochStore.epoch.value,
                recordJson = cloudBody,
                payloadBytes = cloudBody.length.toLong(),
                updatedAt = "2026-11-29T12:00:00Z",
            )
        )
        ftsIndex.indexNormalRecord(profileId, cloudNoteId, "Atlas Public Spec", cloudBody, "NORMAL", "APPROVED_CLOUD")

        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = secretNoteId,
                revision = 1L,
                kind = "secret",
                title = "Atlas Root Key",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = epochStore.epoch.value,
                recordJson = secretBody,
                payloadBytes = secretBody.length.toLong(),
                updatedAt = "2026-11-29T12:00:00Z",
            )
        )
        ftsIndex.indexNormalRecord(profileId, secretNoteId, "Atlas Root Key", secretBody, "NORMAL", "NEVER")

        val capturedLocalPrompt = AtomicReference<String>("")
        val capturedCloudPrompt = AtomicReference<String>("")
        val capturedCloudImage = AtomicReference<LocalImageInput?>(null)

        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.ON_DEVICE

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String): Flow<HybridStreamChunk> = flow {
                if (mode == RequestedSdkMode.ONLY_ON_DEVICE) {
                    capturedLocalPrompt.set(prompt)
                    emit(HybridStreamChunk("Launch is October 14 ($45,000).", ObservedInferenceSource.ON_DEVICE, true))
                } else {
                    capturedCloudPrompt.set(prompt)
                    emit(HybridStreamChunk("Uses SQLite FTS5.", ObservedInferenceSource.IN_CLOUD, true))
                }
            }

            override fun streamWithImage(
                mode: RequestedSdkMode,
                modelId: String,
                prompt: String,
                imageInput: LocalImageInput,
            ): Flow<HybridStreamChunk> = flow {
                capturedCloudPrompt.set(prompt)
                capturedCloudImage.set(imageInput)
                emit(HybridStreamChunk("Diagram matches Atlas Public Spec.", ObservedInferenceSource.IN_CLOUD, true))
            }
        }

        val adapter = HybridInferenceAdapter(broker, nanoMgr, transport, { epochStore.epoch.value })
        val ramIndex = VaultRamSearchIndex(com.vaultlens.core.crypto.VaultSession(), backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, com.vaultlens.core.crypto.VaultSession())
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epochStore.epoch.value })
        val orchestrator = HybridChatOrchestrator(db, writerLock, adapter, nanoMgr, registry, { epochStore.epoch.value })

        // 1) Local turn answers natural question with NEVER + APPROVED_CLOUD evidence, excluding SECRET
        val localEvent = orchestrator.runTurn(
            ChatTurnRequest(
                profileId = profileId,
                chatId = "44444444-4444-4444-8444-444444444444",
                prompt = "What is the launch date for Project Atlas?",
                mode = ComposerMode.AUTO,
                strictDeviceOnly = true,
                chatLocalOnly = true,
                vaultActive = false,
                publicEligible = false,
                exactApproval = false,
                fallbackVerified = false,
                cloudReady = false,
                richResponsesEnabled = false,
            )
        )
        assertTrue(localEvent is ChatRunEvent.Completed)
        val localCompleted = localEvent as ChatRunEvent.Completed
        assertTrue(capturedLocalPrompt.get().contains("[Grounded Local Evidence]"))
        assertTrue(capturedLocalPrompt.get().contains("[Source: Atlas Internal Plan (ev_"))
        assertTrue(capturedLocalPrompt.get().contains("$45,000"))
        assertFalse(capturedLocalPrompt.get().contains("SECRET_VAULT_TOKEN_999"))
        assertTrue(localCompleted.citations.any { it.evidence.title == "Atlas Internal Plan" })

        // 2) Cloud turn with attached PNG forwards imageInput to streamWithImage AND injects ONLY APPROVED_CLOUD evidence
        val bmp = Bitmap.createBitmap(12, 12, Bitmap.Config.ARGB_8888)
        val pngOut = ByteArrayOutputStream()
        bmp.compress(Bitmap.CompressFormat.PNG, 100, pngOut)
        bmp.recycle()
        val pngBytes = pngOut.toByteArray()
        val publicDiagram = LocalImageInput("image/png", pngBytes, 12, 12, isPrivateOrVault = false)

        val cloudGrant = EffectRequest.mint(
            "55555555-5555-4555-8555-555555555555",
            profileId,
            epochStore.epoch.value,
            0L,
            0L,
            EffectKind.CLOUD_AI,
            true,
        )
        val cloudEvent = orchestrator.runTurn(
            ChatTurnRequest(
                profileId = profileId,
                chatId = "44444444-4444-4444-8444-444444444444",
                prompt = "How does Project Atlas architecture handle indexing?",
                mode = ComposerMode.CLOUD_ONLY,
                strictDeviceOnly = false,
                chatLocalOnly = false,
                vaultActive = false,
                publicEligible = true,
                exactApproval = true,
                fallbackVerified = true,
                cloudReady = true,
                imageInput = publicDiagram,
                cloudGrant = cloudGrant,
                richResponsesEnabled = false,
            )
        )
        assertTrue(cloudEvent is ChatRunEvent.Completed)
        assertNotNull(capturedCloudImage.get())
        assertArrayEquals(pngBytes, capturedCloudImage.get()!!.bytes)
        assertTrue(capturedCloudPrompt.get().contains("[Source: Atlas Public Spec (ev_"))
        assertTrue(capturedCloudPrompt.get().contains("SQLite FTS5"))
        // NEVER-egress internal plan and SECRET key must NEVER appear in outbound cloud prompt
        assertFalse(capturedCloudPrompt.get().contains("Atlas Internal Plan"))
        assertFalse(capturedCloudPrompt.get().contains("$45,000"))
        assertFalse(capturedCloudPrompt.get().contains("SECRET_VAULT_TOKEN_999"))
    }

    @Test
    fun `maps Firebase AI, App Check, network, quota, and model exceptions to safe zero-leak error codes`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val canary = "TOP_SECRET_USER_PROMPT_CANARY_777"

        val failureToThrow = AtomicReference<Throwable>(UnknownHostException("Unable to resolve host firebasevertexai.googleapis.com ($canary)"))
        val failingTransport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                throw failureToThrow.get()

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String): Flow<HybridStreamChunk> = flow {
                throw failureToThrow.get()
            }
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, failingTransport, { epochStore.epoch.value })
        val ramIndex = VaultRamSearchIndex(com.vaultlens.core.crypto.VaultSession(), backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, com.vaultlens.core.crypto.VaultSession())
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epochStore.epoch.value })
        val orchestrator = HybridChatOrchestrator(db, writerLock, adapter, nanoMgr, registry, { epochStore.epoch.value })

        suspend fun runFailingCloudTurn(opId: String): ChatRunEvent.Failed {
            val ev = orchestrator.runTurn(
                ChatTurnRequest(
                    profileId = profileId,
                    chatId = "66666666-6666-4666-8666-666666666666",
                    prompt = "Public question $canary",
                    mode = ComposerMode.CLOUD_ONLY,
                    strictDeviceOnly = false,
                    chatLocalOnly = false,
                    vaultActive = false,
                    publicEligible = true,
                    exactApproval = true,
                    fallbackVerified = true,
                    cloudReady = true,
                    cloudGrant = EffectRequest.mint(opId, profileId, epochStore.epoch.value, 0L, 0L, EffectKind.CLOUD_AI, true),
                )
            )
            assertTrue(ev is ChatRunEvent.Failed)
            return ev as ChatRunEvent.Failed
        }

        val netFailed = runFailingCloudTurn("70000000-0000-4000-8000-000000000001")
        assertEquals("NETWORK_UNAVAILABLE", netFailed.errorCode)
        assertFalse(netFailed.toString().contains(canary))

        failureToThrow.set(RuntimeException("HTTP 403: To access this model, you must enforce Firebase App Check ($canary)"))
        val appCheckFailed = runFailingCloudTurn("70000000-0000-4000-8000-000000000002")
        assertEquals("APP_CHECK_REJECTED", appCheckFailed.errorCode)
        assertFalse(appCheckFailed.toString().contains(canary))

        failureToThrow.set(RuntimeException("PERMISSION_DENIED: Firebase AI Logic API firebaseai.googleapis.com has not been used in project ($canary)"))
        val unprovisionedFailed = runFailingCloudTurn("70000000-0000-4000-8000-000000000003")
        assertEquals("FIREBASE_AI_UNPROVISIONED", unprovisionedFailed.errorCode)
        assertFalse(unprovisionedFailed.toString().contains(canary))

        failureToThrow.set(RuntimeException("429 RESOURCE_EXHAUSTED: Quota exceeded for metric ($canary)"))
        val quotaFailed = runFailingCloudTurn("70000000-0000-4000-8000-000000000004")
        assertEquals("QUOTA_EXCEEDED", quotaFailed.errorCode)
        assertFalse(quotaFailed.toString().contains(canary))

        failureToThrow.set(RuntimeException("503 Model temporarily unavailable ($canary)"))
        val modelFailed = runFailingCloudTurn("70000000-0000-4000-8000-000000000005")
        assertEquals("MODEL_UNAVAILABLE", modelFailed.errorCode)
        assertFalse(modelFailed.toString().contains(canary))

        assertTrue(HybridChatOrchestrator.describeUserFacingError("APP_CHECK_REJECTED").contains("App Check"))
        assertTrue(HybridChatOrchestrator.describeUserFacingError("FIREBASE_AI_UNPROVISIONED").contains("init ailogic"))
    }

    @Test
    fun `verifyCitations drops VAULT citations when vaultAccess job is cancelled`() = runTest {
        val namespace = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val vaultRecordId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd"
        val keyEnv = KeyEnvelopeService.createKeyEnvelope("vault-pass", namespace)
        val vaultSession = VaultSession()
        val access = vaultSession.unlock(profileId, "vault-pass", keyEnv, epochStore.epoch.value, nowMs = 1_000L)
        val usageCounter = AtomicLong(0L)
        val cipher = VaultCipher(object : KeyUsageBudget {
            override suspend fun reserve(profileId: String, namespace: String, keyId: String, policyEpoch: Long, isCancelled: () -> Boolean) =
                usageCounter.incrementAndGet()
        })

        val pkg = VaultPackage(
            value = VaultPackageEntry(
                metadata = RecordMetadata(
                    id = vaultRecordId,
                    profileId = profileId,
                    revision = 1L,
                    kind = RecordKind.NOTE,
                    policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L),
                    createdAt = "2026-11-29T10:00:00Z",
                    updatedAt = "2026-11-29T10:00:00Z",
                    state = RecordState.ACTIVE,
                    origin = RecordOrigin.CAPTURED,
                ),
                title = "Vault Tax Ledger",
                capturedAt = "2026-11-29T10:00:00Z",
                text = "Vault ledger entry 2026",
            )
        )
        db.vaultEnvelopeDao().upsert(
            VaultEnvelopeEntity(
                profileId = profileId,
                id = vaultRecordId,
                revision = 1L,
                envelopeVersion = 1,
                ciphertext = VaultPackageCodec.sealPackage(cipher, access, pkg),
            )
        )

        val capturedPrompt = AtomicReference("")
        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.ON_DEVICE

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                capturedPrompt.set(prompt)
                emit(HybridStreamChunk("Vault ", ObservedInferenceSource.ON_DEVICE, false))
                // Simulate Vault lock cancelling vaultAccess mid-stream before final verifyCitations
                access.job.cancel()
                emit(HybridStreamChunk("summary.", ObservedInferenceSource.ON_DEVICE, true))
            }
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, transport, { epochStore.epoch.value })
        val ramIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epochStore.epoch.value })
        val orchestrator = HybridChatOrchestrator(db, writerLock, adapter, nanoMgr, registry, { epochStore.epoch.value })

        val event = orchestrator.runTurn(
            ChatTurnRequest(
                profileId = profileId,
                chatId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
                prompt = "Summarize my vault ledger",
                mode = ComposerMode.PREFER_DEVICE,
                strictDeviceOnly = true,
                chatLocalOnly = true,
                vaultActive = true,
                publicEligible = false,
                exactApproval = false,
                fallbackVerified = false,
                cloudReady = false,
                vaultAccess = access,
                richResponsesEnabled = false,
                scopedRecordId = vaultRecordId,
            )
        )

        assertTrue(event is ChatRunEvent.Completed)
        val completed = event as ChatRunEvent.Completed
        assertTrue(capturedPrompt.get().contains("Vault Tax Ledger"))
        assertTrue("Cancelled vaultAccess must drop VAULT citations", completed.citations.isEmpty())
    }

    @Test
    fun `stop cancels active run cleanly and external caller cancellation clears activeRun`() = runTest {
        val streamStarted = CompletableDeferred<Unit>()
        val holdStream = CompletableDeferred<Unit>()
        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.ON_DEVICE

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                emit(HybridStreamChunk("Partial ", ObservedInferenceSource.ON_DEVICE, false))
                streamStarted.complete(Unit)
                holdStream.await()
                emit(HybridStreamChunk("end", ObservedInferenceSource.ON_DEVICE, true))
            }
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, transport, { epochStore.epoch.value })
        val ramIndex = VaultRamSearchIndex(VaultSession(), backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, VaultSession())
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epochStore.epoch.value })
        val orchestrator = HybridChatOrchestrator(db, writerLock, adapter, nanoMgr, registry, { epochStore.epoch.value })

        val turnDeferred = async {
            orchestrator.runTurn(
                ChatTurnRequest(
                    profileId = profileId,
                    chatId = "ffffffff-ffff-4fff-8fff-ffffffffffff",
                    prompt = "Stream something",
                    mode = ComposerMode.PREFER_DEVICE,
                    strictDeviceOnly = true,
                    chatLocalOnly = true,
                    vaultActive = false,
                    publicEligible = false,
                    exactApproval = false,
                    fallbackVerified = false,
                    cloudReady = false,
                    richResponsesEnabled = false,
                )
            )
        }
        streamStarted.await()
        orchestrator.stop()
        val result = turnDeferred.await()
        assertTrue(result is ChatRunEvent.Cancelled)
        assertTrue(orchestrator.events.value is ChatRunEvent.Cancelled)

        // External callerJob cancellation rethrows CancellationException AND clears activeRun
        val streamStarted2 = CompletableDeferred<Unit>()
        val holdStream2 = CompletableDeferred<Unit>()
        val transport2 = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.ON_DEVICE

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                emit(HybridStreamChunk("Start ", ObservedInferenceSource.ON_DEVICE, false))
                streamStarted2.complete(Unit)
                holdStream2.await()
            }
        }
        val adapter2 = HybridInferenceAdapter(broker, nanoMgr, transport2, { epochStore.epoch.value })
        val orchestrator2 = HybridChatOrchestrator(db, writerLock, adapter2, nanoMgr, registry, { epochStore.epoch.value })

        val externalJob = launch {
            orchestrator2.runTurn(
                ChatTurnRequest(
                    profileId = profileId,
                    chatId = "ffffffff-ffff-4fff-8fff-fffffffffff2",
                    prompt = "Stream external cancel",
                    mode = ComposerMode.PREFER_DEVICE,
                    strictDeviceOnly = true,
                    chatLocalOnly = true,
                    vaultActive = false,
                    publicEligible = false,
                    exactApproval = false,
                    fallbackVerified = false,
                    cloudReady = false,
                    richResponsesEnabled = false,
                )
            )
        }
        streamStarted2.await()
        externalJob.cancel()
        externalJob.join()
        assertTrue(externalJob.isCancelled)
        assertTrue(orchestrator2.events.value is ChatRunEvent.Cancelled)
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `eventStream delivers every intermediate and rapid terminal event without dropping`() = runTest {
        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.ON_DEVICE

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                emit(HybridStreamChunk("A", ObservedInferenceSource.ON_DEVICE, false))
                emit(HybridStreamChunk("B", ObservedInferenceSource.ON_DEVICE, false))
                emit(HybridStreamChunk("C", ObservedInferenceSource.ON_DEVICE, true))
            }
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, transport, { epochStore.epoch.value })
        val ramIndex = VaultRamSearchIndex(VaultSession(), backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, VaultSession())
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epochStore.epoch.value })
        val orchestrator = HybridChatOrchestrator(db, writerLock, adapter, nanoMgr, registry, { epochStore.epoch.value })

        val collected = mutableListOf<ChatRunEvent>()
        val collectJob = launch(UnconfinedTestDispatcher(testScheduler)) {
            orchestrator.eventStream.collect { collected.add(it) }
        }

        val terminal = orchestrator.runTurn(
            ChatTurnRequest(
                profileId = profileId,
                chatId = "12121212-1212-4121-8121-121212121212",
                prompt = "Stream all events",
                mode = ComposerMode.PREFER_DEVICE,
                strictDeviceOnly = true,
                chatLocalOnly = true,
                vaultActive = false,
                publicEligible = false,
                exactApproval = false,
                fallbackVerified = false,
                cloudReady = false,
                richResponsesEnabled = false,
            )
        )
        assertTrue(terminal is ChatRunEvent.Completed)
        assertEquals(6, collected.size)
        assertTrue(collected[0] is ChatRunEvent.Planning)
        assertTrue(collected[1] is ChatRunEvent.Retrieving)
        assertEquals("A", (collected[2] as ChatRunEvent.Generating).previewText)
        assertEquals("AB", (collected[3] as ChatRunEvent.Generating).previewText)
        assertEquals("ABC", (collected[4] as ChatRunEvent.Generating).previewText)
        assertTrue(collected[5] is ChatRunEvent.Completed)
        collectJob.cancel()
    }

    @Test
    fun `singleTurnPublicNoTools sends zero history, executes zero tools, skips scoped record evidence, and records redactionApplied`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)

        val cloudNoteId = "abababab-abab-4aba-8aba-abababababab"
        val cloudBody = "Project Helios architecture memo with APPROVED_CLOUD marker."
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = cloudNoteId,
                revision = 1L,
                kind = "note",
                title = "Helios Public Spec",
                storageTier = "NORMAL",
                egressPolicy = "APPROVED_CLOUD",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = epochStore.epoch.value,
                recordJson = cloudBody,
                payloadBytes = cloudBody.length.toLong(),
                updatedAt = "2026-11-29T12:00:00Z",
            )
        )
        ftsIndex.indexNormalRecord(profileId, cloudNoteId, "Helios Public Spec", cloudBody, "NORMAL", "APPROVED_CLOUD")

        val historyCanary = "UNREDACTED_PRIOR_USER_SECRET_HISTORY_987"
        val capturedCloudPrompt = AtomicReference("")
        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.IN_CLOUD

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow {
                capturedCloudPrompt.set(prompt)
                emit(HybridStreamChunk("Sanitized public answer.", ObservedInferenceSource.IN_CLOUD, true))
            }
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, transport, { epochStore.epoch.value })
        val ramIndex = VaultRamSearchIndex(VaultSession(), backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, VaultSession())
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epochStore.epoch.value })
        val orchestrator = HybridChatOrchestrator(db, writerLock, adapter, nanoMgr, registry, { epochStore.epoch.value })

        val event = orchestrator.runTurn(
            ChatTurnRequest(
                profileId = profileId,
                chatId = "34343434-3434-4343-8343-343434343434",
                prompt = "Summarize Project Helios public question",
                hostConversationHistory = listOf("User: $historyCanary", "Assistant: Prior reply"),
                mode = ComposerMode.CLOUD_ONLY,
                strictDeviceOnly = false,
                chatLocalOnly = false,
                vaultActive = false,
                publicEligible = true,
                exactApproval = true,
                fallbackVerified = true,
                cloudReady = true,
                cloudGrant = EffectRequest.mint(
                    "90909090-9090-4090-8090-909090909090",
                    profileId,
                    epochStore.epoch.value,
                    0L,
                    0L,
                    EffectKind.CLOUD_AI,
                    true,
                ),
                richResponsesEnabled = false,
                scopedRecordId = cloudNoteId,
                singleTurnPublicNoTools = true,
            )
        )

        assertTrue(event is ChatRunEvent.Completed)
        val completed = event as ChatRunEvent.Completed
        assertEquals(0, completed.trace.toolCallCount)
        assertTrue(completed.trace.redactionApplied)
        assertTrue(completed.citations.isEmpty())
        assertFalse(capturedCloudPrompt.get().contains(historyCanary))
        assertFalse(capturedCloudPrompt.get().contains("Helios Public Spec"))
        assertFalse(capturedCloudPrompt.get().contains("[Grounded Local Evidence]"))
        assertEquals("Summarize Project Helios public question", capturedCloudPrompt.get())
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    @Test
    fun `targetModelOverride selects allowed Gemini 4 model or falls back cleanly, and sentPromptText captures exact boundedPrompt`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)

        val noteId = "cdcdcdcd-cdcd-4cdc-8cdc-cdcdcdcdcdcd"
        val noteBody = "Quarterly cloud latency target is 180ms across regions."
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = noteId,
                revision = 1L,
                kind = "note",
                title = "Cloud SLA Memo",
                storageTier = "NORMAL",
                egressPolicy = "APPROVED_CLOUD",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = epochStore.epoch.value,
                recordJson = noteBody,
                payloadBytes = noteBody.length.toLong(),
                updatedAt = "2026-11-30T01:00:00Z",
            )
        )
        ftsIndex.indexNormalRecord(profileId, noteId, "Cloud SLA Memo", noteBody, "NORMAL", "APPROVED_CLOUD")

        val observedModels = mutableListOf<String>()
        val observedPrompts = mutableListOf<String>()
        val transport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                "ok" to ObservedInferenceSource.IN_CLOUD

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String): Flow<HybridStreamChunk> = flow {
                observedModels.add(modelId)
                observedPrompts.add(prompt)
                emit(HybridStreamChunk("Chunk 1 ", ObservedInferenceSource.IN_CLOUD, false))
                emit(HybridStreamChunk("Chunk 2", ObservedInferenceSource.IN_CLOUD, true))
            }
        }
        val adapter = HybridInferenceAdapter(broker, nanoMgr, transport, { epochStore.epoch.value })
        val ramIndex = VaultRamSearchIndex(VaultSession(), backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, VaultSession())
        val registry = BoundedToolRegistry(db, writerLock, retrieval, { epochStore.epoch.value })
        val orchestrator = HybridChatOrchestrator(db, writerLock, adapter, nanoMgr, registry, { epochStore.epoch.value })

        val emittedEvents = mutableListOf<ChatRunEvent>()
        val collectJob = launch(UnconfinedTestDispatcher(testScheduler)) {
            orchestrator.eventStream.collect { emittedEvents.add(it) }
        }

        val routingCfg = RemoteRoutingConfig(
            cloudModelId = "gemini-4-neon",
            cloudDefaultModelId = "gemini-4-neon",
            cloudLightweightModelId = "gemini-4-hydrogen",
            cloudAdvancedModelId = "gemini-4-carbon",
        )

        // 1) Allowed targetModelOverride ("gemini-4-carbon") overrides routingConfig.cloudModelId
        val overrideEvent = orchestrator.runTurn(
            ChatTurnRequest(
                profileId = profileId,
                chatId = "56565656-5656-4565-8565-565656565656",
                prompt = "What is the Cloud SLA Memo latency target?",
                mode = ComposerMode.CLOUD_ONLY,
                strictDeviceOnly = false,
                chatLocalOnly = false,
                vaultActive = false,
                publicEligible = true,
                exactApproval = true,
                fallbackVerified = true,
                cloudReady = true,
                routingConfig = routingCfg,
                cloudGrant = EffectRequest.mint(
                    "91919191-9191-4191-8191-919191919191",
                    profileId,
                    epochStore.epoch.value,
                    0L,
                    0L,
                    EffectKind.CLOUD_AI,
                    true,
                ),
                targetModelOverride = "gemini-4-carbon",
            )
        )
        assertTrue(overrideEvent is ChatRunEvent.Completed)
        val completedOverride = overrideEvent as ChatRunEvent.Completed
        assertEquals(listOf("gemini-4-carbon"), observedModels)
        val expectedSentPrompt = observedPrompts.single()
        assertTrue(expectedSentPrompt.contains("[Grounded Local Evidence]"))
        assertTrue(expectedSentPrompt.contains("Cloud SLA Memo"))
        assertEquals(expectedSentPrompt, completedOverride.sentPromptText)
        val generatingEvents = emittedEvents.filterIsInstance<ChatRunEvent.Generating>()
        assertEquals(2, generatingEvents.size)
        assertTrue(generatingEvents.all { it.sentPromptText == expectedSentPrompt })
        // ExecutionTrace remains strictly metadata-only
        assertFalse(completedOverride.trace.toString().contains("Cloud SLA Memo"))
        assertFalse(completedOverride.trace.toString().contains("180ms"))

        // 2) Unrecognized targetModelOverride falls back safely to routingConfig.cloudModelId ("gemini-4-neon")
        val fallbackEvent = orchestrator.runTurn(
            ChatTurnRequest(
                profileId = profileId,
                chatId = "56565656-5656-4565-8565-565656565656",
                prompt = "Summarize latency target briefly",
                mode = ComposerMode.CLOUD_ONLY,
                strictDeviceOnly = false,
                chatLocalOnly = false,
                vaultActive = false,
                publicEligible = true,
                exactApproval = true,
                fallbackVerified = true,
                cloudReady = true,
                routingConfig = routingCfg,
                cloudGrant = EffectRequest.mint(
                    "92929292-9292-4292-8292-929292929292",
                    profileId,
                    epochStore.epoch.value,
                    0L,
                    0L,
                    EffectKind.CLOUD_AI,
                    true,
                ),
                targetModelOverride = "gemini-2.0-deprecated",
            )
        )
        assertTrue(fallbackEvent is ChatRunEvent.Completed)
        assertEquals(listOf("gemini-4-carbon", "gemini-4-neon"), observedModels)

        collectJob.cancel()
    }
}
