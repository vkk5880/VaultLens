package com.vaultlens.core.sync

import com.vaultlens.core.crypto.Base64UrlCodec
import com.vaultlens.core.crypto.KeyEnvelope
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.VaultDek
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.security.SecureRandom

data class GeneratedNormalKeyBundle(
    val envelope: KeyEnvelope,
    val recoverySecret: String,
    val writableDek: VaultDek,
)

/**
 * Generates and stores an independent 256-bit random Normal sync DEK wrapped in a KeyEnvelope
 * using an explicit 32-byte unpadded Base64URL user-held recovery secret.
 * NEVER derived from Firebase UID, Google ID token, or Vault password.
 */
class NormalKeyStore(
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
) {
    private val random = SecureRandom()
    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }

    suspend fun createAndStoreLocalNormalKey(
        profileId: String,
        uid: String,
        namespace: String,
    ): GeneratedNormalKeyBundle {
        val secretBytes = ByteArray(32)
        random.nextBytes(secretBytes)
        val recoverySecret = Base64UrlCodec.encode(secretBytes)
        secretBytes.fill(0)

        val envelope = KeyEnvelopeService.createKeyEnvelope(recoverySecret, namespace)
        val dek = KeyEnvelopeService.unlockKeyEnvelope(recoverySecret, envelope, namespace, envelope.keyId)
        writerLock.withProfileTransaction(db, profileId) {
            db.settingDao().upsert(
                SettingEntity(
                    key = envelopeStorageKey(profileId, uid),
                    valueType = "string",
                    stringValue = json.encodeToString(envelope),
                )
            )
        }
        return GeneratedNormalKeyBundle(
            envelope = envelope,
            recoverySecret = recoverySecret,
            writableDek = dek,
        )
    }

    suspend fun loadLocalEnvelope(profileId: String, uid: String): KeyEnvelope? {
        val raw = db.settingDao().get(envelopeStorageKey(profileId, uid))?.stringValue ?: return null
        return json.decodeFromString(KeyEnvelope.serializer(), raw)
    }

    companion object {
        fun envelopeStorageKey(profileId: String, uid: String): String =
            "sync:normal_envelope:$profileId:$uid"
    }
}
