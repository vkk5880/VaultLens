package com.vaultlens.core.storage

import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.crypto.LockReason
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultSession
import com.vaultlens.core.crypto.VaultSessionEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.text.Normalizer
import java.util.concurrent.ConcurrentHashMap

data class VaultRamEntry(
    val recordId: String,
    val revision: Long,
    val policyVersion: Long,
    val title: String,
    val body: String,
    val tokens: Set<String>,
    val isSecret: Boolean = false,
)

/**
 * Strictly RAM-only inverted lexical index for unlocked VAULT records (plus opt-in
 * protected secret indexing when explicitly enabled by Local AI).
 * Binds entries to `unlockGeneration` and wipes all token maps and text buffers
 * immediately when VaultSession locks.
 */
class VaultRamSearchIndex(
    private val vaultSession: VaultSession,
    scope: CoroutineScope,
) {
    private val lock = Any()
    private var boundGeneration: Long = -1L
    private val entries = ConcurrentHashMap<String, VaultRamEntry>()
    private val inverted = ConcurrentHashMap<String, MutableSet<String>>()
    private val recencyIds = LinkedHashSet<String>()

    init {
        scope.launch(Dispatchers.Unconfined) {
            vaultSession.events.collect { event ->
                if (event is VaultSessionEvent.Locked) {
                    clear()
                }
            }
        }
    }

    fun indexRecord(
        access: VaultAccessScope,
        policyEpoch: Long,
        recordId: String,
        revision: Long,
        policyVersion: Long,
        kind: RecordKind,
        title: String,
        body: String,
        isSecret: Boolean = (kind == RecordKind.SECRET),
        allowProtectedSecrets: Boolean = false,
    ) {
        val effectiveSecret = isSecret || kind == RecordKind.SECRET
        if (effectiveSecret && !allowProtectedSecrets) return

        synchronized(lock) {
            if (!vaultSession.isCurrent(access, policyEpoch)) return
            if (boundGeneration != access.unlockGeneration) {
                clearLocked()
                boundGeneration = access.unlockGeneration
            }
            removeLocked(recordId)
            val tokenSet = tokenize("$title $body")
            val entry = VaultRamEntry(
                recordId = recordId,
                revision = revision,
                policyVersion = policyVersion,
                title = title,
                body = body,
                tokens = tokenSet,
                isSecret = effectiveSecret,
            )
            entries[recordId] = entry
            recencyIds.add(recordId)
            for (token in tokenSet) {
                inverted.getOrPut(token) { mutableSetOf() }.add(recordId)
            }
        }
    }

    fun search(
        access: VaultAccessScope?,
        policyEpoch: Long,
        rawQuery: String,
        limit: Int = 20,
        includeSecrets: Boolean = false,
    ): List<VaultRamEntry> {
        if (access == null || !vaultSession.isCurrent(access, policyEpoch)) {
            clear()
            return emptyList()
        }
        val boundedLimit = limit.coerceIn(1, 50)
        val queryTerms = parseQueryTerms(rawQuery)

        synchronized(lock) {
            if (boundGeneration != access.unlockGeneration) {
                clearLocked()
                return emptyList()
            }
            if (rawQuery.isBlank() || queryTerms.isEmpty()) {
                return listRecentLocked(includeSecrets = includeSecrets, limit = boundedLimit)
            }
            val matchedIds = entries.keys.filter { id ->
                val entry = entries[id] ?: return@filter false
                if (!includeSecrets && entry.isSecret) return@filter false
                val haystack by lazy(LazyThreadSafetyMode.NONE) {
                    Normalizer.normalize("${entry.title}\n${entry.body}", Normalizer.Form.NFC).lowercase()
                }
                queryTerms.all { term ->
                    when {
                        NormalFtsIndex.containsCjk(term.text) ->
                            term.text in entry.tokens || haystack.contains(term.text)
                        term.isPrefix ->
                            entry.tokens.any { it.startsWith(term.text) }
                        else ->
                            term.text in entry.tokens
                    }
                }
            }
            if (matchedIds.isNotEmpty()) {
                return matchedIds.mapNotNull { entries[it] }
                    .sortedByDescending { entry ->
                        val normTitle = Normalizer.normalize(entry.title, Normalizer.Form.NFC).lowercase()
                        queryTerms.count { term -> normTitle.contains(term.text) }
                    }
                    .take(boundedLimit)
            }
            if (isBroadConversationalQuery(queryTerms)) {
                return listRecentLocked(includeSecrets = includeSecrets, limit = boundedLimit)
            }
            return emptyList()
        }
    }

    fun listAll(
        access: VaultAccessScope?,
        policyEpoch: Long,
        includeSecrets: Boolean = false,
        limit: Int = 20,
    ): List<VaultRamEntry> {
        if (access == null || !vaultSession.isCurrent(access, policyEpoch)) {
            clear()
            return emptyList()
        }
        val boundedLimit = limit.coerceIn(1, 50)
        synchronized(lock) {
            if (boundGeneration != access.unlockGeneration) {
                clearLocked()
                return emptyList()
            }
            return listRecentLocked(includeSecrets = includeSecrets, limit = boundedLimit)
        }
    }

    fun purgeSecrets() {
        synchronized(lock) {
            val secretIds = entries.values
                .filter { it.isSecret }
                .map { it.recordId }
            for (id in secretIds) {
                removeLocked(id)
            }
        }
    }

    fun removeRecord(recordId: String) {
        synchronized(lock) {
            removeLocked(recordId)
        }
    }

    fun size(): Int = synchronized(lock) { entries.size }

    fun clear() {
        synchronized(lock) {
            clearLocked()
        }
    }

    private fun listRecentLocked(
        includeSecrets: Boolean,
        limit: Int,
    ): List<VaultRamEntry> {
        if (entries.isEmpty()) return emptyList()
        val orderedIds = recencyIds.toList()
        val out = ArrayList<VaultRamEntry>(minOf(limit, orderedIds.size))
        for (i in orderedIds.indices.reversed()) {
            val entry = entries[orderedIds[i]] ?: continue
            if (!includeSecrets && entry.isSecret) continue
            out += entry
            if (out.size >= limit) break
        }
        return out
    }

    private fun removeLocked(recordId: String) {
        recencyIds.remove(recordId)
        val old = entries.remove(recordId) ?: return
        for (token in old.tokens) {
            val postings = inverted[token] ?: continue
            postings.remove(recordId)
            if (postings.isEmpty()) {
                inverted.remove(token)
            }
        }
    }

    private fun clearLocked() {
        entries.clear()
        inverted.clear()
        recencyIds.clear()
        boundGeneration = -1L
    }

    private fun tokenize(text: String): Set<String> {
        val normalized = Normalizer.normalize(text, Normalizer.Form.NFC).lowercase()
        val out = LinkedHashSet<String>()
        for (match in TOKEN_REGEX.findAll(normalized)) {
            val word = match.value
            if (NormalFtsIndex.isIndexableKeyword(word)) {
                out += word
            }
            if (NormalFtsIndex.containsCjk(word)) {
                addCjkAndSubTokens(word, out)
            }
        }
        return out
    }

    private fun addCjkAndSubTokens(word: String, out: MutableSet<String>) {
        val cjkRun = ArrayList<String>()
        val nonCjkBuf = StringBuilder()

        fun flushCjk() {
            for (idx in cjkRun.indices) {
                out += cjkRun[idx]
                if (idx + 1 < cjkRun.size) {
                    out += cjkRun[idx] + cjkRun[idx + 1]
                }
            }
            cjkRun.clear()
        }

        fun flushNonCjk() {
            if (nonCjkBuf.isNotEmpty()) {
                val sub = nonCjkBuf.toString()
                if (NormalFtsIndex.isIndexableKeyword(sub)) {
                    out += sub
                }
                nonCjkBuf.setLength(0)
            }
        }

        var i = 0
        while (i < word.length) {
            val cp = word.codePointAt(i)
            val charCount = Character.charCount(cp)
            if (NormalFtsIndex.isCjkCodePoint(cp)) {
                flushNonCjk()
                // Attach any trailing combining marks to this CJK base character
                var end = i + charCount
                while (end < word.length) {
                    val nextCp = word.codePointAt(end)
                    val type = Character.getType(nextCp).toByte()
                    if (type == Character.NON_SPACING_MARK ||
                        type == Character.COMBINING_SPACING_MARK ||
                        type == Character.ENCLOSING_MARK
                    ) {
                        end += Character.charCount(nextCp)
                    } else {
                        break
                    }
                }
                cjkRun += word.substring(i, end)
                i = end
            } else {
                flushCjk()
                nonCjkBuf.appendCodePoint(cp)
                i += charCount
            }
        }
        flushCjk()
        flushNonCjk()
    }

    private data class RamQueryTerm(
        val text: String,
        val isPrefix: Boolean,
    )

    private fun parseQueryTerms(raw: String): List<RamQueryTerm> {
        val normalized = Normalizer.normalize(raw, Normalizer.Form.NFC)
            .replace(CLITIC_SUFFIX_REGEX, "")
            .lowercase()
        val out = ArrayList<RamQueryTerm>()
        for (match in QUERY_TOKEN_REGEX.findAll(normalized)) {
            val word = match.groupValues[1]
            val isPrefix = match.groupValues[2] == "*"
            if (NormalFtsIndex.isIndexableKeyword(word) || (isPrefix && word.isNotEmpty())) {
                out += RamQueryTerm(word, isPrefix)
            }
        }
        return out
    }

    private fun isBroadConversationalQuery(queryTerms: List<RamQueryTerm>): Boolean =
        queryTerms.isNotEmpty() && queryTerms.all { term ->
            NormalFtsIndex.isStopWord(term.text) || term.text in BROAD_META_WORDS
        }

    companion object {
        private val CLITIC_SUFFIX_REGEX = Regex("""['’‘](?:s|re|ve|ll|d|m|t)\b""", RegexOption.IGNORE_CASE)
        private val TOKEN_REGEX = Regex("""[\p{L}\p{N}\p{M}]+""")
        private val QUERY_TOKEN_REGEX = Regex("""([\p{L}\p{N}\p{M}]+)(\*)?""")
        private val BROAD_META_WORDS = setOf(
            "everything", "anything", "something",
            "document", "documents", "doc", "docs",
            "file", "files", "note", "notes",
            "record", "records", "item", "items",
            "vault", "protected", "secret", "secrets",
            "private", "unlocked", "content", "contents",
            "data", "info", "information", "summary",
            "overview", "stuff", "things", "entries",
        )

        internal fun isBroadConversationalQueryText(rawQuery: String): Boolean {
            if (rawQuery.isBlank()) return true
            val normalized = Normalizer.normalize(rawQuery, Normalizer.Form.NFC)
                .replace(CLITIC_SUFFIX_REGEX, "")
                .lowercase()
            var hasToken = false
            for (match in QUERY_TOKEN_REGEX.findAll(normalized)) {
                val word = match.groupValues[1]
                val isPrefix = match.groupValues[2] == "*"
                if (NormalFtsIndex.isIndexableKeyword(word) || (isPrefix && word.isNotEmpty())) {
                    hasToken = true
                    if (!NormalFtsIndex.isStopWord(word) && word !in BROAD_META_WORDS) {
                        return false
                    }
                }
            }
            return hasToken || rawQuery.isBlank()
        }
    }
}
