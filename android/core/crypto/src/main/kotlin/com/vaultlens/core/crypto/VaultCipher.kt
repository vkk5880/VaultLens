package com.vaultlens.core.crypto

import com.vaultlens.core.contracts.StorageTier
import kotlinx.serialization.Serializable
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

@Serializable
data class CiphertextEnvelope(
    val identity: EnvelopeIdentity,
    val iv: String,
    val ciphertext: String,
) {
    init {
        require(iv.length == 16) { "INVALID_INPUT" }
        require(ciphertext.length in 22..MAX_CIPHERTEXT_B64_CHARS) { "INVALID_INPUT" }
    }

    companion object {
        const val MAX_ENVELOPE_BYTES = 512 * 1024
        const val MAX_CIPHERTEXT_B64_CHARS = ((MAX_ENVELOPE_BYTES + 16) * 4 + 2) / 3
    }
}

data class EncryptionContext(
    val profileId: String,
    val policyEpoch: Long,
    val isCancelled: () -> Boolean,
)

class VaultCipher(
    private val keyUsageBudget: KeyUsageBudget,
) {
    private val random = SecureRandom()

    suspend fun seal(
        ctx: EncryptionContext,
        dek: VaultDek,
        expected: EnvelopeIdentity,
        plaintext: ByteArray,
    ): CiphertextEnvelope {
        if (!dek.canEncrypt || expected.tier != StorageTier.VAULT || plaintext.size > CiphertextEnvelope.MAX_ENVELOPE_BYTES || ctx.isCancelled()) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        val dataCopy = plaintext.copyOf()
        try {
            keyUsageBudget.reserve(
                profileId = ctx.profileId,
                namespace = expected.namespace,
                keyId = expected.keyId,
                policyEpoch = ctx.policyEpoch,
                isCancelled = ctx.isCancelled,
            )
            if (ctx.isCancelled()) {
                throw CryptoPolicyException("STALE_OPERATION")
            }
            val iv = ByteArray(IV_BYTES)
            random.nextBytes(iv)
            val encrypted = try {
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.ENCRYPT_MODE, dek.key, GCMParameterSpec(GCM_TAG_BITS, iv))
                cipher.updateAAD(EnvelopeAad.authenticatedData(expected))
                cipher.doFinal(dataCopy)
            } catch (_: Exception) {
                iv.fill(0)
                throw CryptoPolicyException(if (ctx.isCancelled()) "STALE_OPERATION" else "POLICY_DENIED")
            }
            if (ctx.isCancelled()) {
                iv.fill(0)
                encrypted.fill(0)
                throw CryptoPolicyException("STALE_OPERATION")
            }
            return CiphertextEnvelope(
                identity = expected,
                iv = Base64UrlCodec.encode(iv),
                ciphertext = Base64UrlCodec.encode(encrypted),
            )
        } finally {
            dataCopy.fill(0)
        }
    }

    companion object {
        private const val IV_BYTES = 12
        private const val GCM_TAG_BITS = 128

        fun openEnvelope(
            dek: VaultDek,
            expected: EnvelopeIdentity,
            envelope: CiphertextEnvelope,
            isCancelled: () -> Boolean,
        ): ByteArray {
            if (isCancelled()) {
                throw CryptoPolicyException("POLICY_DENIED")
            }
            // Enforce MAX_ENVELOPE_BYTES before allocating decode buffers
            if (envelope.ciphertext.length > CiphertextEnvelope.MAX_CIPHERTEXT_B64_CHARS) {
                throw CryptoPolicyException("POLICY_DENIED")
            }
            val expectedAad = EnvelopeAad.authenticatedData(expected)
            val claimedAad = EnvelopeAad.authenticatedData(envelope.identity)
            if (!expectedAad.contentEquals(claimedAad)) {
                throw CryptoPolicyException("POLICY_DENIED")
            }
            var iv: ByteArray? = null
            var ciphertext: ByteArray? = null
            return try {
                val decodedIv = Base64UrlCodec.decode(envelope.iv, IV_BYTES, IV_BYTES).also { iv = it }
                val decodedCiphertext = Base64UrlCodec.decode(
                    envelope.ciphertext,
                    16,
                    CiphertextEnvelope.MAX_ENVELOPE_BYTES + 16,
                ).also { ciphertext = it }
                val cipher = Cipher.getInstance("AES/GCM/NoPadding")
                cipher.init(Cipher.DECRYPT_MODE, dek.key, GCMParameterSpec(GCM_TAG_BITS, decodedIv))
                cipher.updateAAD(expectedAad)
                val result = cipher.doFinal(decodedCiphertext)
                if (isCancelled()) {
                    result.fill(0)
                    throw CryptoPolicyException("POLICY_DENIED")
                }
                result
            } catch (_: Exception) {
                throw CryptoPolicyException("POLICY_DENIED")
            } finally {
                iv?.fill(0)
                ciphertext?.fill(0)
            }
        }
    }
}
