package com.vaultlens.core.storage

import androidx.sqlite.db.SupportSQLiteDatabase
import kotlin.math.max

data class FtsSearchHit(
    val profileId: String,
    val recordId: String,
    val title: String,
    val snippet: String,
    val score: Double,
)

/**
 * Rebuildable SQLite FTS index for NORMAL records only.
 * Maintains separate `normal_fts` (local-read) and `normal_cloud_fts` (APPROVED_CLOUD pre-scoped)
 * virtual tables so `NEVER` or `VAULT` records never influence cloud counts or BM25/IDF rankings.
 */
class NormalFtsIndex(
    private val db: VaultLensDatabase,
) {
    @Volatile
    private var ftsInitialized = false

    @Volatile
    private var supportsFts5 = true

    fun ensureTables(sqlite: SupportSQLiteDatabase = db.openHelper.writableDatabase) {
        if (ftsInitialized) return
        synchronized(this) {
            if (ftsInitialized) return
            try {
                sqlite.execSQL(
                    "CREATE VIRTUAL TABLE IF NOT EXISTS $TABLE_LOCAL USING fts5(profileId UNINDEXED, recordId UNINDEXED, title, body, tokenize='unicode61')"
                )
                sqlite.execSQL(
                    "CREATE VIRTUAL TABLE IF NOT EXISTS $TABLE_CLOUD USING fts5(profileId UNINDEXED, recordId UNINDEXED, title, body, tokenize='unicode61')"
                )
                supportsFts5 = true
            } catch (_: Exception) {
                sqlite.execSQL(
                    "CREATE VIRTUAL TABLE IF NOT EXISTS $TABLE_LOCAL USING fts4(profileId, recordId, title, body)"
                )
                sqlite.execSQL(
                    "CREATE VIRTUAL TABLE IF NOT EXISTS $TABLE_CLOUD USING fts4(profileId, recordId, title, body)"
                )
                supportsFts5 = false
            }
            ftsInitialized = true
        }
    }

    suspend fun indexNormalRecord(
        profileId: String,
        recordId: String,
        title: String,
        body: String,
        storageTier: String,
        egressPolicy: String,
    ) {
        val sqlite = db.openHelper.writableDatabase
        ensureTables(sqlite)
        deleteRecord(profileId, recordId)
        if (storageTier != "NORMAL") return

        sqlite.execSQL(
            "INSERT INTO $TABLE_LOCAL(profileId, recordId, title, body) VALUES (?, ?, ?, ?)",
            arrayOf(profileId, recordId, title, body),
        )
        if (egressPolicy == "APPROVED_CLOUD") {
            sqlite.execSQL(
                "INSERT INTO $TABLE_CLOUD(profileId, recordId, title, body) VALUES (?, ?, ?, ?)",
                arrayOf(profileId, recordId, title, body),
            )
        }
    }

    fun deleteRecord(profileId: String, recordId: String) {
        val sqlite = db.openHelper.writableDatabase
        ensureTables(sqlite)
        sqlite.execSQL("DELETE FROM $TABLE_LOCAL WHERE profileId = ? AND recordId = ?", arrayOf(profileId, recordId))
        sqlite.execSQL("DELETE FROM $TABLE_CLOUD WHERE profileId = ? AND recordId = ?", arrayOf(profileId, recordId))
    }

    fun search(
        profileId: String,
        rawQuery: String,
        cloudEligibleOnly: Boolean,
        limit: Int = 20,
    ): List<FtsSearchHit> {
        val safeMatch = escapeFtsQuery(rawQuery) ?: return emptyList()
        val sqlite = db.openHelper.readableDatabase
        ensureTables(sqlite)
        val table = if (cloudEligibleOnly) TABLE_CLOUD else TABLE_LOCAL
        val orderClause = if (supportsFts5) "bm25($table) ASC" else "rowid ASC"
        val sql = if (supportsFts5) {
            "SELECT profileId, recordId, title, body, -bm25($table) AS score FROM $table WHERE $table MATCH ? AND profileId = ? ORDER BY $orderClause LIMIT ?"
        } else {
            "SELECT profileId, recordId, title, body, 1.0 AS score FROM $table WHERE $table MATCH ? AND profileId = ? LIMIT ?"
        }
        val hits = mutableListOf<FtsSearchHit>()
        sqlite.query(sql, arrayOf<Any>(safeMatch, profileId, max(1, limit))).use { cursor ->
            while (cursor.moveToNext()) {
                val pId = cursor.getString(0)
                val rId = cursor.getString(1)
                val title = cursor.getString(2)
                val body = cursor.getString(3)
                val score = cursor.getDouble(4)
                hits.add(
                    FtsSearchHit(
                        profileId = pId,
                        recordId = rId,
                        title = title,
                        snippet = body.take(240),
                        score = score,
                    )
                )
            }
        }
        return hits
    }

    companion object {
        private const val TABLE_LOCAL = "normal_fts"
        private const val TABLE_CLOUD = "normal_cloud_fts"
        private val TOKEN_REGEX = Regex("""[\p{L}\p{N}_-]+""")
        private val FTS_RESERVED = setOf("AND", "OR", "NOT", "NEAR")

        fun escapeFtsQuery(raw: String): String? {
            val tokens = TOKEN_REGEX.findAll(raw)
                .map { it.value }
                .filter { it.isNotBlank() && it.uppercase() !in FTS_RESERVED }
                .take(16)
                .toList()
            if (tokens.isEmpty()) return null
            return tokens.joinToString(" ") { "\"${it.replace("\"", "")}\"" }
        }
    }
}
