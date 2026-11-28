package com.vaultlens.core.storage

import androidx.room.Room
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.LockReason
import com.vaultlens.core.crypto.VaultSession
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

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ScopedRetrievalTest {

    private lateinit var db: VaultLensDatabase
    private lateinit var ftsIndex: NormalFtsIndex
    private lateinit var vaultSession: VaultSession

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        ftsIndex = NormalFtsIndex(db)
        vaultSession = VaultSession()
    }

    @After
    fun tearDown() {
        db.close()
    }

    private suspend fun insertNormal(
        profileId: String,
        id: String,
        title: String,
        body: String,
        egressPolicy: String,
    ) {
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = id,
                revision = 1L,
                kind = "note",
                title = title,
                storageTier = "NORMAL",
                egressPolicy = egressPolicy,
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = 1L,
                recordJson = "{}",
                payloadBytes = body.length.toLong(),
                updatedAt = "2026-11-28T12:00:00.000Z",
            )
        )
        ftsIndex.indexNormalRecord(profileId, id, title, body, "NORMAL", egressPolicy)
    }

    @Test
    fun `cloud retrieval counts and rankings are 100pct invariant to NEVER and VAULT records`() = runTest {
        val profileId = "11111111-1111-4111-8111-111111111111"
        val ramIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)

        insertNormal(profileId, "00000000-0000-4000-8000-000000000001", "Public Q1", "budget summary budget forecast", "APPROVED_CLOUD")
        insertNormal(profileId, "00000000-0000-4000-8000-000000000002", "Public Q2", "budget review", "APPROVED_CLOUD")

        val baseline = retrieval.search(profileId, "budget", RetrievalScope.CLOUD_ELIGIBLE, policyEpoch = 1L)
        assertEquals(2, baseline.size)

        // Insert 50 NEVER records matching "budget" plus an unlocked VAULT record
        for (i in 1..50) {
            val id = String.format("10000000-0000-4000-8000-%012d", i)
            insertNormal(profileId, id, "Private $i", "budget private confidential $i", "NEVER")
        }
        val env = KeyEnvelopeService.createKeyEnvelope("pw", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        val access = vaultSession.unlock(profileId, "pw", env, 1L, nowMs = 1_000L)
        ramIndex.indexRecord(access, 1L, "20000000-0000-4000-8000-000000000001", 1L, 1L, RecordKind.NOTE, "Vault Budget", "budget vault secret")

        val afterPrivate = retrieval.search(profileId, "budget", RetrievalScope.CLOUD_ELIGIBLE, policyEpoch = 1L, vaultAccess = access)
        assertEquals(baseline.map { it.recordId }, afterPrivate.map { it.recordId })
        assertEquals(baseline.map { it.score }, afterPrivate.map { it.score })

        // Local search returns Normal + unlocked Vault non-secret
        val local = retrieval.search(profileId, "budget", RetrievalScope.LOCAL_READ, policyEpoch = 1L, vaultAccess = access, limit = 100)
        assertEquals(53, local.size)
        assertTrue(local.any { it.storageTier == StorageTier.VAULT })
    }

    @Test
    fun `SECRET records never index, hostile FTS syntax is escaped safely, and lock purges RAM index`() = runTest {
        val profileId = "11111111-1111-4111-8111-111111111111"
        val ramIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)

        insertNormal(profileId, "00000000-0000-4000-8000-000000000001", "Alpha", "budget report alpha", "APPROVED_CLOUD")
        val env = KeyEnvelopeService.createKeyEnvelope("pw", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        val access = vaultSession.unlock(profileId, "pw", env, 1L, nowMs = 1_000L)

        // SECRET must never index in RAM
        ramIndex.indexRecord(access, 1L, "99999999-9999-4999-8999-999999999999", 1L, 1L, RecordKind.SECRET, "API Key", "budget token secret")
        assertEquals(0, ramIndex.size())

        ramIndex.indexRecord(access, 1L, "88888888-8888-4888-8888-888888888888", 1L, 1L, RecordKind.NOTE, "Vault Note", "budget vault note")
        assertEquals(1, ramIndex.size())

        // Hostile FTS5 syntax injection fails safely without SQL exception
        val hostile = retrieval.search(profileId, "\"budget\" OR * NEAR(x, 1) title:secret", RetrievalScope.LOCAL_READ, 1L, access)
        assertTrue(hostile.isEmpty())

        val safe = retrieval.search(profileId, "budget", RetrievalScope.LOCAL_READ, 1L, access)
        assertEquals(2, safe.size)

        // Vault lock purges VaultRamSearchIndex immediately
        vaultSession.lock(LockReason.MANUAL)
        assertEquals(0, ramIndex.size())
        assertTrue(ramIndex.search(access, 1L, "budget").isEmpty())
    }
}
