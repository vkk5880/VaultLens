package com.vaultlens.core.sync

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.requireUuid
import com.vaultlens.core.crypto.Base64UrlCodec
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.KdfSpec
import com.vaultlens.core.crypto.KeyEnvelope
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.VaultDek
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.security.KeyStore
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.Mac
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

data class GeneratedNormalKeyBundle(
    val envelope: KeyEnvelope,
    val recoverySecret: String,
    val writableDek: VaultDek,
)

data class UnlockedNormalKey(
    val profileId: String,
    val uid: String,
    val namespace: String,
    val keyId: String,
    val envelope: KeyEnvelope,
    val dek: VaultDek,
    val backend: String,
) {
    val canEncrypt: Boolean get() = dek.canEncrypt
}

@Serializable
data class DeviceWrappedNormalKeyRecord(
    val version: Int = 1,
    val backend: String,
    val namespace: String,
    val keyId: String,
    val canEncrypt: Boolean,
    val iv: String,
    val ciphertext: String,
)

data class SealedDeviceSecret(
    val backend: String,
    val iv: String,
    val ciphertext: String,
)

interface LocalDeviceKeyWrapper {
    suspend fun sealSecret(
        secretBytes: ByteArray,
        aad: ByteArray,
        profileId: String,
        uid: String,
    ): SealedDeviceSecret

    suspend fun openSecret(
        sealed: SealedDeviceSecret,
        aad: ByteArray,
        profileId: String,
        uid: String,
    ): ByteArray
}

/**
 * Hardware-backed `AndroidKeyStore` AES-256-GCM device wrapper on physical Android devices,
 * with automatic authenticated AES-256-GCM + HMAC-SHA256 per-UID derived wrapping fallback
 * stored in Room `SettingDao` for JVM/Robolectric/backup environments.
 */
class DefaultLocalDeviceKeyWrapper(
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
) : LocalDeviceKeyWrapper {

    private val random = SecureRandom()
    private val fallbackSeedMutex = Mutex()

    override suspend fun sealSecret(
        secretBytes: ByteArray,
        aad: ByteArray,
        profileId: String,
        uid: String,
    ): SealedDeviceSecret = withContext(Dispatchers.IO) {
        sealWithAndroidKeystoreOrNull(secretBytes, aad)
            ?: sealWithRoomFallback(secretBytes, aad, profileId, uid)
    }

    override suspend fun openSecret(
        sealed: SealedDeviceSecret,
        aad: ByteArray,
        profileId: String,
        uid: String,
    ): ByteArray = withContext(Dispatchers.IO) {
        when (sealed.backend) {
            BACKEND_ANDROID_KEYSTORE -> openWithAndroidKeystore(sealed, aad)
            BACKEND_ROOM_FALLBACK -> openWithRoomFallback(sealed, aad, profileId, uid)
            else -> throw CryptoPolicyException("POLICY_DENIED")
        }
    }

    private fun sealWithAndroidKeystoreOrNull(
        secretBytes: ByteArray,
        aad: ByteArray,
    ): SealedDeviceSecret? = runCatching {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE_PROVIDER).apply { load(null) }
        val secretKey = (keyStore.getKey(KEYSTORE_ALIAS, null) as? SecretKey) ?: run {
            val keyGenerator = KeyGenerator.getInstance(
                KeyProperties.KEY_ALGORITHM_AES,
                ANDROID_KEYSTORE_PROVIDER,
            )
            val spec = KeyGenParameterSpec.Builder(
                KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
            keyGenerator.init(spec)
            keyGenerator.generateKey()
        }

        // AndroidKeyStore requires randomized hardware-generated IV on ENCRYPT_MODE
        val encCipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
        encCipher.init(Cipher.ENCRYPT_MODE, secretKey)
        encCipher.updateAAD(aad)
        val ciphertext = encCipher.doFinal(secretBytes)
        val iv = encCipher.iv
        if (iv == null || iv.size != IV_BYTES) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        val candidate = SealedDeviceSecret(
            backend = BACKEND_ANDROID_KEYSTORE,
            iv = Base64UrlCodec.encode(iv),
            ciphertext = Base64UrlCodec.encode(ciphertext),
        )
        // Verify round-trip decrypt immediately so stubbed JVM providers cleanly fall back
        val check = openWithAndroidKeystore(candidate, aad)
        try {
            if (!check.contentEquals(secretBytes)) {
                throw CryptoPolicyException("POLICY_DENIED")
            }
        } finally {
            check.fill(0)
        }
        candidate
    }.getOrNull()

    private fun openWithAndroidKeystore(
        sealed: SealedDeviceSecret,
        aad: ByteArray,
    ): ByteArray {
        return try {
            val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE_PROVIDER).apply { load(null) }
            val secretKey = keyStore.getKey(KEYSTORE_ALIAS, null) as? SecretKey
                ?: throw CryptoPolicyException("POLICY_DENIED")
            val iv = Base64UrlCodec.decode(sealed.iv, IV_BYTES, IV_BYTES)
            val ct = Base64UrlCodec.decode(sealed.ciphertext, GCM_TAG_BYTES + 1, MAX_SEALED_SECRET_BYTES)
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.updateAAD(aad)
            cipher.doFinal(ct)
        } catch (e: CryptoPolicyException) {
            throw e
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
    }

    private suspend fun sealWithRoomFallback(
        secretBytes: ByteArray,
        aad: ByteArray,
        profileId: String,
        uid: String,
    ): SealedDeviceSecret {
        val derivedKey = deriveFallbackKey(profileId, uid)
        return try {
            val iv = ByteArray(IV_BYTES)
            random.nextBytes(iv)
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, derivedKey, GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.updateAAD(aad)
            val ciphertext = cipher.doFinal(secretBytes)
            SealedDeviceSecret(
                backend = BACKEND_ROOM_FALLBACK,
                iv = Base64UrlCodec.encode(iv),
                ciphertext = Base64UrlCodec.encode(ciphertext),
            )
        } finally {
            runCatching { derivedKey.destroy() }
        }
    }

    private suspend fun openWithRoomFallback(
        sealed: SealedDeviceSecret,
        aad: ByteArray,
        profileId: String,
        uid: String,
    ): ByteArray {
        val derivedKey = deriveFallbackKey(profileId, uid)
        return try {
            val iv = Base64UrlCodec.decode(sealed.iv, IV_BYTES, IV_BYTES)
            val ct = Base64UrlCodec.decode(sealed.ciphertext, GCM_TAG_BYTES + 1, MAX_SEALED_SECRET_BYTES)
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, derivedKey, GCMParameterSpec(GCM_TAG_BITS, iv))
            cipher.updateAAD(aad)
            cipher.doFinal(ct)
        } catch (e: CryptoPolicyException) {
            throw e
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        } finally {
            runCatching { derivedKey.destroy() }
        }
    }

    private suspend fun deriveFallbackKey(profileId: String, uid: String): SecretKey {
        val masterSeed = getOrCreateFallbackMasterSeed(profileId)
        return try {
            val mac = Mac.getInstance("HmacSHA256")
            mac.init(SecretKeySpec(masterSeed, "HmacSHA256"))
            val contextInfo = "VaultLens:normal-key-wrap-kek:v1:$profileId:$uid".toByteArray(Charsets.UTF_8)
            val derived = mac.doFinal(contextInfo)
            try {
                SecretKeySpec(derived, "AES")
            } finally {
                derived.fill(0)
            }
        } finally {
            masterSeed.fill(0)
        }
    }

    private suspend fun getOrCreateFallbackMasterSeed(profileId: String): ByteArray = fallbackSeedMutex.withLock {
        val existingRaw = db.settingDao().get(FALLBACK_MASTER_SEED_KEY)?.stringValue
        if (!existingRaw.isNullOrBlank()) {
            val decoded = runCatching { Base64UrlCodec.decode(existingRaw, 32, 32) }.getOrNull()
            if (decoded != null) return@withLock decoded
        }
        val freshSeed = ByteArray(32)
        random.nextBytes(freshSeed)
        val encoded = Base64UrlCodec.encode(freshSeed)
        writerLock.withProfileTransaction(db, profileId) {
            val raceCheck = db.settingDao().get(FALLBACK_MASTER_SEED_KEY)?.stringValue
            if (raceCheck.isNullOrBlank()) {
                db.settingDao().upsert(
                    SettingEntity(
                        key = FALLBACK_MASTER_SEED_KEY,
                        valueType = "string",
                        stringValue = encoded,
                    )
                )
            }
        }
        val committedRaw = db.settingDao().get(FALLBACK_MASTER_SEED_KEY)?.stringValue ?: encoded
        if (committedRaw != encoded) {
            freshSeed.fill(0)
            return@withLock Base64UrlCodec.decode(committedRaw, 32, 32)
        }
        freshSeed
    }

    companion object {
        const val BACKEND_ANDROID_KEYSTORE = "android_keystore"
        const val BACKEND_ROOM_FALLBACK = "room_encrypted_fallback"
        private const val ANDROID_KEYSTORE_PROVIDER = "AndroidKeyStore"
        private const val KEYSTORE_ALIAS = "vaultlens_normal_sync_master_v1"
        private const val FALLBACK_MASTER_SEED_KEY = "sync:normal_fallback_master_v1"
        private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
        private const val IV_BYTES = 12
        private const val GCM_TAG_BITS = 128
        private const val GCM_TAG_BYTES = 16
        private const val MAX_SEALED_SECRET_BYTES = 256
    }
}

/**
 * Deterministically provisions, wraps, persists, and recovers per-`uid` 256-bit Normal sync DEKs.
 *
 * Security invariants:
 * - DEK is NEVER derived from Firebase UID, Google ID token, or Vault password.
 * - Local device persistence wraps a random 256-bit local unlock secret via Android Keystore
 *   (or authenticated Room AES-256-GCM fallback on JVM/backup) with tamper-evident GCM AAD.
 * - User-chosen recovery passphrases are NEVER stored on disk; imported recovery bundles are
 *   verified and immediately re-wrapped under a fresh device-only random secret.
 * - Imported foreign recovery keys unlock strictly READ-ONLY (`canEncrypt = false`) until
 *   explicit primary-writer promotion ([promoteImportedKeyToWritable]).
 */
class NormalKeyStore(
    private val db: VaultLensDatabase,
    private val writerLock: ProfileWriterLock,
    private val defaultProfileId: String = DEFAULT_PROFILE_ID,
    private val defaultNamespace: String = DEFAULT_NAMESPACE,
    private val deviceKeyWrapper: LocalDeviceKeyWrapper = DefaultLocalDeviceKeyWrapper(db, writerLock),
) {
    private val random = SecureRandom()
    private val storeMutex = Mutex()
    private val cachedKeys = mutableMapOf<String, UnlockedNormalKey>()
    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }

    suspend fun createAndStoreLocalNormalKey(
        profileId: String,
        uid: String,
        namespace: String,
    ): GeneratedNormalKeyBundle = withContext(Dispatchers.IO) {
        storeMutex.withLock {
            createAndStoreLocalNormalKeyLocked(profileId = profileId, uid = uid, namespace = namespace)
        }
    }

    /**
     * Deterministically loads the existing Normal sync key for ([profileId], [uid]) if already
     * provisioned locally, or creates and persists a new key once if none exists.
     */
    suspend fun getOrCreateNormalKey(
        uid: String,
        profileId: String = defaultProfileId,
        namespace: String = defaultNamespace,
    ): UnlockedNormalKey = withContext(Dispatchers.IO) {
        storeMutex.withLock {
            val cleanUid = normalizeUid(uid)
            loadUnlockedNormalKeyLocked(cleanUid, profileId)?.let { return@withLock it }

            val persistedNs = db.settingDao().get(namespaceStorageKey(profileId, cleanUid))
                ?.stringValue
                ?.takeIf { it.isNotBlank() }
                ?: namespace
            val generated = createAndStoreLocalNormalKeyLocked(
                profileId = profileId,
                uid = cleanUid,
                namespace = persistedNs,
            )
            cachedKeys[cacheKey(profileId, cleanUid)]
                ?: UnlockedNormalKey(
                    profileId = profileId,
                    uid = cleanUid,
                    namespace = generated.envelope.namespace,
                    keyId = generated.envelope.keyId,
                    envelope = generated.envelope,
                    dek = generated.writableDek,
                    backend = DefaultLocalDeviceKeyWrapper.BACKEND_ROOM_FALLBACK,
                )
        }
    }

    suspend fun loadUnlockedNormalKey(
        uid: String,
        profileId: String = defaultProfileId,
    ): UnlockedNormalKey? = withContext(Dispatchers.IO) {
        storeMutex.withLock {
            val cleanUid = uid.trim()
            if (cleanUid.isEmpty()) return@withLock null
            loadUnlockedNormalKeyLocked(cleanUid, profileId)
        }
    }

    suspend fun loadLocalEnvelope(profileId: String, uid: String): KeyEnvelope? =
        withContext(Dispatchers.IO) {
            val cleanUid = uid.trim()
            if (cleanUid.isEmpty()) return@withContext null
            val raw = db.settingDao().get(envelopeStorageKey(profileId, cleanUid))?.stringValue
                ?.takeIf { it.isNotBlank() }
                ?: return@withContext null
            runCatching { json.decodeFromString(KeyEnvelope.serializer(), raw) }.getOrNull()
        }

    /**
     * Exports an authenticated Cross-Platform Recovery Transfer JSON bundle for [uid] wrapped
     * under [recoveryPassphrase]. Deterministically provisions a local Normal key for [uid]
     * first if none exists yet, without mutating the local device-wrapped key or persisting
     * [recoveryPassphrase].
     */
    suspend fun exportRecoveryBundle(
        uid: String,
        recoveryPassphrase: String,
        profileId: String = defaultProfileId,
        namespace: String = defaultNamespace,
        deviceLabel: String = "Android",
    ): String = withContext(Dispatchers.IO) {
        storeMutex.withLock {
            val cleanUid = normalizeUid(uid)
            val passphraseUtf8Len = recoveryPassphrase.toByteArray(Charsets.UTF_8).size
            if (passphraseUtf8Len !in 1..KdfSpec.MAX_PASSWORD_UTF8_BYTES) {
                throw CryptoPolicyException("INVALID_INPUT")
            }

            val unwrapped = unwrapLocalMaterialLocked(cleanUid, profileId) ?: run {
                val persistedNs = db.settingDao().get(namespaceStorageKey(profileId, cleanUid))
                    ?.stringValue
                    ?.takeIf { it.isNotBlank() }
                    ?: namespace
                val created = createAndStoreLocalNormalKeyLocked(profileId, cleanUid, persistedNs)
                UnwrappedLocalMaterial(
                    envelope = created.envelope,
                    localSecret = created.recoverySecret,
                    canEncrypt = true,
                    backend = cachedKeys[cacheKey(profileId, cleanUid)]?.backend
                        ?: DefaultLocalDeviceKeyWrapper.BACKEND_ROOM_FALLBACK,
                )
            }

            RecoveryTransferCodec.exportWithPassphrase(
                tier = StorageTier.NORMAL,
                sourceEnvelope = unwrapped.envelope,
                sourcePasswordOrSecret = unwrapped.localSecret,
                recoveryPassphrase = recoveryPassphrase,
                deviceLabel = deviceLabel,
            )
        }
    }

    /**
     * Imports a Recovery Transfer JSON payload, `vaultlens-recovery://v1/` QR URI, or raw Web
     * `KeyEnvelope` JSON for [uid] using [recoveryPassphrase].
     *
     * Verifies integrity, tier (`NORMAL`), optional expected identity, and key canary, then
     * re-wraps the verified 256-bit DEK under a fresh device-only random secret so
     * [recoveryPassphrase] is never stored on disk. Foreign imported keys default to read-only
     * (`canEncrypt = false`) until [promoteImportedKeyToWritable] is called.
     */
    suspend fun importRecoveryBundle(
        uid: String,
        envelopeJson: String,
        recoveryPassphrase: String,
        profileId: String = defaultProfileId,
        expectedNamespace: String? = null,
        expectedKeyId: String? = null,
    ): Boolean = withContext(Dispatchers.IO) {
        storeMutex.withLock {
            val cleanUid = uid.trim()
            if (cleanUid.isEmpty() || envelopeJson.isBlank()) {
                return@withLock false
            }
            val passphraseUtf8Len = recoveryPassphrase.toByteArray(Charsets.UTF_8).size
            if (passphraseUtf8Len !in 1..KdfSpec.MAX_PASSWORD_UTF8_BYTES) {
                return@withLock false
            }

            try {
                val payload = RecoveryTransferCodec.parseTransferOrRawEnvelope(
                    rawInput = envelopeJson,
                    defaultTier = StorageTier.NORMAL,
                )
                if (payload.tier != StorageTier.NORMAL) {
                    return@withLock false
                }
                val targetNs = expectedNamespace?.trim()?.takeIf { it.isNotEmpty() } ?: payload.envelope.namespace
                val targetKeyId = expectedKeyId?.trim()?.takeIf { it.isNotEmpty() } ?: payload.envelope.keyId
                if (!KeyProvisioning.verifyRecoveryIdentity(payload.envelope, targetNs, targetKeyId)) {
                    return@withLock false
                }

                // Preserve writable capability only if this device already owns the exact same key as writable
                val existingUnlocked = loadUnlockedNormalKeyLocked(cleanUid, profileId)
                val canEncrypt = existingUnlocked != null &&
                    existingUnlocked.namespace == payload.envelope.namespace &&
                    existingUnlocked.keyId == payload.envelope.keyId &&
                    existingUnlocked.canEncrypt

                val localSecretBytes = ByteArray(32)
                random.nextBytes(localSecretBytes)
                val localDeviceSecret = Base64UrlCodec.encode(localSecretBytes)
                localSecretBytes.fill(0)

                val localRewrappedEnvelope = KeyEnvelopeService.rewrapKeyEnvelope(
                    oldPassword = recoveryPassphrase,
                    newPassword = localDeviceSecret,
                    envelope = payload.envelope,
                )
                val dek = if (canEncrypt) {
                    KeyEnvelopeService.unlockKeyEnvelope(
                        password = localDeviceSecret,
                        envelope = localRewrappedEnvelope,
                        namespace = localRewrappedEnvelope.namespace,
                        keyId = localRewrappedEnvelope.keyId,
                    )
                } else {
                    KeyEnvelopeService.unlockReadOnlyKey(
                        password = localDeviceSecret,
                        envelope = localRewrappedEnvelope,
                        namespace = localRewrappedEnvelope.namespace,
                        keyId = localRewrappedEnvelope.keyId,
                    )
                }

                val secretUtf8 = localDeviceSecret.toByteArray(Charsets.UTF_8)
                val sealed = try {
                    deviceKeyWrapper.sealSecret(
                        secretBytes = secretUtf8,
                        aad = deviceWrapAad(
                            profileId = profileId,
                            uid = cleanUid,
                            namespace = localRewrappedEnvelope.namespace,
                            keyId = localRewrappedEnvelope.keyId,
                            canEncrypt = canEncrypt,
                        ),
                        profileId = profileId,
                        uid = cleanUid,
                    )
                } finally {
                    secretUtf8.fill(0)
                }

                val wrappedRecord = DeviceWrappedNormalKeyRecord(
                    version = 1,
                    backend = sealed.backend,
                    namespace = localRewrappedEnvelope.namespace,
                    keyId = localRewrappedEnvelope.keyId,
                    canEncrypt = canEncrypt,
                    iv = sealed.iv,
                    ciphertext = sealed.ciphertext,
                )
                persistKeyArtifactsSequential(profileId, cleanUid, localRewrappedEnvelope, wrappedRecord)

                putCachedKeyLocked(
                    cacheKey(profileId, cleanUid),
                    UnlockedNormalKey(
                        profileId = profileId,
                        uid = cleanUid,
                        namespace = localRewrappedEnvelope.namespace,
                        keyId = localRewrappedEnvelope.keyId,
                        envelope = localRewrappedEnvelope,
                        dek = dek,
                        backend = sealed.backend,
                    ),
                )
                true
            } catch (ce: CancellationException) {
                throw ce
            } catch (_: Exception) {
                false
            }
        }
    }

    /**
     * Promotes a verified imported read-only Normal key for [uid] to writable (`canEncrypt = true`)
     * after primary-writer reconciliation passes.
     */
    suspend fun promoteImportedKeyToWritable(
        uid: String,
        profileId: String = defaultProfileId,
    ): UnlockedNormalKey? = withContext(Dispatchers.IO) {
        storeMutex.withLock {
            val cleanUid = uid.trim()
            if (cleanUid.isEmpty()) return@withLock null
            val unwrapped = unwrapLocalMaterialLocked(cleanUid, profileId) ?: return@withLock null
            val writableDek = KeyEnvelopeService.unlockKeyEnvelope(
                password = unwrapped.localSecret,
                envelope = unwrapped.envelope,
                namespace = unwrapped.envelope.namespace,
                keyId = unwrapped.envelope.keyId,
            )
            val secretUtf8 = unwrapped.localSecret.toByteArray(Charsets.UTF_8)
            val sealed = try {
                deviceKeyWrapper.sealSecret(
                    secretBytes = secretUtf8,
                    aad = deviceWrapAad(
                        profileId = profileId,
                        uid = cleanUid,
                        namespace = unwrapped.envelope.namespace,
                        keyId = unwrapped.envelope.keyId,
                        canEncrypt = true,
                    ),
                    profileId = profileId,
                    uid = cleanUid,
                )
            } finally {
                secretUtf8.fill(0)
            }
            val wrappedRecord = DeviceWrappedNormalKeyRecord(
                version = 1,
                backend = sealed.backend,
                namespace = unwrapped.envelope.namespace,
                keyId = unwrapped.envelope.keyId,
                canEncrypt = true,
                iv = sealed.iv,
                ciphertext = sealed.ciphertext,
            )
            persistKeyArtifactsSequential(profileId, cleanUid, unwrapped.envelope, wrappedRecord)
            val promoted = UnlockedNormalKey(
                profileId = profileId,
                uid = cleanUid,
                namespace = unwrapped.envelope.namespace,
                keyId = unwrapped.envelope.keyId,
                envelope = unwrapped.envelope,
                dek = writableDek,
                backend = sealed.backend,
            )
            putCachedKeyLocked(cacheKey(profileId, cleanUid), promoted)
            promoted
        }
    }

    /**
     * Clears in-memory unlocked sync keys (invoked on sign-out or account switch) while keeping
     * per-UID wrapped envelopes intact in Room for future sessions of that UID.
     */
    suspend fun clearCachedKeys() = withContext(Dispatchers.IO) {
        storeMutex.withLock {
            cachedKeys.values.forEach { unlocked ->
                runCatching { unlocked.dek.key.destroy() }
            }
            cachedKeys.clear()
        }
    }

    suspend fun purgePersistedKey(
        uid: String,
        profileId: String = defaultProfileId,
    ) = withContext(Dispatchers.IO) {
        storeMutex.withLock {
            val cleanUid = uid.trim()
            if (cleanUid.isEmpty()) return@withLock
            cachedKeys.remove(cacheKey(profileId, cleanUid))?.let {
                runCatching { it.dek.key.destroy() }
            }
            writerLock.withProfileTransaction(db, profileId) {
                val dao = db.settingDao()
                dao.upsert(SettingEntity(key = envelopeStorageKey(profileId, cleanUid), valueType = "string", stringValue = null))
                dao.upsert(SettingEntity(key = deviceWrappedStorageKey(profileId, cleanUid), valueType = "string", stringValue = null))
                dao.upsert(SettingEntity(key = namespaceStorageKey(profileId, cleanUid), valueType = "string", stringValue = null))
            }
        }
    }

    private suspend fun createAndStoreLocalNormalKeyLocked(
        profileId: String,
        uid: String,
        namespace: String,
    ): GeneratedNormalKeyBundle {
        val cleanUid = normalizeUid(uid)
        requireUuid(profileId, "profileId")
        requireUuid(namespace, "namespace")

        val secretBytes = ByteArray(32)
        random.nextBytes(secretBytes)
        val recoverySecret = Base64UrlCodec.encode(secretBytes)
        secretBytes.fill(0)

        val envelope = KeyEnvelopeService.createKeyEnvelope(recoverySecret, namespace)
        val dek = KeyEnvelopeService.unlockKeyEnvelope(recoverySecret, envelope, namespace, envelope.keyId)

        val secretUtf8 = recoverySecret.toByteArray(Charsets.UTF_8)
        val sealed = try {
            deviceKeyWrapper.sealSecret(
                secretBytes = secretUtf8,
                aad = deviceWrapAad(
                    profileId = profileId,
                    uid = cleanUid,
                    namespace = envelope.namespace,
                    keyId = envelope.keyId,
                    canEncrypt = true,
                ),
                profileId = profileId,
                uid = cleanUid,
            )
        } finally {
            secretUtf8.fill(0)
        }

        val wrappedRecord = DeviceWrappedNormalKeyRecord(
            version = 1,
            backend = sealed.backend,
            namespace = envelope.namespace,
            keyId = envelope.keyId,
            canEncrypt = true,
            iv = sealed.iv,
            ciphertext = sealed.ciphertext,
        )
        persistKeyArtifactsSequential(profileId, cleanUid, envelope, wrappedRecord)

        putCachedKeyLocked(
            cacheKey(profileId, cleanUid),
            UnlockedNormalKey(
                profileId = profileId,
                uid = cleanUid,
                namespace = envelope.namespace,
                keyId = envelope.keyId,
                envelope = envelope,
                dek = dek,
                backend = sealed.backend,
            ),
        )
        return GeneratedNormalKeyBundle(
            envelope = envelope,
            recoverySecret = recoverySecret,
            writableDek = dek,
        )
    }

    private suspend fun loadUnlockedNormalKeyLocked(
        cleanUid: String,
        profileId: String,
    ): UnlockedNormalKey? {
        cachedKeys[cacheKey(profileId, cleanUid)]?.let { return it }

        val unwrapped = unwrapLocalMaterialLocked(cleanUid, profileId) ?: return null
        val dek = try {
            if (unwrapped.canEncrypt) {
                KeyEnvelopeService.unlockKeyEnvelope(
                    password = unwrapped.localSecret,
                    envelope = unwrapped.envelope,
                    namespace = unwrapped.envelope.namespace,
                    keyId = unwrapped.envelope.keyId,
                )
            } else {
                KeyEnvelopeService.unlockReadOnlyKey(
                    password = unwrapped.localSecret,
                    envelope = unwrapped.envelope,
                    namespace = unwrapped.envelope.namespace,
                    keyId = unwrapped.envelope.keyId,
                )
            }
        } catch (_: Exception) {
            return null
        }

        val unlocked = UnlockedNormalKey(
            profileId = profileId,
            uid = cleanUid,
            namespace = unwrapped.envelope.namespace,
            keyId = unwrapped.envelope.keyId,
            envelope = unwrapped.envelope,
            dek = dek,
            backend = unwrapped.backend,
        )
        putCachedKeyLocked(cacheKey(profileId, cleanUid), unlocked)
        return unlocked
    }

    private fun putCachedKeyLocked(key: String, next: UnlockedNormalKey) {
        val old = cachedKeys.put(key, next)
        if (old != null && old.dek !== next.dek && old.dek.key !== next.dek.key) {
            runCatching { old.dek.key.destroy() }
        }
    }

    private data class UnwrappedLocalMaterial(
        val envelope: KeyEnvelope,
        val localSecret: String,
        val canEncrypt: Boolean,
        val backend: String,
    )

    private suspend fun unwrapLocalMaterialLocked(
        cleanUid: String,
        profileId: String,
    ): UnwrappedLocalMaterial? {
        val dao = db.settingDao()
        val envRaw = dao.get(envelopeStorageKey(profileId, cleanUid))?.stringValue
            ?.takeIf { it.isNotBlank() }
            ?: return null
        val wrappedRaw = dao.get(deviceWrappedStorageKey(profileId, cleanUid))?.stringValue
            ?.takeIf { it.isNotBlank() }
            ?: return null

        val envelope = runCatching { json.decodeFromString(KeyEnvelope.serializer(), envRaw) }
            .getOrNull() ?: return null
        val record = runCatching { json.decodeFromString(DeviceWrappedNormalKeyRecord.serializer(), wrappedRaw) }
            .getOrNull() ?: return null

        if (record.version != 1 || record.namespace != envelope.namespace || record.keyId != envelope.keyId) {
            return null
        }

        val secretBytes = try {
            deviceKeyWrapper.openSecret(
                sealed = SealedDeviceSecret(
                    backend = record.backend,
                    iv = record.iv,
                    ciphertext = record.ciphertext,
                ),
                aad = deviceWrapAad(
                    profileId = profileId,
                    uid = cleanUid,
                    namespace = envelope.namespace,
                    keyId = envelope.keyId,
                    canEncrypt = record.canEncrypt,
                ),
                profileId = profileId,
                uid = cleanUid,
            )
        } catch (_: Exception) {
            return null
        }

        val secretString = try {
            secretBytes.toString(Charsets.UTF_8)
        } finally {
            secretBytes.fill(0)
        }
        return UnwrappedLocalMaterial(
            envelope = envelope,
            localSecret = secretString,
            canEncrypt = record.canEncrypt,
            backend = record.backend,
        )
    }

    private suspend fun persistKeyArtifactsSequential(
        profileId: String,
        cleanUid: String,
        envelope: KeyEnvelope,
        wrappedRecord: DeviceWrappedNormalKeyRecord,
    ) {
        val encodedEnv = json.encodeToString(envelope)
        val encodedWrapped = json.encodeToString(wrappedRecord)
        writerLock.withProfileTransaction(db, profileId) {
            val dao = db.settingDao()
            dao.upsert(
                SettingEntity(
                    key = envelopeStorageKey(profileId, cleanUid),
                    valueType = "string",
                    stringValue = encodedEnv,
                )
            )
            dao.upsert(
                SettingEntity(
                    key = deviceWrappedStorageKey(profileId, cleanUid),
                    valueType = "string",
                    stringValue = encodedWrapped,
                )
            )
            dao.upsert(
                SettingEntity(
                    key = namespaceStorageKey(profileId, cleanUid),
                    valueType = "string",
                    stringValue = envelope.namespace,
                )
            )
        }
    }

    private fun normalizeUid(uid: String): String {
        val clean = uid.trim()
        if (clean.isEmpty() || clean.length > 128) {
            throw CryptoPolicyException("INVALID_INPUT")
        }
        return clean
    }

    private fun cacheKey(profileId: String, uid: String): String = "$profileId:$uid"

    private fun deviceWrapAad(
        profileId: String,
        uid: String,
        namespace: String,
        keyId: String,
        canEncrypt: Boolean,
    ): ByteArray =
        "VaultLens:device-wrap:v1:$profileId:$uid:$namespace:$keyId:$canEncrypt"
            .toByteArray(Charsets.UTF_8)

    companion object {
        const val DEFAULT_PROFILE_ID = "11111111-1111-4111-8111-111111111111"
        const val DEFAULT_NAMESPACE = "22222222-2222-4222-8222-222222222222"

        fun envelopeStorageKey(profileId: String, uid: String): String =
            "sync:normal_envelope:$profileId:$uid"

        fun deviceWrappedStorageKey(profileId: String, uid: String): String =
            "sync:normal_device_wrapped:$profileId:$uid"

        fun namespaceStorageKey(profileId: String, uid: String): String =
            "sync:normal_namespace:$profileId:$uid"
    }
}
