package com.vaultlens.core.ui.analytics

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.RichProposalCaps
import com.vaultlens.core.contracts.TableColumnTypeHint
import com.vaultlens.core.ui.artifact.DataTableCellUi
import com.vaultlens.core.ui.artifact.DataTableColumnUi
import com.vaultlens.core.ui.artifact.DataTableRowUi
import com.vaultlens.core.ui.artifact.RichArtifactBlockUi
import com.vaultlens.core.ui.artifact.SheetTabSummaryUi
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons
import com.vaultlens.core.ui.theme.VaultShapes
import java.math.BigDecimal
import java.math.RoundingMode
import java.util.Locale

typealias SheetExplorerArtifactUi = RichArtifactBlockUi.SheetViewBlockUi

@Immutable
enum class SheetPresentationMode {
    INLINE_PREVIEW,
    WORKSPACE_FULL,
}

@Immutable
data class SheetPageDataUi(
    val sheetId: String,
    val sheetName: String,
    val columns: List<DataTableColumnUi>,
    val rows: List<DataTableRowUi>,
    val totalRowCount: Int = rows.size,
)

@Immutable
data class SheetCellCoord(
    val rowIndex: Int,
    val columnIndex: Int,
)

@Immutable
data class SheetCellRange(
    val start: SheetCellCoord,
    val end: SheetCellCoord = start,
) {
    val minRow: Int get() = minOf(start.rowIndex, end.rowIndex)
    val maxRow: Int get() = maxOf(start.rowIndex, end.rowIndex)
    val minCol: Int get() = minOf(start.columnIndex, end.columnIndex)
    val maxCol: Int get() = maxOf(start.columnIndex, end.columnIndex)
    val isSingleCell: Boolean get() = start == end

    fun contains(rowIndex: Int, columnIndex: Int): Boolean =
        rowIndex in minRow..maxRow && columnIndex in minCol..maxCol
}

@Immutable
enum class SelectionStatsOmissionReason(val displayNotice: String) {
    ALL_NULL("All selected cells are NULL — sum omitted"),
    NON_NUMERIC("Text selection — numeric stats omitted"),
    MIXED_TYPES("Mixed currencies/types — sum omitted"),
    MIXED_CURRENCIES("Mixed currencies/types — sum omitted"),
}

@Immutable
data class SheetSelectionQuickStats(
    val selectedCount: Int,
    val nonNullCount: Int,
    val nullCount: Int,
    val unitOrCurrency: String? = null,
    val sum: BigDecimal? = null,
    val min: BigDecimal? = null,
    val max: BigDecimal? = null,
    val formattedSum: String? = null,
    val formattedMin: String? = null,
    val formattedMax: String? = null,
    val omissionReason: SelectionStatsOmissionReason? = null,
    val avg: BigDecimal? = null,
    val formattedAvg: String? = null,
) {
    val hasNumericAggregates: Boolean
        get() = sum != null && min != null && max != null && omissionReason == null

    fun summaryText(): String = if (hasNumericAggregates) {
        buildString {
            append("Selected: $selectedCount · Non-Null: $nonNullCount · Nulls: $nullCount · ")
            append("Sum: $formattedSum")
            formattedAvg?.let { append(" · Avg: $it") }
            append(" · Min: $formattedMin · Max: $formattedMax")
        }
    } else {
        val reason = omissionReason?.displayNotice ?: "Mixed currencies/types — sum omitted"
        "Selected: $selectedCount · Non-Null: $nonNullCount · Nulls: $nullCount · $reason"
    }
}

private val NUMERIC_COLUMN_TYPES = setOf(
    TableColumnTypeHint.MONEY,
    TableColumnTypeHint.DECIMAL,
    TableColumnTypeHint.INTEGER,
)

private val LEADING_ISO_CURRENCY_REGEX = Regex("""^[+\-]?\s*([A-Za-z]{3})\s+(.+)$""")
private val LEADING_SYMBOL_CURRENCY_REGEX = Regex("""^[+\-]?\s*([\$€£¥₹])\s*(.+)$""")

/**
 * Converts a 0-based column index (`0..63`) into standard spreadsheet column letters (`A..Z`, `AA..BL`).
 */
fun spreadsheetColumnLetter(columnIndex: Int): String {
    require(columnIndex >= 0) { "columnIndex must be non-negative" }
    var n = columnIndex
    val sb = StringBuilder()
    while (n >= 0) {
        sb.append(('A'.code + (n % 26)).toChar())
        n = (n / 26) - 1
    }
    return sb.reverse().toString()
}

private fun parseNumericCellAndUnit(
    cell: DataTableCellUi,
    column: DataTableColumnUi,
): Pair<BigDecimal, String?>? {
    val colUnit = column.unitOrCurrency?.trim()?.takeIf { it.isNotEmpty() }?.uppercase(Locale.ROOT)
    val formattedTrimmed = cell.formattedText.trim()
    val unwrappedFormatted = if (formattedTrimmed.length >= 3 && formattedTrimmed.startsWith("(") && formattedTrimmed.endsWith(")")) {
        formattedTrimmed.substring(1, formattedTrimmed.length - 1).trim()
    } else {
        formattedTrimmed
    }
    val leadingIso = LEADING_ISO_CURRENCY_REGEX.matchEntire(unwrappedFormatted)
    val leadingSym = LEADING_SYMBOL_CURRENCY_REGEX.matchEntire(unwrappedFormatted)
    val detectedUnit = colUnit
        ?: leadingIso?.groupValues?.get(1)?.uppercase(Locale.ROOT)
        ?: leadingSym?.groupValues?.get(1)

    cell.numericValue?.let { exact ->
        return exact to detectedUnit
    }
    if (column.typeHint !in NUMERIC_COLUMN_TYPES) return null

    val rawSource = cell.rawText?.trim().orEmpty().ifEmpty { formattedTrimmed }
    val (parenNeg, unwrappedRaw) = if (rawSource.length >= 3 && rawSource.startsWith("(") && rawSource.endsWith(")")) {
        true to rawSource.substring(1, rawSource.length - 1).trim()
    } else {
        false to rawSource
    }
    val leadingNeg = unwrappedRaw.startsWith("-")
    val unsigned = unwrappedRaw.removePrefix("-").removePrefix("+").trim()
        .replace(LEADING_ISO_CURRENCY_REGEX, "$2")
        .replace(LEADING_SYMBOL_CURRENCY_REGEX, "$2")
        .replace(",", "")
        .trim()
    if (unsigned.isEmpty()) return null
    val parsed = runCatching { BigDecimal(unsigned) }.getOrNull() ?: return null
    val finalDec = if (parenNeg xor (leadingNeg || parsed.signum() < 0)) parsed.abs().negate() else parsed.abs()
    return finalDec to detectedUnit
}

private fun formatWithOptionalUnit(value: BigDecimal, unitOrCurrency: String?): String =
    if (unitOrCurrency.isNullOrBlank()) {
        value.toPlainString()
    } else {
        "$unitOrCurrency ${value.toPlainString()}"
    }

/**
 * Computes exact [BigDecimal] (`RoundingMode.HALF_EVEN`) selection quick-stats over a bounded 2D cell rectangle.
 * Null cells are tracked separately (`nullCount`) without being coerced to `BigDecimal.ZERO`, and
 * mixed currencies or mixed numeric/text selections omit `Sum`/`Min`/`Max` explicitly.
 */
fun computeSelectionQuickStats(
    columns: List<DataTableColumnUi>,
    rows: List<DataTableRowUi>,
    range: SheetCellRange,
): SheetSelectionQuickStats {
    if (columns.isEmpty() || rows.isEmpty()) {
        return SheetSelectionQuickStats(
            selectedCount = 0,
            nonNullCount = 0,
            nullCount = 0,
            omissionReason = SelectionStatsOmissionReason.ALL_NULL,
        )
    }

    val startRow = range.minRow.coerceIn(0, rows.lastIndex)
    val endRow = range.maxRow.coerceIn(0, rows.lastIndex)
    val startCol = range.minCol.coerceIn(0, columns.lastIndex)
    val endCol = range.maxCol.coerceIn(0, columns.lastIndex)

    var selectedCount = 0
    var nullCount = 0
    var nonNumericCount = 0
    val decimals = ArrayList<BigDecimal>()
    val distinctUnits = LinkedHashSet<String?>()
    var sawMoneyHint = false

    for (r in startRow..endRow) {
        val row = rows[r]
        for (c in startCol..endCol) {
            selectedCount++
            val col = columns[c]
            val cell = row.cells.getOrNull(c)
            if (cell == null || cell.isNull || cell.rawText == null) {
                nullCount++
                continue
            }
            if (col.typeHint !in NUMERIC_COLUMN_TYPES && cell.numericValue == null) {
                nonNumericCount++
                continue
            }
            val parsed = parseNumericCellAndUnit(cell, col)
            if (parsed == null) {
                nonNumericCount++
            } else {
                decimals.add(parsed.first)
                distinctUnits.add(parsed.second)
                if (col.typeHint == TableColumnTypeHint.MONEY) {
                    sawMoneyHint = true
                }
            }
        }
    }

    val nonNullCount = selectedCount - nullCount
    if (nonNullCount == 0) {
        return SheetSelectionQuickStats(
            selectedCount = selectedCount,
            nonNullCount = 0,
            nullCount = nullCount,
            omissionReason = SelectionStatsOmissionReason.ALL_NULL,
        )
    }
    if (nonNumericCount > 0) {
        val reason = if (decimals.isEmpty()) {
            SelectionStatsOmissionReason.NON_NUMERIC
        } else {
            SelectionStatsOmissionReason.MIXED_TYPES
        }
        return SheetSelectionQuickStats(
            selectedCount = selectedCount,
            nonNullCount = nonNullCount,
            nullCount = nullCount,
            omissionReason = reason,
        )
    }
    if (distinctUnits.size > 1) {
        val nonNullUnits = distinctUnits.filterNotNull()
        val reason = if (nonNullUnits.size > 1) {
            SelectionStatsOmissionReason.MIXED_CURRENCIES
        } else {
            SelectionStatsOmissionReason.MIXED_TYPES
        }
        return SheetSelectionQuickStats(
            selectedCount = selectedCount,
            nonNullCount = nonNullCount,
            nullCount = nullCount,
            omissionReason = reason,
        )
    }

    val singleUnit = distinctUnits.firstOrNull()
    val maxInputScale = decimals.maxOf { it.scale().coerceAtLeast(0) }
    val targetScale = maxOf(maxInputScale, if (sawMoneyHint || singleUnit != null) 2 else 0).coerceAtMost(8)

    val rawSum = decimals.fold(BigDecimal.ZERO) { acc, value -> acc.add(value) }
    val rawMin = decimals.minWith { a, b -> a.compareTo(b) }
    val rawMax = decimals.maxWith { a, b -> a.compareTo(b) }

    val exactSum = rawSum.setScale(targetScale, RoundingMode.HALF_EVEN)
    val exactAvg = rawSum.divide(BigDecimal(decimals.size), targetScale, RoundingMode.HALF_EVEN)
    val exactMin = rawMin.setScale(targetScale, RoundingMode.HALF_EVEN)
    val exactMax = rawMax.setScale(targetScale, RoundingMode.HALF_EVEN)

    return SheetSelectionQuickStats(
        selectedCount = selectedCount,
        nonNullCount = nonNullCount,
        nullCount = nullCount,
        unitOrCurrency = singleUnit,
        sum = exactSum,
        min = exactMin,
        max = exactMax,
        formattedSum = formatWithOptionalUnit(exactSum, singleUnit),
        formattedMin = formatWithOptionalUnit(exactMin, singleUnit),
        formattedMax = formatWithOptionalUnit(exactMax, singleUnit),
        omissionReason = null,
        avg = exactAvg,
        formattedAvg = formatWithOptionalUnit(exactAvg, singleUnit),
    )
}

@OptIn(ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
@Composable
fun SheetResultExplorer(
    block: RichArtifactBlockUi.SheetViewBlockUi,
    mode: SheetPresentationMode = SheetPresentationMode.WORKSPACE_FULL,
    sheetPages: Map<String, SheetPageDataUi> = emptyMap(),
    onSelectSheet: ((sheetId: String) -> Unit)? = null,
    onOpenWorkspace: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
    columnWidth: Dp = 108.dp,
    showHeader: Boolean = true,
    showProvenanceFooter: Boolean = true,
    embedded: Boolean = false,
) {
    val trust = LocalTrustColors.current

    val resolvedTabs: List<SheetTabSummaryUi> = remember(block.workbookSheets, sheetPages) {
        when {
            block.workbookSheets.size > 1 -> block.workbookSheets
            sheetPages.size > 1 -> sheetPages.values.map { page ->
                SheetTabSummaryUi(
                    sheetId = page.sheetId,
                    sheetName = page.sheetName,
                    rowCount = page.totalRowCount,
                    columnCount = page.columns.size,
                )
            }
            else -> emptyList()
        }
    }

    val initialSheetId = remember(block.blockId, block.activeSheetName, resolvedTabs) {
        resolvedTabs.firstOrNull { it.sheetName == block.activeSheetName }?.sheetId
            ?: resolvedTabs.firstOrNull()?.sheetId
            ?: block.activeSheetName
    }

    // Transient session-only view state (strictly remember, NEVER rememberSaveable)
    var selectedSheetId by remember(block.blockId, block.provenance.policyEpoch, initialSheetId) {
        mutableStateOf(initialSheetId)
    }
    var selectionRange by remember(block.blockId, block.provenance.policyEpoch, selectedSheetId) {
        mutableStateOf<SheetCellRange?>(null)
    }
    var isRangeMode by remember(block.blockId, block.provenance.policyEpoch, selectedSheetId) {
        mutableStateOf(false)
    }
    var currentPage by remember(block.blockId, block.provenance.policyEpoch, selectedSheetId) {
        mutableIntStateOf(0)
    }
    val horizontalScrollState = rememberScrollState()

    val activePageOverride = sheetPages[selectedSheetId]
    val activeSheetName = activePageOverride?.sheetName ?: block.activeSheetName
    val allColumns = activePageOverride?.columns ?: block.columns
    val allRows = activePageOverride?.rows ?: block.rows
    val reportedTotalRows = maxOf(
        activePageOverride?.totalRowCount ?: block.totalRowCount,
        allRows.size,
    )

    val isInline = mode == SheetPresentationMode.INLINE_PREVIEW
    val inlineRowCap = block.inlinePreviewRowCount.coerceIn(1, RichProposalCaps.MAX_INLINE_PREVIEW_ROWS)
    val inlineColCap = block.inlineVisibleColumnCount.coerceIn(1, RichProposalCaps.MAX_INLINE_SHEET_COLS)
    val pageCap = block.pageRowSize.coerceIn(1, RichProposalCaps.MAX_PAGE_ROWS)

    val visibleColumns = remember(allColumns, isInline, inlineColCap) {
        if (isInline) allColumns.take(inlineColCap) else allColumns.take(RichProposalCaps.MAX_TABLE_COLUMNS)
    }

    val totalPages = if (allRows.isEmpty()) 1 else ((allRows.size + pageCap - 1) / pageCap)
    val safePage = currentPage.coerceIn(0, totalPages - 1)
    val visibleRows = remember(allRows, isInline, inlineRowCap, pageCap, safePage) {
        if (isInline) {
            allRows.take(inlineRowCap)
        } else {
            val start = safePage * pageCap
            val end = minOf(start + pageCap, allRows.size)
            if (start < end) allRows.subList(start, end) else emptyList()
        }
    }

    val activeQuickStats = remember(visibleColumns, visibleRows, selectionRange) {
        selectionRange?.let { range ->
            computeSelectionQuickStats(
                columns = visibleColumns,
                rows = visibleRows,
                range = range,
            )
        }
    }

    val sheetBody: @Composable ColumnScope.() -> Unit = {
        // Header + single-sheet dimension badge
        if (showHeader || resolvedTabs.size <= 1) {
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
                if (resolvedTabs.size <= 1) {
                    MetricPill(
                        label = "$activeSheetName · $reportedTotalRows rows × ${allColumns.size} cols",
                        textColor = trust.mutedMetadata,
                        containerColor = trust.surfaceContainer,
                        borderColor = trust.outlineSubtle,
                    )
                }
            }
        }

            // Active-Cell Raw-Value Inspector Bar & Range Toggle (Workspace Mode)
            if (!isInline) {
                ActiveCellInspectorBar(
                    blockId = block.blockId,
                    columns = visibleColumns,
                    rows = visibleRows,
                    selectionRange = selectionRange,
                    isRangeMode = isRangeMode,
                    onToggleRangeMode = { isRangeMode = !isRangeMode },
                    onClearSelection = {
                        selectionRange = null
                        isRangeMode = false
                    },
                )
            }

            // 2D Spreadsheet Grid (Pinned Row Gutter + Synced Horizontal Scroll, adaptive stretch on 700dp/1000dp)
            BoxWithConstraints(
                modifier = Modifier
                    .fillMaxWidth()
                    .then(if (!isInline) Modifier.weight(1f, fill = false) else Modifier)
                    .clip(VaultShapes.small)
                    .border(1.dp, trust.outlineSubtle, VaultShapes.small)
                    .clipToBounds(),
            ) {
                val availableDataWidth = (maxWidth - 48.dp).coerceAtLeast(columnWidth)
                val effectiveColumnWidth = if (visibleColumns.isNotEmpty() &&
                    availableDataWidth > columnWidth * visibleColumns.size
                ) {
                    (availableDataWidth / visibleColumns.size).coerceAtLeast(columnWidth)
                } else {
                    columnWidth
                }
                Column(modifier = Modifier.fillMaxWidth()) {
                // Sticky Column Letter + Schema Header Row
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .background(trust.surfaceContainerHighest),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // Pinned top-start corner cell
                    Box(
                        modifier = Modifier
                            .width(48.dp)
                            .heightIn(min = 48.dp)
                            .border(width = 0.5.dp, color = trust.outlineSubtle)
                            .padding(horizontal = 4.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = "#",
                            style = MaterialTheme.typography.labelSmall,
                            color = trust.mutedMetadata,
                        )
                    }

                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .clipToBounds()
                            .horizontalScroll(horizontalScrollState),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        visibleColumns.forEachIndexed { colIdx, col ->
                            val letter = spreadsheetColumnLetter(colIdx)
                            Column(
                                modifier = Modifier
                                    .width(effectiveColumnWidth)
                                    .heightIn(min = 48.dp)
                                    .border(width = 0.5.dp, color = trust.outlineSubtle)
                                    .padding(horizontal = 8.dp, vertical = 6.dp)
                                    .semantics {
                                        collectionItemInfo = CollectionItemInfo(
                                            rowIndex = 0,
                                            rowSpan = 1,
                                            columnIndex = colIdx + 1,
                                            columnSpan = 1,
                                        )
                                    },
                                verticalArrangement = Arrangement.Center,
                            ) {
                                Text(
                                    text = "$letter · ${col.name}",
                                    style = MaterialTheme.typography.labelLarge,
                                    color = trust.primaryInk,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = col.unitOrCurrency ?: columnTypeBadgeLabel(col.typeHint),
                                    style = MaterialTheme.typography.labelSmall,
                                    color = trust.mutedMetadata,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }

                HorizontalDivider(thickness = 1.dp, color = trust.outlineSubtle)

                if (visibleRows.isEmpty()) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(16.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = "No rows available in sheet.",
                            style = MaterialTheme.typography.bodyMedium,
                            color = trust.mutedMetadata,
                        )
                    }
                } else {
                    val bodyMaxHeight = if (isInline) 340.dp else 460.dp
                    val listState = remember(block.blockId, selectedSheetId, safePage) {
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
                                    columnCount = visibleColumns.size + 1,
                                )
                            }
                            .testTag("sheet_body_${block.blockId}"),
                    ) {
                        itemsIndexed(
                            items = visibleRows,
                            key = { _, row -> row.rowIndex },
                        ) { visibleIdx, row ->
                            val oneBasedRowNumber = row.rowIndex + 1
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(IntrinsicSize.Min)
                                    .heightIn(min = 48.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                // Horizontally Pinned Start Row-Index Gutter (1..N, >= 44.dp min width)
                                Box(
                                    modifier = Modifier
                                        .width(48.dp)
                                        .fillMaxHeight()
                                        .heightIn(min = 48.dp)
                                        .background(trust.surfaceContainerLow)
                                        .border(width = 0.5.dp, color = trust.outlineSubtle)
                                        .padding(horizontal = 4.dp)
                                        .semantics {
                                            contentDescription = "Row $oneBasedRowNumber"
                                            collectionItemInfo = CollectionItemInfo(
                                                rowIndex = visibleIdx + 1,
                                                rowSpan = 1,
                                                columnIndex = 0,
                                                columnSpan = 1,
                                            )
                                        }
                                        .testTag("sheet_gutter_row_${block.blockId}_$visibleIdx"),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = oneBasedRowNumber.toString(),
                                        style = MaterialTheme.typography.labelSmall,
                                        color = trust.mutedMetadata,
                                    )
                                }

                                // Synchronized Horizontally Scrollable Data Cells
                                Row(
                                    modifier = Modifier
                                        .weight(1f)
                                        .fillMaxHeight()
                                        .clipToBounds()
                                        .horizontalScroll(horizontalScrollState),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    visibleColumns.forEachIndexed { colIdx, col ->
                                        val cell = row.cells.getOrNull(colIdx)
                                        val isCellNull = cell == null || cell.isNull || cell.rawText == null
                                        val rightAlign = isRightAlignedColumn(col.typeHint)
                                        val letter = spreadsheetColumnLetter(colIdx)
                                        val inSelection = selectionRange?.contains(visibleIdx, colIdx) == true
                                        val isAnchor = selectionRange?.start == SheetCellCoord(visibleIdx, colIdx)

                                        val spokenValue = buildSpokenCellValue(cell, col, isCellNull)
                                        val cellDescription = "Row $oneBasedRowNumber, Column $letter, ${col.name}: $spokenValue"

                                        val cellBg = when {
                                            inSelection -> trust.onDeviceContainer
                                            visibleIdx % 2 == 0 -> trust.surfaceContainerHigh
                                            else -> trust.surfaceContainer
                                        }
                                        val borderWidth = when {
                                            isAnchor -> 1.5.dp
                                            inSelection -> 1.dp
                                            else -> 0.5.dp
                                        }
                                        val borderColor = if (inSelection) trust.onDeviceTeal else trust.outlineSubtle

                                        Box(
                                            modifier = Modifier
                                                .width(effectiveColumnWidth)
                                                .fillMaxHeight()
                                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                                .background(cellBg)
                                                .border(width = borderWidth, color = borderColor)
                                                .focusable()
                                                .combinedClickable(
                                                    role = Role.Button,
                                                    onClick = {
                                                        val tapped = SheetCellCoord(visibleIdx, colIdx)
                                                        val existing = selectionRange
                                                        selectionRange = if (isRangeMode && existing != null) {
                                                            SheetCellRange(start = existing.start, end = tapped)
                                                        } else {
                                                            SheetCellRange(start = tapped, end = tapped)
                                                        }
                                                    },
                                                    onLongClick = {
                                                        val tapped = SheetCellCoord(visibleIdx, colIdx)
                                                        val anchor = selectionRange?.start ?: tapped
                                                        selectionRange = SheetCellRange(start = anchor, end = tapped)
                                                    },
                                                )
                                                .semantics {
                                                    role = Role.Button
                                                    contentDescription = cellDescription
                                                    stateDescription = if (inSelection) "Selected" else "Not selected"
                                                    collectionItemInfo = CollectionItemInfo(
                                                        rowIndex = visibleIdx + 1,
                                                        rowSpan = 1,
                                                        columnIndex = colIdx + 1,
                                                        columnSpan = 1,
                                                    )
                                                }
                                                .padding(horizontal = 8.dp, vertical = 6.dp)
                                                .testTag("sheet_cell_${block.blockId}_${visibleIdx}_$colIdx"),
                                            contentAlignment = if (rightAlign) {
                                                Alignment.CenterEnd
                                            } else {
                                                Alignment.CenterStart
                                            },
                                        ) {
                                            if (isCellNull) {
                                                NullValueChip(
                                                    columnName = col.name,
                                                    tag = "sheet_null_chip_${block.blockId}_${row.rowIndex}_$colIdx",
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
                            }
                        }
                    }
                }
                }
            }

            // Live Selection Quick-Stats Strip
            activeQuickStats?.let { stats ->
                Surface(
                    modifier = Modifier
                        .fillMaxWidth()
                        .semantics { liveRegion = LiveRegionMode.Polite }
                        .testTag("sheet_quick_stats_${block.blockId}"),
                    shape = VaultShapes.extraSmall,
                    color = if (stats.hasNumericAggregates) trust.onDeviceContainer else trust.deviceOnlyContainer,
                    border = BorderStroke(
                        1.dp,
                        if (stats.hasNumericAggregates) trust.onDeviceBorder else trust.deviceOnlyBorder,
                    ),
                ) {
                    Text(
                        text = stats.summaryText(),
                        style = MaterialTheme.typography.labelMedium,
                        color = if (stats.hasNumericAggregates) trust.onDeviceTeal else trust.deviceOnlyAmber,
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                    )
                }
            }

            // Conditional Multi-Sheet Tab Strip (strictly only when sheets.size > 1)
            if (resolvedTabs.size > 1) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .testTag("sheet_workbook_tabs_${block.blockId}"),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    resolvedTabs.forEach { tab ->
                        val isSelected = tab.sheetId == selectedSheetId
                        FilterChip(
                            selected = isSelected,
                            onClick = {
                                selectedSheetId = tab.sheetId
                                selectionRange = null
                                isRangeMode = false
                                currentPage = 0
                                onSelectSheet?.invoke(tab.sheetId)
                            },
                            label = {
                                Text(
                                    text = "${tab.sheetName} (${tab.rowCount})",
                                    style = MaterialTheme.typography.labelLarge,
                                )
                            },
                            leadingIcon = if (isSelected) {
                                {
                                    Icon(
                                        imageVector = VaultIcons.Check,
                                        contentDescription = null,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                            } else {
                                null
                            },
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("sheet_workbook_tab_${block.blockId}_${tab.sheetId}"),
                        )
                    }
                }
            }

            // Pagination Bar or Inline Workspace Expansion CTA
            if (isInline) {
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = "Previewing ${visibleRows.size} of $reportedTotalRows rows × ${visibleColumns.size} of ${allColumns.size} cols",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                        modifier = Modifier.align(Alignment.CenterVertically),
                    )
                    if (onOpenWorkspace != null) {
                        FilledTonalButton(
                            onClick = onOpenWorkspace,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("sheet_open_workspace_${block.blockId}"),
                            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
                            shape = VaultShapes.small,
                        ) {
                            Text("Open Workspace", style = MaterialTheme.typography.labelLarge)
                        }
                    }
                }
            } else if (totalPages > 1) {
                val startOneBased = safePage * pageCap + 1
                val endOneBased = safePage * pageCap + visibleRows.size
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Text(
                        text = "Rows $startOneBased–$endOneBased of ${allRows.size}",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                        modifier = Modifier.align(Alignment.CenterVertically),
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            onClick = {
                                if (safePage > 0) {
                                    currentPage = safePage - 1
                                    selectionRange = null
                                }
                            },
                            enabled = safePage > 0,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("sheet_prev_page_${block.blockId}"),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                            shape = VaultShapes.small,
                        ) {
                            Icon(VaultIcons.ChevronLeft, contentDescription = "Previous sheet page", modifier = Modifier.size(18.dp))
                            Text("Prev", style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(start = 4.dp))
                        }
                        OutlinedButton(
                            onClick = {
                                if (safePage < totalPages - 1) {
                                    currentPage = safePage + 1
                                    selectionRange = null
                                }
                            },
                            enabled = safePage < totalPages - 1,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("sheet_next_page_${block.blockId}"),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                            shape = VaultShapes.small,
                        ) {
                            Text("Next", style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(end = 4.dp))
                            Icon(VaultIcons.ChevronRight, contentDescription = "Next sheet page", modifier = Modifier.size(18.dp))
                        }
                    }
                }
            }

        // Mandatory Provenance Footer
        if (showProvenanceFooter) {
            ArtifactProvenanceStrip(provenance = block.provenance)
        }
    }

    if (embedded) {
        Column(
            modifier = modifier
                .fillMaxWidth()
                .testTag("sheet_explorer_${block.blockId}"),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            sheetBody()
        }
    } else {
        Surface(
            modifier = modifier
                .fillMaxWidth()
                .testTag("sheet_explorer_${block.blockId}"),
            shape = VaultShapes.medium,
            color = trust.surfaceContainerHigh,
            border = BorderStroke(1.dp, trust.outlineSubtle),
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                sheetBody()
            }
        }
    }
}

private fun buildSpokenCellValue(
    cell: DataTableCellUi?,
    column: DataTableColumnUi,
    isCellNull: Boolean,
): String {
    if (isCellNull || cell == null) return "NULL (missing value)"
    val formatted = cell.formattedText.trim()
    if (formatted.isEmpty()) return "empty text"
    val unit = column.unitOrCurrency?.trim()?.takeIf { it.isNotEmpty() }
    return if (unit != null && !formatted.contains(unit, ignoreCase = true)) {
        "$unit $formatted"
    } else {
        formatted
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ActiveCellInspectorBar(
    blockId: String,
    columns: List<DataTableColumnUi>,
    rows: List<DataTableRowUi>,
    selectionRange: SheetCellRange?,
    isRangeMode: Boolean,
    onToggleRangeMode: () -> Unit,
    onClearSelection: () -> Unit,
) {
    val trust = LocalTrustColors.current
    val coordBadge: String
    val rawReadout: String

    if (selectionRange == null || rows.isEmpty() || columns.isEmpty()) {
        coordBadge = "fx · —"
        rawReadout = "Tap a cell to inspect exact value"
    } else {
        val anchorRowIdx = selectionRange.start.rowIndex.coerceIn(0, rows.lastIndex)
        val anchorColIdx = selectionRange.start.columnIndex.coerceIn(0, columns.lastIndex)
        val startRef = "${spreadsheetColumnLetter(anchorColIdx)}${rows[anchorRowIdx].rowIndex + 1}"
        coordBadge = if (selectionRange.isSingleCell) {
            "fx · $startRef"
        } else {
            val endRowIdx = selectionRange.end.rowIndex.coerceIn(0, rows.lastIndex)
            val endColIdx = selectionRange.end.columnIndex.coerceIn(0, columns.lastIndex)
            val endRef = "${spreadsheetColumnLetter(endColIdx)}${rows[endRowIdx].rowIndex + 1}"
            "fx · $startRef:$endRef"
        }
        val anchorCell = rows[anchorRowIdx].cells.getOrNull(anchorColIdx)
        rawReadout = if (anchorCell == null || anchorCell.isNull || anchorCell.rawText == null) {
            "NULL"
        } else {
            anchorCell.rawText
        }
    }

    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .testTag("sheet_inspector_bar_$blockId"),
        shape = VaultShapes.small,
        color = trust.surfaceContainer,
        border = BorderStroke(1.dp, trust.outlineSubtle),
    ) {
        FlowRow(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.padding(vertical = 4.dp),
            ) {
                MetricPill(
                    label = coordBadge,
                    textColor = trust.onDeviceTeal,
                    containerColor = trust.onDeviceContainer,
                    borderColor = trust.onDeviceBorder,
                )
                Text(
                    text = rawReadout,
                    style = MaterialTheme.typography.labelMedium,
                    color = trust.primaryInk,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                )
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                FilterChip(
                    selected = isRangeMode,
                    onClick = onToggleRangeMode,
                    label = {
                        Text(
                            text = "Range Select",
                            style = MaterialTheme.typography.labelLarge,
                        )
                    },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag("sheet_range_mode_toggle_$blockId"),
                )
                if (selectionRange != null) {
                    TextButton(
                        onClick = onClearSelection,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("sheet_clear_selection_$blockId"),
                    ) {
                        Text("Clear", style = MaterialTheme.typography.labelLarge)
                    }
                }
            }
        }
    }
}
