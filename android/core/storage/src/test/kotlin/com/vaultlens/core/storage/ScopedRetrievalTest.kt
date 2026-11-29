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
import org.junit.Assert.assertFalse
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

    @Test
    fun `FTS5 handles real-life punctuation without crashing and resolves natural-language stop-word questions`() = runTest {
        val profileId = "11111111-1111-4111-8111-111111111111"
        val ramIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)

        insertNormal(
            profileId = profileId,
            id = "00000000-0000-4000-8000-000000000010",
            title = "Quarterly Sales",
            body = "Regional software deals closed strong at $240,000.",
            egressPolicy = "NEVER",
        )
        insertNormal(
            profileId = profileId,
            id = "00000000-0000-4000-8000-000000000011",
            title = "Q3 Revenue (USD)",
            body = "foo-bar pipeline reached 100450 USD with config key:value active.",
            egressPolicy = "APPROVED_CLOUD",
        )
        insertNormal(
            profileId = profileId,
            id = "00000000-0000-4000-8000-000000000012",
            title = "Expense Report",
            body = "Travel receipts for conference.",
            egressPolicy = "NEVER",
        )

        // 1. Multi-word natural-language question where "Summarize", "my", and "report" are absent from "Quarterly Sales"
        val naturalSales = retrieval.search(
            profileId = profileId,
            query = "Summarize my quarterly sales report",
            scope = RetrievalScope.LOCAL_READ,
            policyEpoch = 1L,
        )
        assertTrue("Expected 'Quarterly Sales' to be retrieved", naturalSales.isNotEmpty())
        assertEquals("Quarterly Sales", naturalSales.first().title)

        // 2. Real-life punctuation: apostrophe, parentheses, question mark
        val q3Question = retrieval.search(
            profileId = profileId,
            query = "What's my Q3 revenue (USD)?",
            scope = RetrievalScope.LOCAL_READ,
            policyEpoch = 1L,
        )
        assertEquals("Q3 Revenue (USD)", q3Question.firstOrNull()?.title)

        // 3. Hyphens, standalone dashes, colons, and prefix wildcards must never throw SQLiteException
        val hyphenHits = retrieval.search(profileId, "foo-bar", RetrievalScope.LOCAL_READ, 1L)
        assertEquals("Q3 Revenue (USD)", hyphenHits.firstOrNull()?.title)

        val dashHits = retrieval.search(profileId, "Q3 - revenue", RetrievalScope.LOCAL_READ, 1L)
        assertEquals("Q3 Revenue (USD)", dashHits.firstOrNull()?.title)

        val colonHits = retrieval.search(profileId, "key:value", RetrievalScope.LOCAL_READ, 1L)
        assertEquals("Q3 Revenue (USD)", colonHits.firstOrNull()?.title)

        val prefixHits = retrieval.search(profileId, "100*", RetrievalScope.LOCAL_READ, 1L)
        assertEquals("Q3 Revenue (USD)", prefixHits.firstOrNull()?.title)

        // 4. Pure boolean / punctuation strings return empty cleanly without SQL syntax error
        assertTrue(retrieval.search(profileId, "AND / OR / NOT", RetrievalScope.LOCAL_READ, 1L).isEmpty())
        assertTrue(retrieval.search(profileId, "??? () : - * \"\"", RetrievalScope.LOCAL_READ, 1L).isEmpty())

        // 5. Unlocked Vault RAM search also benefits from natural-language stop-word fallback
        val env = KeyEnvelopeService.createKeyEnvelope("pw", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        val access = vaultSession.unlock(profileId, "pw", env, 1L, nowMs = 1_000L)
        ramIndex.indexRecord(
            access = access,
            policyEpoch = 1L,
            recordId = "30000000-0000-4000-8000-000000000099",
            revision = 1L,
            policyVersion = 1L,
            kind = RecordKind.NOTE,
            title = "Medical Insurance Policy",
            body = "Deductible is $500 per calendar year.",
        )
        val vaultNatural = retrieval.search(
            profileId = profileId,
            query = "Show me my medical deductible",
            scope = RetrievalScope.LOCAL_READ,
            policyEpoch = 1L,
            vaultAccess = access,
        )
        assertTrue(vaultNatural.any { it.title == "Medical Insurance Policy" && it.storageTier == StorageTier.VAULT })
    }

    @Test
    fun `NormalFtsIndex handles repeated edits, policy downgrades, and orphan cleanup on clearAllTables`() = runTest {
        val profileId = "11111111-1111-4111-8111-111111111111"
        val recordId = "00000000-0000-4000-8000-000000000077"
        val ramIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)

        insertNormal(profileId, recordId, "Draft Roadmap", "alpha milestone", "APPROVED_CLOUD")
        assertEquals(1, retrieval.search(profileId, "alpha", RetrievalScope.CLOUD_ELIGIBLE, 1L).size)

        // Edit body + downgrade egress policy to NEVER: old term disappears, cloud index drops record
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = recordId,
                revision = 2L,
                kind = "note",
                title = "Final Roadmap",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 2L,
                policyEpoch = 2L,
                recordJson = "{}",
                payloadBytes = 14L,
                updatedAt = "2026-11-29T12:00:00.000Z",
            )
        )
        ftsIndex.indexNormalRecord(profileId, recordId, "Final Roadmap", "omega milestone", "NORMAL", "NEVER")

        assertTrue(retrieval.search(profileId, "alpha", RetrievalScope.LOCAL_READ, 2L).isEmpty())
        assertTrue(retrieval.search(profileId, "omega", RetrievalScope.CLOUD_ELIGIBLE, 2L).isEmpty())
        val editedLocal = retrieval.search(profileId, "omega", RetrievalScope.LOCAL_READ, 2L)
        assertEquals(1, editedLocal.size)
        assertEquals("Final Roadmap", editedLocal.first().title)

        // Simulate Delete All Local Data: db.clearAllTables() + ftsIndex.ensureTables() scrubs FTS virtual tables
        db.clearAllTables()
        ftsIndex.ensureTables()
        assertFalse(ftsIndex.search(profileId, "omega", cloudEligibleOnly = false).isNotEmpty())
    }
}
