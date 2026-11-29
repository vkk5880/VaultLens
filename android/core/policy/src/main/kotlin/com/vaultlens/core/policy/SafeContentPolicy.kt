package com.vaultlens.core.policy

import com.vaultlens.core.contracts.EgressPolicy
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
    val userMessage: String? = null,
)

object SafeContentPolicy {

    private val DANGEROUS_HTML_BLOCK = Regex(
        """(?is)<(script|iframe|svg|object|embed|style|img|audio|video)\b[^>]*>(?:.*?</\1>)?"""
    )
    private val ANY_HTML_TAG = Regex("""(?is)<[^>]+>""")
    private val EVENT_ATTR = Regex("""(?is)\bon[a-z]+\s*=""")
    private val MD_IMAGE = Regex("""!\[([^\]]*)\]\(([^)]+)\)""")
    private val MD_LINK = Regex("""\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+(?:\s+"[^"]*")?)\)""")
    private val HEX_ENTITY = Regex("""&#x([0-9a-fA-F]+);?""")
    private val DEC_ENTITY = Regex("""&#([0-9]+);?""")
    private val VAULTLENS_SOURCE_REGEX = Regex("^vaultlens-source:[A-Za-z0-9_.:#-]{1,128}$")

    fun evaluateUrl(
        rawUrl: String,
        strictState: StrictState,
        hostConfirmed: Boolean,
        allowLoopbackHttpForTest: Boolean = false,
    ): SanitizedLink {
        val rawTrimmed = rawUrl.trim()
        val normalized = normalizeUrlCandidate(rawTrimmed)
        if (normalized.isEmpty()) {
            return SanitizedLink("", null, isInternalSource = false, isClickable = false, blockedReason = "EMPTY_URL")
        }

        val schemeEnd = normalized.indexOf(':')
        if (schemeEnd <= 0) {
            return SanitizedLink(rawUrl, null, isInternalSource = false, isClickable = false, blockedReason = "MISSING_SCHEME")
        }
        val scheme = normalized.substring(0, schemeEnd).lowercase()

        if (scheme == "vaultlens-source") {
            if (!VAULTLENS_SOURCE_REGEX.matches(rawTrimmed)) {
                return SanitizedLink(
                    displayText = rawUrl,
                    resolvedHref = null,
                    isInternalSource = false,
                    isClickable = false,
                    blockedReason = "INVALID_INTERNAL_SOURCE",
                )
            }
            return SanitizedLink(
                displayText = rawUrl,
                resolvedHref = rawTrimmed,
                isInternalSource = true,
                isClickable = true,
            )
        }

        val isLoopbackHttp = scheme == "http" && allowLoopbackHttpForTest && isLoopbackUri(rawTrimmed)
        if (scheme != "https" && !isLoopbackHttp) {
            return SanitizedLink(
                displayText = rawUrl,
                resolvedHref = null,
                isInternalSource = false,
                isClickable = false,
                blockedReason = "DISALLOWED_SCHEME:$scheme",
            )
        }

        val parsedUri = runCatching { URI(rawTrimmed) }.getOrNull()
        val parsedHost = parsedUri?.host
        val parsedScheme = parsedUri?.scheme?.lowercase()
        if (parsedHost.isNullOrBlank() || parsedScheme != scheme || parsedUri.rawUserInfo != null) {
            return SanitizedLink(
                displayText = rawUrl,
                resolvedHref = null,
                isInternalSource = false,
                isClickable = false,
                blockedReason = if (parsedUri?.rawUserInfo != null) "DISALLOWED_USERINFO" else "INVALID_HOST",
            )
        }

        if (strictState != StrictState.ONLINE_ALLOWED) {
            return SanitizedLink(
                displayText = rawUrl,
                resolvedHref = rawTrimmed,
                isInternalSource = false,
                isClickable = false,
                blockedReason = "DEVICE_ONLY_INERT",
            )
        }

        return SanitizedLink(
            displayText = rawUrl,
            resolvedHref = rawTrimmed,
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
        if (policy.egress == EgressPolicy.NEVER) {
            return ClipboardTransferDecision(
                allowed = false,
                osClipboardRetentionWarning = false,
                deniedReason = "POLICY_DENIED",
                userMessage = "This item's privacy policy does not allow copying to the clipboard.",
            )
        }
        if (isSecret || policy.storage == StorageTier.VAULT) {
            if (!explicitSecretRevealConfirmed || !scope.vaultUnlocked || !scope.humanConfirmed || scope.strict != StrictState.ONLINE_ALLOWED) {
                val msg = when {
                    scope.strict != StrictState.ONLINE_ALLOWED ->
                        "Device Only Shield prevents copying protected items to the system clipboard."
                    !scope.vaultUnlocked ->
                        "Unlock the Vault before copying protected content."
                    !explicitSecretRevealConfirmed ->
                        "Reveal the protected item explicitly before copying to the clipboard."
                    else ->
                        "Confirm clipboard copy before transferring protected content."
                }
                return ClipboardTransferDecision(
                    allowed = false,
                    osClipboardRetentionWarning = false,
                    deniedReason = "POLICY_DENIED",
                    userMessage = msg,
                )
            }
            return ClipboardTransferDecision(
                allowed = true,
                osClipboardRetentionWarning = true,
                userMessage = "Copied to clipboard. Other apps may read clipboard contents until cleared.",
            )
        }
        val permitted = PolicyEvaluator.permits(policy, isSecret = false, PolicyOperation.CLIPBOARD, scope)
        return if (permitted) {
            ClipboardTransferDecision(
                allowed = true,
                osClipboardRetentionWarning = true,
                userMessage = "Copied to clipboard. Other apps may read clipboard contents until cleared.",
            )
        } else {
            val msg = if (policy.egress == EgressPolicy.APPROVED_CLOUD && scope.strict != StrictState.ONLINE_ALLOWED) {
                "Turn off Device Only Shield to allow copying to the system clipboard."
            } else {
                "This item's privacy policy does not allow copying to the clipboard."
            }
            ClipboardTransferDecision(
                allowed = false,
                osClipboardRetentionWarning = false,
                deniedReason = "POLICY_DENIED",
                userMessage = msg,
            )
        }
    }

    fun explainBlockedReason(reason: String?): String? = when {
        reason == null -> null
        reason == "EMPTY_URL" -> "Link destination is empty."
        reason == "MISSING_SCHEME" -> "Link is missing a valid https:// scheme."
        reason == "INVALID_HOST" -> "Link does not specify a valid web host."
        reason == "DISALLOWED_USERINFO" -> "Links containing embedded credentials are blocked."
        reason == "INVALID_INTERNAL_SOURCE" -> "Invalid internal source reference."
        reason == "DEVICE_ONLY_INERT" -> "External links are disabled while Device Only Shield is active."
        reason == "HOST_CONFIRMATION_REQUIRED" -> "Confirm opening this external site before navigating."
        reason.startsWith("DISALLOWED_SCHEME:") -> "Blocked unsafe link scheme (${reason.substringAfter(':')})."
        else -> "Link blocked by privacy policy."
    }

    fun evaluateExport(
        policy: RecordPolicy,
        isSecret: Boolean,
        scope: PolicyScope,
    ): Boolean = PolicyEvaluator.permits(policy, isSecret, PolicyOperation.FILE_EXPORT, scope)

    private fun normalizeUrlCandidate(raw: String): String {
        var current = raw.trim()
            .replace("&colon;", ":", ignoreCase = true)
            .replace("&tab;", "\t", ignoreCase = true)
            .replace("&newline;", "\n", ignoreCase = true)
        current = HEX_ENTITY.replace(current) {
            val code = it.groupValues[1].toIntOrNull(16) ?: return@replace ""
            if (code in 1..0x10FFFF && Character.isValidCodePoint(code)) String(Character.toChars(code)) else ""
        }
        current = DEC_ENTITY.replace(current) {
            val code = it.groupValues[1].toIntOrNull(10) ?: return@replace ""
            if (code in 1..0x10FFFF && Character.isValidCodePoint(code)) String(Character.toChars(code)) else ""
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
