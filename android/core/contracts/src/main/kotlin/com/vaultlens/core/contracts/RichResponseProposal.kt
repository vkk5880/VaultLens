package com.vaultlens.core.contracts

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonClassDiscriminator
import java.math.BigDecimal

object RichProposalCaps {
    const val SUPPORTED_SCHEMA_VERSION = 1
    const val MAX_PROPOSAL_JSON_BYTES = 16 * 1024
    const val MAX_BLOCKS_PER_TURN = 12
    const val MAX_INLINE_PREVIEW_ROWS = 8
    const val MAX_INLINE_SHEET_COLS = 6
    const val MAX_CHART_SERIES = 4
    const val MAX_CHART_POINTS = 50
    const val MAX_PAGE_ROWS = 100
    const val MAX_TABLE_COLUMNS = 64
    const val MAX_KPI_TILES = 6
    const val MAX_DIAGRAM_NODES = 24
    const val MAX_DIAGRAM_EDGES = 48
    const val MAX_DIAGRAM_LABEL_CHARS = 80
    const val MAX_COMPARISON_ROWS = 8
    const val MAX_ID_CHARS = 64
    const val MAX_TITLE_LABEL_CHARS = 256
    const val MAX_CAPTION_CHARS = 1024
    const val MAX_JSON_DEPTH = 10
    const val MAX_RAW_ARRAY_ELEMENTS = 256
}

@Serializable
enum class ProposalGroundingMode {
    @SerialName("EXACT_BIG_DECIMAL") EXACT_BIG_DECIMAL,
    @SerialName("ILLUSTRATIVE") ILLUSTRATIVE,
}

@Serializable
enum class ChartGeometryKind {
    @SerialName("HORIZONTAL_BAR") HORIZONTAL_BAR,
    @SerialName("VERTICAL_BAR") VERTICAL_BAR,
    @SerialName("GROUPED_BAR") GROUPED_BAR,
    @SerialName("LINE") LINE,
    @SerialName("AREA_TREND") AREA_TREND,
    @SerialName("SCATTER") SCATTER,
    @SerialName("VALIDATED_DONUT") VALIDATED_DONUT,
}

@Serializable
enum class TableColumnTypeHint {
    @SerialName("TEXT") TEXT,
    @SerialName("INTEGER") INTEGER,
    @SerialName("DECIMAL") DECIMAL,
    @SerialName("MONEY") MONEY,
    @SerialName("DATE_ONLY") DATE_ONLY,
    @SerialName("BOOLEAN") BOOLEAN,
}

@Serializable
enum class DiagramKind {
    @SerialName("FLOWCHART") FLOWCHART,
    @SerialName("SEQUENCE") SEQUENCE,
    @SerialName("HIERARCHY") HIERARCHY,
    @SerialName("COMPARISON") COMPARISON,
}

@Serializable
data class KpiTileProposal(
    val label: String,
    val metricKey: String? = null,
    val illustrativeValue: String? = null,
    val unitOrCurrency: String? = null,
    val deltaLabel: String? = null,
)

@Serializable
data class ChartPointProposal(
    val label: String,
    val illustrativeValue: String,
    val secondaryIllustrativeValue: String? = null,
)

@Serializable
data class ChartSeriesProposal(
    val seriesName: String,
    val unitOrCurrency: String? = null,
    val points: List<ChartPointProposal> = emptyList(),
)

@Serializable
data class TableColumnProposal(
    val name: String,
    val typeHint: TableColumnTypeHint = TableColumnTypeHint.TEXT,
)

@Serializable
data class DiagramNodeProposal(
    val nodeId: String,
    val label: String,
    val statusTag: String? = null,
)

@Serializable
data class DiagramEdgeProposal(
    val fromNodeId: String,
    val toNodeId: String,
    val label: String? = null,
    val directed: Boolean = true,
)

@Serializable
data class ComparisonRowProposal(
    val criterion: String,
    val leftValue: String,
    val rightValue: String,
)

@OptIn(ExperimentalSerializationApi::class)
@Serializable
@JsonClassDiscriminator("kind")
sealed class RichResponseProposal {
    abstract val blockId: String
    abstract val title: String
    abstract val caption: String?

    abstract fun toPlainMarkdownFallback(): String

    @Serializable
    @SerialName("KPI_METRICS")
    data class KpiMetricsProposal(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val groundingMode: ProposalGroundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
        val evidenceHandle: String? = null,
        val resultHandle: String? = null,
        val tiles: List<KpiTileProposal> = emptyList(),
    ) : RichResponseProposal() {
        override fun toPlainMarkdownFallback(): String = buildString {
            append("### ").append(sanitizePlainText(title)).append('\n')
            caption?.takeIf { it.isNotBlank() }?.let {
                append(sanitizePlainText(it)).append('\n')
            }
            for (tile in tiles.take(RichProposalCaps.MAX_KPI_TILES)) {
                val safeLabel = sanitizePlainText(tile.label)
                val valuePart = tile.illustrativeValue?.let { v ->
                    val unit = tile.unitOrCurrency?.let { u -> " ${sanitizePlainText(u)}" }.orEmpty()
                    "${sanitizePlainText(v)}$unit"
                } ?: (tile.metricKey?.let { "metric `${sanitizePlainText(it)}`" } ?: "computed metric")
                val deltaPart = tile.deltaLabel?.let { " (${sanitizePlainText(it)})" }.orEmpty()
                append("- ").append(safeLabel).append(": ").append(valuePart).append(deltaPart).append('\n')
            }
        }.trimEnd()
    }

    @Serializable
    @SerialName("CHART")
    data class ChartProposal(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val geometry: ChartGeometryKind = ChartGeometryKind.HORIZONTAL_BAR,
        val groundingMode: ProposalGroundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
        val evidenceHandle: String? = null,
        val resultHandle: String? = null,
        val xAxisLabel: String? = null,
        val yAxisLabel: String? = null,
        val series: List<ChartSeriesProposal> = emptyList(),
    ) : RichResponseProposal() {
        override fun toPlainMarkdownFallback(): String = buildString {
            append("### ").append(sanitizePlainText(title)).append('\n')
            caption?.takeIf { it.isNotBlank() }?.let {
                append(sanitizePlainText(it)).append('\n')
            }
            if (series.isEmpty()) {
                append("- Chart (").append(geometry.name).append(")")
                resultHandle?.let { append(" bound to ").append(sanitizePlainText(it)) }
                append('\n')
            } else {
                for (s in series.take(RichProposalCaps.MAX_CHART_SERIES)) {
                    val unit = s.unitOrCurrency?.let { " (${sanitizePlainText(it)})" }.orEmpty()
                    append("- **").append(sanitizePlainText(s.seriesName)).append("**").append(unit).append('\n')
                    for (pt in s.points.take(RichProposalCaps.MAX_INLINE_PREVIEW_ROWS)) {
                        append("  - ").append(sanitizePlainText(pt.label)).append(": ")
                            .append(sanitizePlainText(pt.illustrativeValue)).append('\n')
                    }
                }
            }
        }.trimEnd()
    }

    @Serializable
    @SerialName("DATA_TABLE")
    data class DataTableProposal(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val groundingMode: ProposalGroundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
        val evidenceHandle: String? = null,
        val resultHandle: String? = null,
        val inlinePreviewRowCount: Int = RichProposalCaps.MAX_INLINE_PREVIEW_ROWS,
        val pageRowSize: Int = RichProposalCaps.MAX_PAGE_ROWS,
        val columns: List<TableColumnProposal> = emptyList(),
        val illustrativeRows: List<List<String?>> = emptyList(),
    ) : RichResponseProposal() {
        override fun toPlainMarkdownFallback(): String = buildString {
            append("### ").append(sanitizePlainText(title)).append('\n')
            caption?.takeIf { it.isNotBlank() }?.let {
                append(sanitizePlainText(it)).append('\n')
            }
            if (columns.isNotEmpty()) {
                val headers = columns.take(RichProposalCaps.MAX_TABLE_COLUMNS)
                    .joinToString(" | ") { sanitizePlainText(it.name) }
                append("Columns: ").append(headers).append('\n')
            }
            for (row in illustrativeRows.take(RichProposalCaps.MAX_INLINE_PREVIEW_ROWS)) {
                val line = row.joinToString(" | ") { cell -> cell?.let(::sanitizePlainText) ?: "NULL" }
                append("- ").append(line).append('\n')
            }
        }.trimEnd()
    }

    @Serializable
    @SerialName("SHEET_VIEW")
    data class SheetViewProposal(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val groundingMode: ProposalGroundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
        val evidenceHandle: String? = null,
        val resultHandle: String? = null,
        val sheetName: String? = null,
        val inlinePreviewRowCount: Int = RichProposalCaps.MAX_INLINE_PREVIEW_ROWS,
        val inlineVisibleColumnCount: Int = RichProposalCaps.MAX_INLINE_SHEET_COLS,
        val pageRowSize: Int = RichProposalCaps.MAX_PAGE_ROWS,
        val columns: List<String> = emptyList(),
        val illustrativeRows: List<List<String?>> = emptyList(),
    ) : RichResponseProposal() {
        override fun toPlainMarkdownFallback(): String = buildString {
            append("### ").append(sanitizePlainText(title)).append('\n')
            sheetName?.takeIf { it.isNotBlank() }?.let {
                append("Sheet: ").append(sanitizePlainText(it)).append('\n')
            }
            caption?.takeIf { it.isNotBlank() }?.let {
                append(sanitizePlainText(it)).append('\n')
            }
            if (columns.isNotEmpty()) {
                append("Columns: ")
                    .append(columns.take(RichProposalCaps.MAX_INLINE_SHEET_COLS).joinToString(" | ") { sanitizePlainText(it) })
                    .append('\n')
            }
            for (row in illustrativeRows.take(RichProposalCaps.MAX_INLINE_PREVIEW_ROWS)) {
                val line = row.take(RichProposalCaps.MAX_INLINE_SHEET_COLS)
                    .joinToString(" | ") { cell -> cell?.let(::sanitizePlainText) ?: "NULL" }
                append("- ").append(line).append('\n')
            }
        }.trimEnd()
    }

    @Serializable
    @SerialName("DIAGRAM")
    data class DiagramProposal(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val diagramKind: DiagramKind = DiagramKind.FLOWCHART,
        val groundingMode: ProposalGroundingMode = ProposalGroundingMode.ILLUSTRATIVE,
        val evidenceHandle: String? = null,
        val nodes: List<DiagramNodeProposal> = emptyList(),
        val edges: List<DiagramEdgeProposal> = emptyList(),
    ) : RichResponseProposal() {
        override fun toPlainMarkdownFallback(): String = buildString {
            append("### ").append(sanitizePlainText(title)).append('\n')
            caption?.takeIf { it.isNotBlank() }?.let {
                append(sanitizePlainText(it)).append('\n')
            }
            val labelById = nodes.associate { it.nodeId to sanitizePlainText(it.label) }
            nodes.take(RichProposalCaps.MAX_DIAGRAM_NODES).forEachIndexed { idx, node ->
                val status = node.statusTag?.let { " [${sanitizePlainText(it)}]" }.orEmpty()
                append("${idx + 1}. ").append(sanitizePlainText(node.label)).append(status).append('\n')
            }
            for (edge in edges.take(RichProposalCaps.MAX_DIAGRAM_EDGES)) {
                val from = labelById[edge.fromNodeId] ?: sanitizePlainText(edge.fromNodeId)
                val to = labelById[edge.toNodeId] ?: sanitizePlainText(edge.toNodeId)
                val arrow = if (edge.directed) "->" else "--"
                val edgeNote = edge.label?.takeIf { it.isNotBlank() }?.let { " (${sanitizePlainText(it)})" }.orEmpty()
                append("- ").append(from).append(' ').append(arrow).append(' ').append(to).append(edgeNote).append('\n')
            }
        }.trimEnd()
    }

    @Serializable
    @SerialName("COMPARISON_CALLOUT")
    data class ComparisonCalloutProposal(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val leftHeader: String,
        val rightHeader: String,
        val groundingMode: ProposalGroundingMode = ProposalGroundingMode.ILLUSTRATIVE,
        val evidenceHandle: String? = null,
        val rows: List<ComparisonRowProposal> = emptyList(),
    ) : RichResponseProposal() {
        override fun toPlainMarkdownFallback(): String = buildString {
            append("### ").append(sanitizePlainText(title)).append('\n')
            caption?.takeIf { it.isNotBlank() }?.let {
                append(sanitizePlainText(it)).append('\n')
            }
            val left = sanitizePlainText(leftHeader)
            val right = sanitizePlainText(rightHeader)
            for (row in rows.take(RichProposalCaps.MAX_COMPARISON_ROWS)) {
                append("- **").append(sanitizePlainText(row.criterion)).append("**: ")
                    .append(left).append(" = ").append(sanitizePlainText(row.leftValue))
                    .append(" | ")
                    .append(right).append(" = ").append(sanitizePlainText(row.rightValue))
                    .append('\n')
            }
        }.trimEnd()
    }

    @Serializable
    @SerialName("SOURCE_PREVIEW")
    data class SourcePreviewProposal(
        override val blockId: String,
        override val title: String,
        override val caption: String? = null,
        val evidenceHandle: String,
        val page: Int? = null,
        val highlightOffsets: Utf16Offsets? = null,
    ) : RichResponseProposal() {
        override fun toPlainMarkdownFallback(): String = buildString {
            append("### ").append(sanitizePlainText(title)).append('\n')
            caption?.takeIf { it.isNotBlank() }?.let {
                append(sanitizePlainText(it)).append('\n')
            }
            append("- Source reference: ").append(sanitizePlainText(evidenceHandle))
            page?.let { append(" (p. ").append(it).append(')') }
            append('\n')
        }.trimEnd()
    }
}

@Serializable
data class RichResponseEnvelopeProposal(
    val schemaVersion: Int = RichProposalCaps.SUPPORTED_SCHEMA_VERSION,
    val blocks: List<RichResponseProposal>,
) {
    fun toPlainMarkdownFallback(): String =
        blocks.take(RichProposalCaps.MAX_BLOCKS_PER_TURN)
            .joinToString("\n\n") { it.toPlainMarkdownFallback() }
}

sealed class RichProposalValidationResult {
    data class Valid(val envelope: RichResponseEnvelopeProposal) : RichProposalValidationResult()
    data class Rejected(
        val errorCode: SafeErrorCode,
        val reason: String,
    ) : RichProposalValidationResult()
}

object RichResponseProposalValidator {
    private val strictJson = Json {
        ignoreUnknownKeys = false
        isLenient = false
        allowSpecialFloatingPointValues = false
        encodeDefaults = true
        explicitNulls = false
    }

    private val SAFE_ID_REGEX = Regex("""^[A-Za-z0-9_-]{1,64}$""")
    private val OPAQUE_HANDLE_REGEX = Regex("""^(?:ev|res|ds)_[A-Za-z0-9_-]{1,64}$""")
    private val HTML_TAG_REGEX = Regex("""<\s*/?\s*[A-Za-z!][^>]*>""")
    private val EVENT_ATTR_REGEX = Regex("""\bon(?:load|error|click|mouseover|focus|submit)\s*=""", RegexOption.IGNORE_CASE)
    private val FORBIDDEN_SCHEME_REGEX = Regex(
        """\b(?:javascript|vbscript)\s*:|\bdata:\S|\bdata\s*:\s*(?:[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+[^,\s]*,|[^,\s]*;base64\s*,|,)|\b(?:file|intent|content|https?|wss?|ftp)(?::\S|\s*:\s*//)|\bfile\s*:\s*/""",
        RegexOption.IGNORE_CASE,
    )
    private val RAW_SQL_REGEX = Regex(
        """\b(?:SELECT\s+\*\s+FROM\s+[\w.`"]+|SELECT\s+(?:DISTINCT\s+)?[\w*().`"]+(?:\s+AS\s+\w+)?(?:\s*,\s*[\w*().`"]+(?:\s+AS\s+\w+)?)*\s+FROM\s+[\w.`"]+\s*(?:;|(?:WHERE|JOIN|INNER\s+JOIN|LEFT\s+JOIN|RIGHT\s+JOIN|FULL\s+JOIN|CROSS\s+JOIN|GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT|UNION)\b)|INSERT\s+INTO\s+[\w.`"]+\s*(?:\([^)]*\)\s*)?(?:VALUES\b|SELECT\b|DEFAULT\s+VALUES\b|;)|UPDATE\s+[\w.`"]+\s+SET\s+[\w.`"]+\s*=|DELETE\s+FROM\s+[\w.`"]+\s*(?:;|(?:WHERE|USING|RETURNING)\b)|DROP\s+(?:TABLE|DATABASE|SCHEMA|INDEX|VIEW)\b|ALTER\s+TABLE\s+[\w.`"]+\s*(?:;|(?:ADD|DROP|ALTER|RENAME|MODIFY|COLUMN)\b)|CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[\w.`"]+\s*\(|UNION\s+(?:ALL\s+)?SELECT\b|PRAGMA\s+\w+\s*(?:=|\(|;)|EXEC(?:UTE)?\s+(?:IMMEDIATE\b|\w+\s*(?:\(|;)))""",
        RegexOption.IGNORE_CASE,
    )
    private val FORMULA_EXEC_REGEX = Regex("""^(?:\s*=|\s*@[A-Za-z_]+|\s*[+\-]\s*[A-Za-z_]+\s*[(!|])""")
    private val NON_FINITE_TOKEN_REGEX = Regex("""^(?:[+\-]?(?:NaN|Infinity|Inf))$""", RegexOption.IGNORE_CASE)

    private val FORBIDDEN_OVERRIDE_KEYS = setOf(
        "observedSource",
        "policyEpoch",
        "storageTier",
        "egressPolicy",
        "syncPolicy",
        "isVault",
        "vaultUnlocked",
        "trustLevel",
    )

    fun encodeCanonical(envelope: RichResponseEnvelopeProposal): String =
        strictJson.encodeToString(envelope)

    fun parseAndValidate(rawJson: String): RichProposalValidationResult {
        val utf8Bytes = rawJson.encodeToByteArray()
        if (utf8Bytes.size > RichProposalCaps.MAX_PROPOSAL_JSON_BYTES ||
            utf8Bytes.size > ContractBudgets.CHAT_RESPONSE_BYTES
        ) {
            return RichProposalValidationResult.Rejected(
                SafeErrorCode.QUOTA,
                "Proposal JSON exceeds ${RichProposalCaps.MAX_PROPOSAL_JSON_BYTES} bytes",
            )
        }
        val trimmed = rawJson.trim()
        if (trimmed.isEmpty() || !trimmed.startsWith("{") || !trimmed.endsWith("}")) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Proposal must be a JSON object")
        }

        try {
            StrictProposalJsonScanner(trimmed).verifyRootObject()
        } catch (e: ProposalScanException) {
            return RichProposalValidationResult.Rejected(e.errorCode, e.reason)
        }

        val decoded = try {
            strictJson.decodeFromString(RichResponseEnvelopeProposal.serializer(), trimmed)
        } catch (e: Exception) {
            return RichProposalValidationResult.Rejected(
                SafeErrorCode.INVALID_INPUT,
                "Schema decode rejected: ${e.message?.take(120) ?: "invalid"}",
            )
        }

        return validate(decoded)
    }

    fun validate(envelope: RichResponseEnvelopeProposal): RichProposalValidationResult {
        if (envelope.schemaVersion != RichProposalCaps.SUPPORTED_SCHEMA_VERSION) {
            return RichProposalValidationResult.Rejected(
                SafeErrorCode.INVALID_INPUT,
                "Unsupported schemaVersion: ${envelope.schemaVersion}",
            )
        }
        if (envelope.blocks.isEmpty()) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Proposal blocks must not be empty")
        }
        if (envelope.blocks.size > RichProposalCaps.MAX_BLOCKS_PER_TURN) {
            return RichProposalValidationResult.Rejected(
                SafeErrorCode.QUOTA,
                "Block count ${envelope.blocks.size} exceeds ${RichProposalCaps.MAX_BLOCKS_PER_TURN}",
            )
        }

        val seenBlockIds = HashSet<String>(envelope.blocks.size)
        for (block in envelope.blocks) {
            checkId(block.blockId, "blockId")?.let { return it }
            if (!seenBlockIds.add(block.blockId)) {
                return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Duplicate blockId: ${block.blockId}")
            }
            checkText(block.title, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "title", allowBlank = false)?.let { return it }
            block.caption?.let { cap ->
                checkText(cap, RichProposalCaps.MAX_CAPTION_CHARS, "caption", allowBlank = true)?.let { return it }
            }
            validateBlock(block)?.let { return it }
        }

        val canonicalBytes = runCatching { encodeCanonical(envelope).encodeToByteArray().size }
            .getOrDefault(RichProposalCaps.MAX_PROPOSAL_JSON_BYTES + 1)
        if (canonicalBytes > RichProposalCaps.MAX_PROPOSAL_JSON_BYTES) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Encoded proposal exceeds 16 KiB")
        }

        return RichProposalValidationResult.Valid(envelope)
    }

    private fun validateBlock(block: RichResponseProposal): RichProposalValidationResult.Rejected? =
        when (block) {
            is RichResponseProposal.KpiMetricsProposal -> validateKpi(block)
            is RichResponseProposal.ChartProposal -> validateChart(block)
            is RichResponseProposal.DataTableProposal -> validateTable(block)
            is RichResponseProposal.SheetViewProposal -> validateSheet(block)
            is RichResponseProposal.DiagramProposal -> validateDiagram(block)
            is RichResponseProposal.ComparisonCalloutProposal -> validateComparison(block)
            is RichResponseProposal.SourcePreviewProposal -> validateSourcePreview(block)
        }

    private fun validateKpi(block: RichResponseProposal.KpiMetricsProposal): RichProposalValidationResult.Rejected? {
        if (block.tiles.size > RichProposalCaps.MAX_KPI_TILES) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "KPI tiles exceed ${RichProposalCaps.MAX_KPI_TILES}")
        }
        block.evidenceHandle?.let { h -> checkOpaqueHandle(h, "evidenceHandle")?.let { return it } }
        block.resultHandle?.let { h -> checkOpaqueHandle(h, "resultHandle")?.let { return it } }

        if (block.groundingMode == ProposalGroundingMode.EXACT_BIG_DECIMAL) {
            if (block.resultHandle == null && block.evidenceHandle == null) {
                return RichProposalValidationResult.Rejected(
                    SafeErrorCode.INVALID_INPUT,
                    "EXACT_BIG_DECIMAL KPI block requires an opaque handle",
                )
            }
            if (block.tiles.any { it.illustrativeValue != null }) {
                return RichProposalValidationResult.Rejected(
                    SafeErrorCode.INVALID_INPUT,
                    "EXACT_BIG_DECIMAL KPI block cannot specify inline illustrative numbers",
                )
            }
        } else if (block.tiles.isEmpty()) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Illustrative KPI block requires tiles")
        }

        for (tile in block.tiles) {
            checkText(tile.label, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "tile.label", allowBlank = false)?.let { return it }
            tile.metricKey?.let { mk -> checkId(mk, "tile.metricKey")?.let { return it } }
            tile.illustrativeValue?.let { iv -> checkFiniteDecimal(iv, "tile.illustrativeValue")?.let { return it } }
            tile.unitOrCurrency?.let { u -> checkText(u, 32, "tile.unitOrCurrency", allowBlank = false)?.let { return it } }
            tile.deltaLabel?.let { d -> checkText(d, 64, "tile.deltaLabel", allowBlank = false)?.let { return it } }
        }
        return null
    }

    private fun validateChart(block: RichResponseProposal.ChartProposal): RichProposalValidationResult.Rejected? {
        if (block.series.size > RichProposalCaps.MAX_CHART_SERIES) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Chart series exceed ${RichProposalCaps.MAX_CHART_SERIES}")
        }
        val totalPoints = block.series.sumOf { it.points.size }
        if (totalPoints > RichProposalCaps.MAX_CHART_POINTS ||
            block.series.any { it.points.size > RichProposalCaps.MAX_CHART_POINTS }
        ) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Chart points exceed ${RichProposalCaps.MAX_CHART_POINTS}")
        }
        block.evidenceHandle?.let { h -> checkOpaqueHandle(h, "evidenceHandle")?.let { return it } }
        block.resultHandle?.let { h -> checkOpaqueHandle(h, "resultHandle")?.let { return it } }
        block.xAxisLabel?.let { x -> checkText(x, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "xAxisLabel", allowBlank = false)?.let { return it } }
        block.yAxisLabel?.let { y -> checkText(y, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "yAxisLabel", allowBlank = false)?.let { return it } }

        if (block.groundingMode == ProposalGroundingMode.EXACT_BIG_DECIMAL) {
            if (block.resultHandle == null && block.evidenceHandle == null) {
                return RichProposalValidationResult.Rejected(
                    SafeErrorCode.INVALID_INPUT,
                    "EXACT_BIG_DECIMAL chart requires an opaque handle",
                )
            }
            if (block.series.any { it.points.isNotEmpty() }) {
                return RichProposalValidationResult.Rejected(
                    SafeErrorCode.INVALID_INPUT,
                    "EXACT_BIG_DECIMAL chart cannot specify inline illustrative points",
                )
            }
        } else if (block.series.isEmpty() || block.series.all { it.points.isEmpty() }) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Illustrative chart requires points")
        }

        for (s in block.series) {
            checkText(s.seriesName, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "seriesName", allowBlank = false)?.let { return it }
            s.unitOrCurrency?.let { u -> checkText(u, 32, "unitOrCurrency", allowBlank = false)?.let { return it } }
            for (pt in s.points) {
                checkText(pt.label, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "point.label", allowBlank = false)?.let { return it }
                checkFiniteDecimal(pt.illustrativeValue, "point.illustrativeValue")?.let { return it }
                pt.secondaryIllustrativeValue?.let { sv ->
                    checkFiniteDecimal(sv, "point.secondaryIllustrativeValue")?.let { return it }
                }
            }
        }
        return null
    }

    private fun validateTable(block: RichResponseProposal.DataTableProposal): RichProposalValidationResult.Rejected? {
        if (block.inlinePreviewRowCount < 1) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "inlinePreviewRowCount must be >= 1")
        }
        if (block.inlinePreviewRowCount > RichProposalCaps.MAX_INLINE_PREVIEW_ROWS) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "inlinePreviewRowCount exceeds ${RichProposalCaps.MAX_INLINE_PREVIEW_ROWS}")
        }
        if (block.pageRowSize < 1) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "pageRowSize must be >= 1")
        }
        if (block.pageRowSize > RichProposalCaps.MAX_PAGE_ROWS) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "pageRowSize exceeds ${RichProposalCaps.MAX_PAGE_ROWS}")
        }
        if (block.columns.size > RichProposalCaps.MAX_TABLE_COLUMNS) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "columns exceed ${RichProposalCaps.MAX_TABLE_COLUMNS}")
        }
        if (block.illustrativeRows.size > RichProposalCaps.MAX_PAGE_ROWS) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "illustrativeRows exceed ${RichProposalCaps.MAX_PAGE_ROWS}")
        }
        block.evidenceHandle?.let { h -> checkOpaqueHandle(h, "evidenceHandle")?.let { return it } }
        block.resultHandle?.let { h -> checkOpaqueHandle(h, "resultHandle")?.let { return it } }

        if (block.groundingMode == ProposalGroundingMode.EXACT_BIG_DECIMAL) {
            if (block.resultHandle == null && block.evidenceHandle == null) {
                return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "EXACT_BIG_DECIMAL table requires an opaque handle")
            }
            if (block.illustrativeRows.isNotEmpty()) {
                return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "EXACT_BIG_DECIMAL table cannot embed illustrativeRows")
            }
        }

        for (col in block.columns) {
            checkText(col.name, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "column.name", allowBlank = false)?.let { return it }
        }
        for (row in block.illustrativeRows) {
            if (row.size > RichProposalCaps.MAX_TABLE_COLUMNS) {
                return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Row width exceeds ${RichProposalCaps.MAX_TABLE_COLUMNS}")
            }
            if (block.columns.isNotEmpty() && row.size != block.columns.size) {
                return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Row cell count must match columns")
            }
            for (cell in row) {
                if (cell != null) {
                    checkText(cell, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "table.cell", allowBlank = true)?.let { return it }
                }
            }
        }
        return null
    }

    private fun validateSheet(block: RichResponseProposal.SheetViewProposal): RichProposalValidationResult.Rejected? {
        if (block.inlinePreviewRowCount < 1 || block.inlineVisibleColumnCount < 1 || block.pageRowSize < 1) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Sheet bounds must be >= 1")
        }
        if (block.inlinePreviewRowCount > RichProposalCaps.MAX_INLINE_PREVIEW_ROWS) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Sheet preview rows exceed ${RichProposalCaps.MAX_INLINE_PREVIEW_ROWS}")
        }
        if (block.inlineVisibleColumnCount > RichProposalCaps.MAX_INLINE_SHEET_COLS) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Sheet inline cols exceed ${RichProposalCaps.MAX_INLINE_SHEET_COLS}")
        }
        if (block.pageRowSize > RichProposalCaps.MAX_PAGE_ROWS) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Sheet pageRowSize exceeds ${RichProposalCaps.MAX_PAGE_ROWS}")
        }
        if (block.columns.size > RichProposalCaps.MAX_TABLE_COLUMNS) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Sheet columns exceed ${RichProposalCaps.MAX_TABLE_COLUMNS}")
        }
        if (block.illustrativeRows.size > RichProposalCaps.MAX_PAGE_ROWS) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Sheet rows exceed ${RichProposalCaps.MAX_PAGE_ROWS}")
        }
        block.evidenceHandle?.let { h -> checkOpaqueHandle(h, "evidenceHandle")?.let { return it } }
        block.resultHandle?.let { h -> checkOpaqueHandle(h, "resultHandle")?.let { return it } }
        block.sheetName?.let { sn -> checkText(sn, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "sheetName", allowBlank = false)?.let { return it } }

        if (block.groundingMode == ProposalGroundingMode.EXACT_BIG_DECIMAL) {
            if (block.resultHandle == null && block.evidenceHandle == null) {
                return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "EXACT_BIG_DECIMAL sheet requires an opaque handle")
            }
            if (block.illustrativeRows.isNotEmpty()) {
                return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "EXACT_BIG_DECIMAL sheet cannot embed illustrativeRows")
            }
        }
        for (col in block.columns) {
            checkText(col, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "sheet.column", allowBlank = false)?.let { return it }
        }
        for (row in block.illustrativeRows) {
            if (row.size > RichProposalCaps.MAX_TABLE_COLUMNS) {
                return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Sheet row width exceeds ${RichProposalCaps.MAX_TABLE_COLUMNS}")
            }
            if (block.columns.isNotEmpty() && row.size != block.columns.size) {
                return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Sheet row cell count must match columns")
            }
            for (cell in row) {
                if (cell != null) {
                    checkText(cell, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "sheet.cell", allowBlank = true)?.let { return it }
                }
            }
        }
        return null
    }

    private fun validateDiagram(block: RichResponseProposal.DiagramProposal): RichProposalValidationResult.Rejected? {
        if (block.nodes.isEmpty()) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Diagram requires >= 1 node")
        }
        if (block.nodes.size > RichProposalCaps.MAX_DIAGRAM_NODES) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Diagram nodes exceed ${RichProposalCaps.MAX_DIAGRAM_NODES}")
        }
        if (block.edges.size > RichProposalCaps.MAX_DIAGRAM_EDGES) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Diagram edges exceed ${RichProposalCaps.MAX_DIAGRAM_EDGES}")
        }
        block.evidenceHandle?.let { h -> checkOpaqueHandle(h, "evidenceHandle")?.let { return it } }

        val nodeIds = HashSet<String>(block.nodes.size)
        for (node in block.nodes) {
            checkId(node.nodeId, "node.nodeId")?.let { return it }
            if (!nodeIds.add(node.nodeId)) {
                return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Duplicate nodeId: ${node.nodeId}")
            }
            checkText(node.label, RichProposalCaps.MAX_DIAGRAM_LABEL_CHARS, "node.label", allowBlank = false)?.let { return it }
            node.statusTag?.let { st -> checkText(st, 32, "node.statusTag", allowBlank = false)?.let { return it } }
        }
        for (edge in block.edges) {
            if (edge.fromNodeId !in nodeIds || edge.toNodeId !in nodeIds) {
                return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Diagram edge references unknown node")
            }
            edge.label?.let { el ->
                checkText(el, RichProposalCaps.MAX_DIAGRAM_LABEL_CHARS, "edge.label", allowBlank = false)?.let { return it }
            }
        }
        return null
    }

    private fun validateComparison(block: RichResponseProposal.ComparisonCalloutProposal): RichProposalValidationResult.Rejected? {
        if (block.rows.isEmpty()) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Comparison callout requires >= 1 row")
        }
        if (block.rows.size > RichProposalCaps.MAX_COMPARISON_ROWS) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "Comparison rows exceed ${RichProposalCaps.MAX_COMPARISON_ROWS}")
        }
        block.evidenceHandle?.let { h -> checkOpaqueHandle(h, "evidenceHandle")?.let { return it } }
        checkText(block.leftHeader, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "leftHeader", allowBlank = false)?.let { return it }
        checkText(block.rightHeader, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "rightHeader", allowBlank = false)?.let { return it }
        for (row in block.rows) {
            checkText(row.criterion, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "row.criterion", allowBlank = false)?.let { return it }
            checkText(row.leftValue, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "row.leftValue", allowBlank = false)?.let { return it }
            checkText(row.rightValue, RichProposalCaps.MAX_TITLE_LABEL_CHARS, "row.rightValue", allowBlank = false)?.let { return it }
        }
        return null
    }

    private fun validateSourcePreview(block: RichResponseProposal.SourcePreviewProposal): RichProposalValidationResult.Rejected? {
        checkOpaqueHandle(block.evidenceHandle, "evidenceHandle")?.let { return it }
        if (block.page != null && block.page !in 1..100_000) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "page out of bounds")
        }
        return null
    }

    private fun checkId(value: String, field: String): RichProposalValidationResult.Rejected? {
        if (value.length > RichProposalCaps.MAX_ID_CHARS) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "$field exceeds ${RichProposalCaps.MAX_ID_CHARS} chars")
        }
        if (!SAFE_ID_REGEX.matches(value)) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Invalid identifier for $field")
        }
        return null
    }

    private fun checkOpaqueHandle(value: String, field: String): RichProposalValidationResult.Rejected? {
        if (!OPAQUE_HANDLE_REGEX.matches(value)) {
            return RichProposalValidationResult.Rejected(
                SafeErrorCode.INVALID_INPUT,
                "$field must be an opaque handle (ev_*, res_*, ds_*)",
            )
        }
        return null
    }

    private fun checkFiniteDecimal(value: String, field: String): RichProposalValidationResult.Rejected? {
        val trimmed = value.trim()
        if (trimmed.isEmpty() || trimmed.length > 64 || NON_FINITE_TOKEN_REGEX.matches(trimmed)) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Non-finite or invalid decimal in $field")
        }
        if (runCatching { BigDecimal(trimmed) }.isFailure) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Invalid BigDecimal string in $field")
        }
        return null
    }

    private fun checkText(
        value: String,
        maxChars: Int,
        field: String,
        allowBlank: Boolean,
    ): RichProposalValidationResult.Rejected? {
        if (!allowBlank && value.isBlank()) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "$field must not be blank")
        }
        if (value.length > maxChars) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.QUOTA, "$field exceeds $maxChars chars")
        }
        if (NON_FINITE_TOKEN_REGEX.matches(value.trim())) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Non-finite token in $field")
        }
        if (value.any { it.code < 0x20 && it != '\n' && it != '\t' }) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "Control char in $field")
        }
        if (HTML_TAG_REGEX.containsMatchIn(value) || EVENT_ATTR_REGEX.containsMatchIn(value)) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "HTML or script tag rejected in $field")
        }
        if (FORBIDDEN_SCHEME_REGEX.containsMatchIn(value)) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "URL scheme rejected in $field")
        }
        if (RAW_SQL_REGEX.containsMatchIn(value) || FORMULA_EXEC_REGEX.containsMatchIn(value)) {
            return RichProposalValidationResult.Rejected(SafeErrorCode.INVALID_INPUT, "SQL or formula payload rejected in $field")
        }
        return null
    }

    private class ProposalScanException(val errorCode: SafeErrorCode, val reason: String) : RuntimeException(reason)

    private class StrictProposalJsonScanner(private val src: String) {
        private var pos = 0

        fun verifyRootObject() {
            skipWs()
            scanObject(depth = 1)
            skipWs()
            if (pos != src.length) {
                throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Trailing tokens after root object")
            }
        }

        private fun scanValue(depth: Int) {
            if (depth > RichProposalCaps.MAX_JSON_DEPTH) {
                throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "JSON depth exceeds ${RichProposalCaps.MAX_JSON_DEPTH}")
            }
            skipWs()
            if (pos >= src.length) throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Unexpected EOF")
            when (src[pos]) {
                '{' -> scanObject(depth)
                '[' -> scanArray(depth)
                '"' -> scanString()
                't', 'f' -> scanBoolean()
                'n' -> scanNull()
                '-', in '0'..'9' -> scanNumber()
                else -> throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Invalid JSON value token")
            }
        }

        private fun scanObject(depth: Int) {
            expect('{')
            skipWs()
            if (peek() == '}') {
                pos++
                return
            }
            val keys = HashSet<String>()
            while (true) {
                skipWs()
                if (peek() != '"') throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Expected string key")
                val key = scanString()
                if (!keys.add(key)) {
                    throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Duplicate JSON key: $key")
                }
                if (key in FORBIDDEN_OVERRIDE_KEYS) {
                    throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Forbidden provenance override key: $key")
                }
                skipWs()
                expect(':')
                scanValue(depth + 1)
                skipWs()
                when (peek()) {
                    ',' -> pos++
                    '}' -> {
                        pos++
                        return
                    }
                    else -> throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Expected ',' or '}'")
                }
            }
        }

        private fun scanArray(depth: Int) {
            expect('[')
            skipWs()
            if (peek() == ']') {
                pos++
                return
            }
            var count = 0
            while (true) {
                count++
                if (count > RichProposalCaps.MAX_RAW_ARRAY_ELEMENTS) {
                    throw ProposalScanException(SafeErrorCode.QUOTA, "Array exceeds ${RichProposalCaps.MAX_RAW_ARRAY_ELEMENTS} elements")
                }
                scanValue(depth + 1)
                skipWs()
                when (peek()) {
                    ',' -> pos++
                    ']' -> {
                        pos++
                        return
                    }
                    else -> throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Expected ',' or ']'")
                }
            }
        }

        private fun scanString(): String {
            expect('"')
            val sb = StringBuilder()
            while (pos < src.length) {
                val ch = src[pos++]
                when (ch) {
                    '"' -> return sb.toString()
                    '\\' -> {
                        if (pos >= src.length) throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Unterminated escape")
                        when (val esc = src[pos++]) {
                            '"', '\\', '/' -> sb.append(esc)
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (pos + 4 > src.length) throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Short unicode escape")
                                val code = src.substring(pos, pos + 4).toIntOrNull(16)
                                    ?: throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Bad unicode escape")
                                sb.append(code.toChar())
                                pos += 4
                            }
                            else -> throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Invalid escape")
                        }
                    }
                    else -> {
                        if (ch.code < 0x20) throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Unescaped control char")
                        sb.append(ch)
                    }
                }
            }
            throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Unterminated string")
        }

        private fun scanBoolean() {
            if (src.startsWith("true", pos)) {
                pos += 4
            } else if (src.startsWith("false", pos)) {
                pos += 5
            } else {
                throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Invalid boolean")
            }
        }

        private fun scanNull() {
            if (src.startsWith("null", pos)) {
                pos += 4
            } else {
                throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Invalid null")
            }
        }

        private fun scanNumber() {
            val start = pos
            if (src[pos] == '-') pos++
            if (pos >= src.length || src[pos] !in '0'..'9') {
                throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Invalid number")
            }
            if (src[pos] == '0' && pos + 1 < src.length && src[pos + 1] in '0'..'9') {
                throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Leading zero in number")
            }
            while (pos < src.length && src[pos] in '0'..'9') pos++
            if (pos < src.length && src[pos] == '.') {
                pos++
                if (pos >= src.length || src[pos] !in '0'..'9') {
                    throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Invalid fractional number")
                }
                while (pos < src.length && src[pos] in '0'..'9') pos++
            }
            if (pos < src.length && (src[pos] == 'e' || src[pos] == 'E')) {
                pos++
                if (pos < src.length && (src[pos] == '+' || src[pos] == '-')) pos++
                if (pos >= src.length || src[pos] !in '0'..'9') {
                    throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Invalid exponent")
                }
                while (pos < src.length && src[pos] in '0'..'9') pos++
            }
            val raw = src.substring(start, pos)
            if (runCatching { BigDecimal(raw) }.isFailure) {
                throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Numeric overflow or malformed number")
            }
        }

        private fun skipWs() {
            while (pos < src.length && (src[pos] == ' ' || src[pos] == '\t' || src[pos] == '\r' || src[pos] == '\n')) {
                pos++
            }
        }

        private fun peek(): Char = if (pos < src.length) src[pos] else '\u0000'

        private fun expect(c: Char) {
            if (pos >= src.length || src[pos] != c) {
                throw ProposalScanException(SafeErrorCode.INVALID_INPUT, "Expected '$c'")
            }
            pos++
        }
    }
}

private val STRIP_HTML_BLOCK_REGEX = Regex("""<\s*(script|style)\b[^>]*>[\s\S]*?<\s*/\s*\1\s*>""", RegexOption.IGNORE_CASE)
private val STRIP_HTML_TAG_REGEX = Regex("""<\s*/?\s*[A-Za-z!][^>]*>""")
private val STRIP_SCHEME_URL_REGEX = Regex(
    """\b(?:javascript|vbscript)\s*:\s*\S*|\bdata:\S+|\bdata\s*:\s*(?:[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+[^,\s]*,\S*|[^,\s]*;base64\s*,\S*|,\S*)|\b(?:file|intent|content|https?|wss?|ftp)(?::\S+|\s*:\s*//\S*)|\bfile\s*:\s*/\S*""",
    RegexOption.IGNORE_CASE,
)

private fun sanitizePlainText(raw: String): String =
    raw
        .replace(STRIP_HTML_BLOCK_REGEX, "")
        .replace(STRIP_HTML_TAG_REGEX, "")
        .replace(STRIP_SCHEME_URL_REGEX, "[redacted-link]")
        .replace(Regex("""[\u0000-\u001F]"""), " ")
        .replace(Regex("""\s+"""), " ")
        .trim()
        .let { cleaned ->
            if (cleaned.isNotEmpty() && cleaned[0] in setOf('=', '@')) "'$cleaned" else cleaned
        }
