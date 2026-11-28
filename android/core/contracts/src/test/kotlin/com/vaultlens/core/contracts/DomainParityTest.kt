package com.vaultlens.core.contracts

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class DomainParityTest {

    private val json = Json {
        ignoreUnknownKeys = false
        encodeDefaults = true
    }

    @Test
    fun `parses real Web RecordMetadata JSON sample with 1-to-1 field parity`() {
        val raw = """
            {
              "schemaVersion": 1,
              "id": "11111111-1111-4111-8111-111111111111",
              "profileId": "22222222-2222-4222-8222-222222222222",
              "revision": 2,
              "kind": "note",
              "policy": {
                "storage": "NORMAL",
                "egress": "CIPHERTEXT_ONLY",
                "sync": "CIPHERTEXT_OPT_IN",
                "version": 1
              },
              "createdAt": "2026-11-28T10:00:00.000Z",
              "updatedAt": "2026-11-28T10:05:00.000Z",
              "state": "active",
              "lineage": [
                {
                  "id": "33333333-3333-4333-8333-333333333333",
                  "profileId": "22222222-2222-4222-8222-222222222222",
                  "revision": 1,
                  "policyVersion": 1,
                  "page": 1,
                  "offsets": { "start": 0, "end": 12 }
                }
              ],
              "origin": "derived"
            }
        """.trimIndent()

        val parsed = json.decodeFromString(RecordMetadata.serializer(), raw)
        assertEquals(RecordKind.NOTE, parsed.kind)
        assertEquals(RecordState.ACTIVE, parsed.state)
        assertEquals(RecordOrigin.DERIVED, parsed.origin)
        assertEquals(StorageTier.NORMAL, parsed.policy.storage)
        assertEquals(EgressPolicy.CIPHERTEXT_ONLY, parsed.policy.egress)
        assertEquals(SyncPolicy.CIPHERTEXT_OPT_IN, parsed.policy.sync)
        assertEquals(1, parsed.lineage.size)
        assertEquals(1, parsed.lineage[0].page)
        assertEquals(0L, parsed.lineage[0].offsets?.start)
        assertEquals(12L, parsed.lineage[0].offsets?.end)
    }

    @Test
    fun `parses Web DateOnly and ExecutionOutcome JSON samples`() {
        val dateRaw = """{"date":"2026-11-28","zone":"America/New_York"}"""
        val dateParsed = json.decodeFromString(DateOnly.serializer(), dateRaw)
        assertEquals("2026-11-28", dateParsed.date)
        assertEquals("America/New_York", dateParsed.zone)

        val outcomeRaw = """
            {
              "status": "failure",
              "requestedMode": "ONLY_ON_DEVICE",
              "observedSource": "UNKNOWN",
              "configVersion": 3,
              "error": {
                "code": "CAPABILITY_UNAVAILABLE",
                "retryable": true
              }
            }
        """.trimIndent()
        val outcomeParsed = json.decodeFromString(ExecutionOutcome.serializer(), outcomeRaw)
        assertTrue(outcomeParsed is ExecutionOutcome.Failure)
        val failure = outcomeParsed as ExecutionOutcome.Failure
        assertEquals(RequestedSdkMode.ONLY_ON_DEVICE, failure.requestedMode)
        assertEquals(ObservedInferenceSource.UNKNOWN, failure.observedSource)
        assertEquals(SafeErrorCode.CAPABILITY_UNAVAILABLE, failure.error.code)
        assertTrue(failure.error.retryable)
    }

    @Test
    fun `rejects invalid policy combinations and secret policy violations`() {
        assertThrows(IllegalArgumentException::class.java) {
            RecordPolicy(
                storage = StorageTier.VAULT,
                egress = EgressPolicy.APPROVED_CLOUD,
                sync = SyncPolicy.NEVER,
                version = 1L
            )
        }
        assertThrows(IllegalArgumentException::class.java) {
            RecordPolicy(
                storage = StorageTier.NORMAL,
                egress = EgressPolicy.NEVER,
                sync = SyncPolicy.CIPHERTEXT_OPT_IN,
                version = 1L
            )
        }

        val normalPolicy = RecordPolicy(
            storage = StorageTier.NORMAL,
            egress = EgressPolicy.NEVER,
            sync = SyncPolicy.NEVER,
            version = 1L
        )
        assertThrows(IllegalArgumentException::class.java) {
            RecordMetadata(
                schemaVersion = 1,
                id = "11111111-1111-4111-8111-111111111111",
                profileId = "22222222-2222-4222-8222-222222222222",
                revision = 1L,
                kind = RecordKind.SECRET,
                policy = normalPolicy,
                createdAt = "2026-11-28T10:00:00.000Z",
                updatedAt = "2026-11-28T10:00:00.000Z",
                state = RecordState.ACTIVE,
                lineage = emptyList(),
                origin = RecordOrigin.CAPTURED
            )
        }
    }

    @Test
    fun `rejects invalid ZoneId, surrogate-splitting UTF-16 offsets, and non-positive revisions`() {
        assertThrows(IllegalArgumentException::class.java) {
            DateOnly(date = "2026-11-28", zone = "Mars/Olympus_Mons")
        }
        assertThrows(IllegalArgumentException::class.java) {
            DateOnly(date = "2026-02-30", zone = "UTC")
        }
        assertThrows(IllegalArgumentException::class.java) {
            SourceRef(
                id = "11111111-1111-4111-8111-111111111111",
                profileId = "22222222-2222-4222-8222-222222222222",
                revision = 0L,
                policyVersion = 1L
            )
        }

        val emojiText = "A\uD83D\uDD12B" // "A🔒B", UTF-16 indices: A=0, high=1, low=2, B=3
        assertTrue(Utf16Offsets(1, 3).isValidFor(emojiText))
        assertFalse(Utf16Offsets(1, 2).isValidFor(emojiText))
        assertFalse(Utf16Offsets(2, 4).isValidFor(emojiText))
        assertThrows(IllegalArgumentException::class.java) {
            Utf16Offsets(3, 3)
        }
    }
}
