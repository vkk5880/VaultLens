package com.vaultlens.core.storage

import androidx.room.Room
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultSession
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicLong

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class TierTransitionFaultTest {

    private class SimulatedCrashException(stage: TransitionStage) : RuntimeException("Crash at $stage")

    private lateinit var db: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var ledger: CanonicalBudgetLedger
    private lateinit var ftsIndex: NormalFtsIndex
    private lateinit var vaultSession: VaultSession
    private lateinit var vaultRamIndex: VaultRamSearchIndex
    private lateinit var engine: TierTransitionEngine
    private lateinit var cipher: VaultCipher

    private val profileId = "11111111-1111-4111-8111-111111111111"
    private val namespace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    private val canary = "CANARY_ZERO_LEAK_TOKEN_987654"

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        writerLock = ProfileWriterLock()
        ledger = CanonicalBudgetLedger(db, writerLock)
        ftsIndex = NormalFtsIndex(db)
        vaultSession = VaultSession()
        cipher = VaultCipher(object : KeyUsageBudget {
            override suspend fun reserve(
                profileId: String,
                namespace: String,
                keyId: String,
                policyEpoch: Long,
                isCancelled: () -> Boolean,
            ): Long = ledger.reserveKeyInvocation(namespace, keyId)
        })
    }

    @After
    fun tearDown() {
        db.close()
    }

    private suspend fun seedNormalWithCanary(recordId: String) {
        val body = "Confidential report containing $canary inside plaintext"
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = recordId,
                revision = 1L,
                kind = "note",
                title = "Canary $canary",
                storageTier = "NORMAL",
                egressPolicy = "APPROVED_CLOUD",
                syncPolicy = "CIPHERTEXT_OPT_IN",
                policyVersion = 1L,
                policyEpoch = 1L,
                recordJson = body,
                payloadBytes = body.length.toLong(),
                updatedAt = "2026-11-28T12:00:00.000Z",
            )
        )
        db.revisionDao().insert(RevisionEntity(profileId, recordId, 1L, body))
        db.chunkDao().upsertAll(listOf(ChunkEntity(profileId, "chk-1", recordId, 1L, 1, body, 0, body.length.toLong())))
        db.draftDao().upsert(DraftEntity(profileId, "drf-1", "message", recordId, 1L, 1L, canary, "2026-11-28T12:00:00.000Z"))
        db.outboxDao().upsert(OutboxEntity(profileId, "op-old-1", recordId, "NORMAL", "pending", 0, null, canary))
        ftsIndex.indexNormalRecord(profileId, recordId, "Canary $canary", body, "NORMAL", "APPROVED_CLOUD")
    }

    private suspend fun assertZeroCanaryInNormalTables(recordId: String) {
        assertNull(db.normalRecordDao().getById(profileId, recordId))
        assertNull(db.revisionDao().getRevision(profileId, recordId, 1L))
        assertTrue(db.chunkDao().listForRecord(profileId, recordId).isEmpty())
        assertTrue(ftsIndex.search(profileId, canary, cloudEligibleOnly = false).isEmpty())
        assertTrue(ftsIndex.search(profileId, canary, cloudEligibleOnly = true).isEmpty())
        val outbox = db.outboxDao().listByProfile(profileId)
        assertTrue(outbox.all { it.state == "quarantined" && !it.wireJson.contains(canary) })
    }

    @Test
    fun `crash fault injection at FENCED, STAGED, and COMMITTED recovers cleanly with zero canary leaks`() = runTest {
        vaultRamIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        engine = TierTransitionEngine(db, writerLock, ftsIndex, vaultRamIndex, vaultSession)
        val env = KeyEnvelopeService.createKeyEnvelope("vault-pass", namespace)
        val access: VaultAccessScope = vaultSession.unlock(profileId, "vault-pass", env, 1L, nowMs = 1_000L)
        val epoch = AtomicLong(1L)

        for ((idx, crashStage) in listOf(TransitionStage.FENCED, TransitionStage.STAGED, TransitionStage.COMMITTED).withIndex()) {
            val recordId = "22222222-2222-4222-8222-00000000000$idx"
            val opId = "33333333-3333-4333-8333-00000000000$idx"
            seedNormalWithCanary(recordId)

            var crashed = false
            try {
                engine.moveNormalToVault(
                    profileId = profileId,
                    recordId = recordId,
                    operationId = opId,
                    access = access,
                    cipher = cipher,
                    wasPreviouslySynced = true,
                    onEpochBump = { epoch.incrementAndGet() },
                    onStagePersisted = { stage ->
                        if (stage == crashStage) throw SimulatedCrashException(stage)
                    },
                )
            } catch (_: SimulatedCrashException) {
                crashed = true
            }
            assertTrue("Expected simulated crash at $crashStage", crashed)
            // Even before recovery finishes, FENCED must already scrub Normal FTS
            assertTrue(ftsIndex.search(profileId, canary, cloudEligibleOnly = false).isEmpty())

            val recovered = engine.recoverPendingTransitions(
                profileId = profileId,
                access = access,
                cipher = cipher,
                onEpochBump = { epoch.incrementAndGet() },
            )
            assertEquals(1, recovered)
            assertZeroCanaryInNormalTables(recordId)

            val sealed = db.vaultEnvelopeDao().getById(profileId, recordId)
            assertNotNull(sealed)
            val opened = VaultPackageCodec.openPackage(access, recordId, 1L, sealed!!.ciphertext)
            assertTrue(opened.value.text.contains(canary))
        }
    }

    @Test
    fun `repeated Normal-Vault-Normal round-trips reconcile Vault byte quota and recover deleted FENCED records`() = runTest {
        vaultRamIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        engine = TierTransitionEngine(db, writerLock, ftsIndex, vaultRamIndex, vaultSession)
        val env = KeyEnvelopeService.createKeyEnvelope("vault-pass", namespace)
        val epoch = AtomicLong(1L)
        val recordId = "55555555-5555-4555-8555-555555555555"

        seedNormalWithCanary(recordId)
        db.blobManifestDao().upsert(
            BlobManifestEntity(profileId, "bm-1", recordId, 1L, "files", 64L, "a".repeat(64), "READY", "NORMAL")
        )
        db.proposalDao().upsert(
            ProposalEntity(profileId, "prop-1", recordId, 1L, 1L, """{"summary":"edit"}""")
        )

        // Round 1: Normal -> Vault
        var access = vaultSession.unlock(profileId, "vault-pass", env, epoch.get(), nowMs = 1_000L)
        engine.moveNormalToVault(
            profileId = profileId,
            recordId = recordId,
            access = access,
            cipher = cipher,
            onEpochBump = { epoch.incrementAndGet() },
        )
        assertTrue(db.blobManifestDao().listForRecord(profileId, recordId).isEmpty())
        val round1Envelope = db.vaultEnvelopeDao().getById(profileId, recordId)!!
        assertEquals(
            round1Envelope.ciphertext.size.toLong(),
            db.settingDao().get("profile:$profileId:vaultCipherBytes")?.longValue,
        )

        // Downgrade Vault -> Normal: quota must return to 0L and revision must advance monotonically
        access = vaultSession.unlock(profileId, "vault-pass", env, epoch.get(), nowMs = 2_000L)
        engine.moveVaultToNormal(
            profileId = profileId,
            recordId = recordId,
            access = access,
            explicitUserConfirmation = true,
            onEpochBump = { epoch.incrementAndGet() },
        )
        assertEquals(0L, db.settingDao().get("profile:$profileId:vaultCipherBytes")?.longValue)
        val restoredNormal = db.normalRecordDao().getById(profileId, recordId)!!
        assertEquals(2L, restoredNormal.revision)

        // Edit Normal record and move back to Vault (Round 2): quota equals single envelope size, no leak
        val editedBody = "Updated report v3 $canary"
        db.normalRecordDao().upsert(restoredNormal.copy(revision = 3L, recordJson = editedBody, payloadBytes = editedBody.length.toLong()))
        ftsIndex.indexNormalRecord(profileId, recordId, restoredNormal.title, editedBody, "NORMAL", "NEVER")

        access = vaultSession.unlock(profileId, "vault-pass", env, epoch.get(), nowMs = 3_000L)
        engine.moveNormalToVault(
            profileId = profileId,
            recordId = recordId,
            access = access,
            cipher = cipher,
            onEpochBump = { epoch.incrementAndGet() },
        )
        val round2Envelope = db.vaultEnvelopeDao().getById(profileId, recordId)!!
        assertEquals(3L, round2Envelope.revision)
        assertEquals(
            round2Envelope.ciphertext.size.toLong(),
            db.settingDao().get("profile:$profileId:vaultCipherBytes")?.longValue,
        )

        // Deleted source record while journal is at FENCED must clean up journal instead of looping forever
        val deletedRecordId = "66666666-6666-4666-8666-666666666666"
        db.journalDao().upsert(
            JournalEntity(
                profileId = profileId,
                operationId = "op-deleted-fenced",
                recordId = deletedRecordId,
                state = TransitionStage.FENCED.name,
                kind = "transition",
                revision = 1L,
            )
        )
        val cleanedDeleted = engine.recoverPendingTransitions(profileId)
        assertEquals(1, cleanedDeleted)
        assertTrue(db.journalDao().listIncomplete(profileId).isEmpty())
    }
}
