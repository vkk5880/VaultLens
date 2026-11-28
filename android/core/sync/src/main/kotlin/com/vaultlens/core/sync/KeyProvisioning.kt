package com.vaultlens.core.sync

import com.vaultlens.core.crypto.KeyEnvelope

data class KeyDescriptor(
    val namespace: String,
    val keyId: String,
    val writerDeviceId: String?,
)

enum class ProvisioningDecision {
    CREATE,
    SAME_KEY,
    RECOVERY_REQUIRED,
    NAMESPACE_MISMATCH,
}

/**
 * Mirrors Web `/src/core/sync/key-provisioning.ts`:
 * never overwrites an existing remote keyId or merges mismatched namespaces.
 */
object KeyProvisioning {
    fun decideProvisioning(
        candidate: KeyDescriptor?,
        remote: KeyDescriptor?,
    ): ProvisioningDecision {
        if (remote == null) {
            return ProvisioningDecision.CREATE
        }
        if (candidate == null) {
            return ProvisioningDecision.RECOVERY_REQUIRED
        }
        if (candidate.namespace != remote.namespace) {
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
        envelope.version == 1 &&
            envelope.namespace == expectedNamespace &&
            envelope.keyId == expectedKeyId
}
