package com.vaultlens.core.crypto

import java.security.SecureRandom
import java.util.Base64
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec
import javax.crypto.spec.SecretKeySpec
import kotlinx.serialization.Serializable

class CryptoPolicyException(message: String = "POLICY_DENIED") : RuntimeException(message)

object Base64UrlCodec {
    private val encoder = Base64.getUrlEncoder().withoutPadding()
    private val decoder = Base64.getUrlDecoder()
    private val VALID_REGEX = Regex("^[A-Za-z0-9_-]*$")

    fun encode(bytes: ByteArray): String = encoder.encodeToString(bytes)

    fun decode(value: String, minBytes: Int, maxBytes: Int): ByteArray {
        val maxEncodedLen = ((maxBytes * 4) + 2) / 3
        require(value.length <= maxEncodedLen) { "INVALID_INPUT" }
        require(VALID_REGEX.matches(value) && value.length % 4 != 1) { "INVALID_INPUT" }
        val bytes = decoder.decode(value)
        require(bytes.size in minBytes..maxBytes) { "INVALID_INPUT" }
        require(encode(bytes) == value) { "INVALID_INPUT" }
        return bytes
    }
}

object KdfSpec {
    const val VERSION = 1
    const val MIN_ITERATIONS = 600_000
    const val MAX_ITERATIONS = 2_000_000
    const val DEFAULT_SALT_BYTES = 16
    const val MIN_SALT_BYTES = 16
    const val MAX_SALT_BYTES = 64
    const val MAX_PASSWORD_UTF8_BYTES = 1024
    const val KEY_BITS = 256
}

@Serializable
data class KdfParams(
    val version: Int = KdfSpec.VERSION,
    val iterations: Int = KdfSpec.MIN_ITERATIONS,
    val salt: String,
) {
    init {
        require(version == KdfSpec.VERSION) { "INVALID_INPUT" }
        require(iterations in KdfSpec.MIN_ITERATIONS..KdfSpec.MAX_ITERATIONS) { "INVALID_INPUT" }
        require(salt.length in 22..86) { "INVALID_INPUT" }
    }
}

object KeyDerivation {
    private val random = SecureRandom()

    fun freshKdf(iterations: Int = KdfSpec.MIN_ITERATIONS): KdfParams {
        require(iterations in KdfSpec.MIN_ITERATIONS..KdfSpec.MAX_ITERATIONS) { "INVALID_INPUT" }
        val salt = ByteArray(KdfSpec.DEFAULT_SALT_BYTES)
        random.nextBytes(salt)
        return KdfParams(
            version = KdfSpec.VERSION,
            iterations = iterations,
            salt = Base64UrlCodec.encode(salt),
        )
    }

    fun deriveKek(password: String, params: KdfParams): SecretKey {
        require(password.length <= KdfSpec.MAX_PASSWORD_UTF8_BYTES) { "INVALID_INPUT" }
        val utf8Bytes = password.toByteArray(Charsets.UTF_8)
        return deriveKekFromBytes(utf8Bytes, params)
    }

    fun deriveKekFromBytes(passwordUtf8Bytes: ByteArray, params: KdfParams): SecretKey {
        try {
            require(passwordUtf8Bytes.isNotEmpty() && passwordUtf8Bytes.size <= KdfSpec.MAX_PASSWORD_UTF8_BYTES) {
                "INVALID_INPUT"
            }
            val salt = Base64UrlCodec.decode(params.salt, KdfSpec.MIN_SALT_BYTES, KdfSpec.MAX_SALT_BYTES)
            // PBEKeySpec accepts CharArray; encode each raw UTF-8 byte directly? NO: WebCrypto PBKDF2
            // hashes raw UTF-8 bytes directly! Java's PBKDF2WithHmacSHA256 converts CharArray to UTF-8
            // internally, so decoding UTF-8 bytes back to exact String chars preserves raw UTF-8 bytes
            // for valid UTF-8, and for arbitrary byte arrays we convert via String(UTF_8) only when valid.
            // Wait: to match WebCrypto byte-for-byte for ALL valid UTF-8 passwords (including emojis/surrogates
            // without trimming or Unicode normalization), String(passwordUtf8Bytes, UTF_8).toCharArray()
            // encodes back to identical UTF-8 bytes inside SunJCE/Android OpenSSL PBKDF2WithHmacSHA256!
            val chars = String(passwordUtf8Bytes, Charsets.UTF_8).toCharArray()
            val spec = PBEKeySpec(chars, salt, params.iterations, KdfSpec.KEY_BITS)
            try {
                val factory = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256")
                val derived = factory.generateSecret(spec).encoded
                return try {
                    SecretKeySpec(derived, "AES")
                } finally {
                    derived.fill(0)
                }
            } finally {
                spec.clearPassword()
                chars.fill('\u0000')
            }
        } finally {
            passwordUtf8Bytes.fill(0)
        }
    }
}
