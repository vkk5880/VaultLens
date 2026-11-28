package com.vaultlens.android.bootstrap

import android.content.Context
import com.google.firebase.Firebase
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.ai.FirebaseAI
import com.google.firebase.ai.ai
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.appcheck.appCheck
import java.util.concurrent.atomic.AtomicBoolean

sealed class BootstrapOutcome {
    data object Ready : BootstrapOutcome()
    data class Rejected(val code: ConfigDiagnosticCode) : BootstrapOutcome()
    data class Failed(val reasonCode: String) : BootstrapOutcome()
}

interface FirebaseBackendPort {
    fun initialize(context: Context, pairing: FirebasePairingConfig)
}

object AndroidFirebaseBackendPort : FirebaseBackendPort {
    @Volatile
    private var preparedAi: FirebaseAI? = null

    override fun initialize(context: Context, pairing: FirebasePairingConfig) {
        val appContext = context.applicationContext ?: context
        val existing = FirebaseApp.getApps(appContext).firstOrNull()
        val app = existing ?: FirebaseApp.initializeApp(
            appContext,
            FirebaseOptions.Builder()
                .setProjectId(pairing.projectId)
                .setApplicationId(pairing.applicationId)
                .setApiKey(pairing.apiKey)
                .build()
        )
        Firebase.appCheck(app).installAppCheckProviderFactory(
            AppCheckProviderSelector.createProviderFactory()
        )
        // Configure replay-protected App Check readiness without triggering network calls.
        preparedAi = Firebase.ai(
            app = app,
            backend = GenerativeBackend.googleAI(),
            useLimitedUseAppCheckTokens = true,
        )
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
        if (initialized.get()) {
            return BootstrapOutcome.Ready
        }
        return synchronized(lock) {
            if (initialized.get()) {
                return@synchronized BootstrapOutcome.Ready
            }
            when (val validation = FirebaseConfigValidator.validate(pairing)) {
                is ConfigValidationResult.Invalid -> BootstrapOutcome.Rejected(validation.code)
                ConfigValidationResult.Valid -> {
                    runCatching {
                        backendPort.initialize(context, pairing)
                    }.fold(
                        onSuccess = {
                            initialized.set(true)
                            BootstrapOutcome.Ready
                        },
                        onFailure = {
                            BootstrapOutcome.Failed("FIREBASE_INIT_FAILED")
                        }
                    )
                }
            }
        }
    }
}
