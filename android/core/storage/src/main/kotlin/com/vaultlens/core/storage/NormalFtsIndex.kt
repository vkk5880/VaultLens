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
        synchronized(this) {
            if (!ftsInitialized) {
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
            pruneOrphanedEntriesLocked(sqlite)
        }
    }

    suspend fun indexNormalRecord(
        profileId: String,
        recordId: String,
        title: String,
        body: String,
        storageTier: String,
        egressPolicy: String,
        kind: String = "note",
    ) {
        val sqlite = db.openHelper.writableDatabase
        synchronized(this) {
            ensureTablesInitializedLocked(sqlite)
            sqlite.beginTransaction()
            try {
                deleteRecordLocked(sqlite, profileId, recordId)
                if (storageTier == "NORMAL" && !kind.equals("secret", ignoreCase = true)) {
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
                sqlite.setTransactionSuccessful()
            } finally {
                sqlite.endTransaction()
            }
        }
    }

    fun deleteRecord(profileId: String, recordId: String) {
        val sqlite = db.openHelper.writableDatabase
        synchronized(this) {
            ensureTablesInitializedLocked(sqlite)
            sqlite.beginTransaction()
            try {
                deleteRecordLocked(sqlite, profileId, recordId)
                sqlite.setTransactionSuccessful()
            } finally {
                sqlite.endTransaction()
            }
        }
    }

    fun clearProfile(profileId: String) {
        val sqlite = db.openHelper.writableDatabase
        synchronized(this) {
            ensureTablesInitializedLocked(sqlite)
            sqlite.beginTransaction()
            try {
                sqlite.execSQL("DELETE FROM $TABLE_LOCAL WHERE profileId = ?", arrayOf(profileId))
                sqlite.execSQL("DELETE FROM $TABLE_CLOUD WHERE profileId = ?", arrayOf(profileId))
                sqlite.setTransactionSuccessful()
            } finally {
                sqlite.endTransaction()
            }
        }
    }

    fun clearAll() {
        val sqlite = db.openHelper.writableDatabase
        synchronized(this) {
            ensureTablesInitializedLocked(sqlite)
            sqlite.beginTransaction()
            try {
                sqlite.execSQL("DELETE FROM $TABLE_LOCAL")
                sqlite.execSQL("DELETE FROM $TABLE_CLOUD")
                sqlite.setTransactionSuccessful()
            } finally {
                sqlite.endTransaction()
            }
        }
    }

    fun search(
        profileId: String,
        rawQuery: String,
        cloudEligibleOnly: Boolean,
        limit: Int = 20,
    ): List<FtsSearchHit> {
        if (isHostileFtsSyntax(rawQuery)) return emptyList()
        val allTerms = parseQueryTerms(rawQuery)
        if (allTerms.isEmpty()) return emptyList()

        val sqlite = db.openHelper.readableDatabase
        ensureTablesInitializedOnly(sqlite)
        val table = if (cloudEligibleOnly) TABLE_CLOUD else TABLE_LOCAL
        val boundedLimit = max(1, limit)

        // Pass 1: Strict high-precision match requiring all query terms (preserving explicit trailing '*')
        val strictMatch = buildMatchExpression(
            terms = allTerms,
            joinWithOr = false,
            autoPrefixLongTerms = false,
            supportsFts5 = supportsFts5,
        )
        if (strictMatch != null) {
            val exactHits = executeMatchQuery(sqlite, table, strictMatch, profileId, boundedLimit)
            if (exactHits.isNotEmpty()) return exactHits
        }

        // Single-term prefix fallback (e.g., "quart" -> "Quarterly Sales")
        if (allTerms.size == 1 && supportsFts5 && !allTerms[0].explicitPrefix && allTerms[0].text.length >= 3) {
            val singlePrefix = buildMatchExpression(
                terms = allTerms,
                joinWithOr = false,
                autoPrefixLongTerms = true,
                supportsFts5 = true,
            )
            if (singlePrefix != null) {
                val prefixHits = executeMatchQuery(sqlite, table, singlePrefix, profileId, boundedLimit)
                if (prefixHits.isNotEmpty()) return prefixHits
            }
        }

        if (allTerms.size < 2) return emptyList()

        // Strip conversational English stop-words for natural-language prompts
        val meaningfulTerms = allTerms.filterNot { isStopWord(it.text) }

        // Pass 2: All meaningful non-stopword keywords required (e.g., "What's my Q3 revenue (USD)?" -> "Q3" "revenue"* "USD"*)
        if (meaningfulTerms.isNotEmpty() && meaningfulTerms.size < allTerms.size) {
            val strippedAllMatch = buildMatchExpression(
                terms = meaningfulTerms,
                joinWithOr = false,
                autoPrefixLongTerms = supportsFts5,
                supportsFts5 = supportsFts5,
            )
            if (strippedAllMatch != null) {
                val strippedHits = executeMatchQuery(sqlite, table, strippedAllMatch, profileId, boundedLimit)
                if (strippedHits.isNotEmpty()) return strippedHits
            }
        }

        // Pass 3: Meaningful keywords joined with OR so natural questions like
        // "Summarize my quarterly sales report" match a note titled "Quarterly Sales"
        val orCandidates = meaningfulTerms.ifEmpty { allTerms.filter { it.text.length >= 2 } }
        if (orCandidates.isEmpty()) return emptyList()
        val orMatch = buildMatchExpression(
            terms = orCandidates,
            joinWithOr = true,
            autoPrefixLongTerms = supportsFts5,
            supportsFts5 = supportsFts5,
        ) ?: return emptyList()

        val rawOrHits = executeMatchQuery(sqlite, table, orMatch, profileId, max(boundedLimit * 2, 20))
        if (rawOrHits.isEmpty()) return emptyList()

        val lowerKeywords = orCandidates.map { it.text.lowercase() }
        return rawOrHits
            .sortedWith(
                compareByDescending<FtsSearchHit> { hit ->
                    val haystack = "${hit.title} ${hit.snippet}".lowercase()
                    lowerKeywords.count { kw -> haystack.contains(kw) }
                }.thenByDescending { it.score }
            )
            .take(boundedLimit)
    }

    private fun ensureTablesInitializedOnly(sqlite: SupportSQLiteDatabase) {
        if (ftsInitialized) return
        synchronized(this) {
            ensureTablesInitializedLocked(sqlite)
        }
    }

    private fun ensureTablesInitializedLocked(sqlite: SupportSQLiteDatabase) {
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

    private fun deleteRecordLocked(sqlite: SupportSQLiteDatabase, profileId: String, recordId: String) {
        sqlite.execSQL("DELETE FROM $TABLE_LOCAL WHERE profileId = ? AND recordId = ?", arrayOf(profileId, recordId))
        sqlite.execSQL("DELETE FROM $TABLE_CLOUD WHERE profileId = ? AND recordId = ?", arrayOf(profileId, recordId))
    }

    private fun pruneOrphanedEntriesLocked(sqlite: SupportSQLiteDatabase) {
        runCatching {
            val localOrphans = mutableListOf<Pair<String, String>>()
            sqlite.query(
                """
                SELECT DISTINCT f.profileId, f.recordId
                FROM $TABLE_LOCAL f
                LEFT JOIN normal_records n
                  ON n.profileId = f.profileId
                 AND n.id = f.recordId
                 AND n.storageTier = 'NORMAL'
                 AND LOWER(n.kind) != 'secret'
                WHERE n.id IS NULL
                """.trimIndent()
            ).use { cursor ->
                while (cursor.moveToNext()) {
                    localOrphans += cursor.getString(0) to cursor.getString(1)
                }
            }
            val cloudOrphans = mutableListOf<Pair<String, String>>()
            sqlite.query(
                """
                SELECT DISTINCT f.profileId, f.recordId
                FROM $TABLE_CLOUD f
                LEFT JOIN normal_records n
                  ON n.profileId = f.profileId
                 AND n.id = f.recordId
                 AND n.storageTier = 'NORMAL'
                 AND n.egressPolicy = 'APPROVED_CLOUD'
                 AND LOWER(n.kind) != 'secret'
                WHERE n.id IS NULL
                """.trimIndent()
            ).use { cursor ->
                while (cursor.moveToNext()) {
                    cloudOrphans += cursor.getString(0) to cursor.getString(1)
                }
            }
            if (localOrphans.isNotEmpty() || cloudOrphans.isNotEmpty()) {
                sqlite.beginTransaction()
                try {
                    for ((pId, rId) in localOrphans) {
                        sqlite.execSQL("DELETE FROM $TABLE_LOCAL WHERE profileId = ? AND recordId = ?", arrayOf(pId, rId))
                    }
                    for ((pId, rId) in cloudOrphans) {
                        sqlite.execSQL("DELETE FROM $TABLE_CLOUD WHERE profileId = ? AND recordId = ?", arrayOf(pId, rId))
                    }
                    sqlite.setTransactionSuccessful()
                } finally {
                    sqlite.endTransaction()
                }
            }
        }
    }

    private fun executeMatchQuery(
        sqlite: SupportSQLiteDatabase,
        table: String,
        matchExpr: String,
        profileId: String,
        limit: Int,
    ): List<FtsSearchHit> = runCatching {
        val orderClause = if (supportsFts5) "bm25($table) ASC" else "rowid ASC"
        val sql = if (supportsFts5) {
            "SELECT profileId, recordId, title, body, -bm25($table) AS score FROM $table WHERE $table MATCH ? AND profileId = ? ORDER BY $orderClause LIMIT ?"
        } else {
            "SELECT profileId, recordId, title, body, 1.0 AS score FROM $table WHERE $table MATCH ? AND profileId = ? LIMIT ?"
        }
        val hitsByRecordId = LinkedHashMap<String, FtsSearchHit>()
        sqlite.query(sql, arrayOf<Any>(matchExpr, profileId, max(1, limit))).use { cursor ->
            while (cursor.moveToNext()) {
                val pId = cursor.getString(0)
                val rId = cursor.getString(1)
                val title = cursor.getString(2)
                val body = cursor.getString(3)
                val score = cursor.getDouble(4)
                val candidate = FtsSearchHit(
                    profileId = pId,
                    recordId = rId,
                    title = title,
                    snippet = body.take(240),
                    score = score,
                )
                val prev = hitsByRecordId[rId]
                if (prev == null || candidate.score > prev.score) {
                    hitsByRecordId[rId] = candidate
                }
            }
        }
        hitsByRecordId.values.toList()
    }.getOrDefault(emptyList())

    internal data class QueryTerm(
        val text: String,
        val explicitPrefix: Boolean,
    )

    companion object {
        private const val TABLE_LOCAL = "normal_fts"
        private const val TABLE_CLOUD = "normal_cloud_fts"
        private const val MAX_QUERY_TOKENS = 16

        private val CLITIC_SUFFIX_REGEX = Regex("""['’‘](?:s|re|ve|ll|d|m|t)\b""", RegexOption.IGNORE_CASE)
        private val TOKEN_WITH_PREFIX_REGEX = Regex("""([\p{L}\p{N}]+)(\*)?""")
        private val HOSTILE_FTS_SYNTAX_REGEX = Regex(
            """\bNEAR\s*\(|\b(?:AND|OR|NOT)\s+\*""",
            RegexOption.IGNORE_CASE,
        )
        private val FTS_RESERVED = setOf("AND", "OR", "NOT", "NEAR")

        private val ENGLISH_STOP_WORDS = setOf(
            "a", "about", "above", "after", "all", "also", "am", "an", "analyse", "analyze",
            "and", "any", "are", "as", "at", "be", "because", "been", "before", "being",
            "between", "both", "but", "by", "can", "check", "compare", "could", "describe",
            "did", "do", "does", "doing", "down", "during", "each", "explain", "find", "for",
            "from", "get", "give", "had", "has", "have", "having", "he", "her", "here", "hers",
            "him", "his", "how", "i", "if", "in", "into", "is", "it", "its", "just", "list",
            "look", "me", "more", "most", "much", "many", "my", "no", "nor", "not", "now", "of",
            "off", "on", "once", "only", "or", "other", "our", "ours", "out", "over", "own",
            "please", "review", "same", "she", "should", "show", "so", "some", "such",
            "summarise", "summarize", "tell", "than", "that", "the", "their", "theirs", "them",
            "then", "there", "these", "they", "this", "those", "through", "to", "too", "under",
            "until", "up", "us", "very", "was", "we", "were", "what", "whats", "when", "where",
            "which", "while", "who", "whom", "why", "will", "with", "would", "you", "your", "yours",
        )

        fun isHostileFtsSyntax(raw: String): Boolean =
            HOSTILE_FTS_SYNTAX_REGEX.containsMatchIn(raw)

        fun isStopWord(token: String): Boolean =
            token.lowercase() in ENGLISH_STOP_WORDS

        internal fun parseQueryTerms(raw: String): List<QueryTerm> {
            if (raw.isBlank() || isHostileFtsSyntax(raw)) return emptyList()
            val normalized = raw.replace(CLITIC_SUFFIX_REGEX, "")
            val seen = LinkedHashMap<String, QueryTerm>()
            for (match in TOKEN_WITH_PREFIX_REGEX.findAll(normalized)) {
                val word = match.groupValues[1]
                val hasStar = match.groupValues[2] == "*"
                if (word.isBlank() || word.uppercase() in FTS_RESERVED) continue
                val key = word.lowercase()
                val existing = seen[key]
                if (existing == null) {
                    if (seen.size >= MAX_QUERY_TOKENS) break
                    seen[key] = QueryTerm(word, hasStar)
                } else if (hasStar && !existing.explicitPrefix) {
                    seen[key] = existing.copy(explicitPrefix = true)
                }
            }
            return seen.values.toList()
        }

        fun extractMeaningfulKeywords(raw: String): List<String> {
            val terms = parseQueryTerms(raw)
            if (terms.isEmpty()) return emptyList()
            val filtered = terms.map { it.text }.filterNot { isStopWord(it) }
            return filtered.ifEmpty { terms.map { it.text }.filter { it.length >= 2 } }
        }

        internal fun buildMatchExpression(
            terms: List<QueryTerm>,
            joinWithOr: Boolean,
            autoPrefixLongTerms: Boolean,
            supportsFts5: Boolean = true,
        ): String? {
            if (terms.isEmpty()) return null
            val formatted = terms.mapNotNull { term ->
                val clean = term.text.filter { it.isLetterOrDigit() }
                if (clean.isEmpty() || clean.uppercase() in FTS_RESERVED) return@mapNotNull null
                val usePrefix = term.explicitPrefix || (autoPrefixLongTerms && clean.length >= 3)
                if (supportsFts5) {
                    if (usePrefix) "\"$clean\"*" else "\"$clean\""
                } else {
                    if (usePrefix) "$clean*" else "\"$clean\""
                }
            }
            if (formatted.isEmpty()) return null
            val separator = if (joinWithOr) " OR " else " "
            return formatted.joinToString(separator)
        }

        /**
         * Sanitizes arbitrary user input into a crash-proof FTS5 MATCH string.
         * Strips FTS5 syntax punctuation (`?`, `*`, `:`, `"`, `(`, `)`, `-`, `/`) into
         * safe quoted alphanumeric tokens (preserving valid trailing prefix `*` on tokens).
         */
        fun escapeFtsQuery(raw: String): String? {
            val terms = parseQueryTerms(raw)
            return buildMatchExpression(
                terms = terms,
                joinWithOr = false,
                autoPrefixLongTerms = false,
                supportsFts5 = true,
            )
        }
    }
}
