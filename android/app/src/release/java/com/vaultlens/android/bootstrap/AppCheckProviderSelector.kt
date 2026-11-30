package com.vaultlens.android.bootstrap

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.appcheck.AppCheckProviderFactory
import com.google.firebase.appcheck.playintegrity.PlayIntegrityAppCheckProviderFactory

internal object AppCheckProviderSelector {
    fun createProviderFactory(
        context: Context? = null,
        app: FirebaseApp? = null,
    ): AppCheckProviderFactory =
        PlayIntegrityAppCheckProviderFactory.getInstance()
}
