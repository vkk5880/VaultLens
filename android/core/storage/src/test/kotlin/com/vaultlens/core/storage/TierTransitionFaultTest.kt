package com.vaultlens.core.storage

import androidx.room.Room
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.SourceRef
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultAttachmentRef
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.VaultPackage
import com.vaultlens.core.crypto.VaultPackageCodec
import com.vaultlens.core.crypto.VaultPackageEntry
import com.vaultlens.core.crypto.VaultSession
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File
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

    @Test
    fun `transition preserves unrelated drafts, avoids writerLock deadlock on epoch bump, blocks SECRET downgrade, and preserves metadata`() = runTest {
        vaultRamIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        engine = TierTransitionEngine(db, writerLock, ftsIndex, vaultRamIndex, vaultSession)
        val env = KeyEnvelopeService.createKeyEnvelope("vault-pass", namespace)
        val epoch = AtomicLong(1L)
        val access = vaultSession.unlock(profileId, "vault-pass", env, 1L, nowMs = 1_000L)

        val targetId = "77777777-7777-4777-8777-777777777771"
        val otherId = "77777777-7777-4777-8777-777777777772"
        val secretId = "77777777-7777-4777-8777-777777777773"
        val ancestorId = "77777777-7777-4777-8777-777777777774"
        val attId = "77777777-7777-4777-8777-777777777775"

        seedNormalWithCanary(targetId)
        db.draftDao().upsert(DraftEntity(profileId, "drf-other", "message", otherId, 1L, 1L, "keep-me", "2026-11-28T12:00:00.000Z"))

        // Moving targetId using writerLock inside onEpochBump must NOT self-deadlock and must keep drf-other
        engine.moveNormalToVault(
            profileId = profileId,
            recordId = targetId,
            access = access,
            cipher = cipher,
            onEpochBump = {
                writerLock.withProfileTransaction(db, profileId) {
                    epoch.incrementAndGet()
                }
            },
        )
        assertEquals(1, db.draftDao().deleteByRecord(profileId, otherId))

        // SECRET cannot be downgraded to Normal
        val secretPkg = VaultPackage(
            value = VaultPackageEntry(
                metadata = RecordMetadata(
                    id = secretId,
                    profileId = profileId,
                    revision = 1L,
                    kind = RecordKind.SECRET,
                    policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L),
                    createdAt = "2026-11-28T10:00:00Z",
                    updatedAt = "2026-11-28T10:00:00Z",
                    state = RecordState.ACTIVE,
                    origin = RecordOrigin.CAPTURED,
                ),
                title = "API Key",
                capturedAt = "2026-11-28T10:00:00Z",
                text = "sk-secret",
            )
        )
        db.vaultEnvelopeDao().upsert(
            VaultEnvelopeEntity(profileId, secretId, 1L, 1, VaultPackageCodec.sealPackage(cipher, access, secretPkg))
        )
        var secretRejected = false
        try {
            engine.moveVaultToNormal(profileId, secretId, access, explicitUserConfirmation = true) {
                epoch.incrementAndGet()
            }
        } catch (e: CryptoPolicyException) {
            secretRejected = e.message == "POLICY_DENIED"
        }
        assertTrue(secretRejected)

        // Vault -> Normal -> Vault preserves createdAt, tags, lineage, attachments and removes only moved record from RAM index
        val docId = "77777777-7777-4777-8777-777777777776"
        val docPkg = VaultPackage(
            version = 1,
            value = VaultPackageEntry(
                metadata = RecordMetadata(
                    id = docId,
                    profileId = profileId,
                    revision = 2L,
                    kind = RecordKind.DOCUMENT,
                    policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.NEVER, 1L),
                    createdAt = "2026-01-15T08:00:00Z",
                    updatedAt = "2026-11-29T10:00:00Z",
                    state = RecordState.ACTIVE,
                    lineage = listOf(SourceRef(ancestorId, profileId, 1L, 1L)),
                    origin = RecordOrigin.DERIVED,
                ),
                title = "Tax Filing",
                tags = listOf("taxes", "q3"),
                capturedAt = "2026-01-15T08:00:00Z",
                text = "Filed 2026 return",
                attachmentIds = listOf(attId),
            ),
            attachments = listOf(
                VaultAttachmentRef(
                    id = attId,
                    sourceId = attId,
                    revision = 2L,
                    mime = "application/pdf",
                    checksumSha256 = "b".repeat(64),
                    bytes = 128L,
                    chunkCount = 1,
                )
            ),
        )
        db.vaultEnvelopeDao().upsert(
            VaultEnvelopeEntity(profileId, docId, 2L, 1, VaultPackageCodec.sealPackage(cipher, access, docPkg))
        )
        vaultRamIndex.indexRecord(access, 1L, docId, 2L, 1L, RecordKind.DOCUMENT, "Tax Filing", "Filed 2026 return")
        vaultRamIndex.indexRecord(access, 1L, otherId, 1L, 1L, RecordKind.NOTE, "Keep RAM", "stays indexed")

        engine.moveVaultToNormal(profileId, docId, access, explicitUserConfirmation = true) {
            writerLock.withProfileTransaction(db, profileId) {
                epoch.incrementAndGet()
            }
        }
        assertEquals(1, vaultRamIndex.size())
        assertEquals(1, db.lineageDao().getAncestors(profileId, docId).size)
        assertEquals(1, db.blobManifestDao().listForRecord(profileId, docId).size)

        val freshAccess = vaultSession.unlock(profileId, "vault-pass", env, 1L, nowMs = 5_000L)
        engine.moveNormalToVault(profileId, docId, access = freshAccess, cipher = cipher, onEpochBump = { epoch.incrementAndGet() })
        val reSealed = db.vaultEnvelopeDao().getById(profileId, docId)!!
        val reopened = VaultPackageCodec.openPackage(freshAccess, docId, reSealed.revision, reSealed.ciphertext)
        assertEquals("2026-01-15T08:00:00Z", reopened.value.metadata.createdAt)
        assertEquals(listOf("taxes", "q3"), reopened.value.tags)
        assertEquals(listOf(ancestorId), reopened.value.metadata.lineage.map { it.id })
        assertEquals(listOf(attId), reopened.attachments.map { it.id })
        // Plaintext SQLite lineage_edges must be scrubbed once Normal -> Vault reaches CLEANED
        assertTrue(db.lineageDao().getAncestors(profileId, docId).isEmpty())
    }

    @Test
    fun `AttachmentBlobStore migrates blobs across Normal-Vault-Normal transitions and scrubs unreferenced plaintext files`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        File(ctx.filesDir, "vaultlens_blobs").deleteRecursively()
        val blobStore = AttachmentBlobStore(ctx)
        vaultRamIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        engine = TierTransitionEngine(
            db = db,
            writerLock = writerLock,
            ftsIndex = ftsIndex,
            vaultRamIndex = vaultRamIndex,
            vaultSession = vaultSession,
            blobStore = blobStore,
        )
        val env = KeyEnvelopeService.createKeyEnvelope("vault-pass", namespace)
        val epoch = AtomicLong(1L)
        var access = vaultSession.unlock(profileId, "vault-pass", env, epoch.get(), nowMs = 1_000L)

        // Multi-chunk attachment (> 256 KiB -> chunkCount == 2)
        val pdfBytes = ByteArray(AttachmentBlobStore.CHUNK_BYTES + 12_345) { idx -> ((idx * 31 + 7) and 0xFF).toByte() }
        val storedNormal = blobStore.storeNormalBlob(pdfBytes)
        assertTrue(blobStore.hasNormalBlob(storedNormal.checksumSha256))

        val docId = "88888888-8888-4888-8888-888888888881"
        val manifestId = "88888888-8888-4888-8888-888888888882"
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = docId,
                revision = 1L,
                kind = "document",
                title = "Board Deck PDF",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = 1L,
                recordJson = "Board deck summary",
                payloadBytes = 18L,
                updatedAt = "2026-11-29T10:00:00Z",
            )
        )
        db.blobManifestDao().upsert(
            BlobManifestEntity(
                profileId = profileId,
                id = manifestId,
                recordId = docId,
                revision = 1L,
                backend = "files",
                bytes = storedNormal.bytes,
                checksum = storedNormal.checksumSha256,
                state = "READY",
                partition = "NORMAL",
            )
        )
        ftsIndex.indexNormalRecord(profileId, docId, "Board Deck PDF", "Board deck summary", "NORMAL", "NEVER", "document")

        // Move Normal -> Vault: encrypts chunks into Vault blob store and scrubs/deletes plaintext Normal blob
        engine.moveNormalToVault(
            profileId = profileId,
            recordId = docId,
            access = access,
            cipher = cipher,
            onEpochBump = { epoch.incrementAndGet() },
        )
        assertFalse("Plaintext Normal blob must be deleted after CLEANED", blobStore.hasNormalBlob(storedNormal.checksumSha256))
        val sealedEnv = db.vaultEnvelopeDao().getById(profileId, docId)!!
        val openedPkg = VaultPackageCodec.openPackage(access, docId, sealedEnv.revision, sealedEnv.ciphertext)
        assertEquals(1, openedPkg.attachments.size)
        assertEquals(2, openedPkg.attachments[0].chunkCount)
        assertArrayEquals(
            pdfBytes,
            blobStore.readVaultBlob(
                checksumSha256 = storedNormal.checksumSha256,
                recordId = docId,
                revision = sealedEnv.revision,
                chunkCount = 2,
                access = access,
            ),
        )

        // Move Vault -> Normal: restores Normal blob file and deletes Vault ciphertext chunks
        access = vaultSession.unlock(profileId, "vault-pass", env, epoch.get(), nowMs = 2_000L)
        engine.moveVaultToNormal(
            profileId = profileId,
            recordId = docId,
            access = access,
            explicitUserConfirmation = true,
            onEpochBump = { epoch.incrementAndGet() },
        )
        assertTrue(blobStore.hasNormalBlob(storedNormal.checksumSha256))
        assertArrayEquals(pdfBytes, blobStore.readNormalBlob(storedNormal.checksumSha256))
        assertFalse(blobStore.deleteVaultBlob(storedNormal.checksumSha256, docId))

        // Oversized >131,072-char record fails preflight with QUOTA BEFORE writing FENCED or deleting FTS
        val oversizedId = "88888888-8888-4888-8888-888888888889"
        val hugeBody = "X".repeat(131_073)
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = oversizedId,
                revision = 1L,
                kind = "note",
                title = "Oversized Note",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = 1L,
                recordJson = hugeBody,
                payloadBytes = hugeBody.length.toLong(),
                updatedAt = "2026-11-29T10:00:00Z",
            )
        )
        ftsIndex.indexNormalRecord(profileId, oversizedId, "Oversized Note", "Oversizedsearchabletoken", "NORMAL", "NEVER")
        access = vaultSession.unlock(profileId, "vault-pass", env, epoch.get(), nowMs = 3_000L)
        val quotaErr = assertThrows(CryptoPolicyException::class.java) {
            kotlinx.coroutines.runBlocking {
                engine.moveNormalToVault(
                    profileId = profileId,
                    recordId = oversizedId,
                    access = access,
                    cipher = cipher,
                    onEpochBump = { epoch.incrementAndGet() },
                )
            }
        }
        assertEquals("QUOTA", quotaErr.message)
        assertTrue(db.journalDao().listIncomplete(profileId).isEmpty())
        assertEquals(1, ftsIndex.search(profileId, "Oversizedsearchabletoken", cloudEligibleOnly = false).size)
    }

    @Test
    fun `moveNormalToVault with activeEpochProvider succeeds when access epoch is rebound and fails closed if not rebound`() = runTest {
        vaultRamIndex = VaultRamSearchIndex(vaultSession, backgroundScope)
        val epoch = AtomicLong(1L)
        engine = TierTransitionEngine(
            db = db,
            writerLock = writerLock,
            ftsIndex = ftsIndex,
            vaultRamIndex = vaultRamIndex,
            vaultSession = vaultSession,
            activeEpochProvider = { epoch.get() },
        )
        val env = KeyEnvelopeService.createKeyEnvelope("vault-pass", namespace)

        // 1. Rebinding access epoch during onEpochBump allows Stage 3 + post-transition access to succeed
        val recOk = "99999999-9999-4999-8999-000000000001"
        seedNormalWithCanary(recOk)
        val access1 = vaultSession.unlock(profileId, "vault-pass", env, epoch.get(), nowMs = 1_000L)
        engine.moveNormalToVault(
            profileId = profileId,
            recordId = recOk,
            access = access1,
            cipher = cipher,
            onEpochBump = {
                val old = epoch.get()
                val next = epoch.incrementAndGet()
                vaultSession.rebindPolicyEpoch(access1, old, next)
                next
            },
        )
        assertNotNull(db.vaultEnvelopeDao().getById(profileId, recOk))
        assertNotNull(vaultSession.currentAccess(epoch.get()))

        // 2. Bumping activeEpochProvider WITHOUT rebinding access fails Stage 3 with STALE_OPERATION
        val recStale = "99999999-9999-4999-8999-000000000002"
        seedNormalWithCanary(recStale)
        val access2 = vaultSession.unlock(profileId, "vault-pass", env, epoch.get(), nowMs = 2_000L)
        var staleThrown = false
        try {
            engine.moveNormalToVault(
                profileId = profileId,
                recordId = recStale,
                access = access2,
                cipher = cipher,
                onEpochBump = { epoch.incrementAndGet() },
            )
        } catch (e: CryptoPolicyException) {
            staleThrown = e.message == "STALE_OPERATION"
        }
        assertTrue(staleThrown)
        assertNull(db.vaultEnvelopeDao().getById(profileId, recStale))
    }
}
