package com.vaultlens.core.ai

import androidx.room.Room
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.OperationContext
import com.vaultlens.core.contracts.OperationPurpose
import com.vaultlens.core.contracts.RequestedSdkMode
import com.vaultlens.core.policy.DeviceOnlyStore
import com.vaultlens.core.policy.EffectKind
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.policy.PublicQuestionGuard
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class RedactionReviewSessionTest {

    private lateinit var db: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var epochStore: PolicyEpochStore
    private lateinit var deviceOnlyStore: DeviceOnlyStore
    private lateinit var broker: NetworkAdmissionBroker
    private lateinit var nanoMgr: NanoReadinessManager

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
        broker = NetworkAdmissionBroker(deviceOnlyStore, epochStore)
        nanoMgr = NanoReadinessManager(
            broker,
            object : OnDeviceStatusPort {
                override suspend fun checkAvailability() = RawOnDeviceAvailability.AVAILABLE
                override fun downloadModel(): Flow<RawModelDownloadEvent> = flow {}
            },
        )
        nanoMgr.refreshStatus()
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun `PublicQuestionGuard rejects emails, phones, URL tokens, Cf chars, and NFKC omission leaks`() {
        assertFalse(PublicQuestionGuard.isPublicQuestionValid("Contact me at alice@example.com"))
        assertFalse(PublicQuestionGuard.isPublicQuestionValid("Call +1 555-123-4567 today"))
        assertFalse(PublicQuestionGuard.isPublicQuestionValid("Check https://api.example.com/item?token=abc"))
        assertFalse(PublicQuestionGuard.isPublicQuestionValid("Check https://user@example.com/item"))
        assertFalse(PublicQuestionGuard.isPublicQuestionValid("Hidden\u200Bformat char"))
        assertFalse(PublicQuestionGuard.isPublicQuestionValid("api_key=sk-1234567890"))
        // NFKC fullwidth homoglyph leak against private omission "AcmeCorp"
        assertFalse(PublicQuestionGuard.isPublicQuestionValid("What is ＡｃｍｅＣｏｒｐ tax rate?", listOf("AcmeCorp")))
        assertTrue(PublicQuestionGuard.isPublicQuestionValid("What is the standard corporate tax rate?", listOf("AcmeCorp")))
    }

    @Test
    fun `Pass 1 rejects non-ON_DEVICE responses and edit() invalidates prior approval grants`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val currentEpoch = epochStore.epoch.value
        val ctx = OperationContext("22222222-2222-4222-8222-222222222222", profileId, currentEpoch, 1L, 1L, OperationPurpose.INFER)
        val invalidations = AtomicInteger(0)

        val badTransport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String) =
                """{"question":"What is standard deduction?","independent":true,"uncertain":false}""" to ObservedInferenceSource.IN_CLOUD

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow<HybridStreamChunk> {}
        }
        val badAdapter = HybridInferenceAdapter(broker, nanoMgr, badTransport, { epochStore.epoch.value })
        val session = RedactionReviewSession(ctx, { true }, { invalidations.incrementAndGet() })

        var nonLocalRejected = false
        try {
            session.rewriteLocalOnly(badAdapter, "gemini-3-flash-preview", "Alice owes $500", false, listOf("Alice"))
        } catch (e: PolicyDeniedException) {
            nonLocalRejected = e.message == "POLICY_DENIED"
        }
        assertTrue(nonLocalRejected)

        val outboundPrompts = mutableListOf<String>()
        val goodTransport = object : HybridTransportPort {
            override suspend fun generate(mode: RequestedSdkMode, modelId: String, prompt: String): Pair<String, ObservedInferenceSource> {
                return if (mode == RequestedSdkMode.ONLY_ON_DEVICE) {
                    """{"question":"How are quarterly estimated tax deadlines calculated?","independent":true,"uncertain":false}""" to ObservedInferenceSource.ON_DEVICE
                } else {
                    outboundPrompts.add(prompt)
                    "Quarterly taxes are due Apr 15, Jun 15, Sep 15, Jan 15." to ObservedInferenceSource.IN_CLOUD
                }
            }

            override fun stream(mode: RequestedSdkMode, modelId: String, prompt: String) = flow<HybridStreamChunk> {}
        }
        val goodAdapter = HybridInferenceAdapter(broker, nanoMgr, goodTransport, { epochStore.epoch.value })
        val preview1 = session.rewriteLocalOnly(goodAdapter, "gemini-3-flash-preview", "Alice's secret tax $999", false, listOf("Alice", "$999"))
        assertEquals(RedactionReviewPreview.EXPLICIT_WARNING, preview1.warning)
        val beforeEditInvalidations = invalidations.get()

        // Any edit immediately invalidates prior approvals
        val preview2 = session.edit("When are quarterly estimated tax payments due?")
        assertTrue(invalidations.get() > beforeEditInvalidations)
        assertTrue(preview2.reviewGeneration > preview1.reviewGeneration)

        // Cloud pass sends ONLY approved public question, never original private text or omissions
        val cloudGrant = EffectRequest.mint("33333333-3333-4333-8333-333333333333", profileId, currentEpoch, 0L, 0L, EffectKind.CLOUD_AI, true)
        val rehydrated = session.executeCloudBridgeAndRehydrate(goodAdapter, "gemini-3-flash-preview", cloudGrant)
        assertEquals(listOf("When are quarterly estimated tax payments due?"), outboundPrompts)
        assertFalse(outboundPrompts.single().contains("Alice"))
        assertFalse(outboundPrompts.single().contains("$999"))
        assertTrue(rehydrated.contains("Quarterly taxes are due"))

        session.clear()
        assertNull(session.preview())
    }
}
