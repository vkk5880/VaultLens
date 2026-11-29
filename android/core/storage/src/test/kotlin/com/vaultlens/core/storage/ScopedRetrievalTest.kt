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

    @Test
    fun `natural near-or-asterisk queries, deep-body Pass 3 scoring, and VaultRam hyphen-prefix-removeRecord work`() = runTest {
        val profileId = "11111111-1111-4111-8111-111111111111"
        val ramIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)

        assertFalse(NormalFtsIndex.isHostileFtsSyntax("notes near (station)"))
        assertFalse(NormalFtsIndex.isHostileFtsSyntax("compare A and *B*"))
        assertTrue(NormalFtsIndex.isHostileFtsSyntax("\"budget\" OR * NEAR(x, 1)"))

        val padding = "filler ".repeat(60) // > 400 chars so target keyword is past 240-char snippet
        insertNormal(profileId, "00000000-0000-4000-8000-000000000081", "Station Guide", "Train notes near station timetable", "NEVER")
        insertNormal(profileId, "00000000-0000-4000-8000-000000000082", "Long Ledger", "${padding}quarterly reconciliation", "NEVER")
        insertNormal(profileId, "00000000-0000-4000-8000-000000000083", "Short Note", "quarterly memo", "NEVER")

        val nearNatural = retrieval.search(profileId, "notes near (station)", RetrievalScope.LOCAL_READ, 1L)
        assertTrue(nearNatural.any { it.title == "Station Guide" })

        val deepPass3 = retrieval.search(profileId, "quarterly reconciliation missingword", RetrievalScope.LOCAL_READ, 1L)
        assertEquals("Long Ledger", deepPass3.firstOrNull()?.title)

        val env = KeyEnvelopeService.createKeyEnvelope("pw", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        val access = vaultSession.unlock(profileId, "pw", env, 1L, nowMs = 1_000L)
        ramIndex.indexRecord(access, 1L, "40000000-0000-4000-8000-000000000001", 1L, 1L, RecordKind.NOTE, "Config", "foo-bar api_v2 token")
        ramIndex.indexRecord(access, 1L, "40000000-0000-4000-8000-000000000002", 1L, 1L, RecordKind.NOTE, "Other", "unrelated note")

        assertEquals(1, ramIndex.search(access, 1L, "foo").size)
        assertEquals(1, ramIndex.search(access, 1L, "api").size)
        assertEquals(1, ramIndex.search(access, 1L, "tok*").size)
        ramIndex.removeRecord("40000000-0000-4000-8000-000000000001")
        assertEquals(1, ramIndex.size())
        assertTrue(ramIndex.search(access, 1L, "foo").isEmpty())
    }

    @Test
    fun `supports CJK substring search, English contractions, 1-char digits, and NFC combining marks across Normal and Vault`() = runTest {
        val profileId = "11111111-1111-4111-8111-111111111111"
        val ramIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)

        insertNormal(
            profileId = profileId,
            id = "00000000-0000-4000-8000-000000000091",
            title = "2026年第三季度财务报告",
            body = "本季度营收与净利润均实现稳健增长。",
            egressPolicy = "APPROVED_CLOUD",
        )
        insertNormal(
            profileId = profileId,
            id = "00000000-0000-4000-8000-000000000092",
            title = "Quarterly Sales",
            body = "Enterprise renewals closed on schedule.",
            egressPolicy = "NEVER",
        )
        insertNormal(
            profileId = profileId,
            id = "00000000-0000-4000-8000-000000000093",
            title = "Cafe\u0301 नमस्ते Guide",
            body = "Decomposed accent and Devanagari combining marks.",
            egressPolicy = "NEVER",
        )

        // CJK substring query matches inside longer unsegmented Han title/body
        val cjkLocal = retrieval.search(profileId, "财务报告", RetrievalScope.LOCAL_READ, 1L)
        assertEquals("2026年第三季度财务报告", cjkLocal.firstOrNull()?.title)
        val cjkCloud = retrieval.search(profileId, "财务报告", RetrievalScope.CLOUD_ELIGIBLE, 1L)
        assertEquals("2026年第三季度财务报告", cjkCloud.firstOrNull()?.title)

        // English contractions ("didn't", "don't", "wouldn't") do not poison stop-word stripping
        val contractionHits = retrieval.search(
            profileId = profileId,
            query = "Why didn't Quarterly Sales close?",
            scope = RetrievalScope.LOCAL_READ,
            policyEpoch = 1L,
        )
        assertEquals("Quarterly Sales", contractionHits.firstOrNull()?.title)

        // NFC normalization & Unicode combining marks (\p{M})
        val nfcHits = retrieval.search(profileId, "café", RetrievalScope.LOCAL_READ, 1L)
        assertEquals(1, nfcHits.size)
        val devanagariHits = retrieval.search(profileId, "नमस्ते", RetrievalScope.LOCAL_READ, 1L)
        assertEquals(1, devanagariHits.size)

        // Vault RAM search: CJK substring, "Room 7" 1-char digit, contraction fallback, and limit clamping
        val env = KeyEnvelopeService.createKeyEnvelope("pw", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        val access = vaultSession.unlock(profileId, "pw", env, 1L, nowMs = 1_000L)
        ramIndex.indexRecord(
            access = access,
            policyEpoch = 1L,
            recordId = "50000000-0000-4000-8000-000000000001",
            revision = 1L,
            policyVersion = 1L,
            kind = RecordKind.NOTE,
            title = "2026年第三季度财务报告（机密）",
            body = "董事会内部审计摘要",
        )
        ramIndex.indexRecord(
            access = access,
            policyEpoch = 1L,
            recordId = "50000000-0000-4000-8000-000000000002",
            revision = 1L,
            policyVersion = 1L,
            kind = RecordKind.NOTE,
            title = "Room 7",
            body = "Safe deposit locker combination memo",
        )
        ramIndex.indexRecord(
            access = access,
            policyEpoch = 1L,
            recordId = "50000000-0000-4000-8000-000000000003",
            revision = 1L,
            policyVersion = 1L,
            kind = RecordKind.NOTE,
            title = "Room 8",
            body = "Empty conference room",
        )

        assertEquals(1, ramIndex.search(access, 1L, "财务报告", limit = 0).size)
        val room7Direct = ramIndex.search(access, 1L, "Room 7")
        assertEquals(1, room7Direct.size)
        assertEquals("Room 7", room7Direct.single().title)

        val room7Fallback = retrieval.search(
            profileId = profileId,
            query = "Didn't someone check Room 7 keycard?",
            scope = RetrievalScope.LOCAL_READ,
            policyEpoch = 1L,
            vaultAccess = access,
        )
        assertEquals("Room 7", room7Fallback.firstOrNull()?.title)
    }

    @Test
    fun `rejects cross-profile VaultAccessScope so Vault RAM entries never leak across profiles`() = runTest {
        val profileA = "11111111-1111-4111-8111-111111111111"
        val profileB = "22222222-2222-4222-8222-222222222222"
        val ramIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val retrieval = ScopedRetrieval(db, ftsIndex, ramIndex, vaultSession)

        insertNormal(
            profileId = profileB,
            id = "00000000-0000-4000-8000-000000000101",
            title = "Profile B Normal",
            body = "sharedproject baseline note",
            egressPolicy = "NEVER",
        )

        val envA = KeyEnvelopeService.createKeyEnvelope("pw-a", "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")
        val accessA = vaultSession.unlock(profileA, "pw-a", envA, 1L, nowMs = 1_000L)
        ramIndex.indexRecord(
            access = accessA,
            policyEpoch = 1L,
            recordId = "60000000-0000-4000-8000-000000000001",
            revision = 1L,
            policyVersion = 1L,
            kind = RecordKind.NOTE,
            title = "Profile A Vault Secret",
            body = "sharedproject confidential vault memo",
        )

        // Passing profileA's unlocked VaultAccessScope when searching profileB must NEVER return profileA's Vault entry
        val profileBHits = retrieval.search(
            profileId = profileB,
            query = "sharedproject",
            scope = RetrievalScope.LOCAL_READ,
            policyEpoch = 1L,
            vaultAccess = accessA,
        )
        assertEquals(1, profileBHits.size)
        assertEquals("Profile B Normal", profileBHits.single().title)
        assertTrue(profileBHits.none { it.storageTier == StorageTier.VAULT })

        // Searching profileA with its own VaultAccessScope still returns its Vault entry
        val profileAHits = retrieval.search(
            profileId = profileA,
            query = "sharedproject",
            scope = RetrievalScope.LOCAL_READ,
            policyEpoch = 1L,
            vaultAccess = accessA,
        )
        assertEquals(1, profileAHits.size)
        assertEquals("Profile A Vault Secret", profileAHits.single().title)
        assertEquals(StorageTier.VAULT, profileAHits.single().storageTier)
    }
}
