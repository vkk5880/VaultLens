package com.vaultlens.android.bootstrap

import android.content.Context
import com.google.firebase.Firebase
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.ai.FirebaseAI
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.appcheck.appCheck
import kotlinx.coroutines.CancellationException
import java.lang.ref.WeakReference
import java.util.concurrent.atomic.AtomicBoolean

sealed class BootstrapOutcome {
    data object Ready : BootstrapOutcome()
    data class Rejected(val code: ConfigDiagnosticCode) : BootstrapOutcome()
    data class Failed(val reasonCode: String) : BootstrapOutcome()
}

interface FirebaseBackendPort {
    fun initialize(context: Context, pairing: FirebasePairingConfig)
}

/**
 * Thread-safe, idempotent Firebase runtime initializer.
 * Handles pre-existing `[DEFAULT]` [FirebaseApp] instances created by `FirebaseInitProvider`
 * when `google-services.json` is present, prevents duplicate App Check provider installation,
 * and prepares Firebase AI Logic with limited-use App Check tokens.
 */
object AndroidFirebaseBackendPort : FirebaseBackendPort {
    private val initLock = Any()
    private val appCheckInstalled = AtomicBoolean(false)

    @Volatile
    private var configuredAppRef: WeakReference<FirebaseApp>? = null

    @Volatile
    private var preparedAi: FirebaseAI? = null

    fun isAppCheckInstalled(): Boolean = appCheckInstalled.get()

    fun preparedAiOrNull(): FirebaseAI? = preparedAi

    override fun initialize(context: Context, pairing: FirebasePairingConfig) {
        synchronized(initLock) {
            val appContext = context.applicationContext ?: context
            val existing = findDefaultOrFirstApp(appContext)
            val app = existing ?: try {
                FirebaseApp.initializeApp(
                    appContext,
                    FirebaseOptions.Builder()
                        .setProjectId(pairing.projectId.trim())
                        .setApplicationId(pairing.applicationId.trim())
                        .setApiKey(pairing.apiKey.trim())
                        .build(),
                )
            } catch (ise: IllegalStateException) {
                findDefaultOrFirstApp(appContext) ?: throw ise
            }

            val previousApp = configuredAppRef?.get()
            if (previousApp !== app) {
                appCheckInstalled.set(false)
                preparedAi = null
            }

            if (appCheckInstalled.compareAndSet(false, true)) {
                try {
                    Firebase.appCheck(app).installAppCheckProviderFactory(
                        AppCheckProviderSelector.createProviderFactory(appContext, app)
                    )
                } catch (_: IllegalStateException) {
                    // Another Firebase SDK component or prior bootstrap already locked App Check.
                } catch (t: Throwable) {
                    appCheckInstalled.set(false)
                    throw t
                }
            }

            if (preparedAi == null || previousApp !== app) {
                // Configure replay-protected App Check readiness without triggering network calls.
                preparedAi = Firebase.ai(
                    app = app,
                    backend = GenerativeBackend.googleAI(),
                    useLimitedUseAppCheckTokens = true,
                )
            }
            configuredAppRef = WeakReference(app)
        }
    }

    private fun findDefaultOrFirstApp(context: Context): FirebaseApp? {
        val apps = FirebaseApp.getApps(context)
        return apps.firstOrNull { it.name == FirebaseApp.DEFAULT_APP_NAME } ?: apps.firstOrNull()
    }
}

class FirebaseBootstrap(
    private val backendPort: FirebaseBackendPort = AndroidFirebaseBackendPort,
) {
    private val initialized = AtomicBoolean(false)
    private val lock = Any()

    fun isInitialized(): Boolean = initialized.get()

    fun ensureInitialized(
        context: Context,
        pairing: FirebasePairingConfig,
    ): BootstrapOutcome {
        val fastValidation = FirebaseConfigValidator.validate(pairing)
        if (fastValidation is ConfigValidationResult.Invalid) {
            return BootstrapOutcome.Rejected(fastValidation.code)
        }
        if (initialized.get()) {
            return BootstrapOutcome.Ready
        }
        return synchronized(lock) {
            val validation = FirebaseConfigValidator.validate(pairing)
            if (validation is ConfigValidationResult.Invalid) {
                return@synchronized BootstrapOutcome.Rejected(validation.code)
            }
            if (initialized.get()) {
                return@synchronized BootstrapOutcome.Ready
            }
            try {
                backendPort.initialize(context, pairing)
                initialized.set(true)
                BootstrapOutcome.Ready
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: Exception) {
                BootstrapOutcome.Failed(classifyFailure(e))
            }
        }
    }

    private fun classifyFailure(error: Exception): String = when (error) {
        is SecurityException -> "FIREBASE_PERMISSION_DENIED"
        else -> "FIREBASE_INIT_FAILED"
    }
}
