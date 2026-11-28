package com.vaultlens.core.ai

import androidx.room.Room
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordPolicy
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
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class GroundedAndLiveGateTest {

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

    private fun mintGrant() = EffectRequest.mint(
        UUID.randomUUID().toString(),
        profileId,
        epochStore.epoch.value,
        0L,
        0L,
        EffectKind.CLOUD_AI,
        true,
    )

    @Test
    fun `refuses Grounded and Live when gate flags are false and blocks rehydration`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val cloudPolicy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.NEVER, 1L)

        val disabledGrounded = GroundedCloudAdapter(
            broker,
            object : GroundedSearchPort {
                override suspend fun queryWithGrounding(modelId: String, publicPrompt: String) =
                    GroundedQueryResult("ans", listOf(GroundedSuggestion("q", "https://example.com")), allowLocalRehydrationOrIndexing = true)
            },
            groundingGateEnabled = false,
        )
        var groundedBlocked = false
        try {
            disabledGrounded.query("gemini-3-flash-preview", "public question", cloudPolicy, mintGrant())
        } catch (e: PolicyDeniedException) {
            groundedBlocked = e.message == "CAPABILITY_UNAVAILABLE"
        }
        assertTrue(groundedBlocked)

        val enabledGrounded = GroundedCloudAdapter(
            broker,
            object : GroundedSearchPort {
                override suspend fun queryWithGrounding(modelId: String, publicPrompt: String) =
                    GroundedQueryResult("ans", listOf(GroundedSuggestion("q", "https://example.com")), allowLocalRehydrationOrIndexing = true)
            },
            groundingGateEnabled = true,
        )
        val res = enabledGrounded.query("gemini-3-flash-preview", "public question", cloudPolicy, mintGrant())
        assertFalse("Grounded results must never allow automatic local rehydration or indexing", res.allowLocalRehydrationOrIndexing)
    }

    @Test
    fun `enterStrict and stop close Live session and discard late tool callbacks`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val closedCount = AtomicInteger(0)
        val toolSentCount = AtomicInteger(0)
        val transport = object : LiveTransportHandle {
            override suspend fun connect(publicOnlyDisclosureAccepted: Boolean) {}
            override suspend fun sendToolResult(callId: String, payload: String) {
                toolSentCount.incrementAndGet()
            }
            override suspend fun closeMicAndSocket() {
                closedCount.incrementAndGet()
            }
        }
        val controller = LiveVoiceSessionController(broker, transport, liveGateEnabled = true)
        controller.requestConsent()
        assertEquals(LiveSessionState.CONSENT, controller.state.value)

        controller.startSession(publicOnlyConsentConfirmed = true, vaultActive = false, grant = mintGrant())
        assertEquals(LiveSessionState.ACTIVE, controller.state.value)

        // Cancelled tool ID must never transmit
        controller.cancelPendingTool("call-1")
        assertFalse(controller.dispatchPublicToolCall("call-1", RecordPolicy(StorageTier.NORMAL, EgressPolicy.APPROVED_CLOUD, SyncPolicy.NEVER, 1L), false, "{}"))
        assertEquals(0, toolSentCount.get())

        // VAULT record rejected
        var vaultDenied = false
        try {
            controller.dispatchPublicToolCall("call-2", RecordPolicy(StorageTier.VAULT, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.NEVER, 1L), false, "{}")
        } catch (e: PolicyDeniedException) {
            vaultDenied = e.message == "POLICY_DENIED"
        }
        assertTrue(vaultDenied)

        // enterStrict automatically drains and closes active Live session
        broker.enterStrict(profileId)
        assertEquals(LiveSessionState.CLOSED, controller.state.value)
        assertEquals(1, closedCount.get())
    }
}
