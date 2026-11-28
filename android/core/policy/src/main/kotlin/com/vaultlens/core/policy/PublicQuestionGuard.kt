package com.vaultlens.core.policy

import java.text.Normalizer

/**
 * Matches Web `/src/core/ai/redaction.ts` `publicQuestion()` validation rules:
 * rejects empty/whitespace strings, >2048 UTF-8 bytes, Unicode control/formatting (Cf) chars,
 * email patterns, 8+ digit phone/account numbers, bearer/api_key/password/token assignments,
 * URLs with query/fragment/userinfo, PEM private keys, and NFKC-normalized case-insensitive
 * matches against private omissions (<= 64 items, <= 512 chars each).
 */
object PublicQuestionGuard {
    const val MAX_QUESTION_UTF8_BYTES = 2048
    const val MAX_OMISSIONS = 64
    const val MAX_OMISSION_CHARS = 512

    private val SENSITIVE_REGEX = Regex(
        """(?:[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:\+?\d[ .()-]{0,2}){8,}|(?:bearer\s+|(?:api[_ -]?key|password|token)\s*[:=]\s*)\S+|https?://\S+[?#]|-----BEGIN [A-Z ]*PRIVATE KEY-----)""",
        setOf(RegexOption.IGNORE_CASE),
    )
    private val URL_USERINFO_REGEX = Regex("""https?://[^\s/]+@""", RegexOption.IGNORE_CASE)

    fun isPublicQuestionValid(
        value: String,
        omissions: List<String> = emptyList(),
    ): Boolean {
        if (value.isBlank()) return false
        if (value.toByteArray(Charsets.UTF_8).size > MAX_QUESTION_UTF8_BYTES) return false
        if (SENSITIVE_REGEX.containsMatchIn(value)) return false

        val normalized = Normalizer.normalize(value, Normalizer.Form.NFKC)
        if (SENSITIVE_REGEX.containsMatchIn(normalized)) return false
        if (URL_USERINFO_REGEX.containsMatchIn(normalized)) return false

        for (ch in normalized) {
            val code = ch.code
            if (code in 0x00..0x08 || code == 0x0B || code == 0x0C || code in 0x0E..0x1F || code == 0x7F) {
                return false
            }
            if (Character.getType(ch) == Character.FORMAT.toInt()) {
                return false
            }
        }

        if (omissions.size > MAX_OMISSIONS) return false
        val lower = normalized.lowercase()
        for (item in omissions) {
            if (item.length > MAX_OMISSION_CHARS) return false
            if (item.isBlank()) continue
            val normItem = Normalizer.normalize(item, Normalizer.Form.NFKC).lowercase()
            if (normItem.isNotBlank() && lower.contains(normItem)) {
                return false
            }
        }
        return true
    }
}
