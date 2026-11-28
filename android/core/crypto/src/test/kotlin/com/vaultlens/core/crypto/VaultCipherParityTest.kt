package com.vaultlens.core.crypto

import com.vaultlens.core.contracts.StorageTier
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertThrows
import org.junit.Test
import java.util.concurrent.atomic.AtomicLong

class VaultCipherParityTest {

    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }

    private val goldenEnvelopeJson =
        """{"version":1,"namespace":"11111111-1111-4111-8111-111111111111","keyId":"22222222-2222-4222-8222-222222222222","kdf":{"version":1,"iterations":600000,"salt":"az9Eo41z_kGfu548ufIL_w"},"wrapped":{"iv":"q03cMCNpokfh5Sab","ciphertext":"-pHPOy4XF9FSqIhO7FbTnKRX4y2qts_DKIfef0Dor7bnW8HAsEXqrOWbf8MVNr0f"},"canary":{"iv":"QarkM2ugE6wbw-Yv","ciphertext":"rYuxfkAnlITm8ZpHNL9179m2u8u2usgPhxDlMTRRcSNWuwj-OGSQ"}}"""
    private val goldenSealedJson =
        """{"identity":{"version":1,"purpose":"record","namespace":"11111111-1111-4111-8111-111111111111","tier":"VAULT","id":"33333333-3333-4333-8333-333333333333","revision":1,"schemaVersion":1,"keyId":"22222222-2222-4222-8222-222222222222","manifestId":null,"chunkIndex":null,"chunkCount":null},"iv":"_rk-qw1j_3K49SpM","ciphertext":"yEt85Bl8X2QFfP3Z-6WAHQncRyz_ZKYblLMdqoFqbRuz0XV3ZgcusWHgIrBNHQI7XA8-qD-fND_kHR0YxEt3HCL4x5b120tMRqy2cMBUZld5XSw"}"""
    private val goldenAad =
        """[1,"record","11111111-1111-4111-8111-111111111111","VAULT","33333333-3333-4333-8333-333333333333",1,1,"22222222-2222-4222-8222-222222222222",null,null,null]"""

    private class FakeBudget(initialCount: Long = 0L) : KeyUsageBudget {
        val count = AtomicLong(initialCount)
        override suspend fun reserve(
            profileId: String,
            namespace: String,
            keyId: String,
            policyEpoch: Long,
            isCancelled: () -> Boolean,
        ): Long {
            val next = count.incrementAndGet()
            if (next > KeyUsageBudget.KEY_INVOCATION_CAP) {
                count.decrementAndGet()
                throw CryptoPolicyException("QUOTA")
            }
            return next
        }
    }

    @Test
    fun `AAD matches Web vector byte-for-byte and decrypts Web CiphertextEnvelope`() {
        val keyEnv = json.decodeFromString(KeyEnvelope.serializer(), goldenEnvelopeJson)
        val dek = KeyEnvelopeService.unlockReadOnlyKey("vault-passphrase-!@#", keyEnv, keyEnv.namespace, keyEnv.keyId)
        val sealed = json.decodeFromString(CiphertextEnvelope.serializer(), goldenSealedJson)

        val aad = EnvelopeAad.authenticatedData(sealed.identity).toString(Charsets.UTF_8)
        assertEquals(goldenAad, aad)

        val opened = VaultCipher.openEnvelope(dek, sealed.identity, sealed) { false }
        assertEquals(
            """{"title":"Sealed Vault Note","body":"Top secret field observation"}""",
            opened.toString(Charsets.UTF_8),
        )
    }

    @Test
    fun `rejects tampered IV, tampered ciphertext, reordered chunkIndex, and mismatched pointer identity`() = runTest {
        val keyEnv = KeyEnvelopeService.createKeyEnvelope("pass", "11111111-1111-4111-8111-111111111111")
        val dek = KeyEnvelopeService.unlockKeyEnvelope("pass", keyEnv, keyEnv.namespace, keyEnv.keyId)
        val cipher = VaultCipher(FakeBudget())
        val ctx = EncryptionContext("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", 1L) { false }
        val chunkId = EnvelopeIdentity(
            purpose = EnvelopePurpose.BLOB_CHUNK,
            namespace = keyEnv.namespace,
            tier = StorageTier.VAULT,
            id = "44444444-4444-4444-8444-444444444444",
            revision = 1L,
            keyId = keyEnv.keyId,
            manifestId = "55555555-5555-4555-8555-555555555555",
            chunkIndex = 0,
            chunkCount = 2,
        )
        val sealed1 = cipher.seal(ctx, dek, chunkId, "chunk zero".encodeToByteArray())
        val sealed2 = cipher.seal(ctx, dek, chunkId, "chunk zero".encodeToByteArray())
        assertNotEquals("Fresh random IVs must never collide", sealed1.iv, sealed2.iv)

        // Tampered IV
        val badIv = sealed1.iv.replaceRange(0, 1, if (sealed1.iv[0] == 'A') "B" else "A")
        assertThrows(CryptoPolicyException::class.java) {
            VaultCipher.openEnvelope(dek, chunkId, sealed1.copy(iv = badIv)) { false }
        }

        // Tampered ciphertext
        val badCt = sealed1.ciphertext.replaceRange(0, 1, if (sealed1.ciphertext[0] == 'A') "B" else "A")
        assertThrows(CryptoPolicyException::class.java) {
            VaultCipher.openEnvelope(dek, chunkId, sealed1.copy(ciphertext = badCt)) { false }
        }

        // Reordered chunkIndex against expected pointer identity
        val expectedChunk1 = chunkId.copy(chunkIndex = 1)
        assertThrows(CryptoPolicyException::class.java) {
            VaultCipher.openEnvelope(dek, expectedChunk1, sealed1) { false }
        }

        // Mismatched namespace
        val wrongNs = chunkId.copy(namespace = "99999999-9999-4999-8999-999999999999")
        assertThrows(CryptoPolicyException::class.java) {
            VaultCipher.openEnvelope(dek, wrongNs, sealed1) { false }
        }
    }

    @Test
    fun `rejects seal once key invocation budget reaches 2^24 and rejects read-only keys`() = runTest {
        val keyEnv = KeyEnvelopeService.createKeyEnvelope("pass", "11111111-1111-4111-8111-111111111111")
        val rwDek = KeyEnvelopeService.unlockKeyEnvelope("pass", keyEnv, keyEnv.namespace, keyEnv.keyId)
        val roDek = KeyEnvelopeService.unlockReadOnlyKey("pass", keyEnv, keyEnv.namespace, keyEnv.keyId)
        val ctx = EncryptionContext("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", 1L) { false }
        val identity = EnvelopeIdentity(
            purpose = EnvelopePurpose.RECORD,
            namespace = keyEnv.namespace,
            tier = StorageTier.VAULT,
            id = "44444444-4444-4444-8444-444444444444",
            revision = 1L,
            keyId = keyEnv.keyId,
        )

        val readOnlyCipher = VaultCipher(FakeBudget())
        var roRejected = false
        try {
            readOnlyCipher.seal(ctx, roDek, identity, byteArrayOf(1, 2, 3))
        } catch (e: CryptoPolicyException) {
            roRejected = e.message == "POLICY_DENIED"
        }
        assertEquals(true, roRejected)

        val nearCapCipher = VaultCipher(FakeBudget(KeyUsageBudget.KEY_INVOCATION_CAP - 1L))
        val ok = nearCapCipher.seal(ctx, rwDek, identity, byteArrayOf(1, 2, 3))
        assertArrayEquals(byteArrayOf(1, 2, 3), VaultCipher.openEnvelope(roDek, identity, ok) { false })

        var capRejected = false
        try {
            nearCapCipher.seal(ctx, rwDek, identity, byteArrayOf(4, 5, 6))
        } catch (e: CryptoPolicyException) {
            capRejected = e.message == "QUOTA"
        }
        assertEquals(true, capRejected)
    }
}
