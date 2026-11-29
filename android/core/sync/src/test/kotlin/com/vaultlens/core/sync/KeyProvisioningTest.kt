package com.vaultlens.core.sync

import androidx.room.Room
import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.KeyUsageBudget
import com.vaultlens.core.storage.ProfileWriterLock
import com.vaultlens.core.storage.SettingEntity
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class KeyProvisioningTest {

    private lateinit var db: VaultLensDatabase
    private lateinit var dbPhoneB: VaultLensDatabase
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var normalKeyStore: NormalKeyStore

    @Before
    fun setUp() {
        val app = RuntimeEnvironment.getApplication()
        db = Room.inMemoryDatabaseBuilder(
            app,
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        dbPhoneB = Room.inMemoryDatabaseBuilder(
            app,
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        writerLock = ProfileWriterLock()
        normalKeyStore = NormalKeyStore(db, writerLock)
    }

    @After
    fun tearDown() {
        db.close()
        dbPhoneB.close()
    }

    @Test
    fun `Normal DEK is independent of UID and recovery secret is 32-byte random Base64URL`() = runTest {
        val profileId = "11111111-1111-4111-8111-111111111111"
        val namespace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val b1 = normalKeyStore.createAndStoreLocalNormalKey(profileId, "uid-1", namespace)
        val b2 = normalKeyStore.createAndStoreLocalNormalKey(profileId, "uid-1", namespace)
        assertNotEquals(b1.recoverySecret, b2.recoverySecret)
        assertNotEquals(b1.envelope.keyId, b2.envelope.keyId)
        assertEquals(43, b1.recoverySecret.length) // 32 bytes unpadded Base64URL
        assertTrue(b1.writableDek.canEncrypt)
    }

    @Test
    fun `decideProvisioning prevents overwriting remote keyId or merging mismatched namespaces or tiers`() {
        val ns1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val ns2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val k1 = "11111111-1111-4111-8111-111111111111"
        val k2 = "22222222-2222-4222-8222-222222222222"

        assertEquals(ProvisioningDecision.CREATE, KeyProvisioning.decideProvisioning(KeyDescriptor(ns1, k1, null), null))
        assertEquals(ProvisioningDecision.SAME_KEY, KeyProvisioning.decideProvisioning(KeyDescriptor(ns1, k1, null), KeyDescriptor(ns1, k1, "dev-1")))
        assertEquals(ProvisioningDecision.RECOVERY_REQUIRED, KeyProvisioning.decideProvisioning(KeyDescriptor(ns1, k1, null), KeyDescriptor(ns1, k2, "dev-1")))
        assertEquals(ProvisioningDecision.NAMESPACE_MISMATCH, KeyProvisioning.decideProvisioning(KeyDescriptor(ns1, k1, null), KeyDescriptor(ns2, k1, "dev-1")))
        assertEquals(
            ProvisioningDecision.NAMESPACE_MISMATCH,
            KeyProvisioning.decideProvisioning(
                KeyDescriptor(ns1, k1, null, tier = StorageTier.NORMAL),
                KeyDescriptor(ns1, k1, "dev-1", tier = StorageTier.VAULT),
            ),
        )
    }

    @Test
    fun `tampered recovery payload fails closed and imported recovery key is strictly read-only`() = runTest {
        val namespace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val profileId = "11111111-1111-4111-8111-111111111111"
        val bundle = normalKeyStore.createAndStoreLocalNormalKey(profileId, "uid-1", namespace)

        val qrUri = RecoveryTransferCodec.exportQrUri(StorageTier.NORMAL, bundle.envelope, "Pixel")
        val importedDek = RecoveryTransferCodec.importReadOnly(
            rawInput = "  $qrUri\n",
            passphraseOrSecret = bundle.recoverySecret,
            expectedNamespace = namespace,
            expectedKeyId = bundle.envelope.keyId,
        )
        assertFalse("Imported recovery key must default to read-only", importedDek.canEncrypt)

        // Imported read-only key cannot encrypt outbound sync operations
        val header = SyncHeader(
            operationId = "33333333-3333-4333-8333-333333333333",
            uid = "uid-1",
            namespace = namespace,
            tier = StorageTier.NORMAL,
            deviceId = "44444444-4444-4444-8444-444444444444",
            generation = 1L,
            policyEpoch = 2L,
            recordId = "55555555-5555-4555-8555-555555555555",
            localRevision = 1L,
            targetRevision = "66666666-6666-4666-8666-666666666666",
            tombstone = false,
        )
        val meta = RecordMetadata(
            id = header.recordId,
            profileId = profileId,
            revision = 1L,
            kind = RecordKind.NOTE,
            policy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.CIPHERTEXT_OPT_IN, 1L),
            createdAt = "2026-11-28T12:00:00.000Z",
            updatedAt = "2026-11-28T12:00:00.000Z",
            state = RecordState.ACTIVE,
            origin = RecordOrigin.CAPTURED,
        )
        val access = SyncEncryptionAccess(profileId, bundle.envelope.keyId, namespace, 1L, importedDek) { true }
        val budget = object : KeyUsageBudget {
            override suspend fun reserve(profileId: String, namespace: String, keyId: String, policyEpoch: Long, isCancelled: () -> Boolean) = 1L
        }
        var denied = false
        try {
            SyncCrypto.prepareNormalSync(budget, access, header, SyncRecordPayloadInput(meta, "T", canonicalRecordJson = "{}"))
        } catch (_: CryptoPolicyException) {
            denied = true
        }
        assertTrue(denied)

        // Tampered JSON payload checksum fails closed
        val jsonPayload = RecoveryTransferCodec.exportTransferJson(StorageTier.VAULT, bundle.envelope, "Web")
        val tampered = jsonPayload.replace("Web", "Tampered")
        assertThrows(CryptoPolicyException::class.java) {
            RecoveryTransferCodec.importReadOnly(tampered, bundle.recoverySecret, namespace, bundle.envelope.keyId)
        }
        // Also verify Vault recovery envelope works with Vault password
        val vaultEnv = KeyEnvelopeService.createKeyEnvelope("vault-pass", namespace)
        val vaultQr = RecoveryTransferCodec.exportQrUri(StorageTier.VAULT, vaultEnv, "Web")
        val vaultReadOnly = RecoveryTransferCodec.importReadOnly(vaultQr, "vault-pass", namespace, vaultEnv.keyId)
        assertFalse(vaultReadOnly.canEncrypt)
    }

    @Test
    fun `deterministic per-UID key provisioning persists across restarts and detects wrapped AAD tampering`() = runTest {
        val profileId = "11111111-1111-4111-8111-111111111111"
        val namespace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"

        val first = normalKeyStore.getOrCreateNormalKey(uid = "uid-alice", profileId = profileId, namespace = namespace)
        val second = normalKeyStore.getOrCreateNormalKey(uid = "uid-alice", profileId = profileId, namespace = namespace)
        val bobKey = normalKeyStore.getOrCreateNormalKey(uid = "uid-bob", profileId = profileId, namespace = namespace)

        assertEquals(first.keyId, second.keyId)
        assertEquals(first.namespace, second.namespace)
        assertTrue(first.canEncrypt)
        assertNotEquals("Different UIDs must get independent keys", first.keyId, bobKey.keyId)

        // Simulate app restart with a fresh NormalKeyStore over the same Room DB
        normalKeyStore.clearCachedKeys()
        val restartedStore = NormalKeyStore(db, writerLock)
        val reloaded = restartedStore.loadUnlockedNormalKey(uid = "uid-alice", profileId = profileId)
        assertNotNull(reloaded)
        assertEquals(first.keyId, reloaded!!.keyId)
        assertTrue(reloaded.dek.key.encoded.contentEquals(first.dek.key.encoded))

        // Tampering with canEncrypt or keyId in Room settings must fail GCM AAD authentication
        restartedStore.clearCachedKeys()
        val wrappedKey = NormalKeyStore.deviceWrappedStorageKey(profileId, "uid-alice")
        val rawRecord = db.settingDao().get(wrappedKey)!!.stringValue!!
        val tamperedRecord = rawRecord.replace("\"canEncrypt\":true", "\"canEncrypt\":false")
        db.settingDao().upsert(SettingEntity(key = wrappedKey, valueType = "string", stringValue = tamperedRecord))
        assertNull("Tampered AAD-bound wrapped record must fail closed", restartedStore.loadUnlockedNormalKey("uid-alice", profileId))
    }

    @Test
    fun `end-to-end exportRecoveryBundle and importRecoveryBundle decrypt synced records on second device and Web`() = runTest {
        val profileId = NormalKeyStore.DEFAULT_PROFILE_ID
        val webCustomNamespace = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
        val phoneAStore = NormalKeyStore(db, writerLock, defaultProfileId = profileId, defaultNamespace = webCustomNamespace)
        val phoneBStore = NormalKeyStore(dbPhoneB, ProfileWriterLock(), defaultProfileId = profileId)

        // 1. Phone A provisions Normal key for uid-alice and encrypts a real Normal sync record
        val phoneAKey = phoneAStore.getOrCreateNormalKey(uid = "uid-alice", namespace = webCustomNamespace)
        val header = SyncHeader(
            operationId = "77777777-7777-4777-8777-777777777777",
            uid = "uid-alice",
            namespace = phoneAKey.namespace,
            tier = StorageTier.NORMAL,
            deviceId = "88888888-8888-4888-8888-888888888888",
            generation = 1L,
            policyEpoch = 2L,
            recordId = "99999999-9999-4999-8999-999999999999",
            localRevision = 1L,
            targetRevision = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
            tombstone = false,
        )
        val plaintextJson = """{"metadata":{"id":"99999999-9999-4999-8999-999999999999"},"payload":{"title":"Field Inspection Note"}}"""
        val meta = RecordMetadata(
            id = header.recordId,
            profileId = profileId,
            revision = 1L,
            kind = RecordKind.NOTE,
            policy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.CIPHERTEXT_OPT_IN, 1L),
            createdAt = "2026-11-29T10:00:00.000Z",
            updatedAt = "2026-11-29T10:00:00.000Z",
            state = RecordState.ACTIVE,
            origin = RecordOrigin.CAPTURED,
        )
        val accessA = SyncEncryptionAccess(profileId, phoneAKey.keyId, phoneAKey.namespace, 1L, phoneAKey.dek) { true }
        val budget = object : KeyUsageBudget {
            override suspend fun reserve(profileId: String, namespace: String, keyId: String, policyEpoch: Long, isCancelled: () -> Boolean) = 1L
        }
        val prepared = SyncCrypto.prepareNormalSync(
            budget = budget,
            access = accessA,
            header = header,
            record = SyncRecordPayloadInput(meta, "Field Inspection Note", canonicalRecordJson = plaintextJson),
        )

        // 2. Phone A exports Recovery Transfer JSON with user-chosen passphrase
        val recoveryPassphrase = "sunset-glacier-harbor-92!"
        val exportedJson = phoneAStore.exportRecoveryBundle(
            uid = "uid-alice",
            recoveryPassphrase = recoveryPassphrase,
        )

        // 3. Phone B inspects remote descriptor before import -> RecoveryRequired
        val remoteDescriptor = KeyDescriptor(
            namespace = phoneAKey.namespace,
            keyId = phoneAKey.keyId,
            writerDeviceId = header.deviceId,
            tier = StorageTier.NORMAL,
        )
        val preImportOutcome = KeyProvisioning.ensureNormalKeyProvisioned(
            keyStore = phoneBStore,
            uid = "uid-alice",
            remote = remoteDescriptor,
        )
        assertTrue(preImportOutcome is NormalProvisioningOutcome.RecoveryRequired)

        // Wrong passphrase or Vault-tier bundle fails closed
        assertFalse(phoneBStore.importRecoveryBundle("uid-alice", exportedJson, "wrong-passphrase"))
        val vaultTransfer = RecoveryTransferCodec.exportTransferJson(StorageTier.VAULT, phoneAKey.envelope, "Web")
        assertFalse(phoneBStore.importRecoveryBundle("uid-alice", vaultTransfer, recoveryPassphrase))

        // 4. Phone B imports Recovery Transfer JSON (with realistic copy-paste whitespace)
        assertTrue(phoneBStore.importRecoveryBundle("uid-alice", "\n  $exportedJson  \n", recoveryPassphrase))

        // Cold restart Phone B store -> unlocks without asking for passphrase again, defaults read-only
        val restartedPhoneBStore = NormalKeyStore(dbPhoneB, ProfileWriterLock(), defaultProfileId = profileId)
        val phoneBKey = restartedPhoneBStore.loadUnlockedNormalKey("uid-alice")
        assertNotNull(phoneBKey)
        assertEquals(phoneAKey.namespace, phoneBKey!!.namespace)
        assertEquals(phoneAKey.keyId, phoneBKey.keyId)
        assertFalse("Imported foreign key must default to read-only", phoneBKey.canEncrypt)

        // Decrypt Phone A's synced ciphertext on Phone B!
        val decryptedBytes = SyncCrypto.openSyncOperation(
            dek = phoneBKey.dek,
            expectedHeader = header,
            expectedKeyId = phoneBKey.keyId,
            wire = prepared.wire,
            isCancelled = { false },
        )
        assertEquals(plaintextJson, decryptedBytes.toString(Charsets.UTF_8))

        // Provisioning check on Phone B now reports SAME_KEY Ready
        val postImportOutcome = KeyProvisioning.ensureNormalKeyProvisioned(
            keyStore = restartedPhoneBStore,
            uid = "uid-alice",
            remote = remoteDescriptor,
        )
        assertEquals(
            ProvisioningDecision.SAME_KEY,
            (postImportOutcome as NormalProvisioningOutcome.Ready).decision,
        )

        // Explicit writer promotion unlocks outbound encryption on Phone B
        val promoted = restartedPhoneBStore.promoteImportedKeyToWritable("uid-alice")
        assertNotNull(promoted)
        assertTrue(promoted!!.canEncrypt)

        // Also verify raw Web KeyEnvelope JSON (without outer RecoveryTransferPayload) imports cleanly
        val parsedPayload = RecoveryTransferCodec.parseTransfer(exportedJson)
        val rawWebEnvelopeJson = Json { encodeDefaults = true }.encodeToString(parsedPayload.envelope)
        assertTrue(restartedPhoneBStore.importRecoveryBundle("uid-web-user", rawWebEnvelopeJson, recoveryPassphrase))
        val webImported = restartedPhoneBStore.loadUnlockedNormalKey("uid-web-user")
        assertNotNull(webImported)
        assertEquals(phoneAKey.keyId, webImported!!.keyId)
        assertFalse(webImported.canEncrypt)
    }
}
