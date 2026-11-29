package com.vaultlens.core.ui.artifact

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.RichProposalCaps
import com.vaultlens.core.contracts.StorageTier
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.TrustColors
import com.vaultlens.core.ui.theme.VaultIcons

/**
 * Bounded KPI strip card rendering exact BigDecimal or labeled Illustrative metrics in a
 * font-scale-safe FlowRow grid with provenance and workspace expansion.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun KpiMetricStripCard(
    block: RichArtifactBlockUi.KpiMetricsBlockUi,
    modifier: Modifier = Modifier,
    onOpenWorkspace: ((RichArtifactBlockUi.KpiMetricsBlockUi) -> Unit)? = null,
    showProvenanceFooter: Boolean = true,
    showHeader: Boolean = true,
    embedded: Boolean = false,
) {
    val trust = LocalTrustColors.current
    val boundedTiles = block.tiles.take(RichProposalCaps.MAX_KPI_TILES)

    ArtifactCardContainer(
        testTag = "kpi_card_${block.blockId}",
        title = block.title,
        caption = block.caption,
        modifier = modifier,
        showHeader = showHeader,
        embedded = embedded,
    ) {
        if (boundedTiles.isEmpty()) {
            Text(
                text = "No KPI metrics available.",
                style = MaterialTheme.typography.bodyMedium,
                color = trust.mutedMetadata,
            )
        } else {
            FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                boundedTiles.forEach { tile ->
                    KpiTileSurface(tile = tile, trust = trust)
                }
            }
        }

        if (showProvenanceFooter) {
            ArtifactProvenanceFooter(
                blockId = block.blockId,
                provenance = block.provenance,
                onOpenWorkspace = onOpenWorkspace?.let { handler -> { handler(block) } },
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun KpiTileSurface(
    tile: KpiTileUi,
    trust: TrustColors,
) {
    Surface(
        shape = MaterialTheme.shapes.small,
        color = trust.surfaceContainer,
        border = BorderStroke(1.dp, trust.outlineSubtle),
        modifier = Modifier.widthIn(min = 136.dp, max = 320.dp),
    ) {
        Column(
            modifier = Modifier.padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = tile.label,
                style = MaterialTheme.typography.bodyMedium,
                color = trust.mutedMetadata,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                val isLargeFontScale = LocalDensity.current.fontScale >= 1.5f
                Text(
                    text = tile.formattedValue,
                    style = MaterialTheme.typography.titleLarge.copy(
                        fontFamily = FontFamily.Monospace,
                        fontSize = 20.sp,
                        lineHeight = 26.sp,
                        fontFeatureSettings = "tnum",
                    ),
                    color = trust.primaryInk,
                    maxLines = if (isLargeFontScale) 2 else 1,
                    overflow = TextOverflow.Ellipsis,
                )
                val unit = tile.unitOrCurrency?.takeIf { it.isNotBlank() }
                if (unit != null) {
                    Text(
                        text = unit,
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                        modifier = Modifier
                            .align(Alignment.Bottom)
                            .padding(bottom = 2.dp),
                    )
                }
            }
            val delta = tile.deltaLabel?.takeIf { it.isNotBlank() }
            val coverage = tile.coverageBadge?.takeIf { it.isNotBlank() }
            if (delta != null || coverage != null) {
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (delta != null) {
                        val deltaColor = when {
                            delta.startsWith("+") -> trust.onDeviceTeal
                            delta.startsWith("-") -> trust.blockedCrimson
                            else -> trust.mutedMetadata
                        }
                        Text(
                            text = delta,
                            style = MaterialTheme.typography.labelMedium,
                            color = deltaColor,
                        )
                    }
                    if (coverage != null) {
                        ArtifactBadgePill(
                            text = coverage,
                            fg = trust.mutedMetadata,
                            bg = trust.surfaceContainerHighest,
                            border = trust.outlineSubtle,
                        )
                    }
                }
            }
        }
    }
}

/**
 * Structured two-column (or stacked on narrow/high-font-scale viewports) comparison callout card.
 */
@Composable
fun ComparisonCalloutCard(
    block: RichArtifactBlockUi.ComparisonCalloutBlockUi,
    modifier: Modifier = Modifier,
    onOpenWorkspace: ((RichArtifactBlockUi.ComparisonCalloutBlockUi) -> Unit)? = null,
    showProvenanceFooter: Boolean = true,
    showHeader: Boolean = true,
    embedded: Boolean = false,
) {
    val trust = LocalTrustColors.current
    val density = LocalDensity.current
    val boundedRows = block.rows.take(RichProposalCaps.MAX_COMPARISON_ROWS)

    ArtifactCardContainer(
        testTag = "comparison_card_${block.blockId}",
        title = block.title,
        caption = block.caption,
        modifier = modifier,
        showHeader = showHeader,
        embedded = embedded,
    ) {
        if (boundedRows.isEmpty()) {
            Text(
                text = "No comparison rows available.",
                style = MaterialTheme.typography.bodyMedium,
                color = trust.mutedMetadata,
            )
        } else {
            BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
                val useStacked = maxWidth < 420.dp || density.fontScale >= 1.5f
                if (useStacked) {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        boundedRows.forEach { row ->
                            Surface(
                                shape = MaterialTheme.shapes.small,
                                color = trust.surfaceContainer,
                                border = BorderStroke(1.dp, trust.outlineSubtle),
                                modifier = Modifier.fillMaxWidth(),
                            ) {
                                Column(
                                    modifier = Modifier.padding(10.dp),
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Text(
                                        text = row.criterion,
                                        style = MaterialTheme.typography.labelLarge,
                                        color = trust.primaryInk,
                                    )
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = block.leftHeader,
                                            style = MaterialTheme.typography.labelMedium,
                                            color = trust.mutedMetadata,
                                            modifier = Modifier.weight(1f),
                                        )
                                        Text(
                                            text = row.leftValue,
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = trust.primaryInk,
                                            textAlign = TextAlign.End,
                                            modifier = Modifier.weight(1f),
                                        )
                                    }
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Text(
                                            text = block.rightHeader,
                                            style = MaterialTheme.typography.labelMedium,
                                            color = trust.mutedMetadata,
                                            modifier = Modifier.weight(1f),
                                        )
                                        Text(
                                            text = row.rightValue,
                                            style = MaterialTheme.typography.bodyMedium,
                                            color = trust.onDeviceTeal,
                                            textAlign = TextAlign.End,
                                            modifier = Modifier.weight(1f),
                                        )
                                    }
                                }
                            }
                        }
                    }
                } else {
                    Surface(
                        shape = MaterialTheme.shapes.small,
                        color = trust.surfaceContainer,
                        border = BorderStroke(1.dp, trust.outlineSubtle),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(trust.surfaceContainerHighest)
                                    .padding(horizontal = 12.dp, vertical = 8.dp),
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                Text(
                                    text = "Criterion",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = trust.mutedMetadata,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = block.leftHeader,
                                    style = MaterialTheme.typography.labelLarge,
                                    color = trust.primaryInk,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = block.rightHeader,
                                    style = MaterialTheme.typography.labelLarge,
                                    color = trust.primaryInk,
                                    modifier = Modifier.weight(1f),
                                )
                            }
                            boundedRows.forEachIndexed { index, row ->
                                if (index > 0) {
                                    HorizontalDivider(color = trust.outlineSubtle)
                                }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 12.dp, vertical = 10.dp),
                                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                                ) {
                                    Text(
                                        text = row.criterion,
                                        style = MaterialTheme.typography.labelLarge,
                                        color = trust.primaryInk,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Text(
                                        text = row.leftValue,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = trust.primaryInk,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Text(
                                        text = row.rightValue,
                                        style = MaterialTheme.typography.bodyMedium,
                                        color = trust.primaryInk,
                                        modifier = Modifier.weight(1f),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }

        if (showProvenanceFooter) {
            ArtifactProvenanceFooter(
                blockId = block.blockId,
                provenance = block.provenance,
                onOpenWorkspace = onOpenWorkspace?.let { handler -> { handler(block) } },
            )
        }
    }
}

/**
 * Authorized source preview card showing sanitized excerpt, validated UTF-16 highlight span,
 * 1-based page badge, policy badge, revision metadata, and host-routed inspection actions.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SourcePreviewCard(
    block: RichArtifactBlockUi.SourcePreviewBlockUi,
    modifier: Modifier = Modifier,
    isStaleOrRestricted: Boolean = false,
    unavailableReason: String? = null,
    onInspectSource: ((String) -> Unit)? = null,
    onOpenNote: ((String) -> Unit)? = null,
    onOpenWorkspace: ((RichArtifactBlockUi.SourcePreviewBlockUi) -> Unit)? = null,
    showProvenanceFooter: Boolean = true,
    showHeader: Boolean = true,
    embedded: Boolean = false,
) {
    val trust = LocalTrustColors.current
    val policyStyle = resolvePolicyBadgeStyle(block.egressPolicyLabel, block.provenance.storageTier, trust)

    ArtifactCardContainer(
        testTag = "source_preview_card_${block.blockId}",
        title = block.title,
        caption = block.caption,
        modifier = modifier,
        showHeader = showHeader,
        embedded = embedded,
    ) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = block.sourceTitle,
                style = MaterialTheme.typography.labelLarge,
                color = trust.primaryInk,
                modifier = Modifier.align(Alignment.CenterVertically),
            )
            ArtifactBadgePill(
                text = policyStyle.label,
                fg = policyStyle.fg,
                bg = policyStyle.bg,
                border = policyStyle.border,
            )
            ArtifactBadgePill(
                text = "${block.sourceKind} · rev ${block.revision}",
                fg = trust.mutedMetadata,
                bg = trust.surfaceContainer,
                border = trust.outlineSubtle,
            )
            if (block.page != null && block.page > 0) {
                val pageText = if (block.totalPages != null && block.totalPages > 0) {
                    "Page ${block.page} of ${block.totalPages}"
                } else {
                    "Page ${block.page}"
                }
                ArtifactBadgePill(
                    text = pageText,
                    fg = trust.primaryInk,
                    bg = trust.surfaceContainer,
                    border = trust.outlineSubtle,
                    modifier = Modifier.testTag("source_preview_page_${block.blockId}"),
                )
            }
        }

        if (block.isPartialImport) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = trust.deviceOnlyContainer,
                border = BorderStroke(1.dp, trust.deviceOnlyBorder),
                modifier = Modifier.fillMaxWidth(),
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

        if (isStaleOrRestricted) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = trust.blockedContainer,
                border = BorderStroke(1.dp, trust.blockedBorder),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("source_preview_unavailable_banner_${block.blockId}"),
            ) {
                Row(
                    modifier = Modifier.padding(10.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = VaultIcons.Warning,
                        contentDescription = null,
                        tint = trust.blockedCrimson,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = unavailableReason
                            ?: "Unavailable — record changed, removed, or restricted under current policy.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.blockedCrimson,
                    )
                }
            }
        } else {
            val validSpan = block.highlightOffsets?.takeIf { it.isValidFor(block.excerpt) }
            Surface(
                shape = MaterialTheme.shapes.small,
                color = trust.surfaceContainer,
                border = BorderStroke(1.dp, if (validSpan != null) trust.onDeviceBorder else trust.outlineSubtle),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(modifier = Modifier.height(IntrinsicSize.Min)) {
                    if (validSpan != null) {
                        Box(
                            modifier = Modifier
                                .width(3.dp)
                                .fillMaxHeight()
                                .background(trust.onDeviceTeal),
                        )
                    }
                    val excerptText = if (validSpan != null) {
                        val start = validSpan.start.toInt()
                        val end = validSpan.end.toInt()
                        buildAnnotatedString {
                            append(block.excerpt.substring(0, start))
                            withStyle(
                                SpanStyle(
                                    background = trust.onDeviceContainer,
                                    color = trust.primaryInk,
                                    fontWeight = FontWeight.SemiBold,
                                ),
                            ) {
                                append(block.excerpt.substring(start, end))
                            }
                            append(block.excerpt.substring(end))
                        }
                    } else {
                        buildAnnotatedString { append(block.excerpt) }
                    }
                    Text(
                        text = excerptText,
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.primaryInk,
                        modifier = Modifier.padding(12.dp),
                    )
                }
            }
        }

        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            OutlinedButton(
                onClick = { onInspectSource?.invoke(block.sourceId) },
                enabled = !isStaleOrRestricted && onInspectSource != null,
                modifier = Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .testTag("source_preview_inspect_btn_${block.blockId}"),
            ) {
                Icon(
                    imageVector = if (block.sourceKind.equals("NOTE", ignoreCase = true)) {
                        VaultIcons.Note
                    } else {
                        VaultIcons.Document
                    },
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    text = if (isStaleOrRestricted) "Unavailable" else "Inspect Source",
                    modifier = Modifier.padding(start = 6.dp),
                )
            }

            if (block.isEditableNote && !isStaleOrRestricted && onOpenNote != null) {
                OutlinedButton(
                    onClick = { onOpenNote(block.sourceId) },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("source_preview_open_note_btn_${block.blockId}"),
                ) {
                    Icon(
                        imageVector = VaultIcons.Edit,
                        contentDescription = null,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = "Open Note",
                        modifier = Modifier.padding(start = 6.dp),
                    )
                }
            }
        }

        if (showProvenanceFooter) {
            ArtifactProvenanceFooter(
                blockId = block.blockId,
                provenance = block.provenance,
                onOpenWorkspace = if (!isStaleOrRestricted) {
                    onOpenWorkspace?.let { handler -> { handler(block) } }
                } else {
                    null
                },
            )
        }
    }
}

@Composable
internal fun ArtifactCardContainer(
    testTag: String,
    title: String,
    caption: String?,
    modifier: Modifier = Modifier,
    showHeader: Boolean = true,
    embedded: Boolean = false,
    content: @Composable () -> Unit,
) {
    val trust = LocalTrustColors.current
    val body: @Composable () -> Unit = {
        if (showHeader) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                    text = title,
                    style = MaterialTheme.typography.titleMedium,
                    color = trust.primaryInk,
                )
                if (!caption.isNullOrBlank()) {
                    Text(
                        text = caption,
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.mutedMetadata,
                    )
                }
            }
        }
        content()
    }
    if (embedded) {
        Column(
            modifier = modifier
                .fillMaxWidth()
                .testTag(testTag),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            body()
        }
    } else {
        Card(
            modifier = modifier
                .fillMaxWidth()
                .testTag(testTag),
            shape = MaterialTheme.shapes.medium,
            border = BorderStroke(1.dp, trust.outlineSubtle),
            colors = CardDefaults.cardColors(containerColor = trust.surfaceContainerHigh),
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                body()
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ArtifactProvenanceFooter(
    blockId: String,
    provenance: ArtifactProvenanceFooterUi,
    onOpenWorkspace: (() -> Unit)? = null,
) {
    val trust = LocalTrustColors.current
    val (sourceFg, sourceBg, sourceBorder) = when (provenance.observedSource) {
        ObservedInferenceSource.ON_DEVICE -> Triple(trust.onDeviceTeal, trust.onDeviceContainer, trust.onDeviceBorder)
        ObservedInferenceSource.IN_CLOUD -> Triple(trust.approvedCloudSky, trust.approvedCloudContainer, trust.approvedCloudBorder)
        ObservedInferenceSource.UNKNOWN -> Triple(trust.blockedCrimson, trust.blockedContainer, trust.blockedBorder)
    }
    val isExact = provenance.groundingKind == ArtifactGroundingKind.EXACT_BIG_DECIMAL
    val (groundingFg, groundingBg, groundingBorder) = if (isExact) {
        Triple(trust.onDeviceTeal, trust.onDeviceContainer, trust.onDeviceBorder)
    } else {
        Triple(trust.deviceOnlyAmber, trust.deviceOnlyContainer, trust.deviceOnlyBorder)
    }

    HorizontalDivider(color = trust.outlineSubtle)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            ArtifactBadgePill(
                text = provenance.observedSource.displayLabel(),
                fg = sourceFg,
                bg = sourceBg,
                border = sourceBorder,
            )
            ArtifactBadgePill(
                text = provenance.groundingBadgeLabel,
                fg = groundingFg,
                bg = groundingBg,
                border = groundingBorder,
            )
            if (provenance.storageTier == StorageTier.VAULT) {
                ArtifactBadgePill(
                    text = "VAULT",
                    fg = trust.vaultIndigo,
                    bg = trust.vaultContainer,
                    border = trust.vaultBorder,
                )
            }
        }

        val lineageParts = listOfNotNull(
            provenance.sourceLineageSummary?.takeIf { it.isNotBlank() },
            provenance.truncationNotice?.takeIf { provenance.isTruncated && it.isNotBlank() },
        )
        if (lineageParts.isNotEmpty()) {
            Text(
                text = lineageParts.joinToString(" · "),
                style = MaterialTheme.typography.labelMedium,
                color = trust.mutedMetadata,
            )
        }

        if (onOpenWorkspace != null) {
            FilledTonalButton(
                onClick = onOpenWorkspace,
                modifier = Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .testTag("artifact_open_workspace_$blockId"),
            ) {
                Icon(
                    imageVector = VaultIcons.Sparkle,
                    contentDescription = null,
                    modifier = Modifier.size(18.dp),
                )
                Text(
                    text = "Open Workspace",
                    modifier = Modifier.padding(start = 6.dp),
                )
            }
        }
    }
}

@Composable
internal fun ArtifactBadgePill(
    text: String,
    fg: Color,
    bg: Color,
    border: Color,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = MaterialTheme.shapes.extraSmall,
        color = bg,
        border = BorderStroke(1.dp, border),
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.labelMedium,
            color = fg,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
        )
    }
}

private data class PolicyBadgeStyle(
    val label: String,
    val fg: Color,
    val bg: Color,
    val border: Color,
)

private fun resolvePolicyBadgeStyle(
    rawLabel: String,
    tier: StorageTier,
    trust: TrustColors,
): PolicyBadgeStyle {
    val normalized = rawLabel.trim()
    return when {
        normalized.equals("NEVER", ignoreCase = true) ||
            normalized.equals("Never Egress", ignoreCase = true) -> PolicyBadgeStyle(
            label = "Never Egress",
            fg = trust.blockedCrimson,
            bg = trust.blockedContainer,
            border = trust.blockedBorder,
        )
        tier == StorageTier.VAULT || normalized.equals("VAULT", ignoreCase = true) -> PolicyBadgeStyle(
            label = "VAULT",
            fg = trust.vaultIndigo,
            bg = trust.vaultContainer,
            border = trust.vaultBorder,
        )
        else -> PolicyBadgeStyle(
            label = if (normalized.isNotBlank()) normalized else "NORMAL",
            fg = trust.approvedCloudSky,
            bg = trust.approvedCloudContainer,
            border = trust.approvedCloudBorder,
        )
    }
}
