package com.vaultlens.android.bootstrap

import android.app.Application
import android.content.Context
import com.google.firebase.FirebaseApp
import com.vaultlens.android.VaultLensApplication
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class FirebaseBootstrapTest {

    @Test
    fun `missing or mismatched Firebase pairing fails closed with redacted status`() {
        val missingProject = FirebasePairingConfig(
            environment = FirebaseEnv.DEV,
            projectId = "",
            applicationId = "1:123:android:abc",
            apiKey = "AIzaTestKeyShouldNeverAppearInDiagnostic"
        )
        val res1 = FirebaseConfigValidator.validate(missingProject)
        assertTrue(res1 is ConfigValidationResult.Invalid)
        assertEquals(ConfigDiagnosticCode.MISSING_PROJECT_ID, (res1 as ConfigValidationResult.Invalid).code)
        assertFalse(res1.toString().contains("AIzaTestKeyShouldNeverAppearInDiagnostic"))

        val mismatchedEnv = FirebasePairingConfig(
            environment = FirebaseEnv.DEV,
            projectId = "vaultlens-prod",
            applicationId = "1:123:android:abc",
            apiKey = "AIzaTestKey",
            expectedProjectByEnv = mapOf(
                FirebaseEnv.DEV to "vaultlens-dev",
                FirebaseEnv.PROD to "vaultlens-prod"
            )
        )
        val res2 = FirebaseConfigValidator.validate(mismatchedEnv)
        assertEquals(ConfigValidationResult.Invalid(ConfigDiagnosticCode.ENV_PROJECT_MISMATCH), res2)
    }

    @Test
    fun `VaultLensApplication cold startup initializes zero Firebase services`() {
        val context = RuntimeEnvironment.getApplication()
        val app = VaultLensApplication()
        assertTrue(app is Application)
        assertTrue(
            "Cold startup must not initialize FirebaseApp",
            FirebaseApp.getApps(context).isEmpty()
        )
    }

    @Test
    fun `ensureInitialized is idempotent and fails closed on invalid config`() {
        val context = RuntimeEnvironment.getApplication()
        var initCalls = 0
        val fakeBackend = object : FirebaseBackendPort {
            override fun initialize(context: Context, pairing: FirebasePairingConfig) {
                initCalls++
            }
        }
        val bootstrap = FirebaseBootstrap(fakeBackend)

        val invalidResult = bootstrap.ensureInitialized(
            context,
            FirebasePairingConfig(
                environment = FirebaseEnv.DEV,
                projectId = "vaultlens-dev",
                applicationId = "",
                apiKey = "key"
            )
        )
        assertTrue(invalidResult is BootstrapOutcome.Rejected)
        assertEquals(0, initCalls)
        assertFalse(bootstrap.isInitialized())

        val validConfig = FirebasePairingConfig(
            environment = FirebaseEnv.DEV,
            projectId = "vaultlens-dev",
            applicationId = "1:123456:android:abcdef",
            apiKey = "public-web-api-key",
            expectedProjectByEnv = mapOf(FirebaseEnv.DEV to "vaultlens-dev")
        )
        assertEquals(BootstrapOutcome.Ready, bootstrap.ensureInitialized(context, validConfig))
        assertEquals(BootstrapOutcome.Ready, bootstrap.ensureInitialized(context, validConfig))
        assertEquals(1, initCalls)
        assertTrue(bootstrap.isInitialized())
    }

    @Test
    fun `debug App Check factory is excluded from release source set`() {
        val cwd = File(System.getProperty("user.dir") ?: ".")
        val appDir = if (cwd.name == "app") cwd else File(cwd, "app")
        val releaseSelector = File(appDir, "src/release/java/com/vaultlens/android/bootstrap/AppCheckProviderSelector.kt")
        val mainDir = File(appDir, "src/main")

        assertTrue("Release selector must exist", releaseSelector.exists())
        val releaseText = releaseSelector.readText()
        assertFalse("Release selector must never reference DebugAppCheckProviderFactory", releaseText.contains("DebugAppCheckProviderFactory"))
        assertTrue("Release selector must use PlayIntegrityAppCheckProviderFactory", releaseText.contains("PlayIntegrityAppCheckProviderFactory"))

        val mainFiles = mainDir.walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()
        for (file in mainFiles) {
            assertFalse(
                "main source set must never reference DebugAppCheckProviderFactory: ${file.name}",
                file.readText().contains("DebugAppCheckProviderFactory")
            )
        }
    }
}
