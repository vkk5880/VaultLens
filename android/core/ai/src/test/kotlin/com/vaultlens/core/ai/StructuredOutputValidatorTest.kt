package com.vaultlens.core.ai

import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.OperationContext
import com.vaultlens.core.contracts.OperationPurpose
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class StructuredOutputValidatorTest {

    @Test
    fun `rejects duplicate keys, extra fields, depth over 8, oversized JSON, NaN, and normalizes legacy aliases`() = runTest {
        // Duplicate keys
        val dup = """{"kind":"clarify","question":"a","question":"b"}"""
        assertTrue(StructuredOutputValidator.parseStrict(dup) is StructuredValidationResult.Rejected)

        // Extra unknown property
        val extra = """{"kind":"clarify","question":"a","extra":1}"""
        assertTrue(StructuredOutputValidator.parseStrict(extra) is StructuredValidationResult.Rejected)

        // NaN
        val nan = """{"kind":"tool_call","tool":"calculate","arguments":{"a":NaN}}"""
        assertTrue(StructuredOutputValidator.parseStrict(nan) is StructuredValidationResult.Rejected)

        // Depth > 8
        val deep = """{"kind":"tool_call","tool":"search_memory","arguments":{"a":{"b":{"c":{"d":{"e":{"f":{"g":{"h":1}}}}}}}}}"""
        assertTrue(StructuredOutputValidator.parseStrict(deep) is StructuredValidationResult.Rejected)

        // Oversized (> 16 KiB)
        val huge = """{"kind":"finish","answer":"${"x".repeat(17_000)}","citations":[]}"""
        val hugeRes = StructuredOutputValidator.parseStrict(huge)
        assertEquals(StructuredValidationResult.Rejected("QUOTA"), hugeRes)

        // Legacy alias normalization
        val legacy = """{"kind":"save_memory","tool":"save_memory"}"""
        assertTrue(StructuredOutputValidator.parseStrict(legacy) is StructuredValidationResult.Rejected)
        val legacyCall = """{"kind":"tool_call","tool":"save_memory","arguments":{"summary":"hello"}}"""
        val valid = StructuredOutputValidator.parseStrict(legacyCall) as StructuredValidationResult.Valid
        assertEquals("propose_save", (valid.proposal as StructuredProposal.ToolCall).tool)

        // Single same-privacy repair attempt
        val ctx = OperationContext("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", 1L, 1L, 1L, OperationPurpose.INFER)
        val repaired = StructuredOutputValidator.parseWithSingleRepair(
            rawJson = "not-json",
            ctx = ctx,
            activeEpoch = { 1L },
            nowElapsedMs = { 0L },
            repairCall = { """{"kind":"clarify","question":"Which file?"}""" to ObservedInferenceSource.ON_DEVICE },
            expectedSamePrivacySource = ObservedInferenceSource.ON_DEVICE,
        )
        assertTrue(repaired is StructuredValidationResult.Valid && repaired.repaired)
    }
}
