package com.vaultlens.core.sync

import android.content.Context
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
    data class Denied(val reasonCode: String) : GoogleSignInOutcome()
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

    override suspend fun requestGoogleIdToken(
        activityContext: Context,
        serverClientId: String,
    ): String {
        val manager = CredentialManager.create(activityContext)
        return requestGoogleIdTokenWithExecutor(serverClientId) { request ->
            manager.getCredential(activityContext, request).credential.data
        }
    }

    override suspend fun signInFirebaseWithGoogleToken(idToken: String): AuthenticatedGoogleUser {
        val credential = GoogleAuthProvider.getCredential(idToken, null)
        return suspendCancellableCoroutine { cont ->
            Firebase.auth.signInWithCredential(credential)
                .addOnSuccessListener { result ->
                    val user = result.user
                    if (user == null) {
                        cont.resumeWithException(SecurityException("POLICY_DENIED"))
                    } else {
                        cont.resume(extractAuthenticatedUser(user))
                    }
                }
                .addOnFailureListener { exc ->
                    cont.resumeWithException(exc)
                }
        }
    }

    override fun currentFirebaseUser(): AuthenticatedGoogleUser? {
        // Inert bootstrap invariant: never initialize FirebaseApp if not already initialized
        runCatching { FirebaseApp.getInstance() }.getOrNull() ?: return null
        val user = runCatching { Firebase.auth.currentUser }.getOrNull() ?: return null
        return extractAuthenticatedUser(user)
    }

    override suspend fun clearCredentialAndSignOut(context: Context) {
        runCatching {
            CredentialManager.create(context).clearCredentialState(ClearCredentialStateRequest())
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
            } catch (_: GetCredentialException) {
                GoogleSignInOutcome.Denied("CREDENTIAL_UNAVAILABLE")
            } catch (_: FirebaseException) {
                GoogleSignInOutcome.Denied("AUTH_FAILED")
            }
        }
    }

    /**
     * Restores persisted account state from Room on cold startup, and opportunistically
     * refreshes `email` / `displayName` if Firebase Auth is already initialized for the same UID.
     */
    suspend fun restorePersistedSession(): AccountScopeState {
        val persisted = accountScopeManager.loadPersistedAccountState()
        if (!persisted.isSignedIn) {
            return persisted
        }
        val liveUser = authPort.currentFirebaseUser() ?: return persisted
        if (!liveUser.isAnonymous &&
            liveUser.providerId == AccountScopeState.GOOGLE_PROVIDER_ID &&
            liveUser.uid == persisted.uid
        ) {
            return accountScopeManager.refreshIdentityMetadata(
                email = liveUser.email,
                displayName = liveUser.displayName,
            )
        }
        return persisted
    }

    suspend fun signOut(context: Context): AccountScopeState {
        authPort.clearCredentialAndSignOut(context)
        return accountScopeManager.signOutOrSwitchAccount()
    }
}
