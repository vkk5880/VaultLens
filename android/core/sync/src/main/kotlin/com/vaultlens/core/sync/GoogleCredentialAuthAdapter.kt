package com.vaultlens.core.sync

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.os.Bundle
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GetSignInWithGoogleOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.android.libraries.identity.googleid.GoogleIdTokenParsingException
import com.google.firebase.Firebase
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseException
import com.google.firebase.auth.FirebaseAuthUserCollisionException
import com.google.firebase.auth.FirebaseUser
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.auth.auth
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.ScopedEffect
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

sealed class GoogleSignInOutcome {
    data class Authenticated(val state: AccountScopeState) : GoogleSignInOutcome()
    data object Cancelled : GoogleSignInOutcome()
    data object NoCredentials : GoogleSignInOutcome()
    data object CollisionPreservedLocal : GoogleSignInOutcome()
    data class Denied(
        val reasonCode: String,
        val detailMessage: String? = null,
    ) : GoogleSignInOutcome()
}

data class AuthenticatedGoogleUser(
    val uid: String,
    val providerId: String,
    val isAnonymous: Boolean,
    val email: String? = null,
    val displayName: String? = null,
)

interface CredentialAuthPort {
    suspend fun requestGoogleIdToken(activityContext: Context, serverClientId: String): String
    suspend fun signInFirebaseWithGoogleToken(idToken: String): AuthenticatedGoogleUser
    suspend fun clearCredentialAndSignOut(context: Context)
    fun currentFirebaseUser(): AuthenticatedGoogleUser? = null
    fun isFirebaseInitialized(): Boolean = false
}

object AndroidCredentialAuthPort : CredentialAuthPort {

    internal suspend fun requestGoogleIdTokenWithExecutor(
        serverClientId: String,
        executeRequest: suspend (GetCredentialRequest) -> Bundle,
    ): String {
        val cleanClientId = serverClientId.trim()
        require(cleanClientId.isNotEmpty()) { "INVALID_INPUT" }

        val googleIdOption = GetGoogleIdOption.Builder()
            .setFilterByAuthorizedAccounts(false)
            .setServerClientId(cleanClientId)
            .setAutoSelectEnabled(false)
            .build()
        val primaryRequest = GetCredentialRequest.Builder()
            .addCredentialOption(googleIdOption)
            .build()

        val credentialBundle = try {
            executeRequest(primaryRequest)
        } catch (_: NoCredentialException) {
            // First-time sign-in fallback when Play Services has no cached Google ID credential
            val signInWithGoogleOption = GetSignInWithGoogleOption.Builder(cleanClientId)
                .build()
            val fallbackRequest = GetCredentialRequest.Builder()
                .addCredentialOption(signInWithGoogleOption)
                .build()
            executeRequest(fallbackRequest)
        }

        return try {
            GoogleIdTokenCredential.createFrom(credentialBundle).idToken
        } catch (_: GoogleIdTokenParsingException) {
            throw SecurityException("POLICY_DENIED")
        }
    }

    internal tailrec fun findActivity(context: Context): Activity? = when (context) {
        is Activity -> context
        is ContextWrapper -> {
            val base = context.baseContext
            if (base == null || base === context) null else findActivity(base)
        }
        else -> null
    }

    override suspend fun requestGoogleIdToken(
        activityContext: Context,
        serverClientId: String,
    ): String {
        val activity = findActivity(activityContext)
            ?: throw IllegalStateException("Activity context required for Credential Manager Sign-In")
        val manager = CredentialManager.create(activity)
        return requestGoogleIdTokenWithExecutor(serverClientId) { request ->
            manager.getCredential(activity, request).credential.data
        }
    }

    override suspend fun signInFirebaseWithGoogleToken(idToken: String): AuthenticatedGoogleUser {
        // Inert bootstrap invariant: never touch Firebase.auth when FirebaseApp is uninitialized
        runCatching { FirebaseApp.getInstance() }.getOrNull()
            ?: throw IllegalStateException("FIREBASE_NOT_INITIALIZED")
        val credential = GoogleAuthProvider.getCredential(idToken, null)
        return suspendCancellableCoroutine { cont ->
            Firebase.auth.signInWithCredential(credential)
                .addOnSuccessListener { result ->
                    if (!cont.isActive) return@addOnSuccessListener
                    val user = result.user
                    if (user == null) {
                        cont.resumeWithException(SecurityException("POLICY_DENIED"))
                    } else {
                        cont.resume(extractAuthenticatedUser(user))
                    }
                }
                .addOnFailureListener { exc ->
                    if (cont.isActive) {
                        cont.resumeWithException(exc)
                    }
                }
                .addOnCanceledListener {
                    cont.cancel()
                }
        }
    }

    override fun isFirebaseInitialized(): Boolean =
        runCatching { FirebaseApp.getInstance() }.isSuccess

    override fun currentFirebaseUser(): AuthenticatedGoogleUser? {
        // Inert bootstrap invariant: never initialize FirebaseApp if not already initialized
        runCatching { FirebaseApp.getInstance() }.getOrNull() ?: return null
        val user = runCatching { Firebase.auth.currentUser }.getOrNull() ?: return null
        return extractAuthenticatedUser(user)
    }

    override suspend fun clearCredentialAndSignOut(context: Context) {
        kotlinx.coroutines.withTimeoutOrNull(1_000L) {
            runCatching {
                CredentialManager.create(context).clearCredentialState(ClearCredentialStateRequest())
            }
        }
        if (runCatching { FirebaseApp.getInstance() }.isSuccess) {
            runCatching {
                Firebase.auth.signOut()
            }
        }
    }

    internal fun extractAuthenticatedUser(user: FirebaseUser): AuthenticatedGoogleUser {
        val googleProfile = user.providerData.firstOrNull { it.providerId == AccountScopeState.GOOGLE_PROVIDER_ID }
        val hasGoogle = googleProfile != null || user.providerId == AccountScopeState.GOOGLE_PROVIDER_ID
        val resolvedEmail = user.email?.trim()?.takeIf { it.isNotEmpty() }
            ?: googleProfile?.email?.trim()?.takeIf { it.isNotEmpty() }
        val resolvedDisplayName = user.displayName?.trim()?.takeIf { it.isNotEmpty() }
            ?: googleProfile?.displayName?.trim()?.takeIf { it.isNotEmpty() }
        return AuthenticatedGoogleUser(
            uid = user.uid,
            providerId = if (hasGoogle) AccountScopeState.GOOGLE_PROVIDER_ID else "unknown",
            isAnonymous = user.isAnonymous,
            email = resolvedEmail,
            displayName = resolvedDisplayName,
        )
    }
}

class GoogleCredentialAuthAdapter(
    private val broker: NetworkAdmissionBroker,
    private val accountScopeManager: AccountScopeManager,
    private val authPort: CredentialAuthPort = AndroidCredentialAuthPort,
    private val isStrictDeviceOnlyProvider: () -> Boolean = { false },
) {
    suspend fun signIn(
        activityContext: Context,
        serverClientId: String,
        grant: EffectRequest,
    ): GoogleSignInOutcome {
        val cleanClientId = serverClientId.trim()
        if (cleanClientId.isEmpty()) {
            return GoogleSignInOutcome.Denied("INVALID_INPUT")
        }
        val effect = ScopedEffect.AccountSelect(action = "google-signin")
        return broker.executeEffect(grant, effect) {
            try {
                val idToken = authPort.requestGoogleIdToken(activityContext, cleanClientId)
                if (idToken.isBlank()) {
                    return@executeEffect GoogleSignInOutcome.Denied("POLICY_DENIED")
                }
                val user = authPort.signInFirebaseWithGoogleToken(idToken)
                if (user.isAnonymous || user.providerId != AccountScopeState.GOOGLE_PROVIDER_ID || user.uid.isBlank()) {
                    GoogleSignInOutcome.Denied("POLICY_DENIED")
                } else {
                    val state = accountScopeManager.onGoogleAuthenticated(
                        uid = user.uid,
                        providerId = user.providerId,
                        isAnonymous = user.isAnonymous,
                        email = user.email,
                        displayName = user.displayName,
                    )
                    GoogleSignInOutcome.Authenticated(state)
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (_: GetCredentialCancellationException) {
                GoogleSignInOutcome.Cancelled
            } catch (_: NoCredentialException) {
                GoogleSignInOutcome.NoCredentials
            } catch (_: FirebaseAuthUserCollisionException) {
                // Never silently merge accounts or upload local guest records on collision
                GoogleSignInOutcome.CollisionPreservedLocal
            } catch (_: SecurityException) {
                GoogleSignInOutcome.Denied("POLICY_DENIED")
            } catch (e: IllegalStateException) {
                GoogleSignInOutcome.Denied(
                    if (e.message == "FIREBASE_NOT_INITIALIZED") {
                        "FIREBASE_NOT_INITIALIZED"
                    } else {
                        "CREDENTIAL_FAILED"
                    }
                )
            } catch (e: GetCredentialException) {
                GoogleSignInOutcome.Denied(
                    reasonCode = "CREDENTIAL_UNAVAILABLE",
                    detailMessage = cleanFailureDetail(
                        e.errorMessage?.toString() ?: e.message,
                        fallback = "Google Sign-In credential service is unavailable on this device.",
                    ),
                )
            } catch (e: FirebaseException) {
                GoogleSignInOutcome.Denied(
                    reasonCode = "AUTH_FAILED",
                    detailMessage = cleanFailureDetail(
                        e.message,
                        fallback = "Firebase authentication failed while verifying Google Sign-In.",
                    ),
                )
            }
        }
    }

    private fun cleanFailureDetail(raw: String?, fallback: String): String {
        val cleaned = raw
            ?.lineSequence()
            ?.firstOrNull { it.isNotBlank() }
            ?.trim()
            ?.take(200)
        return if (cleaned.isNullOrEmpty()) fallback else cleaned
    }

    /**
     * Restores persisted account state from Room on cold startup, refreshes `email` / `displayName`
     * if Firebase Auth is active for the same UID, and reconciles/signs out stale local identity
     * when Firebase Auth is initialized with a null user or mismatched UID.
     */
    suspend fun restorePersistedSession(): AccountScopeState {
        val persisted = accountScopeManager.loadPersistedAccountState()
        if (!persisted.isSignedIn || isStrictDeviceOnlyProvider()) {
            return persisted
        }
        val liveUser = authPort.currentFirebaseUser()
        if (liveUser == null) {
            return if (authPort.isFirebaseInitialized()) {
                accountScopeManager.signOutOrSwitchAccount()
            } else {
                persisted
            }
        }
        return if (!liveUser.isAnonymous &&
            liveUser.providerId == AccountScopeState.GOOGLE_PROVIDER_ID &&
            liveUser.uid == persisted.uid
        ) {
            accountScopeManager.refreshIdentityMetadata(
                email = liveUser.email,
                displayName = liveUser.displayName,
            )
        } else {
            accountScopeManager.signOutOrSwitchAccount()
        }
    }

    suspend fun signOut(context: Context): AccountScopeState {
        authPort.clearCredentialAndSignOut(context)
        return accountScopeManager.signOutOrSwitchAccount()
    }
}
