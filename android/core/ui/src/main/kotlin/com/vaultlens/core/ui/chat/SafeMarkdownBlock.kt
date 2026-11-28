package com.vaultlens.core.ui.chat

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors
import java.net.URLDecoder

private val HTML_TAG_OR_SCRIPT = Regex("""(?is)<(script|iframe|svg|object|embed|style|img|audio|video)\b[^>]*>(?:.*?</\1>)?|<[^>]+>""")
private val MD_IMAGE = Regex("""!\[([^\]]*)\]\(([^)]+)\)""")
private val MD_LINK = Regex("""\[([^\]]+)\]\(([^)\s]+)\)""")

data class SafeUiLink(
    val label: String,
    val href: String?,
    val isInternalSource: Boolean,
    val isClickable: Boolean,
)

private fun normalizeUiUrl(raw: String): String {
    var current = raw.trim()
    repeat(2) {
        current = runCatching {
            URLDecoder.decode(current.replace("+", "%2B"), "UTF-8")
        }.getOrDefault(current)
    }
    return buildString {
        for (ch in current) {
            if (ch.code > 0x20 && ch.code != 0x7F) append(ch)
        }
    }
}

fun parseSafeUiLinks(line: String, isDeviceOnly: Boolean): Pair<String, List<SafeUiLink>> {
    val links = mutableListOf<SafeUiLink>()
    var cleaned = HTML_TAG_OR_SCRIPT.replace(line, "")
    cleaned = MD_IMAGE.replace(cleaned) { m ->
        val alt = m.groupValues[1].ifBlank { "remote media" }
        "[Image blocked: $alt]"
    }
    cleaned = MD_LINK.replace(cleaned) { m ->
        val label = m.groupValues[1]
        val normalized = normalizeUiUrl(m.groupValues[2])
        val scheme = normalized.substringBefore(':', "").lowercase()
        when {
            scheme == "vaultlens-source" -> {
                links.add(SafeUiLink(label, normalized, isInternalSource = true, isClickable = true))
                label
            }
            scheme == "https" -> {
                links.add(SafeUiLink(label, normalized, isInternalSource = false, isClickable = !isDeviceOnly))
                if (isDeviceOnly) "$label [inert in Device Only]" else "$label ($normalized)"
            }
            else -> {
                links.add(SafeUiLink(label, null, isInternalSource = false, isClickable = false))
                "$label [blocked link]"
            }
        }
    }
    return cleaned to links
}

/**
 * Safe Compose Markdown renderer (zero WebView, zero HTML/script execution, zero remote images).
 * Enforces DeviceOnly inert external links and explicit host-confirmation dialogs online.
 */
@Composable
fun SafeMarkdownBlock(
    markdown: String,
    isDeviceOnly: Boolean,
    onInternalCitationClick: (String) -> Unit,
    onExternalLinkConfirmed: (String) -> Unit,
    onCopyCodeBlock: (String) -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    var pendingExternalUrl by remember { mutableStateOf<String?>(null) }

    pendingExternalUrl?.let { targetUrl ->
        AlertDialog(
            onDismissRequest = { pendingExternalUrl = null },
            title = { Text("Open external link?") },
            text = { Text("This will leave VaultLens and open:\n$targetUrl") },
            confirmButton = {
                TextButton(onClick = {
                    pendingExternalUrl = null
                    onExternalLinkConfirmed(targetUrl)
                }) { Text("Open") }
            },
            dismissButton = {
                TextButton(onClick = { pendingExternalUrl = null }) { Text("Cancel") }
            },
        )
    }

    val lines = remember(markdown) { markdown.lines() }
    Column(
        modifier = modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        var idx = 0
        while (idx < lines.size) {
            val line = lines[idx]
            if (line.trimStart().startsWith("```")) {
                val codeLines = mutableListOf<String>()
                idx++
                while (idx < lines.size && !lines[idx].trimStart().startsWith("```")) {
                    codeLines.add(lines[idx])
                    idx++
                }
                val codeBody = codeLines.joinToString("\n")
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(trust.surfaceContainer, MaterialTheme.shapes.small)
                        .border(1.dp, trust.mutedMetadata.copy(alpha = 0.25f), MaterialTheme.shapes.small)
                        .padding(10.dp),
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(
                            text = codeBody,
                            fontFamily = FontFamily.Monospace,
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.primaryInk,
                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                        )
                        TextButton(
                            onClick = { onCopyCodeBlock(codeBody) },
                            modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                        ) {
                            Text("Copy (OS clipboard notice)")
                        }
                    }
                }
                idx++
                continue
            }

            if (line.startsWith("#")) {
                val heading = line.trimStart('#').trim()
                val (cleanHeading, _) = parseSafeUiLinks(heading, isDeviceOnly)
                Text(
                    text = cleanHeading,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = trust.primaryInk,
                )
            } else if (line.trimStart().startsWith("|") && line.contains("|")) {
                val cells = line.trim().trim('|').split("|").map { it.trim() }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .background(trust.surfaceContainer.copy(alpha = 0.6f), MaterialTheme.shapes.extraSmall)
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    cells.forEach { cell ->
                        val (cleanCell, _) = parseSafeUiLinks(cell, isDeviceOnly)
                        Text(
                            text = cleanCell,
                            style = MaterialTheme.typography.bodyMedium,
                            color = trust.primaryInk,
                        )
                    }
                }
            } else {
                val (rendered, links) = parseSafeUiLinks(line, isDeviceOnly)
                Text(
                    text = rendered,
                    style = MaterialTheme.typography.bodyLarge,
                    color = trust.primaryInk,
                )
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
                                        Modifier.clickable {
                                            if (link.isInternalSource) {
                                                onInternalCitationClick(link.href)
                                            } else {
                                                pendingExternalUrl = link.href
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
            idx++
        }
    }
}
