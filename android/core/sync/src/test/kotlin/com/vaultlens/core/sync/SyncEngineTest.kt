package com.vaultlens.core.sync

import androidx.room.Room
import com.google.firebase.firestore.MemoryCacheSettings
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.crypto.CiphertextEnvelope
import com.vaultlens.core.crypto.EnvelopeIdentity
import com.vaultlens.core.crypto.EnvelopePurpose
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.policy.DeviceOnlyStore
import com.vaultlens.core.policy.EffectKind
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.policy.StrictState
import com.vaultlens.core.storage.NormalRecordEntity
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
import java.util.concurrent.atomic.AtomicLong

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

    @Test
    fun `dispatchAllPending, pullAndUnsealRemoteRecords, enqueueEncryptedUpsert, and enqueueTombstone work end-to-end`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val keyEnv = KeyEnvelopeService.createKeyEnvelope("sync-pass", namespace)
        val dek = KeyEnvelopeService.unlockKeyEnvelope("sync-pass", keyEnv, namespace, keyEnv.keyId)
        val counter = AtomicLong(0L)
        val budget = object : KeyUsageBudget {
            override suspend fun reserve(profileId: String, namespace: String, keyId: String, policyEpoch: Long, isCancelled: () -> Boolean): Long =
                counter.incrementAndGet()
        }
        val currentEpoch = epochStore.epoch.value
        val access = SyncEncryptionAccess(
            profileId = profileId,
            keyId = keyEnv.keyId,
            namespace = namespace,
            policyEpoch = currentEpoch - 1L,
            dek = dek,
            isCurrent = { true },
        )
        val deviceId = "44444444-4444-4444-8444-444444444444"
        val recId1 = "55555555-5555-4555-8555-555555555555"
        val recId2 = "99999999-9999-4999-8999-999999999999"

        val entity1 = NormalRecordEntity(
            profileId = profileId,
            id = recId1,
            revision = 1L,
            kind = "note",
            title = "Grocery List",
            storageTier = "NORMAL",
            egressPolicy = "CIPHERTEXT_ONLY",
            syncPolicy = "CIPHERTEXT_OPT_IN",
            policyVersion = 1L,
            policyEpoch = currentEpoch,
            recordJson = "Apples and Oat Milk",
            payloadBytes = 19L,
            updatedAt = "2026-11-29T10:00:00.000Z",
        )
        val prepUpsert = outbox.enqueueEncryptedUpsert(
            entity = entity1,
            uid = "aliceUid",
            deviceId = deviceId,
            generation = 1L,
            budget = budget,
            access = access,
        )
        val prepTombstone = outbox.enqueueTombstone(
            profileId = profileId,
            uid = "aliceUid",
            deviceId = deviceId,
            generation = 1L,
            budget = budget,
            access = access,
            recordId = recId2,
            localRevision = 2L,
            baseRevision = "77777777-7777-4777-8777-777777777777",
        )

        val remoteStore = linkedMapOf<String, RemoteRecordSnapshot>()
        val gateway = object : RemoteSyncGateway {
            override suspend fun lookupReceiptServerOnly(uid: String, operationId: String): RemoteReceiptSnapshot? = null
            override suspend fun applyOperationTransaction(op: SyncOperation, digestHex: String): SyncDispatchOutcome {
                remoteStore[op.recordId] = RemoteRecordSnapshot(
                    recordId = op.recordId,
                    revision = op.targetRevision,
                    tombstone = op.tombstone,
                    wire = SyncWireCodec.canonicalOperation(op),
                    tier = op.tier,
                    operationId = op.operationId,
                    digestHex = digestHex,
                )
                return SyncDispatchOutcome.Applied
            }
            override suspend fun deleteRemoteNormalRecord(uid: String, recordId: String) {}
            override suspend fun fetchRemoteRecordsServerOnly(uid: String): List<RemoteRecordSnapshot> =
                remoteStore.values.toList()
        }

        val engine = SyncEngine(outbox, broker, gateway, syncReleaseEnabled = true)
        val summary = engine.dispatchAllPending(profileId) {
            EffectRequest.mint(UUID.randomUUID().toString(), profileId, epochStore.epoch.value, 0L, 0L, EffectKind.SYNC_WRITE, true)
        }
        assertEquals(2, summary.totalAttempted)
        assertEquals(2, summary.confirmedCount)
        assertEquals(0, summary.failedCount)
        assertEquals(0, summary.conflictCount)

        val pulled = engine.pullAndUnsealRemoteRecords(
            uid = "aliceUid",
            grant = EffectRequest.mint(UUID.randomUUID().toString(), profileId, epochStore.epoch.value, 0L, 0L, EffectKind.SYNC_READ, true),
            dek = dek,
            expectedNamespace = namespace,
            expectedKeyId = keyEnv.keyId,
        )
        assertEquals(2, pulled.size)
        val unsealedNote = pulled.first { it.recordId == recId1 }
        assertEquals("Grocery List", unsealedNote.title)
        assertEquals("Apples and Oat Milk", unsealedNote.body)
        assertEquals(RecordKind.NOTE, unsealedNote.kind)
        assertFalse(unsealedNote.tombstone)
        assertEquals(prepUpsert.operation.targetRevision, unsealedNote.targetRevision)

        val unsealedTombstone = pulled.first { it.recordId == recId2 }
        assertTrue(unsealedTombstone.tombstone)
        assertEquals("", unsealedTombstone.body)
        assertEquals(prepTombstone.operation.targetRevision, unsealedTombstone.targetRevision)
    }

    @Test
    fun `pre-flight broker denial restores pending state and conflict receipt marks conflict`() = runTest {
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val opId = "33333333-3333-4333-8333-333333333333"
        val recId = "55555555-5555-4555-8555-555555555555"
        val wire = makeWire(opId, recId)
        val digest = SyncWireCodec.operationDigest(wire)
        outbox.enqueuePending(profileId, opId, recId, StorageTier.NORMAL, wire)

        val gateway = object : RemoteSyncGateway {
            override suspend fun lookupReceiptServerOnly(uid: String, operationId: String): RemoteReceiptSnapshot =
                RemoteReceiptSnapshot(operationId = operationId, digestHex = digest, result = "conflict")
            override suspend fun applyOperationTransaction(op: SyncOperation, digestHex: String): SyncDispatchOutcome =
                SyncDispatchOutcome.Applied
            override suspend fun deleteRemoteNormalRecord(uid: String, recordId: String) {}
        }
        val engine = SyncEngine(outbox, broker, gateway, syncReleaseEnabled = true)

        // Wrong EffectKind (SYNC_READ instead of SYNC_WRITE) fails pre-flight before network call;
        // row must restore to STATE_PENDING instead of staying stuck in STATE_UNCERTAIN.
        val wrongGrant = EffectRequest.mint(UUID.randomUUID().toString(), profileId, epochStore.epoch.value, 0L, 0L, EffectKind.SYNC_READ, true)
        var denied = false
        try {
            engine.dispatchNext(profileId, opId, wrongGrant)
        } catch (_: PolicyDeniedException) {
            denied = true
        }
        assertTrue(denied)
        assertEquals(DurableSyncOutbox.STATE_PENDING, outbox.list(profileId).single().state)

        // When a row is uncertain and server receipt says result = "conflict", reconcileUncertain marks STATE_CONFLICT.
        outbox.markUncertainBeforeDispatch(profileId, opId, nowMs = 5_000L)
        val inspectGrant = EffectRequest.mint(UUID.randomUUID().toString(), profileId, epochStore.epoch.value, 0L, 0L, EffectKind.SYNC_INSPECT, true)
        val outcome = engine.dispatchNext(profileId, opId, inspectGrant)
        assertTrue(outcome is SyncDispatchOutcome.ConflictDetected)
        assertEquals(DurableSyncOutbox.STATE_CONFLICT, outbox.list(profileId).single().state)

        // pullRemoteRecords must fail closed when DeviceOnly shield is turned ON
        deviceOnlyStore.setDeviceOnlyEnabled(true, epochStore, profileId)
        var pullBlocked = false
        try {
            engine.pullRemoteRecords(
                "aliceUid",
                EffectRequest.mint(UUID.randomUUID().toString(), profileId, epochStore.epoch.value, 0L, 0L, EffectKind.SYNC_READ, true),
            )
        } catch (_: PolicyDeniedException) {
            pullBlocked = true
        }
        assertTrue(pullBlocked)
    }
}
