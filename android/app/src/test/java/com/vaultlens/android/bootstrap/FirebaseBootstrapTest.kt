package com.vaultlens.android.bootstrap

import android.Manifest
import android.app.Application
import android.content.Context
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Looper
import androidx.room.Room
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.remoteconfig.FirebaseRemoteConfig
import com.vaultlens.android.VaultLensApplication
import com.vaultlens.core.ai.FirebaseRemoteConfigPort
import com.vaultlens.core.ai.RemoteConfigPort
import com.vaultlens.core.ai.RemoteRoutingConfig
import com.vaultlens.core.ai.RemoteRoutingConfigManager
import com.vaultlens.core.policy.DeviceOnlyStore
import com.vaultlens.core.policy.EffectKind
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.PolicyEpochStore
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows
import org.robolectric.annotation.Config
import java.io.File
import java.util.UUID

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class FirebaseBootstrapTest {

    @Before
    @After
    fun cleanupFirebaseApps() {
        val context = RuntimeEnvironment.getApplication()
        FirebaseApp.getApps(context).toList().forEach { app ->
            runCatching { app.delete() }
        }
    }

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

        val placeholderKey = FirebasePairingConfig(
            environment = FirebaseEnv.DEV,
            projectId = "vaultlens-dev",
            applicationId = "1:123:android:abc",
            apiKey = "REPLACE_WITH_API_KEY"
        )
        assertEquals(
            ConfigValidationResult.Invalid(ConfigDiagnosticCode.MISSING_API_KEY),
            FirebaseConfigValidator.validate(placeholderKey),
        )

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
    fun `ensureInitialized is idempotent, retries after failure, and fails closed on invalid config`() {
        val context = RuntimeEnvironment.getApplication()
        var initCalls = 0
        var shouldFailNext = true
        val fakeBackend = object : FirebaseBackendPort {
            override fun initialize(context: Context, pairing: FirebasePairingConfig) {
                initCalls++
                if (shouldFailNext) {
                    shouldFailNext = false
                    throw IllegalStateException("Transient backend error")
                }
            }
        }
        val bootstrap = FirebaseBootstrap(fakeBackend)

        val invalidConfig = FirebasePairingConfig(
            environment = FirebaseEnv.DEV,
            projectId = "vaultlens-dev",
            applicationId = "",
            apiKey = "key"
        )
        val invalidResult = bootstrap.ensureInitialized(context, invalidConfig)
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
        assertEquals(BootstrapOutcome.Failed("FIREBASE_INIT_FAILED"), bootstrap.ensureInitialized(context, validConfig))
        assertFalse(bootstrap.isInitialized())

        assertEquals(BootstrapOutcome.Ready, bootstrap.ensureInitialized(context, validConfig))
        assertEquals(BootstrapOutcome.Ready, bootstrap.ensureInitialized(context, validConfig))
        assertEquals(2, initCalls)
        assertTrue(bootstrap.isInitialized())

        // Invalid pairing still fails closed even after successful initialization.
        assertTrue(bootstrap.ensureInitialized(context, invalidConfig) is BootstrapOutcome.Rejected)
    }

    @Test
    fun `AndroidFirebaseBackendPort is idempotent with pre-existing default FirebaseApp`() {
        val context = RuntimeEnvironment.getApplication()
        val pairing = FirebasePairingConfig(
            environment = FirebaseEnv.DEV,
            projectId = "vaultlens-dev",
            applicationId = "1:1234567890:android:abcdef123456",
            apiKey = "AIzaSyTestPublicKeyOnly123456",
        )

        // Simulate FirebaseInitProvider pre-creating [DEFAULT] when google-services.json is bundled.
        FirebaseApp.initializeApp(
            context,
            FirebaseOptions.Builder()
                .setProjectId(pairing.projectId)
                .setApplicationId(pairing.applicationId)
                .setApiKey(pairing.apiKey)
                .build(),
        )

        val bootstrap = FirebaseBootstrap(AndroidFirebaseBackendPort)
        assertEquals(BootstrapOutcome.Ready, bootstrap.ensureInitialized(context, pairing))
        assertTrue(AndroidFirebaseBackendPort.isAppCheckInstalled())
        assertNotNull(AndroidFirebaseBackendPort.preparedAiOrNull())
        assertEquals(1, FirebaseApp.getApps(context).size)

        // Second initialization call (even from another FirebaseBootstrap instance) must not crash.
        val secondBootstrap = FirebaseBootstrap(AndroidFirebaseBackendPort)
        assertEquals(BootstrapOutcome.Ready, secondBootstrap.ensureInitialized(context, pairing))
        assertEquals(1, FirebaseApp.getApps(context).size)
    }

    @Test
    fun `AndroidManifest declares required runtime permissions and disables backup`() {
        val context = RuntimeEnvironment.getApplication()
        @Suppress("DEPRECATION")
        val pkgInfo = context.packageManager.getPackageInfo(
            context.packageName,
            PackageManager.GET_PERMISSIONS,
        )
        val permissions = pkgInfo.requestedPermissions?.toSet().orEmpty()
        assertTrue(Manifest.permission.INTERNET in permissions)
        assertTrue(Manifest.permission.ACCESS_NETWORK_STATE in permissions)
        assertTrue(Manifest.permission.RECORD_AUDIO in permissions)
        assertTrue(Manifest.permission.USE_BIOMETRIC in permissions)

        val appFlags = pkgInfo.applicationInfo?.flags ?: 0
        assertEquals(0, appFlags and ApplicationInfo.FLAG_ALLOW_BACKUP)
    }

    @Test
    fun `RemoteRoutingConfig allows Gemini 3+ and 4 models only and RemoteRoutingConfigManager obeys broker`() = runBlocking {
        val defaultCfg = RemoteRoutingConfig()
        assertEquals("gemini-3-flash-preview", defaultCfg.cloudModelId)
        assertEquals("gemini-3-flash-preview", defaultCfg.cloudDefaultModelId)
        assertEquals("gemini-4-hydrogen", defaultCfg.cloudLightweightModelId)
        assertEquals("gemini-4-carbon", defaultCfg.cloudAdvancedModelId)
        assertEquals(60L, FirebaseRemoteConfigPort.DEFAULT_FETCH_INTERVAL_SECONDS)

        for (allowed in listOf(
            "gemini-4-hydrogen",
            "gemini-4-neon",
            "gemini-4-carbon",
            "gemini-4-argon",
            "gemini-3.8-flash",
            "gemini-3.5-flash-lite",
            "gemini-3-flash-preview",
            "gemini-3.1-pro-preview",
            "gemini-3.1-flash-lite-preview",
        )) {
            val cfg = RemoteRoutingConfig.fromRawSnapshot(rawModelId = allowed)
            assertEquals(allowed, cfg.cloudModelId)
        }
        for (deprecated in listOf("gemini-1.5-pro", "gemini-2.0-flash", "gemini-2.5-flash")) {
            val cfg = RemoteRoutingConfig.fromRawSnapshot(rawModelId = deprecated)
            assertEquals(RemoteRoutingConfig.DEFAULT_CLOUD_MODEL, cfg.cloudModelId)
        }

        fun applyDefaultsSync(rc: FirebaseRemoteConfig, defaults: Map<String, Any>) {
            val task = rc.setDefaultsAsync(defaults)
            var spins = 0
            while (!task.isComplete && spins < 200) {
                Shadows.shadowOf(Looper.getMainLooper()).idle()
                Thread.sleep(5)
                spins++
            }
            assertTrue("setDefaultsAsync must complete cleanly", task.isComplete && task.isSuccessful)
        }

        val context = RuntimeEnvironment.getApplication()
        val rcApp1 = FirebaseApp.initializeApp(
            context,
            FirebaseOptions.Builder()
                .setProjectId("vaultlens-dev")
                .setApplicationId("1:1234567890:android:rc1")
                .setApiKey("AIzaSyTestPublicKeyOnly123456")
                .build(),
            "rc-fallback-default",
        )
        val rc1 = FirebaseRemoteConfig.getInstance(rcApp1)
        applyDefaultsSync(
            rc1,
            mapOf(
                "cloud_default_model" to "gemini-4-neon",
                "cloud_lightweight_model" to "gemini-4-hydrogen",
                "cloud_advanced_model" to "gemini-4-carbon",
                "google_search_enabled" to true,
            ),
        )
        val parsedFromDefaultFallback = FirebaseRemoteConfigPort(remoteConfigProvider = { rc1 }).readCurrentConfig()
        assertEquals("gemini-4-neon", parsedFromDefaultFallback.cloudModelId)
        assertEquals("gemini-4-neon", parsedFromDefaultFallback.cloudDefaultModelId)
        assertEquals("gemini-4-hydrogen", parsedFromDefaultFallback.cloudLightweightModelId)
        assertEquals("gemini-4-carbon", parsedFromDefaultFallback.cloudAdvancedModelId)
        assertTrue(parsedFromDefaultFallback.searchGroundingEnabled)

        val rcApp2 = FirebaseApp.initializeApp(
            context,
            FirebaseOptions.Builder()
                .setProjectId("vaultlens-dev")
                .setApplicationId("1:1234567890:android:rc2")
                .setApiKey("AIzaSyTestPublicKeyOnly123456")
                .build(),
            "rc-fallback-lightweight",
        )
        val rc2 = FirebaseRemoteConfig.getInstance(rcApp2)
        applyDefaultsSync(
            rc2,
            mapOf(
                "cloud_lightweight_model" to "gemini-4-hydrogen",
                "cloud_advanced_model" to "gemini-2.0-flash",
            ),
        )
        val parsedFromLightweightFallback = FirebaseRemoteConfigPort(remoteConfigProvider = { rc2 }).readCurrentConfig()
        assertEquals("gemini-4-hydrogen", parsedFromLightweightFallback.cloudModelId)
        assertEquals("gemini-4-neon", parsedFromLightweightFallback.cloudDefaultModelId)
        assertEquals("gemini-4-hydrogen", parsedFromLightweightFallback.cloudLightweightModelId)
        assertEquals("gemini-4-carbon", parsedFromLightweightFallback.cloudAdvancedModelId)
        assertFalse(parsedFromLightweightFallback.searchGroundingEnabled)

        val db = Room.inMemoryDatabaseBuilder(context, VaultLensDatabase::class.java)
            .allowMainThreadQueries()
            .build()
        try {
            val writerLock = ProfileWriterLock()
            val profileId = "11111111-1111-4111-8111-111111111111"
            val epochStore = PolicyEpochStore(db, writerLock)
            val deviceOnlyStore = DeviceOnlyStore(db, writerLock)
            val broker = NetworkAdmissionBroker(deviceOnlyStore, epochStore)

            var listenerDetached = false
            var pushUpdate: ((RemoteRoutingConfig) -> Unit)? = null
            val fakePort = object : RemoteConfigPort {
                override suspend fun ensureDefaultsApplied() = Unit
                override suspend fun fetchAndActivate(): Boolean = true
                override fun readCurrentConfig(): RemoteRoutingConfig = RemoteRoutingConfig.fromRawSnapshot(
                    cloudEnabled = true,
                    searchGroundingEnabled = true,
                    rawModelId = "gemini-3.5-flash-lite",
                    rawConfidenceThreshold = 82,
                )

                override fun startRealtimeUpdates(
                    onUpdate: (RemoteRoutingConfig) -> Unit,
                    onError: (Throwable) -> Unit,
                ): () -> Unit {
                    pushUpdate = onUpdate
                    return { listenerDetached = true }
                }
            }

            val manager = RemoteRoutingConfigManager(broker = broker, port = fakePort)

            fun mintGrant(): EffectRequest = EffectRequest.mint(
                operationId = UUID.randomUUID().toString(),
                profileId = profileId,
                policyEpoch = epochStore.epoch.value,
                accountGeneration = 0L,
                unlockGeneration = 0L,
                effectKind = EffectKind.CLOUD_AI,
                humanConfirmed = true,
            )

            // Fails closed while DeviceOnly is active.
            var denied = false
            try {
                manager.refresh(mintGrant())
            } catch (_: PolicyDeniedException) {
                denied = true
            }
            assertTrue("Remote Config fetch must be denied in DeviceOnly mode", denied)

            // Succeeds when online mode is enabled and grant is confirmed.
            deviceOnlyStore.setDeviceOnlyEnabled(false, epochStore, profileId)
            val updated = manager.refresh(mintGrant())
            assertEquals("gemini-3.5-flash-lite", updated.cloudModelId)
            assertTrue(updated.searchGroundingEnabled)
            assertEquals(82, manager.config.value.confidenceThreshold)

            manager.startRealtimeUpdates(mintGrant())
            pushUpdate?.invoke(RemoteRoutingConfig(emergencyLocalOnly = true, cloudModelId = "gemini-3.1-pro-preview"))
            assertTrue(manager.config.value.emergencyLocalOnly)
            assertEquals("gemini-3.1-pro-preview", manager.config.value.cloudModelId)

            // Entering strict DeviceOnly tears down realtime listener.
            broker.enterStrict(profileId)
            assertTrue(listenerDetached)
        } finally {
            db.close()
        }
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
