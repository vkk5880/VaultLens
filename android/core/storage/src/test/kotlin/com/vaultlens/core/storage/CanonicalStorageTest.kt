package com.vaultlens.core.storage

import androidx.room.Room
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class CanonicalStorageTest {

    private lateinit var db: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var ledger: CanonicalBudgetLedger

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        writerLock = ProfileWriterLock()
        ledger = CanonicalBudgetLedger(db, writerLock)
    }

    @After
    fun tearDown() {
        db.close()
    }

    @Test
    fun `CRUD preserves revisions and OutboxEntity enforces composite primary key`() = runTest {
        val profileId = "11111111-1111-4111-8111-111111111111"
        val recordId = "22222222-2222-4222-8222-222222222222"
        val op1 = "33333333-3333-4333-8333-333333333333"

        writerLock.withProfileTransaction(db, profileId) {
            db.normalRecordDao().upsert(
                NormalRecordEntity(
                    profileId = profileId,
                    id = recordId,
                    revision = 2L,
                    kind = "note",
                    title = "Field note",
                    storageTier = "NORMAL",
                    egressPolicy = "NEVER",
                    syncPolicy = "NEVER",
                    policyVersion = 1L,
                    policyEpoch = 1L,
                    recordJson = """{"id":"$recordId"}""",
                    payloadBytes = 18L,
                    updatedAt = "2026-11-28T12:00:00.000Z",
                )
            )
            db.revisionDao().insert(
                RevisionEntity(
                    profileId = profileId,
                    id = recordId,
                    revision = 2L,
                    recordJson = """{"id":"$recordId","revision":2}""",
                )
            )
            db.outboxDao().insertOrThrow(
                OutboxEntity(
                    profileId = profileId,
                    operationId = op1,
                    recordId = recordId,
                    tier = "NORMAL",
                    state = "pending",
                    attempts = 0,
                    retryAtMs = null,
                    wireJson = "{}",
                )
            )
        }

        val loaded = db.normalRecordDao().getById(profileId, recordId)
        assertEquals(2L, loaded?.revision)
        val rev = db.revisionDao().getRevision(profileId, recordId, 2L)
        assertEquals("""{"id":"$recordId","revision":2}""", rev?.recordJson)

        // Duplicate (profileId, operationId) in OutboxEntity must reject via primary key constraint
        var duplicateRejected = false
        try {
            db.outboxDao().insertOrThrow(
                OutboxEntity(
                    profileId = profileId,
                    operationId = op1,
                    recordId = recordId,
                    tier = "NORMAL",
                    state = "pending",
                    attempts = 0,
                    retryAtMs = null,
                    wireJson = "{}",
                )
            )
        } catch (_: Exception) {
            duplicateRejected = true
        }
        assertTrue("Duplicate outbox composite PK must fail", duplicateRejected)
    }

    @Test
    fun `quota rejects record writes past limit and key usage stops at 2^24`() = runTest {
        val profileId = "11111111-1111-4111-8111-111111111111"
        val namespace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val keyId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"

        // Byte budget exceedance fails closed
        var byteQuotaThrown = false
        try {
            ledger.checkAndReserveNormalWrite(
                profileId = profileId,
                recordId = "44444444-4444-4444-8444-444444444444",
                payloadBytes = CanonicalBudgetLedger.MAX_NORMAL_BYTES_PER_PROFILE + 1L,
            )
        } catch (e: StorageQuotaException) {
            byteQuotaThrown = e.message == "QUOTA"
        }
        assertTrue(byteQuotaThrown)

        // Seed key usage right below 2^24 cap
        db.keyUsageDao().upsert(
            KeyUsageEntity(
                namespace = namespace,
                keyId = keyId,
                usedCount = CanonicalBudgetLedger.KEY_INVOCATION_CAP - 1L,
                capLimit = CanonicalBudgetLedger.KEY_INVOCATION_CAP,
            )
        )
        val reserved = ledger.reserveKeyInvocation(namespace, keyId)
        assertEquals(CanonicalBudgetLedger.KEY_INVOCATION_CAP, reserved)

        var keyCapThrown = false
        try {
            ledger.reserveKeyInvocation(namespace, keyId)
        } catch (e: StorageQuotaException) {
            keyCapThrown = e.message == "QUOTA"
        }
        assertTrue("Key usage at 2^24 must reject further reservations", keyCapThrown)
    }

    @Test
    fun `concurrent ProfileWriterLock serializes increments without lost updates`() = runTest {
        val namespace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val keyId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
        val jobs = (1..25).map {
            async {
                ledger.reserveKeyInvocation(namespace, keyId)
            }
        }
        jobs.awaitAll()
        val usage = db.keyUsageDao().get(namespace, keyId)
        assertEquals(25L, usage?.usedCount)
    }

    @Test
    fun `VaultEnvelopeEntity exposes zero plaintext metadata columns`() {
        val declaredFieldNames = VaultEnvelopeEntity::class.java.declaredFields.map { it.name.lowercase() }
        assertFalse(declaredFieldNames.any { it.contains("title") })
        assertFalse(declaredFieldNames.any { it.contains("kind") })
        assertFalse(declaredFieldNames.any { it.contains("tag") })
        assertFalse(declaredFieldNames.any { it.contains("preview") })
        assertFalse(declaredFieldNames.any { it.contains("plaintext") })
        assertTrue(declaredFieldNames.contains("ciphertext"))
    }
}
