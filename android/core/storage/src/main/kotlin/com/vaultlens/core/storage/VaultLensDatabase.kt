package com.vaultlens.core.storage

import androidx.room.Dao
import androidx.room.Database
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.RoomDatabase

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
}

@Dao
interface VaultEnvelopeDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: VaultEnvelopeEntity)

    @Query("SELECT * FROM vault_envelopes WHERE profileId = :profileId AND id = :id LIMIT 1")
    suspend fun getById(profileId: String, id: String): VaultEnvelopeEntity?

    @Query("SELECT * FROM vault_envelopes WHERE profileId = :profileId")
    suspend fun listByProfile(profileId: String): List<VaultEnvelopeEntity>

    @Query("DELETE FROM vault_envelopes WHERE profileId = :profileId AND id = :id")
    suspend fun deleteById(profileId: String, id: String): Int
}

@Dao
interface DraftDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: DraftEntity)

    @Query("DELETE FROM drafts WHERE profileId = :profileId")
    suspend fun clearProfile(profileId: String): Int
}

@Dao
interface ProposalDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: ProposalEntity)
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
    ],
    version = 1,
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
}
