package com.vaultlens.core.sync

import android.content.Context
import androidx.credentials.ClearCredentialStateRequest
import androidx.credentials.CredentialManager
import androidx.credentials.GetCredentialRequest
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.NoCredentialException
import com.google.android.libraries.identity.googleid.GetGoogleIdOption
import com.google.android.libraries.identity.googleid.GoogleIdTokenCredential
import com.google.firebase.Firebase
import com.google.firebase.auth.FirebaseAuthUserCollisionException
import com.google.firebase.auth.GoogleAuthProvider
import com.google.firebase.auth.auth
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.ScopedEffect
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
)

interface CredentialAuthPort {
    suspend fun requestGoogleIdToken(activityContext: Context, serverClientId: String): String
    suspend fun signInFirebaseWithGoogleToken(idToken: String): AuthenticatedGoogleUser
    suspend fun clearCredentialAndSignOut(context: Context)
}

object AndroidCredentialAuthPort : CredentialAuthPort {
    override suspend fun requestGoogleIdToken(
        activityContext: Context,
        serverClientId: String,
    ): String {
        val manager = CredentialManager.create(activityContext)
        val option = GetGoogleIdOption.Builder()
            .setFilterByAuthorizedAccounts(false)
            .setServerClientId(serverClientId)
            .setAutoSelectEnabled(false)
            .build()
        val request = GetCredentialRequest.Builder()
            .addCredentialOption(option)
            .build()
        val response = manager.getCredential(activityContext, request)
        val googleCred = GoogleIdTokenCredential.createFrom(response.credential.data)
        return googleCred.idToken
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
                        val hasGoogle = user.providerData.any { it.providerId == "google.com" }
                        cont.resume(
                            AuthenticatedGoogleUser(
                                uid = user.uid,
                                providerId = if (hasGoogle) "google.com" else "unknown",
                                isAnonymous = user.isAnonymous,
                            )
                        )
                    }
                }
                .addOnFailureListener { exc ->
                    cont.resumeWithException(exc)
                }
        }
    }

    override suspend fun clearCredentialAndSignOut(context: Context) {
        runCatching {
            CredentialManager.create(context).clearCredentialState(ClearCredentialStateRequest())
        }
        runCatching {
            Firebase.auth.signOut()
        }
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
        if (serverClientId.isBlank()) {
            return GoogleSignInOutcome.Denied("INVALID_INPUT")
        }
        val effect = ScopedEffect.AccountSelect(action = "google-signin")
        return broker.executeEffect(grant, effect) {
            try {
                val idToken = authPort.requestGoogleIdToken(activityContext, serverClientId)
                val user = authPort.signInFirebaseWithGoogleToken(idToken)
                if (user.isAnonymous || user.providerId != "google.com") {
                    GoogleSignInOutcome.Denied("POLICY_DENIED")
                } else {
                    val state = accountScopeManager.onGoogleAuthenticated(
                        uid = user.uid,
                        providerId = user.providerId,
                        isAnonymous = user.isAnonymous,
                    )
                    GoogleSignInOutcome.Authenticated(state)
                }
            } catch (_: GetCredentialCancellationException) {
                GoogleSignInOutcome.Cancelled
            } catch (_: NoCredentialException) {
                GoogleSignInOutcome.NoCredentials
            } catch (_: FirebaseAuthUserCollisionException) {
                // Never silently merge accounts or upload local guest records on collision
                GoogleSignInOutcome.CollisionPreservedLocal
            } catch (_: SecurityException) {
                GoogleSignInOutcome.Denied("POLICY_DENIED")
            }
        }
    }

    suspend fun signOut(context: Context): AccountScopeState {
        authPort.clearCredentialAndSignOut(context)
        return accountScopeManager.signOutOrSwitchAccount()
    }
}
