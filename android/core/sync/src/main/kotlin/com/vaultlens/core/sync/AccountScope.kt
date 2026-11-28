package com.vaultlens.core.sync

import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.storage.OutboxEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class AccountScopeState(
    val profileId: String,
    val uid: String? = null,
    val providerId: String? = null,
    val accountGeneration: Long = 0L,
    val policyEpoch: Long = 0L,
    val normalSyncOptIn: Boolean = false,
    val vaultSyncOptIn: Boolean = false,
) {
    val isSignedIn: Boolean get() = uid != null && providerId == "google.com"
}

/**
 * Generation-fenced AccountScope matching Web `/src/core/sync/account-scope.ts`.
 * Sign-in NEVER implies permission to upload: `normalSyncOptIn` and `vaultSyncOptIn`
 * default to `false` and reset to `false` on sign-out or UID switch.
 */
class AccountScopeManager(
    initialProfileId: String,
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
    private val epochStore: PolicyEpochStore,
    private val onClearSyncKeys: suspend () -> Unit = {},
) {
    private val mutex = Mutex()
    private val syncSupervisor = SupervisorJob()
    val syncScope: CoroutineScope = CoroutineScope(syncSupervisor)

    private val _state = MutableStateFlow(AccountScopeState(profileId = initialProfileId))
    val state: StateFlow<AccountScopeState> = _state.asStateFlow()

    fun currentGeneration(): Long = _state.value.accountGeneration

    suspend fun onGoogleAuthenticated(
        uid: String,
        providerId: String,
        isAnonymous: Boolean,
    ): AccountScopeState = mutex.withLock {
        if (isAnonymous || providerId != "google.com" || uid.isBlank()) {
            throw SecurityException("POLICY_DENIED")
        }
        val prev = _state.value
        val switchedUid = prev.uid != null && prev.uid != uid
        if (switchedUid) {
            cancelAndQuarantineLocked(prev.profileId, prev.uid)
        }
        val nextEpoch = epochStore.bump(prev.profileId)
        val nextGen = prev.accountGeneration + 1L
        val next = AccountScopeState(
            profileId = prev.profileId,
            uid = uid,
            providerId = providerId,
            accountGeneration = nextGen,
            policyEpoch = nextEpoch,
            // Sign-in never auto-enables sync uploads
            normalSyncOptIn = false,
            vaultSyncOptIn = false,
        )
        _state.value = next
        next
    }

    suspend fun setNormalSyncOptIn(enabled: Boolean): AccountScopeState = mutex.withLock {
        val prev = _state.value
        if (enabled && !prev.isSignedIn) {
            throw SecurityException("POLICY_DENIED")
        }
        val next = prev.copy(normalSyncOptIn = enabled)
        _state.value = next
        next
    }

    suspend fun setVaultSyncOptIn(enabled: Boolean): AccountScopeState = mutex.withLock {
        val prev = _state.value
        if (enabled && !prev.isSignedIn) {
            throw SecurityException("POLICY_DENIED")
        }
        val next = prev.copy(vaultSyncOptIn = enabled)
        _state.value = next
        next
    }

    suspend fun signOutOrSwitchAccount(): AccountScopeState = mutex.withLock {
        val prev = _state.value
        cancelAndQuarantineLocked(prev.profileId, prev.uid)
        val nextEpoch = epochStore.bump(prev.profileId)
        val next = AccountScopeState(
            profileId = prev.profileId,
            uid = null,
            providerId = null,
            accountGeneration = prev.accountGeneration + 1L,
            policyEpoch = nextEpoch,
            normalSyncOptIn = false,
            vaultSyncOptIn = false,
        )
        _state.value = next
        next
    }

    private suspend fun cancelAndQuarantineLocked(profileId: String, oldUid: String?) {
        syncSupervisor.cancelChildren(CancellationException("Account scope changed"))
        onClearSyncKeys()
        if (oldUid != null) {
            writerLock.withProfileTransaction(db, profileId) {
                val rows = db.outboxDao().listByProfile(profileId)
                for (row in rows) {
                    if (row.state != "confirmed" && row.state != "quarantined") {
                        db.outboxDao().upsert(row.copy(state = "quarantined"))
                    }
                }
            }
        }
    }
}
