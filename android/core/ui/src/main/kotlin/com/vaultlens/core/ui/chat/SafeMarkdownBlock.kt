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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.DiagramKind
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.RichProposalCaps
import com.vaultlens.core.ui.artifact.ArtifactGroundingKind
import com.vaultlens.core.ui.artifact.ArtifactProvenanceFooterUi
import com.vaultlens.core.ui.artifact.ArtifactWorkspaceTabKind
import com.vaultlens.core.ui.artifact.DiagramEdgeUi
import com.vaultlens.core.ui.artifact.DiagramNodeUi
import com.vaultlens.core.ui.artifact.ResponseDiagramCard
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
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
private val TASK_LIST_ITEM = Regex("""^[-*]\s+\[([ xX])\]\s+(.*)$""")
private val HEADING_LINE = Regex("""^(#{1,6})\s+(.*)$""")
private val HORIZONTAL_RULE = Regex("""^\s*(?:---+|\*\*\*+|___+)\s*$""")
private val INLINE_TOKEN_REGEX = Regex("""(`[^`]+`|\*\*[^*]+\*\*|(?<!\*)\*(?!\s)[^*\n]+?(?<!\s)\*(?!\*))""")
private val BR_TAG_REGEX = Regex("""(?i)<br\s*/?>""")
private val FLOWCHART_HEADER_REGEX = Regex("""^(?i)(?:flowchart|graph)(?:\s+(TD|TB|BT|LR|RL))?\s*$""")
private val SEQUENCE_HEADER_REGEX = Regex("""^(?i)sequenceDiagram\s*$""")
private val FLOWCHART_DIRECTION_LINE = Regex("""^(?i)direction\s+(TD|TB|BT|LR|RL)\s*$""")
private val FLOWCHART_IGNORED_DIRECTIVE = Regex("""^(?i)(?:subgraph\b.*|end|style\s+.*|classDef\s+.*|class\s+.*|linkStyle\s+.*|click\s+.*|accDescr\s*:.*)$""")
private val DIAGRAM_TITLE_DIRECTIVE = Regex("""^(?i)(?:title\s*:?\s+|accTitle\s*:\s*)(.+)$""")
private val NODE_CLASS_SUFFIX = Regex("""^(.*?):::([A-Za-z0-9_-]+)$""")
private val NODE_ID_PREFIX = Regex("""^([A-Za-z0-9_.-]+)\s*(.*)$""")
private val SEQUENCE_PARTICIPANT_LINE = Regex("""^(?i)(?:participant|actor)\s+("[^"]+"|'[^']+'|[^\s]+)(?:\s+as\s+(.+))?$""")
private val SEQUENCE_IGNORED_LINE = Regex("""^(?i)(?:autonumber|activate\s+.*|deactivate\s+.*|note\s+(?:left\s+of|right\s+of|over)\s+.*|loop\b.*|alt\b.*|else\b.*|opt\b.*|par\b.*|and\b.*|critical\b.*|option\b.*|break\b.*|rect\b.*|box\b.*|end)$""")
private val SEQUENCE_MESSAGE_LINE = Regex("""^("[^"]+"|'[^']+'|[A-Za-z0-9_.-]+)\s*(<--?>>?|--?>>|--?>|--?[xX)])\s*[+-]?\s*("[^"]+"|'[^']+'|[A-Za-z0-9_.-]+)\s*(?::\s*(.*))?$""")
private val RESERVED_FLOWCHART_IDS = setOf("flowchart", "graph", "subgraph", "end", "direction", "sequencediagram")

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
        var diagramBlockCount = 0
        var codeBlockCount = 0
        while (idx < lines.size) {
            val line = lines[idx]
            val trimmed = line.trimStart()

            if (trimmed.startsWith("```")) {
                val fenceSpec = trimmed.removePrefix("```").trim()
                val fenceLang = fenceSpec.substringBefore(' ').trim().lowercase()
                val fenceTitleHint = fenceSpec.substringAfter(' ', "").trim().takeIf { it.isNotEmpty() }
                val codeLines = mutableListOf<String>()
                idx++
                while (idx < lines.size && !lines[idx].trimStart().startsWith("```")) {
                    codeLines.add(lines[idx])
                    idx++
                }
                val hasClosingFence = idx < lines.size && lines[idx].trimStart().startsWith("```")
                val codeBody = codeLines.joinToString("\n")
                val inlineDiagram = if (hasClosingFence && (fenceLang == "mermaid" || fenceLang == "diagram")) {
                    val candidateBlockId = "md_mermaid_$diagramBlockCount"
                    remember(codeBody, fenceLang, candidateBlockId, fenceTitleHint) {
                        parseBoundedMermaidDiagram(
                            rawBody = codeBody,
                            fenceLang = fenceLang,
                            blockId = candidateBlockId,
                            titleHint = fenceTitleHint,
                        )
                    }
                } else {
                    null
                }
                if (inlineDiagram != null) {
                    diagramBlockCount++
                    ResponseDiagramCard(
                        block = inlineDiagram,
                        showProvenanceFooter = false,
                        isCompactPreview = true,
                    )
                } else {
                    val currentCodeBlockIdx = codeBlockCount++
                    FencedCodeBlockCard(
                        blockKey = "code_${currentCodeBlockIdx}_${codeBody.hashCode()}",
                        language = fenceLang,
                        codeBody = codeBody,
                        onCopyCodeBlock = onCopyCodeBlock,
                        evaluateClipboardPolicy = evaluateClipboardPolicy,
                    )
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
                val headingStyle = when (level) {
                    1 -> MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold)
                    2 -> MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold)
                    3 -> MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold)
                    else -> MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.Medium)
                }
                val headingTopPadding = when (level) {
                    1 -> 4.dp
                    2 -> 2.dp
                    else -> 0.dp
                }
                Text(
                    text = buildInlineMarkdownString(cleanHeading, trust.surfaceContainerHighest, trust.primaryInk),
                    style = headingStyle,
                    color = trust.primaryInk,
                    modifier = Modifier.padding(top = headingTopPadding),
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
            } else if (trimmed.startsWith("> ") || trimmed == ">") {
                val groupedQuotes = mutableListOf<String>()
                val groupedLinks = mutableListOf<SafeUiLink>()
                while (idx < lines.size) {
                    val candidateTrimmed = lines[idx].trimStart()
                    if (!candidateTrimmed.startsWith("> ") && candidateTrimmed != ">") break
                    val quoteBody = if (candidateTrimmed == ">") "" else candidateTrimmed.removePrefix("> ").trimStart()
                    val (cleanQuote, links) = parseSafeUiLinks(quoteBody, isDeviceOnly, evaluateUrlPolicy)
                    groupedQuotes.add(cleanQuote)
                    groupedLinks.addAll(links)
                    idx++
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(IntrinsicSize.Min)
                        .background(trust.surfaceContainerLow, MaterialTheme.shapes.extraSmall)
                        .testTag("md_blockquote_group"),
                ) {
                    Box(
                        modifier = Modifier
                            .width(3.dp)
                            .fillMaxHeight()
                            .background(trust.onDeviceTeal),
                    )
                    Column(
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        groupedQuotes.forEach { cleanQuote ->
                            if (cleanQuote.isNotEmpty()) {
                                Text(
                                    text = buildInlineMarkdownString(cleanQuote, trust.surfaceContainerHighest, trust.primaryInk),
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = trust.secondaryInk,
                                )
                            }
                        }
                    }
                }
                RenderExtractedLinks(
                    links = groupedLinks,
                    onInternalCitationClick = onInternalCitationClick,
                    onRequestExternalConfirm = { pendingExternalUrl = it },
                )
                continue
            } else if (TASK_LIST_ITEM.matches(trimmed)) {
                val taskMatch = TASK_LIST_ITEM.matchEntire(trimmed)!!
                val isChecked = taskMatch.groupValues[1].equals("x", ignoreCase = true)
                val taskText = taskMatch.groupValues[2].trimStart()
                val (cleanItem, links) = parseSafeUiLinks(taskText, isDeviceOnly, evaluateUrlPolicy)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(start = 4.dp)
                        .testTag("md_task_item_${if (isChecked) "checked" else "unchecked"}"),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.Top,
                ) {
                    Box(
                        contentAlignment = Alignment.Center,
                        modifier = Modifier
                            .padding(top = 3.dp)
                            .size(18.dp)
                            .background(
                                color = if (isChecked) trust.onDeviceContainer else Color.Transparent,
                                shape = RoundedCornerShape(4.dp),
                            )
                            .border(
                                width = 1.5.dp,
                                color = if (isChecked) trust.onDeviceTeal else trust.outlineStrong,
                                shape = RoundedCornerShape(4.dp),
                            ),
                    ) {
                        if (isChecked) {
                            Text(
                                text = "✓",
                                style = MaterialTheme.typography.labelSmall,
                                fontWeight = FontWeight.Bold,
                                color = trust.onDeviceTeal,
                            )
                        }
                    }
                    Text(
                        text = buildInlineMarkdownString(cleanItem, trust.surfaceContainerHighest, trust.primaryInk),
                        style = MaterialTheme.typography.bodyLarge.copy(
                            textDecoration = if (isChecked) TextDecoration.LineThrough else TextDecoration.None,
                        ),
                        color = if (isChecked) trust.mutedMetadata else trust.primaryInk,
                        modifier = Modifier.weight(1f),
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
private fun FencedCodeBlockCard(
    blockKey: String,
    language: String,
    codeBody: String,
    onCopyCodeBlock: (String) -> Unit,
    evaluateClipboardPolicy: (() -> SafeClipboardPolicyDecision)?,
) {
    val trust = LocalTrustColors.current
    var clipboardNotice by remember(blockKey) { mutableStateOf<String?>(null) }
    var isCopied by remember(blockKey) { mutableStateOf(false) }
    val langBadge = language.trim().ifBlank { "CODE" }.uppercase()

    Surface(
        shape = MaterialTheme.shapes.extraSmall,
        color = trust.surfaceContainer,
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(
            modifier = Modifier.fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(0.dp),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(trust.surfaceContainerHigh)
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Surface(
                    shape = RoundedCornerShape(4.dp),
                    color = trust.surfaceContainerHighest,
                    border = BorderStroke(1.dp, trust.outlineSubtle),
                    modifier = Modifier.testTag("md_code_lang_badge"),
                ) {
                    Text(
                        text = langBadge,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.SemiBold,
                        color = trust.onDeviceTeal,
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
                TextButton(
                    onClick = {
                        val decision = evaluateClipboardPolicy?.invoke()
                            ?: SafeClipboardPolicyDecision(allowed = true, osClipboardRetentionWarning = true)
                        if (decision.allowed) {
                            onCopyCodeBlock(codeBody)
                            isCopied = true
                            clipboardNotice = if (decision.osClipboardRetentionWarning) {
                                "Copied — OS clipboard retains copied text"
                            } else {
                                "Copied"
                            }
                        } else {
                            isCopied = false
                            clipboardNotice = "Copy blocked (${decision.deniedReason ?: "POLICY_DENIED"})"
                        }
                    },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("md_code_copy_btn"),
                ) {
                    Text(
                        text = if (isCopied) "Copied" else "Copy",
                        color = if (isCopied) trust.onDeviceTeal else trust.primaryInk,
                    )
                }
            }
            HorizontalDivider(color = trust.outlineSubtle, thickness = 1.dp)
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
                Text(
                    text = clipboardNotice ?: "OS clipboard retains copied text",
                    style = MaterialTheme.typography.labelSmall,
                    color = trust.mutedMetadata,
                )
            }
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

private data class MutableDiagramNode(
    val id: String,
    var label: String,
    var hasExplicitLabel: Boolean,
    var statusTag: String? = null,
)

private data class ParsedFlowchartNodeToken(
    val id: String,
    val explicitLabel: String?,
    val statusTag: String?,
)

private data class FlowchartArrowSpan(
    val start: Int,
    val end: Int,
    val label: String?,
    val directed: Boolean,
)

internal fun parseBoundedMermaidDiagram(
    rawBody: String,
    fenceLang: String = "mermaid",
    blockId: String = "md_mermaid_0",
    titleHint: String? = null,
): RichArtifactBlockUi.DiagramBlockUi? {
    if (rawBody.isBlank() || rawBody.length > RichProposalCaps.MAX_PROPOSAL_JSON_BYTES) return null

    val rawLines = rawBody.lines()
    var lineIdx = 0
    var extractedTitle = titleHint?.let(::sanitizeMermaidText)?.takeIf { it.isNotEmpty() }

    // Optional YAML frontmatter (--- ... ---)
    while (lineIdx < rawLines.size && rawLines[lineIdx].isBlank()) lineIdx++
    if (lineIdx < rawLines.size && rawLines[lineIdx].trim() == "---") {
        var closeFrontmatter = lineIdx + 1
        while (closeFrontmatter < rawLines.size && rawLines[closeFrontmatter].trim() != "---") {
            val fmLine = rawLines[closeFrontmatter].trim()
            if (fmLine.startsWith("title:", ignoreCase = true)) {
                val candidate = sanitizeMermaidText(
                    unquoteMermaidText(fmLine.substringAfter(':').trim()),
                )
                if (candidate.isNotEmpty()) extractedTitle = candidate
            }
            closeFrontmatter++
        }
        if (closeFrontmatter >= rawLines.size) return null
        lineIdx = closeFrontmatter + 1
    }

    val statements = mutableListOf<String>()
    while (lineIdx < rawLines.size) {
        val rawLine = rawLines[lineIdx].trim()
        lineIdx++
        if (rawLine.isEmpty() || rawLine.startsWith("%%")) continue
        splitMermaidStatements(rawLine).forEach { part ->
            val cleanPart = part.trim()
            if (cleanPart.isNotEmpty() && !cleanPart.startsWith("%%")) {
                statements.add(cleanPart)
            }
        }
    }
    if (statements.isEmpty()) return null

    var stmtIdx = 0
    while (stmtIdx < statements.size) {
        val titleMatch = DIAGRAM_TITLE_DIRECTIVE.matchEntire(statements[stmtIdx]) ?: break
        val candidate = sanitizeMermaidText(unquoteMermaidText(titleMatch.groupValues[1].trim()))
        if (candidate.isNotEmpty()) extractedTitle = candidate
        stmtIdx++
    }
    if (stmtIdx >= statements.size) return null

    val firstStmt = statements[stmtIdx]
    val flowchartHeader = FLOWCHART_HEADER_REGEX.matchEntire(firstStmt)
    val sequenceHeader = SEQUENCE_HEADER_REGEX.matchEntire(firstStmt)

    val kind: DiagramKind
    var direction = "TD"
    if (flowchartHeader != null) {
        kind = DiagramKind.FLOWCHART
        direction = flowchartHeader.groupValues[1].uppercase().ifBlank { "TD" }
        stmtIdx++
    } else if (sequenceHeader != null) {
        kind = DiagramKind.SEQUENCE
        stmtIdx++
    } else if (fenceLang == "diagram") {
        kind = DiagramKind.FLOWCHART
    } else {
        return null
    }

    val nodes = LinkedHashMap<String, MutableDiagramNode>()
    val edges = mutableListOf<DiagramEdgeUi>()

    fun registerNode(id: String, explicitLabel: String?, statusTag: String? = null): Boolean {
        val cleanId = id.trim().take(RichProposalCaps.MAX_ID_CHARS)
        if (cleanId.isEmpty()) return false
        val cleanExplicit = explicitLabel?.let(::sanitizeMermaidText)?.takeIf { it.isNotEmpty() }
        val existing = nodes[cleanId]
        if (existing != null) {
            if (cleanExplicit != null) {
                existing.label = cleanExplicit
                existing.hasExplicitLabel = true
            }
            if (statusTag != null) {
                existing.statusTag = statusTag
            }
            return true
        }
        if (nodes.size >= RichProposalCaps.MAX_DIAGRAM_NODES) return false
        nodes[cleanId] = MutableDiagramNode(
            id = cleanId,
            label = cleanExplicit ?: sanitizeMermaidText(cleanId).ifEmpty { cleanId },
            hasExplicitLabel = cleanExplicit != null,
            statusTag = statusTag,
        )
        return true
    }

    fun registerEdge(fromId: String, toId: String, rawLabel: String?, directed: Boolean): Boolean {
        if (edges.size >= RichProposalCaps.MAX_DIAGRAM_EDGES) return false
        val cleanLabel = rawLabel?.let(::sanitizeMermaidText)?.takeIf { it.isNotEmpty() }
        edges.add(
            DiagramEdgeUi(
                fromNodeId = fromId.take(RichProposalCaps.MAX_ID_CHARS),
                toNodeId = toId.take(RichProposalCaps.MAX_ID_CHARS),
                label = cleanLabel,
                directed = directed,
            ),
        )
        return true
    }

    while (stmtIdx < statements.size) {
        val stmt = statements[stmtIdx]
        stmtIdx++

        val titleMatch = DIAGRAM_TITLE_DIRECTIVE.matchEntire(stmt)
        if (titleMatch != null) {
            val candidate = sanitizeMermaidText(unquoteMermaidText(titleMatch.groupValues[1].trim()))
            if (candidate.isNotEmpty()) extractedTitle = candidate
            continue
        }

        if (kind == DiagramKind.SEQUENCE) {
            if (SEQUENCE_IGNORED_LINE.matches(stmt)) continue

            val participantMatch = SEQUENCE_PARTICIPANT_LINE.matchEntire(stmt)
            if (participantMatch != null) {
                val rawId = unquoteMermaidText(participantMatch.groupValues[1].trim())
                val rawAlias = participantMatch.groupValues[2].trim()
                    .takeIf { it.isNotEmpty() }
                    ?.let(::unquoteMermaidText)
                if (!registerNode(rawId, rawAlias)) return null
                continue
            }

            val messageMatch = SEQUENCE_MESSAGE_LINE.matchEntire(stmt) ?: return null
            val fromId = unquoteMermaidText(messageMatch.groupValues[1].trim())
            val arrow = messageMatch.groupValues[2]
            val toId = unquoteMermaidText(messageMatch.groupValues[3].trim())
            val msgLabel = messageMatch.groupValues[4].trim().takeIf { it.isNotEmpty() }
            if (!registerNode(fromId, null)) return null
            if (!registerNode(toId, null)) return null
            if (!registerEdge(fromId, toId, msgLabel, directed = !arrow.startsWith("<"))) return null
        } else {
            val dirMatch = FLOWCHART_DIRECTION_LINE.matchEntire(stmt)
            if (dirMatch != null) {
                direction = dirMatch.groupValues[1].uppercase()
                continue
            }
            if (FLOWCHART_IGNORED_DIRECTIVE.matches(stmt)) continue

            val arrowSpans = findFlowchartArrows(stmt) ?: return null
            if (arrowSpans.isEmpty()) {
                val soloToken = parseFlowchartNodeToken(stmt) ?: return null
                if (!registerNode(soloToken.id, soloToken.explicitLabel, soloToken.statusTag)) return null
            } else {
                val segments = mutableListOf<List<ParsedFlowchartNodeToken>>()
                var segStart = 0
                for (span in arrowSpans) {
                    val segText = stmt.substring(segStart, span.start).trim()
                    val parsedGroup = parseFlowchartAmpersandGroup(segText) ?: return null
                    segments.add(parsedGroup)
                    segStart = span.end
                }
                val trailingText = stmt.substring(segStart).trim()
                val trailingGroup = parseFlowchartAmpersandGroup(trailingText) ?: return null
                segments.add(trailingGroup)

                segments.flatten().forEach { token ->
                    if (!registerNode(token.id, token.explicitLabel, token.statusTag)) return null
                }
                for (i in arrowSpans.indices) {
                    val span = arrowSpans[i]
                    val leftGroup = segments[i]
                    val rightGroup = segments[i + 1]
                    for (leftNode in leftGroup) {
                        for (rightNode in rightGroup) {
                            if (!registerEdge(leftNode.id, rightNode.id, span.label, span.directed)) {
                                return null
                            }
                        }
                    }
                }
            }
        }
    }

    if (nodes.size < 2 || edges.isEmpty()) return null

    val orderedNodes = nodes.values.toList()
    val diagramNodes = if (kind == DiagramKind.FLOWCHART && (direction == "LR" || direction == "RL")) {
        buildHorizontalFlowchartNodes(orderedNodes, edges, reverseHorizontal = direction == "RL")
    } else {
        orderedNodes.map { node ->
            DiagramNodeUi(
                nodeId = node.id,
                label = node.label,
                statusTag = node.statusTag,
            )
        }
    }

    val resolvedTitle = extractedTitle ?: when {
        kind == DiagramKind.SEQUENCE -> "Sequence Diagram"
        fenceLang == "diagram" -> "Inline Diagram"
        else -> "Mermaid Diagram"
    }

    return RichArtifactBlockUi.DiagramBlockUi(
        blockId = blockId,
        title = resolvedTitle,
        diagramKind = kind,
        nodes = diagramNodes,
        edges = edges,
        provenance = ArtifactProvenanceFooterUi(
            observedSource = ObservedInferenceSource.UNKNOWN,
            groundingKind = ArtifactGroundingKind.ILLUSTRATIVE_NON_COMPUTED,
        ),
        availableTabs = listOf(ArtifactWorkspaceTabKind.DIAGRAM, ArtifactWorkspaceTabKind.OUTLINE),
    )
}

private fun buildHorizontalFlowchartNodes(
    nodes: List<MutableDiagramNode>,
    edges: List<DiagramEdgeUi>,
    reverseHorizontal: Boolean,
): List<DiagramNodeUi> {
    val adj = HashMap<String, MutableList<String>>(nodes.size)
    nodes.forEach { adj[it.id] = mutableListOf() }
    edges.forEach { edge ->
        if (edge.directed) adj[edge.fromNodeId]?.add(edge.toNodeId)
    }
    val visit = HashMap<String, Int>(nodes.size)
    fun hasCycle(id: String): Boolean {
        visit[id] = 1
        for (next in adj[id].orEmpty()) {
            val state = visit[next] ?: 0
            if (state == 1) return true
            if (state == 0 && hasCycle(next)) return true
        }
        visit[id] = 2
        return false
    }
    if (nodes.any { (visit[it.id] ?: 0) == 0 && hasCycle(it.id) }) {
        return nodes.map { DiagramNodeUi(nodeId = it.id, label = it.label, statusTag = it.statusTag) }
    }

    val depths = HashMap<String, Int>(nodes.size)
    nodes.forEach { depths[it.id] = 0 }
    repeat(nodes.size) {
        var updated = false
        for (edge in edges) {
            if (!edge.directed) continue
            val fromDepth = depths[edge.fromNodeId] ?: continue
            val toDepth = depths[edge.toNodeId] ?: continue
            if (fromDepth + 1 > toDepth) {
                depths[edge.toNodeId] = fromDepth + 1
                updated = true
            }
        }
        if (!updated) return@repeat
    }
    val maxDepth = depths.values.maxOrNull() ?: 0
    val rowCounters = HashMap<Int, Int>()
    return nodes.map { node ->
        val rawCol = depths[node.id] ?: 0
        val col = if (reverseHorizontal) (maxDepth - rawCol).coerceAtLeast(0) else rawCol
        val row = rowCounters.getOrDefault(col, 0)
        rowCounters[col] = row + 1
        DiagramNodeUi(
            nodeId = node.id,
            label = node.label,
            statusTag = node.statusTag,
            rank = row,
            lane = col,
        )
    }
}

private fun splitMermaidStatements(line: String): List<String> {
    val parts = mutableListOf<String>()
    var start = 0
    var inDouble = false
    var inSingle = false
    var square = 0
    var round = 0
    var curly = 0
    var i = 0
    while (i < line.length) {
        val ch = line[i]
        when {
            ch == '"' && !inSingle -> inDouble = !inDouble
            ch == '\'' && !inDouble -> inSingle = !inSingle
            !inDouble && !inSingle -> when (ch) {
                '[' -> square++
                ']' -> square = (square - 1).coerceAtLeast(0)
                '(' -> round++
                ')' -> round = (round - 1).coerceAtLeast(0)
                '{' -> curly++
                '}' -> curly = (curly - 1).coerceAtLeast(0)
                '%' -> if (i + 1 < line.length && line[i + 1] == '%') {
                    parts.add(line.substring(start, i))
                    return parts
                }
                ';' -> if (square == 0 && round == 0 && curly == 0) {
                    parts.add(line.substring(start, i))
                    start = i + 1
                }
            }
        }
        i++
    }
    if (start <= line.length) {
        parts.add(line.substring(start))
    }
    return parts
}

private fun findFlowchartArrows(stmt: String): List<FlowchartArrowSpan>? {
    val spans = mutableListOf<FlowchartArrowSpan>()
    var inDouble = false
    var inSingle = false
    var square = 0
    var round = 0
    var curly = 0
    var i = 0

    fun findTopLevelClosing(fromIdx: Int, candidates: List<String>): Pair<Int, String>? {
        var dQuote = false
        var sQuote = false
        var k = fromIdx
        while (k < stmt.length) {
            val c = stmt[k]
            if (c == '"' && !sQuote) {
                dQuote = !dQuote
            } else if (c == '\'' && !dQuote) {
                sQuote = !sQuote
            } else if (!dQuote && !sQuote) {
                for (cand in candidates) {
                    if (stmt.startsWith(cand, k)) return k to cand
                }
            }
            k++
        }
        return null
    }

    fun consumeOptionalPipeLabel(afterArrowIdx: Int): Pair<Int, String?>? {
        var k = afterArrowIdx
        while (k < stmt.length && stmt[k] == ' ') k++
        if (k < stmt.length && stmt[k] == '|') {
            val closePipe = stmt.indexOf('|', k + 1)
            if (closePipe < 0) return null
            val pipeLabel = stmt.substring(k + 1, closePipe).trim().ifBlank { null }
            return (closePipe + 1) to pipeLabel
        }
        return afterArrowIdx to null
    }

    val standardArrows = listOf(
        "<-.->" to false,
        "<-->" to false,
        "<==>" to false,
        "-.->" to true,
        "--->" to true,
        "===>" to true,
        "-->" to true,
        "==>" to true,
        "---" to false,
        "-.-" to false,
        "===" to false,
        "->" to true,
    )

    while (i < stmt.length) {
        val ch = stmt[i]
        when {
            ch == '"' && !inSingle -> {
                inDouble = !inDouble
                i++
            }
            ch == '\'' && !inDouble -> {
                inSingle = !inSingle
                i++
            }
            !inDouble && !inSingle -> {
                when (ch) {
                    '[' -> {
                        square++
                        i++
                    }
                    ']' -> {
                        if (square > 0) square--
                        i++
                    }
                    '(' -> {
                        round++
                        i++
                    }
                    ')' -> {
                        if (round > 0) round--
                        i++
                    }
                    '{' -> {
                        curly++
                        i++
                    }
                    '}' -> {
                        if (curly > 0) curly--
                        i++
                    }
                    else -> {
                        if (square == 0 && round == 0 && curly == 0) {
                            var matchedArrow: Pair<String, Boolean>? = null
                            for (candidate in standardArrows) {
                                if (stmt.startsWith(candidate.first, i)) {
                                    matchedArrow = candidate
                                    break
                                }
                            }
                            if (matchedArrow != null) {
                                val afterArrow = i + matchedArrow.first.length
                                val (opEnd, pipeLabel) = consumeOptionalPipeLabel(afterArrow) ?: return null
                                spans.add(
                                    FlowchartArrowSpan(
                                        start = i,
                                        end = opEnd,
                                        label = pipeLabel,
                                        directed = matchedArrow.second,
                                    ),
                                )
                                i = opEnd
                                continue
                            }

                            if (stmt.startsWith("--", i) && i > 0 && stmt[i - 1].isWhitespace()) {
                                val closing = findTopLevelClosing(i + 2, listOf("-->", "---"))
                                if (closing != null) {
                                    val inlineLabel = stmt.substring(i + 2, closing.first).trim().ifBlank { null }
                                    val opEnd = closing.first + closing.second.length
                                    spans.add(
                                        FlowchartArrowSpan(
                                            start = i,
                                            end = opEnd,
                                            label = inlineLabel,
                                            directed = closing.second == "-->",
                                        ),
                                    )
                                    i = opEnd
                                    continue
                                }
                            }

                            if (stmt.startsWith("-.", i) && i > 0 && stmt[i - 1].isWhitespace()) {
                                val closing = findTopLevelClosing(i + 2, listOf(".->", ".-"))
                                if (closing != null) {
                                    val inlineLabel = stmt.substring(i + 2, closing.first).trim().ifBlank { null }
                                    val opEnd = closing.first + closing.second.length
                                    spans.add(
                                        FlowchartArrowSpan(
                                            start = i,
                                            end = opEnd,
                                            label = inlineLabel,
                                            directed = closing.second == ".->",
                                        ),
                                    )
                                    i = opEnd
                                    continue
                                }
                            }

                            if (stmt.startsWith("==", i) && i > 0 && stmt[i - 1].isWhitespace()) {
                                val closing = findTopLevelClosing(i + 2, listOf("==>", "==="))
                                if (closing != null) {
                                    val inlineLabel = stmt.substring(i + 2, closing.first).trim().ifBlank { null }
                                    val opEnd = closing.first + closing.second.length
                                    spans.add(
                                        FlowchartArrowSpan(
                                            start = i,
                                            end = opEnd,
                                            label = inlineLabel,
                                            directed = closing.second == "==>",
                                        ),
                                    )
                                    i = opEnd
                                    continue
                                }
                            }
                        }
                        i++
                    }
                }
            }
        }
    }

    if (inDouble || inSingle || square != 0 || round != 0 || curly != 0) return null
    return spans
}

private fun parseFlowchartAmpersandGroup(segment: String): List<ParsedFlowchartNodeToken>? {
    if (segment.isBlank()) return null
    val rawParts = mutableListOf<String>()
    var start = 0
    var inDouble = false
    var inSingle = false
    var square = 0
    var round = 0
    var curly = 0
    for (i in segment.indices) {
        val ch = segment[i]
        when {
            ch == '"' && !inSingle -> inDouble = !inDouble
            ch == '\'' && !inDouble -> inSingle = !inSingle
            !inDouble && !inSingle -> when (ch) {
                '[' -> square++
                ']' -> if (square > 0) square--
                '(' -> round++
                ')' -> if (round > 0) round--
                '{' -> curly++
                '}' -> if (curly > 0) curly--
                '&' -> if (square == 0 && round == 0 && curly == 0) {
                    rawParts.add(segment.substring(start, i))
                    start = i + 1
                }
            }
        }
    }
    rawParts.add(segment.substring(start))
    val parsed = rawParts.map { parseFlowchartNodeToken(it) ?: return null }
    return parsed.takeIf { it.isNotEmpty() }
}

private fun parseFlowchartNodeToken(raw: String): ParsedFlowchartNodeToken? {
    val trimmed = raw.trim()
    if (trimmed.isEmpty()) return null

    var working = trimmed
    var statusTag: String? = null
    val classMatch = NODE_CLASS_SUFFIX.matchEntire(working)
    if (classMatch != null) {
        working = classMatch.groupValues[1].trim()
        statusTag = classMatch.groupValues[2].trim().takeIf { it.isNotEmpty() }
    }

    val idMatch = NODE_ID_PREFIX.matchEntire(working) ?: return null
    val id = idMatch.groupValues[1].trim()
    val shapeSpec = idMatch.groupValues[2].trim()
    if (id.isEmpty()) return null
    if (shapeSpec.isEmpty()) {
        if (id.lowercase() in RESERVED_FLOWCHART_IDS) return null
        return ParsedFlowchartNodeToken(id = id, explicitLabel = null, statusTag = statusTag)
    }

    val inner = unwrapMermaidNodeShape(shapeSpec) ?: return null
    val cleanInner = unquoteMermaidText(inner.trim())
    return ParsedFlowchartNodeToken(
        id = id,
        explicitLabel = cleanInner.ifBlank { id },
        statusTag = statusTag,
    )
}

private fun unwrapMermaidNodeShape(shapeSpec: String): String? {
    val doublePairs = listOf(
        "[[" to "]]",
        "[(" to ")]",
        "([" to "])",
        "((" to "))",
        "{{" to "}}",
        "[/" to "/]",
        "[\\" to "\\]",
    )
    for ((open, close) in doublePairs) {
        if (shapeSpec.startsWith(open) && shapeSpec.endsWith(close) && shapeSpec.length >= open.length + close.length) {
            return shapeSpec.substring(open.length, shapeSpec.length - close.length)
        }
    }
    val singlePairs = listOf(
        '[' to ']',
        '(' to ')',
        '{' to '}',
        '>' to ']',
    )
    for ((open, close) in singlePairs) {
        if (shapeSpec.first() == open && shapeSpec.last() == close && shapeSpec.length >= 2) {
            return shapeSpec.substring(1, shapeSpec.length - 1)
        }
    }
    return null
}

private fun unquoteMermaidText(raw: String): String {
    val t = raw.trim()
    return if (t.length >= 2 && ((t.startsWith("\"") && t.endsWith("\"")) || (t.startsWith("'") && t.endsWith("'")))) {
        t.substring(1, t.length - 1)
    } else {
        t
    }
}

private fun sanitizeMermaidText(raw: String): String {
    val withoutBr = BR_TAG_REGEX.replace(raw, " ")
    val withoutHtml = HTML_TAG_OR_SCRIPT.replace(withoutBr, "")
    val withoutEvents = EVENT_ATTR.replace(withoutHtml, "")
    return withoutEvents
        .replace(Regex("[\\p{Cntrl}&&[^\t ]]"), " ")
        .replace(Regex("\\s+"), " ")
        .trim()
        .take(RichProposalCaps.MAX_DIAGRAM_LABEL_CHARS)
}
