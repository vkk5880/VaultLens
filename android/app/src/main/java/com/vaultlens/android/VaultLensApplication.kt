package com.vaultlens.android

import android.app.Application
import com.vaultlens.android.bootstrap.FirebaseBootstrap

/**
 * Cold app startup stays strictly inert with respect to network Firebase services.
 * FirebaseAuth, FirebaseFirestore, FirebaseAI, and FirebaseRemoteConfig are never
 * initialized during Application.onCreate(); online gates invoke FirebaseBootstrap lazily.
 */
class VaultLensApplication : Application() {
    val firebaseBootstrap: FirebaseBootstrap by lazy { FirebaseBootstrap() }

    override fun onCreate() {
        super.onCreate()
        // Intentionally inert: zero Firebase network service initialization at cold startup.
    }
}
