package com.vaultlens.core.crypto

import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.atomic.AtomicLong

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
        val coordinator = VaultLockCoordinator(
            vaultSession = session,
            scope = backgroundScope,
            idleTimeoutMs = 5_000L,
            nowElapsedMs = { clock.get() },
            onEpochBump = { epochBumps.incrementAndGet() },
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
        advanceUntilIdle()
        assertFalse(session.isUnlocked.value)
        assertFalse(coordinator.requireSecureWindow.value)
        assertEquals(2L, epochBumps.get())
    }
}
