package com.vaultlens.android.bootstrap

import android.content.Context
import android.content.pm.PackageManager
import com.google.firebase.FirebaseApp
import com.google.firebase.appcheck.AppCheckProviderFactory
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory

/**
 * Debug-only App Check provider selector; excluded from release source sets.
 * Seeds the configured `firebase_app_check_debug_secret` manifest placeholder (from gitignored
 * `local.properties`) into the Firebase App Check debug store before provider creation so
 * emulator resets or `pm clear` never churn registered debug tokens.
 */
internal object AppCheckProviderSelector {
    const val IS_DEBUG_PROVIDER: Boolean = true
    private const val META_DEBUG_SECRET = "firebase_app_check_debug_secret"
    private const val PREFS_PREFIX = "com.google.firebase.appcheck.debug.store."
    private const val PREF_KEY_SECRET = "com.google.firebase.appcheck.debug.DEBUG_SECRET"

    fun createProviderFactory(
        context: Context? = null,
        app: FirebaseApp? = null,
    ): AppCheckProviderFactory {
        if (context != null && app != null) {
            runCatching {
                val appInfo = context.packageManager.getApplicationInfo(
                    context.packageName,
                    PackageManager.GET_META_DATA,
                )
                val configuredSecret = appInfo.metaData
                    ?.getString(META_DEBUG_SECRET)
                    ?.trim()
                    ?.takeIf { it.isNotEmpty() }
                if (configuredSecret != null) {
                    val prefsName = "$PREFS_PREFIX${app.persistenceKey}"
                    val prefs = context.getSharedPreferences(prefsName, Context.MODE_PRIVATE)
                    if (prefs.getString(PREF_KEY_SECRET, null) != configuredSecret) {
                        prefs.edit().putString(PREF_KEY_SECRET, configuredSecret).commit()
                    }
                }
            }
        }
        return DebugAppCheckProviderFactory.getInstance()
    }
}
