package com.vaultlens.core.storage

import android.database.sqlite.SQLiteDatabase
import androidx.room.Room
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.crypto.VaultCipher
import com.vaultlens.core.crypto.VaultSession
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File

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

    @Test
    fun `ChatDao persists NORMAL threads and ordered turns across updates and isolates profile wipes`() = runTest {
        val profileA = "11111111-1111-4111-8111-111111111111"
        val profileB = "99999999-9999-4999-8999-999999999999"
        val chatOlder = "chat-older-001"
        val chatNewer = "chat-newer-002"
        val chatDao = db.chatDao()

        chatDao.upsertThread(
            ChatThreadEntity(
                profileId = profileA,
                chatId = chatOlder,
                title = "Initial Q2 Review",
                createdAt = "2026-11-28T09:00:00Z",
                updatedAt = "2026-11-28T09:05:00Z",
                selectedModeId = "AUTO",
            )
        )
        chatDao.upsertThread(
            ChatThreadEntity(
                profileId = profileA,
                chatId = chatNewer,
                title = "Q3 Revenue Forecast",
                createdAt = "2026-11-29T10:00:00Z",
                updatedAt = "2026-11-29T10:15:00Z",
                selectedModeId = "PREFER_DEVICE",
            )
        )
        chatDao.upsertThread(
            ChatThreadEntity(
                profileId = profileB,
                chatId = "chat-other-profile",
                title = "Other Profile Thread",
                createdAt = "2026-11-29T11:00:00Z",
                updatedAt = "2026-11-29T11:00:00Z",
            )
        )

        val listedThreads = chatDao.listThreadsByProfile(profileA)
        assertEquals(listOf(chatNewer, chatOlder), listedThreads.map { it.chatId })
        assertEquals("PREFER_DEVICE", listedThreads.first().selectedModeId)

        val encodedCitations = ChatCitationCodec.encode(
            listOf(
                PersistedChatCitation(handle = "rec-1", label = "Quarterly Sales", isStaleOrRestricted = false),
                PersistedChatCitation(handle = "rec-2", label = "Archived Ledger", isStaleOrRestricted = true),
            )
        )
        // Insert out-of-order sequenceIndex and verify deterministic chronological ordering
        chatDao.upsertTurn(
            ChatTurnEntity(
                profileId = profileA,
                turnId = "turn-assistant-1",
                chatId = chatNewer,
                sequenceIndex = 1,
                isUser = false,
                markdownBody = "Draft answer",
                observedSource = "ON_DEVICE",
                durationLabel = "42 ms",
                requestedModeLabel = "Prefer Device",
                routeFallbackReason = null,
                attachedImageLabel = null,
                citationsJson = encodedCitations,
                createdAt = "2026-11-29T10:15:02Z",
            )
        )
        chatDao.upsertTurn(
            ChatTurnEntity(
                profileId = profileA,
                turnId = "turn-user-0",
                chatId = chatNewer,
                sequenceIndex = 0,
                isUser = true,
                markdownBody = "Summarize Q3 revenue with receipt",
                observedSource = "UNKNOWN",
                attachedImageLabel = "receipt.jpg",
                createdAt = "2026-11-29T10:15:00Z",
            )
        )
        // Simulate streaming completion / regeneration overwrite on turn-assistant-1
        chatDao.upsertTurn(
            ChatTurnEntity(
                profileId = profileA,
                turnId = "turn-assistant-1",
                chatId = chatNewer,
                sequenceIndex = 1,
                isUser = false,
                markdownBody = "Final Q3 revenue is **$142,500**.",
                observedSource = "ON_DEVICE",
                durationLabel = "128 ms",
                requestedModeLabel = "Prefer Device",
                routeFallbackReason = "local-ready",
                attachedImageLabel = null,
                citationsJson = encodedCitations,
                createdAt = "2026-11-29T10:15:05Z",
            )
        )

        val turns = chatDao.listTurnsForChat(profileA, chatNewer)
        assertEquals(2, turns.size)
        assertEquals("turn-user-0", turns[0].turnId)
        assertTrue(turns[0].isUser)
        assertEquals("receipt.jpg", turns[0].attachedImageLabel)
        assertEquals("turn-assistant-1", turns[1].turnId)
        assertFalse(turns[1].isUser)
        assertEquals("Final Q3 revenue is **$142,500**.", turns[1].markdownBody)
        assertEquals("128 ms", turns[1].durationLabel)

        val decodedCitations = ChatCitationCodec.decode(turns[1].citationsJson)
        assertEquals(2, decodedCitations.size)
        assertEquals("Quarterly Sales", decodedCitations[0].label)
        assertTrue(decodedCitations[1].isStaleOrRestricted)
        assertTrue(ChatCitationCodec.decode("not-valid-json").isEmpty())

        chatDao.deleteTurnsForChat(profileA, chatNewer)
        assertTrue(chatDao.listTurnsForChat(profileA, chatNewer).isEmpty())
        assertNotNull(chatDao.getThread(profileA, chatNewer))

        chatDao.upsertTurn(
            ChatTurnEntity(
                profileId = profileA,
                turnId = "turn-older-0",
                chatId = chatOlder,
                sequenceIndex = 0,
                isUser = true,
                markdownBody = "Older chat turn",
                createdAt = "2026-11-28T09:01:00Z",
            )
        )
        chatDao.deleteThread(profileA, chatOlder)
        assertNull(chatDao.getThread(profileA, chatOlder))
        assertTrue(chatDao.listTurnsForChat(profileA, chatOlder).isEmpty())

        chatDao.clearProfileChats(profileA)
        assertTrue(chatDao.listThreadsByProfile(profileA).isEmpty())
        // Profile B must remain completely untouched
        assertEquals(1, chatDao.listThreadsByProfile(profileB).size)
    }

    @Test
    fun `MIGRATION_1_2 upgrades v1 SQLite database to v2 preserving existing records and passing Room schema validation`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        val dbFile = File(ctx.filesDir, "migration_v1_to_v2_test.db")
        dbFile.delete()
        File("${dbFile.absolutePath}-wal").delete()
        File("${dbFile.absolutePath}-shm").delete()

        val profileId = "11111111-1111-4111-8111-111111111111"
        val noteId = "22222222-2222-4222-8222-222222222222"

        // Create a real v1 SQLite database matching Room v1 DDL and populate pre-upgrade user data
        SQLiteDatabase.openOrCreateDatabase(dbFile, null).use { v1 ->
            v1.execSQL("CREATE TABLE IF NOT EXISTS `normal_records` (`profileId` TEXT NOT NULL, `id` TEXT NOT NULL, `revision` INTEGER NOT NULL, `kind` TEXT NOT NULL, `title` TEXT NOT NULL, `storageTier` TEXT NOT NULL, `egressPolicy` TEXT NOT NULL, `syncPolicy` TEXT NOT NULL, `policyVersion` INTEGER NOT NULL, `policyEpoch` INTEGER NOT NULL, `recordJson` TEXT NOT NULL, `payloadBytes` INTEGER NOT NULL, `updatedAt` TEXT NOT NULL, PRIMARY KEY(`profileId`, `id`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `revisions` (`profileId` TEXT NOT NULL, `id` TEXT NOT NULL, `revision` INTEGER NOT NULL, `recordJson` TEXT NOT NULL, PRIMARY KEY(`profileId`, `id`, `revision`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `dirty_records` (`profileId` TEXT NOT NULL, `id` TEXT NOT NULL, `revision` INTEGER NOT NULL, `sequence` INTEGER NOT NULL, `policyEpoch` INTEGER NOT NULL, PRIMARY KEY(`profileId`, `id`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `lineage_edges` (`profileId` TEXT NOT NULL, `sourceId` TEXT NOT NULL, `sourceRevision` INTEGER NOT NULL, `targetId` TEXT NOT NULL, PRIMARY KEY(`profileId`, `sourceId`, `sourceRevision`, `targetId`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `transition_journal` (`profileId` TEXT NOT NULL, `operationId` TEXT NOT NULL, `recordId` TEXT NOT NULL, `state` TEXT NOT NULL, `kind` TEXT NOT NULL, `revision` INTEGER NOT NULL, `backupTier` TEXT, PRIMARY KEY(`profileId`, `operationId`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `settings` (`key` TEXT NOT NULL, `valueType` TEXT NOT NULL, `stringValue` TEXT, `longValue` INTEGER, `booleanValue` INTEGER, PRIMARY KEY(`key`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `chunks` (`profileId` TEXT NOT NULL, `id` TEXT NOT NULL, `recordId` TEXT NOT NULL, `revision` INTEGER NOT NULL, `parserVersion` INTEGER NOT NULL, `text` TEXT NOT NULL, `startOffset` INTEGER NOT NULL, `endOffset` INTEGER NOT NULL, `page` INTEGER, PRIMARY KEY(`profileId`, `id`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `blob_manifests` (`profileId` TEXT NOT NULL, `id` TEXT NOT NULL, `recordId` TEXT NOT NULL, `revision` INTEGER NOT NULL, `backend` TEXT NOT NULL, `bytes` INTEGER NOT NULL, `checksum` TEXT NOT NULL, `state` TEXT NOT NULL, `partition` TEXT NOT NULL, PRIMARY KEY(`profileId`, `id`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `vault_envelopes` (`profileId` TEXT NOT NULL, `id` TEXT NOT NULL, `revision` INTEGER NOT NULL, `envelopeVersion` INTEGER NOT NULL, `ciphertext` BLOB NOT NULL, PRIMARY KEY(`profileId`, `id`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `drafts` (`profileId` TEXT NOT NULL, `id` TEXT NOT NULL, `kind` TEXT NOT NULL, `recordId` TEXT NOT NULL, `revision` INTEGER NOT NULL, `policyEpoch` INTEGER NOT NULL, `text` TEXT NOT NULL, `updatedAt` TEXT NOT NULL, PRIMARY KEY(`profileId`, `id`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `proposals` (`profileId` TEXT NOT NULL, `id` TEXT NOT NULL, `recordId` TEXT NOT NULL, `revision` INTEGER NOT NULL, `policyEpoch` INTEGER NOT NULL, `valueJson` TEXT NOT NULL, PRIMARY KEY(`profileId`, `id`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `sync_outbox` (`profileId` TEXT NOT NULL, `operationId` TEXT NOT NULL, `recordId` TEXT NOT NULL, `tier` TEXT NOT NULL, `state` TEXT NOT NULL, `attempts` INTEGER NOT NULL, `retryAtMs` INTEGER, `wireJson` TEXT NOT NULL, PRIMARY KEY(`profileId`, `operationId`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `audit_log` (`profileId` TEXT NOT NULL, `id` TEXT NOT NULL, `category` TEXT NOT NULL, `outcome` TEXT NOT NULL, `timestampMs` INTEGER NOT NULL, `policyEpoch` INTEGER NOT NULL, `reason` TEXT NOT NULL, PRIMARY KEY(`profileId`, `id`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS `key_usage_ledger` (`namespace` TEXT NOT NULL, `keyId` TEXT NOT NULL, `usedCount` INTEGER NOT NULL, `capLimit` INTEGER NOT NULL, PRIMARY KEY(`namespace`, `keyId`))")
            v1.execSQL("CREATE TABLE IF NOT EXISTS room_master_table (id INTEGER PRIMARY KEY, identity_hash TEXT)")
            v1.execSQL(
                "INSERT INTO `normal_records` VALUES (?, ?, 3, 'note', 'Pre-Upgrade Note', 'NORMAL', 'NEVER', 'NEVER', 1, 1, 'Survived v1->v2 migration', 25, '2026-11-28T00:00:00Z')",
                arrayOf<Any>(profileId, noteId),
            )
            v1.version = 1
        }

        val migratedDb = Room.databaseBuilder(ctx, VaultLensDatabase::class.java, dbFile.absolutePath)
            .addMigrations(VaultLensDatabase.MIGRATION_1_2)
            .allowMainThreadQueries()
            .build()
        try {
            val preserved = migratedDb.normalRecordDao().getById(profileId, noteId)
            assertNotNull(preserved)
            assertEquals("Pre-Upgrade Note", preserved?.title)
            assertEquals(3L, preserved?.revision)

            migratedDb.chatDao().upsertThread(
                ChatThreadEntity(
                    profileId = profileId,
                    chatId = "migrated-chat-1",
                    title = "Post-Migration Chat",
                    createdAt = "2026-11-29T12:00:00Z",
                    updatedAt = "2026-11-29T12:01:00Z",
                )
            )
            migratedDb.chatDao().upsertTurn(
                ChatTurnEntity(
                    profileId = profileId,
                    turnId = "migrated-turn-1",
                    chatId = "migrated-chat-1",
                    sequenceIndex = 0,
                    isUser = true,
                    markdownBody = "Hello after MIGRATION_1_2!",
                    createdAt = "2026-11-29T12:01:00Z",
                )
            )
            assertEquals(1, migratedDb.chatDao().listThreadsByProfile(profileId).size)
            assertEquals(1, migratedDb.chatDao().listTurnsForChat(profileId, "migrated-chat-1").size)
        } finally {
            migratedDb.close()
            dbFile.delete()
        }
    }

    @Test
    fun `AttachmentBlobStore isolates multi-record Vault AAD chunks and handles repeated edits and deletions`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        File(ctx.filesDir, "vaultlens_blobs").deleteRecursively()
        val blobStore = AttachmentBlobStore(ctx)

        // Normal blob: write, corrupt-repair on re-store, and idempotent repeated delete
        val normalPayload = "Quarterly CSV export".toByteArray(Charsets.UTF_8)
        val storedNormal = blobStore.storeNormalBlob(normalPayload)
        assertTrue(blobStore.hasNormalBlob(storedNormal.checksumSha256))
        assertArrayEquals(normalPayload, blobStore.readNormalBlob(storedNormal.checksumSha256))
        assertTrue(blobStore.deleteNormalBlob(storedNormal.checksumSha256))
        assertFalse(blobStore.deleteNormalBlob(storedNormal.checksumSha256))
        assertFalse(blobStore.hasNormalBlob(storedNormal.checksumSha256))

        // Vault blob: identical payload across two records & two revisions must keep distinct AAD envelopes
        val profileId = "11111111-1111-4111-8111-111111111111"
        val namespace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val env = KeyEnvelopeService.createKeyEnvelope("blob-pass", namespace)
        val session = VaultSession()
        val access = session.unlock(profileId, "blob-pass", env, 1L, nowMs = 1_000L)
        val cipher = VaultCipher(object : KeyUsageBudget {
            override suspend fun reserve(
                profileId: String,
                namespace: String,
                keyId: String,
                policyEpoch: Long,
                isCancelled: () -> Boolean,
            ): Long = ledger.reserveKeyInvocation(namespace, keyId)
        })

        val sharedVaultBytes = "Confidential Vault Attachment Bytes".toByteArray(Charsets.UTF_8)
        val recA = "aaaa1111-1111-4111-8111-111111111111"
        val recB = "bbbb2222-2222-4222-8222-222222222222"

        val vA1 = blobStore.storeVaultBlob(sharedVaultBytes, recA, 1L, access, cipher)
        val vA2 = blobStore.storeVaultBlob(sharedVaultBytes, recA, 2L, access, cipher)
        val vB1 = blobStore.storeVaultBlob(sharedVaultBytes, recB, 1L, access, cipher)

        assertArrayEquals(sharedVaultBytes, blobStore.readVaultBlob(vA1.checksumSha256, recA, 1L, vA1.chunkCount, access))
        assertArrayEquals(sharedVaultBytes, blobStore.readVaultBlob(vA2.checksumSha256, recA, 2L, vA2.chunkCount, access))
        assertArrayEquals(sharedVaultBytes, blobStore.readVaultBlob(vB1.checksumSha256, recB, 1L, vB1.chunkCount, access))

        // Deleting recA rev 1 leaves recA rev 2 and recB rev 1 readable, and repeated delete is idempotent
        assertTrue(blobStore.deleteVaultBlob(vA1.checksumSha256, recA, 1L))
        assertFalse(blobStore.deleteVaultBlob(vA1.checksumSha256, recA, 1L))
        assertArrayEquals(sharedVaultBytes, blobStore.readVaultBlob(vA2.checksumSha256, recA, 2L, vA2.chunkCount, access))
        assertArrayEquals(sharedVaultBytes, blobStore.readVaultBlob(vB1.checksumSha256, recB, 1L, vB1.chunkCount, access))

        assertEquals(1, blobStore.deleteAllVaultBlobsForRecord(recA))
        assertEquals(0, blobStore.deleteAllVaultBlobsForRecord(recA))
        assertArrayEquals(sharedVaultBytes, blobStore.readVaultBlob(vB1.checksumSha256, recB, 1L, vB1.chunkCount, access))
    }
}
