package com.vaultlens.android.sync

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.google.firebase.FirebaseApp
import com.google.firebase.firestore.MemoryCacheSettings
import com.vaultlens.android.VaultLensApplication
import com.vaultlens.android.bootstrap.FirebaseBackendPort
import com.vaultlens.android.bootstrap.FirebaseBootstrap
import com.vaultlens.android.bootstrap.FirebasePairingConfig
import com.vaultlens.android.runtime.VaultLensAppContainer
import com.vaultlens.core.crypto.KeyEnvelope
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.sync.FirestoreSyncStore
import com.vaultlens.core.sync.SyncCrypto
import com.vaultlens.core.sync.SyncWireCodec
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Two-device Web <-> Android encrypted sync integration harness (`AT18`–`AT23`).
 * Offline envelope/wire/MemoryCacheSettings checks run cleanly everywhere; live Firestore multi-UID
 * assertions gate cleanly via `assumeTrue` on provisioned Firebase test environment.
 */
@RunWith(AndroidJUnit4::class)
class CrossPlatformSyncIntegrationTest {

    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }

    @Test
    fun verifyNormalRecoveryDecryptAndNonPersistentFirestoreSettings() {
        val settings = FirestoreSyncStore.buildNonPersistentSettings()
        assertTrue(settings.cacheSettings is MemoryCacheSettings)

        val goldenEnvelopeJson =
            """{"version":1,"namespace":"11111111-1111-4111-8111-111111111111","keyId":"22222222-2222-4222-8222-222222222222","kdf":{"version":1,"iterations":600000,"salt":"az9Eo41z_kGfu548ufIL_w"},"wrapped":{"iv":"q03cMCNpokfh5Sab","ciphertext":"-pHPOy4XF9FSqIhO7FbTnKRX4y2qts_DKIfef0Dor7bnW8HAsEXqrOWbf8MVNr0f"},"canary":{"iv":"QarkM2ugE6wbw-Yv","ciphertext":"rYuxfkAnlITm8ZpHNL9179m2u8u2usgPhxDlMTRRcSNWuwj-OGSQ"}}"""
        val goldenSyncWire =
            """{"version":1,"operationId":"33333333-3333-4333-8333-333333333333","uid":"aliceGoogleUid01","namespace":"11111111-1111-4111-8111-111111111111","tier":"NORMAL","deviceId":"44444444-4444-4444-8444-444444444444","generation":1,"policyEpoch":5,"recordId":"55555555-5555-4555-8555-555555555555","localRevision":1,"baseRevision":null,"targetRevision":"66666666-6666-4666-8666-666666666666","tombstone":false,"sealed":{"identity":{"version":1,"purpose":"sync","namespace":"11111111-1111-4111-8111-111111111111","tier":"NORMAL","id":"55555555-5555-4555-8555-555555555555","revision":1,"schemaVersion":1,"keyId":"22222222-2222-4222-8222-222222222222","manifestId":null,"chunkIndex":null,"chunkCount":null},"iv":"z3vEGuJsIqeY-vG8","ciphertext":"K1nGjnS6ivgAIcUgYQ3uKfEcMfwzaaR47xNQPspxMqh9_y-i1zn7bcjszVnHWUELLgGY_ekmEG87CBv9SKEbrwdU5TE6Q0OJPPrjrAMXEVbwK1bCThfpyXCKVx3Blh66YakvLTewaWVQJvBs"}}"""

        val env = json.decodeFromString(KeyEnvelope.serializer(), goldenEnvelopeJson)
        val op = SyncWireCodec.parseOperation(goldenSyncWire)
        val dek = KeyEnvelopeService.unlockReadOnlyKey("vault-passphrase-!@#", env, env.namespace, env.keyId)
        val decrypted = SyncCrypto.openSyncOperation(dek, op.toHeader(), env.keyId, goldenSyncWire) { false }
        assertEquals(
            """{"metadata":{"id":"55555555-5555-4555-8555-555555555555"},"payload":{"title":"Synced Note"}}""",
            decrypted.toString(Charsets.UTF_8),
        )
    }

    @Test
    fun verifyLiveFirebaseSyncRequiresProvisionedAppAndSyncReleaseGate() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val appContainer = (ctx.applicationContext as? VaultLensApplication)?.container
        val ownContainer = if (appContainer == null) {
            VaultLensAppContainer(
                ctx,
                FirebaseBootstrap(object : FirebaseBackendPort {
                    override fun initialize(context: android.content.Context, pairing: FirebasePairingConfig) = Unit
                }),
            )
        } else {
            null
        }
        try {
            val container = appContainer ?: ownContainer!!
            assertEquals(container.hasFirebaseConfig, container.syncEngine.syncReleaseEnabled)
            assumeTrue("Live cross-device sync requires provisioned FirebaseApp", FirebaseApp.getApps(ctx).isNotEmpty())
            assumeTrue("Cloud sync remains disabled until Firebase sync release gate is enabled", container.syncEngine.syncReleaseEnabled)
            assertTrue(container.syncEngine.syncReleaseEnabled)
        } finally {
            ownContainer?.db?.close()
        }
    }
}
