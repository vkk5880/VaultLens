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

    @Test
    fun `tolerates valid markdown JSON fences while rejecting unsafe fences, blank fields, and stale repairs`() = runTest {
        val fencedJson = """
            ```json
            {"kind":"finish","answer":"Tax filing deadline is April 15.","citations":["ev-1"]}
            ```
        """.trimIndent()
        val fencedResult = StructuredOutputValidator.parseStrict(fencedJson) as StructuredValidationResult.Valid
        val finish = fencedResult.proposal as StructuredProposal.Finish
        assertEquals("Tax filing deadline is April 15.", finish.answer)
        assertEquals(listOf("ev-1"), finish.citationHandles)

        val bareFence = "```\n{\"kind\":\"clarify\",\"question\":\"Which year?\"}\n```"
        val bareResult = StructuredOutputValidator.parseStrict(bareFence) as StructuredValidationResult.Valid
        assertEquals("Which year?", (bareResult.proposal as StructuredProposal.Clarify).question)

        val singleLineFence = """```json {"kind":"tool_call","tool":"update_memory","arguments":{"id":"1"}}```"""
        val singleResult = StructuredOutputValidator.parseStrict(singleLineFence) as StructuredValidationResult.Valid
        assertEquals("propose_update", (singleResult.proposal as StructuredProposal.ToolCall).tool)

        // Non-JSON fence or unclosed fence or trailing prose must fail closed
        assertTrue(StructuredOutputValidator.parseStrict("```python\n{\"kind\":\"clarify\",\"question\":\"x\"}\n```") is StructuredValidationResult.Rejected)
        assertTrue(StructuredOutputValidator.parseStrict("```json\n{\"kind\":\"clarify\",\"question\":\"x\"}") is StructuredValidationResult.Rejected)
        assertTrue(StructuredOutputValidator.parseStrict("Here is JSON:\n```json\n{\"kind\":\"clarify\",\"question\":\"x\"}\n```") is StructuredValidationResult.Rejected)

        // Blank tool / clarify question rejected
        assertTrue(StructuredOutputValidator.parseStrict("""{"kind":"tool_call","tool":"   ","arguments":{}}""") is StructuredValidationResult.Rejected)
        assertTrue(StructuredOutputValidator.parseStrict("""{"kind":"clarify","question":"  "}""") is StructuredValidationResult.Rejected)

        // Epoch advancing mid-repair rejects as STALE_OPERATION
        var currentEpoch = 1L
        val ctx = OperationContext("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", 1L, 1L, 1L, OperationPurpose.INFER)
        val staleResult = StructuredOutputValidator.parseWithSingleRepair(
            rawJson = "bad",
            ctx = ctx,
            activeEpoch = { currentEpoch },
            nowElapsedMs = { 0L },
            repairCall = {
                currentEpoch = 2L
                """{"kind":"clarify","question":"Recovered?"}""" to ObservedInferenceSource.ON_DEVICE
            },
        )
        assertEquals(StructuredValidationResult.Rejected("STALE_OPERATION"), staleResult)
    }
}
