package com.vaultlens.core.ui.analytics

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.CollectionInfo
import androidx.compose.ui.semantics.CollectionItemInfo
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collectionInfo
import androidx.compose.ui.semantics.collectionItemInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.contracts.RichProposalCaps
import com.vaultlens.core.contracts.TableColumnTypeHint
import com.vaultlens.core.ui.artifact.ArtifactGroundingKind
import com.vaultlens.core.ui.artifact.ArtifactProvenanceFooterUi
import com.vaultlens.core.ui.artifact.DataTableCellUi
import com.vaultlens.core.ui.artifact.DataTableColumnUi
import com.vaultlens.core.ui.artifact.DataTableRowUi
import com.vaultlens.core.ui.artifact.KpiTileUi
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import com.vaultlens.core.ui.artifact.displayLabel
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons
import com.vaultlens.core.ui.theme.VaultShapes
import java.math.BigDecimal
import java.util.Locale

typealias DataTableArtifactUi = RichArtifactBlockUi.DataTableBlockUi

@Immutable
enum class DataTablePresentationMode {
    INLINE_PREVIEW,
    WORKSPACE_FULL,
}

@Immutable
enum class TableSortDirection {
    NONE,
    ASCENDING,
    DESCENDING,
    ;

    fun next(): TableSortDirection = when (this) {
        NONE -> ASCENDING
        ASCENDING -> DESCENDING
        DESCENDING -> NONE
    }

    val stateLabel: String
        get() = when (this) {
            NONE -> "Unsorted"
            ASCENDING -> "Sorted ascending"
            DESCENDING -> "Sorted descending"
        }

    val glyph: String
        get() = when (this) {
            NONE -> "↕"
            ASCENDING -> "↑"
            DESCENDING -> "↓"
        }
}

@Immutable
data class TableSortState(
    val columnIndex: Int,
    val direction: TableSortDirection,
)

private val NUMERIC_HINTS = setOf(
    TableColumnTypeHint.MONEY,
    TableColumnTypeHint.DECIMAL,
    TableColumnTypeHint.INTEGER,
)

private val CURRENCY_PREFIX_CLEAN_REGEX = Regex("""^(?:[A-Za-z]{3}\s+|[\$€£¥₹]\s*)""")

internal fun columnTypeBadgeLabel(hint: TableColumnTypeHint): String = when (hint) {
    TableColumnTypeHint.MONEY -> "$ MONEY"
    TableColumnTypeHint.DECIMAL, TableColumnTypeHint.INTEGER -> "# NUMERIC"
    TableColumnTypeHint.DATE_ONLY -> "DATE"
    TableColumnTypeHint.BOOLEAN -> "BOOLEAN"
    TableColumnTypeHint.TEXT -> "Aa TEXT"
}

internal fun isRightAlignedColumn(hint: TableColumnTypeHint): Boolean = hint in NUMERIC_HINTS

private fun extractExactBigDecimal(cell: DataTableCellUi): BigDecimal? {
    cell.numericValue?.let { return it }
    val raw = cell.rawText?.trim()?.takeIf { it.isNotEmpty() } ?: return null
    val (parenNeg, unwrapped) = if (raw.length >= 3 && raw.startsWith("(") && raw.endsWith(")")) {
        true to raw.substring(1, raw.length - 1).trim()
    } else {
        false to raw
    }
    val leadingNeg = unwrapped.startsWith("-")
    val unsigned = unwrapped.removePrefix("-").removePrefix("+").trim()
        .replace(CURRENCY_PREFIX_CLEAN_REGEX, "")
        .replace(",", "")
        .trim()
    val parsed = runCatching { BigDecimal(unsigned) }.getOrNull() ?: return null
    val isNeg = parenNeg xor (leadingNeg || parsed.signum() < 0)
    return if (isNeg) parsed.abs().negate() else parsed.abs()
}

/**
 * Deterministic exact client-side sort over bounded result rows.
 * Uses [BigDecimal.compareTo] for numeric/currency columns, ISO `YYYY-MM-DD` ordering for dates,
 * and stable index tie-breaking, placing `null` cells consistently last in both directions.
 */
fun sortDataTableRows(
    rows: List<DataTableRowUi>,
    columns: List<DataTableColumnUi>,
    sortState: TableSortState?,
): List<DataTableRowUi> {
    if (sortState == null || sortState.direction == TableSortDirection.NONE) return rows
    val colIdx = sortState.columnIndex
    if (colIdx !in columns.indices) return rows
    val hint = columns[colIdx].typeHint
    val descending = sortState.direction == TableSortDirection.DESCENDING

    return rows.withIndex().sortedWith { leftIndexed, rightIndexed ->
        val leftRow = leftIndexed.value
        val rightRow = rightIndexed.value
        val leftCell = leftRow.cells.getOrNull(colIdx)
        val rightCell = rightRow.cells.getOrNull(colIdx)
        val leftNull = leftCell == null || leftCell.isNull || leftCell.rawText == null
        val rightNull = rightCell == null || rightCell.isNull || rightCell.rawText == null

        when {
            leftNull && rightNull -> {
                val rowCmp = leftRow.rowIndex.compareTo(rightRow.rowIndex)
                if (rowCmp != 0) rowCmp else leftIndexed.index.compareTo(rightIndexed.index)
            }
            leftNull -> 1 // null cells consistently sort last
            rightNull -> -1
            else -> {
                val nonNullLeft = checkNotNull(leftCell)
                val nonNullRight = checkNotNull(rightCell)
                val baseCmp = compareNonNullCells(nonNullLeft, nonNullRight, hint)
                val directed = if (descending) -baseCmp else baseCmp
                if (directed != 0) {
                    directed
                } else {
                    val rowCmp = leftRow.rowIndex.compareTo(rightRow.rowIndex)
                    if (rowCmp != 0) rowCmp else leftIndexed.index.compareTo(rightIndexed.index)
                }
            }
        }
    }.map { it.value }
}

private fun compareNonNullCells(
    left: DataTableCellUi,
    right: DataTableCellUi,
    hint: TableColumnTypeHint,
): Int = when (hint) {
    TableColumnTypeHint.MONEY,
    TableColumnTypeHint.DECIMAL,
    TableColumnTypeHint.INTEGER,
    -> {
        val leftDec = extractExactBigDecimal(left)
        val rightDec = extractExactBigDecimal(right)
        when {
            leftDec != null && rightDec != null -> leftDec.compareTo(rightDec)
            leftDec != null -> -1
            rightDec != null -> 1
            else -> (left.rawText ?: left.formattedText).compareTo(right.rawText ?: right.formattedText)
        }
    }
    TableColumnTypeHint.DATE_ONLY -> {
        val leftIso = (left.rawText ?: left.formattedText).trim()
        val rightIso = (right.rawText ?: right.formattedText).trim()
        leftIso.compareTo(rightIso)
    }
    TableColumnTypeHint.BOOLEAN -> {
        val leftBool = left.rawText?.trim()?.lowercase(Locale.ROOT)?.toBooleanStrictOrNull()
        val rightBool = right.rawText?.trim()?.lowercase(Locale.ROOT)?.toBooleanStrictOrNull()
        when {
            leftBool != null && rightBool != null -> leftBool.compareTo(rightBool)
            else -> (left.rawText ?: left.formattedText).compareTo(right.rawText ?: right.formattedText)
        }
    }
    TableColumnTypeHint.TEXT -> {
        val leftStr = left.formattedText.ifEmpty { left.rawText.orEmpty() }
        val rightStr = right.formattedText.ifEmpty { right.rawText.orEmpty() }
        val ci = leftStr.lowercase(Locale.ROOT).compareTo(rightStr.lowercase(Locale.ROOT))
        if (ci != 0) ci else leftStr.compareTo(rightStr)
    }
}

/**
 * Instant client-side view filter over bounded rows without mutating query totals.
 */
fun filterDataTableRows(
    rows: List<DataTableRowUi>,
    query: String,
): List<DataTableRowUi> {
    val needle = query.trim().lowercase(Locale.ROOT)
    if (needle.isEmpty()) return rows
    return rows.filter { row ->
        row.cells.any { cell ->
            if (cell.isNull || cell.rawText == null) {
                "null".contains(needle)
            } else {
                cell.formattedText.lowercase(Locale.ROOT).contains(needle) ||
                    cell.rawText.lowercase(Locale.ROOT).contains(needle)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ResponseDataTable(
    block: RichArtifactBlockUi.DataTableBlockUi,
    mode: DataTablePresentationMode = DataTablePresentationMode.WORKSPACE_FULL,
    summaryMetrics: List<KpiTileUi> = emptyList(),
    onOpenWorkspace: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    columnWidth: Dp = 124.dp,
    showHeader: Boolean = true,
    showProvenanceFooter: Boolean = true,
    embedded: Boolean = false,
) {
    val trust = LocalTrustColors.current
    // Strictly transient session view state (never rememberSaveable for Vault/private data hygiene)
    var sortState by remember(block.blockId, block.provenance.policyEpoch) {
        mutableStateOf<TableSortState?>(null)
    }
    var filterQuery by remember(block.blockId, block.provenance.policyEpoch) {
        mutableStateOf("")
    }
    var currentPage by remember(block.blockId, block.provenance.policyEpoch) {
        mutableIntStateOf(0)
    }
    val horizontalScrollState = rememberScrollState()

    val isInline = mode == DataTablePresentationMode.INLINE_PREVIEW
    val inlineCap = block.inlinePreviewRowCount.coerceIn(1, RichProposalCaps.MAX_INLINE_PREVIEW_ROWS)
    val pageCap = block.pageRowSize.coerceIn(1, RichProposalCaps.MAX_PAGE_ROWS)
    val reportedTotalRows = maxOf(block.totalRowCount, block.rows.size)

    val filteredRows = remember(block.rows, filterQuery, isInline) {
        if (isInline) block.rows else filterDataTableRows(block.rows, filterQuery)
    }
    val sortedRows = remember(filteredRows, block.columns, sortState) {
        sortDataTableRows(filteredRows, block.columns, sortState)
    }

    val totalPages = if (sortedRows.isEmpty()) 1 else ((sortedRows.size + pageCap - 1) / pageCap)
    val safePage = currentPage.coerceIn(0, totalPages - 1)
    val visibleRows = remember(sortedRows, isInline, inlineCap, pageCap, safePage) {
        if (isInline) {
            sortedRows.take(inlineCap)
        } else {
            val start = safePage * pageCap
            val end = minOf(start + pageCap, sortedRows.size)
            if (start < end) sortedRows.subList(start, end) else emptyList()
        }
    }

    val tableBody: @Composable ColumnScope.() -> Unit = {
        // Zone 1: Title, caption & unaltered summary metrics
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (showHeader) {
                Text(
                    text = block.title,
                    style = MaterialTheme.typography.titleMedium,
                    color = trust.primaryInk,
                )
                block.caption?.takeIf { it.isNotBlank() }?.let { cap ->
                    Text(
                        text = cap,
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.mutedMetadata,
                    )
                }
            }
            Text(
                text = "$reportedTotalRows rows · Nulls: ${block.nullCount} · Zeros: ${block.zeroCount}",
                style = MaterialTheme.typography.labelSmall,
                color = trust.mutedMetadata,
            )
        }

            if (summaryMetrics.isNotEmpty()) {
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    summaryMetrics.forEach { tile ->
                        MetricPill(
                            label = "${tile.label}: ${tile.formattedValue}",
                            textColor = trust.onDeviceTeal,
                            containerColor = trust.onDeviceContainer,
                            borderColor = trust.onDeviceBorder,
                        )
                    }
                }
            }

            // Honest View-Only Filter Bar (Workspace Mode)
            if (!isInline) {
                OutlinedTextField(
                    value = filterQuery,
                    onValueChange = { next ->
                        filterQuery = next
                        currentPage = 0
                    },
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 56.dp)
                        .testTag("response_table_filter_input_${block.blockId}"),
                    label = { Text("Filter table view") },
                    leadingIcon = {
                        Icon(
                            imageVector = VaultIcons.Search,
                            contentDescription = "Filter rows",
                            tint = trust.mutedMetadata,
                        )
                    },
                    trailingIcon = if (filterQuery.isNotEmpty()) {
                        {
                            IconButton(
                                onClick = {
                                    filterQuery = ""
                                    currentPage = 0
                                },
                                modifier = Modifier
                                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                    .testTag("response_table_filter_clear_${block.blockId}"),
                            ) {
                                Icon(
                                    imageVector = VaultIcons.Close,
                                    contentDescription = "Clear table filter",
                                    tint = trust.primaryInk,
                                )
                            }
                        }
                    } else {
                        null
                    },
                    singleLine = true,
                    shape = VaultShapes.small,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                )

                if (filterQuery.isNotBlank()) {
                    Surface(
                        modifier = Modifier
                            .fillMaxWidth()
                            .semantics { liveRegion = LiveRegionMode.Polite }
                            .testTag("response_table_filter_notice_${block.blockId}"),
                        shape = VaultShapes.extraSmall,
                        color = trust.deviceOnlyContainer,
                        border = BorderStroke(1.dp, trust.deviceOnlyBorder),
                    ) {
                        Text(
                            text = "View filter (${filteredRows.size} of ${block.rows.size} rows shown) — totals reflect full query",
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.deviceOnlyAmber,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        )
                    }
                }
            }

            // Polite announcement when sort state changes
            sortState?.takeIf { it.direction != TableSortDirection.NONE }?.let { activeSort ->
                val sortedColName = block.columns.getOrNull(activeSort.columnIndex)?.name.orEmpty()
                Text(
                    text = "Sorted by $sortedColName (${activeSort.direction.stateLabel.lowercase(Locale.ROOT)})",
                    style = MaterialTheme.typography.labelSmall,
                    color = trust.onDeviceTeal,
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                )
            }

            // Zone 2: Bounded 2-axis grid (sticky header + virtualized rows, adaptive column stretch on 700dp/1000dp)
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxWidth()
                    .then(if (!isInline) Modifier.weight(1f, fill = false) else Modifier)
                    .clip(VaultShapes.small)
                    .border(1.dp, trust.outlineSubtle, VaultShapes.small)
                    .clipToBounds(),
            ) {
                val effectiveColumnWidth = if (block.columns.isNotEmpty() && maxWidth > columnWidth * block.columns.size) {
                    (maxWidth / block.columns.size).coerceAtLeast(columnWidth)
                } else {
                    columnWidth
                }
                Column(modifier = Modifier.fillMaxWidth()) {
                // Sticky Accessible Header Row
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(trust.surfaceContainerHighest)
                        .horizontalScroll(horizontalScrollState),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    block.columns.forEachIndexed { colIdx, col ->
                        val activeDir = if (sortState?.columnIndex == colIdx) {
                            sortState?.direction ?: TableSortDirection.NONE
                        } else {
                            TableSortDirection.NONE
                        }
                        val badgeLabel = columnTypeBadgeLabel(col.typeHint)
                        val unitSuffix = col.unitOrCurrency?.let { " ($it)" }.orEmpty()
                        val headerDescription = "${col.name}, $badgeLabel$unitSuffix, ${activeDir.stateLabel}"

                        Column(
                            modifier = Modifier
                                .width(effectiveColumnWidth)
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .clickable(role = Role.Button) {
                                    val nextDir = activeDir.next()
                                    sortState = if (nextDir == TableSortDirection.NONE) {
                                        null
                                    } else {
                                        TableSortState(colIdx, nextDir)
                                    }
                                    currentPage = 0
                                }
                                .semantics {
                                    role = Role.Button
                                    stateDescription = activeDir.stateLabel
                                    contentDescription = headerDescription
                                    collectionItemInfo = CollectionItemInfo(
                                        rowIndex = 0,
                                        rowSpan = 1,
                                        columnIndex = colIdx,
                                        columnSpan = 1,
                                    )
                                }
                                .padding(horizontal = 10.dp, vertical = 8.dp)
                                .testTag("response_table_header_${block.blockId}_$colIdx"),
                            verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    text = col.name,
                                    style = MaterialTheme.typography.labelLarge,
                                    color = trust.primaryInk,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Text(
                                    text = activeDir.glyph,
                                    style = MaterialTheme.typography.labelMedium,
                                    color = if (activeDir == TableSortDirection.NONE) {
                                        trust.mutedMetadata
                                    } else {
                                        trust.onDeviceTeal
                                    },
                                    modifier = Modifier.padding(start = 4.dp),
                                )
                            }
                            Text(
                                text = badgeLabel,
                                style = MaterialTheme.typography.labelSmall,
                                color = trust.mutedMetadata,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }

                HorizontalDivider(thickness = 1.dp, color = trust.outlineSubtle)

                if (visibleRows.isEmpty()) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text(
                            text = if (filterQuery.isNotBlank()) {
                                "No rows match current view filter."
                            } else {
                                "No rows in table result."
                            },
                            style = MaterialTheme.typography.bodyMedium,
                            color = trust.mutedMetadata,
                        )
                        if (filterQuery.isNotBlank()) {
                            TextButton(
                                onClick = {
                                    filterQuery = ""
                                    currentPage = 0
                                },
                                modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                            ) {
                                Text("Clear filter")
                            }
                        }
                    }
                } else {
                    val bodyMaxHeight = if (isInline) 340.dp else 480.dp
                    val listState = remember(block.blockId, safePage, sortState, filterQuery) {
                        LazyListState()
                    }
                    LazyColumn(
                        state = listState,
                        modifier = Modifier
                            .fillMaxWidth()
                            .then(if (!isInline) Modifier.weight(1f, fill = false) else Modifier)
                            .heightIn(max = bodyMaxHeight)
                            .semantics {
                                collectionInfo = CollectionInfo(
                                    rowCount = visibleRows.size,
                                    columnCount = block.columns.size,
                                )
                            }
                            .testTag("response_table_body_${block.blockId}"),
                    ) {
                        itemsIndexed(
                            items = visibleRows,
                            key = { _, row -> row.rowIndex },
                        ) { visibleIdx, row ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(
                                        if (visibleIdx % 2 == 0) {
                                            trust.surfaceContainerHigh
                                        } else {
                                            trust.surfaceContainer
                                        },
                                    )
                                    .horizontalScroll(horizontalScrollState)
                                    .heightIn(min = 40.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                block.columns.forEachIndexed { colIdx, col ->
                                    val cell = row.cells.getOrNull(colIdx)
                                    val isCellNull = cell == null || cell.isNull || cell.rawText == null
                                    val rightAlign = isRightAlignedColumn(col.typeHint)

                                    Box(
                                        modifier = Modifier
                                            .width(effectiveColumnWidth)
                                            .padding(horizontal = 10.dp, vertical = 8.dp)
                                            .semantics {
                                                collectionItemInfo = CollectionItemInfo(
                                                    rowIndex = visibleIdx + 1,
                                                    rowSpan = 1,
                                                    columnIndex = colIdx,
                                                    columnSpan = 1,
                                                )
                                            },
                                        contentAlignment = if (rightAlign) {
                                            Alignment.CenterEnd
                                        } else {
                                            Alignment.CenterStart
                                        },
                                    ) {
                                        if (isCellNull) {
                                            NullValueChip(
                                                columnName = col.name,
                                                tag = "response_table_null_chip_${block.blockId}_${row.rowIndex}_$colIdx",
                                            )
                                        } else {
                                            val display = checkNotNull(cell).formattedText
                                            val isMono = rightAlign || col.typeHint == TableColumnTypeHint.DATE_ONLY
                                            Text(
                                                text = display,
                                                style = if (isMono) {
                                                    MaterialTheme.typography.labelMedium
                                                } else {
                                                    MaterialTheme.typography.bodyMedium
                                                },
                                                color = trust.primaryInk,
                                                textAlign = if (rightAlign) TextAlign.End else TextAlign.Start,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                    }
                                }
                            }
                            if (visibleIdx < visibleRows.lastIndex) {
                                HorizontalDivider(thickness = 1.dp, color = trust.outlineSubtle)
                            }
                        }
                    }
                }
                }
            }

            // Pagination Bar (Workspace Mode) or Inline Preview Prompt
            if (isInline) {
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = if (reportedTotalRows > visibleRows.size || onOpenWorkspace != null) {
                            "View all $reportedTotalRows rows in Workspace"
                        } else {
                            "Showing ${visibleRows.size} of $reportedTotalRows rows"
                        },
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                        modifier = Modifier.align(Alignment.CenterVertically),
                    )
                    if (onOpenWorkspace != null) {
                        FilledTonalButton(
                            onClick = onOpenWorkspace,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("response_table_open_workspace_${block.blockId}"),
                            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                            shape = VaultShapes.small,
                        ) {
                            Text(
                                text = "Open Workspace",
                                style = MaterialTheme.typography.labelLarge,
                            )
                        }
                    }
                }
            } else {
                val startOneBased = if (sortedRows.isEmpty()) 0 else safePage * pageCap + 1
                val endOneBased = if (sortedRows.isEmpty()) 0 else safePage * pageCap + visibleRows.size
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = if (sortedRows.isEmpty()) {
                            "Showing 0 of 0 rows"
                        } else {
                            "Showing $startOneBased–$endOneBased of ${sortedRows.size} rows"
                        },
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                        modifier = Modifier.align(Alignment.CenterVertically),
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            onClick = { if (safePage > 0) currentPage = safePage - 1 },
                            enabled = safePage > 0,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("response_table_prev_page_${block.blockId}"),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                            shape = VaultShapes.small,
                        ) {
                            Icon(
                                imageVector = VaultIcons.ChevronLeft,
                                contentDescription = "Previous page",
                                modifier = Modifier.size(18.dp),
                            )
                            Text(
                                text = "Prev",
                                style = MaterialTheme.typography.labelLarge,
                                modifier = Modifier.padding(start = 4.dp),
                            )
                        }
                        OutlinedButton(
                            onClick = { if (safePage < totalPages - 1) currentPage = safePage + 1 },
                            enabled = safePage < totalPages - 1,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("response_table_next_page_${block.blockId}"),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                            shape = VaultShapes.small,
                        ) {
                            Text(
                                text = "Next",
                                style = MaterialTheme.typography.labelLarge,
                                modifier = Modifier.padding(end = 4.dp),
                            )
                            Icon(
                                imageVector = VaultIcons.ChevronRight,
                                contentDescription = "Next page",
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }
                }
            }

        // Zone 3: Mandatory Provenance Footer
        if (showProvenanceFooter) {
            ArtifactProvenanceStrip(provenance = block.provenance)
        }
    }

    if (embedded) {
        Column(
            modifier = modifier
                .fillMaxWidth()
                .testTag("response_table_${block.blockId}"),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            tableBody()
        }
    } else {
        Surface(
            modifier = modifier
                .fillMaxWidth()
                .testTag("response_table_${block.blockId}"),
            shape = VaultShapes.medium,
            color = trust.surfaceContainerHigh,
            border = BorderStroke(1.dp, trust.outlineSubtle),
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                tableBody()
            }
        }
    }
}

@Composable
internal fun NullValueChip(
    columnName: String,
    tag: String,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    Surface(
        modifier = modifier
            .semantics { contentDescription = "$columnName: NULL (missing value)" }
            .testTag(tag),
        shape = VaultShapes.extraSmall,
        color = trust.surfaceContainerLow,
        border = BorderStroke(1.dp, trust.outlineSubtle),
    ) {
        Text(
            text = "NULL",
            style = MaterialTheme.typography.labelSmall,
            color = trust.mutedMetadata,
            modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
        )
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ArtifactProvenanceStrip(
    provenance: ArtifactProvenanceFooterUi,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    FlowRow(
        modifier = modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        val (srcText, srcContainer, srcBorder) = when (provenance.observedSource) {
            ObservedInferenceSource.ON_DEVICE -> Triple(
                trust.onDeviceTeal,
                trust.onDeviceContainer,
                trust.onDeviceBorder,
            )
            ObservedInferenceSource.IN_CLOUD -> Triple(
                trust.approvedCloudSky,
                trust.approvedCloudContainer,
                trust.approvedCloudBorder,
            )
            ObservedInferenceSource.UNKNOWN -> Triple(
                trust.blockedCrimson,
                trust.blockedContainer,
                trust.blockedBorder,
            )
        }
        MetricPill(
            label = provenance.observedSource.displayLabel(),
            textColor = srcText,
            containerColor = srcContainer,
            borderColor = srcBorder,
        )

        val isExact = provenance.groundingKind == ArtifactGroundingKind.EXACT_BIG_DECIMAL
        MetricPill(
            label = provenance.groundingBadgeLabel,
            textColor = if (isExact) trust.onDeviceTeal else trust.deviceOnlyAmber,
            containerColor = if (isExact) trust.onDeviceContainer else trust.deviceOnlyContainer,
            borderColor = if (isExact) trust.onDeviceBorder else trust.deviceOnlyBorder,
        )

        provenance.sourceLineageSummary?.takeIf { it.isNotBlank() }?.let { lineage ->
            Text(
                text = lineage,
                style = MaterialTheme.typography.labelSmall,
                color = trust.mutedMetadata,
                modifier = Modifier.padding(vertical = 3.dp),
            )
        }

        if (provenance.isTruncated) {
            MetricPill(
                label = provenance.truncationNotice ?: "Truncated to first 100,000 rows",
                textColor = trust.deviceOnlyAmber,
                containerColor = trust.deviceOnlyContainer,
                borderColor = trust.deviceOnlyBorder,
            )
        }
    }
}

@Composable
internal fun MetricPill(
    label: String,
    textColor: Color,
    containerColor: Color,
    borderColor: Color,
    modifier: Modifier = Modifier,
) {
    Surface(
        modifier = modifier,
        shape = VaultShapes.extraSmall,
        color = containerColor,
        border = BorderStroke(1.dp, borderColor),
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelMedium,
            color = textColor,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
        )
    }
}
