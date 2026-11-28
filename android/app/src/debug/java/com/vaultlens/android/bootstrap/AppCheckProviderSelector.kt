package com.vaultlens.android.bootstrap

import com.google.firebase.appcheck.AppCheckProviderFactory
import com.google.firebase.appcheck.debug.DebugAppCheckProviderFactory

internal object AppCheckProviderSelector {
    fun createProviderFactory(): AppCheckProviderFactory =
        DebugAppCheckProviderFactory.getInstance()
}
