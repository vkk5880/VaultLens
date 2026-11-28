package com.vaultlens.core.ai

enum class RequestKind {
    GENERAL_QA,
    SUMMARIZE,
    ANALYTICS,
    CURRENT_INFO,
    URL_INSPECTION,
    VAULT_SYNTHESIS,
}

enum class SensitivityLevel {
    PUBLIC,
    PRIVATE,
    SECRET,
}

data class LocalClassification(
    val intent: RequestKind,
    val needsTool: Boolean,
    val needsCurrentInfo: Boolean,
    val sensitivity: SensitivityLevel,
    val searchTerms: List<String>,
)

object LocalRequestClassifier {
    private val URL_REGEX = Regex("""https?://\S+""", RegexOption.IGNORE_CASE)
    private val CURRENT_INFO_HINTS = listOf("today", "latest", "current", "news", "2026", "weather", "price")
    private val ANALYTICS_HINTS = listOf("csv", "sum", "total", "average", "avg", "chart", "dataset", "rows")
    private val SECRET_HINTS = listOf("password", "secret", "api key", "private key", "token")
    private val TOKEN_REGEX = Regex("""[\p{L}\p{N}_-]+""")

    fun classify(
        prompt: String,
        hasCsvAttachment: Boolean = false,
        inVaultView: Boolean = false,
    ): LocalClassification {
        val lower = prompt.lowercase()
        val hasUrl = URL_REGEX.containsMatchIn(prompt)
        val needsCurrent = CURRENT_INFO_HINTS.any { lower.contains(it) }
        val needsAnalytics = hasCsvAttachment || ANALYTICS_HINTS.any { lower.contains(it) }

        val intent = when {
            inVaultView -> RequestKind.VAULT_SYNTHESIS
            needsAnalytics -> RequestKind.ANALYTICS
            hasUrl -> RequestKind.URL_INSPECTION
            needsCurrent -> RequestKind.CURRENT_INFO
            lower.contains("summarize") || lower.contains("summary") -> RequestKind.SUMMARIZE
            else -> RequestKind.GENERAL_QA
        }

        val sensitivity = when {
            SECRET_HINTS.any { lower.contains(it) } -> SensitivityLevel.SECRET
            inVaultView -> SensitivityLevel.PRIVATE
            else -> SensitivityLevel.PUBLIC
        }

        val terms = TOKEN_REGEX.findAll(lower)
            .map { it.value }
            .filter { it.length >= 3 }
            .distinct()
            .take(8)
            .toList()

        return LocalClassification(
            intent = intent,
            needsTool = needsAnalytics,
            needsCurrentInfo = needsCurrent,
            sensitivity = sensitivity,
            searchTerms = terms,
        )
    }
}
