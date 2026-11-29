package com.vaultlens.core.sync

import android.content.Context
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.NoCredentialException
import androidx.room.Room
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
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
        var activeEmail = "alice@vaultlens.dev"
        var activeDisplayName = "Alice Carter"
        var simulateCollision = false
        var simulateCancel = false
        val port = object : CredentialAuthPort {
            override suspend fun requestGoogleIdToken(activityContext: Context, serverClientId: String): String {
                if (simulateCancel) throw GetCredentialCancellationException()
                return "tok-$activeUid"
            }

            override suspend fun signInFirebaseWithGoogleToken(idToken: String): AuthenticatedGoogleUser {
                if (simulateCollision) throw FirebaseAuthUserCollisionException("ERROR_ACCOUNT_EXISTS", "collision")
                return AuthenticatedGoogleUser(
                    uid = activeUid,
                    providerId = "google.com",
                    isAnonymous = false,
                    email = activeEmail,
                    displayName = activeDisplayName,
                )
            }

            override suspend fun clearCredentialAndSignOut(context: Context) {}
        }
        val adapter = GoogleCredentialAuthAdapter(broker, accountScopeManager, port)

        val res1 = adapter.signIn(ctx, "web-client-id", mintAccountGrant("55555555-5555-4555-8555-555555555555"))
        assertTrue(res1 is GoogleSignInOutcome.Authenticated)
        assertEquals("uid-alice", accountScopeManager.state.value.uid)
        assertEquals("alice@vaultlens.dev", accountScopeManager.state.value.email)
        assertEquals("Alice Carter", accountScopeManager.state.value.displayName)
        assertEquals("alice@vaultlens.dev", accountScopeManager.state.value.accountLabel)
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
        activeEmail = "bob@vaultlens.dev"
        activeDisplayName = "Bob Builder"
        val res2 = adapter.signIn(ctx, "web-client-id", mintAccountGrant("77777777-7777-4777-8777-777777777777"))
        assertTrue(res2 is GoogleSignInOutcome.Authenticated)
        assertEquals("uid-bob", accountScopeManager.state.value.uid)
        assertEquals("bob@vaultlens.dev", accountScopeManager.state.value.email)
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
        assertNull(accountScopeManager.state.value.email)
        assertEquals(3L, accountScopeManager.state.value.accountGeneration)
    }

    @Test
    fun `persisted Google identity, sync opt-in, and monotonic generation survive cold app restart`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)

        var currentLiveUser: AuthenticatedGoogleUser? = null
        val port = object : CredentialAuthPort {
            override suspend fun requestGoogleIdToken(activityContext: Context, serverClientId: String): String =
                "tok-alice"

            override suspend fun signInFirebaseWithGoogleToken(idToken: String): AuthenticatedGoogleUser =
                AuthenticatedGoogleUser(
                    uid = "uid-alice",
                    providerId = "google.com",
                    isAnonymous = false,
                    email = "alice@vaultlens.dev",
                    displayName = "Alice",
                )

            override suspend fun clearCredentialAndSignOut(context: Context) {
                currentLiveUser = null
            }

            override fun currentFirebaseUser(): AuthenticatedGoogleUser? = currentLiveUser
        }
        val adapter = GoogleCredentialAuthAdapter(broker, accountScopeManager, port)

        val authRes = adapter.signIn(ctx, "web-client-id", mintAccountGrant("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"))
        assertTrue(authRes is GoogleSignInOutcome.Authenticated)
        accountScopeManager.setNormalSyncOptIn(true)

        // Simulate full app process restart against the same Room DB while DeviceOnly / Firebase is inert
        val restartedEpochStore = PolicyEpochStore(db, writerLock).also { it.load() }
        val restartedManager = AccountScopeManager(
            initialProfileId = profileId,
            db = db,
            writerLock = writerLock,
            epochStore = restartedEpochStore,
        )
        val restartedAdapter = GoogleCredentialAuthAdapter(broker, restartedManager, port)

        val restoredInert = restartedAdapter.restorePersistedSession()
        assertTrue(restoredInert.isSignedIn)
        assertEquals("uid-alice", restoredInert.uid)
        assertEquals("alice@vaultlens.dev", restoredInert.email)
        assertEquals("Alice", restoredInert.displayName)
        assertEquals("alice@vaultlens.dev", restoredInert.accountLabel)
        assertTrue(restoredInert.normalSyncOptIn)
        assertEquals(1L, restoredInert.accountGeneration)

        // When Firebase Auth is active for the same UID, metadata refreshes without resetting opt-in
        currentLiveUser = AuthenticatedGoogleUser(
            uid = "uid-alice",
            providerId = "google.com",
            isAnonymous = false,
            email = "alice.updated@vaultlens.dev",
            displayName = "Alice Updated",
        )
        val refreshed = restartedAdapter.restorePersistedSession()
        assertEquals("alice.updated@vaultlens.dev", refreshed.email)
        assertEquals("Alice Updated", refreshed.displayName)
        assertTrue(refreshed.normalSyncOptIn)

        // Sign out clears persisted identity & opt-in while preserving monotonic generation across restarts
        restartedAdapter.signOut(ctx)
        val thirdManager = AccountScopeManager(
            initialProfileId = profileId,
            db = db,
            writerLock = writerLock,
            epochStore = restartedEpochStore,
        )
        val afterSignOut = thirdManager.loadPersistedAccountState()
        assertFalse(afterSignOut.isSignedIn)
        assertNull(afterSignOut.uid)
        assertNull(afterSignOut.email)
        assertFalse(afterSignOut.normalSyncOptIn)
        assertEquals(2L, afterSignOut.accountGeneration)
    }

    @Test
    fun `requestGoogleIdToken falls back to GetSignInWithGoogleOption on NoCredentialException`() = runTest {
        val observedOptions = mutableListOf<String>()
        val expectedJwt = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJhbGljZSJ9.c2lnbmF0dXJl"
        val validCredentialBundle = GoogleIdTokenCredential.Builder()
            .setId("alice@vaultlens.dev")
            .setIdToken(expectedJwt)
            .build()
            .data

        val token = AndroidCredentialAuthPort.requestGoogleIdTokenWithExecutor(
            serverClientId = "server-client-id.apps.googleusercontent.com",
        ) { request: GetCredentialRequest ->
            val opt = request.credentialOptions.single()
            when (opt) {
                is GetGoogleIdOption -> {
                    observedOptions += "GetGoogleIdOption"
                    throw NoCredentialException("No pre-authorized credential")
                }
                is GetSignInWithGoogleOption -> {
                    observedOptions += "GetSignInWithGoogleOption"
                    validCredentialBundle
                }
                else -> error("Unexpected credential option: $opt")
            }
        }

        assertEquals(expectedJwt, token)
        assertEquals(listOf("GetGoogleIdOption", "GetSignInWithGoogleOption"), observedOptions)

        // User cancellation on primary sheet must NOT trigger a second prompt
        val cancelCalls = mutableListOf<String>()
        var cancelled = false
        try {
            AndroidCredentialAuthPort.requestGoogleIdTokenWithExecutor("server-client-id") { req ->
                cancelCalls += req.credentialOptions.single()::class.java.simpleName
                throw GetCredentialCancellationException("User dismissed")
            }
        } catch (_: GetCredentialCancellationException) {
            cancelled = true
        }
        assertTrue(cancelled)
        assertEquals(listOf("GetGoogleIdOption"), cancelCalls)
    }

    @Test
    fun `restorePersistedSession signs out stale local identity on initialized null or mismatched UID and preserves resolved rows`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)

        var firebaseInitialized = true
        var liveUser: AuthenticatedGoogleUser? = AuthenticatedGoogleUser(
            uid = "uid-alice",
            providerId = "google.com",
            isAnonymous = false,
            email = "alice@vaultlens.dev",
            displayName = "Alice",
        )
        val port = object : CredentialAuthPort {
            override suspend fun requestGoogleIdToken(activityContext: Context, serverClientId: String): String = "tok"
            override suspend fun signInFirebaseWithGoogleToken(idToken: String): AuthenticatedGoogleUser = liveUser!!
            override suspend fun clearCredentialAndSignOut(context: Context) { liveUser = null }
            override fun currentFirebaseUser(): AuthenticatedGoogleUser? = liveUser
            override fun isFirebaseInitialized(): Boolean = firebaseInitialized
        }

        val adapter = GoogleCredentialAuthAdapter(broker, accountScopeManager, port)
        adapter.signIn(ctx, "web-client-id", mintAccountGrant("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"))
        db.outboxDao().upsert(
            OutboxEntity(profileId, "cccccccc-cccc-4ccc-8ccc-cccccccccccc", "44444444-4444-4444-8444-444444444444", "NORMAL", "resolved", 0, null, "{}")
        )
        db.outboxDao().upsert(
            OutboxEntity(profileId, "dddddddd-dddd-4ddd-8ddd-dddddddddddd", "44444444-4444-4444-8444-444444444444", "NORMAL", "pending", 0, null, "{}")
        )

        // Mismatched live Firebase UID reconciles cleanly by signing out stale local state
        liveUser = AuthenticatedGoogleUser("uid-bob", "google.com", isAnonymous = false, "bob@vaultlens.dev", "Bob")
        val afterMismatch = adapter.restorePersistedSession()
        assertFalse(afterMismatch.isSignedIn)
        assertNull(afterMismatch.uid)
        val rows = db.outboxDao().listByProfile(profileId).associateBy { it.operationId }
        assertEquals("resolved", rows["cccccccc-cccc-4ccc-8ccc-cccccccccccc"]?.state)
        assertEquals("quarantined", rows["dddddddd-dddd-4ddd-8ddd-dddddddddddd"]?.state)

        // Sign back in as Alice, then simulate FirebaseAuth initialized with null user -> signs out cleanly
        liveUser = AuthenticatedGoogleUser("uid-alice", "google.com", isAnonymous = false, "alice@vaultlens.dev", "Alice")
        adapter.signIn(ctx, "web-client-id", mintAccountGrant("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"))
        liveUser = null
        firebaseInitialized = true
        val afterNullLive = adapter.restorePersistedSession()
        assertFalse(afterNullLive.isSignedIn)
        assertNull(afterNullLive.uid)
    }

    @Test
    fun `signIn returns Denied cleanly when Firebase is uninitialized or Activity context is missing`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)

        var throwUninitialized = true
        val port = object : CredentialAuthPort {
            override suspend fun requestGoogleIdToken(activityContext: Context, serverClientId: String): String {
                if (!throwUninitialized) {
                    throw IllegalStateException("Activity context required for Credential Manager Sign-In")
                }
                return "id-token"
            }

            override suspend fun signInFirebaseWithGoogleToken(idToken: String): AuthenticatedGoogleUser {
                throw IllegalStateException("FIREBASE_NOT_INITIALIZED")
            }

            override suspend fun clearCredentialAndSignOut(context: Context) {}
        }
        val adapter = GoogleCredentialAuthAdapter(broker, accountScopeManager, port)

        val uninitializedOutcome = adapter.signIn(
            ctx,
            "web-client-id",
            mintAccountGrant("ffffffff-ffff-4fff-8fff-ffffffffffff"),
        )
        assertEquals(GoogleSignInOutcome.Denied("FIREBASE_NOT_INITIALIZED"), uninitializedOutcome)
        assertFalse(accountScopeManager.state.value.isSignedIn)

        throwUninitialized = false
        val missingActivityOutcome = adapter.signIn(
            ctx,
            "web-client-id",
            mintAccountGrant("12121212-1212-4121-8121-121212121212"),
        )
        assertEquals(GoogleSignInOutcome.Denied("CREDENTIAL_FAILED"), missingActivityOutcome)
        assertFalse(accountScopeManager.state.value.isSignedIn)
    }

    @Test
    fun `restorePersistedSession skips Firebase Auth calls when strict Device Only is enabled`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)

        var currentFirebaseUserCalls = 0
        var isFirebaseInitializedCalls = 0
        val port = object : CredentialAuthPort {
            override suspend fun requestGoogleIdToken(activityContext: Context, serverClientId: String): String = "tok"
            override suspend fun signInFirebaseWithGoogleToken(idToken: String): AuthenticatedGoogleUser =
                AuthenticatedGoogleUser("uid-alice", "google.com", isAnonymous = false, "alice@vaultlens.dev", "Alice")
            override suspend fun clearCredentialAndSignOut(context: Context) {}
            override fun currentFirebaseUser(): AuthenticatedGoogleUser? {
                currentFirebaseUserCalls++
                return null
            }
            override fun isFirebaseInitialized(): Boolean {
                isFirebaseInitializedCalls++
                return true
            }
        }
        val signInAdapter = GoogleCredentialAuthAdapter(broker, accountScopeManager, port)
        signInAdapter.signIn(ctx, "web-client-id", mintAccountGrant("13131313-1313-4131-8131-131313131313"))

        // Cold restart with Device Only ON: restorePersistedSession must never touch Firebase Auth
        var strictDeviceOnly = true
        val strictAdapter = GoogleCredentialAuthAdapter(
            broker = broker,
            accountScopeManager = accountScopeManager,
            authPort = port,
            isStrictDeviceOnlyProvider = { strictDeviceOnly },
        )
        val restored = strictAdapter.restorePersistedSession()
        assertTrue(restored.isSignedIn)
        assertEquals("uid-alice", restored.uid)
        assertEquals(0, currentFirebaseUserCalls)
        assertEquals(0, isFirebaseInitializedCalls)
    }
}
