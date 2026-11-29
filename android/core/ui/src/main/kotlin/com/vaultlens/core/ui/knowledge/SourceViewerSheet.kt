package com.vaultlens.core.ui.knowledge

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.chat.SafeMarkdownBlock
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons

/**
 * Inspectable document/note/dataset sheet with policy badges, validated UTF-16 span highlighting,
 * 1-based PDF page stepper/coverage notice, stale-source fallback, Edit Note, Ask AI, and Move-to-Vault controls.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SourceViewerSheet(
    source: KnowledgeSourceUi,
    isVaultUnlocked: Boolean,
    onDismiss: () -> Unit,
    onMoveToVault: () -> Unit,
    onDelete: () -> Unit,
    modifier: Modifier = Modifier,
    onPageChange: ((Int) -> Unit)? = null,
    showCloseAction: Boolean = true,
    onEditNote: ((String) -> Unit)? = null,
    onAskAboutSource: ((KnowledgeSourceUi) -> Unit)? = null,
    onInternalCitationClick: (String) -> Unit = {},
    onExternalLinkConfirmed: ((String) -> Unit)? = null,
    onCopyCodeBlock: ((String) -> Unit)? = null,
) {
    val trust = LocalTrustColors.current
    val clipboardManager = LocalClipboardManager.current
    val uriHandler = LocalUriHandler.current
    val isSealed = source.isVault && !isVaultUnlocked

    val policyFg = when {
        source.sensitivity == "NEVER" -> trust.blockedCrimson
        source.isVault -> trust.vaultIndigo
        else -> trust.approvedCloudSky
    }
    val policyBg = when {
        source.sensitivity == "NEVER" -> trust.blockedContainer
        source.isVault -> trust.vaultContainer
        else -> trust.approvedCloudContainer
    }
    val policyBorder = when {
        source.sensitivity == "NEVER" -> trust.blockedBorder
        source.isVault -> trust.vaultBorder
        else -> trust.approvedCloudBorder
    }
    val policyLabel = when {
        source.sensitivity == "NEVER" -> "Never Egress"
        source.isVault -> "VAULT"
        else -> "NORMAL"
    }
    val policyPostureSummary = when {
        source.sensitivity == "NEVER" -> "Local Only · Never sent to cloud"
        source.isVault -> "Encrypted Vault · On-device RAM only"
        else -> "Hybrid Cloud AI eligible"
    }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .verticalScroll(rememberScrollState())
            .padding(12.dp)
            .testTag("source_viewer_sheet"),
        shape = MaterialTheme.shapes.medium,
        border = BorderStroke(1.dp, trust.outlineSubtle),
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainerHigh),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Column(
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = if (isSealed) "Sealed Vault Source" else source.title,
                        style = MaterialTheme.typography.headlineSmall,
                        color = trust.primaryInk,
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(4.dp),
                    ) {
                        Surface(
                            shape = MaterialTheme.shapes.extraSmall,
                            color = policyBg,
                            border = BorderStroke(1.dp, policyBorder),
                        ) {
                            Text(
                                text = policyLabel,
                                style = MaterialTheme.typography.labelMedium,
                                color = policyFg,
                                modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                            )
                        }
                        if (!isSealed) {
                            Text(
                                text = policyPostureSummary,
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.mutedMetadata,
                                modifier = Modifier.align(Alignment.CenterVertically),
                            )
                        }
                    }
                }
                if (showCloseAction) {
                    TextButton(
                        onClick = onDismiss,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("source_viewer_close_btn"),
                    ) {
                        Icon(
                            imageVector = VaultIcons.Close,
                            contentDescription = null,
                            modifier = Modifier.size(18.dp),
                        )
                        Text("Close", modifier = Modifier.padding(start = 4.dp))
                    }
                }
            }

            if (isSealed) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.vaultContainer,
                    border = BorderStroke(1.dp, trust.vaultBorder),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = VaultIcons.VaultLocked,
                            contentDescription = null,
                            tint = trust.vaultIndigo,
                            modifier = Modifier.size(20.dp),
                        )
                        Text(
                            text = "Unlock the Vault to inspect sealed contents.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = trust.vaultIndigo,
                        )
                    }
                }
                return@Column
            }

            if (source.isUnavailableOrStale) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.blockedContainer,
                    border = BorderStroke(1.dp, trust.blockedBorder),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("source_viewer_unavailable_banner"),
                ) {
                    Row(
                        modifier = Modifier.padding(12.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = VaultIcons.Warning,
                            contentDescription = null,
                            tint = trust.blockedCrimson,
                            modifier = Modifier.size(20.dp),
                        )
                        Text(
                            text = "Source unavailable or superseded — the record changed since this reference was created.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = trust.blockedCrimson,
                        )
                    }
                }
            }

            if (source.totalPages != null && source.totalPages > 0) {
                val activePage = (source.currentPage ?: 1).coerceIn(1, source.totalPages)
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.surfaceContainer,
                    border = BorderStroke(1.dp, trust.outlineSubtle),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("source_viewer_page_indicator"),
                ) {
                    FlowRow(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = "Page $activePage of ${source.totalPages}",
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.primaryInk,
                            modifier = Modifier.align(Alignment.CenterVertically),
                        )
                        if (onPageChange != null && source.totalPages > 1) {
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                IconButton(
                                    onClick = { onPageChange(activePage - 1) },
                                    enabled = activePage > 1,
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                                ) {
                                    Icon(
                                        imageVector = VaultIcons.ChevronLeft,
                                        contentDescription = "Previous page",
                                    )
                                }
                                IconButton(
                                    onClick = { onPageChange(activePage + 1) },
                                    enabled = activePage < source.totalPages,
                                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                                ) {
                                    Icon(
                                        imageVector = VaultIcons.ChevronRight,
                                        contentDescription = "Next page",
                                    )
                                }
                            }
                        }
                    }
                }
            }

            if (source.partialIngestion) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.deviceOnlyContainer,
                    border = BorderStroke(1.dp, trust.deviceOnlyBorder),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("source_viewer_partial_banner"),
                ) {
                    Row(
                        modifier = Modifier.padding(10.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = VaultIcons.Info,
                            contentDescription = null,
                            tint = trust.deviceOnlyAmber,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            text = "Partial import: first 100 pages indexed",
                            style = MaterialTheme.typography.bodyMedium,
                            color = trust.deviceOnlyAmber,
                        )
                    }
                }
            }

            if (source.metadataRows.isNotEmpty()) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.surfaceContainer,
                    border = BorderStroke(1.dp, trust.outlineSubtle),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        source.metadataRows.forEach { (key, value) ->
                            FlowRow(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text(key, style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                                Text(value, style = MaterialTheme.typography.labelMedium, color = trust.primaryInk)
                            }
                        }
                    }
                }
            }

            val span = source.highlightedSpan
            if (span != null && span.isValidFor(source.rawContentPreview)) {
                val startIdx = span.start.toInt()
                val endIdx = span.end.toInt()
                val prefix = source.rawContentPreview.substring(0, startIdx)
                val matched = source.rawContentPreview.substring(startIdx, endIdx)
                val suffix = source.rawContentPreview.substring(endIdx)

                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.surfaceContainer,
                    border = BorderStroke(1.dp, trust.onDeviceBorder),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("source_viewer_highlighted_span"),
                ) {
                    Row(modifier = Modifier.height(IntrinsicSize.Min)) {
                        Box(
                            modifier = Modifier
                                .width(3.dp)
                                .fillMaxHeight()
                                .background(trust.onDeviceTeal),
                        )
                        Column(
                            modifier = Modifier.padding(12.dp),
                            verticalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = "Cited Evidence Span",
                                style = MaterialTheme.typography.labelMedium,
                                color = trust.onDeviceTeal,
                            )
                            Text(
                                text = buildAnnotatedString {
                                    append(prefix)
                                    withStyle(
                                        SpanStyle(
                                            background = trust.onDeviceContainer,
                                            color = trust.primaryInk,
                                            fontWeight = FontWeight.SemiBold,
                                        ),
                                    ) {
                                        append(matched)
                                    }
                                    append(suffix)
                                },
                                style = MaterialTheme.typography.bodyLarge,
                                color = trust.primaryInk,
                            )
                        }
                    }
                }
            } else {
                if (span != null) {
                    Surface(
                        shape = MaterialTheme.shapes.extraSmall,
                        color = trust.deviceOnlyContainer,
                        border = BorderStroke(1.dp, trust.deviceOnlyBorder),
                        modifier = Modifier.testTag("source_viewer_span_outdated_badge"),
                    ) {
                        Text(
                            text = "Span outdated",
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.deviceOnlyAmber,
                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                        )
                    }
                }

                SafeMarkdownBlock(
                    markdown = source.rawContentPreview,
                    isDeviceOnly = source.isVault || source.sensitivity == "NEVER",
                    onInternalCitationClick = onInternalCitationClick,
                    onExternalLinkConfirmed = { url ->
                        if (onExternalLinkConfirmed != null) {
                            onExternalLinkConfirmed(url)
                        } else {
                            runCatching { uriHandler.openUri(url) }
                        }
                    },
                    onCopyCodeBlock = { code ->
                        if (onCopyCodeBlock != null) {
                            onCopyCodeBlock(code)
                        } else {
                            clipboardManager.setText(AnnotatedString(code))
                        }
                    },
                )
            }

            val canAskAi = !source.sourceKind.equals("SECRET", ignoreCase = true) && onAskAboutSource != null
            val canEditNote = source.sourceKind.equals("NOTE", ignoreCase = true) && onEditNote != null

            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (canAskAi) {
                    Button(
                        onClick = { onAskAboutSource?.invoke(source) },
                        colors = ButtonDefaults.buttonColors(
                            containerColor = trust.onDeviceTeal,
                            contentColor = trust.canvasBackground,
                        ),
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("source_viewer_ask_ai_btn"),
                    ) {
                        Icon(
                            imageVector = VaultIcons.Sparkle,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Text("Ask AI", modifier = Modifier.padding(start = 6.dp))
                    }
                }
                if (canEditNote) {
                    OutlinedButton(
                        onClick = { onEditNote?.invoke(source.sourceId) },
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("source_viewer_edit_note_btn"),
                    ) {
                        Icon(
                            imageVector = VaultIcons.Edit,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Text("Edit Note", modifier = Modifier.padding(start = 6.dp))
                    }
                }
                if (source.canMoveToVault) {
                    OutlinedButton(
                        onClick = onMoveToVault,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("source_viewer_move_to_vault_btn"),
                    ) { Text("Move to Vault") }
                }
                if (source.canDelete) {
                    OutlinedButton(
                        onClick = onDelete,
                        colors = ButtonDefaults.outlinedButtonColors(contentColor = trust.blockedCrimson),
                        border = BorderStroke(1.dp, trust.blockedBorder),
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("source_viewer_delete_btn"),
                    ) { Text("Delete") }
                }
            }
        }
    }
}
