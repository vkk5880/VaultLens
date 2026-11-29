package com.vaultlens.core.ui.artifact

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.rememberTransformableState
import androidx.compose.foundation.gestures.transformable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.DiagramKind
import com.vaultlens.core.contracts.RichProposalCaps
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.TrustColors
import com.vaultlens.core.ui.theme.VaultIcons
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

private const val MIN_DIAGRAM_ZOOM = 0.6f
private const val MAX_DIAGRAM_ZOOM = 2.5f
private const val ZOOM_STEP = 0.25f

private val NODE_CARD_WIDTH = 132.dp
private val NODE_CARD_HEIGHT = 56.dp
private val DIAGRAM_H_GAP = 28.dp
private val DIAGRAM_V_GAP = 24.dp
private val DIAGRAM_PADDING = 12.dp
private val SEQUENCE_MSG_STEP = 42.dp

/**
 * Pure Jetpack Compose + Canvas bounded node-edge diagram card (`FLOWCHART`, `SEQUENCE`,
 * `HIERARCHY`, `COMPARISON`) with pinch-zoom, 2D pan, accessible toolbar controls, and
 * structured `Outline` fallback for cyclic, oversized, or TalkBack inspection.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ResponseDiagramCard(
    block: RichArtifactBlockUi.DiagramBlockUi,
    modifier: Modifier = Modifier,
    onOpenWorkspace: ((RichArtifactBlockUi.DiagramBlockUi) -> Unit)? = null,
    showProvenanceFooter: Boolean = true,
    isCompactPreview: Boolean = true,
    initialOutlineMode: Boolean? = null,
    showHeader: Boolean = true,
    embedded: Boolean = false,
) {
    val trust = LocalTrustColors.current
    val fontScale = LocalDensity.current.fontScale
    val layoutPlan = remember(block, fontScale) { buildDiagramLayoutPlan(block, fontScale) }
    var showOutline by remember(block.blockId, block.provenance.policyEpoch) {
        mutableStateOf(
            if (!layoutPlan.canRenderDiagram) {
                true
            } else {
                initialOutlineMode ?: block.defaultToOutline
            },
        )
    }
    var zoomScale by remember(block.blockId, block.provenance.policyEpoch) {
        mutableFloatStateOf(1f)
    }
    var panOffset by remember(block.blockId, block.provenance.policyEpoch) {
        mutableStateOf(Offset.Zero)
    }

    ArtifactCardContainer(
        testTag = "diagram_card_${block.blockId}",
        title = block.title,
        caption = block.caption,
        modifier = modifier,
        showHeader = showHeader,
        embedded = embedded,
    ) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            ArtifactBadgePill(
                text = formatDiagramKindLabel(block.diagramKind),
                fg = trust.primaryInk,
                bg = trust.surfaceContainer,
                border = trust.outlineSubtle,
            )
            ArtifactBadgePill(
                text = "${layoutPlan.nodes.size} nodes · ${layoutPlan.edges.size} edges",
                fg = trust.mutedMetadata,
                bg = trust.surfaceContainer,
                border = trust.outlineSubtle,
            )
        }

        if (!layoutPlan.canRenderDiagram && layoutPlan.fallbackReason != null) {
            Surface(
                shape = MaterialTheme.shapes.small,
                color = trust.deviceOnlyContainer,
                border = BorderStroke(1.dp, trust.deviceOnlyBorder),
                modifier = Modifier
                    .fillMaxWidth()
                    .testTag("diagram_fallback_banner_${block.blockId}"),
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
                        text = layoutPlan.fallbackReason,
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.deviceOnlyAmber,
                    )
                }
            }
        }

        SingleChoiceSegmentedButtonRow(modifier = Modifier.fillMaxWidth()) {
            SegmentedButton(
                selected = !showOutline,
                onClick = {
                    if (layoutPlan.canRenderDiagram) showOutline = false
                },
                enabled = layoutPlan.canRenderDiagram,
                shape = SegmentedButtonDefaults.itemShape(index = 0, count = 2),
                modifier = Modifier
                    .sizeIn(minHeight = 48.dp)
                    .testTag("diagram_mode_diagram_${block.blockId}"),
                label = { Text("Diagram") },
            )
            SegmentedButton(
                selected = showOutline,
                onClick = { showOutline = true },
                shape = SegmentedButtonDefaults.itemShape(index = 1, count = 2),
                modifier = Modifier
                    .sizeIn(minHeight = 48.dp)
                    .testTag("diagram_mode_outline_${block.blockId}"),
                label = { Text("Outline") },
            )
        }

        if (showOutline || !layoutPlan.canRenderDiagram) {
            DiagramOutlineView(
                blockId = block.blockId,
                plan = layoutPlan,
                trust = trust,
            )
        } else {
            DiagramZoomToolbar(
                blockId = block.blockId,
                zoomScale = zoomScale,
                onZoomOut = { zoomScale = (zoomScale - ZOOM_STEP).coerceIn(MIN_DIAGRAM_ZOOM, MAX_DIAGRAM_ZOOM) },
                onZoomIn = { zoomScale = (zoomScale + ZOOM_STEP).coerceIn(MIN_DIAGRAM_ZOOM, MAX_DIAGRAM_ZOOM) },
                onFit = {
                    zoomScale = 1f
                    panOffset = Offset.Zero
                },
                trust = trust,
            )

            DiagramInteractiveViewport(
                block = block,
                plan = layoutPlan,
                zoomScale = zoomScale,
                panOffset = panOffset,
                onTransform = { zoomChange, panChange, maxPanX, maxPanY ->
                    zoomScale = (zoomScale * zoomChange).coerceIn(MIN_DIAGRAM_ZOOM, MAX_DIAGRAM_ZOOM)
                    panOffset = Offset(
                        x = (panOffset.x + panChange.x).coerceIn(-maxPanX, maxPanX),
                        y = (panOffset.y + panChange.y).coerceIn(-maxPanY, maxPanY),
                    )
                },
                viewportHeight = if (isCompactPreview) 220.dp else 360.dp,
                trust = trust,
            )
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
private fun DiagramZoomToolbar(
    blockId: String,
    zoomScale: Float,
    onZoomOut: () -> Unit,
    onZoomIn: () -> Unit,
    onFit: () -> Unit,
    trust: TrustColors,
) {
    val zoomPercent = (zoomScale * 100f).roundToInt()
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        OutlinedButton(
            onClick = onZoomOut,
            enabled = zoomScale > MIN_DIAGRAM_ZOOM + 0.01f,
            modifier = Modifier
                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                .semantics { contentDescription = "Zoom out" }
                .testTag("diagram_zoom_out_$blockId"),
        ) {
            Text("-", style = MaterialTheme.typography.labelLarge)
        }
        Surface(
            shape = MaterialTheme.shapes.small,
            color = trust.surfaceContainer,
            border = BorderStroke(1.dp, trust.outlineSubtle),
            modifier = Modifier
                .sizeIn(minWidth = 64.dp, minHeight = 48.dp)
                .testTag("diagram_zoom_label_$blockId"),
        ) {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 10.dp)) {
                Text(
                    text = "$zoomPercent%",
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.primaryInk,
                )
            }
        }
        OutlinedButton(
            onClick = onZoomIn,
            enabled = zoomScale < MAX_DIAGRAM_ZOOM - 0.01f,
            modifier = Modifier
                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                .semantics { contentDescription = "Zoom in" }
                .testTag("diagram_zoom_in_$blockId"),
        ) {
            Text("+", style = MaterialTheme.typography.labelLarge)
        }
        TextButton(
            onClick = onFit,
            modifier = Modifier
                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                .testTag("diagram_zoom_fit_$blockId"),
        ) {
            Text("Fit")
        }
    }
}

@Composable
private fun DiagramInteractiveViewport(
    block: RichArtifactBlockUi.DiagramBlockUi,
    plan: DiagramLayoutPlan,
    zoomScale: Float,
    panOffset: Offset,
    onTransform: (zoomChange: Float, panChange: Offset, maxPanX: Float, maxPanY: Float) -> Unit,
    viewportHeight: Dp,
    trust: TrustColors,
) {
    val density = LocalDensity.current
    val accessibilitySummary = remember(block, plan) {
        buildDiagramAccessibilitySummary(block.title, block.diagramKind, plan)
    }

    BoxWithConstraints(
        modifier = Modifier
            .fillMaxWidth()
            .height(viewportHeight)
            .clip(MaterialTheme.shapes.small)
            .clipToBounds()
            .background(trust.surfaceContainer)
            .border(1.dp, trust.outlineSubtle, MaterialTheme.shapes.small),
    ) {
        val viewportWidthPx = with(density) { maxWidth.toPx() }
        val viewportHeightPx = with(density) { viewportHeight.toPx() }
        val canvasWidthPx = with(density) { plan.canvasWidth.toPx() }
        val canvasHeightPx = with(density) { plan.canvasHeight.toPx() }
        val baseMarginPx = with(density) { 120.dp.toPx() }
        val maxPanX = maxOf(
            baseMarginPx,
            (canvasWidthPx * zoomScale - viewportWidthPx).coerceAtLeast(0f) + baseMarginPx,
        )
        val maxPanY = maxOf(
            baseMarginPx,
            (canvasHeightPx * zoomScale - viewportHeightPx).coerceAtLeast(0f) + baseMarginPx,
        )
        val centeredOffsetX = ((viewportWidthPx - canvasWidthPx * zoomScale) / 2f).coerceAtLeast(0f)

        val currentMaxPanX by rememberUpdatedState(maxPanX)
        val currentMaxPanY by rememberUpdatedState(maxPanY)
        val currentOnTransform by rememberUpdatedState(onTransform)
        val transformState = rememberTransformableState { _, zoomChange, panChange, _ ->
            currentOnTransform(zoomChange, panChange, currentMaxPanX, currentMaxPanY)
        }

        Box(
            modifier = Modifier
                .fillMaxSize()
                .transformable(state = transformState),
        ) {
        Box(
            modifier = Modifier
                .size(width = plan.canvasWidth, height = plan.canvasHeight)
                .graphicsLayer {
                    scaleX = zoomScale
                    scaleY = zoomScale
                    translationX = centeredOffsetX + panOffset.x
                    translationY = panOffset.y
                    transformOrigin = TransformOrigin(0f, 0f)
                },
        ) {
            Canvas(
                modifier = Modifier
                    .fillMaxSize()
                    .testTag("diagram_canvas_${block.blockId}")
                    .semantics { contentDescription = accessibilitySummary },
            ) {
                val nodeW = with(density) { plan.nodeCardWidth.toPx() }
                val nodeH = with(density) { plan.nodeCardHeight.toPx() }
                val msgStepPx = with(density) { plan.sequenceMsgStep.toPx() }
                val padPx = with(density) { DIAGRAM_PADDING.toPx() }

                if (block.diagramKind == DiagramKind.SEQUENCE) {
                    val lifelineBottom = size.height - padPx
                    plan.positionedNodes.forEach { pNode ->
                        val centerX = with(density) { pNode.x.toPx() } + nodeW / 2f
                        val startY = with(density) { pNode.y.toPx() } + nodeH
                        drawLine(
                            color = trust.outlineStrong,
                            start = Offset(centerX, startY),
                            end = Offset(centerX, lifelineBottom),
                            strokeWidth = 1.5.dp.toPx(),
                            pathEffect = PathEffect.dashPathEffect(floatArrayOf(10f, 8f)),
                        )
                    }
                    plan.edges.forEachIndexed { idx, edge ->
                        val fromNode = plan.nodeById[edge.fromNodeId] ?: return@forEachIndexed
                        val toNode = plan.nodeById[edge.toNodeId] ?: return@forEachIndexed
                        val startX = with(density) { fromNode.x.toPx() } + nodeW / 2f
                        val endX = with(density) { toNode.x.toPx() } + nodeW / 2f
                        val y = with(density) { fromNode.y.toPx() } + nodeH + 24.dp.toPx() + idx * msgStepPx
                        drawConnectorWithArrow(
                            start = Offset(startX, y),
                            end = Offset(endX, y),
                            directed = edge.directed,
                            color = trust.onDeviceTeal,
                            strokeWidth = 1.6.dp.toPx(),
                        )
                    }
                } else {
                    plan.edges.forEach { edge ->
                        val fromNode = plan.nodeById[edge.fromNodeId] ?: return@forEach
                        val toNode = plan.nodeById[edge.toNodeId] ?: return@forEach
                        val fromX = with(density) { fromNode.x.toPx() } + nodeW / 2f
                        val fromY = with(density) { fromNode.y.toPx() } + nodeH
                        val toX = with(density) { toNode.x.toPx() } + nodeW / 2f
                        val toY = with(density) { toNode.y.toPx() }
                        val (start, end) = if (fromNode.y == toNode.y) {
                            val goRight = toNode.x >= fromNode.x
                            val sx = with(density) { fromNode.x.toPx() } + if (goRight) nodeW else 0f
                            val ex = with(density) { toNode.x.toPx() } + if (goRight) 0f else nodeW
                            val midY = with(density) { fromNode.y.toPx() } + nodeH / 2f
                            Offset(sx, midY) to Offset(ex, midY)
                        } else if (toNode.y > fromNode.y) {
                            Offset(fromX, fromY) to Offset(toX, toY)
                        } else {
                            Offset(fromX, with(density) { fromNode.y.toPx() }) to
                                Offset(toX, with(density) { toNode.y.toPx() } + nodeH)
                        }
                        drawConnectorWithArrow(
                            start = start,
                            end = end,
                            directed = edge.directed,
                            color = trust.approvedCloudSky,
                            strokeWidth = 1.6.dp.toPx(),
                        )
                    }
                }
            }

            plan.positionedNodes.forEach { pNode ->
                val borderColor = resolveNodeBorderColor(pNode.node.statusTag, trust)
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.surfaceContainerHigh,
                    border = BorderStroke(1.5.dp, borderColor),
                    modifier = Modifier
                        .offset {
                            IntOffset(
                                x = with(density) { pNode.x.roundToPx() },
                                y = with(density) { pNode.y.roundToPx() },
                            )
                        }
                        .width(plan.nodeCardWidth)
                        .heightIn(min = plan.nodeCardHeight)
                        .testTag("diagram_node_${block.blockId}_${pNode.node.nodeId}"),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = plan.nodeCardHeight)
                            .padding(horizontal = 8.dp, vertical = 6.dp),
                        verticalArrangement = Arrangement.Center,
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(
                            text = pNode.sanitizedLabel,
                            style = MaterialTheme.typography.bodyMedium,
                            color = trust.primaryInk,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
            }

            if (block.diagramKind == DiagramKind.SEQUENCE) {
                plan.edges.forEachIndexed { idx, edge ->
                    val label = edge.label?.takeIf { it.isNotBlank() } ?: return@forEachIndexed
                    val fromNode = plan.nodeById[edge.fromNodeId] ?: return@forEachIndexed
                    val toNode = plan.nodeById[edge.toNodeId] ?: return@forEachIndexed
                    val midX = (fromNode.x + toNode.x) / 2f + plan.nodeCardWidth / 2f - 48.dp
                    val y = fromNode.y + plan.nodeCardHeight + 4.dp + plan.sequenceMsgStep * idx
                    Surface(
                        shape = MaterialTheme.shapes.extraSmall,
                        color = trust.surfaceContainerHighest,
                        border = BorderStroke(1.dp, trust.outlineSubtle),
                        modifier = Modifier
                            .offset {
                                IntOffset(
                                    x = with(density) { midX.coerceAtLeast(4.dp).roundToPx() },
                                    y = with(density) { y.roundToPx() },
                                )
                            }
                            .width(96.dp),
                    ) {
                        Text(
                            text = sanitizeDiagramText(label),
                            style = MaterialTheme.typography.labelSmall,
                            color = trust.primaryInk,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp),
                        )
                    }
                }
            } else {
                plan.edges.forEachIndexed { idx, edge ->
                    val label = edge.label?.takeIf { it.isNotBlank() } ?: return@forEachIndexed
                    val fromNode = plan.nodeById[edge.fromNodeId] ?: return@forEachIndexed
                    val toNode = plan.nodeById[edge.toNodeId] ?: return@forEachIndexed
                    val midX = if (fromNode.y == toNode.y) {
                        val goRight = toNode.x >= fromNode.x
                        val sx = fromNode.x + if (goRight) plan.nodeCardWidth else 0.dp
                        val ex = toNode.x + if (goRight) 0.dp else plan.nodeCardWidth
                        (sx + ex) / 2f - 44.dp
                    } else {
                        (fromNode.x + toNode.x) / 2f + plan.nodeCardWidth / 2f - 44.dp
                    }
                    val midY = if (fromNode.y == toNode.y) {
                        fromNode.y + plan.nodeCardHeight / 2f - 10.dp
                    } else if (toNode.y > fromNode.y) {
                        (fromNode.y + plan.nodeCardHeight + toNode.y) / 2f - 10.dp
                    } else {
                        (fromNode.y + toNode.y + plan.nodeCardHeight) / 2f - 10.dp
                    }
                    Surface(
                        shape = MaterialTheme.shapes.extraSmall,
                        color = trust.surfaceContainerHighest,
                        border = BorderStroke(1.dp, trust.outlineSubtle),
                        modifier = Modifier
                            .offset {
                                IntOffset(
                                    x = with(density) { midX.coerceAtLeast(4.dp).roundToPx() },
                                    y = with(density) { midY.coerceAtLeast(4.dp).roundToPx() },
                                )
                            }
                            .width(88.dp)
                            .testTag("diagram_edge_label_${block.blockId}_$idx"),
                    ) {
                        Text(
                            text = sanitizeDiagramText(label),
                            style = MaterialTheme.typography.labelSmall,
                            color = trust.primaryInk,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.padding(horizontal = 4.dp, vertical = 2.dp),
                        )
                    }
                }
            }
        }
        }
    }
}

@Composable
private fun DiagramOutlineView(
    blockId: String,
    plan: DiagramLayoutPlan,
    trust: TrustColors,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("diagram_outline_list_$blockId"),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Text(
            text = "Nodes (${plan.nodes.size})",
            style = MaterialTheme.typography.labelLarge,
            color = trust.primaryInk,
        )
        plan.nodes.forEachIndexed { index, node ->
            val borderColor = resolveNodeBorderColor(node.statusTag, trust)
            Surface(
                shape = MaterialTheme.shapes.small,
                color = trust.surfaceContainer,
                border = BorderStroke(1.dp, borderColor),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = "${index + 1}. ${sanitizeDiagramText(node.label)}",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.primaryInk,
                        modifier = Modifier.weight(1f),
                    )
                    val tag = node.statusTag?.takeIf { it.isNotBlank() }
                    if (tag != null) {
                        ArtifactBadgePill(
                            text = sanitizeDiagramText(tag),
                            fg = trust.primaryInk,
                            bg = trust.surfaceContainerHighest,
                            border = borderColor,
                        )
                    }
                }
            }
        }

        if (plan.edges.isNotEmpty()) {
            Text(
                text = "Transitions (${plan.edges.size})",
                style = MaterialTheme.typography.labelLarge,
                color = trust.primaryInk,
                modifier = Modifier.padding(top = 4.dp),
            )
            plan.edges.forEachIndexed { index, edge ->
                val fromLabel = plan.labelById[edge.fromNodeId] ?: edge.fromNodeId
                val toLabel = plan.labelById[edge.toNodeId] ?: edge.toNodeId
                val connector = if (edge.directed) "->" else "<->"
                val suffix = edge.label?.takeIf { it.isNotBlank() }?.let { " (${sanitizeDiagramText(it)})" } ?: ""
                Surface(
                    shape = MaterialTheme.shapes.extraSmall,
                    color = trust.surfaceContainer,
                    border = BorderStroke(1.dp, trust.outlineSubtle),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = "${index + 1}. $fromLabel $connector $toLabel$suffix",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.primaryInk,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }
            }
        }
    }
}

private data class PositionedDiagramNode(
    val node: DiagramNodeUi,
    val sanitizedLabel: String,
    val x: Dp,
    val y: Dp,
)

private data class DiagramLayoutPlan(
    val nodes: List<DiagramNodeUi>,
    val edges: List<DiagramEdgeUi>,
    val positionedNodes: List<PositionedDiagramNode>,
    val nodeById: Map<String, PositionedDiagramNode>,
    val labelById: Map<String, String>,
    val canvasWidth: Dp,
    val canvasHeight: Dp,
    val canRenderDiagram: Boolean,
    val fallbackReason: String?,
    val nodeCardWidth: Dp = NODE_CARD_WIDTH,
    val nodeCardHeight: Dp = NODE_CARD_HEIGHT,
    val sequenceMsgStep: Dp = SEQUENCE_MSG_STEP,
)

private fun buildDiagramLayoutPlan(
    block: RichArtifactBlockUi.DiagramBlockUi,
    fontScale: Float = 1f,
): DiagramLayoutPlan {
    val boundedNodes = block.nodes.take(RichProposalCaps.MAX_DIAGRAM_NODES)
    val boundedEdges = block.edges.take(RichProposalCaps.MAX_DIAGRAM_EDGES)
    val labelById = boundedNodes.associate { it.nodeId to sanitizeDiagramText(it.label) }

    val exceedsCaps = block.nodes.size > RichProposalCaps.MAX_DIAGRAM_NODES ||
        block.edges.size > RichProposalCaps.MAX_DIAGRAM_EDGES
    val uniqueIds = boundedNodes.map { it.nodeId }.toSet()
    val hasDuplicateOrBlankIds = boundedNodes.isEmpty() ||
        uniqueIds.size != boundedNodes.size ||
        boundedNodes.any { it.nodeId.isBlank() }
    val hasDanglingEdge = boundedEdges.any { it.fromNodeId !in uniqueIds || it.toNodeId !in uniqueIds }
    val requiresDag = block.diagramKind == DiagramKind.FLOWCHART || block.diagramKind == DiagramKind.HIERARCHY
    val hasCycle = requiresDag && hasDirectedCycle(boundedNodes, boundedEdges)

    val fallbackReason = when {
        block.defaultToOutline -> block.fallbackNotice ?: "Structured outline active for this diagram."
        hasDuplicateOrBlankIds -> "Diagram has empty or duplicate nodes — displaying structured outline."
        exceedsCaps -> "Diagram exceeds bounded cap (${RichProposalCaps.MAX_DIAGRAM_NODES} nodes / ${RichProposalCaps.MAX_DIAGRAM_EDGES} edges) — displaying structured outline."
        hasDanglingEdge -> "Diagram references unknown node — displaying structured outline."
        hasCycle -> "Cyclic graph detected — displaying structured outline."
        else -> null
    }
    val canRenderDiagram = fallbackReason == null

    val layoutScale = if (fontScale > 1.15f) fontScale.coerceAtMost(2.5f) else 1f
    val nodeCardWidth = NODE_CARD_WIDTH * layoutScale
    val nodeCardHeight = NODE_CARD_HEIGHT * layoutScale
    val baseVGap = DIAGRAM_V_GAP * layoutScale
    val sequenceMsgStep = SEQUENCE_MSG_STEP * layoutScale
    val hasEdgeLabels = boundedEdges.any { !it.label.isNullOrBlank() }
    val effectiveVGap = if (hasEdgeLabels && block.diagramKind != DiagramKind.SEQUENCE) {
        34.dp * layoutScale
    } else {
        baseVGap
    }
    val rankedNodes = resolveDeterministicRanksAndLanes(block.diagramKind, boundedNodes, boundedEdges)
    val positioned = rankedNodes.map { (node, rank, lane) ->
        val x = DIAGRAM_PADDING + (nodeCardWidth + DIAGRAM_H_GAP) * lane
        val y = DIAGRAM_PADDING + (nodeCardHeight + effectiveVGap) * rank
        PositionedDiagramNode(
            node = node,
            sanitizedLabel = sanitizeDiagramText(node.label),
            x = x,
            y = y,
        )
    }

    val maxLane = (rankedNodes.maxOfOrNull { it.third } ?: 0) + 1
    val maxRank = (rankedNodes.maxOfOrNull { it.second } ?: 0) + 1
    val width = DIAGRAM_PADDING * 2 + nodeCardWidth * maxLane + DIAGRAM_H_GAP * (maxLane - 1).coerceAtLeast(0)
    val height = if (block.diagramKind == DiagramKind.SEQUENCE) {
        DIAGRAM_PADDING * 2 + nodeCardHeight + 32.dp + sequenceMsgStep * boundedEdges.size.coerceAtLeast(1)
    } else {
        DIAGRAM_PADDING * 2 + nodeCardHeight * maxRank + effectiveVGap * (maxRank - 1).coerceAtLeast(0)
    }

    return DiagramLayoutPlan(
        nodes = boundedNodes,
        edges = boundedEdges,
        positionedNodes = positioned,
        nodeById = positioned.associateBy { it.node.nodeId },
        labelById = labelById,
        canvasWidth = width.coerceAtLeast(280.dp),
        canvasHeight = height.coerceAtLeast(180.dp),
        canRenderDiagram = canRenderDiagram,
        fallbackReason = fallbackReason,
        nodeCardWidth = nodeCardWidth,
        nodeCardHeight = nodeCardHeight,
        sequenceMsgStep = sequenceMsgStep,
    )
}

private fun resolveDeterministicRanksAndLanes(
    kind: DiagramKind,
    nodes: List<DiagramNodeUi>,
    edges: List<DiagramEdgeUi>,
): List<Triple<DiagramNodeUi, Int, Int>> {
    if (nodes.isEmpty()) return emptyList()
    if (kind == DiagramKind.SEQUENCE) {
        return nodes.mapIndexed { idx, node -> Triple(node, 0, idx) }
    }
    if (kind == DiagramKind.COMPARISON) {
        return nodes.mapIndexed { idx, node ->
            val hasExplicit = nodes.any { it.rank != 0 || it.lane != 0 }
            if (hasExplicit) {
                Triple(node, node.rank.coerceAtLeast(0), node.lane.coerceAtLeast(0))
            } else {
                Triple(node, idx / 2, idx % 2)
            }
        }
    }

    val hasPrecomputed = nodes.any { it.rank != 0 || it.lane != 0 }
    if (hasPrecomputed) {
        return nodes.map { Triple(it, it.rank.coerceAtLeast(0), it.lane.coerceAtLeast(0)) }
    }

    val ranks = HashMap<String, Int>(nodes.size)
    nodes.forEach { ranks[it.nodeId] = 0 }
    repeat(nodes.size) {
        var changed = false
        for (edge in edges) {
            if (!edge.directed) continue
            val fromRank = ranks[edge.fromNodeId] ?: continue
            val toRank = ranks[edge.toNodeId] ?: continue
            if (fromRank + 1 > toRank) {
                ranks[edge.toNodeId] = fromRank + 1
                changed = true
            }
        }
        if (!changed) return@repeat
    }
    val laneCounters = HashMap<Int, Int>()
    return nodes.map { node ->
        val r = ranks[node.nodeId] ?: 0
        val lane = laneCounters.getOrDefault(r, 0)
        laneCounters[r] = lane + 1
        Triple(node, r, lane)
    }
}

private fun hasDirectedCycle(
    nodes: List<DiagramNodeUi>,
    edges: List<DiagramEdgeUi>,
): Boolean {
    val adj = HashMap<String, MutableList<String>>(nodes.size)
    nodes.forEach { adj[it.nodeId] = mutableListOf() }
    edges.forEach { edge ->
        if (edge.directed) adj[edge.fromNodeId]?.add(edge.toNodeId)
    }
    val visitState = HashMap<String, Int>(nodes.size) // 0 = unvisited, 1 = visiting, 2 = visited
    fun dfs(id: String): Boolean {
        visitState[id] = 1
        for (next in adj[id].orEmpty()) {
            val st = visitState[next] ?: 0
            if (st == 1) return true
            if (st == 0 && dfs(next)) return true
        }
        visitState[id] = 2
        return false
    }
    return nodes.any { (visitState[it.nodeId] ?: 0) == 0 && dfs(it.nodeId) }
}

private fun DrawScope.drawConnectorWithArrow(
    start: Offset,
    end: Offset,
    directed: Boolean,
    color: Color,
    strokeWidth: Float,
) {
    drawLine(
        color = color,
        start = start,
        end = end,
        strokeWidth = strokeWidth,
        cap = StrokeCap.Round,
    )
    if (!directed) return
    val angle = atan2((end.y - start.y).toDouble(), (end.x - start.x).toDouble())
    val arrowLen = 10.dp.toPx()
    val spread = Math.PI / 6.0
    val p1 = Offset(
        x = (end.x - arrowLen * cos(angle - spread)).toFloat(),
        y = (end.y - arrowLen * sin(angle - spread)).toFloat(),
    )
    val p2 = Offset(
        x = (end.x - arrowLen * cos(angle + spread)).toFloat(),
        y = (end.y - arrowLen * sin(angle + spread)).toFloat(),
    )
    val head = Path().apply {
        moveTo(end.x, end.y)
        lineTo(p1.x, p1.y)
        lineTo(p2.x, p2.y)
        close()
    }
    drawPath(path = head, color = color)
}

private fun resolveNodeBorderColor(statusTag: String?, trust: TrustColors): Color {
    val tag = statusTag?.trim()?.lowercase() ?: return trust.outlineStrong
    return when {
        tag in setOf("ok", "ready", "done", "approved", "verified", "on_device") -> trust.onDeviceBorder
        tag in setOf("warn", "warning", "pending", "review", "device_only") -> trust.deviceOnlyBorder
        tag in setOf("blocked", "denied", "error", "failed", "never") -> trust.blockedBorder
        tag in setOf("vault", "sealed", "encrypted") -> trust.vaultBorder
        tag in setOf("cloud", "in_cloud") -> trust.approvedCloudBorder
        else -> trust.outlineStrong
    }
}

private fun formatDiagramKindLabel(kind: DiagramKind): String = when (kind) {
    DiagramKind.FLOWCHART -> "Flowchart"
    DiagramKind.SEQUENCE -> "Sequence"
    DiagramKind.HIERARCHY -> "Hierarchy"
    DiagramKind.COMPARISON -> "Comparison"
}

private fun sanitizeDiagramText(raw: String): String = raw
    .replace(Regex("[\\p{Cntrl}&&[^\t ]]"), " ")
    .replace(Regex("\\s+"), " ")
    .trim()
    .take(RichProposalCaps.MAX_DIAGRAM_LABEL_CHARS)

private fun buildDiagramAccessibilitySummary(
    title: String,
    kind: DiagramKind,
    plan: DiagramLayoutPlan,
): String = buildString {
    append("$title (${formatDiagramKindLabel(kind)} diagram, ${plan.nodes.size} nodes, ${plan.edges.size} transitions). ")
    plan.edges.take(8).forEach { edge ->
        val from = plan.labelById[edge.fromNodeId] ?: edge.fromNodeId
        val to = plan.labelById[edge.toNodeId] ?: edge.toNodeId
        val arrow = if (edge.directed) "to" else "connected to"
        append("$from $arrow $to; ")
    }
}
