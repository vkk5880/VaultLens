package com.vaultlens.core.sync

import android.content.Context
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.room.Room
import com.google.firebase.auth.FirebaseAuthUserCollisionException
import com.vaultlens.core.policy.DeviceOnlyStore
import com.vaultlens.core.policy.EffectKind
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.storage.NormalRecordEntity
import com.vaultlens.core.storage.OutboxEntity
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicInteger

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AccountScopeTest {

    private lateinit var db: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var epochStore: PolicyEpochStore
    private lateinit var deviceOnlyStore: DeviceOnlyStore
    private lateinit var accountScopeManager: AccountScopeManager
    private lateinit var broker: NetworkAdmissionBroker
    private val clearedKeyCount = AtomicInteger(0)

    private val profileId = "11111111-1111-4111-8111-111111111111"

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        writerLock = ProfileWriterLock()
        epochStore = PolicyEpochStore(db, writerLock)
        deviceOnlyStore = DeviceOnlyStore(db, writerLock)
        accountScopeManager = AccountScopeManager(
            initialProfileId = profileId,
            db = db,
            writerLock = writerLock,
            epochStore = epochStore,
            onClearSyncKeys = { clearedKeyCount.incrementAndGet() },
        )
        broker = NetworkAdmissionBroker(
            deviceOnlyStore = deviceOnlyStore,
            epochStore = epochStore,
            accountGenerationProvider = { accountScopeManager.currentGeneration() },
        )
    }

    @After
    fun tearDown() {
        db.close()
    }

    private fun mintAccountGrant(opId: String): EffectRequest = EffectRequest.mint(
        operationId = opId,
        profileId = profileId,
        policyEpoch = epochStore.epoch.value,
        accountGeneration = accountScopeManager.currentGeneration(),
        unlockGeneration = 0L,
        effectKind = EffectKind.ACCOUNT_SELECT,
        humanConfirmed = true,
    )

    @Test
    fun `DeviceOnly blocks Google sign-in and anonymous users are rejected`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        deviceOnlyStore.load()

        var authCalled = false
        val port = object : CredentialAuthPort {
            override suspend fun requestGoogleIdToken(activityContext: Context, serverClientId: String): String {
                authCalled = true
                return "id-token"
            }

            override suspend fun signInFirebaseWithGoogleToken(idToken: String) =
                AuthenticatedGoogleUser("uid-anon", "anonymous", isAnonymous = true)

            override suspend fun clearCredentialAndSignOut(context: Context) {}
        }
        val adapter = GoogleCredentialAuthAdapter(broker, accountScopeManager, port)

        var blocked = false
        try {
            adapter.signIn(ctx, "web-client-id", mintAccountGrant("22222222-2222-4222-8222-222222222222"))
        } catch (e: PolicyDeniedException) {
            blocked = e.message == "POLICY_DENIED"
        }
        assertTrue(blocked)
        assertFalse(authCalled)

        // Enable online, test anonymous user rejection
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
        val outcome = adapter.signIn(ctx, "web-client-id", mintAccountGrant("33333333-3333-4333-8333-333333333333"))
        assertEquals(GoogleSignInOutcome.Denied("POLICY_DENIED"), outcome)
        assertFalse(accountScopeManager.state.value.isSignedIn)
    }

    @Test
    fun `sign-in leaves sync opt-ins OFF, account switch quarantines outbox, and collision preserves local data`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)

        // Seed local guest record and pending outbox row
        db.normalRecordDao().upsert(
            NormalRecordEntity(
                profileId = profileId,
                id = "44444444-4444-4444-8444-444444444444",
                revision = 1L,
                kind = "note",
                title = "Local guest note",
                storageTier = "NORMAL",
                egressPolicy = "NEVER",
                syncPolicy = "NEVER",
                policyVersion = 1L,
                policyEpoch = 1L,
                recordJson = "{}",
                payloadBytes = 2L,
                updatedAt = "2026-11-28T12:00:00.000Z",
            )
        )

        var activeUid = "uid-alice"
        var simulateCollision = false
        var simulateCancel = false
        val port = object : CredentialAuthPort {
            override suspend fun requestGoogleIdToken(activityContext: Context, serverClientId: String): String {
                if (simulateCancel) throw GetCredentialCancellationException()
                return "tok-$activeUid"
            }

            override suspend fun signInFirebaseWithGoogleToken(idToken: String): AuthenticatedGoogleUser {
                if (simulateCollision) throw FirebaseAuthUserCollisionException("ERROR_ACCOUNT_EXISTS", "collision")
                return AuthenticatedGoogleUser(activeUid, "google.com", isAnonymous = false)
            }

            override suspend fun clearCredentialAndSignOut(context: Context) {}
        }
        val adapter = GoogleCredentialAuthAdapter(broker, accountScopeManager, port)

        val res1 = adapter.signIn(ctx, "web-client-id", mintAccountGrant("55555555-5555-4555-8555-555555555555"))
        assertTrue(res1 is GoogleSignInOutcome.Authenticated)
        assertEquals("uid-alice", accountScopeManager.state.value.uid)
        assertEquals(1L, accountScopeManager.state.value.accountGeneration)
        // Opt-in toggles MUST remain OFF by default after sign-in
        assertFalse(accountScopeManager.state.value.normalSyncOptIn)
        assertFalse(accountScopeManager.state.value.vaultSyncOptIn)

        accountScopeManager.setNormalSyncOptIn(true)
        assertTrue(accountScopeManager.state.value.normalSyncOptIn)
        db.outboxDao().upsert(
            OutboxEntity(profileId, "66666666-6666-4666-8666-666666666666", "44444444-4444-4444-8444-444444444444", "NORMAL", "pending", 0, null, "{}")
        )

        // Switching UID bumps generation/epoch, clears keys, quarantines old outbox, resets opt-ins
        activeUid = "uid-bob"
        val res2 = adapter.signIn(ctx, "web-client-id", mintAccountGrant("77777777-7777-4777-8777-777777777777"))
        assertTrue(res2 is GoogleSignInOutcome.Authenticated)
        assertEquals("uid-bob", accountScopeManager.state.value.uid)
        assertEquals(2L, accountScopeManager.state.value.accountGeneration)
        assertFalse(accountScopeManager.state.value.normalSyncOptIn)
        assertEquals(1, clearedKeyCount.get())
        assertEquals("quarantined", db.outboxDao().listByProfile(profileId).single().state)
        assertNotNull(db.normalRecordDao().getById(profileId, "44444444-4444-4444-8444-444444444444"))

        // Collision preserves local guest data without merge
        simulateCollision = true
        val resCol = adapter.signIn(ctx, "web-client-id", mintAccountGrant("88888888-8888-4888-8888-888888888888"))
        assertEquals(GoogleSignInOutcome.CollisionPreservedLocal, resCol)

        simulateCollision = false
        simulateCancel = true
        val resCancel = adapter.signIn(ctx, "web-client-id", mintAccountGrant("99999999-9999-4999-8999-999999999999"))
        assertEquals(GoogleSignInOutcome.Cancelled, resCancel)

        adapter.signOut(ctx)
        assertNull(accountScopeManager.state.value.uid)
        assertEquals(3L, accountScopeManager.state.value.accountGeneration)
    }
}
