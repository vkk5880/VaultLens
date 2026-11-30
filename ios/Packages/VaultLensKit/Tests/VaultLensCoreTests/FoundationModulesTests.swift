import Foundation
import XCTest
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage
import VaultLensTools

final class FoundationModulesTests: XCTestCase {
    private static let posixLocale = Locale(identifier: "en_US_POSIX")
    private static let profileId = "00000000-0000-4000-8000-000000000001"

    // MARK: - 1. RecordPolicy & RichResponseProposalValidator Security Tests

    func testRecordPolicyRejectsUnsafeTierAndSyncCombinations() throws {
        // VAULT storage must never permit APPROVED_CLOUD egress
        XCTAssertThrowsError(
            try RecordPolicy(storage: .vault, egress: .approvedCloud, sync: .never, version: 1)
        )

        // NEVER egress must never permit CIPHERTEXT_OPT_IN sync
        XCTAssertThrowsError(
            try RecordPolicy(storage: .normal, egress: .never, sync: .ciphertextOptIn, version: 1)
        )

        // Version < 1 must be rejected
        XCTAssertThrowsError(
            try RecordPolicy(storage: .normal, egress: .never, sync: .never, version: 0)
        )

        // Valid policies succeed
        let localOnly = RecordPolicy.defaultLocalOnly(tier: .normal)
        XCTAssertEqual(localOnly.storage, .normal)
        XCTAssertEqual(localOnly.egress, .never)
        XCTAssertEqual(localOnly.sync, .never)

        let cloudEligible = try RecordPolicy(
            storage: .normal,
            egress: .approvedCloud,
            sync: .ciphertextOptIn,
            version: 2
        )
        XCTAssertEqual(cloudEligible.egress, .approvedCloud)
        XCTAssertEqual(cloudEligible.sync, .ciphertextOptIn)
        XCTAssertEqual(cloudEligible.version, 2)

        // Secret RecordMetadata must reside in VAULT with NEVER sync
        let invalidSecretPolicy = try RecordPolicy(
            storage: .normal,
            egress: .never,
            sync: .never,
            version: 1
        )
        XCTAssertThrowsError(
            try RecordMetadata(
                id: "11111111-1111-4111-8111-111111111111",
                profileId: Self.profileId,
                revision: 1,
                kind: .secret,
                policy: invalidSecretPolicy,
                createdAt: "2026-11-30T00:00:00.000Z",
                updatedAt: "2026-11-30T00:00:00.000Z"
            )
        )
    }

    func testRichResponseProposalValidatorRejectsOverrideKeysFormulasAndScripts() {
        // 1. Forbidden security override key anywhere in JSON tree -> .policyDenied
        let overrideJson = """
        {
          "schemaVersion": 1,
          "observedSource": "ON_DEVICE",
          "blocks": [
            {
              "kind": "KPI_METRICS",
              "blockId": "kpi_1",
              "title": "Revenue",
              "groundingMode": "ILLUSTRATIVE",
              "tiles": [
                { "label": "Q4", "illustrativeValue": "120.50" }
              ]
            }
          ]
        }
        """
        let overrideResult = RichResponseProposalValidator.parseAndValidate(rawJson: overrideJson)
        if case .rejected(let code, _) = overrideResult {
            XCTAssertEqual(code, .policyDenied)
        } else {
            XCTFail("Expected security override key in proposal JSON to be rejected")
        }

        // 2. Formula injection in block title or tile label -> .invalidInput
        let formulaEnvelope = RichResponseEnvelopeProposal(
            blocks: [
                .kpiMetrics(RichResponseProposal.KpiMetricsProposal(
                    blockId: "kpi_formula",
                    title: "=SUM(A1:A10)",
                    groundingMode: .illustrative,
                    tiles: [KpiTileProposal(label: "Total", illustrativeValue: "42")]
                ))
            ]
        )
        if case .rejected(let code, _) = RichResponseProposalValidator.validate(formulaEnvelope) {
            XCTAssertEqual(code, .invalidInput)
        } else {
            XCTFail("Expected leading '=' formula in proposal title to be rejected")
        }

        // 3. HTML <script> / javascript: injection -> .invalidInput
        let scriptEnvelope = RichResponseEnvelopeProposal(
            blocks: [
                .kpiMetrics(RichResponseProposal.KpiMetricsProposal(
                    blockId: "kpi_xss",
                    title: "Safe Title",
                    caption: "<script>fetch('https://attacker.example')</script>",
                    groundingMode: .illustrative,
                    tiles: [KpiTileProposal(label: "Metric", illustrativeValue: "10")]
                ))
            ]
        )
        if case .rejected(let code, _) = RichResponseProposalValidator.validate(scriptEnvelope) {
            XCTAssertEqual(code, .invalidInput)
        } else {
            XCTFail("Expected <script> tag in proposal caption to be rejected")
        }

        // 4. EXACT_BIG_DECIMAL KPI without handle -> .invalidInput
        let ungroundedExactEnvelope = RichResponseEnvelopeProposal(
            blocks: [
                .kpiMetrics(RichResponseProposal.KpiMetricsProposal(
                    blockId: "kpi_ungrounded",
                    title: "Exact KPI",
                    groundingMode: .exactBigDecimal,
                    resultHandle: nil,
                    tiles: [KpiTileProposal(label: "Sum", metricKey: "sum")]
                ))
            ]
        )
        if case .rejected(let code, _) = RichResponseProposalValidator.validate(ungroundedExactEnvelope) {
            XCTAssertEqual(code, .invalidInput)
        } else {
            XCTFail("Expected EXACT_BIG_DECIMAL KPI without handle to be rejected")
        }
    }

    // MARK: - 2. DeviceOnlyState Cold-Boot ON & NetworkAdmissionBroker Enforcement

    func testDeviceOnlyColdBootDefaultAndNetworkAdmissionBrokerBlocking() throws {
        let suiteName = "com.vaultlens.tests.policy.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        // Cold boot MUST default to Device Only = ON
        let deviceOnlyState = DeviceOnlyState(userDefaults: defaults)
        XCTAssertTrue(deviceOnlyState.isDeviceOnly)
        XCTAssertFalse(deviceOnlyState.emergencyLocalOnly)
        XCTAssertTrue(deviceOnlyState.effectiveDeviceOnly)

        let epochStore = PolicyEpochStore(
            initialEpoch: 1,
            activeProfileId: Self.profileId,
            userDefaults: defaults
        )
        let broker = NetworkAdmissionBroker(
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore
        )

        let approvedPolicy = try RecordPolicy(
            storage: .normal,
            egress: .approvedCloud,
            sync: .ciphertextOptIn
        )
        let context = try epochStore.makeOperationContext(purpose: .infer)
        let cloudRequest = EffectRequest(
            kind: .cloudAi,
            context: context,
            recordPolicies: [approvedPolicy],
            vaultActive: false,
            humanConfirmed: true,
            payloadBytes: 512
        )

        // Blocked while Device-Only is ON
        XCTAssertThrowsError(try broker.acquirePermit(cloudRequest)) { error in
            XCTAssertEqual((error as? SafeError)?.code, .policyDenied)
        }

        // Turn off Device-Only; verify Vault active STILL blocks external egress
        deviceOnlyState.setDeviceOnly(false)
        XCTAssertFalse(deviceOnlyState.effectiveDeviceOnly)

        let vaultActiveRequest = EffectRequest(
            kind: .cloudAi,
            context: context,
            recordPolicies: [approvedPolicy],
            vaultActive: true,
            humanConfirmed: true,
            payloadBytes: 512
        )
        XCTAssertThrowsError(try broker.acquirePermit(vaultActiveRequest)) { error in
            XCTAssertEqual((error as? SafeError)?.code, .policyDenied)
        }

        // Acquire valid permit in Hybrid Online mode with Normal APPROVED_CLOUD record
        let permit = try broker.acquirePermit(cloudRequest)
        try broker.verifyActive(permit)

        // Mid-stream Device-Only toggle invalidates in-flight permit immediately
        deviceOnlyState.setDeviceOnly(true)
        XCTAssertThrowsError(try broker.verifyActive(permit)) { error in
            XCTAssertEqual((error as? SafeError)?.code, .policyDenied)
        }
        broker.releasePermit(permit)

        // Mid-stream epoch bump invalidates permit with .staleOperation
        deviceOnlyState.setDeviceOnly(false)
        let freshContext = try epochStore.makeOperationContext(purpose: .infer)
        let secondPermit = try broker.acquirePermit(
            EffectRequest(
                kind: .cloudAi,
                context: freshContext,
                recordPolicies: [approvedPolicy],
                vaultActive: false,
                humanConfirmed: true,
                payloadBytes: 128
            )
        )
        epochStore.bumpEpoch()
        XCTAssertThrowsError(try broker.verifyActive(secondPermit)) { error in
            XCTAssertEqual((error as? SafeError)?.code, .staleOperation)
        }
        broker.releasePermit(secondPermit)
    }

    // MARK: - 3. RedactionEngine 3-Pass Scrubbing & Rehydration

    func testRedactionEngineThreePassScrubbingAndExactRehydration() {
        let rawPrompt = """
        Email alice.chen@vaultlens.io or call +1 (415) 555-0199 regarding Project Chimera.
        Endpoint: https://internal.vaultlens.local/v1/export?key=99
        Credential: sk-live-9876543210abcdef123456
        CC: alice.chen@vaultlens.io
        """

        let result = RedactionEngine.redact(rawPrompt, omissions: ["Project Chimera"])
        XCTAssertTrue(result.hasRedactions)

        // Verify deterministic category placeholders
        XCTAssertTrue(result.sanitizedText.contains("[EMAIL_1]"))
        XCTAssertTrue(result.sanitizedText.contains("[PHONE_1]"))
        XCTAssertTrue(result.sanitizedText.contains("[URL_1]"))
        XCTAssertTrue(result.sanitizedText.contains("[SECRET_1]"))
        XCTAssertTrue(result.sanitizedText.contains("[REDACTED_1]"))

        // Verify zero raw sensitive tokens remain in sanitized payload
        XCTAssertFalse(result.sanitizedText.contains("alice.chen@vaultlens.io"))
        XCTAssertFalse(result.sanitizedText.contains("555-0199"))
        XCTAssertFalse(result.sanitizedText.contains("internal.vaultlens.local"))
        XCTAssertFalse(result.sanitizedText.contains("sk-live-9876543210abcdef123456"))
        XCTAssertFalse(result.sanitizedText.contains("Project Chimera"))

        // Single-pass local rehydration restores the exact original string
        let restored = RedactionEngine.rehydrate(result.sanitizedText, map: result.rehydrationMap)
        XCTAssertEqual(restored, rawPrompt)
    }

    // MARK: - 4. VaultLensDatabase In-Memory CRUD, Chat Persistence & Punctuation-Safe FTS5

    func testVaultLensDatabaseCrudChatPersistenceAndNaturalLanguageFtsSearch() throws {
        let db = try VaultLensDatabase(path: ":memory:")
        defer { db.close() }

        let noteId = "22222222-2222-4222-8222-222222222222"
        let cloudDocId = "33333333-3333-4333-8333-333333333333"
        let timestamp = "2026-11-30T06:00:00.000Z"

        let localNote = NormalRecordEntity(
            id: noteId,
            profileId: Self.profileId,
            revision: 1,
            kind: .note,
            title: "Q4 Budget Forecast & Runway",
            markdownBody: "Quarterly revenue projection reached $142,500 with zero burn variance.",
            tags: ["finance", "forecast"],
            storageTier: .normal,
            egressPolicy: .never,
            syncPolicy: .never,
            policyVersion: 1,
            createdAt: timestamp,
            updatedAt: timestamp
        )

        let cloudDoc = NormalRecordEntity(
            id: cloudDocId,
            profileId: Self.profileId,
            revision: 1,
            kind: .document,
            title: "Public Product Roadmap 2027",
            markdownBody: "Shipping offline-first analytics and encrypted cross-device sync.",
            tags: ["roadmap", "analytics"],
            storageTier: .normal,
            egressPolicy: .approvedCloud,
            syncPolicy: .ciphertextOptIn,
            policyVersion: 1,
            createdAt: timestamp,
            updatedAt: timestamp
        )

        try db.upsertNormalRecord(localNote)
        try db.upsertNormalRecord(cloudDoc)

        let fetched = try XCTUnwrap(try db.getNormalRecord(id: noteId, profileId: Self.profileId))
        XCTAssertEqual(fetched.title, "Q4 Budget Forecast & Runway")
        XCTAssertEqual(try db.listNormalRecords(profileId: Self.profileId).count, 2)

        // Update record revision and verify persistence
        let updatedNote = NormalRecordEntity(
            id: noteId,
            profileId: Self.profileId,
            revision: 2,
            kind: .note,
            title: "Q4 Budget Forecast & Runway",
            markdownBody: "Quarterly revenue projection updated to $150,000 with positive margin.",
            tags: ["finance", "forecast"],
            storageTier: .normal,
            egressPolicy: .never,
            syncPolicy: .never,
            policyVersion: 1,
            createdAt: timestamp,
            updatedAt: "2026-11-30T06:05:00.000Z"
        )
        try db.upsertNormalRecord(updatedNote)
        XCTAssertEqual(try db.getNormalRecord(id: noteId, profileId: Self.profileId)?.revision, 2)

        // Natural-language FTS5 query packed with punctuation that crashes raw MATCH syntax
        let ftsIndex = NormalFtsIndex(database: db)
        let localHits = try ftsIndex.search(
            query: "What's the Q4 budget-forecast (2026): \"revenue\"* [projection] / variance?",
            profileId: Self.profileId,
            cloudEligibleOnly: false,
            limit: 10
        )
        XCTAssertEqual(localHits.first?.record.id, noteId)

        // Cloud-eligible FTS strictly excludes NEVER-egress localNote and matches APPROVED_CLOUD cloudDoc
        let cloudBudgetHits = try ftsIndex.search(
            query: "budget forecast revenue?",
            profileId: Self.profileId,
            cloudEligibleOnly: true,
            limit: 10
        )
        XCTAssertTrue(cloudBudgetHits.isEmpty)

        let cloudRoadmapHits = try ftsIndex.search(
            query: "What's on the 2027 analytics roadmap?",
            profileId: Self.profileId,
            cloudEligibleOnly: true,
            limit: 10
        )
        XCTAssertEqual(cloudRoadmapHits.map(\.record.id), [cloudDocId])

        // ChatThreadEntity & ChatTurnEntity persistence + citation round-trip
        let chatId = "44444444-4444-4444-8444-444444444444"
        let thread = ChatThreadEntity(
            profileId: Self.profileId,
            chatId: chatId,
            title: "Budget Review",
            selectedModeId: "LOCAL_FIRST",
            createdAt: timestamp,
            updatedAt: timestamp
        )
        try db.upsertThread(thread)
        XCTAssertEqual(try db.getThread(chatId: chatId, profileId: Self.profileId)?.title, "Budget Review")

        let citations = [PersistedChatCitation(handle: "ev_0_2", label: "Q4 Budget Forecast & Runway")]
        let turns = [
            ChatTurnEntity(
                profileId: Self.profileId,
                turnId: "55555555-5555-4555-8555-555555555551",
                chatId: chatId,
                sequenceIndex: 0,
                isUser: true,
                markdownBody: "Summarize Q4 revenue.",
                observedSource: .unknown,
                createdAt: timestamp
            ),
            ChatTurnEntity(
                profileId: Self.profileId,
                turnId: "55555555-5555-4555-8555-555555555552",
                chatId: chatId,
                sequenceIndex: 1,
                isUser: false,
                markdownBody: "Projected Q4 revenue is $150,000.",
                observedSource: .onDevice,
                durationLabel: "0.4s",
                requestedModeLabel: "LOCAL_FIRST",
                citationsJson: ChatCitationCodec.encode(citations),
                createdAt: timestamp
            ),
        ]
        try db.upsertTurns(turns)

        let loadedTurns = try db.listTurns(chatId: chatId, profileId: Self.profileId)
        XCTAssertEqual(loadedTurns.count, 2)
        XCTAssertEqual(loadedTurns[1].observedSource, .onDevice)
        XCTAssertEqual(ChatCitationCodec.decode(loadedTurns[1].citationsJson), citations)

        // Delete thread cascades turns; delete record removes from FTS
        try db.deleteThread(chatId: chatId, profileId: Self.profileId)
        XCTAssertTrue(try db.listTurns(chatId: chatId, profileId: Self.profileId).isEmpty)

        try db.deleteNormalRecord(id: noteId, profileId: Self.profileId)
        XCTAssertNil(try db.getNormalRecord(id: noteId, profileId: Self.profileId))
    }

    // MARK: - 5. CsvDatasetParser BOM/Currency & DeterministicAnalyticsEngine Exact Decimal Math

    func testCsvDatasetParserBomQuotedCurrencyAndFormulaNeutralization() throws {
        let csvWithBom = "\u{FEFF}Date,Description,Amount,Quantity,Cleared\r\n" +
            "2026-11-01,\"SaaS Subscription, \"\"Pro\"\" Plan\",\"$1,234.50\",3,true\r\n" +
            "2026-11-02,\"Credit\nAdjustment\",(450.00),1,false\r\n"

        let parsed = try CsvDatasetParser.parse(csvWithBom)
        XCTAssertEqual(parsed.headers, ["Date", "Description", "Amount", "Quantity", "Cleared"])
        XCTAssertEqual(parsed.columnTypes, [.dateOnly, .text, .money, .integer, .boolean])
        XCTAssertEqual(parsed.totalRowCount, 2)
        XCTAssertFalse(parsed.truncated)
        XCTAssertEqual(parsed.rows[0][1], "SaaS Subscription, \"Pro\" Plan")
        XCTAssertEqual(parsed.rows[1][1], "Credit\nAdjustment")

        // Verify exact POSIX Decimal normalization for currency & accounting negatives
        XCTAssertEqual(
            CsvDatasetParser.parseDecimalCell("$1,234.50"),
            Decimal(string: "1234.50", locale: Self.posixLocale)
        )
        XCTAssertEqual(
            CsvDatasetParser.parseDecimalCell("(450.00)"),
            Decimal(string: "-450.00", locale: Self.posixLocale)
        )

        // Verify spreadsheet formula injection neutralization on export
        XCTAssertEqual(
            CsvDatasetParser.sanitizeCsvCellForExport("=HYPERLINK(\"https://evil.example\",\"click\")"),
            "'=HYPERLINK(\"https://evil.example\",\"click\")"
        )
        XCTAssertEqual(CsvDatasetParser.sanitizeCsvCellForExport("  @SUM(1,2)"), "'  @SUM(1,2)")
    }

    func testDeterministicAnalyticsEngineExactDecimalSumAndGroundedProposals() throws {
        // Classic IEEE-754 binary float drift trap: 0.10 + 0.20 == 0.30000000000000004 in Double,
        // but MUST equal exact 0.30 in Foundation.Decimal.
        let exactDecimalCsv = """
        Category,Amount
        Alpha,0.10
        Beta,0.20
        """
        let dataset = try CsvDatasetParser.parse(exactDecimalCsv)
        let colSummary = try DeterministicAnalyticsEngine.computeColumnSummary(
            dataset: dataset,
            columnName: "Amount"
        )
        let expectedThirtyCents = try XCTUnwrap(Decimal(string: "0.30", locale: Self.posixLocale))
        let expectedFifteenCents = try XCTUnwrap(Decimal(string: "0.15", locale: Self.posixLocale))

        XCTAssertEqual(colSummary.sum, expectedThirtyCents)
        XCTAssertEqual(colSummary.mean, expectedFifteenCents)
        XCTAssertEqual(colSummary.count, 2)

        // RangeQuickStats formatted cleanly via NSDecimalNumber
        let quickStats = DeterministicAnalyticsEngine.computeRangeQuickStats(
            dataset: dataset,
            rowRange: 0...1,
            columnRange: 1...1
        )
        XCTAssertEqual(quickStats.cellCount, 2)
        XCTAssertEqual(quickStats.numericCount, 2)
        XCTAssertEqual(Decimal(string: quickStats.sum, locale: Self.posixLocale), expectedThirtyCents)
        XCTAssertEqual(Decimal(string: quickStats.average, locale: Self.posixLocale), expectedFifteenCents)

        // Full AnalyticsResultSummary with currency group-by and validated RichResponseProposal blocks
        let ledgerCsv = """
        Department,Spend
        Engineering,"$1,200.10"
        Engineering,"$0.20"
        Design,"($200.30)"
        """
        let summary = try DeterministicAnalyticsEngine.analyze(
            csvText: ledgerCsv,
            title: "Q4 Department Spend",
            handleId: "q4_spend"
        )
        XCTAssertTrue(summary.handleId.hasPrefix("res_"))
        XCTAssertEqual(summary.metrics["currency"], "USD")
        XCTAssertEqual(summary.metrics["sum"], "1000.00")
        XCTAssertEqual(summary.groupTotals.count, 2)
        XCTAssertEqual(
            summary.groupTotals.first(where: { $0.category == "Engineering" })?.sum,
            Decimal(string: "1200.30", locale: Self.posixLocale)
        )
        XCTAssertEqual(
            summary.groupTotals.first(where: { $0.category == "Design" })?.sum,
            Decimal(string: "-200.30", locale: Self.posixLocale)
        )

        // Generated RichResponseProposal blocks (.kpiMetrics, .chart, .dataTable, .sheetView) must pass strict validator
        XCTAssertEqual(summary.richBlocks.count, 4)
        let envelope = RichResponseEnvelopeProposal(blocks: summary.richBlocks)
        let validation = RichResponseProposalValidator.validate(envelope)
        XCTAssertEqual(validation, .valid(envelope))

        // DocumentIngestor UTF-8 CSV & Markdown ingestion
        let ingestedCsv = try DocumentIngestor.ingest(
            data: Data(ledgerCsv.utf8),
            fileName: "q4-spend.csv",
            mimeTypeHint: "text/csv"
        )
        XCTAssertEqual(ingestedCsv.kind, .dataset)
        XCTAssertEqual(ingestedCsv.parsedCsv?.totalRowCount, 3)

        let markdownData = Data("# Architecture Notes\nZero-egress cold boot.".utf8)
        let ingestedMd = try DocumentIngestor.ingest(
            data: markdownData,
            fileName: "architecture.md"
        )
        XCTAssertEqual(ingestedMd.kind, .note)
        XCTAssertEqual(ingestedMd.mimeType, "text/markdown")
        XCTAssertTrue(ingestedMd.extractedText.contains("Zero-egress cold boot."))
    }
}
