package com.vaultlens.core.ai

/**
 * Fast, side-effect-free smart title generator for chat threads and notes, plus
 * concise prompt builder for optional AI title refinement on eligible content.
 *
 * Never logs or persists plaintext.
 */
object SmartTitleGenerator {
    private const val MAX_SCAN_CHARS = 4_096
    private const val MAX_PROMPT_SNIPPET_CHARS = 600

    private val RICH_BLOCK_REGEX = Regex(
        pattern = """```vaultlens-rich-v1[\s\S]*?(?:```|$)""",
        option = RegexOption.IGNORE_CASE,
    )
    private val FENCE_LINE_REGEX = Regex("""^\s*```.*$""")
    private val HORIZONTAL_RULE_REGEX = Regex("""^\s*(?:---+|\*\*\*+|___+)\s*$""")
    private val MARKDOWN_LINK_REGEX = Regex("""\[([^\]]+)\]\([^)]*\)""")
    private val BARE_URL_REGEX = Regex("""https?://\S+""", RegexOption.IGNORE_CASE)
    private val HEADING_OR_LIST_PREFIX_REGEX = Regex(
        """^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)""",
    )
    private val INLINE_MARKDOWN_CHARS_REGEX = Regex("""[*_~`]+""")
    private val WHITESPACE_REGEX = Regex("""\s+""")
    private val SENTENCE_SPLIT_REGEX = Regex("""(?<=[.?!])\s+|\s+[—–]\s+""")
    private val EDGE_PUNCTUATION_CHARS = charArrayOf(
        '"', '\'', '“', '”', '‘', '’', '`',
        '(', ')', '[', ']', '{', '}', '<', '>',
        '.', ',', ';', ':', '?', '!', '—', '–', '-', '/', '\\', '|',
    )

    private val GREETING_ONLY_WORDS = setOf(
        "hi",
        "hey",
        "hello",
        "greetings",
        "note",
        "notes",
        "draft",
        "prompt",
        "question",
    )

    private val STOP_PREFIXES = listOf(
        "hey there",
        "hi there",
        "hello there",
        "i would like to",
        "i'd like to",
        "can you please",
        "could you please",
        "would you please",
        "will you please",
        "what is the",
        "what are the",
        "what's the",
        "what is an",
        "what is a",
        "who is the",
        "where is the",
        "tell me about",
        "help me to",
        "give me an",
        "give me a",
        "can you",
        "could you",
        "would you",
        "will you",
        "please",
        "kindly",
        "help me",
        "tell me",
        "give me",
        "show me",
        "i want to",
        "i need to",
        "let's",
        "what is",
        "what are",
        "what's",
        "who is",
        "where is",
        "hey",
        "hi",
        "hello",
    )

    private val MINOR_TITLE_WORDS = setOf(
        "a",
        "an",
        "the",
        "and",
        "or",
        "but",
        "for",
        "nor",
        "in",
        "on",
        "at",
        "to",
        "of",
        "by",
        "vs",
        "via",
        "with",
        "from",
    )

    private val TRAILING_DANGLING_WORDS = setOf(
        "a",
        "an",
        "the",
        "and",
        "or",
        "but",
        "for",
        "nor",
        "in",
        "on",
        "at",
        "to",
        "of",
        "by",
        "vs",
        "via",
        "with",
        "from",
        "about",
        "into",
    )

    private val LOWERCASE_BRAND_PREFIX_WORDS = mapOf(
        "ios" to "iOS",
        "ipados" to "iPadOS",
        "macos" to "macOS",
    )

    fun deriveFastTitle(
        promptOrBody: String,
        fallback: String = "Untitled Note",
        maxWords: Int = 6,
        maxChars: Int = 48,
    ): String {
        val safeFallback = fallback.trim().ifBlank { "Untitled Note" }
        val boundedMaxWords = maxWords.coerceAtLeast(1)
        val boundedMaxChars = maxChars.coerceAtLeast(1)

        val rawBounded = promptOrBody.take(MAX_SCAN_CHARS)
        if (rawBounded.isBlank()) return safeFallback

        val withoutRich = RICH_BLOCK_REGEX.replace(rawBounded, " ")
        val candidateLines = extractCandidateLines(withoutRich)
        if (candidateLines.isEmpty()) return safeFallback

        var selectedWords: List<String> = emptyList()
        var fallbackWordsBeforeStopStrip: List<String> = emptyList()

        for (line in candidateLines) {
            val firstClause = SENTENCE_SPLIT_REGEX.split(line, limit = 2).firstOrNull().orEmpty().trim()
            val sourceSegment = firstClause.ifBlank { line }
            val rawTokens = tokenizeCleanWords(sourceSegment)
            if (rawTokens.isEmpty()) continue
            if (fallbackWordsBeforeStopStrip.isEmpty()) {
                fallbackWordsBeforeStopStrip = rawTokens
            }

            val strippedSegment = stripLeadingConversationalPrefixes(sourceSegment)
            val strippedTokens = tokenizeCleanWords(strippedSegment)
            if (strippedTokens.isEmpty()) continue

            if (strippedTokens.size == 1 &&
                strippedTokens[0].lowercase() in GREETING_ONLY_WORDS &&
                candidateLines.size > 1
            ) {
                continue
            }

            selectedWords = if (selectedWords.isEmpty()) {
                strippedTokens
            } else {
                selectedWords + strippedTokens
            }
            if (selectedWords.size >= 2 || boundedMaxWords <= 1) break
        }

        val effectiveWords = selectedWords.ifEmpty { fallbackWordsBeforeStopStrip }
        if (effectiveWords.isEmpty()) return safeFallback

        val wasTruncatedByWordCount = effectiveWords.size > boundedMaxWords
        val cappedWords = effectiveWords.take(boundedMaxWords).toMutableList()

        // Fit cleanly within maxChars on word boundaries
        val fittedWords = ArrayList<String>(cappedWords.size)
        var currentLen = 0
        var wasTruncatedByChars = false
        for (word in cappedWords) {
            val projected = if (fittedWords.isEmpty()) word.length else currentLen + 1 + word.length
            if (projected <= boundedMaxChars) {
                fittedWords.add(word)
                currentLen = projected
            } else if (fittedWords.isEmpty()) {
                val sliced = word.take(boundedMaxChars).trimEnd(*EDGE_PUNCTUATION_CHARS)
                if (sliced.isNotBlank()) {
                    fittedWords.add(sliced)
                }
                wasTruncatedByChars = true
                break
            } else {
                wasTruncatedByChars = true
                break
            }
        }

        if (fittedWords.isEmpty()) return safeFallback

        if (wasTruncatedByWordCount || wasTruncatedByChars) {
            while (fittedWords.size > 3 &&
                fittedWords.last().lowercase() in TRAILING_DANGLING_WORDS
            ) {
                fittedWords.removeAt(fittedWords.lastIndex)
            }
        }

        val formatted = fittedWords.mapIndexed { index, token ->
            formatTitleWord(token, isFirst = index == 0, isLast = index == fittedWords.lastIndex)
        }.joinToString(" ").trim()

        return formatted.ifBlank { safeFallback }
    }

    fun buildTitleGenerationPrompt(snippet: String): String {
        val cleanedSnippet = RICH_BLOCK_REGEX.replace(snippet.take(MAX_SCAN_CHARS), " ")
            .replace(WHITESPACE_REGEX, " ")
            .trim()
            .take(MAX_PROMPT_SNIPPET_CHARS)
        return buildString {
            append("Generate a concise, descriptive 3 to 6 word title for the text below.\n")
            append("Rules: Return ONLY a single plain-text title of 3 to 6 words. ")
            append("Do not use quotes, Markdown formatting, headings, bullet points, or trailing punctuation.\n\n")
            append("Text:\n")
            append(cleanedSnippet)
        }
    }

    private fun extractCandidateLines(text: String): List<String> {
        val proseLines = mutableListOf<String>()
        val codeLines = mutableListOf<String>()
        var inYamlFrontmatter = false
        var insideFence = false
        var nonEmptyLineIndex = 0

        for (rawLine in text.lineSequence()) {
            val trimmed = rawLine.trim()
            if (nonEmptyLineIndex == 0 && trimmed == "---") {
                inYamlFrontmatter = true
                nonEmptyLineIndex++
                continue
            }
            if (inYamlFrontmatter) {
                if (trimmed == "---" || trimmed == "...") {
                    inYamlFrontmatter = false
                }
                continue
            }
            if (FENCE_LINE_REGEX.matches(rawLine)) {
                insideFence = !insideFence
                continue
            }
            if (trimmed.isEmpty() || HORIZONTAL_RULE_REGEX.matches(rawLine)) {
                continue
            }
            nonEmptyLineIndex++

            val cleaned = cleanMarkdownLine(trimmed)
            if (cleaned.isNotBlank()) {
                if (insideFence) {
                    if (codeLines.size < 3) codeLines.add(cleaned)
                } else {
                    proseLines.add(cleaned)
                    if (proseLines.size >= 4) break
                }
            }
        }
        return proseLines.ifEmpty { codeLines }
    }

    private fun cleanMarkdownLine(line: String): String {
        var result = line
        while (true) {
            val stripped = HEADING_OR_LIST_PREFIX_REGEX.replaceFirst(result, "")
            if (stripped == result) break
            result = stripped
        }
        result = MARKDOWN_LINK_REGEX.replace(result, "$1")
        result = BARE_URL_REGEX.replace(result, " ")
        result = INLINE_MARKDOWN_CHARS_REGEX.replace(result, "")
        return result.replace(WHITESPACE_REGEX, " ").trim()
    }

    private fun stripLeadingConversationalPrefixes(segment: String): String {
        var current = segment.trim().trimStart(*EDGE_PUNCTUATION_CHARS).trim()
        repeat(4) {
            val lower = current.lowercase()
            var matched = false
            for (prefix in STOP_PREFIXES) {
                if (lower == prefix) {
                    return ""
                }
                if (lower.startsWith(prefix) &&
                    current.length > prefix.length &&
                    !current[prefix.length].isLetterOrDigit()
                ) {
                    current = current.substring(prefix.length)
                        .trim()
                        .trimStart(*EDGE_PUNCTUATION_CHARS)
                        .trim()
                    matched = true
                    break
                }
            }
            if (!matched) return current
        }
        return current
    }

    private fun tokenizeCleanWords(segment: String): List<String> {
        if (segment.isBlank()) return emptyList()
        val words = mutableListOf<String>()
        for (rawPart in segment.split(WHITESPACE_REGEX)) {
            val cleaned = rawPart.trim(*EDGE_PUNCTUATION_CHARS)
            if (cleaned.any { it.isLetterOrDigit() }) {
                words.add(cleaned)
            }
        }
        return words
    }

    private fun formatTitleWord(word: String, isFirst: Boolean, isLast: Boolean): String {
        if (word.isEmpty()) return word
        val lower = word.lowercase()
        LOWERCASE_BRAND_PREFIX_WORDS[lower]?.let { return it }

        if (!isFirst && !isLast && lower in MINOR_TITLE_WORDS && word.none { it.isUpperCase() }) {
            return lower
        }

        if ('-' in word) {
            return word.split('-').joinToString("-") { part ->
                capitalizeSingleToken(part)
            }
        }

        return capitalizeSingleToken(word)
    }

    private fun capitalizeSingleToken(token: String): String {
        if (token.isEmpty()) return token
        LOWERCASE_BRAND_PREFIX_WORDS[token.lowercase()]?.let { return it }
        val hasInternalUpperOrDigit = token.drop(1).any { it.isUpperCase() } ||
            (token[0].isUpperCase() && token.any { it.isDigit() })
        if (hasInternalUpperOrDigit) {
            return if (token[0].isLowerCase()) {
                token[0].titlecase() + token.substring(1)
            } else {
                token
            }
        }
        return token[0].titlecase() + token.substring(1).lowercase()
    }
}
