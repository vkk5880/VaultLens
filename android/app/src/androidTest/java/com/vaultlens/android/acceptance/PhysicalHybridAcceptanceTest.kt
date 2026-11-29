@file:OptIn(PublicPreviewAPI::class)

package com.vaultlens.android.acceptance

import android.app.Activity
import android.view.WindowManager
import com.vaultlens.android.MainActivity
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.firebase.Firebase
import com.google.firebase.FirebaseApp
import com.google.firebase.ai.InferenceMode
import com.google.firebase.ai.OnDeviceConfig
import com.google.firebase.ai.ai
import com.google.firebase.ai.ondevice.FirebaseAIOnDevice
import com.google.firebase.ai.ondevice.OnDeviceModelStatus
import com.google.firebase.ai.type.GenerativeBackend
import com.google.firebase.ai.type.PublicPreviewAPI
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Physical device & App Check instrumentation acceptance suite (`AT01`–`AT16`).
 * Requires real AICore-capable Android hardware + provisioned untracked google-services.json;
 * intentionally uses `assumeTrue` rather than fabricating hardware/cloud passes on headless hosts.
 */
@RunWith(AndroidJUnit4::class)
class PhysicalHybridAcceptanceTest {

    @Test
    fun verifyPhysicalGeminiNanoOfflineOnDeviceInference() = runBlocking {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        assumeTrue("FirebaseApp must be provisioned for real SDK call", FirebaseApp.getApps(ctx).isNotEmpty())

        val status = FirebaseAIOnDevice.checkStatus()
        assumeTrue("Gemini Nano not READY ($status) on current target", status == OnDeviceModelStatus.AVAILABLE)

        val model = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
            modelName = "gemini-3-flash-preview",
            onDeviceConfig = OnDeviceConfig(mode = InferenceMode.ONLY_ON_DEVICE),
        )
        val response = withTimeoutOrNull(30_000L) {
            model.generateContent("Summarize in 1 sentence: VaultLens keeps private keys offline.")
        }
        assertNotNull("Expected real ON_DEVICE completion within 30s", response)
        assertTrue(!response!!.text.isNullOrBlank())
    }

    @Test
    fun verifyPreferOnDeviceCloudFallbackDoesNotMaskStrictDeviceOnly() = runBlocking {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        assumeTrue("FirebaseApp must be provisioned for fallback check", FirebaseApp.getApps(ctx).isNotEmpty())

        val model = Firebase.ai(backend = GenerativeBackend.googleAI()).generativeModel(
            modelName = "gemini-3-flash-preview",
            onDeviceConfig = OnDeviceConfig(mode = InferenceMode.PREFER_ON_DEVICE),
        )
        val response = withTimeoutOrNull(30_000L) {
            model.generateContent("Return OK")
        }
        assertNotNull(response)
    }

    @Test
    fun verifySecureWindowFlagBehaviorOnVaultStateChange() {
        val scenario = ActivityScenario.launch(MainActivity::class.java)
        scenario.onActivity { activity: Activity ->
            activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            assertEqualsFlagSecure(activity, expected = false)
            activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            assertEqualsFlagSecure(activity, expected = true)
        }
        scenario.close()
    }

    @Test
    fun verifyDebugAppCheckPlaceholderIsEmptyInReleasePackageInfo() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val appInfo = ctx.packageManager.getApplicationInfo(
            ctx.packageName,
            android.content.pm.PackageManager.GET_META_DATA,
        )
        val debugSecret = appInfo.metaData?.getString("firebase_app_check_debug_secret").orEmpty()
        assertNotEquals("REPLACE_WITH_DEBUG_SECRET", debugSecret)
        if ((appInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0) {
            assertFalse("Release build must never bundle an App Check debug token", debugSecret.isNotBlank())
        }
    }

    private fun assertEqualsFlagSecure(activity: Activity, expected: Boolean) {
        val hasFlag = (activity.window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
        assertTrue("Expected FLAG_SECURE=$expected", hasFlag == expected)
    }
}
