package com.vaultlens.core.sync

import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.crypto.KeyEnvelope

data class KeyDescriptor(
    val namespace: String,
    val keyId: String,
    val writerDeviceId: String?,
    val tier: StorageTier = StorageTier.NORMAL,
    val version: Int = 1,
)

enum class ProvisioningDecision {
    CREATE,
    SAME_KEY,
    RECOVERY_REQUIRED,
    NAMESPACE_MISMATCH,
}

sealed class NormalProvisioningOutcome {
    data class Ready(
        val key: UnlockedNormalKey,
        val decision: ProvisioningDecision,
    ) : NormalProvisioningOutcome()

    data class RecoveryRequired(val remote: KeyDescriptor) : NormalProvisioningOutcome()
    data class NamespaceMismatch(
        val localNamespace: String,
        val remoteNamespace: String,
    ) : NormalProvisioningOutcome()
}

/**
 * Mirrors Web `/src/core/sync/key-provisioning.ts`:
 * never overwrites an existing remote keyId or merges mismatched namespaces or storage tiers.
 */
object KeyProvisioning {
    fun decideProvisioning(
        candidate: KeyDescriptor?,
        remote: KeyDescriptor?,
    ): ProvisioningDecision {
        if (remote == null) {
            return ProvisioningDecision.CREATE
        }
        if (remote.version != 1) {
            return ProvisioningDecision.NAMESPACE_MISMATCH
        }
        if (candidate == null) {
            return ProvisioningDecision.RECOVERY_REQUIRED
        }
        if (candidate.version != 1 || candidate.tier != remote.tier || candidate.namespace != remote.namespace) {
            return ProvisioningDecision.NAMESPACE_MISMATCH
        }
        return if (candidate.keyId == remote.keyId) {
            ProvisioningDecision.SAME_KEY
        } else {
            ProvisioningDecision.RECOVERY_REQUIRED
        }
    }

    fun verifyRecoveryIdentity(
        envelope: KeyEnvelope,
        expectedNamespace: String,
        expectedKeyId: String,
    ): Boolean =
        expectedNamespace.isNotBlank() &&
            expectedKeyId.isNotBlank() &&
            envelope.version == 1 &&
            envelope.namespace == expectedNamespace &&
            envelope.keyId == expectedKeyId

    fun verifyPayloadIdentity(
        payload: RecoveryTransferPayload,
        expectedTier: StorageTier,
        expectedNamespace: String? = null,
        expectedKeyId: String? = null,
    ): Boolean {
        if (payload.version != 1 || payload.tier != expectedTier) {
            return false
        }
        val ns = expectedNamespace?.takeIf { it.isNotBlank() } ?: payload.envelope.namespace
        val kid = expectedKeyId?.takeIf { it.isNotBlank() } ?: payload.envelope.keyId
        return verifyRecoveryIdentity(payload.envelope, ns, kid)
    }

    /**
     * Coordinates deterministic local + remote Normal sync key provisioning for [uid]:
     * - Reuses existing local key when `remote == null` or `SAME_KEY`.
     * - Creates and persists a fresh local key ONLY when `remote == null` and no local key exists.
     * - Demands recovery (`RecoveryRequired`) when `remote != null` and local key is missing,
     *   inaccessible, or has a different `keyId`.
     * - Fails closed (`NamespaceMismatch`) if local and remote namespaces or tiers diverge.
     */
    suspend fun ensureNormalKeyProvisioned(
        keyStore: NormalKeyStore,
        uid: String,
        profileId: String = NormalKeyStore.DEFAULT_PROFILE_ID,
        namespace: String = NormalKeyStore.DEFAULT_NAMESPACE,
        remote: KeyDescriptor? = null,
        writerDeviceId: String? = null,
    ): NormalProvisioningOutcome {
        val localUnlocked = keyStore.loadUnlockedNormalKey(uid = uid, profileId = profileId)
        val localDescriptor = localUnlocked?.let {
            KeyDescriptor(
                namespace = it.namespace,
                keyId = it.keyId,
                writerDeviceId = writerDeviceId,
                tier = StorageTier.NORMAL,
            )
        }
        return when (val decision = decideProvisioning(localDescriptor, remote)) {
            ProvisioningDecision.CREATE -> {
                val provisioned = localUnlocked ?: keyStore.getOrCreateNormalKey(
                    uid = uid,
                    profileId = profileId,
                    namespace = namespace,
                )
                NormalProvisioningOutcome.Ready(key = provisioned, decision = decision)
            }
            ProvisioningDecision.SAME_KEY -> {
                if (localUnlocked != null) {
                    NormalProvisioningOutcome.Ready(key = localUnlocked, decision = decision)
                } else {
                    NormalProvisioningOutcome.RecoveryRequired(requireNotNull(remote))
                }
            }
            ProvisioningDecision.RECOVERY_REQUIRED -> {
                NormalProvisioningOutcome.RecoveryRequired(requireNotNull(remote))
            }
            ProvisioningDecision.NAMESPACE_MISMATCH -> {
                NormalProvisioningOutcome.NamespaceMismatch(
                    localNamespace = localDescriptor?.namespace ?: namespace,
                    remoteNamespace = remote?.namespace.orEmpty(),
                )
            }
        }
    }
}
