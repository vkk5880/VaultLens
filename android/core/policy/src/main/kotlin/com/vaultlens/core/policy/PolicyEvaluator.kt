package com.vaultlens.core.policy

import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy

enum class PolicyOperation(val isTransfer: Boolean) {
    VIEW(false),
    REVEAL(false),
    LOCAL_READ(false),
    MODEL_READ(false),
    INDEX(false),
    MUTATE(false),
    CLOUD_AI(true),
    LIVE(true),
    CIPHERTEXT_SYNC(true),
    CIPHERTEXT_BACKUP(true),
    FILE_EXPORT(true),
    CLIPBOARD(true),
    SHARE(true),
    EXTERNAL_NAVIGATION(true),
}

data class PolicyScope(
    val strict: StrictState,
    val vaultUnlocked: Boolean,
    val chatLocalOnly: Boolean,
    val humanConfirmed: Boolean,
    val publicReviewed: Boolean,
    val capabilityVerified: Boolean,
    val ciphertextVerified: Boolean,
    val ciphertextOptIn: Boolean,
)

object PolicyEvaluator {
    val DEFAULT_POLICY = RecordPolicy(
        storage = StorageTier.NORMAL,
        egress = EgressPolicy.NEVER,
        sync = SyncPolicy.NEVER,
        version = 1L,
    )

    fun permits(
        policy: RecordPolicy?,
        isSecret: Boolean,
        operation: PolicyOperation,
        scope: PolicyScope,
    ): Boolean {
        if (policy == null) return false
        if (isSecret && (policy.storage != StorageTier.VAULT || policy.egress == EgressPolicy.APPROVED_CLOUD || policy.sync != SyncPolicy.NEVER)) {
            return false
        }
        if (operation.isTransfer && (scope.strict != StrictState.ONLINE_ALLOWED || policy.egress == EgressPolicy.NEVER || !scope.humanConfirmed)) {
            return false
        }
        if (policy.storage == StorageTier.VAULT && !scope.vaultUnlocked && operation != PolicyOperation.CIPHERTEXT_BACKUP && operation != PolicyOperation.CIPHERTEXT_SYNC) {
            return false
        }
        if (isSecret) {
            if (operation == PolicyOperation.CIPHERTEXT_BACKUP) {
                return policy.egress == EgressPolicy.CIPHERTEXT_ONLY &&
                    scope.ciphertextVerified &&
                    scope.ciphertextOptIn &&
                    scope.capabilityVerified
            }
            return scope.vaultUnlocked &&
                scope.humanConfirmed &&
                (operation == PolicyOperation.REVEAL || operation == PolicyOperation.MUTATE)
        }
        return when (operation) {
            PolicyOperation.VIEW,
            PolicyOperation.LOCAL_READ -> true
            PolicyOperation.REVEAL,
            PolicyOperation.MUTATE -> scope.humanConfirmed
            PolicyOperation.MODEL_READ,
            PolicyOperation.INDEX -> scope.capabilityVerified
            PolicyOperation.CLOUD_AI,
            PolicyOperation.LIVE ->
                policy.storage == StorageTier.NORMAL &&
                    policy.egress == EgressPolicy.APPROVED_CLOUD &&
                    !scope.chatLocalOnly &&
                    scope.publicReviewed &&
                    scope.capabilityVerified
            PolicyOperation.CIPHERTEXT_SYNC ->
                policy.sync == SyncPolicy.CIPHERTEXT_OPT_IN &&
                    scope.ciphertextVerified &&
                    scope.ciphertextOptIn &&
                    scope.capabilityVerified
            PolicyOperation.CIPHERTEXT_BACKUP ->
                scope.ciphertextVerified &&
                    scope.ciphertextOptIn &&
                    scope.capabilityVerified
            PolicyOperation.FILE_EXPORT ->
                policy.egress == EgressPolicy.APPROVED_CLOUD ||
                    (scope.ciphertextVerified && scope.ciphertextOptIn)
            PolicyOperation.CLIPBOARD,
            PolicyOperation.SHARE,
            PolicyOperation.EXTERNAL_NAVIGATION ->
                policy.storage == StorageTier.NORMAL &&
                    policy.egress == EgressPolicy.APPROVED_CLOUD
        }
    }

    /**
     * Intersects ancestor policies so derived summaries/chats inherit the strictest
     * storage, egress, and sync restrictions across all ancestors.
     */
    fun intersectAncestorPolicies(ancestors: List<RecordPolicy>): RecordPolicy {
        if (ancestors.isEmpty()) return DEFAULT_POLICY
        val strictestStorage = if (ancestors.any { it.storage == StorageTier.VAULT }) {
            StorageTier.VAULT
        } else {
            StorageTier.NORMAL
        }
        val strictestEgress = when {
            ancestors.any { it.egress == EgressPolicy.NEVER } -> EgressPolicy.NEVER
            ancestors.any { it.egress == EgressPolicy.CIPHERTEXT_ONLY } || strictestStorage == StorageTier.VAULT ->
                EgressPolicy.CIPHERTEXT_ONLY
            else -> EgressPolicy.APPROVED_CLOUD
        }
        val strictestSync = if (strictestEgress == EgressPolicy.NEVER || ancestors.any { it.sync == SyncPolicy.NEVER }) {
            SyncPolicy.NEVER
        } else {
            SyncPolicy.CIPHERTEXT_OPT_IN
        }
        val version = ancestors.maxOf { it.version }
        return RecordPolicy(
            storage = strictestStorage,
            egress = strictestEgress,
            sync = strictestSync,
            version = version,
        )
    }
}
