package com.vaultlens.core.storage

import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.crypto.LockReason
import com.vaultlens.core.crypto.VaultAccessScope
import com.vaultlens.core.crypto.VaultSession
import com.vaultlens.core.crypto.VaultSessionEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.min

data class VaultRamEntry(
    val recordId: String,
    val revision: Long,
    val policyVersion: Long,
    val title: String,
    val body: String,
    val tokens: Set<String>,
)

/**
 * Strictly RAM-only inverted lexical index for unlocked non-secret VAULT records.
 * Rejects `RecordKind.SECRET`, binds entries to `unlockGeneration`, and wipes all
 * token maps and text buffers immediately when VaultSession locks.
 */
class VaultRamSearchIndex(
    private val vaultSession: VaultSession,
    scope: CoroutineScope,
) {
    private val lock = Any()
    private var boundGeneration: Long = -1L
    private val entries = ConcurrentHashMap<String, VaultRamEntry>()
    private val inverted = ConcurrentHashMap<String, MutableSet<String>>()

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
    ) {
        if (kind == RecordKind.SECRET) return
        if (!vaultSession.isCurrent(access, policyEpoch)) return

        synchronized(lock) {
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
            )
            entries[recordId] = entry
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
    ): List<VaultRamEntry> {
        if (access == null || !vaultSession.isCurrent(access, policyEpoch)) {
            clear()
            return emptyList()
        }
        val queryTokens = tokenize(rawQuery)
        if (queryTokens.isEmpty()) return emptyList()

        synchronized(lock) {
            if (boundGeneration != access.unlockGeneration) {
                clearLocked()
                return emptyList()
            }
            val matchedIds = entries.keys.filter { id ->
                val entry = entries[id] ?: return@filter false
                queryTokens.all { it in entry.tokens }
            }
            return matchedIds.mapNotNull { entries[it] }
                .sortedByDescending { entry ->
                    queryTokens.count { token -> entry.title.lowercase().contains(token) }
                }
                .take(min(limit, 50))
        }
    }

    fun size(): Int = synchronized(lock) { entries.size }

    fun clear() {
        synchronized(lock) {
            clearLocked()
        }
    }

    private fun removeLocked(recordId: String) {
        val old = entries.remove(recordId) ?: return
        for (token in old.tokens) {
            inverted[token]?.remove(recordId)
        }
    }

    private fun clearLocked() {
        entries.clear()
        inverted.clear()
        boundGeneration = -1L
    }

    private fun tokenize(text: String): Set<String> =
        TOKEN_REGEX.findAll(text.lowercase())
            .map { it.value }
            .filter { it.length >= 2 }
            .toSet()

    companion object {
        private val TOKEN_REGEX = Regex("""[\p{L}\p{N}_-]+""")
    }
}
