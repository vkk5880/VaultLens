package com.vaultlens.core.contracts

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RichResponseProposalTest {

    @Test
    fun `valid v1 proposals across all 7 block kinds parse cleanly and round-trip deterministically`() {
        val envelope = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.KpiMetricsProposal(
                    blockId = "kpi_q3",
                    title = "Q3 Spend Summary",
                    caption = "Deterministic ledger metrics",
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = "ev_0_2",
                    resultHandle = "res_q3_kpi",
                    tiles = listOf(
                        KpiTileProposal(
                            label = "Total Spend",
                            metricKey = "total",
                            unitOrCurrency = "USD",
                            deltaLabel = "-4.2%",
                        ),
                        KpiTileProposal(
                            label = "Row Count",
                            metricKey = "rowCount",
                        ),
                    ),
                ),
                RichResponseProposal.ChartProposal(
                    blockId = "chart_cat",
                    title = "Spend by Category",
                    caption = "Grouped by expense category",
                    geometry = ChartGeometryKind.HORIZONTAL_BAR,
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = "ev_0_2",
                    resultHandle = "res_q3_chart",
                    xAxisLabel = "Amount (USD)",
                    yAxisLabel = "Category",
                ),
                RichResponseProposal.DataTableProposal(
                    blockId = "tbl_q3",
                    title = "Category Breakdown Table",
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = "ev_0_2",
                    resultHandle = "res_q3_table",
                    inlinePreviewRowCount = 8,
                    pageRowSize = 100,
                    columns = listOf(
                        TableColumnProposal("Category", TableColumnTypeHint.TEXT),
                        TableColumnProposal("Amount", TableColumnTypeHint.MONEY),
                    ),
                ),
                RichResponseProposal.SheetViewProposal(
                    blockId = "sheet_q3",
                    title = "Ledger Explorer",
                    groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                    evidenceHandle = "ev_0_2",
                    resultHandle = "ds_q3_sheet",
                    sheetName = "Ledger_Q3",
                    inlinePreviewRowCount = 8,
                    inlineVisibleColumnCount = 6,
                    pageRowSize = 100,
                    columns = listOf("Date", "Category", "Amount"),
                ),
                RichResponseProposal.DiagramProposal(
                    blockId = "diag_flow",
                    title = "Approval Workflow",
                    diagramKind = DiagramKind.FLOWCHART,
                    groundingMode = ProposalGroundingMode.ILLUSTRATIVE,
                    nodes = listOf(
                        DiagramNodeProposal("n1", "Submit Receipt", "READY"),
                        DiagramNodeProposal("n2", "Manager Review", "PENDING"),
                        DiagramNodeProposal("n3", "Ledger Posted", "DONE"),
                    ),
                    edges = listOf(
                        DiagramEdgeProposal("n1", "n2", "validates", directed = true),
                        DiagramEdgeProposal("n2", "n3", "approves", directed = true),
                    ),
                ),
                RichResponseProposal.ComparisonCalloutProposal(
                    blockId = "cmp_routes",
                    title = "Local vs Cloud Hybrid",
                    leftHeader = "On-Device Nano",
                    rightHeader = "Sanitize & Cloud",
                    groundingMode = ProposalGroundingMode.ILLUSTRATIVE,
                    rows = listOf(
                        ComparisonRowProposal("Egress", "Zero bytes", "Redacted question only"),
                        ComparisonRowProposal("Offline", "Full support", "Requires connectivity"),
                    ),
                ),
                RichResponseProposal.SourcePreviewProposal(
                    blockId = "src_note",
                    title = "Receipt Policy Note",
                    caption = "Highlighted policy excerpt",
                    evidenceHandle = "ev_1_1",
                    page = 2,
                    highlightOffsets = Utf16Offsets(10, 42),
                ),
            ),
        )

        val encoded1 = RichResponseProposalValidator.encodeCanonical(envelope)
        val parsed = RichResponseProposalValidator.parseAndValidate(encoded1)
        assertTrue("Expected valid parse result, got $parsed", parsed is RichProposalValidationResult.Valid)
        val roundTripped = (parsed as RichProposalValidationResult.Valid).envelope
        assertEquals(envelope, roundTripped)
        assertEquals(encoded1, RichResponseProposalValidator.encodeCanonical(roundTripped))
    }

    @Test
    fun `rejects unsupported schemaVersion, unknown block types, unknown keys, and duplicate keys`() {
        val wrongVersion = """{"schemaVersion":2,"blocks":[{"kind":"SOURCE_PREVIEW","blockId":"b1","title":"T","evidenceHandle":"ev_0_1"}]}"""
        assertRejectedWith(wrongVersion, SafeErrorCode.INVALID_INPUT)

        val unknownKind = """{"schemaVersion":1,"blocks":[{"kind":"WEBVIEW_WIDGET","blockId":"b1","title":"T"}]}"""
        assertRejectedWith(unknownKind, SafeErrorCode.INVALID_INPUT)

        val duplicateKey = """{"schemaVersion":1,"schemaVersion":1,"blocks":[{"kind":"SOURCE_PREVIEW","blockId":"b1","title":"T","evidenceHandle":"ev_0_1"}]}"""
        assertRejectedWith(duplicateKey, SafeErrorCode.INVALID_INPUT)

        val provenanceOverride = """{"schemaVersion":1,"blocks":[{"kind":"SOURCE_PREVIEW","blockId":"b1","title":"T","evidenceHandle":"ev_0_1","observedSource":"ON_DEVICE"}]}"""
        assertRejectedWith(provenanceOverride, SafeErrorCode.INVALID_INPUT)

        val rawUuidInsteadOfOpaqueHandle = """{"schemaVersion":1,"blocks":[{"kind":"SOURCE_PREVIEW","blockId":"b1","title":"T","evidenceHandle":"11111111-1111-4111-8111-111111111111"}]}"""
        assertRejectedWith(rawUuidInsteadOfOpaqueHandle, SafeErrorCode.INVALID_INPUT)
    }

    @Test
    fun `enforces hard resource caps on block count, chart points, table page rows, and diagram nodes`() {
        val thirteenBlocks = (1..13).map { i ->
            RichResponseProposal.SourcePreviewProposal(
                blockId = "b_$i",
                title = "Source $i",
                evidenceHandle = "ev_${i}_1",
            )
        }
        val tooManyBlocksRes = RichResponseProposalValidator.validate(
            RichResponseEnvelopeProposal(schemaVersion = 1, blocks = thirteenBlocks)
        )
        assertTrue(tooManyBlocksRes is RichProposalValidationResult.Rejected)
        assertEquals(SafeErrorCode.QUOTA, (tooManyBlocksRes as RichProposalValidationResult.Rejected).errorCode)

        val fiftyOnePoints = (1..51).map { i ->
            ChartPointProposal(label = "P$i", illustrativeValue = "$i.00")
        }
        val tooManyChartPoints = RichResponseProposalValidator.validate(
            RichResponseEnvelopeProposal(
                schemaVersion = 1,
                blocks = listOf(
                    RichResponseProposal.ChartProposal(
                        blockId = "c1",
                        title = "Over Cap Chart",
                        groundingMode = ProposalGroundingMode.ILLUSTRATIVE,
                        series = listOf(ChartSeriesProposal("Series A", "USD", fiftyOnePoints)),
                    )
                ),
            )
        )
        assertEquals(SafeErrorCode.QUOTA, (tooManyChartPoints as RichProposalValidationResult.Rejected).errorCode)

        val tooManyPageRows = RichResponseProposalValidator.validate(
            RichResponseEnvelopeProposal(
                schemaVersion = 1,
                blocks = listOf(
                    RichResponseProposal.DataTableProposal(
                        blockId = "t1",
                        title = "Over Cap Table",
                        groundingMode = ProposalGroundingMode.EXACT_BIG_DECIMAL,
                        resultHandle = "res_tbl_1",
                        inlinePreviewRowCount = 8,
                        pageRowSize = 101,
                    )
                ),
            )
        )
        assertEquals(SafeErrorCode.QUOTA, (tooManyPageRows as RichProposalValidationResult.Rejected).errorCode)

        val twentyFiveNodes = (1..25).map { i -> DiagramNodeProposal("n$i", "Node $i") }
        val tooManyNodes = RichResponseProposalValidator.validate(
            RichResponseEnvelopeProposal(
                schemaVersion = 1,
                blocks = listOf(
                    RichResponseProposal.DiagramProposal(
                        blockId = "d1",
                        title = "Over Cap Diagram",
                        nodes = twentyFiveNodes,
                    )
                ),
            )
        )
        assertEquals(SafeErrorCode.QUOTA, (tooManyNodes as RichProposalValidationResult.Rejected).errorCode)

        val oversizedJson = """{"schemaVersion":1,"blocks":[{"kind":"SOURCE_PREVIEW","blockId":"b1","title":"T","caption":"${"a".repeat(17_000)}","evidenceHandle":"ev_0_1"}]}"""
        assertRejectedWith(oversizedJson, SafeErrorCode.QUOTA)
    }

    @Test
    fun `rejects NaN, Infinity, HTML or script tags, URL schemes, and raw SQL or formula payloads`() {
        val rawNanJson = """{"schemaVersion":1,"blocks":[{"kind":"CHART","blockId":"c1","title":"Bad","value":NaN}]}"""
        assertRejectedWith(rawNanJson, SafeErrorCode.INVALID_INPUT)

        val stringInfinity = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.KpiMetricsProposal(
                    blockId = "k1",
                    title = "Bad Metric",
                    groundingMode = ProposalGroundingMode.ILLUSTRATIVE,
                    tiles = listOf(KpiTileProposal(label = "Inf", illustrativeValue = "Infinity")),
                )
            ),
        )
        assertEquals(
            SafeErrorCode.INVALID_INPUT,
            (RichResponseProposalValidator.validate(stringInfinity) as RichProposalValidationResult.Rejected).errorCode,
        )

        val scriptTag = """{"schemaVersion":1,"blocks":[{"kind":"COMPARISON_CALLOUT","blockId":"c1","title":"<script>alert(1)</script>","leftHeader":"A","rightHeader":"B","rows":[{"criterion":"C","leftValue":"1","rightValue":"2"}]}]}"""
        assertRejectedWith(scriptTag, SafeErrorCode.INVALID_INPUT)

        for (scheme in listOf("javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "intent://scan", "content://contacts", "https://evil.example/pixel.png", "http://127.0.0.1:8080")) {
            val urlJson = """{"schemaVersion":1,"blocks":[{"kind":"SOURCE_PREVIEW","blockId":"s1","title":"Link $scheme","evidenceHandle":"ev_0_1"}]}"""
            assertRejectedWith(urlJson, SafeErrorCode.INVALID_INPUT)
        }

        val sqlPayload = """{"schemaVersion":1,"blocks":[{"kind":"DATA_TABLE","blockId":"t1","title":"SELECT * FROM normal_records","groundingMode":"EXACT_BIG_DECIMAL","resultHandle":"res_1"}]}"""
        assertRejectedWith(sqlPayload, SafeErrorCode.INVALID_INPUT)

        val sqlWherePayload = """{"schemaVersion":1,"blocks":[{"kind":"DATA_TABLE","blockId":"t1","title":"DELETE FROM normal_records WHERE 1=1","groundingMode":"EXACT_BIG_DECIMAL","resultHandle":"res_1"}]}"""
        assertRejectedWith(sqlWherePayload, SafeErrorCode.INVALID_INPUT)

        val naturalEnglish = """{"schemaVersion":1,"blocks":[{"kind":"SOURCE_PREVIEW","blockId":"s2","title":"Select items from Q3 report","caption":"Delete from archive after review","evidenceHandle":"ev_0_1"}]}"""
        val naturalResult = RichResponseProposalValidator.parseAndValidate(naturalEnglish)
        assertTrue("Expected natural English to pass, got $naturalResult", naturalResult is RichProposalValidationResult.Valid)

        val formulaPayload = """{"schemaVersion":1,"blocks":[{"kind":"KPI_METRICS","blockId":"k1","title":"=SUM(A1:A10)","groundingMode":"ILLUSTRATIVE","tiles":[{"label":"Metric","illustrativeValue":"10"}]}]}"""
        assertRejectedWith(formulaPayload, SafeErrorCode.INVALID_INPUT)
    }

    @Test
    fun `toPlainMarkdownFallback emits safe readable text stripping active tags and schemes`() {
        val envelope = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.KpiMetricsProposal(
                    blockId = "k1",
                    title = "Quarterly KPIs <script>bad()</script>",
                    caption = "Summary https://example.com/track",
                    groundingMode = ProposalGroundingMode.ILLUSTRATIVE,
                    tiles = listOf(
                        KpiTileProposal(label = "Net Margin", illustrativeValue = "18.5", unitOrCurrency = "%"),
                    ),
                ),
                RichResponseProposal.DiagramProposal(
                    blockId = "d1",
                    title = "Sync Pipeline",
                    nodes = listOf(
                        DiagramNodeProposal("n1", "Seal Envelope"),
                        DiagramNodeProposal("n2", "Commit Outbox"),
                    ),
                    edges = listOf(DiagramEdgeProposal("n1", "n2", "writes")),
                ),
            ),
        )

        val fallback = envelope.toPlainMarkdownFallback()
        assertTrue(fallback.contains("Quarterly KPIs"))
        assertTrue(fallback.contains("Net Margin: 18.5 %"))
        assertTrue(fallback.contains("Sync Pipeline"))
        assertTrue(fallback.contains("1. Seal Envelope"))
        assertTrue(fallback.contains("Seal Envelope -> Commit Outbox (writes)"))
        assertFalse(fallback.contains("<script>"))
        assertFalse(fallback.contains("https://"))
    }

    @Test
    fun `allows natural English colon labels while rejecting dangerous URL schemes and mismatched sheet rows`() {
        val safeLabelsEnvelope = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.ComparisonCalloutProposal(
                    blockId = "cmp_labels",
                    title = "Data: Q3 Actuals",
                    caption = "File: receipt_2026.pdf",
                    leftHeader = "Content: Marketing",
                    rightHeader = "Intent: Renewal",
                    groundingMode = ProposalGroundingMode.ILLUSTRATIVE,
                    rows = listOf(
                        ComparisonRowProposal("Data: Q3 Actuals", "File: receipt_2026.pdf", "Content: Marketing"),
                    ),
                ),
            ),
        )
        val validResult = RichResponseProposalValidator.validate(safeLabelsEnvelope)
        assertTrue("Expected natural colon labels to pass, got $validResult", validResult is RichProposalValidationResult.Valid)

        val fallback = safeLabelsEnvelope.toPlainMarkdownFallback()
        assertTrue(fallback.contains("Data: Q3 Actuals"))
        assertTrue(fallback.contains("File: receipt_2026.pdf"))
        assertTrue(fallback.contains("Content: Marketing"))
        assertTrue(fallback.contains("Intent: Renewal"))
        assertFalse(fallback.contains("[redacted-link]"))

        val dangerousPayloads = listOf(
            "javascript:alert(1)",
            "vbscript:msgbox(1)",
            "data:text/html,<script>",
            "data:text/plain;base64,SGVsbG8=",
            "data:,hello",
            "file:///etc/passwd",
            "file:/etc/passwd",
            "https://evil.example",
            "http://evil.example",
            "intent://scan",
            "content://contacts",
            "ws://evil.example",
            "wss://evil.example",
            "ftp://evil.example",
            "https:foo",
            "file:foo",
            "intent:foo",
            "content:foo",
        )
        for (payload in dangerousPayloads) {
            val res = RichResponseProposalValidator.validate(
                RichResponseEnvelopeProposal(
                    schemaVersion = 1,
                    blocks = listOf(
                        RichResponseProposal.SourcePreviewProposal(
                            blockId = "src_bad",
                            title = payload,
                            evidenceHandle = "ev_0_1",
                        ),
                    ),
                ),
            )
            assertTrue("Expected $payload to be rejected, got $res", res is RichProposalValidationResult.Rejected)
            assertEquals(SafeErrorCode.INVALID_INPUT, (res as RichProposalValidationResult.Rejected).errorCode)
        }

        val mismatchedSheet = RichResponseEnvelopeProposal(
            schemaVersion = 1,
            blocks = listOf(
                RichResponseProposal.SheetViewProposal(
                    blockId = "sheet_bad",
                    title = "Ledger",
                    groundingMode = ProposalGroundingMode.ILLUSTRATIVE,
                    columns = listOf("Date", "Amount"),
                    illustrativeRows = listOf(listOf("2026-10-01")),
                ),
            ),
        )
        val sheetRes = RichResponseProposalValidator.validate(mismatchedSheet)
        assertTrue(sheetRes is RichProposalValidationResult.Rejected)
        assertEquals(SafeErrorCode.INVALID_INPUT, (sheetRes as RichProposalValidationResult.Rejected).errorCode)
    }

    @Test
    fun `appendChatPreview truncates cleanly at budget without splitting surrogate pairs`() {
        val base = "a".repeat(ContractBudgets.CHAT_RESPONSE_BYTES - 5)
        // Lock emoji U+1F512 = "\uD83D\uDD12" (2 UTF-16 chars, 4 UTF-8 bytes)
        val truncated = appendChatPreview(base, "\uD83D\uDD12\uD83D\uDD12tail")
        assertEquals(base + "\uD83D\uDD12", truncated)
        assertTrue(truncated.encodeToByteArray().size <= ContractBudgets.CHAT_RESPONSE_BYTES)
        // Trailing small chunk when only 1 byte remains must not splice in a 4-byte emoji, and stops cleanly once full
        val filled = appendChatPreview(truncated, "XY")
        assertEquals(base + "\uD83D\uDD12X", filled)
        assertEquals(filled, appendChatPreview(filled, "Z"))
    }

    private fun assertRejectedWith(rawJson: String, expectedCode: SafeErrorCode) {
        val res = RichResponseProposalValidator.parseAndValidate(rawJson)
        assertTrue("Expected rejection for $rawJson, got $res", res is RichProposalValidationResult.Rejected)
        assertEquals(expectedCode, (res as RichProposalValidationResult.Rejected).errorCode)
    }
}
