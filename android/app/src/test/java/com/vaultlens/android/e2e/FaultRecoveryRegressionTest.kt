package com.vaultlens.android.e2e

import androidx.room.Room
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.KeyEnvelope
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.crypto.LockReason
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultSession
import com.vaultlens.core.storage.CanonicalBudgetLedger
import com.vaultlens.core.storage.NormalFtsIndex
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.RetrievalScope
import com.vaultlens.core.storage.ScopedRetrieval
import com.vaultlens.core.storage.TierTransitionEngine
import com.vaultlens.core.storage.TransitionStage
import com.vaultlens.core.storage.VaultLensDatabase
import com.vaultlens.core.storage.VaultRamSearchIndex
import org.junit.Assert.assertFalse
import com.vaultlens.core.sync.SyncCrypto
import com.vaultlens.core.sync.SyncWireCodec
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicLong

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class FaultRecoveryRegressionTest {

    private class InjectedFault(stage: TransitionStage) : RuntimeException("Injected fault at $stage")

    private val profileId = "11111111-1111-4111-8111-111111111111"
    private val namespace = "22222222-2222-4222-8222-222222222222"
    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }

    @Test
    fun `interrupted tier transitions recover across all stages and Vault lock zeroes RAM retrieval immediately`() = runTest {
        val db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()

        try {
            val writerLock = ProfileWriterLock()
            val fts = NormalFtsIndex(db)
            val ledger = CanonicalBudgetLedger(db, writerLock)
            val session = VaultSession()
            val ramIndex = VaultRamSearchIndex(session, backgroundScope)
            val engine = TierTransitionEngine(db, writerLock, fts, ramIndex, session)
            val retrieval = ScopedRetrieval(db, fts, ramIndex, session)
            val cipher = VaultCipher(object : KeyUsageBudget {
                override suspend fun reserve(
                    profileId: String,
                    namespace: String,
                    keyId: String,
                    policyEpoch: Long,
                    isCancelled: () -> Boolean,
                ) = ledger.reserveKeyInvocation(namespace, keyId)
            })

            val env = KeyEnvelopeService.createKeyEnvelope("vault-fault-pass", namespace)
            var epoch = 1L
            val access = session.unlock(profileId, "vault-fault-pass", env, epoch, nowMs = 1_000L)
            val canary = "CANARY_FAULT_RECOVERY_777"

            listOf(
                TransitionStage.FENCED,
                TransitionStage.STAGED,
                TransitionStage.COMMITTED,
                TransitionStage.CLEANED,
            ).forEachIndexed { idx, crashAt ->
                val recordId = "33330000-0000-4000-8000-00000000000$idx"
                val opId = "44440000-0000-4000-8000-00000000000$idx"
                val body = "Moved document $canary step $idx"
                db.normalRecordDao().upsert(
                    NormalRecordEntity(
                        profileId = profileId,
                        id = recordId,
                        revision = 1L,
                        kind = "note",
                        title = "Doc $idx $canary",
                        storageTier = "NORMAL",
                        egressPolicy = "APPROVED_CLOUD",
                        syncPolicy = "CIPHERTEXT_OPT_IN",
                        policyVersion = 1L,
                        policyEpoch = epoch,
                        recordJson = body,
                        payloadBytes = body.length.toLong(),
                        updatedAt = "2026-11-28T12:00:00.000Z",
                    )
                )
                fts.indexNormalRecord(profileId, recordId, "Doc $idx $canary", body, "NORMAL", "APPROVED_CLOUD")

                var hitFault = false
                try {
                    engine.moveNormalToVault(
                        profileId = profileId,
                        recordId = recordId,
                        operationId = opId,
                        access = access,
                        cipher = cipher,
                        wasPreviouslySynced = true,
                        onEpochBump = { epoch += 1L; epoch },
                        onStagePersisted = { st -> if (st == crashAt) throw InjectedFault(st) },
                    )
                } catch (_: InjectedFault) {
                    hitFault = true
                }
                assertTrue("Expected fault injection at $crashAt", hitFault)

                if (crashAt != TransitionStage.CLEANED) {
                    val recovered = engine.recoverPendingTransitions(
                        profileId = profileId,
                        access = access,
                        cipher = cipher,
                        onEpochBump = { epoch += 1L; epoch },
                    )
                    assertEquals(1, recovered)
                }
                assertNull(db.normalRecordDao().getById(profileId, recordId))
                assertTrue(fts.search(profileId, canary, cloudEligibleOnly = false).isEmpty())

                val sealed = db.vaultEnvelopeDao().getById(profileId, recordId)!!
                val opened = VaultPackageCodec.openPackage(access, recordId, 1L, sealed.ciphertext)
                assertTrue(opened.value.text.contains(canary))
            }

            // Stale access from earlier policy epoch is refused after tier-transition epoch bumps
            assertTrue(retrieval.search(profileId, canary, RetrievalScope.LOCAL_READ, epoch, access).isEmpty())

            // Re-unlocking at current epoch restores Vault RAM search hits, and Lock wipes them immediately
            val freshAccess = session.unlock(profileId, "vault-fault-pass", env, epoch, nowMs = 2_000L)
            for (i in 0..3) {
                val id = "33330000-0000-4000-8000-00000000000$i"
                val sealed = db.vaultEnvelopeDao().getById(profileId, id)!!
                val opened = VaultPackageCodec.openPackage(freshAccess, id, 1L, sealed.ciphertext)
                ramIndex.indexRecord(
                    access = freshAccess,
                    policyEpoch = epoch,
                    recordId = id,
                    revision = 1L,
                    policyVersion = 1L,
                    kind = com.vaultlens.core.contracts.RecordKind.NOTE,
                    title = opened.value.title,
                    body = opened.value.text,
                )
            }
            val hitsBeforeLock = retrieval.search(profileId, canary, RetrievalScope.LOCAL_READ, epoch, freshAccess)
            assertTrue(hitsBeforeLock.isNotEmpty())

            // Mid-session lock scrubs RAM search index and blocks further Vault reads
            session.lock(LockReason.MANUAL)
            val hitsAfterLock = retrieval.search(profileId, canary, RetrievalScope.LOCAL_READ, epoch, freshAccess)
            assertTrue(hitsAfterLock.isEmpty())

            assertFalse(session.isCurrent(freshAccess, epoch))
            assertTrue(freshAccess.job.isCancelled)
        } finally {
            db.close()
        }
    }

    @Test
    fun `app integrates cross-platform WebCrypto SyncOperation decryption parity`() {
        val goldenEnvelopeJson =
            """{"version":1,"namespace":"11111111-1111-4111-8111-111111111111","keyId":"22222222-2222-4222-8222-222222222222","kdf":{"version":1,"iterations":600000,"salt":"az9Eo41z_kGfu548ufIL_w"},"wrapped":{"iv":"q03cMCNpokfh5Sab","ciphertext":"-pHPOy4XF9FSqIhO7FbTnKRX4y2qts_DKIfef0Dor7bnW8HAsEXqrOWbf8MVNr0f"},"canary":{"iv":"QarkM2ugE6wbw-Yv","ciphertext":"rYuxfkAnlITm8ZpHNL9179m2u8u2usgPhxDlMTRRcSNWuwj-OGSQ"}}"""
        val goldenSyncWire =
            """{"version":1,"operationId":"33333333-3333-4333-8333-333333333333","uid":"aliceGoogleUid01","namespace":"11111111-1111-4111-8111-111111111111","tier":"NORMAL","deviceId":"44444444-4444-4444-8444-444444444444","generation":1,"policyEpoch":5,"recordId":"55555555-5555-4555-8555-555555555555","localRevision":1,"baseRevision":null,"targetRevision":"66666666-6666-4666-8666-666666666666","tombstone":false,"sealed":{"identity":{"version":1,"purpose":"sync","namespace":"11111111-1111-4111-8111-111111111111","tier":"NORMAL","id":"55555555-5555-4555-8555-555555555555","revision":1,"schemaVersion":1,"keyId":"22222222-2222-4222-8222-222222222222","manifestId":null,"chunkIndex":null,"chunkCount":null},"iv":"z3vEGuJsIqeY-vG8","ciphertext":"K1nGjnS6ivgAIcUgYQ3uKfEcMfwzaaR47xNQPspxMqh9_y-i1zn7bcjszVnHWUELLgGY_ekmEG87CBv9SKEbrwdU5TE6Q0OJPPrjrAMXEVbwK1bCThfpyXCKVx3Blh66YakvLTewaWVQJvBs"}}"""
        val parsed = SyncWireCodec.parseOperation(goldenSyncWire)
        val env = json.decodeFromString(KeyEnvelope.serializer(), goldenEnvelopeJson)
        val dek = KeyEnvelopeService.unlockReadOnlyKey("vault-passphrase-!@#", env, env.namespace, env.keyId)
        val plain = SyncCrypto.openSyncOperation(dek, parsed.toHeader(), env.keyId, goldenSyncWire) { false }
        assertTrue(plain.toString(Charsets.UTF_8).contains("Synced Note"))
    }
}
