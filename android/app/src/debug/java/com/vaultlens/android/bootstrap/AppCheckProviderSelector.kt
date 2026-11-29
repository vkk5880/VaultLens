package com.vaultlens.android.bootstrap

import com.google.firebase.appcheck.AppCheckProviderFactory
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory

/**
 * Debug-only App Check provider selector; excluded from release source sets.
 */
internal object AppCheckProviderSelector {
    const val IS_DEBUG_PROVIDER: Boolean = true

    fun createProviderFactory(): AppCheckProviderFactory =
        DebugAppCheckProviderFactory.getInstance()
}
