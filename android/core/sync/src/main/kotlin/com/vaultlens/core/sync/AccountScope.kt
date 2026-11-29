package com.vaultlens.core.sync

import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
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
    val email: String? = null,
    val displayName: String? = null,
) {
    val isSignedIn: Boolean get() = uid != null && providerId == GOOGLE_PROVIDER_ID

    val accountLabel: String?
        get() = email?.takeIf { it.isNotBlank() }
            ?: displayName?.takeIf { it.isNotBlank() }
            ?: uid

    companion object {
        const val GOOGLE_PROVIDER_ID = "google.com"
    }
}

/**
 * Generation-fenced AccountScope matching Web `/src/core/sync/account-scope.ts`,
 * with durable Room `SettingDao` persistence across cold app restarts.
 *
 * Sign-in NEVER implies permission to upload: `normalSyncOptIn` and `vaultSyncOptIn`
 * default to `false` on fresh sign-in and reset to `false` on sign-out or UID switch,
 * while explicit opt-in choices and monotonic `accountGeneration` survive app restarts.
 */
class AccountScopeManager(
    initialProfileId: String,
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
    private val epochStore: PolicyEpochStore,
    private val onClearSyncKeys: suspend () -> Unit = {},
    private val onSyncScopeError: (Throwable) -> Unit = {},
) {
    private val mutex = Mutex()
    private val syncExceptionHandler = CoroutineExceptionHandler { _, throwable ->
        onSyncScopeError(throwable)
    }
    private val syncSupervisor = SupervisorJob()
    val syncScope: CoroutineScope = CoroutineScope(syncSupervisor + syncExceptionHandler)

    private val _state = MutableStateFlow(AccountScopeState(profileId = initialProfileId))
    val state: StateFlow<AccountScopeState> = _state.asStateFlow()

    fun currentGeneration(): Long = _state.value.accountGeneration

    /**
     * Restores the persisted Google account identity, monotonic generation counter, and explicit
     * sync opt-in flags for [state]'s `profileId` from Room `SettingDao` without triggering
     * any network or Firebase SDK calls.
     */
    suspend fun loadPersistedAccountState(): AccountScopeState = mutex.withLock {
        val current = _state.value
        val profileId = current.profileId
        val settingsDao = db.settingDao()

        val persistedUid = settingsDao.get(accountUidKey(profileId))?.stringValue?.trim()?.takeIf { it.isNotEmpty() }
        val persistedProvider = settingsDao.get(accountProviderKey(profileId))?.stringValue?.trim()?.takeIf { it.isNotEmpty() }
        val persistedEmail = settingsDao.get(accountEmailKey(profileId))?.stringValue?.trim()?.takeIf { it.isNotEmpty() }
        val persistedDisplayName = settingsDao.get(accountDisplayNameKey(profileId))?.stringValue?.trim()?.takeIf { it.isNotEmpty() }
        val persistedGeneration = settingsDao.get(accountGenerationKey(profileId))?.longValue ?: 0L
        val persistedNormalOptIn = settingsDao.get(normalSyncOptInKey(profileId))?.booleanValue ?: false
        val persistedVaultOptIn = settingsDao.get(vaultSyncOptInKey(profileId))?.booleanValue ?: false
        val storedEpoch = settingsDao.get(PolicyEpochStore.KEY_POLICY_EPOCH)?.longValue ?: 0L

        val resolvedGeneration = maxOf(current.accountGeneration, persistedGeneration)
        val resolvedEpoch = maxOf(epochStore.epoch.value, storedEpoch)
        val isVerifiedGoogle = persistedUid != null && persistedProvider == AccountScopeState.GOOGLE_PROVIDER_ID

        val restored = if (isVerifiedGoogle) {
            AccountScopeState(
                profileId = profileId,
                uid = persistedUid,
                providerId = AccountScopeState.GOOGLE_PROVIDER_ID,
                accountGeneration = resolvedGeneration,
                policyEpoch = resolvedEpoch,
                normalSyncOptIn = persistedNormalOptIn,
                vaultSyncOptIn = persistedVaultOptIn,
                email = persistedEmail,
                displayName = persistedDisplayName,
            )
        } else {
            AccountScopeState(
                profileId = profileId,
                uid = null,
                providerId = null,
                accountGeneration = resolvedGeneration,
                policyEpoch = resolvedEpoch,
                normalSyncOptIn = false,
                vaultSyncOptIn = false,
                email = null,
                displayName = null,
            )
        }
        _state.value = restored
        restored
    }

    suspend fun onGoogleAuthenticated(
        uid: String,
        providerId: String,
        isAnonymous: Boolean,
        email: String? = null,
        displayName: String? = null,
    ): AccountScopeState = mutex.withLock {
        val cleanUid = uid.trim()
        if (isAnonymous || providerId != AccountScopeState.GOOGLE_PROVIDER_ID || cleanUid.isEmpty()) {
            throw SecurityException("POLICY_DENIED")
        }
        val cleanEmail = email?.trim()?.takeIf { it.isNotEmpty() }
        val cleanDisplayName = displayName?.trim()?.takeIf { it.isNotEmpty() }
        val prev = _state.value
        val persistedGen = db.settingDao().get(accountGenerationKey(prev.profileId))?.longValue ?: 0L
        val baseGeneration = maxOf(prev.accountGeneration, persistedGen)

        val switchedUid = prev.uid != null && prev.uid != cleanUid
        if (switchedUid) {
            cancelAndQuarantineLocked(prev.profileId, prev.uid)
        }
        val nextEpoch = epochStore.bump(prev.profileId)
        val nextGen = baseGeneration + 1L
        val next = AccountScopeState(
            profileId = prev.profileId,
            uid = cleanUid,
            providerId = providerId,
            accountGeneration = nextGen,
            policyEpoch = nextEpoch,
            // Sign-in never auto-enables sync uploads
            normalSyncOptIn = false,
            vaultSyncOptIn = false,
            email = cleanEmail ?: prev.email?.takeIf { prev.uid == cleanUid },
            displayName = cleanDisplayName ?: prev.displayName?.takeIf { prev.uid == cleanUid },
        )
        persistAccountStateSequential(next)
        _state.value = next
        next
    }

    /**
     * Updates cached Google email / displayName for the currently signed-in UID without
     * resetting sync opt-in preferences or bumping generation.
     */
    suspend fun refreshIdentityMetadata(
        email: String?,
        displayName: String?,
    ): AccountScopeState = mutex.withLock {
        val prev = _state.value
        if (!prev.isSignedIn) return@withLock prev
        val cleanEmail = email?.trim()?.takeIf { it.isNotEmpty() } ?: prev.email
        val cleanDisplayName = displayName?.trim()?.takeIf { it.isNotEmpty() } ?: prev.displayName
        if (cleanEmail == prev.email && cleanDisplayName == prev.displayName) {
            return@withLock prev
        }
        val next = prev.copy(
            email = cleanEmail,
            displayName = cleanDisplayName,
        )
        persistAccountStateSequential(next)
        _state.value = next
        next
    }

    suspend fun setNormalSyncOptIn(enabled: Boolean): AccountScopeState = mutex.withLock {
        val prev = _state.value
        if (enabled && !prev.isSignedIn) {
            throw SecurityException("POLICY_DENIED")
        }
        val next = prev.copy(normalSyncOptIn = enabled)
        persistAccountStateSequential(next)
        _state.value = next
        next
    }

    suspend fun setVaultSyncOptIn(enabled: Boolean): AccountScopeState = mutex.withLock {
        val prev = _state.value
        if (enabled && !prev.isSignedIn) {
            throw SecurityException("POLICY_DENIED")
        }
        val next = prev.copy(vaultSyncOptIn = enabled)
        persistAccountStateSequential(next)
        _state.value = next
        next
    }

    suspend fun signOutOrSwitchAccount(): AccountScopeState = mutex.withLock {
        val prev = _state.value
        val persistedGen = db.settingDao().get(accountGenerationKey(prev.profileId))?.longValue ?: 0L
        val baseGeneration = maxOf(prev.accountGeneration, persistedGen)

        cancelAndQuarantineLocked(prev.profileId, prev.uid)
        val nextEpoch = epochStore.bump(prev.profileId)
        val next = AccountScopeState(
            profileId = prev.profileId,
            uid = null,
            providerId = null,
            accountGeneration = baseGeneration + 1L,
            policyEpoch = nextEpoch,
            normalSyncOptIn = false,
            vaultSyncOptIn = false,
            email = null,
            displayName = null,
        )
        persistAccountStateSequential(next)
        _state.value = next
        next
    }

    private suspend fun persistAccountStateSequential(state: AccountScopeState) {
        writerLock.withProfileTransaction(db, state.profileId) {
            val dao = db.settingDao()
            dao.upsert(
                SettingEntity(
                    key = accountUidKey(state.profileId),
                    valueType = "string",
                    stringValue = state.uid,
                )
            )
            dao.upsert(
                SettingEntity(
                    key = accountProviderKey(state.profileId),
                    valueType = "string",
                    stringValue = state.providerId,
                )
            )
            dao.upsert(
                SettingEntity(
                    key = accountEmailKey(state.profileId),
                    valueType = "string",
                    stringValue = state.email,
                )
            )
            dao.upsert(
                SettingEntity(
                    key = accountDisplayNameKey(state.profileId),
                    valueType = "string",
                    stringValue = state.displayName,
                )
            )
            dao.upsert(
                SettingEntity(
                    key = accountGenerationKey(state.profileId),
                    valueType = "long",
                    longValue = state.accountGeneration,
                )
            )
            dao.upsert(
                SettingEntity(
                    key = normalSyncOptInKey(state.profileId),
                    valueType = "boolean",
                    booleanValue = state.normalSyncOptIn,
                )
            )
            dao.upsert(
                SettingEntity(
                    key = vaultSyncOptInKey(state.profileId),
                    valueType = "boolean",
                    booleanValue = state.vaultSyncOptIn,
                )
            )
        }
    }

    private suspend fun cancelAndQuarantineLocked(profileId: String, oldUid: String?) {
        syncSupervisor.cancelChildren(CancellationException("Account scope changed"))
        onClearSyncKeys()
        if (oldUid != null) {
            writerLock.withProfileTransaction(db, profileId) {
                val rows = db.outboxDao().listByProfile(profileId)
                for (row in rows) {
                    if (row.state != DurableSyncOutbox.STATE_CONFIRMED &&
                        row.state != DurableSyncOutbox.STATE_QUARANTINED &&
                        row.state != DurableSyncOutbox.STATE_RESOLVED
                    ) {
                        db.outboxDao().upsert(row.copy(state = DurableSyncOutbox.STATE_QUARANTINED))
                    }
                }
            }
        }
    }

    companion object {
        fun accountUidKey(profileId: String): String = "sync:account_uid:$profileId"
        fun accountProviderKey(profileId: String): String = "sync:account_provider:$profileId"
        fun accountEmailKey(profileId: String): String = "sync:account_email:$profileId"
        fun accountDisplayNameKey(profileId: String): String = "sync:account_display_name:$profileId"
        fun accountGenerationKey(profileId: String): String = "sync:account_generation:$profileId"
        fun normalSyncOptInKey(profileId: String): String = "sync:normal_opt_in:$profileId"
        fun vaultSyncOptInKey(profileId: String): String = "sync:vault_opt_in:$profileId"
    }
}
