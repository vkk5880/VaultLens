import Foundation
import XCTest
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage
import VaultLensTools
import VaultLensAI

private final class MockRemoteConfigBackend: RemoteConfigBackend, @unchecked Sendable {
    private let lock = NSLock()
    private var nextSnapshot: CloudRoutingSnapshot
    private(set) var defaultsLoadedCount: Int = 0
    private(set) var fetchCallCount: Int = 0

    init(snapshot: CloudRoutingSnapshot = .defaultSnapshot) {
        self.nextSnapshot = snapshot
    }

    func setNextSnapshot(_ snapshot: CloudRoutingSnapshot) {
        lock.withLock {
            self.nextSnapshot = snapshot
        }
    }

    func ensureDefaultsLoaded() {
        lock.withLock {
            defaultsLoadedCount += 1
        }
    }

    func fetchAndActivate() async throws -> Bool {
        lock.withLock {
            fetchCallCount += 1
        }
        return true
    }

    func readSnapshot(fetchedAtMs: Int64?) -> CloudRoutingSnapshot {
        let base = lock.withLock { nextSnapshot }
        return CloudRoutingSnapshot(
            emergencyLocalOnly: base.emergencyLocalOnly,
            cloudEnabled: base.cloudEnabled,
            searchEnabled: base.searchEnabled,
            defaultCloudModel: base.defaultCloudModel,
            lightweightCloudModel: base.lightweightCloudModel,
            advancedCloudModel: base.advancedCloudModel,
            fallbackCloudModel: base.fallbackCloudModel,
            fetchedAtMs: fetchedAtMs ?? base.fetchedAtMs
        )
    }
}

private final class MockCloudTransportClient: CloudTransportClient, @unchecked Sendable {
    private let lock = NSLock()
    private var scriptedChunks: [CloudStreamChunk]
    private var scriptedResponseText: String

    private(set) var callCount: Int = 0
    private(set) var transmittedBytes: Int = 0
    private(set) var recordedPrompts: [String] = []
    private(set) var recordedSystemInstructions: [String?] = []
    private(set) var recordedModels: [String] = []
    private(set) var recordedSearchFlags: [Bool] = []

    init(
        responseText: String = "Grounded cloud synthesis complete.",
        chunks: [CloudStreamChunk]? = nil
    ) {
        self.scriptedResponseText = responseText
        self.scriptedChunks = chunks ?? [CloudStreamChunk(textDelta: responseText)]
    }

    func configureReply(text: String, chunks: [CloudStreamChunk]? = nil) {
        lock.withLock {
            self.scriptedResponseText = text
            self.scriptedChunks = chunks ?? [CloudStreamChunk(textDelta: text)]
        }
    }

    func resetMetrics() {
        lock.withLock {
            callCount = 0
            transmittedBytes = 0
            recordedPrompts.removeAll()
            recordedSystemInstructions.removeAll()
            recordedModels.removeAll()
            recordedSearchFlags.removeAll()
        }
    }

    private func recordInvocation(
        modelName: String,
        systemInstruction: String?,
        promptText: String,
        attachedImageData: Data?,
        enableGoogleSearch: Bool
    ) {
        let sysBytes = systemInstruction?.utf8.count ?? 0
        let promptBytes = promptText.utf8.count
        let imgBytes = attachedImageData?.count ?? 0
        lock.withLock {
            callCount += 1
            transmittedBytes += (sysBytes + promptBytes + imgBytes)
            recordedPrompts.append(promptText)
            recordedSystemInstructions.append(systemInstruction)
            recordedModels.append(modelName)
            recordedSearchFlags.append(enableGoogleSearch)
        }
    }

    func generate(
        modelName: String,
        systemInstruction: String?,
        promptText: String,
        attachedImageData: Data?,
        attachedImageMimeType: String?,
        enableGoogleSearch: Bool
    ) async throws -> CloudGenerationResponse {
        _ = attachedImageMimeType
        recordInvocation(
            modelName: modelName,
            systemInstruction: systemInstruction,
            promptText: promptText,
            attachedImageData: attachedImageData,
            enableGoogleSearch: enableGoogleSearch
        )
        let text = lock.withLock { scriptedResponseText }
        return CloudGenerationResponse(text: text)
    }

    func stream(
        modelName: String,
        systemInstruction: String?,
        promptText: String,
        attachedImageData: Data?,
        attachedImageMimeType: String?,
        enableGoogleSearch: Bool
    ) -> AsyncThrowingStream<CloudStreamChunk, Error> {
        _ = attachedImageMimeType
        recordInvocation(
            modelName: modelName,
            systemInstruction: systemInstruction,
            promptText: promptText,
            attachedImageData: attachedImageData,
            enableGoogleSearch: enableGoogleSearch
        )
        let chunksSnapshot = lock.withLock { scriptedChunks }
        return AsyncThrowingStream { continuation in
            for chunk in chunksSnapshot {
                continuation.yield(chunk)
            }
            continuation.finish()
        }
    }
}

final class HybridAIOrchestratorTests: XCTestCase {
    private static let posixLocale = Locale(identifier: "en_US_POSIX")
    private static let profileId = "00000000-0000-4000-8000-000000000001"

    // MARK: - 1. RemoteRoutingConfigService & CloudModelAllowlist Fallback + Emergency Kill-Switch

    func testCloudModelAllowlistFallbackAndEmergencyLocalOnlyKillSwitch() async throws {
        // Unknown, deprecated, or blank model identifiers MUST resolve to "gemini-3-flash-preview"
        XCTAssertEqual(CloudModelAllowlist.fallbackModel, "gemini-3-flash-preview")
        XCTAssertEqual(CloudModelAllowlist.resolve(nil), "gemini-3-flash-preview")
        XCTAssertEqual(CloudModelAllowlist.resolve("   "), "gemini-3-flash-preview")
        XCTAssertEqual(CloudModelAllowlist.resolve("gemini-2.0-flash"), "gemini-3-flash-preview")
        XCTAssertEqual(CloudModelAllowlist.resolve("gemini-1.5-pro"), "gemini-3-flash-preview")
        XCTAssertEqual(CloudModelAllowlist.resolve("unrecognized-experimental-model"), "gemini-3-flash-preview")

        // Allowlisted Gemini 3/4 identifiers resolve cleanly
        XCTAssertTrue(CloudModelAllowlist.isAllowed("gemini-4-neon"))
        XCTAssertTrue(CloudModelAllowlist.isAllowed("gemini-3-flash-preview"))
        XCTAssertEqual(CloudModelAllowlist.resolve("gemini-4-neon"), "gemini-4-neon")
        XCTAssertEqual(CloudModelAllowlist.resolve("gemini-4-carbon"), "gemini-4-carbon")

        // CloudRoutingSnapshot normalizes every unallowlisted model slot to "gemini-3-flash-preview"
        let sanitizedSnapshot = CloudRoutingSnapshot(
            emergencyLocalOnly: false,
            cloudEnabled: true,
            searchEnabled: true,
            defaultCloudModel: "deprecated-gemini-2.0",
            lightweightCloudModel: "unknown-lite",
            advancedCloudModel: "unknown-pro",
            fallbackCloudModel: "bad-fallback"
        )
        XCTAssertEqual(sanitizedSnapshot.defaultCloudModel, "gemini-3-flash-preview")
        XCTAssertEqual(sanitizedSnapshot.lightweightCloudModel, "gemini-3-flash-preview")
        XCTAssertEqual(sanitizedSnapshot.advancedCloudModel, "gemini-3-flash-preview")
        XCTAssertEqual(sanitizedSnapshot.fallbackCloudModel, "gemini-3-flash-preview")

        // RemoteRoutingConfigService refresh with emergencyLocalOnly == true activates DeviceOnlyState,
        // bumps PolicyEpochStore, and revokes active NetworkAdmissionBroker permits.
        let suiteName = "com.vaultlens.tests.routing.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let deviceOnlyState = DeviceOnlyState(isDeviceOnly: false, emergencyLocalOnly: false, userDefaults: defaults)
        let epochStore = PolicyEpochStore(initialEpoch: 1, activeProfileId: Self.profileId, userDefaults: defaults)
        let broker = NetworkAdmissionBroker(deviceOnlyState: deviceOnlyState, epochStore: epochStore)

        let mockBackend = MockRemoteConfigBackend(snapshot: sanitizedSnapshot)
        let routingService = RemoteRoutingConfigService(
            broker: broker,
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore,
            backend: mockBackend,
            initialSnapshot: .defaultSnapshot,
            nowEpochMsProvider: { 1_765_000_000_000 }
        )

        // Acquire an active cloud permit while Hybrid Online is enabled
        let approvedPolicy = try RecordPolicy(storage: .normal, egress: .approvedCloud, sync: .ciphertextOptIn)
        let preEmergencyPermit = try broker.acquirePermit(
            EffectRequest(
                kind: .cloudAi,
                context: try epochStore.makeOperationContext(purpose: .infer),
                recordPolicies: [approvedPolicy],
                vaultActive: false,
                humanConfirmed: true,
                payloadBytes: 128
            )
        )
        XCTAssertEqual(broker.activePermitCount, 1)
        XCTAssertFalse(deviceOnlyState.effectiveDeviceOnly)

        // Remote Config flips emergencyLocalOnly = true
        mockBackend.setNextSnapshot(
            CloudRoutingSnapshot(
                emergencyLocalOnly: true,
                cloudEnabled: true,
                searchEnabled: true,
                defaultCloudModel: "unknown-remote-model"
            )
        )

        let refreshed = try await routingService.refresh()
        XCTAssertTrue(refreshed.emergencyLocalOnly)
        XCTAssertEqual(refreshed.defaultCloudModel, "gemini-3-flash-preview")
        XCTAssertEqual(refreshed.fetchedAtMs, 1_765_000_000_000)

        XCTAssertTrue(deviceOnlyState.emergencyLocalOnly)
        XCTAssertTrue(deviceOnlyState.effectiveDeviceOnly)
        XCTAssertEqual(epochStore.currentEpoch, 2)
        XCTAssertEqual(broker.activePermitCount, 0)
        XCTAssertThrowsError(try broker.verifyActive(preEmergencyPermit)) { error in
            XCTAssertEqual((error as? SafeError)?.code, .policyDenied)
        }
    }

    // MARK: - 2. RoutePolicyEngine Device-Only & Vault-Unlocked Isolation

    func testRoutePolicyEngineBlocksOnlyInCloudAndGroundedCloudWhilePermittingPreferOnDevice() {
        // A. DeviceOnlyState is ON: block .onlyInCloud and .groundedCloud, permit .preferOnDevice locally
        let deviceOnlyCloud = RoutePolicyEngine.resolve(
            composerMode: .onlyInCloud,
            isDeviceOnly: true,
            vaultUnlocked: false
        )
        if case .blocked(let code, _) = deviceOnlyCloud {
            XCTAssertEqual(code, .policyDenied)
        } else {
            XCTFail("Expected .onlyInCloud to be blocked when DeviceOnlyState is ON, got \(deviceOnlyCloud)")
        }

        let deviceOnlyGrounded = RoutePolicyEngine.resolve(
            composerMode: .groundedCloud,
            isDeviceOnly: true,
            vaultUnlocked: false
        )
        if case .blocked(let code, _) = deviceOnlyGrounded {
            XCTAssertEqual(code, .policyDenied)
        } else {
            XCTFail("Expected .groundedCloud to be blocked when DeviceOnlyState is ON, got \(deviceOnlyGrounded)")
        }

        let deviceOnlyPreferLocal = RoutePolicyEngine.resolve(
            composerMode: .preferOnDevice,
            isDeviceOnly: true,
            vaultUnlocked: false
        )
        XCTAssertEqual(deviceOnlyPreferLocal, .onDeviceLocal)

        // B. Hybrid Online (isDeviceOnly = false), but Vault is unlocked: block .onlyInCloud and .groundedCloud, permit .preferOnDevice locally
        let vaultUnlockedCloud = RoutePolicyEngine.resolve(
            composerMode: .onlyInCloud,
            isDeviceOnly: false,
            vaultUnlocked: true
        )
        if case .blocked(let code, _) = vaultUnlockedCloud {
            XCTAssertEqual(code, .policyDenied)
        } else {
            XCTFail("Expected .onlyInCloud to be blocked when Vault is unlocked, got \(vaultUnlockedCloud)")
        }

        let vaultUnlockedGrounded = RoutePolicyEngine.resolve(
            composerMode: .groundedCloud,
            isDeviceOnly: false,
            vaultUnlocked: true
        )
        if case .blocked(let code, _) = vaultUnlockedGrounded {
            XCTAssertEqual(code, .policyDenied)
        } else {
            XCTFail("Expected .groundedCloud to be blocked when Vault is unlocked, got \(vaultUnlockedGrounded)")
        }

        let vaultUnlockedPreferLocal = RoutePolicyEngine.resolve(
            composerMode: .preferOnDevice,
            isDeviceOnly: false,
            vaultUnlocked: true
        )
        XCTAssertEqual(vaultUnlockedPreferLocal, .onDeviceLocal)

        // C. Hybrid Online & Vault locked: unknown model override falls back to "gemini-3-flash-preview"
        let onlineResolved = RoutePolicyEngine.resolve(
            composerMode: .onlyInCloud,
            isDeviceOnly: false,
            vaultUnlocked: false,
            targetModelOverride: "nonexistent-gemini-99"
        )
        XCTAssertEqual(onlineResolved, .firebaseCloud(modelName: "gemini-3-flash-preview"))
    }

    // MARK: - 3. StructuredOutputValidator Fence Parsing, Markdown Stripping & Unsafe Block Rejection

    func testStructuredOutputValidatorParsesRichBlocksStripsFencesAndDropsUnsafeBlocks() {
        let rawModelOutput = """
        ### Q4 Spend Summary
        Engineering spend totaled **$1,200.30** across verified invoices.

        ```vaultlens-rich-v1
        {
          "schemaVersion": 1,
          "blocks": [
            {
              "kind": "KPI_METRICS",
              "blockId": "kpi_valid_1",
              "title": "Verified Q4 Spend",
              "groundingMode": "EXACT_BIG_DECIMAL",
              "resultHandle": "res_spend_r1",
              "tiles": [
                { "label": "Total Spend", "metricKey": "sum", "unitOrCurrency": "USD" }
              ]
            },
            {
              "kind": "CHART",
              "blockId": "chart_xss_bad",
              "title": "<script>alert(1)</script>",
              "geometry": "HORIZONTAL_BAR",
              "groundingMode": "ILLUSTRATIVE",
              "series": [
                {
                  "seriesName": "Spend",
                  "points": [{ "label": "Eng", "illustrativeValue": "1200.30" }]
                }
              ]
            },
            {
              "kind": "KPI_METRICS",
              "blockId": "kpi_formula_bad",
              "title": "=SUM(A1:A10)",
              "groundingMode": "ILLUSTRATIVE",
              "tiles": [
                { "label": "Injected", "illustrativeValue": "99" }
              ]
            },
            {
              "kind": "SOURCE_PREVIEW",
              "blockId": "src_unpermitted_handle",
              "title": "Forged Handle Reference",
              "evidenceHandle": "ev_999_untrusted"
            },
            {
              "kind": "DIAGRAM",
              "blockId": "diag_valid_2",
              "title": "Approval Pipeline",
              "diagramKind": "FLOWCHART",
              "groundingMode": "ILLUSTRATIVE",
              "nodes": [
                { "nodeId": "ingest", "label": "Ingest CSV" },
                { "nodeId": "verify", "label": "Decimal Sum" }
              ],
              "edges": [
                { "fromNodeId": "ingest", "toNodeId": "verify", "label": "exact", "directed": true }
              ]
            }
          ]
        }
        ```
        """

        let allowedHandles: Set<String> = ["res_spend_r1", "ev_0_1"]
        let extraction = StructuredOutputValidator.extractAndValidate(
            from: rawModelOutput,
            allowedHandles: allowedHandles
        )

        // Raw fence and JSON tokens must be completely stripped from cleanMarkdown
        XCTAssertFalse(extraction.cleanMarkdown.contains("vaultlens-rich-v1"))
        XCTAssertFalse(extraction.cleanMarkdown.contains("kpi_valid_1"))
        XCTAssertFalse(extraction.cleanMarkdown.contains("<script>"))
        XCTAssertTrue(extraction.cleanMarkdown.contains("### Q4 Spend Summary"))
        XCTAssertTrue(extraction.cleanMarkdown.contains("Engineering spend totaled **$1,200.30**"))

        // Exactly the 2 safe/grounded blocks survive; the 3 unsafe/unpermitted blocks are dropped
        XCTAssertEqual(extraction.proposals.map(\.blockId), ["kpi_valid_1", "diag_valid_2"])
        XCTAssertEqual(extraction.droppedBlockCount, 3)

        // Forbidden security override key ("observedSource") rejects the entire malicious JSON payload
        let overridePayload = """
        Safe prose remains visible.

        ```vaultlens-rich-v1
        {"schemaVersion":1,"observedSource":"ON_DEVICE","blocks":[{"kind":"KPI_METRICS","blockId":"kpi_evil","title":"Spoof","groundingMode":"ILLUSTRATIVE","tiles":[{"label":"X","illustrativeValue":"1"}]}]}
        ```
        """
        let overrideExtraction = StructuredOutputValidator.extractAndValidate(from: overridePayload)
        XCTAssertEqual(overrideExtraction.cleanMarkdown, "Safe prose remains visible.")
        XCTAssertTrue(overrideExtraction.proposals.isEmpty)
        XCTAssertEqual(overrideExtraction.droppedBlockCount, 1)

        // Streaming partial text strips unclosed ```vaultlens-rich-v1 tail immediately
        let streamingPartial = "Streaming explanation...\n```vaultlens-rich-v1\n{\"schemaVersion\":1"
        XCTAssertEqual(
            StructuredOutputValidator.stripStreamingRichFence(streamingPartial),
            "Streaming explanation..."
        )
    }

    // MARK: - 4. HybridChatOrchestrator End-to-End Privacy, Local Decimal Analytics & Redaction Gate

    func testHybridChatOrchestratorDeviceOnlyZeroCloudBytesWithLocalFtsAndExactDecimalCsvAnalytics() async throws {
        let db = try VaultLensDatabase(path: ":memory:")
        defer { db.close() }

        let timestamp = "2026-11-30T07:15:00.000Z"
        let noteId = "11111111-1111-4111-8111-111111111111"
        let csvRecordId = "22222222-2222-4222-8222-222222222222"

        try db.upsertNormalRecord(
            NormalRecordEntity(
                id: noteId,
                profileId: Self.profileId,
                revision: 1,
                kind: .note,
                title: "Q4 Infrastructure Reliability Notes",
                markdownBody: "Failover drill completed in 12ms across primary clusters with zero dropped requests.",
                tags: ["infrastructure", "q4"],
                storageTier: .normal,
                egressPolicy: .never,
                syncPolicy: .never,
                policyVersion: 1,
                createdAt: timestamp,
                updatedAt: timestamp
            )
        )

        // CSV values 0.10 + 0.20 + 120.70 test exact base-10 Decimal arithmetic (121.00)
        let csvContent = """
        Service,Cost
        Compute,"$0.10"
        Storage,"$0.20"
        Database,"$120.70"
        """
        try db.upsertNormalRecord(
            NormalRecordEntity(
                id: csvRecordId,
                profileId: Self.profileId,
                revision: 1,
                kind: .dataset,
                title: "Q4 Infrastructure Cost CSV",
                markdownBody: csvContent,
                tags: ["finance", "infrastructure", "q4"],
                storageTier: .normal,
                egressPolicy: .never,
                syncPolicy: .never,
                policyVersion: 1,
                attachmentMimeType: "text/csv",
                datasetRowCount: 3,
                createdAt: timestamp,
                updatedAt: timestamp
            )
        )

        let suiteName = "com.vaultlens.tests.orchestrator.local.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        // Cold-boot Device Only = ON
        let deviceOnlyState = DeviceOnlyState(userDefaults: defaults)
        XCTAssertTrue(deviceOnlyState.effectiveDeviceOnly)

        let epochStore = PolicyEpochStore(initialEpoch: 1, activeProfileId: Self.profileId, userDefaults: defaults)
        let broker = NetworkAdmissionBroker(deviceOnlyState: deviceOnlyState, epochStore: epochStore)
        let ftsIndex = NormalFtsIndex(database: db)
        let ramIndex = VaultRamSearchIndex()
        let retrieval = ScopedRetrieval(
            database: db,
            ftsIndex: ftsIndex,
            vaultRamIndex: ramIndex,
            vaultSession: .init(initialLockEpoch: 0)
        )

        let mockTransport = MockCloudTransportClient()
        let onDeviceManager = OnDeviceFoundationModelManager(
            statusOverride: { .localDeterministicFallback },
            generatorOverride: nil
        )

        let orchestrator = HybridChatOrchestrator(
            database: db,
            retrieval: retrieval,
            broker: broker,
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore,
            onDeviceManager: onDeviceManager,
            cloudTransport: mockTransport,
            nowElapsedMsProvider: { 1_000 }
        )

        let turnRequest = ChatTurnRequest(
            profileId: Self.profileId,
            userPrompt: "What is the total Cost in my Q4 infrastructure CSV dataset and reliability notes?",
            requestedMode: .preferOnDevice
        )

        let response = try await orchestrator.executeTurn(turnRequest)

        // Zero bytes transmitted to CloudTransportClient in Device-Only mode
        XCTAssertEqual(mockTransport.callCount, 0)
        XCTAssertEqual(mockTransport.transmittedBytes, 0)
        XCTAssertTrue(mockTransport.recordedPrompts.isEmpty)

        // Answered strictly on-device with local FTS5 evidence + exact Decimal CSV analytics
        XCTAssertEqual(response.observedSource, .onDevice)
        XCTAssertTrue(response.trace.deviceOnlyActive)
        XCTAssertNil(response.trace.permitId)
        XCTAssertEqual(response.trace.sentPromptPreview, ExecutionTrace.deviceOnlySentPromptMessage)

        let matchedIds = Set(response.evidenceSnippets.map(\.recordId))
        XCTAssertTrue(matchedIds.contains(noteId))
        XCTAssertTrue(matchedIds.contains(csvRecordId))

        XCTAssertEqual(response.analyticsResults.count, 1)
        let analytics = try XCTUnwrap(response.analyticsResults.first)
        XCTAssertEqual(analytics.metrics["currency"], "USD")
        XCTAssertEqual(analytics.metrics["sum"], "121.00")
        XCTAssertEqual(
            analytics.primaryColumnSummary?.sum,
            Decimal(string: "121.00", locale: Self.posixLocale)
        )
        XCTAssertTrue(response.cleanMarkdown.contains("121.00"))
        XCTAssertFalse(response.richProposals.isEmpty)
    }

    func testHybridChatOrchestratorCloudRedactionApprovalAndCloudEligibleScopeExcludesNeverAndVaultRecords() async throws {
        let db = try VaultLensDatabase(path: ":memory:")
        defer { db.close() }

        let timestamp = "2026-11-30T07:20:00.000Z"
        let neverRecordId = "33333333-3333-4333-8333-333333333333"
        let vaultRecordId = "44444444-4444-4444-8444-444444444444"
        let approvedRecordId = "55555555-5555-4555-8555-555555555555"

        // 1. NEVER egress Normal record (must NEVER enter cloud prompts)
        try db.upsertNormalRecord(
            NormalRecordEntity(
                id: neverRecordId,
                profileId: Self.profileId,
                revision: 1,
                kind: .note,
                title: "Apollo Internal Compensation Plan",
                markdownBody: "Private salary cap APOLLO_NEVER_PRIVATE_TOKEN_701 for Apollo launch.",
                tags: ["apollo", "roadmap"],
                storageTier: .normal,
                egressPolicy: .never,
                syncPolicy: .never,
                policyVersion: 1,
                createdAt: timestamp,
                updatedAt: timestamp
            )
        )

        // 2. VAULT record in both SQLite vault_records AND VaultRamSearchIndex (must NEVER enter cloud prompts)
        try db.upsertVaultRecord(
            VaultSealedRecordEntity(
                id: vaultRecordId,
                profileId: Self.profileId,
                revision: 1,
                kind: .note,
                keyId: "66666666-6666-4666-8666-666666666666",
                ivBase64Url: "AAAAAAAAAAAAAAAA",
                ciphertextBase64Url: "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
                policyVersion: 1,
                createdAt: timestamp,
                updatedAt: timestamp
            )
        )
        let ramIndex = VaultRamSearchIndex()
        ramIndex.upsert(
            VaultUnlockedItem(
                id: vaultRecordId,
                profileId: Self.profileId,
                revision: 1,
                kind: .note,
                title: "Apollo Sealed Board Acquisition Term Sheet",
                secretOrBody: "Confidential valuation APOLLO_VAULT_SEALED_TOKEN_802 for Apollo roadmap.",
                tags: ["apollo", "roadmap"],
                createdAt: timestamp,
                updatedAt: timestamp
            )
        )

        // 3. APPROVED_CLOUD Normal record (the ONLY record eligible for cloud retrieval)
        try db.upsertNormalRecord(
            NormalRecordEntity(
                id: approvedRecordId,
                profileId: Self.profileId,
                revision: 1,
                kind: .document,
                title: "Apollo Public Launch Roadmap",
                markdownBody: "Public GA release milestone APOLLO_APPROVED_CLOUD_TOKEN_903 targeted for Q1.",
                tags: ["apollo", "roadmap"],
                storageTier: .normal,
                egressPolicy: .approvedCloud,
                syncPolicy: .ciphertextOptIn,
                policyVersion: 1,
                createdAt: timestamp,
                updatedAt: timestamp
            )
        )

        let ftsIndex = NormalFtsIndex(database: db)
        let retrieval = ScopedRetrieval(
            database: db,
            ftsIndex: ftsIndex,
            vaultRamIndex: ramIndex,
            vaultSession: .init(initialLockEpoch: 0)
        )

        // Verify ScopedRetrieval(.cloudEligible) directly returns ONLY the APPROVED_CLOUD record
        let cloudHits = try retrieval.search(
            query: "Apollo roadmap",
            profileId: Self.profileId,
            scope: .cloudEligible,
            includeVault: true,
            limit: 10
        )
        XCTAssertEqual(cloudHits.map(\.recordId), [approvedRecordId])

        let suiteName = "com.vaultlens.tests.orchestrator.cloud.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        // Enable Hybrid Online mode
        let deviceOnlyState = DeviceOnlyState(isDeviceOnly: false, emergencyLocalOnly: false, userDefaults: defaults)
        let epochStore = PolicyEpochStore(initialEpoch: 1, activeProfileId: Self.profileId, userDefaults: defaults)
        let broker = NetworkAdmissionBroker(deviceOnlyState: deviceOnlyState, epochStore: epochStore)

        let mockTransport = MockCloudTransportClient()
        let orchestrator = HybridChatOrchestrator(
            database: db,
            retrieval: retrieval,
            broker: broker,
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore,
            onDeviceManager: OnDeviceFoundationModelManager(statusOverride: { .localDeterministicFallback }),
            cloudTransport: mockTransport,
            nowElapsedMsProvider: { 2_000 }
        )

        // Step A: Unapproved PII in cloud mode MUST emit .requiresRedactionApproval and send ZERO bytes to cloud
        let rawPiiPrompt = "Summarize our Apollo roadmap notes and send the brief to founder@vaultlens.io or +1 (415) 555-0142."
        let unconfirmedRequest = ChatTurnRequest(
            profileId: Self.profileId,
            userPrompt: rawPiiPrompt,
            requestedMode: .onlyInCloud,
            vaultUnlocked: false,
            approvedRedactedPrompt: nil,
            humanConfirmedCloudSend: false
        )

        var capturedRedaction: RedactionResult?
        for await update in orchestrator.streamTurn(unconfirmedRequest) {
            if case .requiresRedactionApproval(let redaction) = update {
                capturedRedaction = redaction
            } else if case .completed = update {
                XCTFail("Unapproved PII cloud request must not complete without user approval")
            }
        }

        let redaction = try XCTUnwrap(capturedRedaction)
        XCTAssertTrue(redaction.hasRedactions)
        XCTAssertTrue(redaction.sanitizedText.contains("[EMAIL_1]"))
        XCTAssertTrue(redaction.sanitizedText.contains("[PHONE_1]"))
        XCTAssertFalse(redaction.sanitizedText.contains("founder@vaultlens.io"))
        XCTAssertFalse(redaction.sanitizedText.contains("555-0142"))
        XCTAssertEqual(mockTransport.callCount, 0)
        XCTAssertEqual(mockTransport.transmittedBytes, 0)

        // Single-shot executeTurn also fails closed with .policyDenied when unapproved PII is present
        do {
            _ = try await orchestrator.executeTurn(unconfirmedRequest)
            XCTFail("Expected executeTurn to throw .policyDenied on unconfirmed PII")
        } catch let error as SafeError {
            XCTAssertEqual(error.code, .policyDenied)
        }
        XCTAssertEqual(mockTransport.callCount, 0)

        // Step B: Approved redacted prompt executes via CloudTransportClient with ONLY APPROVED_CLOUD evidence,
        // strips ```vaultlens-rich-v1```, and locally rehydrates [EMAIL_1] in cleanMarkdown.
        let cloudStreamedReply = """
        Prepared the Apollo Q1 launch brief for [EMAIL_1] based on `ev_0_1`.

        ```vaultlens-rich-v1
        {
          "schemaVersion": 1,
          "blocks": [
            {
              "kind": "SOURCE_PREVIEW",
              "blockId": "src_apollo_1",
              "title": "Apollo Public Launch Roadmap",
              "evidenceHandle": "ev_0_1"
            }
          ]
        }
        ```
        """
        mockTransport.configureReply(
            text: cloudStreamedReply,
            chunks: [
                CloudStreamChunk(textDelta: "Prepared the Apollo Q1 launch brief for [EMAIL_1] based on `ev_0_1`.\n\n"),
                CloudStreamChunk(textDelta: "```vaultlens-rich-v1\n{\"schemaVersion\":1,\"blocks\":[{\"kind\":\"SOURCE_PREVIEW\",\"blockId\":\"src_apollo_1\",\"title\":\"Apollo Public Launch Roadmap\",\"evidenceHandle\":\"ev_0_1\"}]}\n```"),
            ]
        )

        let approvedRequest = ChatTurnRequest(
            profileId: Self.profileId,
            userPrompt: rawPiiPrompt,
            requestedMode: .onlyInCloud,
            vaultUnlocked: false,
            approvedRedactedPrompt: redaction.sanitizedText,
            humanConfirmedCloudSend: true
        )

        let cloudResponse = try await orchestrator.executeTurn(approvedRequest)

        XCTAssertEqual(mockTransport.callCount, 1)
        let sentCloudPrompt = try XCTUnwrap(mockTransport.recordedPrompts.first)

        // Outbound cloud prompt MUST contain redacted placeholders & APPROVED_CLOUD token,
        // and MUST NOT contain raw PII, NEVER record text, or VAULT record text.
        XCTAssertTrue(sentCloudPrompt.contains("[EMAIL_1]"))
        XCTAssertTrue(sentCloudPrompt.contains("[PHONE_1]"))
        XCTAssertFalse(sentCloudPrompt.contains("founder@vaultlens.io"))
        XCTAssertFalse(sentCloudPrompt.contains("555-0142"))
        XCTAssertTrue(sentCloudPrompt.contains("APOLLO_APPROVED_CLOUD_TOKEN_903"))
        XCTAssertFalse(sentCloudPrompt.contains("APOLLO_NEVER_PRIVATE_TOKEN_701"))
        XCTAssertFalse(sentCloudPrompt.contains("Apollo Internal Compensation Plan"))
        XCTAssertFalse(sentCloudPrompt.contains("APOLLO_VAULT_SEALED_TOKEN_802"))
        XCTAssertFalse(sentCloudPrompt.contains("Apollo Sealed Board Acquisition Term Sheet"))

        // Verify local rehydration of [EMAIL_1], rich block extraction, and metadata-only ExecutionTrace
        XCTAssertEqual(cloudResponse.observedSource, .inCloud)
        XCTAssertEqual(cloudResponse.evidenceSnippets.map(\.recordId), [approvedRecordId])
        XCTAssertTrue(cloudResponse.cleanMarkdown.contains("founder@vaultlens.io"))
        XCTAssertFalse(cloudResponse.cleanMarkdown.contains("vaultlens-rich-v1"))
        XCTAssertEqual(cloudResponse.richProposals.map(\.blockId), ["src_apollo_1"])
        XCTAssertNotNil(cloudResponse.trace.permitId)
        XCTAssertFalse(cloudResponse.trace.deviceOnlyActive)
        XCTAssertGreaterThanOrEqual(cloudResponse.trace.redactionCount, 2)
    }

    // MARK: - 5. SmartTitleGenerator Fast Title Sanitization

    func testSmartTitleGeneratorDeriveFastTitleStripsConversationalFillerAndMarkdown() {
        let markdownAndFiller = "### Can you please summarize **Q4 Cloud Spend** and `[Infra KPIs](https://example.com)`?"
        XCTAssertEqual(
            SmartTitleGenerator.deriveFastTitle(from: markdownAndFiller),
            "Q4 Cloud Spend and Infra KPIs"
        )

        let codeAndCompoundFiller = "Could you please explain `vaultlens-rich-v1` ~~legacy~~ **Decimal** chart binding?"
        XCTAssertEqual(
            SmartTitleGenerator.deriveFastTitle(from: codeAndCompoundFiller),
            "Vaultlens-rich-v1 legacy Decimal chart binding"
        )

        let questionFiller = "> What are the key takeaways from **Project Orion** launch notes?"
        XCTAssertEqual(
            SmartTitleGenerator.deriveFastTitle(from: questionFiller),
            "The key takeaways from Project Orion"
        )

        // Blank, punctuation-only, or filler-only inputs safely return defaultFallbackTitle ("New Chat")
        XCTAssertEqual(
            SmartTitleGenerator.deriveFastTitle(from: "   ???   "),
            SmartTitleGenerator.defaultFallbackTitle
        )
        XCTAssertEqual(
            SmartTitleGenerator.deriveFastTitle(from: "Can you please summarize?"),
            SmartTitleGenerator.defaultFallbackTitle
        )
    }

    // MARK: - 6. Tiered ScopedRetrieval Isolation (Local All-Access vs Cloud-Eligible vs Protected-Only)

    func testScopedRetrievalRetrieveTieredGrantsLocalAllAccessWhileIsolatingProtectedNotesFromCloud() throws {
        let db = try VaultLensDatabase(path: ":memory:")
        defer { db.close() }

        let timestamp = "2026-11-30T08:00:00.000Z"
        let approvedNoteId = "77777777-7777-4777-8777-777777777771"
        let neverNoteId = "77777777-7777-4777-8777-777777777772"
        let vaultNoteId = "77777777-7777-4777-8777-777777777773"
        let vaultKeyId = "77777777-7777-4777-8777-777777777779"

        // 1. Normal note with .approvedCloud egress
        try db.upsertNormalRecord(
            NormalRecordEntity(
                id: approvedNoteId,
                profileId: Self.profileId,
                revision: 1,
                kind: .note,
                title: "Orion Public Architecture Overview",
                markdownBody: "Orion service mesh public routing topology ORION_CLOUD_OK_101.",
                tags: ["orion"],
                storageTier: .normal,
                egressPolicy: .approvedCloud,
                syncPolicy: .ciphertextOptIn,
                policyVersion: 1,
                createdAt: timestamp,
                updatedAt: timestamp
            )
        )

        // 2. Normal note with .never egress (Local-Only protected)
        try db.upsertNormalRecord(
            NormalRecordEntity(
                id: neverNoteId,
                profileId: Self.profileId,
                revision: 1,
                kind: .note,
                title: "Orion Internal Incident Postmortem",
                markdownBody: "Confidential root cause ORION_NEVER_PROTECTED_202 for Orion cluster.",
                tags: ["orion"],
                storageTier: .normal,
                egressPolicy: .never,
                syncPolicy: .never,
                policyVersion: 1,
                createdAt: timestamp,
                updatedAt: timestamp
            )
        )

        // 3. Unlocked Sealed Vault note in VaultRamSearchIndex
        let ramIndex = VaultRamSearchIndex()
        ramIndex.upsert(
            VaultUnlockedItem(
                id: vaultNoteId,
                profileId: Self.profileId,
                revision: 1,
                kind: .note,
                title: "Orion Sealed Acquisition Term Sheet",
                secretOrBody: "Sealed board ceiling ORION_VAULT_PROTECTED_303 for Orion deal.",
                tags: ["orion"],
                createdAt: timestamp,
                updatedAt: timestamp
            )
        )

        let retrieval = ScopedRetrieval(
            database: db,
            ftsIndex: NormalFtsIndex(database: db),
            vaultRamIndex: ramIndex,
            vaultSession: .init(initialLockEpoch: 0)
        )
        try retrieval.vaultSession.unlockWithRawDek(
            dek: Data(repeating: 0x5A, count: 32),
            keyId: vaultKeyId,
            namespace: Self.profileId
        )
        XCTAssertTrue(retrieval.vaultSession.isUnlocked)

        let tiered = try retrieval.retrieveTiered(
            query: "Orion",
            profileId: Self.profileId,
            includeVault: true,
            limit: 10
        )

        // Local AI receives full workspace context (.approvedCloud + .never + unlocked .vault)
        XCTAssertEqual(
            Set(tiered.allLocalSnippets.map(\.recordId)),
            [approvedNoteId, neverNoteId, vaultNoteId]
        )

        // Cloud-eligible snippets strictly contain ONLY .approvedCloud Normal records
        XCTAssertEqual(tiered.cloudEligibleSnippets.map(\.recordId), [approvedNoteId])

        // Protected-only snippets strictly isolate .never and unlocked .vault records
        XCTAssertEqual(
            Set(tiered.protectedOnlySnippets.map(\.recordId)),
            [neverNoteId, vaultNoteId]
        )
        XCTAssertFalse(tiered.protectedOnlySnippets.contains(where: { $0.recordId == approvedNoteId }))

        // Once Vault locks, Vault RAM snippets are evicted immediately while .never remains protected-only
        retrieval.vaultSession.lock()
        let tieredAfterLock = try retrieval.retrieveTiered(
            query: "Orion",
            profileId: Self.profileId,
            includeVault: true,
            limit: 10
        )
        XCTAssertEqual(
            Set(tieredAfterLock.allLocalSnippets.map(\.recordId)),
            [approvedNoteId, neverNoteId]
        )
        XCTAssertEqual(tieredAfterLock.cloudEligibleSnippets.map(\.recordId), [approvedNoteId])
        XCTAssertEqual(tieredAfterLock.protectedOnlySnippets.map(\.recordId), [neverNoteId])
    }

    // MARK: - 7. Auto Cloud Fallback When On-Device Unavailable & Protected-Only Redaction Gate

    func testAutoRouteFallsBackToCloudWhenOnDeviceUnavailableAndOrchestratorGatesOnlyProtectedContent() async throws {
        // 1. RoutePolicyEngine.resolveDetailed routes .preferOnDevice ("Auto") directly to .firebaseCloud
        //    when onDeviceStatus != .available and !isDeviceOnly.
        let autoWhenHardwareUnavailable = RoutePolicyEngine.resolveDetailed(
            requestedMode: .preferOnDevice,
            isDeviceOnly: false,
            vaultUnlocked: false,
            remoteSnapshot: .defaultSnapshot,
            onDeviceStatus: .unavailableHardware
        )
        XCTAssertEqual(
            autoWhenHardwareUnavailable.route,
            .firebaseCloud(modelName: CloudModelAllowlist.defaultPrimaryModel)
        )
        XCTAssertEqual(
            autoWhenHardwareUnavailable.fallbackReason,
            "on_device_model_unavailable_cloud_fallback"
        )

        // Contrast: when Apple Intelligence IS available, Auto stays on-device first
        let autoWhenAvailable = RoutePolicyEngine.resolveDetailed(
            requestedMode: .preferOnDevice,
            isDeviceOnly: false,
            vaultUnlocked: false,
            remoteSnapshot: .defaultSnapshot,
            onDeviceStatus: .available
        )
        XCTAssertEqual(autoWhenAvailable.route, .onDeviceLocal)
        XCTAssertNil(autoWhenAvailable.fallbackReason)

        // 2. HybridChatOrchestrator emits .requiresRedactionApproval when requiresProtectedRedactionReview == true,
        //    while streaming directly without confirmation when skipPromptRedactionConfirmation == true on normal cloud-allowed content.
        let db = try VaultLensDatabase(path: ":memory:")
        defer { db.close() }

        let timestamp = "2026-11-30T08:15:00.000Z"
        let approvedRecordId = "88888888-8888-4888-8888-888888888881"
        try db.upsertNormalRecord(
            NormalRecordEntity(
                id: approvedRecordId,
                profileId: Self.profileId,
                revision: 1,
                kind: .note,
                title: "Zephyr Cloud Release Checklist",
                markdownBody: "Zephyr public rollout readiness verified ZEPHYR_CLOUD_ALLOWED_601.",
                tags: ["zephyr"],
                storageTier: .normal,
                egressPolicy: .approvedCloud,
                syncPolicy: .ciphertextOptIn,
                policyVersion: 1,
                createdAt: timestamp,
                updatedAt: timestamp
            )
        )

        let suiteName = "com.vaultlens.tests.orchestrator.autoroute.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let deviceOnlyState = DeviceOnlyState(isDeviceOnly: false, emergencyLocalOnly: false, userDefaults: defaults)
        let epochStore = PolicyEpochStore(initialEpoch: 1, activeProfileId: Self.profileId, userDefaults: defaults)
        let broker = NetworkAdmissionBroker(deviceOnlyState: deviceOnlyState, epochStore: epochStore)
        let retrieval = ScopedRetrieval(
            database: db,
            ftsIndex: NormalFtsIndex(database: db),
            vaultRamIndex: VaultRamSearchIndex(),
            vaultSession: .init(initialLockEpoch: 0)
        )

        let mockTransport = MockCloudTransportClient(responseText: "Zephyr release summary ready.")
        let orchestrator = HybridChatOrchestrator(
            database: db,
            retrieval: retrieval,
            broker: broker,
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore,
            onDeviceManager: OnDeviceFoundationModelManager(statusOverride: { .unavailableHardware }),
            cloudTransport: mockTransport,
            nowElapsedMsProvider: { 3_000 }
        )

        // Step A: Protected content review required -> MUST pause with .requiresRedactionApproval and 0 cloud calls
        let protectedRequest = ChatTurnRequest(
            profileId: Self.profileId,
            userPrompt: "Summarize the Zephyr rollout plan.",
            requestedMode: .preferOnDevice,
            vaultUnlocked: true,
            humanConfirmedCloudSend: false,
            requiresProtectedRedactionReview: true,
            protectedContextForRedaction: "Escalation owner lead@vaultlens.io with token api_key=sk-live-1234567890abcdef"
        )

        var protectedRedaction: RedactionResult?
        for await update in orchestrator.streamTurn(protectedRequest) {
            if case .requiresRedactionApproval(let result) = update {
                protectedRedaction = result
            } else if case .completed = update {
                XCTFail("Protected redaction review turn must not complete before user confirmation")
            }
        }

        let capturedProtectedRedaction = try XCTUnwrap(protectedRedaction)
        XCTAssertTrue(capturedProtectedRedaction.sanitizedText.contains("[EMAIL_1]"))
        XCTAssertTrue(capturedProtectedRedaction.sanitizedText.contains("[SECRET_1]"))
        XCTAssertFalse(capturedProtectedRedaction.sanitizedText.contains("lead@vaultlens.io"))
        XCTAssertEqual(mockTransport.callCount, 0)

        // Step B: Normal cloud-allowed content with skipPromptRedactionConfirmation == true
        //         streams directly via Auto -> Firebase Cloud without prompting for redaction confirmation!
        let directCloudRequest = ChatTurnRequest(
            profileId: Self.profileId,
            userPrompt: "Summarize our Zephyr release checklist notes and mention ops@vaultlens.io.",
            requestedMode: .preferOnDevice,
            vaultUnlocked: false,
            humanConfirmedCloudSend: false,
            requiresProtectedRedactionReview: false,
            skipPromptRedactionConfirmation: true
        )

        var sawRedactionPrompt = false
        var completedDirectResponse: ChatOrchestratorResponse?
        for await update in orchestrator.streamTurn(directCloudRequest) {
            switch update {
            case .requiresRedactionApproval:
                sawRedactionPrompt = true
            case .completed(let response):
                completedDirectResponse = response
            default:
                break
            }
        }

        XCTAssertFalse(sawRedactionPrompt)
        let directResponse = try XCTUnwrap(completedDirectResponse)
        XCTAssertEqual(mockTransport.callCount, 1)
        XCTAssertEqual(directResponse.observedSource, .inCloud)
        XCTAssertEqual(directResponse.evidenceSnippets.map(\.recordId), [approvedRecordId])
        XCTAssertEqual(
            directResponse.trace.routeFallbackReason,
            "on_device_model_unavailable_cloud_fallback"
        )
    }
}
