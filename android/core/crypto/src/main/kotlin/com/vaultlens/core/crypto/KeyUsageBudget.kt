package com.vaultlens.core.crypto

interface KeyUsageBudget {
    /**
     * Atomically reserves 1 AES-GCM encryption invocation for (namespace, keyId)
     * BEFORE Cipher.doFinal runs. Must fail closed with CryptoPolicyException("QUOTA")
     * once usedCount reaches KEY_INVOCATION_CAP (2^24 = 16,777,216).
     */
    suspend fun reserve(
        profileId: String,
        namespace: String,
        keyId: String,
        policyEpoch: Long,
        isCancelled: () -> Boolean,
    ): Long

    companion object {
        const val KEY_INVOCATION_CAP: Long = 16_777_216L
    }
}
