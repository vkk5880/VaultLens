package com.vaultlens.core.sync

import androidx.room.Room
import com.google.firebase.firestore.MemoryCacheSettings
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.crypto.CiphertextEnvelope
import com.vaultlens.core.crypto.EnvelopeIdentity
import com.vaultlens.core.crypto.EnvelopePurpose
import com.vaultlens.core.policy.DeviceOnlyStore
import com.vaultlens.core.policy.EffectKind
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.policy.StrictState
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.StorageQuotaException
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

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class SyncEngineTest {

    private lateinit var db: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var epochStore: PolicyEpochStore
    private lateinit var deviceOnlyStore: DeviceOnlyStore
    private lateinit var broker: NetworkAdmissionBroker
    private lateinit var outbox: DurableSyncOutbox

    private val profileId = "11111111-1111-4111-8111-111111111111"
    private val namespace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    private val keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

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
        outbox = DurableSyncOutbox(db, writerLock)
    }

    @After
    fun tearDown() {
        db.close()
    }

    private fun makeWire(opId: String, recId: String): String {
        val op = SyncOperation(
            operationId = opId,
            uid = "aliceUid",
            namespace = namespace,
            tier = StorageTier.NORMAL,
            deviceId = "44444444-4444-4444-8444-444444444444",
            generation = 1L,
            policyEpoch = 1L,
            recordId = recId,
            localRevision = 1L,
            targetRevision = "66666666-6666-4666-8666-666666666666",
            tombstone = false,
            sealed = CiphertextEnvelope(
                identity = EnvelopeIdentity(
                    purpose = EnvelopePurpose.SYNC,
                    namespace = namespace,
                    tier = StorageTier.NORMAL,
                    id = recId,
                    revision = 1L,
                    keyId = keyId,
                ),
                iv = "AAAAAAAAAAAAAAAA",
                ciphertext = "AAAAAAAAAAAAAAAAAAAAAA",
            ),
        )
        return SyncWireCodec.canonicalOperation(op)
    }

    @Test
    fun `FirestoreSyncStore enforces MemoryCacheSettings and default release flag is false`() {
        val settings = FirestoreSyncStore.buildNonPersistentSettings()
        assertTrue(settings.cacheSettings is MemoryCacheSettings)
        val defaultEngine = SyncEngine(outbox, broker, object : RemoteSyncGateway {
            override suspend fun lookupReceiptServerOnly(uid: String, operationId: String): RemoteReceiptSnapshot? = null
            override suspend fun applyOperationTransaction(op: SyncOperation, digestHex: String) = SyncDispatchOutcome.Applied
            override suspend fun deleteRemoteNormalRecord(uid: String, recordId: String) {}
        })
        assertFalse(defaultEngine.syncReleaseEnabled)
    }

    @Test
    fun `persists uncertain before dispatch, reconciles lost ACK via receipt, and handles tombstone conflict`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val opId = "33333333-3333-4333-8333-333333333333"
        val recId = "55555555-5555-4555-8555-555555555555"
        val wire = makeWire(opId, recId)
        val digest = SyncWireCodec.operationDigest(wire)
        outbox.enqueuePending(profileId, opId, recId, StorageTier.NORMAL, wire)

        var stateDuringDispatch: String? = null
        var simulateLostAck = true
        val gateway = object : RemoteSyncGateway {
            override suspend fun lookupReceiptServerOnly(uid: String, operationId: String): RemoteReceiptSnapshot =
                RemoteReceiptSnapshot(operationId, digest)

            override suspend fun applyOperationTransaction(op: SyncOperation, digestHex: String): SyncDispatchOutcome {
                stateDuringDispatch = outbox.list(profileId).single { it.operationId == op.operationId }.state
                if (simulateLostAck) throw RuntimeException("Lost network ACK")
                return SyncDispatchOutcome.ConflictDetected("77777777-7777-4777-8777-777777777777", remoteTombstone = true)
            }

            override suspend fun deleteRemoteNormalRecord(uid: String, recordId: String) {}
        }
        val engine = SyncEngine(outbox, broker, gateway, syncReleaseEnabled = true)

        val g1 = EffectRequest.mint(UUID.randomUUID().toString(), profileId, epochStore.epoch.value, 0L, 0L, EffectKind.SYNC_WRITE, true)
        var crashed = false
        try {
            engine.dispatchNext(profileId, opId, g1, nowMs = 10_000L)
        } catch (_: RuntimeException) {
            crashed = true
        }
        assertTrue(crashed)
        assertEquals(DurableSyncOutbox.STATE_UNCERTAIN, stateDuringDispatch)
        assertEquals(DurableSyncOutbox.STATE_UNCERTAIN, outbox.list(profileId).single().state)

        // Lost ACK reconciles via read-only server receipt lookup rather than blind replay
        val gInspect = EffectRequest.mint(UUID.randomUUID().toString(), profileId, epochStore.epoch.value, 0L, 0L, EffectKind.SYNC_INSPECT, true)
        val reconciled = engine.dispatchNext(profileId, opId, gInspect)
        assertEquals(SyncDispatchOutcome.AlreadyConfirmedByReceipt, reconciled)
        assertEquals(DurableSyncOutbox.STATE_CONFIRMED, outbox.list(profileId).single().state)

        // Tombstone conflict marks outbox `conflict` without resurrecting remote tombstone
        simulateLostAck = false
        val op2 = "88888888-8888-4888-8888-888888888888"
        outbox.enqueuePending(profileId, op2, recId, StorageTier.NORMAL, makeWire(op2, recId))
        val g2 = EffectRequest.mint(UUID.randomUUID().toString(), profileId, epochStore.epoch.value, 0L, 0L, EffectKind.SYNC_WRITE, true)
        val conflictRes = engine.dispatchNext(profileId, op2, g2)
        assertTrue(conflictRes is SyncDispatchOutcome.ConflictDetected && conflictRes.remoteTombstone)
        assertEquals(DurableSyncOutbox.STATE_CONFLICT, outbox.list(profileId).first { it.operationId == op2 }.state)
    }

    @Test
    fun `revoke quarantines outbox and enters STRICT_READY, and outbox enforces 1000 op cap`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val engine = SyncEngine(outbox, broker, object : RemoteSyncGateway {
            override suspend fun lookupReceiptServerOnly(uid: String, operationId: String): RemoteReceiptSnapshot? = null
            override suspend fun applyOperationTransaction(op: SyncOperation, digestHex: String) = SyncDispatchOutcome.Applied
            override suspend fun deleteRemoteNormalRecord(uid: String, recordId: String) {}
        }, syncReleaseEnabled = true)

        val opId = UUID.randomUUID().toString()
        val recId = "55555555-5555-4555-8555-555555555555"
        outbox.enqueuePending(profileId, opId, recId, StorageTier.NORMAL, makeWire(opId, recId))

        engine.revoke(profileId)
        assertEquals(StrictState.STRICT_READY, deviceOnlyStore.state.value)
        assertEquals(DurableSyncOutbox.STATE_QUARANTINED, outbox.list(profileId).single().state)

        // Enforce 1000-operation cap (1 quarantined row already occupies slot 1)
        for (i in 1 until DurableSyncOutbox.MAX_OUTBOX_OPERATIONS) {
            outbox.enqueuePending(profileId, UUID.randomUUID().toString(), recId, StorageTier.NORMAL, "{}")
        }
        var capHit = false
        try {
            outbox.enqueuePending(profileId, UUID.randomUUID().toString(), recId, StorageTier.NORMAL, "{}")
        } catch (e: StorageQuotaException) {
            capHit = e.message == "QUOTA"
        }
        assertTrue(capHit)
    }
}
