package com.vaultlens.core.crypto

import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import com.vaultlens.core.contracts.requireUuid
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import java.security.KeyStore
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.GCMParameterSpec

enum class LockReason {
    MANUAL,
    IDLE_TIMEOUT,
    BACKGROUND,
    SCREEN_OFF,
    LOGOUT_OR_ACCOUNT_SWITCH,
    POLICY_CHANGE,
}

sealed class VaultSessionEvent {
    data class Unlocked(val profileId: String, val unlockGeneration: Long) : VaultSessionEvent()
    data class Locked(val reason: LockReason, val unlockGeneration: Long) : VaultSessionEvent()
}

class VaultAccessScope internal constructor(
    val profileId: String,
    val namespace: String,
    val keyId: String,
    val unlockGeneration: Long,
    policyEpoch: Long,
    internal val dek: VaultDek,
    val job: Job,
) {
    @Volatile
    var policyEpoch: Long = policyEpoch
        internal set

    fun isCurrent(activeGeneration: Long, activeEpoch: Long): Boolean =
        !job.isCancelled && unlockGeneration == activeGeneration && policyEpoch == activeEpoch

    suspend fun sealWithAccess(
        cipher: VaultCipher,
        expected: EnvelopeIdentity,
        plaintext: ByteArray,
    ): CiphertextEnvelope = cipher.seal(
        ctx = EncryptionContext(profileId = profileId, policyEpoch = policyEpoch, isCancelled = { job.isCancelled }),
        dek = dek,
        expected = expected,
        plaintext = plaintext,
    )

    fun openWithAccess(
        expected: EnvelopeIdentity,
        envelope: CiphertextEnvelope,
    ): ByteArray = VaultCipher.openEnvelope(
        dek = dek,
        expected = expected,
        envelope = envelope,
        isCancelled = { job.isCancelled },
    )
}

/**
 * Manages the in-memory unlocked Vault DEK bound strictly to
 * (profileId, namespace, keyId, unlockGeneration, policyEpoch).
 * Enforces bounded exponential backoff on failed passphrase attempts and clears
 * key material + cancels active session coroutines immediately on lock().
 */
class VaultSession internal constructor(
    private val deriveDek: suspend (password: String, envelope: KeyEnvelope, readOnly: Boolean) -> VaultDek,
) {
    constructor() : this(
        deriveDek = { password, envelope, readOnly ->
            if (readOnly) {
                KeyEnvelopeService.unlockReadOnlyKey(password, envelope, envelope.namespace, envelope.keyId)
            } else {
                KeyEnvelopeService.unlockKeyEnvelope(password, envelope, envelope.namespace, envelope.keyId)
            }
        },
    )

    private val mutex = Mutex()
    private val generationCounter = AtomicLong(0L)
    private val unlockAbortSeq = AtomicLong(0L)

    @Volatile
    private var activeScope: VaultAccessScope? = null
    private var consecutiveFailures = 0
    private var lockoutUntilMs = 0L

    private val _isUnlocked = MutableStateFlow(false)
    val isUnlocked: StateFlow<Boolean> = _isUnlocked.asStateFlow()

    private val _events = MutableSharedFlow<VaultSessionEvent>(extraBufferCapacity = 16)
    val events: SharedFlow<VaultSessionEvent> = _events.asSharedFlow()

    fun currentGeneration(): Long = generationCounter.get()

    fun abortInFlightUnlock() {
        unlockAbortSeq.incrementAndGet()
    }

    suspend fun remainingLockoutMs(nowMs: Long = System.currentTimeMillis()): Long = mutex.withLock {
        (lockoutUntilMs - nowMs).coerceAtLeast(0L)
    }

    suspend fun unlock(
        profileId: String,
        password: String,
        envelope: KeyEnvelope,
        policyEpoch: Long,
        nowMs: Long = System.currentTimeMillis(),
        readOnly: Boolean = false,
    ): VaultAccessScope {
        mutex.withLock {
            if (nowMs < lockoutUntilMs) {
                throw CryptoPolicyException("POLICY_DENIED")
            }
        }
        val startAbortSeq = unlockAbortSeq.get()

        // Run expensive PBKDF2 derivation outside mutex so lock()/ON_STOP are never blocked.
        val derived = runCatching {
            deriveDek(password, envelope, readOnly)
        }
        derived.exceptionOrNull()?.let { ex ->
            if (ex is CancellationException) throw ex
        }
        val dek = derived.getOrNull()
        var installed = false
        return try {
            mutex.withLock {
                if (unlockAbortSeq.get() != startAbortSeq) {
                    throw CryptoPolicyException("POLICY_DENIED")
                }
                if (dek == null) {
                    consecutiveFailures += 1
                    val backoffMs = minOf(MAX_BACKOFF_MS, BASE_BACKOFF_MS shl minOf(consecutiveFailures - 1, 7))
                    lockoutUntilMs = nowMs + backoffMs
                    throw CryptoPolicyException("POLICY_DENIED")
                }
                if (nowMs < lockoutUntilMs) {
                    throw CryptoPolicyException("POLICY_DENIED")
                }

                // Clear any prior active scope cleanly before installing the new one
                clearActiveScopeLocked()

                val generation = generationCounter.incrementAndGet()
                val job = SupervisorJob()
                val access = VaultAccessScope(
                    profileId = profileId,
                    namespace = envelope.namespace,
                    keyId = envelope.keyId,
                    unlockGeneration = generation,
                    policyEpoch = policyEpoch,
                    dek = dek,
                    job = job,
                )
                activeScope = access
                _isUnlocked.value = true
                // Re-check abort sequence after publishing _isUnlocked so a concurrent ON_STOP/screen-off
                // that observed isUnlocked == false cannot race past without locking.
                if (unlockAbortSeq.get() != startAbortSeq) {
                    clearActiveScopeLocked()
                    _isUnlocked.value = false
                    throw CryptoPolicyException("POLICY_DENIED")
                }
                consecutiveFailures = 0
                lockoutUntilMs = 0L
                _events.tryEmit(VaultSessionEvent.Unlocked(profileId, generation))
                installed = true
                access
            }
        } finally {
            if (!installed && dek != null) {
                runCatching { dek.key.destroy() }
            }
        }
    }

    /**
     * Seals the active unlocked Vault DEK using hardware-backed AndroidKeyStore AES-GCM
     * (and optionally an already-authenticated [BiometricPrompt.CryptoObject] cipher) so
     * subsequent biometric unlocks work without storing any plaintext passphrase.
     */
    suspend fun sealBiometricQuickUnlock(
        access: VaultAccessScope,
        requireUserAuth: Boolean = false,
        alias: String = VaultBiometricKeyStore.DEFAULT_KEY_ALIAS,
        cipherOverride: Cipher? = null,
    ): BiometricSealedEnvelope = mutex.withLock {
        val current = activeScope
        if (current !== access || access.job.isCancelled || generationCounter.get() != access.unlockGeneration) {
            throw CryptoPolicyException("STALE_OPERATION")
        }
        val rawDek = access.dek.key.encoded ?: throw CryptoPolicyException("POLICY_DENIED")
        try {
            VaultBiometricKeyStore.sealDek(
                rawDek = rawDek,
                namespace = access.namespace,
                keyId = access.keyId,
                alias = alias,
                requireUserAuth = requireUserAuth,
                cipherOverride = cipherOverride,
            )
        } finally {
            rawDek.fill(0)
        }
    }

    /**
     * Unlocks the Vault session from a hardware-wrapped [BiometricSealedEnvelope], verifying
     * the unsealed DEK against [envelope]'s canary and enforcing the same rate-limiting backoff.
     */
    suspend fun unlockWithBiometric(
        profileId: String,
        sealed: BiometricSealedEnvelope,
        envelope: KeyEnvelope,
        policyEpoch: Long,
        cipherOverride: Cipher? = null,
        nowMs: Long = System.currentTimeMillis(),
        readOnly: Boolean = false,
    ): VaultAccessScope = mutex.withLock {
        if (nowMs < lockoutUntilMs) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
        val dek = try {
            val rawDek = VaultBiometricKeyStore.unsealDek(sealed, cipherOverride = cipherOverride)
            KeyEnvelopeService.verifyCanaryAndCreateDek(
                rawDek = rawDek,
                envelope = envelope,
                namespace = sealed.namespace,
                keyId = sealed.keyId,
                canEncrypt = !readOnly,
            )
        } catch (_: Exception) {
            consecutiveFailures += 1
            val backoffMs = minOf(MAX_BACKOFF_MS, BASE_BACKOFF_MS shl minOf(consecutiveFailures - 1, 7))
            lockoutUntilMs = nowMs + backoffMs
            throw CryptoPolicyException("POLICY_DENIED")
        }

        clearActiveScopeLocked()
        consecutiveFailures = 0
        lockoutUntilMs = 0L
        val generation = generationCounter.incrementAndGet()
        val job = SupervisorJob()
        val access = VaultAccessScope(
            profileId = profileId,
            namespace = envelope.namespace,
            keyId = envelope.keyId,
            unlockGeneration = generation,
            policyEpoch = policyEpoch,
            dek = dek,
            job = job,
        )
        activeScope = access
        _isUnlocked.value = true
        _events.tryEmit(VaultSessionEvent.Unlocked(profileId, generation))
        access
    }

    suspend fun currentAccess(expectedPolicyEpoch: Long): VaultAccessScope? = mutex.withLock {
        val scope = activeScope ?: return@withLock null
        if (!scope.isCurrent(generationCounter.get(), expectedPolicyEpoch)) {
            return@withLock null
        }
        scope
    }

    fun isCurrent(access: VaultAccessScope, activePolicyEpoch: Long): Boolean {
        val current = activeScope ?: return false
        return current === access && access.isCurrent(generationCounter.get(), activePolicyEpoch)
    }

    suspend fun rebindPolicyEpoch(
        access: VaultAccessScope,
        expectedOldEpoch: Long,
        newPolicyEpoch: Long,
    ): VaultAccessScope? = mutex.withLock {
        val current = activeScope
        if (current !== access ||
            access.job.isCancelled ||
            access.unlockGeneration != generationCounter.get() ||
            access.policyEpoch != expectedOldEpoch
        ) {
            return@withLock null
        }
        access.policyEpoch = newPolicyEpoch
        access
    }

    suspend fun rebindActivePolicyEpoch(
        profileId: String,
        expectedOldEpoch: Long,
        newPolicyEpoch: Long,
    ): VaultAccessScope? = mutex.withLock {
        val current = activeScope ?: return@withLock null
        if (current.profileId != profileId ||
            current.job.isCancelled ||
            current.unlockGeneration != generationCounter.get() ||
            current.policyEpoch != expectedOldEpoch
        ) {
            return@withLock null
        }
        current.policyEpoch = newPolicyEpoch
        current
    }

    suspend fun lock(reason: LockReason = LockReason.MANUAL): Long = mutex.withLock {
        unlockAbortSeq.incrementAndGet()
        val nextGeneration = generationCounter.incrementAndGet()
        clearActiveScopeLocked()
        _isUnlocked.value = false
        _events.tryEmit(VaultSessionEvent.Locked(reason, nextGeneration))
        nextGeneration
    }

    private fun clearActiveScopeLocked() {
        activeScope?.let { old ->
            old.job.cancel(CancellationException("Vault locked"))
            runCatching { old.dek.key.destroy() }
        }
        activeScope = null
    }

    companion object {
        const val BASE_BACKOFF_MS = 500L
        const val MAX_BACKOFF_MS = 60_000L
    }
}

@Serializable
data class BiometricSealedEnvelope(
    val alias: String,
    val namespace: String,
    val keyId: String,
    val iv: String,
    val ciphertext: String,
) {
    init {
        require(SAFE_ALIAS_REGEX.matches(alias)) { "INVALID_INPUT" }
        requireUuid(namespace, "namespace")
        requireUuid(keyId, "keyId")
        require(iv.length == 16) { "INVALID_INPUT" }
        require(ciphertext.length in 22..2048) { "INVALID_INPUT" }
    }

    companion object {
        private val SAFE_ALIAS_REGEX = Regex("^[A-Za-z0-9_.:-]{1,128}$")
    }
}

/**
 * Hardware-backed AndroidKeyStore AES-256-GCM wrapping helper for biometric / quick Vault unlock.
 * Gracefully reports [isSupported] = false on JVM / Robolectric where AndroidKeyStore is absent,
 * and never persists plaintext passphrases or unwrapped DEKs.
 */
object VaultBiometricKeyStore {
    const val ANDROID_KEYSTORE = "AndroidKeyStore"
    const val DEFAULT_KEY_ALIAS = "vaultlens_biometric_dek_wrap_v1"
    private const val AES_GCM_TRANSFORMATION = "AES/GCM/NoPadding"
    private const val GCM_TAG_BITS = 128
    private const val GCM_TAG_BYTES = 16
    private const val IV_BYTES = 12
    private const val PURPOSE_DEK = "biometric-dek"
    private const val PURPOSE_PASSPHRASE = "biometric-passphrase"

    fun isSupported(): Boolean = runCatching {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE)
        ks.load(null)
        true
    }.getOrDefault(false)

    fun hasKey(alias: String = DEFAULT_KEY_ALIAS): Boolean {
        if (!isSupported()) return false
        return runCatching {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            ks.containsAlias(alias)
        }.getOrDefault(false)
    }

    fun deleteKey(alias: String = DEFAULT_KEY_ALIAS): Boolean {
        if (!isSupported()) return false
        return runCatching {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            if (ks.containsAlias(alias)) {
                ks.deleteEntry(alias)
            }
            true
        }.getOrDefault(false)
    }

    fun createEncryptCipher(
        alias: String = DEFAULT_KEY_ALIAS,
        requireUserAuth: Boolean = true,
    ): Cipher? {
        if (!isSupported()) return null
        return runCatching {
            val key = getOrCreateKey(alias, requireUserAuth)
            val cipher = Cipher.getInstance(AES_GCM_TRANSFORMATION)
            try {
                cipher.init(Cipher.ENCRYPT_MODE, key)
            } catch (_: KeyPermanentlyInvalidatedException) {
                val recreated = getOrCreateKey(alias, requireUserAuth, forceRecreate = true)
                cipher.init(Cipher.ENCRYPT_MODE, recreated)
            }
            cipher
        }.getOrNull()
    }

    fun createDecryptCipher(sealed: BiometricSealedEnvelope): Cipher? {
        if (!isSupported()) return null
        return runCatching {
            val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
            val key = ks.getKey(sealed.alias, null) as? SecretKey ?: return null
            val iv = Base64UrlCodec.decode(sealed.iv, IV_BYTES, IV_BYTES)
            Cipher.getInstance(AES_GCM_TRANSFORMATION).apply {
                init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(GCM_TAG_BITS, iv))
            }
        }.getOrNull()
    }

    fun sealDek(
        rawDek: ByteArray,
        namespace: String,
        keyId: String,
        alias: String = DEFAULT_KEY_ALIAS,
        requireUserAuth: Boolean = false,
        cipherOverride: Cipher? = null,
    ): BiometricSealedEnvelope {
        if (rawDek.size != 32) throw CryptoPolicyException("INVALID_INPUT")
        return sealBytesInternal(
            purpose = PURPOSE_DEK,
            plaintext = rawDek,
            namespace = namespace,
            keyId = keyId,
            alias = alias,
            requireUserAuth = requireUserAuth,
            cipherOverride = cipherOverride,
        )
    }

    fun unsealDek(
        sealed: BiometricSealedEnvelope,
        cipherOverride: Cipher? = null,
    ): ByteArray = unsealBytesInternal(
        purpose = PURPOSE_DEK,
        sealed = sealed,
        minPlainBytes = 32,
        maxPlainBytes = 32,
        cipherOverride = cipherOverride,
    )

    fun sealPassphrase(
        passphrase: String,
        namespace: String,
        keyId: String,
        alias: String = DEFAULT_KEY_ALIAS,
        requireUserAuth: Boolean = false,
        cipherOverride: Cipher? = null,
    ): BiometricSealedEnvelope {
        val utf8 = passphrase.toByteArray(Charsets.UTF_8)
        if (utf8.isEmpty() || utf8.size > KdfSpec.MAX_PASSWORD_UTF8_BYTES) {
            utf8.fill(0)
            throw CryptoPolicyException("INVALID_INPUT")
        }
        return try {
            sealBytesInternal(
                purpose = PURPOSE_PASSPHRASE,
                plaintext = utf8,
                namespace = namespace,
                keyId = keyId,
                alias = alias,
                requireUserAuth = requireUserAuth,
                cipherOverride = cipherOverride,
            )
        } finally {
            utf8.fill(0)
        }
    }

    fun unsealPassphrase(
        sealed: BiometricSealedEnvelope,
        cipherOverride: Cipher? = null,
    ): ByteArray = unsealBytesInternal(
        purpose = PURPOSE_PASSPHRASE,
        sealed = sealed,
        minPlainBytes = 1,
        maxPlainBytes = KdfSpec.MAX_PASSWORD_UTF8_BYTES,
        cipherOverride = cipherOverride,
    )

    private fun sealBytesInternal(
        purpose: String,
        plaintext: ByteArray,
        namespace: String,
        keyId: String,
        alias: String,
        requireUserAuth: Boolean,
        cipherOverride: Cipher?,
    ): BiometricSealedEnvelope {
        requireUuid(namespace, "namespace")
        requireUuid(keyId, "keyId")
        val cipher = cipherOverride ?: createEncryptCipher(alias = alias, requireUserAuth = requireUserAuth)
            ?: throw CryptoPolicyException("POLICY_DENIED")
        return try {
            val iv = cipher.iv ?: throw CryptoPolicyException("POLICY_DENIED")
            if (iv.size != IV_BYTES) throw CryptoPolicyException("POLICY_DENIED")
            cipher.updateAAD(aadFor(purpose, namespace, keyId, alias))
            val encrypted = cipher.doFinal(plaintext)
            BiometricSealedEnvelope(
                alias = alias,
                namespace = namespace,
                keyId = keyId,
                iv = Base64UrlCodec.encode(iv),
                ciphertext = Base64UrlCodec.encode(encrypted),
            )
        } catch (e: CryptoPolicyException) {
            throw e
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        }
    }

    private fun unsealBytesInternal(
        purpose: String,
        sealed: BiometricSealedEnvelope,
        minPlainBytes: Int,
        maxPlainBytes: Int,
        cipherOverride: Cipher?,
    ): ByteArray {
        val cipher = cipherOverride ?: createDecryptCipher(sealed)
            ?: throw CryptoPolicyException("POLICY_DENIED")
        var ciphertext: ByteArray? = null
        return try {
            val decoded = Base64UrlCodec.decode(
                sealed.ciphertext,
                minPlainBytes + GCM_TAG_BYTES,
                maxPlainBytes + GCM_TAG_BYTES,
            ).also { ciphertext = it }
            cipher.updateAAD(aadFor(purpose, sealed.namespace, sealed.keyId, sealed.alias))
            val plain = cipher.doFinal(decoded)
            if (plain.size !in minPlainBytes..maxPlainBytes) {
                plain.fill(0)
                throw CryptoPolicyException("POLICY_DENIED")
            }
            plain
        } catch (e: CryptoPolicyException) {
            throw e
        } catch (_: Exception) {
            throw CryptoPolicyException("POLICY_DENIED")
        } finally {
            ciphertext?.fill(0)
        }
    }

    private fun getOrCreateKey(
        alias: String,
        requireUserAuth: Boolean,
        forceRecreate: Boolean = false,
    ): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        if (!forceRecreate) {
            val existing = ks.getKey(alias, null) as? SecretKey
            if (existing != null) {
                val authMatches = runCatching {
                    val factory = SecretKeyFactory.getInstance(existing.algorithm, ANDROID_KEYSTORE)
                    val info = factory.getKeySpec(existing, KeyInfo::class.java) as KeyInfo
                    info.isUserAuthenticationRequired == requireUserAuth
                }.getOrDefault(false)
                if (authMatches) {
                    return existing
                }
            }
        }
        if (ks.containsAlias(alias)) {
            ks.deleteEntry(alias)
        }

        val builder = KeyGenParameterSpec.Builder(
            alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)

        if (requireUserAuth) {
            builder.setUserAuthenticationRequired(true)
            builder.setInvalidatedByBiometricEnrollment(true)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
            } else {
                @Suppress("DEPRECATION")
                builder.setUserAuthenticationValidityDurationSeconds(-1)
            }
        }

        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        generator.init(builder.build())
        return generator.generateKey()
    }

    internal fun aadFor(purpose: String, namespace: String, keyId: String, alias: String): ByteArray =
        """[1,"$purpose","$namespace","$keyId","$alias"]""".toByteArray(Charsets.UTF_8)
}
