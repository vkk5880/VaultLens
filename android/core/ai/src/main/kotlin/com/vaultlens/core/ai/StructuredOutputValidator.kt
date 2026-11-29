package com.vaultlens.core.ai

import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.OperationContext
import com.vaultlens.core.policy.PolicyDeniedException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.math.BigDecimal

sealed class StructuredProposal {
    data class ToolCall(
        val tool: String,
        val arguments: Map<String, JsonElement>,
    ) : StructuredProposal()

    data class Finish(
        val answer: String,
        val citationHandles: List<String>,
    ) : StructuredProposal()

    data class Clarify(
        val question: String,
    ) : StructuredProposal()
}

sealed class StructuredValidationResult {
    data class Valid(val proposal: StructuredProposal, val repaired: Boolean = false) : StructuredValidationResult()
    data class Rejected(val reasonCode: String) : StructuredValidationResult()
}

/**
 * Fail-closed bounded JSON validator for model outputs:
 * - Pre-parse byte cap <= 16 KiB
 * - Tolerates optional markdown JSON code fences (` ```json ... ``` `) emitted by Gemini 3+ models
 * - Nesting depth <= 8, array length <= 50, string length <= 4 KiB
 * - Rejects duplicate object keys, unknown properties, blank tool/question fields, and NaN/Infinity
 * - Normalizes legacy aliases (`save_memory` -> `propose_save`, etc.)
 * - Permits at most ONE same-privacy repair attempt within the shared OperationContext deadline.
 */
object StructuredOutputValidator {
    const val MAX_JSON_BYTES = 16 * 1024
    const val MAX_DEPTH = 8
    const val MAX_ARRAY_LEN = 50
    const val MAX_STRING_LEN = 4096

    private val ALIASES = mapOf(
        "save_memory" to "propose_save",
        "update_memory" to "propose_update",
        "delete_memory" to "propose_delete",
    )

    private val ALLOWED_TOP_KEYS = setOf("kind", "tool", "arguments", "answer", "citations", "question")

    internal fun unwrapMarkdownCodeFence(trimmed: String): String? {
        if (!trimmed.startsWith("```")) return trimmed
        if (!trimmed.endsWith("```") || trimmed.length < 6) return null
        val afterOpeningFence = trimmed.substring(3, trimmed.length - 3)
        val newlineIdx = afterOpeningFence.indexOf('\n')
        val body = if (newlineIdx >= 0) {
            val langTag = afterOpeningFence.substring(0, newlineIdx).trim()
            if (langTag.isNotEmpty() && !langTag.equals("json", ignoreCase = true)) {
                return null
            }
            afterOpeningFence.substring(newlineIdx + 1).trim()
        } else {
            val single = afterOpeningFence.trimStart()
            if (single.startsWith("json", ignoreCase = true) &&
                (single.length == 4 || single[4].isWhitespace())
            ) {
                single.substring(4).trim()
            } else if (single.startsWith("{")) {
                single.trim()
            } else {
                return null
            }
        }
        return body.takeIf { it.isNotEmpty() }
    }

    fun parseStrict(rawJson: String): StructuredValidationResult {
        val bytes = rawJson.toByteArray(Charsets.UTF_8)
        if (bytes.isEmpty() || bytes.size > MAX_JSON_BYTES) {
            return StructuredValidationResult.Rejected("QUOTA")
        }
        val unwrapped = unwrapMarkdownCodeFence(rawJson.trim())
            ?: return StructuredValidationResult.Rejected("INVALID_INPUT")
        if (!unwrapped.startsWith("{") || !unwrapped.endsWith("}")) {
            return StructuredValidationResult.Rejected("INVALID_INPUT")
        }

        val parsedElement = try {
            StrictJsonScanner(unwrapped).parseRootObject()
        } catch (e: StrictScanException) {
            return StructuredValidationResult.Rejected(e.code)
        }

        val obj = parsedElement as? JsonObject ?: return StructuredValidationResult.Rejected("INVALID_INPUT")
        if (obj.keys.any { it !in ALLOWED_TOP_KEYS }) {
            return StructuredValidationResult.Rejected("INVALID_INPUT")
        }

        val kind = (obj["kind"] as? JsonPrimitive)?.takeIf { it.isString }?.content
            ?: return StructuredValidationResult.Rejected("INVALID_INPUT")

        return when (kind) {
            "tool_call" -> {
                if (obj.keys.any { it !in setOf("kind", "tool", "arguments") }) {
                    return StructuredValidationResult.Rejected("INVALID_INPUT")
                }
                val rawTool = (obj["tool"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?.takeIf { it.isNotBlank() }
                    ?: return StructuredValidationResult.Rejected("INVALID_INPUT")
                val normalizedTool = ALIASES[rawTool] ?: rawTool
                val argsObj = obj["arguments"] as? JsonObject
                    ?: return StructuredValidationResult.Rejected("INVALID_INPUT")
                StructuredValidationResult.Valid(StructuredProposal.ToolCall(normalizedTool, argsObj))
            }
            "finish" -> {
                if (obj.keys.any { it !in setOf("kind", "answer", "citations") }) {
                    return StructuredValidationResult.Rejected("INVALID_INPUT")
                }
                val answer = (obj["answer"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?: return StructuredValidationResult.Rejected("INVALID_INPUT")
                if ("citations" in obj && obj["citations"] !is JsonArray) {
                    return StructuredValidationResult.Rejected("INVALID_INPUT")
                }
                val citationsArr = obj["citations"] as? JsonArray ?: JsonArray(emptyList())
                val handles = citationsArr.map { el ->
                    (el as? JsonPrimitive)?.takeIf { it.isString }?.content
                        ?: return StructuredValidationResult.Rejected("INVALID_INPUT")
                }
                StructuredValidationResult.Valid(StructuredProposal.Finish(answer, handles))
            }
            "clarify" -> {
                if (obj.keys.any { it !in setOf("kind", "question") }) {
                    return StructuredValidationResult.Rejected("INVALID_INPUT")
                }
                val q = (obj["question"] as? JsonPrimitive)?.takeIf { it.isString }?.content
                    ?.takeIf { it.isNotBlank() }
                    ?: return StructuredValidationResult.Rejected("INVALID_INPUT")
                StructuredValidationResult.Valid(StructuredProposal.Clarify(q))
            }
            else -> StructuredValidationResult.Rejected("INVALID_INPUT")
        }
    }

    suspend fun parseWithSingleRepair(
        rawJson: String,
        ctx: OperationContext,
        activeEpoch: () -> Long,
        nowElapsedMs: () -> Long,
        repairCall: suspend (repairPrompt: String) -> Pair<String, ObservedInferenceSource>,
        expectedSamePrivacySource: ObservedInferenceSource? = null,
    ): StructuredValidationResult {
        val first = parseStrict(rawJson)
        if (first is StructuredValidationResult.Valid) return first

        if (!ctx.isCurrent(activeEpoch(), ctx.profileId, nowElapsedMs(), cancelled = false)) {
            return StructuredValidationResult.Rejected("STALE_OPERATION")
        }

        val (repairedRaw, observedSource) = repairCall(
            "Return ONLY valid strict JSON matching {kind:'tool_call'|'finish'|'clarify', ...} within bounds."
        )
        if (!ctx.isCurrent(activeEpoch(), ctx.profileId, nowElapsedMs(), cancelled = false)) {
            return StructuredValidationResult.Rejected("STALE_OPERATION")
        }
        if (expectedSamePrivacySource == ObservedInferenceSource.ON_DEVICE &&
            observedSource != ObservedInferenceSource.ON_DEVICE
        ) {
            throw PolicyDeniedException("POLICY_DENIED")
        }
        return when (val second = parseStrict(repairedRaw)) {
            is StructuredValidationResult.Valid -> second.copy(repaired = true)
            is StructuredValidationResult.Rejected -> second
        }
    }

    private class StrictScanException(val code: String) : RuntimeException(code)

    /**
     * Recursive-descent strict JSON parser that enforces:
     * - depth <= MAX_DEPTH (8)
     * - array size <= MAX_ARRAY_LEN (50)
     * - string length <= MAX_STRING_LEN (4096)
     * - duplicate object key rejection
     * - rejection of NaN/Infinity/comments/trailing tokens
     */
    private class StrictJsonScanner(private val src: String) {
        private var pos = 0

        fun parseRootObject(): JsonElement {
            skipWs()
            val v = parseObject(1)
            skipWs()
            if (pos != src.length) throw StrictScanException("INVALID_INPUT")
            return v
        }

        private fun parseValue(depth: Int): JsonElement {
            if (depth > MAX_DEPTH) throw StrictScanException("INVALID_INPUT")
            skipWs()
            if (pos >= src.length) throw StrictScanException("INVALID_INPUT")
            return when (src[pos]) {
                '{' -> parseObject(depth)
                '[' -> parseArray(depth)
                '"' -> JsonPrimitive(parseString())
                't', 'f' -> parseBoolean()
                'n' -> parseNull()
                '-', in '0'..'9' -> parseNumber()
                else -> throw StrictScanException("INVALID_INPUT")
            }
        }

        private fun parseObject(depth: Int): JsonObject {
            if (depth > MAX_DEPTH) throw StrictScanException("INVALID_INPUT")
            expect('{')
            skipWs()
            val map = LinkedHashMap<String, JsonElement>()
            if (peek() == '}') {
                pos++
                return JsonObject(map)
            }
            while (true) {
                skipWs()
                if (peek() != '"') throw StrictScanException("INVALID_INPUT")
                val key = parseString()
                if (map.containsKey(key)) throw StrictScanException("INVALID_INPUT")
                skipWs()
                expect(':')
                val value = parseValue(depth + 1)
                map[key] = value
                skipWs()
                when (peek()) {
                    ',' -> pos++
                    '}' -> {
                        pos++
                        return JsonObject(map)
                    }
                    else -> throw StrictScanException("INVALID_INPUT")
                }
            }
        }

        private fun parseArray(depth: Int): JsonArray {
            if (depth > MAX_DEPTH) throw StrictScanException("INVALID_INPUT")
            expect('[')
            skipWs()
            val items = mutableListOf<JsonElement>()
            if (peek() == ']') {
                pos++
                return JsonArray(items)
            }
            while (true) {
                if (items.size >= MAX_ARRAY_LEN) throw StrictScanException("INVALID_INPUT")
                items.add(parseValue(depth + 1))
                skipWs()
                when (peek()) {
                    ',' -> pos++
                    ']' -> {
                        pos++
                        return JsonArray(items)
                    }
                    else -> throw StrictScanException("INVALID_INPUT")
                }
            }
        }

        private fun parseString(): String {
            expect('"')
            val sb = StringBuilder()
            while (pos < src.length) {
                val ch = src[pos++]
                when (ch) {
                    '"' -> {
                        if (sb.length > MAX_STRING_LEN) throw StrictScanException("INVALID_INPUT")
                        return sb.toString()
                    }
                    '\\' -> {
                        if (pos >= src.length) throw StrictScanException("INVALID_INPUT")
                        val esc = src[pos++]
                        when (esc) {
                            '"', '\\', '/' -> sb.append(esc)
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (pos + 4 > src.length) throw StrictScanException("INVALID_INPUT")
                                val hex = src.substring(pos, pos + 4)
                                val code = hex.toIntOrNull(16) ?: throw StrictScanException("INVALID_INPUT")
                                sb.append(code.toChar())
                                pos += 4
                            }
                            else -> throw StrictScanException("INVALID_INPUT")
                        }
                    }
                    else -> {
                        if (ch.code < 0x20) throw StrictScanException("INVALID_INPUT")
                        sb.append(ch)
                    }
                }
                if (sb.length > MAX_STRING_LEN) throw StrictScanException("INVALID_INPUT")
            }
            throw StrictScanException("INVALID_INPUT")
        }

        private fun parseBoolean(): JsonPrimitive {
            return if (src.startsWith("true", pos)) {
                pos += 4
                JsonPrimitive(true)
            } else if (src.startsWith("false", pos)) {
                pos += 5
                JsonPrimitive(false)
            } else {
                throw StrictScanException("INVALID_INPUT")
            }
        }

        private fun parseNull(): JsonElement {
            if (src.startsWith("null", pos)) {
                pos += 4
                return JsonNull
            }
            throw StrictScanException("INVALID_INPUT")
        }

        private fun parseNumber(): JsonPrimitive {
            val start = pos
            if (src[pos] == '-') pos++
            if (pos >= src.length || src[pos] !in '0'..'9') throw StrictScanException("INVALID_INPUT")
            while (pos < src.length && src[pos] in '0'..'9') pos++
            if (pos < src.length && src[pos] == '.') {
                pos++
                if (pos >= src.length || src[pos] !in '0'..'9') throw StrictScanException("INVALID_INPUT")
                while (pos < src.length && src[pos] in '0'..'9') pos++
            }
            if (pos < src.length && (src[pos] == 'e' || src[pos] == 'E')) {
                pos++
                if (pos < src.length && (src[pos] == '+' || src[pos] == '-')) pos++
                if (pos >= src.length || src[pos] !in '0'..'9') throw StrictScanException("INVALID_INPUT")
                while (pos < src.length && src[pos] in '0'..'9') pos++
            }
            val raw = src.substring(start, pos)
            val bd = runCatching { BigDecimal(raw) }.getOrElse { throw StrictScanException("INVALID_INPUT") }
            return JsonPrimitive(bd)
        }

        private fun skipWs() {
            while (pos < src.length && src[pos] in charArrayOf(' ', '\t', '\r', '\n')) pos++
        }

        private fun peek(): Char = if (pos < src.length) src[pos] else '\u0000'

        private fun expect(c: Char) {
            if (pos >= src.length || src[pos] != c) throw StrictScanException("INVALID_INPUT")
            pos++
        }
    }
}
