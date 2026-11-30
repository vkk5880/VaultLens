package com.vaultlens.core.storage

import androidx.sqlite.db.SupportSQLiteDatabase
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.text.Normalizer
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
    ) = withContext(Dispatchers.IO) {
        val sqlite = db.openHelper.writableDatabase
        synchronized(this@NormalFtsIndex) {
            ensureTablesInitializedLocked(sqlite)
            sqlite.beginTransaction()
            try {
                deleteRecordLocked(sqlite, profileId, recordId)
                if (storageTier == "NORMAL" && !kind.equals("secret", ignoreCase = true)) {
                    val normTitle = Normalizer.normalize(title, Normalizer.Form.NFC)
                    val normBody = Normalizer.normalize(body, Normalizer.Form.NFC)
                    sqlite.execSQL(
                        "INSERT INTO $TABLE_LOCAL(profileId, recordId, title, body) VALUES (?, ?, ?, ?)",
                        arrayOf(profileId, recordId, normTitle, normBody),
                    )
                    if (egressPolicy == "APPROVED_CLOUD") {
                        sqlite.execSQL(
                            "INSERT INTO $TABLE_CLOUD(profileId, recordId, title, body) VALUES (?, ?, ?, ?)",
                            arrayOf(profileId, recordId, normTitle, normBody),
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
        val nfcQuery = Normalizer.normalize(rawQuery, Normalizer.Form.NFC)
        val allTerms = parseQueryTerms(nfcQuery)
        if (allTerms.isEmpty()) return emptyList()

        if (!ftsInitialized) {
            ensureTablesInitializedOnly(db.openHelper.writableDatabase)
        }
        val sqlite = db.openHelper.readableDatabase
        val table = if (cloudEligibleOnly) TABLE_CLOUD else TABLE_LOCAL
        val boundedLimit = max(1, limit)
        val hasCjk = containsCjk(nfcQuery)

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

        // Strip conversational English stop-words for natural-language prompts
        val meaningfulTerms = allTerms.filterNot { isStopWord(it.text) }

        if (allTerms.size < 2) {
            return if (hasCjk) {
                executeCjkLikeFallback(sqlite, table, allTerms, meaningfulTerms, profileId, boundedLimit)
            } else {
                emptyList()
            }
        }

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
        val orCandidates = meaningfulTerms.ifEmpty { allTerms.filter { isIndexableKeyword(it.text) } }
        if (orCandidates.isNotEmpty()) {
            val orMatch = buildMatchExpression(
                terms = orCandidates,
                joinWithOr = true,
                autoPrefixLongTerms = supportsFts5,
                supportsFts5 = supportsFts5,
            )
            if (orMatch != null) {
                val rawOrHits = executeMatchQueryWithBody(sqlite, table, orMatch, profileId, max(boundedLimit * 2, 20))
                if (rawOrHits.isNotEmpty()) {
                    val lowerKeywords = orCandidates.map { it.text.lowercase() }
                    return rawOrHits
                        .sortedWith(
                            compareByDescending<Pair<FtsSearchHit, String>> { (hit, fullBody) ->
                                val haystack = "${hit.title} $fullBody".lowercase()
                                lowerKeywords.count { kw -> haystack.contains(kw) }
                            }.thenByDescending { it.first.score }
                        )
                        .map { it.first }
                        .take(boundedLimit)
                }
            }
        }

        return if (hasCjk) {
            executeCjkLikeFallback(sqlite, table, allTerms, meaningfulTerms, profileId, boundedLimit)
        } else {
            emptyList()
        }
    }

    fun listRecentIndexed(
        profileId: String,
        cloudEligibleOnly: Boolean,
        limit: Int = 10,
    ): List<FtsSearchHit> {
        if (!ftsInitialized) {
            ensureTablesInitializedOnly(db.openHelper.writableDatabase)
        }
        val sqlite = db.openHelper.readableDatabase
        val table = if (cloudEligibleOnly) TABLE_CLOUD else TABLE_LOCAL
        val boundedLimit = max(1, limit)
        return runCatching {
            val sql = "SELECT profileId, recordId, title, body FROM $table WHERE profileId = ? ORDER BY rowid DESC LIMIT ?"
            val hits = ArrayList<FtsSearchHit>(boundedLimit)
            val seenRecordIds = HashSet<String>(boundedLimit)
            sqlite.query(sql, arrayOf<Any>(profileId, boundedLimit)).use { cursor ->
                while (cursor.moveToNext()) {
                    val pId = cursor.getString(0)
                    val rId = cursor.getString(1)
                    if (!seenRecordIds.add(rId)) continue
                    val title = cursor.getString(2)
                    val body = cursor.getString(3)
                    hits += FtsSearchHit(
                        profileId = pId,
                        recordId = rId,
                        title = title,
                        snippet = body.take(240),
                        score = 0.05,
                    )
                }
            }
            hits
        }.getOrDefault(emptyList())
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
    ): List<FtsSearchHit> = executeMatchQueryWithBody(sqlite, table, matchExpr, profileId, limit)
        .map { it.first }

    private fun executeMatchQueryWithBody(
        sqlite: SupportSQLiteDatabase,
        table: String,
        matchExpr: String,
        profileId: String,
        limit: Int,
    ): List<Pair<FtsSearchHit, String>> = runCatching {
        val orderClause = if (supportsFts5) "bm25($table) ASC" else "rowid ASC"
        val sql = if (supportsFts5) {
            "SELECT profileId, recordId, title, body, -bm25($table) AS score FROM $table WHERE $table MATCH ? AND profileId = ? ORDER BY $orderClause LIMIT ?"
        } else {
            "SELECT profileId, recordId, title, body, 1.0 AS score FROM $table WHERE $table MATCH ? AND profileId = ? LIMIT ?"
        }
        val hitsByRecordId = LinkedHashMap<String, Pair<FtsSearchHit, String>>()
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
                if (prev == null || candidate.score > prev.first.score) {
                    hitsByRecordId[rId] = candidate to body
                }
            }
        }
        hitsByRecordId.values.toList()
    }.getOrDefault(emptyList())

    private fun executeCjkLikeFallback(
        sqlite: SupportSQLiteDatabase,
        table: String,
        allTerms: List<QueryTerm>,
        meaningfulTerms: List<QueryTerm>,
        profileId: String,
        limit: Int,
    ): List<FtsSearchHit> = runCatching {
        val candidates = meaningfulTerms
            .ifEmpty { allTerms }
            .map { it.text }
            .filter { isIndexableKeyword(it) }
            .distinct()
            .take(8)
        if (candidates.isEmpty()) return emptyList()

        val clauses = candidates.joinToString(" OR ") {
            "(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')"
        }
        val fetchLimit = max(limit * 2, 50)
        val args = ArrayList<Any>(2 + candidates.size * 2)
        args += profileId
        for (term in candidates) {
            val pattern = "%${escapeLikeLiteral(term)}%"
            args += pattern
            args += pattern
        }
        args += fetchLimit

        val sql = "SELECT profileId, recordId, title, body FROM $table WHERE profileId = ? AND ($clauses) LIMIT ?"
        data class RankedLikeHit(
            val hit: FtsSearchHit,
            val matchedTerms: Int,
            val titleMatches: Int,
        )
        val byRecordId = LinkedHashMap<String, RankedLikeHit>()
        val lowerCandidates = candidates.map { it.lowercase() }
        sqlite.query(sql, args.toTypedArray()).use { cursor ->
            while (cursor.moveToNext()) {
                val pId = cursor.getString(0)
                val rId = cursor.getString(1)
                val title = cursor.getString(2)
                val body = cursor.getString(3)
                val normTitleLower = Normalizer.normalize(title, Normalizer.Form.NFC).lowercase()
                val normHaystackLower = Normalizer.normalize("$title\n$body", Normalizer.Form.NFC).lowercase()
                val matchedCount = lowerCandidates.count { normHaystackLower.contains(it) }
                if (matchedCount == 0) continue
                val titleCount = lowerCandidates.count { normTitleLower.contains(it) }
                val score = (matchedCount.toDouble() / lowerCandidates.size.toDouble()) + (titleCount * 0.05)
                val hit = FtsSearchHit(
                    profileId = pId,
                    recordId = rId,
                    title = title,
                    snippet = body.take(240),
                    score = score,
                )
                val prev = byRecordId[rId]
                if (prev == null || score > prev.hit.score) {
                    byRecordId[rId] = RankedLikeHit(hit, matchedCount, titleCount)
                }
            }
        }
        byRecordId.values
            .sortedWith(
                compareByDescending<RankedLikeHit> { it.matchedTerms }
                    .thenByDescending { it.titleMatches }
                    .thenByDescending { it.hit.score }
            )
            .map { it.hit }
            .take(limit)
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
        private val TOKEN_WITH_PREFIX_REGEX = Regex("""([\p{L}\p{N}\p{M}]+)(\*)?""")
        private val HOSTILE_FTS_SYNTAX_REGEX = Regex(
            """\bNEAR\s*\(|\b(?:AND|OR|NOT)\s+\*(?=$|[\s)"])"""
        )
        private val FTS_RESERVED = setOf("AND", "OR", "NOT", "NEAR")

        private val ENGLISH_STOP_WORDS = setOf(
            "a", "about", "above", "after", "all", "also", "am", "an", "analyse", "analyze",
            "and", "any", "are", "aren", "as", "at", "be", "because", "been", "before", "being",
            "between", "both", "but", "by", "can", "check", "compare", "could", "couldn", "describe",
            "did", "didn", "do", "does", "doesn", "doing", "don", "down", "during", "each", "explain",
            "find", "for", "from", "get", "give", "had", "hadn", "has", "hasn", "have", "haven",
            "having", "he", "her", "here", "hers", "him", "his", "how", "i", "if", "in", "into",
            "is", "isn", "it", "its", "just", "lets", "list", "look", "me", "more", "most", "much",
            "many", "mustn", "my", "no", "nor", "not", "now", "of", "off", "on", "once", "only",
            "or", "other", "our", "ours", "out", "over", "own", "please", "review", "same", "she",
            "should", "shouldn", "show", "so", "some", "such", "summarise", "summarize", "tell",
            "than", "that", "the", "their", "theirs", "them", "then", "there", "these", "they",
            "this", "those", "through", "to", "too", "under", "until", "up", "us", "very", "was",
            "wasn", "we", "were", "weren", "what", "whats", "when", "where", "which", "while",
            "who", "whom", "why", "will", "with", "won", "would", "wouldn", "you", "your", "yours",
        )

        fun isHostileFtsSyntax(raw: String): Boolean =
            HOSTILE_FTS_SYNTAX_REGEX.containsMatchIn(raw)

        fun isStopWord(token: String): Boolean =
            Normalizer.normalize(token, Normalizer.Form.NFC).lowercase() in ENGLISH_STOP_WORDS

        internal fun isCjkCodePoint(cp: Int): Boolean =
            when (Character.UnicodeScript.of(cp)) {
                Character.UnicodeScript.HAN,
                Character.UnicodeScript.HIRAGANA,
                Character.UnicodeScript.KATAKANA,
                Character.UnicodeScript.HANGUL -> true
                else -> false
            }

        internal fun containsCjk(text: String): Boolean {
            var i = 0
            while (i < text.length) {
                val cp = text.codePointAt(i)
                if (isCjkCodePoint(cp)) return true
                i += Character.charCount(cp)
            }
            return false
        }

        internal fun isWordCodePoint(cp: Int): Boolean {
            if (Character.isLetterOrDigit(cp)) return true
            return when (Character.getType(cp).toByte()) {
                Character.NON_SPACING_MARK,
                Character.COMBINING_SPACING_MARK,
                Character.ENCLOSING_MARK -> true
                else -> false
            }
        }

        internal fun isIndexableKeyword(token: String): Boolean =
            token.length >= 2 || (token.isNotEmpty() && token.all { it.isDigit() }) || containsCjk(token)

        private fun sanitizeTokenText(raw: String): String = buildString(raw.length) {
            var i = 0
            while (i < raw.length) {
                val cp = raw.codePointAt(i)
                if (isWordCodePoint(cp)) {
                    appendCodePoint(cp)
                }
                i += Character.charCount(cp)
            }
        }

        private fun escapeLikeLiteral(term: String): String = buildString(term.length + 4) {
            for (ch in term) {
                if (ch == '\\' || ch == '%' || ch == '_') append('\\')
                append(ch)
            }
        }

        internal fun parseQueryTerms(raw: String): List<QueryTerm> {
            if (raw.isBlank() || isHostileFtsSyntax(raw)) return emptyList()
            val normalized = Normalizer.normalize(raw, Normalizer.Form.NFC).replace(CLITIC_SUFFIX_REGEX, "")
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
            return filtered.ifEmpty { terms.map { it.text }.filter { isIndexableKeyword(it) } }
        }

        internal fun buildMatchExpression(
            terms: List<QueryTerm>,
            joinWithOr: Boolean,
            autoPrefixLongTerms: Boolean,
            supportsFts5: Boolean = true,
        ): String? {
            if (terms.isEmpty()) return null
            val formatted = terms.mapNotNull { term ->
                val clean = sanitizeTokenText(term.text)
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
