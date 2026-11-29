package com.vaultlens.core.policy

import androidx.room.Room
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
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
import java.util.concurrent.atomic.AtomicLong

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NetworkAdmissionBrokerTest {

    private lateinit var db: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var epochStore: PolicyEpochStore
    private lateinit var deviceOnlyStore: DeviceOnlyStore
    private val accountGen = AtomicLong(1L)
    private val unlockGen = AtomicLong(1L)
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
        broker = NetworkAdmissionBroker(
            deviceOnlyStore = deviceOnlyStore,
            epochStore = epochStore,
            accountGenerationProvider = { accountGen.get() },
            unlockGenerationProvider = { unlockGen.get() },
        )
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun `zero adapters execute in STRICT_READY or STRICT_PENDING and single-use tokens cannot replay`() = runTest {
        val adapterCalls = AtomicInteger(0)
        deviceOnlyStore.load()
        val effect = ScopedEffect.CloudAi("gemini-3-flash-preview", """{"prompt":"hi"}""")
        val grant = EffectRequest.mint(
            operationId = "22222222-2222-4222-8222-222222222222",
            profileId = profileId,
            policyEpoch = epochStore.epoch.value,
            accountGeneration = 1L,
            unlockGeneration = 1L,
            effectKind = EffectKind.CLOUD_AI,
            humanConfirmed = true,
        )

        var deniedStrict = false
        try {
            broker.executeEffect(grant, effect) {
                adapterCalls.incrementAndGet()
                "ok"
            }
        } catch (e: PolicyDeniedException) {
            deniedStrict = e.message == "POLICY_DENIED"
        }
        assertTrue(deniedStrict)
        assertEquals(0, adapterCalls.get())

        // Enable online mode, bump epoch -> 1
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val onlineGrant = EffectRequest.mint(
            operationId = "33333333-3333-4333-8333-333333333333",
            profileId = profileId,
            policyEpoch = epochStore.epoch.value,
            accountGeneration = 1L,
            unlockGeneration = 1L,
            effectKind = EffectKind.CLOUD_AI,
            humanConfirmed = true,
        )
        assertEquals("ok", broker.executeEffect(onlineGrant, effect) {
            adapterCalls.incrementAndGet()
            "ok"
        })
        assertEquals(1, adapterCalls.get())

        // Replay of same single-use grant fails closed
        var replayDenied = false
        try {
            broker.executeEffect(onlineGrant, effect) {
                adapterCalls.incrementAndGet()
                "replay"
            }
        } catch (e: PolicyDeniedException) {
            replayDenied = e.message == "STALE_OPERATION"
        }
        assertTrue(replayDenied)
        assertEquals(1, adapterCalls.get())
    }

    @Test
    fun `enterStrict cancels in-flight jobs, closes adapters, and drops late completions`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val adapterClosed = AtomicBoolean(false)
        broker.registerAdapter(object : OnlineAdapterHandle {
            override suspend fun closeAndDrain() {
                adapterClosed.set(true)
            }
        })

        val started = CompletableDeferred<Unit>()
        val effect = ScopedEffect.SyncRead("uid-1")
        val grant = EffectRequest.mint(
            operationId = "44444444-4444-4444-8444-444444444444",
            profileId = profileId,
            policyEpoch = epochStore.epoch.value,
            accountGeneration = 1L,
            unlockGeneration = 1L,
            effectKind = EffectKind.SYNC_READ,
            humanConfirmed = true,
        )

        val job = async {
            broker.executeEffect(grant, effect) {
                started.complete(Unit)
                delay(10_000L)
                "late-response"
            }
        }
        started.await()
        assertEquals(StrictState.STRICT_READY, broker.enterStrict(profileId))
        assertTrue(adapterClosed.get())

        var cancelled = false
        try {
            job.await()
        } catch (_: CancellationException) {
            cancelled = true
        }
        assertTrue(cancelled)
        assertEquals(0, broker.activeChildCount())
    }

    @Test
    fun `late adapter completion after epoch bump is discarded`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val grant = EffectRequest.mint(
            operationId = "55555555-5555-4555-8555-555555555555",
            profileId = profileId,
            policyEpoch = epochStore.epoch.value,
            accountGeneration = 1L,
            unlockGeneration = 1L,
            effectKind = EffectKind.SYNC_READ,
            humanConfirmed = true,
        )

        var staleThrown = false
        try {
            broker.executeEffect(grant, ScopedEffect.SyncRead("uid-1")) {
                // Epoch changes while adapter is executing
                epochStore.bump(profileId)
                "stale-result"
            }
        } catch (e: PolicyDeniedException) {
            staleThrown = e.message == "STALE_OPERATION"
        }
        assertTrue(staleThrown)
    }

    @Test
    fun `cancelling caller of executeEffect cancels in-flight child job`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val started = CompletableDeferred<Unit>()
        val childCancelled = CompletableDeferred<Boolean>()
        val grant = EffectRequest.mint(
            operationId = "66666666-6666-4666-8666-666666666666",
            profileId = profileId,
            policyEpoch = epochStore.epoch.value,
            accountGeneration = 1L,
            unlockGeneration = 1L,
            effectKind = EffectKind.CLOUD_AI,
            humanConfirmed = true,
        )

        val job = async {
            broker.executeEffect(grant, ScopedEffect.CloudAi("gemini-3-flash-preview", """{"p":"hi"}""")) {
                try {
                    started.complete(Unit)
                    delay(10_000L)
                    "done"
                } catch (ce: CancellationException) {
                    childCancelled.complete(true)
                    throw ce
                }
            }
        }
        started.await()
        assertEquals(1, broker.activeChildCount())
        job.cancel()
        assertTrue(childCancelled.await())
        assertEquals(0, broker.activeChildCount())
    }
}
