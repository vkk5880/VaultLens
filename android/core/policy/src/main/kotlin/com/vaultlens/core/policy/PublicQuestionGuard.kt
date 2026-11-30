package com.vaultlens.core.policy

import com.vaultlens.core.contracts.ContractBudgets
import java.text.Normalizer

/**
 * Guards public cloud-bridged questions before egress while allowing everyday questions
 * (punctuation, markdown code snippets, math symbols, ISO dates, numbered lists, and newlines
 * up to [maxUtf8Bytes], defaulting to [MAX_QUESTION_UTF8_BYTES] or [ContractBudgets.CHAT_PROMPT_LIMIT]).
 *
 * Rejects blank strings, oversized UTF-8 payloads, control / Unicode formatting (Cf) chars,
 * email patterns, phone/SSN/8+ digit account numbers, secret assignments/provider keys/PEM blocks,
 * private-network / cleartext / credential / query URLs, and NFKC-normalized case-insensitive
 * matches against private omissions (<= 64 items, <= 512 chars each).
 */
object PublicQuestionGuard {
    const val MAX_QUESTION_UTF8_BYTES = 2048
    const val MAX_CHAT_PROMPT_UTF8_BYTES = ContractBudgets.CHAT_PROMPT_LIMIT
    const val MAX_OMISSIONS = 64
    const val MAX_OMISSION_CHARS = 512

    private val EMAIL_REGEX = Regex(
        """[\w.+-]+@[\w.-]+\.[a-z]{2,}""",
        RegexOption.IGNORE_CASE,
    )
    private val PHONE_OR_ACCOUNT_REGEX = Regex(
        """(?<!\w)\+\d{1,3}(?:[ .-]?\(\d{1,4}\)|[ .-]\d{2,4}){2,4}\b|\(\d{2,4}\)[ .-]?\d{2,4}[ .-]?\d{3,4}(?!\.\d)\b|\b\d{3,4}-\d{2,4}-\d{3,4}(?:-\d{4})?\b|\b\d{3}[ .]\d{3}[ .]\d{4}(?!\.\d)\b|\b\d{8,}\b"""
    )
    private val SECRET_ASSIGNMENT_REGEX = Regex(
        """(?:bearer\s+|(?:api[_ -]?key|password|token|secret)\s*[:=]\s*)(?!(?:""|''|<[^>]+>|\[[^\]]+\]|\{[^}]+\}|YOUR_[A-Z0-9_]+|\*+|null|undefined|none|false|true)(?=$|[\s`"',;.)\]]))\S+""",
        RegexOption.IGNORE_CASE,
    )
    private val RAW_SECRET_REGEX = Regex(
        """(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|(?<![A-Za-z0-9_-])(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})(?![A-Za-z0-9_-]))"""
    )
    private val URL_USERINFO_REGEX = Regex("""https?://[^\s/]+@""", RegexOption.IGNORE_CASE)
    private val URL_QUERY_OR_FRAGMENT_REGEX = Regex("""https?://[^\s?#]+[?#]\S""", RegexOption.IGNORE_CASE)
    private val PRIVATE_OR_CLEARTEXT_URL_REGEX = Regex(
        """(?:(?:http|ws|ftp)://[^\s/]+|(?:https|wss)://(?:localhost\.?|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[::1\]|\[::ffff:[^\]]+\]|[^\s/:]+\.(?:local|internal|lan|home|corp|intranet))(?::\d+)?(?:/[^\s]*)?)""",
        RegexOption.IGNORE_CASE,
    )
    private val ANY_URL_REGEX = Regex("""https?://[^\s/]+""", RegexOption.IGNORE_CASE)
    private val WHITESPACE_REGEX = Regex("""\s+""")

    fun isPublicQuestionValid(
        value: String,
        omissions: List<String> = emptyList(),
        maxUtf8Bytes: Int = MAX_QUESTION_UTF8_BYTES,
        allowPublicHttpsUrls: Boolean = true,
    ): Boolean = explainViolation(
        value = value,
        omissions = omissions,
        maxUtf8Bytes = maxUtf8Bytes,
        allowPublicHttpsUrls = allowPublicHttpsUrls,
    ) == null

    fun explainViolation(
        value: String,
        omissions: List<String> = emptyList(),
        maxUtf8Bytes: Int = MAX_QUESTION_UTF8_BYTES,
        allowPublicHttpsUrls: Boolean = true,
    ): String? {
        if (value.isBlank()) {
            return "Enter a question before sending."
        }
        val effectiveLimit = maxUtf8Bytes.coerceIn(1, ContractBudgets.CHAT_PROMPT_LIMIT)
        if (value.toByteArray(Charsets.UTF_8).size > effectiveLimit) {
            return "Question exceeds the $effectiveLimit-byte limit for cloud review."
        }

        val normalized = Normalizer.normalize(value, Normalizer.Form.NFKC)
        if (hasControlOrFormatChars(value) || hasControlOrFormatChars(normalized)) {
            return "Question contains hidden formatting or unsupported control characters."
        }
        if (EMAIL_REGEX.containsMatchIn(value) || EMAIL_REGEX.containsMatchIn(normalized)) {
            return "Remove email addresses before sending to the cloud."
        }
        if (PHONE_OR_ACCOUNT_REGEX.containsMatchIn(value) || PHONE_OR_ACCOUNT_REGEX.containsMatchIn(normalized)) {
            return "Remove phone numbers or long numeric identifiers before sending to the cloud."
        }
        if (
            SECRET_ASSIGNMENT_REGEX.containsMatchIn(value) ||
            SECRET_ASSIGNMENT_REGEX.containsMatchIn(normalized) ||
            RAW_SECRET_REGEX.containsMatchIn(value) ||
            RAW_SECRET_REGEX.containsMatchIn(normalized)
        ) {
            return "Remove API keys, passwords, tokens, or private keys before sending to the cloud."
        }
        if (
            URL_USERINFO_REGEX.containsMatchIn(value) ||
            URL_USERINFO_REGEX.containsMatchIn(normalized) ||
            PRIVATE_OR_CLEARTEXT_URL_REGEX.containsMatchIn(value) ||
            PRIVATE_OR_CLEARTEXT_URL_REGEX.containsMatchIn(normalized) ||
            (
                !allowPublicHttpsUrls && (
                    URL_QUERY_OR_FRAGMENT_REGEX.containsMatchIn(value) ||
                        URL_QUERY_OR_FRAGMENT_REGEX.containsMatchIn(normalized) ||
                        ANY_URL_REGEX.containsMatchIn(value) ||
                        ANY_URL_REGEX.containsMatchIn(normalized)
                )
            )
        ) {
            return "Remove private, unencrypted, or credential-bearing links before sending to the cloud."
        }

        if (omissions.size > MAX_OMISSIONS || omissions.any { it.length > MAX_OMISSION_CHARS }) {
            return "Too many private omission rules (max $MAX_OMISSIONS) or an omission item is too long."
        }
        val collapsedLower = WHITESPACE_REGEX.replace(normalized, " ").lowercase()
        for (item in omissions) {
            if (item.isBlank()) continue
            val normItem = WHITESPACE_REGEX.replace(
                Normalizer.normalize(item, Normalizer.Form.NFKC),
                " ",
            ).trim().lowercase()
            if (normItem.isNotBlank() && collapsedLower.contains(normItem)) {
                return "Question still references a marked private item; rephrase before sending."
            }
        }
        return null
    }

    private fun hasControlOrFormatChars(text: String): Boolean {
        for (ch in text) {
            val code = ch.code
            if (code in 0x00..0x08 || code == 0x0B || code == 0x0C || code in 0x0E..0x1F || code == 0x7F) {
                return true
            }
            if (Character.getType(ch) == Character.FORMAT.toInt()) {
                return true
            }
        }
        return false
    }
}
