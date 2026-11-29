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
    private val CURRENT_INFO_HINTS = listOf("today", "latest", "current", "news", "weather", "forecast", "live", "right now", "currently")
    private val CONTEXTUAL_CURRENT_HINTS = setOf("2026", "price", "prices")
    private val LIVE_WEB_CUES = listOf(
        "today", "latest", "news", "weather", "forecast", "live", "right now", "currently",
        "stock", "stocks", "crypto", "bitcoin", "exchange rate", "headline", "headlines",
    )
    private val PERSONAL_CORPUS_CUES = setOf(
        "my", "note", "notes", "receipt", "receipts", "dataset", "csv", "tsv", "pdf",
        "summarize", "summary", "vault", "attached", "file", "files", "document", "documents", "record", "records",
    )
    private val ANALYTICS_HINTS = listOf("csv", "sum", "total", "average", "avg", "chart", "dataset", "rows")
    private val RETRIEVAL_HINTS = listOf("note", "notes", "document", "documents", "receipt", "receipts", "record", "records", "file", "files", "summarize", "summary")
    private val SECRET_HINTS = listOf("password", "secret", "api key", "private key", "token")
    private val TOKEN_REGEX = Regex("""[\p{L}\p{N}_-]+""")
    private val HAS_DIGIT_REGEX = Regex("""\d""")

    private val CONVERSATIONAL_STOP_WORDS = setOf(
        "the", "and", "for", "with", "from", "into", "onto", "about", "above", "below", "under", "over", "between",
        "what", "when", "where", "which", "who", "whom", "whose", "why", "how",
        "are", "was", "were", "been", "being", "have", "has", "had", "does", "did",
        "can", "could", "would", "should", "will", "shall", "may", "might", "must",
        "this", "that", "these", "those", "there", "their", "them", "they", "your", "ours", "our", "mine",
        "please", "tell", "show", "give", "find", "explain", "analyze", "compare", "summarize", "summary",
        "just", "also", "very", "more", "most", "some", "any", "all", "each", "both",
    )

    fun classify(
        prompt: String,
        hasCsvAttachment: Boolean = false,
        inVaultView: Boolean = false,
    ): LocalClassification {
        val lower = prompt.lowercase()
        val hasUrl = URL_REGEX.containsMatchIn(prompt)
        val tokens = TOKEN_REGEX.findAll(lower).map { it.value }.toList()
        val tokenSet = tokens.toSet()
        val hasPersonalOrCorpusCue = inVaultView || hasCsvAttachment || tokenSet.any { it in PERSONAL_CORPUS_CUES }
        val hasStrongCurrent = CURRENT_INFO_HINTS.any { containsPhraseWordBoundary(lower, it) }
        val hasLiveWebCue = LIVE_WEB_CUES.any { containsPhraseWordBoundary(lower, it) }
        val hasContextualCurrent = tokenSet.any { it in CONTEXTUAL_CURRENT_HINTS } && hasLiveWebCue
        val needsCurrent = !hasPersonalOrCorpusCue && (hasStrongCurrent || hasContextualCurrent)
        val needsAnalytics = hasCsvAttachment || ANALYTICS_HINTS.any { lower.contains(it) }
        val needsRetrieval = needsAnalytics || inVaultView || RETRIEVAL_HINTS.any { lower.contains(it) }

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

        val candidateTokens = tokens
            .filter { it.length >= 3 || (it.length == 2 && HAS_DIGIT_REGEX.containsMatchIn(it)) }
            .distinct()

        val filteredTerms = candidateTokens
            .filterNot { it in CONVERSATIONAL_STOP_WORDS }
            .take(8)

        val terms = if (filteredTerms.isNotEmpty()) {
            filteredTerms
        } else {
            candidateTokens.take(8)
        }

        return LocalClassification(
            intent = intent,
            needsTool = needsRetrieval,
            needsCurrentInfo = needsCurrent,
            sensitivity = sensitivity,
            searchTerms = terms,
        )
    }

    private fun containsPhraseWordBoundary(lowerText: String, phrase: String): Boolean =
        Regex("""(?<![\p{L}\p{N}_])${Regex.escape(phrase)}(?![\p{L}\p{N}_])""").containsMatchIn(lowerText)
}
