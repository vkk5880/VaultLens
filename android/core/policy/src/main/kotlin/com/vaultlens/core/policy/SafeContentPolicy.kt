package com.vaultlens.core.policy

import com.vaultlens.core.contracts.RecordPolicy
import com.vaultlens.core.contracts.StorageTier
import java.net.URI
import java.net.URLDecoder

data class SanitizedLink(
    val displayText: String,
    val resolvedHref: String?,
    val isInternalSource: Boolean,
    val isClickable: Boolean,
    val blockedReason: String? = null,
)

data class SanitizedMarkdownResult(
    val safeMarkdown: String,
    val links: List<SanitizedLink>,
    val blockedElementsCount: Int,
)

data class ClipboardTransferDecision(
    val allowed: Boolean,
    val osClipboardRetentionWarning: Boolean,
    val deniedReason: String? = null,
)

object SafeContentPolicy {

    private val DANGEROUS_HTML_BLOCK = Regex(
        """(?is)<(script|iframe|svg|object|embed|style|img|audio|video)\b[^>]*>(?:.*?</\1>)?"""
    )
    private val ANY_HTML_TAG = Regex("""(?is)<[^>]+>""")
    private val EVENT_ATTR = Regex("""(?is)\bon[a-z]+\s*=""")
    private val MD_IMAGE = Regex("""!\[([^\]]*)\]\(([^)]+)\)""")
    private val MD_LINK = Regex("""\[([^\]]+)\]\(([^)\s]+(?:\s+"[^"]*")?)\)""")
    private val HEX_ENTITY = Regex("""&#x([0-9a-fA-F]+);?""")
    private val DEC_ENTITY = Regex("""&#([0-9]+);?""")

    fun evaluateUrl(
        rawUrl: String,
        strictState: StrictState,
        hostConfirmed: Boolean,
        allowLoopbackHttpForTest: Boolean = false,
    ): SanitizedLink {
        val normalized = normalizeUrlCandidate(rawUrl)
        if (normalized.isEmpty()) {
            return SanitizedLink("", null, isInternalSource = false, isClickable = false, blockedReason = "EMPTY_URL")
        }

        val schemeEnd = normalized.indexOf(':')
        if (schemeEnd <= 0) {
            return SanitizedLink(rawUrl, null, isInternalSource = false, isClickable = false, blockedReason = "MISSING_SCHEME")
        }
        val scheme = normalized.substring(0, schemeEnd).lowercase()

        if (scheme == "vaultlens-source") {
            return SanitizedLink(
                displayText = rawUrl,
                resolvedHref = normalized,
                isInternalSource = true,
                isClickable = true,
            )
        }

        val isLoopbackHttp = scheme == "http" && allowLoopbackHttpForTest && isLoopbackUri(normalized)
        if (scheme != "https" && !isLoopbackHttp) {
            return SanitizedLink(
                displayText = rawUrl,
                resolvedHref = null,
                isInternalSource = false,
                isClickable = false,
                blockedReason = "DISALLOWED_SCHEME:$scheme",
            )
        }

        if (strictState != StrictState.ONLINE_ALLOWED) {
            return SanitizedLink(
                displayText = rawUrl,
                resolvedHref = normalized,
                isInternalSource = false,
                isClickable = false,
                blockedReason = "DEVICE_ONLY_INERT",
            )
        }

        return SanitizedLink(
            displayText = rawUrl,
            resolvedHref = normalized,
            isInternalSource = false,
            isClickable = hostConfirmed,
            blockedReason = if (hostConfirmed) null else "HOST_CONFIRMATION_REQUIRED",
        )
    }

    fun sanitizeMarkdown(
        markdown: String,
        strictState: StrictState,
        hostConfirmed: Boolean = false,
        allowLoopbackHttpForTest: Boolean = false,
    ): SanitizedMarkdownResult {
        var blocked = 0
        val extractedLinks = mutableListOf<SanitizedLink>()

        var text = DANGEROUS_HTML_BLOCK.replace(markdown) {
            blocked++
            ""
        }
        text = EVENT_ATTR.replace(text) {
            blocked++
            "data-blocked-attr="
        }
        text = MD_IMAGE.replace(text) { match ->
            blocked++
            val alt = match.groupValues[1].ifBlank { "remote media" }
            "[Image blocked: $alt]"
        }
        text = ANY_HTML_TAG.replace(text) {
            blocked++
            ""
        }

        text = MD_LINK.replace(text) { match ->
            val label = match.groupValues[1]
            val targetRaw = match.groupValues[2].trim().substringBefore(' ')
            val link = evaluateUrl(targetRaw, strictState, hostConfirmed, allowLoopbackHttpForTest)
                .copy(displayText = label)
            extractedLinks.add(link)
            if (link.resolvedHref == null) {
                blocked++
                "$label [blocked link]"
            } else if (!link.isClickable) {
                "$label (${link.resolvedHref}) [inert]"
            } else {
                "[$label](${link.resolvedHref})"
            }
        }

        return SanitizedMarkdownResult(
            safeMarkdown = text,
            links = extractedLinks,
            blockedElementsCount = blocked,
        )
    }

    fun evaluateClipboardCopy(
        policy: RecordPolicy,
        isSecret: Boolean,
        scope: PolicyScope,
        explicitSecretRevealConfirmed: Boolean,
    ): ClipboardTransferDecision {
        if (isSecret || policy.storage == StorageTier.VAULT) {
            if (!explicitSecretRevealConfirmed || !scope.vaultUnlocked || !scope.humanConfirmed || scope.strict != StrictState.ONLINE_ALLOWED) {
                return ClipboardTransferDecision(
                    allowed = false,
                    osClipboardRetentionWarning = false,
                    deniedReason = "POLICY_DENIED",
                )
            }
            return ClipboardTransferDecision(
                allowed = true,
                osClipboardRetentionWarning = true,
            )
        }
        val permitted = PolicyEvaluator.permits(policy, isSecret = false, PolicyOperation.CLIPBOARD, scope)
        return if (permitted) {
            ClipboardTransferDecision(allowed = true, osClipboardRetentionWarning = true)
        } else {
            ClipboardTransferDecision(
                allowed = false,
                osClipboardRetentionWarning = false,
                deniedReason = "POLICY_DENIED",
            )
        }
    }

    fun evaluateExport(
        policy: RecordPolicy,
        isSecret: Boolean,
        scope: PolicyScope,
    ): Boolean = PolicyEvaluator.permits(policy, isSecret, PolicyOperation.FILE_EXPORT, scope)

    private fun normalizeUrlCandidate(raw: String): String {
        var current = raw.trim()
            .replace("&colon;", ":", ignoreCase = true)
        current = HEX_ENTITY.replace(current) {
            val code = it.groupValues[1].toIntOrNull(16) ?: return@replace ""
            code.toChar().toString()
        }
        current = DEC_ENTITY.replace(current) {
            val code = it.groupValues[1].toIntOrNull(10) ?: return@replace ""
            code.toChar().toString()
        }
        repeat(3) {
            val decoded = runCatching {
                URLDecoder.decode(current.replace("+", "%2B"), Charsets.UTF_8.name())
            }.getOrDefault(current)
            if (decoded == current) return@repeat
            current = decoded
        }
        // Strip ASCII control chars & whitespace so `java\tscript:` or `java%0ascript:` exposes `javascript:`
        val sb = StringBuilder(current.length)
        for (ch in current) {
            if (ch.code > 0x20 && ch.code != 0x7F) {
                sb.append(ch)
            }
        }
        return sb.toString()
    }

    private fun isLoopbackUri(normalized: String): Boolean {
        val host = runCatching { URI(normalized).host?.lowercase() }.getOrNull() ?: return false
        return host == "127.0.0.1" || host == "localhost"
    }
}
