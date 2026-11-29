package com.vaultlens.core.sync

import com.vaultlens.core.contracts.EgressPolicy
import com.vaultlens.core.contracts.RecordKind
import com.vaultlens.core.contracts.RecordMetadata
import com.vaultlens.core.contracts.RecordOrigin
import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.RecordState
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.contracts.SyncPolicy
import com.vaultlens.core.crypto.CryptoPolicyException
import com.vaultlens.core.crypto.KeyEnvelope
import com.vaultlens.core.crypto.KeyEnvelopeService
import com.vaultlens.core.crypto.KeyUsageBudget
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.atomic.AtomicLong

class SyncWireParityTest {

    private val json = Json { ignoreUnknownKeys = false; encodeDefaults = true }

    private val goldenEnvelopeJson =
        """{"version":1,"namespace":"11111111-1111-4111-8111-111111111111","keyId":"22222222-2222-4222-8222-222222222222","kdf":{"version":1,"iterations":600000,"salt":"az9Eo41z_kGfu548ufIL_w"},"wrapped":{"iv":"q03cMCNpokfh5Sab","ciphertext":"-pHPOy4XF9FSqIhO7FbTnKRX4y2qts_DKIfef0Dor7bnW8HAsEXqrOWbf8MVNr0f"},"canary":{"iv":"QarkM2ugE6wbw-Yv","ciphertext":"rYuxfkAnlITm8ZpHNL9179m2u8u2usgPhxDlMTRRcSNWuwj-OGSQ"}}"""
    private val goldenSyncWire =
        """{"version":1,"operationId":"33333333-3333-4333-8333-333333333333","uid":"aliceGoogleUid01","namespace":"11111111-1111-4111-8111-111111111111","tier":"NORMAL","deviceId":"44444444-4444-4444-8444-444444444444","generation":1,"policyEpoch":5,"recordId":"55555555-5555-4555-8555-555555555555","localRevision":1,"baseRevision":null,"targetRevision":"66666666-6666-4666-8666-666666666666","tombstone":false,"sealed":{"identity":{"version":1,"purpose":"sync","namespace":"11111111-1111-4111-8111-111111111111","tier":"NORMAL","id":"55555555-5555-4555-8555-555555555555","revision":1,"schemaVersion":1,"keyId":"22222222-2222-4222-8222-222222222222","manifestId":null,"chunkIndex":null,"chunkCount":null},"iv":"z3vEGuJsIqeY-vG8","ciphertext":"K1nGjnS6ivgAIcUgYQ3uKfEcMfwzaaR47xNQPspxMqh9_y-i1zn7bcjszVnHWUELLgGY_ekmEG87CBv9SKEbrwdU5TE6Q0OJPPrjrAMXEVbwK1bCThfpyXCKVx3Blh66YakvLTewaWVQJvBs"}}"""
    private val goldenSyncDigest = "331069009f08b9b8a27df033a384f3aefbaa911730e4e0702ce29152299acb79"

    @Test
    fun `operationDigest and openSyncOperation match WebCrypto SyncOperation vector byte-for-byte`() {
        val parsed = SyncWireCodec.parseOperation(goldenSyncWire)
        assertEquals(goldenSyncWire, SyncWireCodec.canonicalOperation(parsed))
        assertEquals(goldenSyncDigest, SyncWireCodec.operationDigest(goldenSyncWire))

        val broker = SyncWireCodec.brokerEnvelope(goldenSyncWire)
        assertEquals(parsed, SyncWireCodec.parseBrokerEnvelope(broker))

        val keyEnv = json.decodeFromString(KeyEnvelope.serializer(), goldenEnvelopeJson)
        val dek = KeyEnvelopeService.unlockReadOnlyKey("vault-passphrase-!@#", keyEnv, keyEnv.namespace, keyEnv.keyId)
        val plaintext = SyncCrypto.openSyncOperation(dek, parsed.toHeader(), keyEnv.keyId, goldenSyncWire) { false }
        assertEquals(
            """{"metadata":{"id":"55555555-5555-4555-8555-555555555555"},"payload":{"title":"Synced Note"}}""",
            plaintext.toString(Charsets.UTF_8),
        )
    }

    @Test
    fun `prepareNormalSync and prepareVaultSync reject SECRET, NEVER, and oversized records`() = runTest {
        val namespace = "11111111-1111-4111-8111-111111111111"
        val profileId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val recordId = "55555555-5555-4555-8555-555555555555"
        val keyEnv = KeyEnvelopeService.createKeyEnvelope("sync-pw", namespace)
        val dek = KeyEnvelopeService.unlockKeyEnvelope("sync-pw", keyEnv, namespace, keyEnv.keyId)
        val counter = AtomicLong(0L)
        val budget = object : KeyUsageBudget {
            override suspend fun reserve(profileId: String, namespace: String, keyId: String, policyEpoch: Long, isCancelled: () -> Boolean) =
                counter.incrementAndGet()
        }
        val access = SyncEncryptionAccess(profileId, keyEnv.keyId, namespace, policyEpoch = 1L, dek = dek) { true }
        val header = SyncHeader(
            operationId = "33333333-3333-4333-8333-333333333333",
            uid = "aliceGoogleUid01",
            namespace = namespace,
            tier = StorageTier.NORMAL,
            deviceId = "44444444-4444-4444-8444-444444444444",
            generation = 1L,
            policyEpoch = 2L,
            recordId = recordId,
            localRevision = 1L,
            baseRevision = null,
            targetRevision = "66666666-6666-4666-8666-666666666666",
            tombstone = false,
        )

        val validMeta = RecordMetadata(
            id = recordId,
            profileId = profileId,
            revision = 1L,
            kind = RecordKind.NOTE,
            policy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.CIPHERTEXT_OPT_IN, 1L),
            createdAt = "2026-11-28T12:00:00.000Z",
            updatedAt = "2026-11-28T12:00:00.000Z",
            state = RecordState.ACTIVE,
            origin = RecordOrigin.CAPTURED,
        )
        val prepared = SyncCrypto.prepareNormalSync(
            budget,
            access,
            header,
            SyncRecordPayloadInput(validMeta, "Note", canonicalRecordJson = """{"text":"hello sync"}"""),
        )
        assertEquals(1L, counter.get())
        assertEquals("""{"text":"hello sync"}""", SyncCrypto.openSyncOperation(dek, header, keyEnv.keyId, prepared.wire) { false }.toString(Charsets.UTF_8))

        // Reject NEVER sync
        val neverMeta = validMeta.copy(policy = RecordPolicy(StorageTier.NORMAL, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.NEVER, 1L))
        var neverDenied = false
        try {
            SyncCrypto.prepareNormalSync(budget, access, header, SyncRecordPayloadInput(neverMeta, "N", canonicalRecordJson = "{}"))
        } catch (_: CryptoPolicyException) {
            neverDenied = true
        }
        assertTrue(neverDenied)

        // Reject SECRET even in VAULT
        val secretMeta = validMeta.copy(
            kind = RecordKind.SECRET,
            policy = RecordPolicy(StorageTier.VAULT, EgressPolicy.CIPHERTEXT_ONLY, SyncPolicy.NEVER, 1L),
        )
        var secretDenied = false
        try {
            SyncCrypto.prepareVaultSync(budget, access, header.copy(tier = StorageTier.VAULT), SyncRecordPayloadInput(secretMeta, "S", canonicalRecordJson = "{}"))
        } catch (_: CryptoPolicyException) {
            secretDenied = true
        }
        assertTrue(secretDenied)

        // Reject > 90 KiB plaintext
        val oversized = "x".repeat(SyncWireCodec.MAX_PLAINTEXT_BYTES + 1)
        var quotaDenied = false
        try {
            SyncCrypto.prepareNormalSync(budget, access, header, SyncRecordPayloadInput(validMeta, "Big", canonicalRecordJson = oversized))
        } catch (e: CryptoPolicyException) {
            quotaDenied = e.message == "QUOTA"
        }
        assertTrue(quotaDenied)
    }

    @Test
    fun `reconstructFromRemoteFields, unsealRemoteRecord, tombstone sealing, and STALE_OPERATION preservation`() = runTest {
        val parsedGolden = SyncWireCodec.parseOperation(goldenSyncWire)
        val reconstructed = SyncWireCodec.reconstructFromRemoteFields(
            uid = parsedGolden.uid,
            recordId = parsedGolden.recordId,
            namespace = parsedGolden.namespace,
            tier = parsedGolden.tier,
            revision = parsedGolden.targetRevision,
            operationId = parsedGolden.operationId,
            deviceId = parsedGolden.deviceId,
            generation = parsedGolden.generation,
            keyId = parsedGolden.sealed.identity.keyId,
            localRevision = parsedGolden.localRevision,
            baseRevision = parsedGolden.baseRevision,
            tombstone = parsedGolden.tombstone,
            iv = parsedGolden.sealed.iv,
            ciphertext = parsedGolden.sealed.ciphertext,
            expectedDigestHex = goldenSyncDigest,
        )
        assertEquals(goldenSyncDigest, SyncWireCodec.operationDigest(reconstructed))

        val keyEnv = json.decodeFromString(KeyEnvelope.serializer(), goldenEnvelopeJson)
        val dek = KeyEnvelopeService.unlockReadOnlyKey("vault-passphrase-!@#", keyEnv, keyEnv.namespace, keyEnv.keyId)
        val goldenSnap = RemoteRecordSnapshot(
            recordId = parsedGolden.recordId,
            revision = parsedGolden.targetRevision,
            tombstone = false,
            wire = reconstructed,
            digestHex = goldenSyncDigest,
        )
        val unsealedGolden = SyncCrypto.unsealRemoteRecord(
            dek = dek,
            snapshot = goldenSnap,
            expectedUid = parsedGolden.uid,
            expectedNamespace = parsedGolden.namespace,
            expectedKeyId = keyEnv.keyId,
        )
        assertEquals("Synced Note", unsealedGolden.title)
        assertEquals(parsedGolden.recordId, unsealedGolden.recordId)

        // Verify post-decrypt cancellation preserves STALE_OPERATION instead of masking as POLICY_DENIED
        var calls = 0
        var staleThrown = false
        try {
            SyncCrypto.openSyncOperation(dek, parsedGolden.toHeader(), keyEnv.keyId, goldenSyncWire) {
                calls++
                calls >= 2
            }
        } catch (e: CryptoPolicyException) {
            staleThrown = e.message == "STALE_OPERATION"
        }
        assertTrue(staleThrown)

        // Verify NormalRecord canonical JSON + Tombstone round-trip
        val namespace = "11111111-1111-4111-8111-111111111111"
        val profileId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
        val recordId = "55555555-5555-4555-8555-555555555555"
        val freshEnv = KeyEnvelopeService.createKeyEnvelope("sync-pw", namespace)
        val rwDek = KeyEnvelopeService.unlockKeyEnvelope("sync-pw", freshEnv, namespace, freshEnv.keyId)
        val budget = object : KeyUsageBudget {
            override suspend fun reserve(profileId: String, namespace: String, keyId: String, policyEpoch: Long, isCancelled: () -> Boolean) = 1L
        }
        val access = SyncEncryptionAccess(profileId, freshEnv.keyId, namespace, policyEpoch = 1L, dek = rwDek) { true }
        val tombstoneHeader = SyncHeader(
            operationId = "77777777-7777-4777-8777-777777777777",
            uid = "aliceGoogleUid01",
            namespace = namespace,
            tier = StorageTier.NORMAL,
            deviceId = "44444444-4444-4444-8444-444444444444",
            generation = 2L,
            policyEpoch = 2L,
            recordId = recordId,
            localRevision = 2L,
            baseRevision = "66666666-6666-4666-8666-666666666666",
            targetRevision = "88888888-8888-4888-8888-888888888888",
            tombstone = true,
        )
        val tombOp = SyncCrypto.prepareNormalTombstone(budget, access, tombstoneHeader)
        val tombSnap = RemoteRecordSnapshot(
            recordId = recordId,
            revision = tombstoneHeader.targetRevision,
            tombstone = true,
            wire = tombOp.wire,
            digestHex = tombOp.digestHex,
        )
        val unsealedTomb = SyncCrypto.unsealRemoteRecord(rwDek, tombSnap, "aliceGoogleUid01", namespace, freshEnv.keyId)
        assertTrue(unsealedTomb.tombstone)
        assertEquals("", unsealedTomb.body)
        assertEquals(2L, unsealedTomb.localRevision)
    }
}
