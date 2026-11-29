package com.vaultlens.core.sync

import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.crypto.Base64UrlCodec
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.KdfSpec
import com.vaultlens.core.crypto.KeyEnvelope
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.VaultDek
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import java.security.MessageDigest

@Serializable
data class RecoveryTransferPayload(
    val version: Int = 1,
    val tier: StorageTier,
    val envelope: KeyEnvelope,
    val sha256Hex: String,
    val deviceLabel: String = "",
)

/**
 * Exports/imports authenticated KeyEnvelope payloads (JSON, compact QR URI, or raw Web KeyEnvelope JSON)
 * between Web and Android. Imported recovery keys unlock STRICTLY READ-ONLY (`canEncrypt = false`)
 * by default until explicit primary-writer enrollment passes.
 */
object RecoveryTransferCodec {
    const val URI_PREFIX = "vaultlens-recovery://v1/"
    const val MAX_TRANSFER_CHARS = 24_576
    private const val MAX_URI_DECODED_BYTES = 16_384
    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }

    fun exportTransferJson(
        tier: StorageTier,
        envelope: KeyEnvelope,
        deviceLabel: String = "",
    ): String {
        val cleanLabel = deviceLabel.trim().take(64)
        val checksum = computePayloadDigest(1, tier, envelope, cleanLabel)
        return json.encodeToString(
            RecoveryTransferPayload(
                version = 1,
                tier = tier,
                envelope = envelope,
                sha256Hex = checksum,
                deviceLabel = cleanLabel,
            )
        )
    }

    fun exportQrUri(
        tier: StorageTier,
        envelope: KeyEnvelope,
        deviceLabel: String = "",
    ): String {
        val payloadJson = exportTransferJson(tier, envelope, deviceLabel)
        return URI_PREFIX + Base64UrlCodec.encode(payloadJson.toByteArray(Charsets.UTF_8))
    }

    /**
     * Re-wraps [sourceEnvelope]'s verified 256-bit DEK under [recoveryPassphrase] (without
     * trimming or Unicode-normalizing the passphrase so PBKDF2 matches WebCrypto byte-for-byte)
     * and emits an authenticated [RecoveryTransferPayload] JSON string.
     */
    fun exportWithPassphrase(
        tier: StorageTier,
        sourceEnvelope: KeyEnvelope,
        sourcePasswordOrSecret: String,
        recoveryPassphrase: String,
        deviceLabel: String = "",
    ): String {
        val passphraseUtf8Len = recoveryPassphrase.toByteArray(Charsets.UTF_8).size
        if (passphraseUtf8Len !in 1..KdfSpec.MAX_PASSWORD_UTF8_BYTES) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
        val rewrapped = try {
            KeyEnvelopeService.rewrapKeyEnvelope(
                oldPassword = sourcePasswordOrSecret,
                newPassword = recoveryPassphrase,
                envelope = sourceEnvelope,
            )
        } catch (e: CryptoPolicyException) {
            throw e
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        return exportTransferJson(
            tier = tier,
            envelope = rewrapped,
            deviceLabel = deviceLabel,
        )
    }

    fun parseTransfer(rawInput: String): RecoveryTransferPayload {
        val trimmed = rawInput.trim()
        if (trimmed.isEmpty() || trimmed.length > MAX_TRANSFER_CHARS) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
        val jsonStr = if (trimmed.startsWith(URI_PREFIX)) {
            val encoded = trimmed.removePrefix(URI_PREFIX).trim()
            try {
                Base64UrlCodec.decode(encoded, 1, MAX_URI_DECODED_BYTES).toString(Charsets.UTF_8)
            } catch (_: Exception) {
                throw CryptoPolicyException("INVALID_INPUT")
            }
        } else {
            trimmed
        }
        val parsed = runCatching {
            json.decodeFromString(RecoveryTransferPayload.serializer(), jsonStr)
        }.getOrElse { throw CryptoPolicyException("INVALID_INPUT") }

        val expectedHash = computePayloadDigest(parsed.version, parsed.tier, parsed.envelope, parsed.deviceLabel)
        if (parsed.version != 1 || parsed.sha256Hex != expectedHash) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        return parsed
    }

    /**
     * Parses either a signed [RecoveryTransferPayload] (JSON or `vaultlens-recovery://v1/` URI)
     * OR a raw cross-platform Web `KeyEnvelope` v1 JSON object.
     *
     * Never downgrades integrity verification: if the input has `RecoveryTransferPayload` fields
     * (`envelope`, `sha256Hex`, or `tier`), it MUST pass full SHA-256 checksum validation.
     */
    fun parseTransferOrRawEnvelope(
        rawInput: String,
        defaultTier: StorageTier = StorageTier.NORMAL,
    ): RecoveryTransferPayload {
        val trimmed = rawInput.trim()
        if (trimmed.isEmpty() || trimmed.length > MAX_TRANSFER_CHARS) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
        if (trimmed.startsWith(URI_PREFIX)) {
            return parseTransfer(trimmed)
        }
        val element = runCatching { json.parseToJsonElement(trimmed) }
            .getOrElse { throw CryptoPolicyException("INVALID_INPUT") }
        val obj = element as? JsonObject ?: throw CryptoPolicyException("INVALID_INPUT")

        if ("envelope" in obj || "sha256Hex" in obj || "tier" in obj) {
            return parseTransfer(trimmed)
        }

        val rawEnvelope = runCatching {
            json.decodeFromString(KeyEnvelope.serializer(), trimmed)
        }.getOrElse { throw CryptoPolicyException("INVALID_INPUT") }

        val checksum = computePayloadDigest(1, defaultTier, rawEnvelope, "")
        return RecoveryTransferPayload(
            version = 1,
            tier = defaultTier,
            envelope = rawEnvelope,
            sha256Hex = checksum,
            deviceLabel = "",
        )
    }

    private fun computePayloadDigest(
        version: Int,
        tier: StorageTier,
        envelope: KeyEnvelope,
        deviceLabel: String,
    ): String {
        val canonical = "$version|${tier.name}|${json.encodeToString(envelope)}|$deviceLabel"
        return sha256Hex(canonical.toByteArray(Charsets.UTF_8))
    }

    fun importReadOnly(
        rawInput: String,
        passphraseOrSecret: String,
        expectedNamespace: String,
        expectedKeyId: String,
    ): VaultDek {
        val payload = parseTransferOrRawEnvelope(rawInput)
        if (!KeyProvisioning.verifyRecoveryIdentity(payload.envelope, expectedNamespace, expectedKeyId)) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        return KeyEnvelopeService.unlockReadOnlyKey(
            password = passphraseOrSecret,
            envelope = payload.envelope,
            namespace = expectedNamespace,
            keyId = expectedKeyId,
        )
    }

    private fun sha256Hex(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
}
