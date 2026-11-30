package com.vaultlens.core.storage

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.Transaction
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

@Dao
interface NormalRecordDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: NormalRecordEntity)

    @Query("SELECT * FROM normal_records WHERE profileId = :profileId AND id = :id LIMIT 1")
    suspend fun getById(profileId: String, id: String): NormalRecordEntity?

    @Query("SELECT * FROM normal_records WHERE profileId = :profileId")
    suspend fun listByProfile(profileId: String): List<NormalRecordEntity>

    @Query("SELECT COUNT(*) FROM normal_records WHERE profileId = :profileId")
    suspend fun countByProfile(profileId: String): Int

    @Query("SELECT COALESCE(SUM(payloadBytes), 0) FROM normal_records WHERE profileId = :profileId")
    suspend fun totalBytesByProfile(profileId: String): Long

    @Query("DELETE FROM normal_records WHERE profileId = :profileId AND id = :id")
    suspend fun deleteById(profileId: String, id: String): Int
}

@Dao
interface RevisionDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(entity: RevisionEntity)

    @Query("SELECT * FROM revisions WHERE profileId = :profileId AND id = :id AND revision = :revision LIMIT 1")
    suspend fun getRevision(profileId: String, id: String, revision: Long): RevisionEntity?

    @Query("DELETE FROM revisions WHERE profileId = :profileId AND id = :id")
    suspend fun deleteByRecord(profileId: String, id: String): Int
}

@Dao
interface DirtyDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: DirtyEntity)

    @Query("SELECT * FROM dirty_records WHERE profileId = :profileId")
    suspend fun listByProfile(profileId: String): List<DirtyEntity>

    @Query("DELETE FROM dirty_records WHERE profileId = :profileId AND id = :id")
    suspend fun deleteById(profileId: String, id: String): Int
}

@Dao
interface LineageDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: LineageEntity)

    @Query("SELECT * FROM lineage_edges WHERE profileId = :profileId AND targetId = :targetId")
    suspend fun getAncestors(profileId: String, targetId: String): List<LineageEntity>

    @Query("DELETE FROM lineage_edges WHERE profileId = :profileId AND (targetId = :recordId OR sourceId = :recordId)")
    suspend fun deleteForRecord(profileId: String, recordId: String): Int
}

@Dao
interface JournalDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: JournalEntity)

    @Query("SELECT * FROM transition_journal WHERE profileId = :profileId AND operationId = :operationId LIMIT 1")
    suspend fun get(profileId: String, operationId: String): JournalEntity?

    @Query("SELECT * FROM transition_journal WHERE profileId = :profileId AND state != 'CLEANED'")
    suspend fun listIncomplete(profileId: String): List<JournalEntity>
}

@Dao
interface SettingDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: SettingEntity)

    @Query("SELECT * FROM settings WHERE key = :key LIMIT 1")
    suspend fun get(key: String): SettingEntity?

    @Query("DELETE FROM settings WHERE key = :key")
    suspend fun deleteByKey(key: String): Int
}

@Dao
interface ChunkDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(entities: List<ChunkEntity>)

    @Query("SELECT * FROM chunks WHERE profileId = :profileId AND recordId = :recordId")
    suspend fun listForRecord(profileId: String, recordId: String): List<ChunkEntity>

    @Query("DELETE FROM chunks WHERE profileId = :profileId AND recordId = :recordId")
    suspend fun deleteForRecord(profileId: String, recordId: String): Int
}

@Dao
interface BlobManifestDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: BlobManifestEntity)

    @Query("SELECT * FROM blob_manifests WHERE profileId = :profileId AND id = :id LIMIT 1")
    suspend fun getById(profileId: String, id: String): BlobManifestEntity?

    @Query("SELECT * FROM blob_manifests WHERE profileId = :profileId AND recordId = :recordId")
    suspend fun listForRecord(profileId: String, recordId: String): List<BlobManifestEntity>

    @Query("SELECT COUNT(*) FROM blob_manifests WHERE checksum = :checksum")
    suspend fun countByChecksum(checksum: String): Int

    @Query("DELETE FROM blob_manifests WHERE profileId = :profileId AND recordId = :recordId")
    suspend fun deleteForRecord(profileId: String, recordId: String): Int

    @Query("DELETE FROM blob_manifests WHERE profileId = :profileId AND id = :id")
    suspend fun deleteById(profileId: String, id: String): Int
}

@Dao
interface VaultEnvelopeDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: VaultEnvelopeEntity)

    @Query("SELECT * FROM vault_envelopes WHERE profileId = :profileId AND id = :id LIMIT 1")
    suspend fun getById(profileId: String, id: String): VaultEnvelopeEntity?

    @Query("SELECT * FROM vault_envelopes WHERE profileId = :profileId")
    suspend fun listByProfile(profileId: String): List<VaultEnvelopeEntity>

    @Query("SELECT COALESCE(SUM(LENGTH(ciphertext)), 0) FROM vault_envelopes WHERE profileId = :profileId")
    suspend fun sumCipherBytesByProfile(profileId: String): Long

    @Query("SELECT COALESCE(SUM(LENGTH(ciphertext)), 0) FROM vault_envelopes WHERE profileId = :profileId AND id != :excludeId")
    suspend fun sumCipherBytesByProfileExcluding(profileId: String, excludeId: String): Long

    @Query("DELETE FROM vault_envelopes WHERE profileId = :profileId AND id = :id")
    suspend fun deleteById(profileId: String, id: String): Int
}

@Dao
interface DraftDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: DraftEntity)

    @Query("DELETE FROM drafts WHERE profileId = :profileId AND recordId = :recordId")
    suspend fun deleteByRecord(profileId: String, recordId: String): Int

    @Query("DELETE FROM drafts WHERE profileId = :profileId")
    suspend fun clearProfile(profileId: String): Int
}

@Dao
interface ProposalDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: ProposalEntity)

    @Query("DELETE FROM proposals WHERE profileId = :profileId AND recordId = :recordId")
    suspend fun deleteForRecord(profileId: String, recordId: String): Int
}

@Dao
interface OutboxDao {
    @Insert(onConflict = OnConflictStrategy.ABORT)
    suspend fun insertOrThrow(entity: OutboxEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: OutboxEntity)

    @Query("SELECT * FROM sync_outbox WHERE profileId = :profileId")
    suspend fun listByProfile(profileId: String): List<OutboxEntity>
}

@Dao
interface AuditDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(entity: AuditEntity)

    @Query("SELECT * FROM audit_log WHERE profileId = :profileId ORDER BY timestampMs DESC LIMIT :limit")
    suspend fun listRecent(profileId: String, limit: Int): List<AuditEntity>
}

@Dao
interface KeyUsageDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: KeyUsageEntity)

    @Query("SELECT * FROM key_usage_ledger WHERE namespace = :namespace AND keyId = :keyId LIMIT 1")
    suspend fun get(namespace: String, keyId: String): KeyUsageEntity?
}

@Dao
interface ChatDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertThread(entity: ChatThreadEntity)

    @Query("SELECT * FROM chat_threads WHERE profileId = :profileId AND chatId = :chatId LIMIT 1")
    suspend fun getThread(profileId: String, chatId: String): ChatThreadEntity?

    @Query("SELECT * FROM chat_threads WHERE profileId = :profileId ORDER BY isPinned DESC, updatedAt DESC, createdAt DESC")
    suspend fun listThreadsByProfile(profileId: String): List<ChatThreadEntity>

    @Query("UPDATE chat_threads SET isPinned = :pinned WHERE profileId = :profileId AND chatId = :chatId")
    suspend fun setThreadPinned(profileId: String, chatId: String, pinned: Boolean)

    @Query("SELECT DISTINCT chatId FROM chat_turns WHERE profileId = :profileId AND markdownBody LIKE '%' || :query || '%' LIMIT :limit")
    suspend fun searchChatIdsByBody(profileId: String, query: String, limit: Int = 50): List<String>

    @Query("DELETE FROM chat_threads WHERE profileId = :profileId AND chatId = :chatId")
    suspend fun deleteThreadRow(profileId: String, chatId: String): Int

    @Transaction
    suspend fun deleteThread(profileId: String, chatId: String): Int {
        deleteTurnsForChat(profileId, chatId)
        return deleteThreadRow(profileId, chatId)
    }

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertTurn(entity: ChatTurnEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertTurns(entities: List<ChatTurnEntity>)

    @Query("SELECT * FROM chat_turns WHERE profileId = :profileId AND chatId = :chatId ORDER BY sequenceIndex ASC, turnId ASC")
    suspend fun listTurnsForChat(profileId: String, chatId: String): List<ChatTurnEntity>

    @Query("DELETE FROM chat_turns WHERE profileId = :profileId AND chatId = :chatId")
    suspend fun deleteTurnsForChat(profileId: String, chatId: String): Int

    @Query("DELETE FROM chat_turns WHERE profileId = :profileId AND turnId = :turnId")
    suspend fun deleteTurn(profileId: String, turnId: String): Int

    @Query("DELETE FROM chat_threads WHERE profileId = :profileId")
    suspend fun deleteAllThreadsByProfile(profileId: String): Int

    @Query("DELETE FROM chat_turns WHERE profileId = :profileId")
    suspend fun deleteAllTurnsByProfile(profileId: String): Int

    suspend fun deleteThreadWithTurns(profileId: String, chatId: String) {
        deleteThread(profileId, chatId)
    }

    @Transaction
    suspend fun clearProfileChats(profileId: String) {
        deleteAllTurnsByProfile(profileId)
        deleteAllThreadsByProfile(profileId)
    }
}

@Database(
    entities = [
        NormalRecordEntity::class,
        RevisionEntity::class,
        DirtyEntity::class,
        LineageEntity::class,
        JournalEntity::class,
        SettingEntity::class,
        ChunkEntity::class,
        BlobManifestEntity::class,
        VaultEnvelopeEntity::class,
        DraftEntity::class,
        ProposalEntity::class,
        OutboxEntity::class,
        AuditEntity::class,
        KeyUsageEntity::class,
        ChatThreadEntity::class,
        ChatTurnEntity::class,
    ],
    version = 3,
    exportSchema = false,
)
abstract class VaultLensDatabase : RoomDatabase() {
    abstract fun normalRecordDao(): NormalRecordDao
    abstract fun revisionDao(): RevisionDao
    abstract fun dirtyDao(): DirtyDao
    abstract fun lineageDao(): LineageDao
    abstract fun journalDao(): JournalDao
    abstract fun settingDao(): SettingDao
    abstract fun chunkDao(): ChunkDao
    abstract fun blobManifestDao(): BlobManifestDao
    abstract fun vaultEnvelopeDao(): VaultEnvelopeDao
    abstract fun draftDao(): DraftDao
    abstract fun proposalDao(): ProposalDao
    abstract fun outboxDao(): OutboxDao
    abstract fun auditDao(): AuditDao
    abstract fun keyUsageDao(): KeyUsageDao
    abstract fun chatDao(): ChatDao

    companion object {
        /**
         * Preserves all existing v1 user notes, Vault envelopes, sync outbox, and settings
         * while adding persistent NORMAL chat threads and ordered chat turns.
         */
        val MIGRATION_1_2: Migration = object : Migration(1, 2) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS `chat_threads` (
                        `profileId` TEXT NOT NULL,
                        `chatId` TEXT NOT NULL,
                        `title` TEXT NOT NULL,
                        `createdAt` TEXT NOT NULL,
                        `updatedAt` TEXT NOT NULL,
                        `selectedModeId` TEXT NOT NULL,
                        PRIMARY KEY(`profileId`, `chatId`)
                    )
                    """.trimIndent()
                )
                db.execSQL(
                    """
                    CREATE TABLE IF NOT EXISTS `chat_turns` (
                        `profileId` TEXT NOT NULL,
                        `turnId` TEXT NOT NULL,
                        `chatId` TEXT NOT NULL,
                        `sequenceIndex` INTEGER NOT NULL,
                        `isUser` INTEGER NOT NULL,
                        `markdownBody` TEXT NOT NULL,
                        `observedSource` TEXT NOT NULL,
                        `durationLabel` TEXT,
                        `requestedModeLabel` TEXT,
                        `routeFallbackReason` TEXT,
                        `attachedImageLabel` TEXT,
                        `citationsJson` TEXT NOT NULL,
                        `createdAt` TEXT NOT NULL,
                        PRIMARY KEY(`profileId`, `turnId`)
                    )
                    """.trimIndent()
                )
                db.execSQL(
                    """
                    CREATE INDEX IF NOT EXISTS `index_chat_turns_profileId_chatId_sequenceIndex`
                    ON `chat_turns` (`profileId`, `chatId`, `sequenceIndex`)
                    """.trimIndent()
                )
            }
        }

        /**
         * Adds `isPinned` column to `chat_threads` for pinned thread ordering.
         */
        val MIGRATION_2_3: Migration = object : Migration(2, 3) {
            override fun migrate(db: SupportSQLiteDatabase) {
                db.execSQL(
                    "ALTER TABLE `chat_threads` ADD COLUMN `isPinned` INTEGER NOT NULL DEFAULT 0"
                )
            }
        }

        fun build(
            context: Context,
            databaseName: String = "vaultlens.db",
        ): VaultLensDatabase =
            Room.databaseBuilder(
                context.applicationContext ?: context,
                VaultLensDatabase::class.java,
                databaseName,
            )
                .addMigrations(MIGRATION_1_2, MIGRATION_2_3)
                .fallbackToDestructiveMigrationOnDowngrade(dropAllTables = true)
                .build()
    }
}
