package com.vaultlens.core.crypto

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.async
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.atomic.AtomicLong
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.spec.GCMParameterSpec

@OptIn(ExperimentalCoroutinesApi::class)
class VaultSessionTest {

    private fun makeEnvelope(): KeyEnvelope =
        KeyEnvelopeService.createKeyEnvelope("correct-horse-battery", "11111111-1111-4111-8111-111111111111")

    @Test
    fun `unlock, manual lock, and stale async scope rejection`() = runTest {
        val envelope = makeEnvelope()
        val session = VaultSession()
        val profileId = "22222222-2222-4222-8222-222222222222"

        val access = session.unlock(
            profileId = profileId,
            password = "correct-horse-battery",
            envelope = envelope,
            policyEpoch = 1L,
            nowMs = 10_000L,
        )
        assertTrue(session.isUnlocked.value)
        assertNotNull(session.currentAccess(1L))
        assertNull(session.currentAccess(2L)) // epoch mismatch rejected
        assertTrue(session.isCurrent(access, 1L))

        // Lock cancels job and invalidates active scope
        session.lock(LockReason.MANUAL)
        assertFalse(session.isUnlocked.value)
        assertTrue(access.job.isCancelled)
        assertFalse(session.isCurrent(access, 1L))
        assertNull(session.currentAccess(1L))
    }

    @Test
    fun `wrong password enforces exponential backoff rate limiting`() = runTest {
        val envelope = makeEnvelope()
        val session = VaultSession()
        val profileId = "22222222-2222-4222-8222-222222222222"

        var failed = false
        try {
            session.unlock(profileId, "wrong", envelope, 1L, nowMs = 1_000L)
        } catch (e: CryptoPolicyException) {
            failed = e.message == "POLICY_DENIED"
        }
        assertTrue(failed)

        // Attempt during 500ms backoff fails closed even with correct password
        var rateLimited = false
        try {
            session.unlock(profileId, "correct-horse-battery", envelope, 1L, nowMs = 1_200L)
        } catch (e: CryptoPolicyException) {
            rateLimited = e.message == "POLICY_DENIED"
        }
        assertTrue(rateLimited)

        // Succeeds once backoff window expires
        val access = session.unlock(profileId, "correct-horse-battery", envelope, 1L, nowMs = 1_600L)
        assertTrue(session.isCurrent(access, 1L))
    }

    @Test
    fun `coordinator tracks requireSecureWindow, idle timeout, and ON_STOP background lock`() = runTest {
        val envelope = makeEnvelope()
        val session = VaultSession()
        val clock = AtomicLong(1_000L)
        val epochBumps = AtomicLong(0L)
        val bumpObserved = CompletableDeferred<Long>()
        val coordinator = VaultLockCoordinator(
            vaultSession = session,
            scope = backgroundScope,
            idleTimeoutMs = 5_000L,
            nowElapsedMs = { clock.get() },
            onEpochBump = {
                val next = epochBumps.incrementAndGet()
                if (next == 2L) bumpObserved.complete(next)
                next
            },
        )

        assertFalse(coordinator.requireSecureWindow.value)
        coordinator.setSecretRevealed(true)
        assertTrue(coordinator.requireSecureWindow.value)
        coordinator.setSecretRevealed(false)
        assertFalse(coordinator.requireSecureWindow.value)

        session.unlock("22222222-2222-4222-8222-222222222222", "correct-horse-battery", envelope, 1L, nowMs = 1_000L)
        coordinator.onUserActivity()
        assertTrue(coordinator.requireSecureWindow.value)

        // Idle timeout triggers auto-lock and bumps epoch
        clock.set(6_500L)
        assertTrue(coordinator.checkIdleTimeout())
        assertFalse(session.isUnlocked.value)
        assertFalse(coordinator.requireSecureWindow.value)
        assertEquals(1L, epochBumps.get())

        // Re-unlock and simulate Lifecycle ON_STOP
        session.unlock("22222222-2222-4222-8222-222222222222", "correct-horse-battery", envelope, 2L, nowMs = 7_000L)
        assertTrue(coordinator.requireSecureWindow.value)
        val owner = object : LifecycleOwner {
            val reg = LifecycleRegistry.createUnsafe(this)
            override val lifecycle: Lifecycle get() = reg
        }
        coordinator.onStateChanged(owner, Lifecycle.Event.ON_STOP)
        assertFalse(session.isUnlocked.value)
        assertFalse(coordinator.requireSecureWindow.value)
        advanceUntilIdle()
        withContext(Dispatchers.Default) {
            withTimeout(5_000L) { bumpObserved.await() }
        }
        assertEquals(2L, epochBumps.get())

        // Backgrounding or screen-off while already locked & unrevealed must NOT bump epoch
        coordinator.onStateChanged(owner, Lifecycle.Event.ON_STOP)
        coordinator.onScreenOff()
        advanceUntilIdle()
        assertEquals(2L, epochBumps.get())
    }

    @Test
    fun `unlock after long lock-screen idle refreshes activity timer`() = runTest {
        val envelope = makeEnvelope()
        val session = VaultSession()
        val clock = AtomicLong(1_000L)
        val coordinator = VaultLockCoordinator(
            vaultSession = session,
            scope = backgroundScope,
            idleTimeoutMs = 5_000L,
            nowElapsedMs = { clock.get() },
        )

        // User stays on lock screen for 20s before unlocking
        clock.set(21_000L)
        session.unlock("22222222-2222-4222-8222-222222222222", "correct-horse-battery", envelope, 1L, nowMs = 21_000L)
        assertFalse(coordinator.checkIdleTimeout())
        assertTrue(session.isUnlocked.value)

        // Locks only after full 5s idle window post-unlock
        clock.set(26_500L)
        assertTrue(coordinator.checkIdleTimeout())
        assertFalse(session.isUnlocked.value)
    }

    @Test
    fun `portable encrypted vault archive exports zero plaintext and restores across profiles`() = runTest {
        val sourceNamespace = "11111111-1111-4111-8111-111111111111"
        val sourceProfileId = "22222222-2222-4222-8222-222222222222"
        val destNamespace = "33333333-3333-4333-8333-333333333333"
        val destProfileId = "44444444-4444-4444-8444-444444444444"

        val sourceEnvelope = KeyEnvelopeService.createKeyEnvelope("archive-pass-123", sourceNamespace)
        val sourceSession = VaultSession()
        val sourceAccess = sourceSession.unlock(sourceProfileId, "archive-pass-123", sourceEnvelope, 1L)
        val cipher = VaultCipher(
            object : KeyUsageBudget {
                private val count = AtomicLong(0L)
                override suspend fun reserve(
                    profileId: String,
                    namespace: String,
                    keyId: String,
                    policyEpoch: Long,
                    isCancelled: () -> Boolean,
                ): Long = count.incrementAndGet()
            }
        )

        val notePkg = VaultPackage(
            value = VaultPackageEntry(
                metadata = RecordMetadata(
                    id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                    profileId = sourceProfileId,
                    revision = 1L,
                    kind = RecordKind.NOTE,
                    policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.NEVER, SyncPolicy.NEVER, 1L),
                    createdAt = "2026-11-29T10:00:00Z",
                    updatedAt = "2026-11-29T10:00:00Z",
                    state = RecordState.ACTIVE,
                    origin = RecordOrigin.CAPTURED,
                ),
                title = "Passport Renewal Note",
                tags = listOf("travel"),
                capturedAt = "2026-11-29T10:00:00Z",
                text = "Appointment code 987654 at embassy",
            )
        )
        val secretPkg = VaultPackage(
            value = VaultPackageEntry(
                metadata = RecordMetadata(
                    id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                    profileId = sourceProfileId,
                    revision = 2L,
                    kind = RecordKind.SECRET,
                    policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.NEVER, 1L),
                    createdAt = "2026-11-29T10:05:00Z",
                    updatedAt = "2026-11-29T10:05:00Z",
                    state = RecordState.ACTIVE,
                    origin = RecordOrigin.CAPTURED,
                ),
                title = "Master Recovery PIN",
                capturedAt = "2026-11-29T10:05:00Z",
                text = "super-secret-recovery-pin-42",
            )
        )

        val sealedNote = VaultPackageCodec.sealPackage(cipher, sourceAccess, notePkg)
        val sealedSecret = VaultPackageCodec.sealPackage(cipher, sourceAccess, secretPkg)

        val archiveJson = VaultBackupArchiveCodec.encodeRawEnvelopes(
            namespace = sourceNamespace,
            keyEnvelope = sourceEnvelope,
            rawEnvelopes = listOf(
                (notePkg.value.metadata.id to 1L) to sealedNote,
                (secretPkg.value.metadata.id to 2L) to sealedSecret,
            ),
            exportedAt = "2026-11-29T10:10:00Z",
        )

        // Zero plaintext leakage check
        assertFalse(archiveJson.contains("Passport Renewal Note"))
        assertFalse(archiveJson.contains("super-secret-recovery-pin-42"))
        assertFalse(archiveJson.contains("archive-pass-123"))

        // Wrong passphrase fails closed
        val wrongPass = assertThrows(CryptoPolicyException::class.java) {
            VaultBackupArchiveCodec.decodeAndVerifyArchive(archiveJson, "wrong-pass", destProfileId)
        }
        assertEquals("POLICY_DENIED", wrongPass.message)

        // Tampered ID inside archive fails AAD verification
        val tamperedJson = archiveJson.replace(
            "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        )
        val tamperedErr = assertThrows(CryptoPolicyException::class.java) {
            VaultBackupArchiveCodec.decodeAndVerifyArchive(tamperedJson, "archive-pass-123", destProfileId)
        }
        assertEquals("POLICY_DENIED", tamperedErr.message)

        // Restore into a brand-new phone/profile session
        val destEnvelope = KeyEnvelopeService.createKeyEnvelope("new-device-pass", destNamespace)
        val destSession = VaultSession()
        val destAccess = destSession.unlock(destProfileId, "new-device-pass", destEnvelope, 1L)

        val restored = VaultBackupArchiveCodec.restoreArchiveIntoSession(
            cipher = cipher,
            access = destAccess,
            jsonString = "\uFEFF$archiveJson\n",
            passphrase = "archive-pass-123",
        )
        assertEquals(2, restored.size)
        restored.forEach { (pkg, reSealedBytes) ->
            assertEquals(destProfileId, pkg.value.metadata.profileId)
            val reopened = VaultPackageCodec.openPackage(destAccess, pkg.value.metadata.id, pkg.value.metadata.revision, reSealedBytes)
            assertEquals(pkg.value.text, reopened.value.text)
            assertEquals(destProfileId, reopened.value.metadata.profileId)
        }
    }

    @Test
    fun `biometric keystore reports unsupported on JVM and supports crypto-object DEK wrapping`() = runTest {
        // On plain JVM unit tests, AndroidKeyStore is absent and fails gracefully
        assertFalse(VaultBiometricKeyStore.isSupported())
        assertNull(VaultBiometricKeyStore.createEncryptCipher())

        val envelope = makeEnvelope()
        val session = VaultSession()
        val profileId = "22222222-2222-4222-8222-222222222222"
        val access = session.unlock(profileId, "correct-horse-battery", envelope, 1L, nowMs = 1_000L)

        // Without cipherOverride on JVM, sealing fails closed with POLICY_DENIED
        var deniedOnJvm = false
        try {
            session.sealBiometricQuickUnlock(access)
        } catch (e: CryptoPolicyException) {
            deniedOnJvm = e.message == "POLICY_DENIED"
        }
        assertTrue(deniedOnJvm)

        // Simulate a hardware-backed Cipher passed by BiometricPrompt.CryptoObject
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        val hardwareKey = keyGen.generateKey()
        val encCipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, hardwareKey) }
        val sealedBio = session.sealBiometricQuickUnlock(access, cipherOverride = encCipher)

        session.lock(LockReason.MANUAL)
        assertFalse(session.isUnlocked.value)

        // Unlock using matching decrypt cipher succeeds and verifies KeyEnvelope canary
        val iv = Base64UrlCodec.decode(sealedBio.iv, 12, 12)
        val decCipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(Cipher.DECRYPT_MODE, hardwareKey, GCMParameterSpec(128, iv))
        }
        val bioAccess = session.unlockWithBiometric(
            profileId = profileId,
            sealed = sealedBio,
            envelope = envelope,
            policyEpoch = 2L,
            cipherOverride = decCipher,
            nowMs = 2_000L,
        )
        assertTrue(session.isUnlocked.value)
        assertTrue(session.isCurrent(bioAccess, 2L))
        assertArrayEquals(access.dek.key.encoded, bioAccess.dek.key.encoded)

        // Wrong KeyEnvelope (canary mismatch) fails closed and triggers backoff
        val otherEnvelope = KeyEnvelopeService.createKeyEnvelope("other-pass", envelope.namespace)
        val decCipher2 = Cipher.getInstance("AES/GCM/NoPadding").apply {
            init(Cipher.DECRYPT_MODE, hardwareKey, GCMParameterSpec(128, iv))
        }
        var canaryFailed = false
        try {
            session.unlockWithBiometric(
                profileId = profileId,
                sealed = sealedBio,
                envelope = otherEnvelope,
                policyEpoch = 2L,
                cipherOverride = decCipher2,
                nowMs = 3_000L,
            )
        } catch (e: CryptoPolicyException) {
            canaryFailed = e.message == "POLICY_DENIED"
        }
        assertTrue(canaryFailed)
        assertEquals(500L, session.remainingLockoutMs(nowMs = 3_000L))
    }

    @Test
    fun `direct vaultSession lock clears secretRevealed and openPackage normalizes malformed input`() = runTest {
        val envelope = makeEnvelope()
        val session = VaultSession()
        var elapsedMs = 1_000L
        val coordinator = VaultLockCoordinator(
            vaultSession = session,
            scope = backgroundScope,
            idleTimeoutMs = 5_000L,
            nowElapsedMs = { elapsedMs },
        )
        val profileId = "22222222-2222-4222-8222-222222222222"
        val access = session.unlock(profileId, "correct-horse-battery", envelope, 1L, nowMs = 1_000L)
        coordinator.setSecretRevealed(true)
        assertTrue(coordinator.requireSecureWindow.value)

        session.lock(LockReason.MANUAL)
        assertFalse(coordinator.requireSecureWindow.value)
        assertFalse(coordinator.checkIdleTimeout())

        val badErr = assertThrows(CryptoPolicyException::class.java) {
            VaultPackageCodec.openPackage(
                access = access,
                id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                revision = 1L,
                sealedBytes = "not-valid-json".toByteArray(),
            )
        }
        assertEquals("INVALID_INPUT", badErr.message)

        // Default nowElapsedMs works safely on plain JVM without Android SystemClock
        val defaultClockCoordinator = VaultLockCoordinator(vaultSession = session, scope = backgroundScope)
        defaultClockCoordinator.onUserActivity()

        // KeyDerivation zeroes caller byte array even when early validation rejects oversized input
        val oversizedPass = ByteArray(KdfSpec.MAX_PASSWORD_UTF8_BYTES + 8) { 0x41 }
        assertThrows(IllegalArgumentException::class.java) {
            KeyDerivation.deriveKekFromBytes(oversizedPass, envelope.kdf)
        }
        assertTrue(oversizedPass.all { it == 0.toByte() })

        // BiometricSealedEnvelope rejects unsafe alias characters
        assertThrows(IllegalArgumentException::class.java) {
            BiometricSealedEnvelope(
                alias = "../unsafe/alias",
                namespace = envelope.namespace,
                keyId = envelope.keyId,
                iv = "AAAAAAAAAAAAAAAA",
                ciphertext = "AAAAAAAAAAAAAAAAAAAAAA",
            )
        }
    }

    @Test
    fun `ON_STOP and onScreenOff abort in-flight PBKDF2 unlock without bumping epoch`() = runTest {
        val envelope = makeEnvelope()
        val profileId = "22222222-2222-4222-8222-222222222222"
        val owner = object : LifecycleOwner {
            val reg = LifecycleRegistry.createUnsafe(this)
            override val lifecycle: Lifecycle get() = reg
        }

        var started = CompletableDeferred<Unit>()
        var releaseKdf = CompletableDeferred<Unit>()
        val session = VaultSession { password, env, readOnly ->
            started.complete(Unit)
            releaseKdf.await()
            if (readOnly) {
                KeyEnvelopeService.unlockReadOnlyKey(password, env, env.namespace, env.keyId)
            } else {
                KeyEnvelopeService.unlockKeyEnvelope(password, env, env.namespace, env.keyId)
            }
        }
        val epochBumps = AtomicLong(0L)
        val coordinator = VaultLockCoordinator(
            vaultSession = session,
            scope = backgroundScope,
            onEpochBump = { epochBumps.incrementAndGet() },
        )

        // 1. ON_STOP during in-flight unlock aborts unlock and does NOT bump epoch
        val unlockJob1 = async {
            runCatching {
                session.unlock(profileId, "correct-horse-battery", envelope, policyEpoch = 1L, nowMs = 1_000L)
            }
        }
        started.await()
        coordinator.onStateChanged(owner, Lifecycle.Event.ON_STOP)
        releaseKdf.complete(Unit)

        val err1 = unlockJob1.await().exceptionOrNull()
        assertTrue(err1 is CryptoPolicyException && err1.message == "POLICY_DENIED")
        assertFalse(session.isUnlocked.value)
        assertNull(session.currentAccess(1L))
        assertEquals(0L, epochBumps.get())

        // 2. onScreenOff() during in-flight unlock also aborts unlock without bumping epoch
        started = CompletableDeferred()
        releaseKdf = CompletableDeferred()
        val unlockJob2 = async {
            runCatching {
                session.unlock(profileId, "correct-horse-battery", envelope, policyEpoch = 1L, nowMs = 2_000L)
            }
        }
        started.await()
        coordinator.onScreenOff()
        releaseKdf.complete(Unit)

        val err2 = unlockJob2.await().exceptionOrNull()
        assertTrue(err2 is CryptoPolicyException && err2.message == "POLICY_DENIED")
        assertFalse(session.isUnlocked.value)
        assertEquals(0L, epochBumps.get())

        // 3. Subsequent uninterrupted unlock succeeds normally (aborted attempt did not trigger backoff)
        started = CompletableDeferred()
        releaseKdf = CompletableDeferred<Unit>().apply { complete(Unit) }
        val access = session.unlock(profileId, "correct-horse-battery", envelope, policyEpoch = 1L, nowMs = 2_050L)
        assertTrue(session.isUnlocked.value)
        assertTrue(session.isCurrent(access, 1L))
    }

    @Test
    fun `rebindPolicyEpoch and rebindActivePolicyEpoch update live scope epoch safely`() = runTest {
        val envelope = makeEnvelope()
        val session = VaultSession()
        val profileId = "22222222-2222-4222-8222-222222222222"
        val otherProfileId = "33333333-3333-4333-8333-333333333333"

        val access = session.unlock(profileId, "correct-horse-battery", envelope, policyEpoch = 1L, nowMs = 1_000L)
        assertTrue(session.isCurrent(access, 1L))

        // Mismatched expectedOldEpoch or profileId returns null without mutating epoch
        assertNull(session.rebindPolicyEpoch(access, expectedOldEpoch = 99L, newPolicyEpoch = 2L))
        assertNull(session.rebindActivePolicyEpoch(otherProfileId, expectedOldEpoch = 1L, newPolicyEpoch = 2L))
        assertEquals(1L, access.policyEpoch)

        // Matching rebindPolicyEpoch updates policyEpoch in place
        val rebound = session.rebindPolicyEpoch(access, expectedOldEpoch = 1L, newPolicyEpoch = 2L)
        assertNotNull(rebound)
        assertEquals(2L, access.policyEpoch)
        assertFalse(session.isCurrent(access, 1L))
        assertTrue(session.isCurrent(access, 2L))
        assertNotNull(session.currentAccess(2L))

        // Matching rebindActivePolicyEpoch updates to epoch 3
        val reboundActive = session.rebindActivePolicyEpoch(profileId, expectedOldEpoch = 2L, newPolicyEpoch = 3L)
        assertNotNull(reboundActive)
        assertEquals(3L, access.policyEpoch)
        assertTrue(session.isCurrent(access, 3L))

        // After lock(), rebind fails closed with null
        session.lock(LockReason.MANUAL)
        assertNull(session.rebindPolicyEpoch(access, expectedOldEpoch = 3L, newPolicyEpoch = 4L))
        assertNull(session.rebindActivePolicyEpoch(profileId, expectedOldEpoch = 3L, newPolicyEpoch = 4L))
    }
}
