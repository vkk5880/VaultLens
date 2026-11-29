package com.vaultlens.core.ui.chat

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors
import java.net.URLDecoder

private val HTML_TAG_OR_SCRIPT = Regex("""(?is)<(script|iframe|svg|object|embed|style|img|audio|video)\b[^>]*>(?:.*?</\1>)?|<[^>]+>""")
private val EVENT_ATTR = Regex("""(?is)\bon[a-z]+\s*=""")
private val MD_IMAGE = Regex("""!\[([^\]]*)\]\(([^)]+)\)""")
private val MD_LINK = Regex("""\[([^\]]+)\]\(([^)\s]+(?:\s+"[^"]*")?)\)""")
private val INLINE_EVIDENCE_CITATION = Regex("""\[Source:\s*([^\]]+?)\s*\((ev_[A-Za-z0-9_]+)\)\]""")
private val HEX_ENTITY = Regex("""&#x([0-9a-fA-F]+);?""")
private val DEC_ENTITY = Regex("""&#([0-9]+);?""")
private val TABLE_SEPARATOR_ROW = Regex("""^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$""")
private val NUMBERED_LIST_ITEM = Regex("""^\s*(\d+)\.\s+(.*)$""")
private val HEADING_LINE = Regex("""^(#{1,6})\s+(.*)$""")
private val HORIZONTAL_RULE = Regex("""^\s*(?:---+|\*\*\*+|___+)\s*$""")
private val INLINE_TOKEN_REGEX = Regex("""(`[^`]+`|\*\*[^*]+\*\*|(?<!\*)\*(?!\s)[^*\n]+?(?<!\s)\*(?!\*))""")

data class SafeUiLink(
    val label: String,
    val href: String?,
    val isInternalSource: Boolean,
    val isClickable: Boolean,
)

@Immutable
data class SafeLinkPolicyDecision(
    val displayText: String,
    val resolvedHref: String?,
    val isInternalSource: Boolean,
    val isClickable: Boolean,
    val blockedReason: String? = null,
)

@Immutable
data class SafeClipboardPolicyDecision(
    val allowed: Boolean,
    val osClipboardRetentionWarning: Boolean = true,
    val deniedReason: String? = null,
)

private fun normalizeUiUrl(raw: String): String {
    var current = raw.trim().replace("&colon;", ":", ignoreCase = true)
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
            URLDecoder.decode(current.replace("+", "%2B"), "UTF-8")
        }.getOrDefault(current)
        if (decoded == current) return@repeat
        current = decoded
    }
    return buildString(current.length) {
        for (ch in current) {
            if (ch.code > 0x20 && ch.code != 0x7F) append(ch)
        }
    }
}

private fun defaultEvaluateUrlPolicy(rawUrl: String, isDeviceOnly: Boolean): SafeLinkPolicyDecision {
    val normalized = normalizeUiUrl(rawUrl)
    val scheme = normalized.substringBefore(':', "").lowercase()
    return when {
        normalized.isEmpty() || !normalized.contains(':') -> SafeLinkPolicyDecision(
            displayText = rawUrl,
            resolvedHref = null,
            isInternalSource = false,
            isClickable = false,
            blockedReason = "INVALID_URL",
        )
        scheme == "vaultlens-source" -> SafeLinkPolicyDecision(
            displayText = rawUrl,
            resolvedHref = normalized,
            isInternalSource = true,
            isClickable = true,
        )
        scheme == "https" -> SafeLinkPolicyDecision(
            displayText = rawUrl,
            resolvedHref = normalized,
            isInternalSource = false,
            isClickable = !isDeviceOnly,
            blockedReason = if (isDeviceOnly) "DEVICE_ONLY_INERT" else null,
        )
        else -> SafeLinkPolicyDecision(
            displayText = rawUrl,
            resolvedHref = null,
            isInternalSource = false,
            isClickable = false,
            blockedReason = "DISALLOWED_SCHEME:$scheme",
        )
    }
}

fun parseSafeUiLinks(
    line: String,
    isDeviceOnly: Boolean,
    evaluateUrlPolicy: ((rawUrl: String, isDeviceOnly: Boolean) -> SafeLinkPolicyDecision)? = null,
): Pair<String, List<SafeUiLink>> {
    val links = mutableListOf<SafeUiLink>()
    var cleaned = HTML_TAG_OR_SCRIPT.replace(line, "")
    cleaned = EVENT_ATTR.replace(cleaned, "")
    cleaned = MD_IMAGE.replace(cleaned) { m ->
        val alt = m.groupValues[1].ifBlank { "remote media" }
        "[Image blocked: $alt]"
    }
    cleaned = MD_LINK.replace(cleaned) { m ->
        val label = m.groupValues[1]
        val rawTarget = m.groupValues[2].trim().substringBefore(' ')
        val decision = evaluateUrlPolicy?.invoke(rawTarget, isDeviceOnly)
            ?: defaultEvaluateUrlPolicy(rawTarget, isDeviceOnly)
        when {
            decision.resolvedHref == null -> {
                links.add(SafeUiLink(label, null, isInternalSource = false, isClickable = false))
                "$label [blocked link]"
            }
            decision.isInternalSource -> {
                links.add(SafeUiLink(label, decision.resolvedHref, isInternalSource = true, isClickable = decision.isClickable))
                label
            }
            else -> {
                links.add(SafeUiLink(label, decision.resolvedHref, isInternalSource = false, isClickable = decision.isClickable))
                if (isDeviceOnly || !decision.isClickable) "$label [inert in Device Only]" else "$label (${decision.resolvedHref})"
            }
        }
    }
    cleaned = INLINE_EVIDENCE_CITATION.replace(cleaned) { m ->
        val title = m.groupValues[1].trim()
        val handle = m.groupValues[2].trim()
        val targetHref = "vaultlens-source:$handle"
        val decision = evaluateUrlPolicy?.invoke(targetHref, isDeviceOnly)
            ?: defaultEvaluateUrlPolicy(targetHref, isDeviceOnly)
        if (decision.resolvedHref == null) {
            links.add(SafeUiLink(title, null, isInternalSource = false, isClickable = false))
            "$title [blocked link]"
        } else {
            links.add(
                SafeUiLink(
                    label = title,
                    href = decision.resolvedHref,
                    isInternalSource = decision.isInternalSource,
                    isClickable = decision.isClickable,
                )
            )
            "$title [$handle]"
        }
    }
    return cleaned to links
}

fun parseSafeUiLinks(line: String, isDeviceOnly: Boolean): Pair<String, List<SafeUiLink>> =
    parseSafeUiLinks(line, isDeviceOnly, evaluateUrlPolicy = null)

private fun buildInlineMarkdownString(
    text: String,
    codeBackground: Color,
    codeInk: Color,
): AnnotatedString = buildAnnotatedString {
    var cursor = 0
    for (match in INLINE_TOKEN_REGEX.findAll(text)) {
        if (match.range.first > cursor) {
            append(text.substring(cursor, match.range.first))
        }
        val token = match.value
        if (token.startsWith("`") && token.endsWith("`") && token.length >= 2) {
            withStyle(
                SpanStyle(
                    fontFamily = FontFamily.Monospace,
                    background = codeBackground,
                    color = codeInk,
                )
            ) {
                append(token.drop(1).dropLast(1))
            }
        } else if (token.startsWith("**") && token.endsWith("**") && token.length >= 4) {
            withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) {
                append(token.drop(2).dropLast(2))
            }
        } else if (token.startsWith("*") && token.endsWith("*") && token.length >= 3) {
            withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
                append(token.drop(1).dropLast(1))
            }
        } else {
            append(token)
        }
        cursor = match.range.last + 1
    }
    if (cursor < text.length) {
        append(text.substring(cursor))
    }
}

/**
 * Safe Compose Markdown renderer (zero WebView, zero HTML/script execution, zero remote images).
 * Routes link & clipboard authorization through host policy callbacks while preserving fail-closed
 * defaults for standalone tests.
 */
@Composable
fun SafeMarkdownBlock(
    markdown: String,
    isDeviceOnly: Boolean,
    onInternalCitationClick: (String) -> Unit,
    onExternalLinkConfirmed: (String) -> Unit,
    onCopyCodeBlock: (String) -> Unit,
    modifier: Modifier = Modifier,
    evaluateUrlPolicy: ((rawUrl: String, isDeviceOnly: Boolean) -> SafeLinkPolicyDecision)? = null,
    evaluateClipboardPolicy: (() -> SafeClipboardPolicyDecision)? = null,
) {
    val trust = LocalTrustColors.current
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }
    var clipboardNotice by remember { mutableStateOf<String?>(null) }

    pendingExternalUrl?.let { targetUrl ->
        AlertDialog(
            onDismissRequest = { pendingExternalUrl = null },
            shape = MaterialTheme.shapes.large,
            title = { Text("Open external link?") },
            text = { Text("This will leave VaultLens and open:\n$targetUrl") },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingExternalUrl = null
                        onExternalLinkConfirmed(targetUrl)
                    },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Open") }
            },
            dismissButton = {
                TextButton(
                    onClick = { pendingExternalUrl = null },
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Cancel") }
            },
        )
    }

    val lines = remember(markdown) { markdown.lines() }
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        var idx = 0
        while (idx < lines.size) {
            val line = lines[idx]
            val trimmed = line.trimStart()

            if (trimmed.startsWith("```")) {
                val codeLines = mutableListOf<String>()
                idx++
                while (idx < lines.size && !lines[idx].trimStart().startsWith("```")) {
                    codeLines.add(lines[idx])
                    idx++
                }
                val codeBody = codeLines.joinToString("\n")
                Surface(
                    shape = MaterialTheme.shapes.extraSmall,
                    color = trust.surfaceContainer,
                    border = BorderStroke(1.dp, trust.outlineSubtle),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = codeBody,
                            fontFamily = FontFamily.Monospace,
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.primaryInk,
                            modifier = Modifier
                                .fillMaxWidth()
                                .horizontalScroll(rememberScrollState()),
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                text = clipboardNotice ?: "OS clipboard retains copied text",
                                style = MaterialTheme.typography.labelSmall,
                                color = trust.mutedMetadata,
                                modifier = Modifier.weight(1f),
                            )
                            TextButton(
                                onClick = {
                                    val decision = evaluateClipboardPolicy?.invoke()
                                        ?: SafeClipboardPolicyDecision(allowed = true, osClipboardRetentionWarning = true)
                                    if (decision.allowed) {
                                        onCopyCodeBlock(codeBody)
                                        clipboardNotice = if (decision.osClipboardRetentionWarning) {
                                            "Copied — OS clipboard retains copied text"
                                        } else {
                                            "Copied"
                                        }
                                    } else {
                                        clipboardNotice = "Copy blocked (${decision.deniedReason ?: "POLICY_DENIED"})"
                                    }
                                },
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("md_code_copy_btn"),
                            ) {
                                Text("Copy")
                            }
                        }
                    }
                }
                idx++
                continue
            }

            if (trimmed.startsWith("|") && line.contains("|")) {
                val rawTableRows = mutableListOf<List<String>>()
                while (idx < lines.size && lines[idx].trimStart().startsWith("|") && lines[idx].contains("|")) {
                    val candidate = lines[idx]
                    if (!TABLE_SEPARATOR_ROW.matches(candidate)) {
                        rawTableRows.add(candidate.trim().trim('|').split("|").map { it.trim() })
                    }
                    idx++
                }
                if (rawTableRows.isNotEmpty()) {
                    val colCount = rawTableRows.maxOf { it.size }.coerceAtLeast(1)
                    Surface(
                        shape = MaterialTheme.shapes.extraSmall,
                        color = trust.surfaceContainerLow,
                        border = BorderStroke(1.dp, trust.outlineSubtle),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier
                                .horizontalScroll(rememberScrollState())
                                .padding(4.dp),
                        ) {
                            rawTableRows.forEachIndexed { rowIndex, rowCells ->
                                val isHeader = rowIndex == 0 && rawTableRows.size > 1
                                Row(
                                    modifier = Modifier
                                        .background(if (isHeader) trust.surfaceContainerHighest else Color.Transparent)
                                        .padding(horizontal = 8.dp, vertical = 6.dp),
                                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                                ) {
                                    for (c in 0 until colCount) {
                                        val rawCell = rowCells.getOrElse(c) { "" }
                                        val (cleanCell, _) = parseSafeUiLinks(rawCell, isDeviceOnly, evaluateUrlPolicy)
                                        Text(
                                            text = buildInlineMarkdownString(cleanCell, trust.surfaceContainerHighest, trust.primaryInk),
                                            style = if (isHeader) MaterialTheme.typography.labelLarge else MaterialTheme.typography.bodyMedium,
                                            color = trust.primaryInk,
                                            modifier = Modifier.widthIn(min = 72.dp, max = 220.dp),
                                        )
                                    }
                                }
                                if (rowIndex < rawTableRows.lastIndex) {
                                    HorizontalDivider(color = trust.outlineSubtle, thickness = 1.dp)
                                }
                            }
                        }
                    }
                }
                continue
            }

            val headingMatch = HEADING_LINE.matchEntire(trimmed)
            if (headingMatch != null) {
                val level = headingMatch.groupValues[1].length
                val heading = headingMatch.groupValues[2].trim()
                val (cleanHeading, links) = parseSafeUiLinks(heading, isDeviceOnly, evaluateUrlPolicy)
                Text(
                    text = buildInlineMarkdownString(cleanHeading, trust.surfaceContainerHighest, trust.primaryInk),
                    style = if (level <= 1) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium,
                    color = trust.primaryInk,
                )
                RenderExtractedLinks(
                    links = links,
                    onInternalCitationClick = onInternalCitationClick,
                    onRequestExternalConfirm = { pendingExternalUrl = it },
                )
            } else if (HORIZONTAL_RULE.matches(line)) {
                HorizontalDivider(
                    color = trust.outlineSubtle,
                    thickness = 1.dp,
                    modifier = Modifier.padding(vertical = 4.dp),
                )
            } else if (trimmed.startsWith("> ")) {
                val quoteBody = trimmed.removePrefix("> ").trimStart()
                val (cleanQuote, links) = parseSafeUiLinks(quoteBody, isDeviceOnly, evaluateUrlPolicy)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(IntrinsicSize.Min)
                        .background(trust.surfaceContainerLow, MaterialTheme.shapes.extraSmall),
                ) {
                    Box(
                        modifier = Modifier
                            .width(2.dp)
                            .fillMaxHeight()
                            .background(trust.onDeviceTeal),
                    )
                    Text(
                        text = buildInlineMarkdownString(cleanQuote, trust.surfaceContainerHighest, trust.primaryInk),
                        style = MaterialTheme.typography.bodyLarge,
                        color = trust.secondaryInk,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                }
                RenderExtractedLinks(
                    links = links,
                    onInternalCitationClick = onInternalCitationClick,
                    onRequestExternalConfirm = { pendingExternalUrl = it },
                )
            } else if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
                val itemText = trimmed.drop(2).trimStart()
                val (cleanItem, links) = parseSafeUiLinks(itemText, isDeviceOnly, evaluateUrlPolicy)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text("•", style = MaterialTheme.typography.bodyLarge, color = trust.onDeviceTeal)
                    Text(
                        text = buildInlineMarkdownString(cleanItem, trust.surfaceContainerHighest, trust.primaryInk),
                        style = MaterialTheme.typography.bodyLarge,
                        color = trust.primaryInk,
                        modifier = Modifier.weight(1f),
                    )
                }
                RenderExtractedLinks(
                    links = links,
                    onInternalCitationClick = onInternalCitationClick,
                    onRequestExternalConfirm = { pendingExternalUrl = it },
                )
            } else {
                val numbered = NUMBERED_LIST_ITEM.matchEntire(trimmed)
                if (numbered != null) {
                    val numberPrefix = "${numbered.groupValues[1]}."
                    val (cleanItem, links) = parseSafeUiLinks(numbered.groupValues[2], isDeviceOnly, evaluateUrlPolicy)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(start = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(numberPrefix, style = MaterialTheme.typography.labelLarge, color = trust.onDeviceTeal)
                        Text(
                            text = buildInlineMarkdownString(cleanItem, trust.surfaceContainerHighest, trust.primaryInk),
                            style = MaterialTheme.typography.bodyLarge,
                            color = trust.primaryInk,
                            modifier = Modifier.weight(1f),
                        )
                    }
                    RenderExtractedLinks(
                        links = links,
                        onInternalCitationClick = onInternalCitationClick,
                        onRequestExternalConfirm = { pendingExternalUrl = it },
                    )
                } else if (line.isNotBlank()) {
                    val (rendered, links) = parseSafeUiLinks(line, isDeviceOnly, evaluateUrlPolicy)
                    Text(
                        text = buildInlineMarkdownString(rendered, trust.surfaceContainerHighest, trust.primaryInk),
                        style = MaterialTheme.typography.bodyLarge,
                        color = trust.primaryInk,
                    )
                    RenderExtractedLinks(
                        links = links,
                        onInternalCitationClick = onInternalCitationClick,
                        onRequestExternalConfirm = { pendingExternalUrl = it },
                    )
                }
            }
            idx++
        }
    }
}

@Composable
private fun RenderExtractedLinks(
    links: List<SafeUiLink>,
    onInternalCitationClick: (String) -> Unit,
    onRequestExternalConfirm: (String) -> Unit,
) {
    val trust = LocalTrustColors.current
    links.forEach { link ->
        if (link.href != null) {
            val tag = if (link.isInternalSource) "md_internal_link" else "md_external_link"
            Text(
                text = if (link.isClickable) "Open: ${link.label}" else "${link.label} (inert in Device Only)",
                style = MaterialTheme.typography.labelMedium,
                color = if (link.isClickable) trust.approvedCloudSky else trust.mutedMetadata,
                modifier = Modifier
                    .testTag(tag)
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .semantics {
                        contentDescription = if (link.isClickable) "Link ${link.label}" else "Inert link ${link.label}"
                    }
                    .then(
                        if (link.isClickable) {
                            Modifier.clickable(role = Role.Button) {
                                if (link.isInternalSource) {
                                    onInternalCitationClick(link.href)
                                } else {
                                    onRequestExternalConfirm(link.href)
                                }
                            }
                        } else {
                            Modifier
                        }
                    )
                    .padding(vertical = 8.dp),
            )
        }
    }
}
