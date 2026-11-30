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
    ;

    val isLocalDeviceAction: Boolean
        get() = this == CLIPBOARD || this == FILE_EXPORT

    val isNetworkTransfer: Boolean
        get() = isTransfer && !isLocalDeviceAction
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
    val allowProtectedForLocalAi: Boolean = false,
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
    ): Boolean = explainDenial(policy, isSecret, operation, scope) == null

    fun explainDenial(
        policy: RecordPolicy?,
        isSecret: Boolean,
        operation: PolicyOperation,
        scope: PolicyScope,
    ): String? {
        if (policy == null) {
            return "Record policy is missing."
        }
        if (isSecret && (policy.storage != StorageTier.VAULT || policy.egress == EgressPolicy.APPROVED_CLOUD || policy.sync != SyncPolicy.NEVER)) {
            return "Protected secret records must stay in the Vault with cloud egress and sync disabled."
        }

        if (!operation.isTransfer) {
            if (isSecret) {
                if (!scope.vaultUnlocked) {
                    return "Unlock the Vault to access protected secret items."
                }
                return when (operation) {
                    PolicyOperation.MODEL_READ,
                    PolicyOperation.INDEX ->
                        if (scope.allowProtectedForLocalAi) {
                            null
                        } else {
                            "Enable protected items for Local AI to let on-device AI read this secret."
                        }
                    PolicyOperation.REVEAL,
                    PolicyOperation.MUTATE ->
                        if (scope.humanConfirmed) {
                            null
                        } else {
                            "Confirm this action before revealing or modifying a protected secret."
                        }
                    else -> "Protected secret items require explicit reveal before reading."
                }
            }
            if (policy.storage == StorageTier.VAULT && !scope.vaultUnlocked) {
                return "Unlock the Vault to access Vault items."
            }
            return when (operation) {
                PolicyOperation.VIEW,
                PolicyOperation.LOCAL_READ,
                PolicyOperation.MODEL_READ,
                PolicyOperation.INDEX -> null
                PolicyOperation.REVEAL,
                PolicyOperation.MUTATE ->
                    if (scope.humanConfirmed) {
                        null
                    } else {
                        "Confirm this action before revealing or modifying this item."
                    }
                else -> "Operation is not permitted for this record."
            }
        }

        if (policy.egress == EgressPolicy.NEVER) {
            return if (operation.isLocalDeviceAction) {
                "This item's privacy policy does not allow local clipboard copy or file export."
            } else {
                "This item's privacy policy blocks external transfer."
            }
        }
        if (operation.isNetworkTransfer && scope.strict != StrictState.ONLINE_ALLOWED) {
            return "Device Only Shield blocks network transfers."
        }
        if (!scope.humanConfirmed) {
            return "Confirm this transfer before continuing."
        }
        if (policy.storage == StorageTier.VAULT && !scope.vaultUnlocked && operation != PolicyOperation.CIPHERTEXT_BACKUP && operation != PolicyOperation.CIPHERTEXT_SYNC) {
            return "Unlock the Vault before transferring Vault content."
        }

        if (isSecret) {
            return when (operation) {
                PolicyOperation.CLIPBOARD -> null
                PolicyOperation.FILE_EXPORT -> when {
                    policy.egress != EgressPolicy.CIPHERTEXT_ONLY ->
                        "Protected secret exports must use ciphertext-only policy."
                    !scope.ciphertextVerified || !scope.ciphertextOptIn ->
                        "Verify and opt in to encrypted backups before exporting protected secrets."
                    else -> null
                }
                PolicyOperation.CIPHERTEXT_BACKUP -> when {
                    policy.egress != EgressPolicy.CIPHERTEXT_ONLY ->
                        "Protected secret backups must use ciphertext-only policy."
                    !scope.ciphertextVerified || !scope.ciphertextOptIn ->
                        "Verify and opt in to encrypted backups before backing up protected secrets."
                    !scope.capabilityVerified ->
                        "Backup capability could not be verified."
                    else -> null
                }
                else -> "Protected secret items can never be sent over the network or to cloud services."
            }
        }

        return when (operation) {
            PolicyOperation.CLOUD_AI,
            PolicyOperation.LIVE -> when {
                policy.storage != StorageTier.NORMAL ->
                    "Vault items cannot be sent to cloud AI."
                policy.egress != EgressPolicy.APPROVED_CLOUD ->
                    "Cloud AI requires an approved cloud egress policy."
                scope.chatLocalOnly ->
                    "This chat is restricted to local on-device AI."
                !scope.publicReviewed ->
                    "Review the prompt for private content before sending to cloud AI."
                !scope.capabilityVerified ->
                    "Cloud AI capability could not be verified."
                else -> null
            }
            PolicyOperation.CIPHERTEXT_SYNC -> when {
                policy.sync != SyncPolicy.CIPHERTEXT_OPT_IN ->
                    "Ciphertext sync is disabled for this item."
                !scope.ciphertextVerified || !scope.ciphertextOptIn ->
                    "Verify and opt in to encrypted sync before syncing."
                !scope.capabilityVerified ->
                    "Sync capability could not be verified."
                else -> null
            }
            PolicyOperation.CIPHERTEXT_BACKUP -> when {
                !scope.ciphertextVerified || !scope.ciphertextOptIn ->
                    "Verify and opt in to encrypted backups before backing up."
                !scope.capabilityVerified ->
                    "Backup capability could not be verified."
                else -> null
            }
            PolicyOperation.FILE_EXPORT -> when {
                policy.egress == EgressPolicy.APPROVED_CLOUD -> null
                scope.ciphertextVerified && scope.ciphertextOptIn -> null
                else -> "Verify and opt in to encrypted export before exporting this item."
            }
            PolicyOperation.CLIPBOARD -> null
            PolicyOperation.SHARE,
            PolicyOperation.EXTERNAL_NAVIGATION -> when {
                policy.storage != StorageTier.NORMAL ->
                    "Vault items cannot be shared or opened externally."
                policy.egress != EgressPolicy.APPROVED_CLOUD ->
                    "External sharing requires an approved cloud egress policy."
                else -> null
            }
            else -> "Operation is not permitted for this record."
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
