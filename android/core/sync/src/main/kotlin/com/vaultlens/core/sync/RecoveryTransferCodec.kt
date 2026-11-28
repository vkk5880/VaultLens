package com.vaultlens.core.sync

import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.crypto.Base64UrlCodec
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.KeyEnvelope
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.VaultDek
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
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
 * Exports/imports authenticated KeyEnvelope payloads (JSON or compact QR URI)
 * between Web and Android. Imported recovery keys unlock STRICTLY READ-ONLY (`canEncrypt = false`)
 * by default until explicit primary-writer enrollment passes.
 */
object RecoveryTransferCodec {
    private const val URI_PREFIX = "vaultlens-recovery://v1/"
    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }

    fun exportTransferJson(
        tier: StorageTier,
        envelope: KeyEnvelope,
        deviceLabel: String = "",
    ): String {
        val cleanLabel = deviceLabel.take(64)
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

    fun parseTransfer(rawInput: String): RecoveryTransferPayload {
        val jsonStr = if (rawInput.startsWith(URI_PREFIX)) {
            val encoded = rawInput.removePrefix(URI_PREFIX)
            Base64UrlCodec.decode(encoded, 1, 16_384).toString(Charsets.UTF_8)
        } else {
            rawInput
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
        val payload = parseTransfer(rawInput)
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
