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
import com.vaultlens.core.storage.VaultLensDatabase
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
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
    private lateinit var writerLock: ProfileWriterLock
    private lateinit var normalKeyStore: NormalKeyStore

    @Before
    fun setUp() {
        db = Room.inMemoryDatabaseBuilder(
            RuntimeEnvironment.getApplication(),
            VaultLensDatabase::class.java,
        ).allowMainThreadQueries().build()
        writerLock = ProfileWriterLock()
        normalKeyStore = NormalKeyStore(db, writerLock)
    }

    @After
    fun tearDown() {
        db.close()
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
    fun `decideProvisioning prevents overwriting remote keyId or merging mismatched namespaces`() {
        val ns1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val ns2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
        val k1 = "11111111-1111-4111-8111-111111111111"
        val k2 = "22222222-2222-4222-8222-222222222222"

        assertEquals(ProvisioningDecision.CREATE, KeyProvisioning.decideProvisioning(KeyDescriptor(ns1, k1, null), null))
        assertEquals(ProvisioningDecision.SAME_KEY, KeyProvisioning.decideProvisioning(KeyDescriptor(ns1, k1, null), KeyDescriptor(ns1, k1, "dev-1")))
        assertEquals(ProvisioningDecision.RECOVERY_REQUIRED, KeyProvisioning.decideProvisioning(KeyDescriptor(ns1, k1, null), KeyDescriptor(ns1, k2, "dev-1")))
        assertEquals(ProvisioningDecision.NAMESPACE_MISMATCH, KeyProvisioning.decideProvisioning(KeyDescriptor(ns1, k1, null), KeyDescriptor(ns2, k1, "dev-1")))
    }

    @Test
    fun `tampered recovery payload fails closed and imported recovery key is strictly read-only`() = runTest {
        val namespace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val profileId = "11111111-1111-4111-8111-111111111111"
        val bundle = normalKeyStore.createAndStoreLocalNormalKey(profileId, "uid-1", namespace)

        val qrUri = RecoveryTransferCodec.exportQrUri(StorageTier.NORMAL, bundle.envelope, "Pixel")
        val importedDek = RecoveryTransferCodec.importReadOnly(
            rawInput = qrUri,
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
}
