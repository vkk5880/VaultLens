package com.vaultlens.core.crypto

import com.vaultlens.core.contracts.requireUuid
import kotlinx.serialization.Serializable
import java.security.SecureRandom
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

@Serializable
data class SealedBox(
    val iv: String,
    val ciphertext: String,
) {
    init {
        require(iv.length == 16) { "INVALID_INPUT" }
        require(ciphertext.length <= 128) { "INVALID_INPUT" }
    }
}

@Serializable
data class KeyEnvelope(
    val version: Int = 1,
    val namespace: String,
    val keyId: String,
    val kdf: KdfParams,
    val wrapped: SealedBox,
    val canary: SealedBox,
) {
    init {
        require(version == 1) { "INVALID_INPUT" }
        requireUuid(namespace, "namespace")
        requireUuid(keyId, "keyId")
    }
}

class VaultDek internal constructor(
    val key: SecretKey,
    val canEncrypt: Boolean,
)

object KeyEnvelopeService {
    private const val GCM_TAG_BITS = 128
    private const val GCM_TAG_BYTES = 16
    private const val IV_BYTES = 12
    private const val DEK_BYTES = 32
    private val CANARY_BYTES = "VaultLens:key-canary:v1".toByteArray(Charsets.UTF_8)
    private val random = SecureRandom()

    fun createKeyEnvelope(password: String, namespace: String): KeyEnvelope {
        requireUuid(namespace, "namespace")
        val keyId = UUID.randomUUID().toString()
        val kdf = KeyDerivation.freshKdf()
        val rawDek = ByteArray(DEK_BYTES)
        random.nextBytes(rawDek)
        var kek: SecretKey? = null
        return try {
            kek = KeyDerivation.deriveKek(password, kdf)
            val dek = SecretKeySpec(rawDek, "AES")
            val wrapped = sealBox(kek, rawDek, wrapAad(1, namespace, keyId, kdf))
            val canary = sealBox(dek, CANARY_BYTES, canaryAad(1, namespace, keyId))
            KeyEnvelope(
                version = 1,
                namespace = namespace,
                keyId = keyId,
                kdf = kdf,
                wrapped = wrapped,
                canary = canary,
            )
        } finally {
            rawDek.fill(0)
            kek?.let { runCatching { it.destroy() } }
        }
    }

    fun unlockKeyEnvelope(
        password: String,
        envelope: KeyEnvelope,
        namespace: String,
        keyId: String,
    ): VaultDek = unlockInternal(password, envelope, namespace, keyId, canEncrypt = true)

    fun unlockReadOnlyKey(
        password: String,
        envelope: KeyEnvelope,
        namespace: String,
        keyId: String,
    ): VaultDek = unlockInternal(password, envelope, namespace, keyId, canEncrypt = false)

    fun rewrapKeyEnvelope(
        oldPassword: String,
        newPassword: String,
        envelope: KeyEnvelope,
    ): KeyEnvelope {
        val rawDek = extractVerifiedRawDek(oldPassword, envelope, envelope.namespace, envelope.keyId)
        var nextKek: SecretKey? = null
        var verifyDek: VaultDek? = null
        return try {
            val nextKdf = KeyDerivation.freshKdf(envelope.kdf.iterations)
            nextKek = KeyDerivation.deriveKek(newPassword, nextKdf)
            val candidate = envelope.copy(
                kdf = nextKdf,
                wrapped = sealBox(nextKek, rawDek, wrapAad(envelope.version, envelope.namespace, envelope.keyId, nextKdf)),
            )
            // Verify candidate before returning
            verifyDek = unlockKeyEnvelope(newPassword, candidate, envelope.namespace, envelope.keyId)
            candidate
        } finally {
            rawDek.fill(0)
            nextKek?.let { runCatching { it.destroy() } }
            verifyDek?.let { runCatching { it.key.destroy() } }
        }
    }

    /**
     * Verifies [rawDek] (e.g., unsealed from hardware-backed AndroidKeyStore) against
     * [envelope]'s canary and (namespace, keyId) binding before creating a [VaultDek].
     * Always zeroizes [rawDek] before returning or throwing.
     */
    fun verifyCanaryAndCreateDek(
        rawDek: ByteArray,
        envelope: KeyEnvelope,
        namespace: String,
        keyId: String,
        canEncrypt: Boolean = true,
    ): VaultDek {
        return try {
            if (envelope.version != 1 || envelope.namespace != namespace || envelope.keyId != keyId || rawDek.size != DEK_BYTES) {
                throw CryptoPolicyException("POLICY_DENIED")
            }
            Base64UrlCodec.decode(envelope.canary.iv, IV_BYTES, IV_BYTES)
            Base64UrlCodec.decode(
                envelope.canary.ciphertext,
                CANARY_BYTES.size + GCM_TAG_BYTES,
                CANARY_BYTES.size + GCM_TAG_BYTES,
            )
            val dek = SecretKeySpec(rawDek, "AES")
            val check = openBox(
                key = dek,
                box = envelope.canary,
                aad = canaryAad(envelope.version, envelope.namespace, envelope.keyId),
                expectedPlaintextSize = CANARY_BYTES.size,
            )
            try {
                if (!check.contentEquals(CANARY_BYTES)) {
                    throw CryptoPolicyException("POLICY_DENIED")
                }
            } finally {
                check.fill(0)
            }
            VaultDek(dek, canEncrypt = canEncrypt)
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        } finally {
            rawDek.fill(0)
        }
    }

    private fun unlockInternal(
        password: String,
        envelope: KeyEnvelope,
        namespace: String,
        keyId: String,
        canEncrypt: Boolean,
    ): VaultDek {
        val rawDek = try {
            extractVerifiedRawDek(password, envelope, namespace, keyId)
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        return try {
            VaultDek(SecretKeySpec(rawDek, "AES"), canEncrypt = canEncrypt)
        } finally {
            rawDek.fill(0)
        }
    }

    private fun extractVerifiedRawDek(
        password: String,
        envelope: KeyEnvelope,
        namespace: String,
        keyId: String,
    ): ByteArray {
        if (envelope.version != 1 || envelope.namespace != namespace || envelope.keyId != keyId) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        // Validate Base64URL lengths & canonical encoding BEFORE spending PBKDF2 CPU work
        try {
            Base64UrlCodec.decode(envelope.wrapped.iv, IV_BYTES, IV_BYTES)
            Base64UrlCodec.decode(envelope.wrapped.ciphertext, DEK_BYTES + GCM_TAG_BYTES, DEK_BYTES + GCM_TAG_BYTES)
            Base64UrlCodec.decode(envelope.canary.iv, IV_BYTES, IV_BYTES)
            Base64UrlCodec.decode(
                envelope.canary.ciphertext,
                CANARY_BYTES.size + GCM_TAG_BYTES,
                CANARY_BYTES.size + GCM_TAG_BYTES,
            )
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        }

        val kek = try {
            KeyDerivation.deriveKek(password, envelope.kdf)
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        }

        val rawDek = try {
            openBox(
                key = kek,
                box = envelope.wrapped,
                aad = wrapAad(envelope.version, envelope.namespace, envelope.keyId, envelope.kdf),
                expectedPlaintextSize = DEK_BYTES,
            )
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        } finally {
            runCatching { kek.destroy() }
        }

        return try {
            val dek = SecretKeySpec(rawDek, "AES")
            val check = openBox(
                key = dek,
                box = envelope.canary,
                aad = canaryAad(envelope.version, envelope.namespace, envelope.keyId),
                expectedPlaintextSize = CANARY_BYTES.size,
            )
            try {
                if (!check.contentEquals(CANARY_BYTES)) {
                    throw CryptoPolicyException("POLICY_DENIED")
                }
            } finally {
                check.fill(0)
            }
            rawDek
        } catch (e: Exception) {
            rawDek.fill(0)
            throw CryptoPolicyException("POLICY_DENIED")
        }
    }

    private fun wrapAad(version: Int, namespace: String, keyId: String, kdf: KdfParams): ByteArray =
        """[$version,"wrap",${jsonQuote(namespace)},${jsonQuote(keyId)},${kdf.version},${kdf.iterations},${jsonQuote(kdf.salt)}]"""
            .toByteArray(Charsets.UTF_8)

    private fun canaryAad(version: Int, namespace: String, keyId: String): ByteArray =
        """[$version,"canary",${jsonQuote(namespace)},${jsonQuote(keyId)}]"""
            .toByteArray(Charsets.UTF_8)

    private fun jsonQuote(value: String): String = "\"$value\""

    private fun sealBox(key: SecretKey, plaintext: ByteArray, aad: ByteArray): SealedBox {
        val iv = ByteArray(IV_BYTES)
        random.nextBytes(iv)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
        cipher.updateAAD(aad)
        val encrypted = cipher.doFinal(plaintext)
        return SealedBox(
            iv = Base64UrlCodec.encode(iv),
            ciphertext = Base64UrlCodec.encode(encrypted),
        )
    }

    private fun openBox(key: SecretKey, box: SealedBox, aad: ByteArray, expectedPlaintextSize: Int): ByteArray {
        val iv = Base64UrlCodec.decode(box.iv, IV_BYTES, IV_BYTES)
        val ciphertext = Base64UrlCodec.decode(
            box.ciphertext,
            expectedPlaintextSize + GCM_TAG_BYTES,
            expectedPlaintextSize + GCM_TAG_BYTES,
        )
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
        cipher.updateAAD(aad)
        return cipher.doFinal(ciphertext)
    }
}
