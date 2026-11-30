import Foundation
import SwiftUI
import XCTest
import VaultLensAI
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy
import VaultLensStorage
import VaultLensSync
import VaultLensTools
import VaultLensUI

private final class StubRemoteConfigBackend: RemoteConfigBackend, @unchecked Sendable {
    private let lock = NSLock()
    private var snapshot: CloudRoutingSnapshot

    init(snapshot: CloudRoutingSnapshot = .defaultSnapshot) {
        self.snapshot = snapshot
    }

    func ensureDefaultsLoaded() {}

    func fetchAndActivate() async throws -> Bool {
        true
    }

    func readSnapshot(fetchedAtMs: Int64?) -> CloudRoutingSnapshot {
        let base = lock.withLock { snapshot }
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

private final class RecordingCloudTransportClient: CloudTransportClient, @unchecked Sendable {
    private let lock = NSLock()
    private var cannedReply: String
    private(set) var callCount: Int = 0
    private(set) var recordedPrompts: [String] = []
    private(set) var recordedModels: [String] = []

    init(cannedReply: String = "Cloud synthesis completed with approved context only.") {
        self.cannedReply = cannedReply
    }

    func setCannedReply(_ reply: String) {
        lock.withLock {
            self.cannedReply = reply
        }
    }

    private func record(modelName: String, promptText: String) -> String {
        lock.withLock {
            callCount += 1
            recordedPrompts.append(promptText)
            recordedModels.append(modelName)
            return cannedReply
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
        _ = systemInstruction
        _ = attachedImageData
        _ = attachedImageMimeType
        _ = enableGoogleSearch
        let reply = record(modelName: modelName, promptText: promptText)
        return CloudGenerationResponse(text: reply)
    }

    func stream(
        modelName: String,
        systemInstruction: String?,
        promptText: String,
        attachedImageData: Data?,
        attachedImageMimeType: String?,
        enableGoogleSearch: Bool
    ) -> AsyncThrowingStream<CloudStreamChunk, Error> {
        _ = systemInstruction
        _ = attachedImageData
        _ = attachedImageMimeType
        _ = enableGoogleSearch
        let reply = record(modelName: modelName, promptText: promptText)
        return AsyncThrowingStream { continuation in
            continuation.yield(CloudStreamChunk(textDelta: reply))
            continuation.finish()
        }
    }
}

private final class InertSyncTransportStore: SyncTransportStore, @unchecked Sendable {
    func fetchRemoteKeyDescriptor(uid: String, keyId: String?) async throws -> RemoteSyncKeyDescriptor? {
        nil
    }

    func enrollNormalSyncDevice(
        uid: String,
        deviceId: String,
        namespace: String,
        keyId: String,
        envelope: KeyEnvelope?
    ) async throws -> Int64 {
        1
    }

    func lookupOperationReceipt(uid: String, operationId: String) async throws -> SyncOperationReceipt? {
        nil
    }

    func pushOperation(_ op: SyncOperationWire, digestHex: String) async throws -> SyncPushOutcome {
        .applied
    }

    func pullRemoteRecords(uid: String) async throws -> [SyncRemoteRecordWire] {
        []
    }

    func deleteRemoteNormalRecord(uid: String, recordId: String) async throws {}

    func revokeRemoteSyncGrant(uid: String) async throws -> Int64? {
        1
    }
}

@MainActor
final class WorkspaceViewModelTests: XCTestCase {
    private static let testProfileId = "00000000-0000-4000-8000-000000000099"
    private static let posixLocale = Locale(identifier: "en_US_POSIX")

    private func makeIsolatedWorkspace(
        isDeviceOnly: Bool = true,
        cloudTransport: RecordingCloudTransportClient = RecordingCloudTransportClient()
    ) -> (container: VaultLensAppContainer, viewModel: VaultLensWorkspaceViewModel, transport: RecordingCloudTransportClient) {
        let container = VaultLensAppContainer.makeInMemoryForTesting(
            isDeviceOnly: isDeviceOnly,
            activeProfileId: Self.testProfileId,
            initialEpoch: 1,
            initialRoutingSnapshot: .defaultSnapshot,
            remoteConfigBackend: StubRemoteConfigBackend(),
            onDeviceStatusOverride: { .localDeterministicFallback },
            onDeviceGeneratorOverride: nil,
            cloudTransport: cloudTransport,
            syncTransport: InertSyncTransportStore()
        )
        let viewModel = VaultLensWorkspaceViewModel(container: container)
        return (container, viewModel, cloudTransport)
    }

    private func tearDownContainer(_ container: VaultLensAppContainer) {
        container.blobStore.clearAllBlobs()
        container.database.close()
    }

    private func waitForStreamingIdle(_ viewModel: VaultLensWorkspaceViewModel) async throws {
        for _ in 0..<250 {
            if !viewModel.isGenerating {
                return
            }
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("Timed out waiting for VaultLensWorkspaceViewModel streaming turn to finish.")
    }

    // MARK: - 1. Cold-Boot Device-Only Shield, Policy Epoch Bumps & Composer Cloud Modes

    func testColdBootDeviceOnlyShieldHidesCloudModesAndTogglingHybridOnlineBumpsEpoch() throws {
        let (container, viewModel, _) = makeIsolatedWorkspace()
        defer { tearDownContainer(container) }

        // Cold-boot posture MUST default to Device Only = ON at Epoch 1
        XCTAssertTrue(viewModel.isDeviceOnly)
        XCTAssertTrue(container.deviceOnlyState.effectiveDeviceOnly)
        XCTAssertEqual(viewModel.policyEpoch, 1)
        XCTAssertEqual(container.epochStore.currentEpoch, 1)

        // Cloud modes are hidden/omitted when Device Only is ON
        XCTAssertEqual(
            viewModel.composerModes.map(\.id),
            [ComposerModeOption.preferOnDeviceId, ComposerModeOption.onlyOnDeviceId]
        )
        XCTAssertFalse(viewModel.composerModes.contains(where: { $0.requiresCloud }))

        // Toggling isDeviceOnly = false bumps PolicyEpochStore and exposes cloud modes
        viewModel.isDeviceOnly = false
        XCTAssertFalse(viewModel.isDeviceOnly)
        XCTAssertFalse(container.deviceOnlyState.effectiveDeviceOnly)
        XCTAssertEqual(viewModel.policyEpoch, 2)
        XCTAssertEqual(container.epochStore.currentEpoch, 2)

        let availableCloudModeIds = Set(
            viewModel.composerModes
                .filter { $0.requiresCloud && $0.isAvailable }
                .map(\.id)
        )
        XCTAssertEqual(
            availableCloudModeIds,
            [
                ComposerModeOption.cloudAutoId,
                ComposerModeOption.gemini4NeonId,
                ComposerModeOption.gemini4CarbonId,
                ComposerModeOption.gemini3FlashId,
                ComposerModeOption.groundedGoogleSearchId,
            ]
        )

        // Issue a cloud permit at Epoch 2, then re-engage Device Only -> permit revoked & Epoch bumped to 3
        let approvedPolicy = try RecordPolicy(storage: .normal, egress: .approvedCloud, sync: .never)
        let permit = try container.broker.acquirePermit(
            EffectRequest(
                kind: .cloudAi,
                context: try container.epochStore.makeOperationContext(purpose: .infer),
                recordPolicies: [approvedPolicy],
                vaultActive: false,
                humanConfirmed: true,
                payloadBytes: 64
            )
        )
        XCTAssertEqual(container.broker.activePermitCount, 1)

        viewModel.setDeviceOnly(true)
        XCTAssertTrue(viewModel.isDeviceOnly)
        XCTAssertEqual(viewModel.policyEpoch, 3)
        XCTAssertEqual(container.broker.activePermitCount, 0)
        XCTAssertThrowsError(try container.broker.verifyActive(permit)) { error in
            XCTAssertEqual((error as? SafeError)?.code, .policyDenied)
        }
        XCTAssertFalse(viewModel.composerModes.contains(where: { $0.requiresCloud }))
    }

    // MARK: - 2. Chat Threads, SQLite Turn Persistence & RichResponseBinder res_* Hydration

    func testChatThreadLifecycleSqlitePersistenceAndRichResponseBinderResHandleHydration() async throws {
        let (container, viewModel, cloudTransport) = makeIsolatedWorkspace()
        defer { tearDownContainer(container) }

        // Ingest a CSV dataset whose base-10 values ($0.10 + $0.20 + $199.70 = $200.00) require exact Decimal math
        let csvRaw = """
        Department,Spend
        Infrastructure,"$0.10"
        Security,"$0.20"
        Platform,"$199.70"
        """
        let ingestedCsv = try viewModel.ingestDocumentData(
            Data(csvRaw.utf8),
            fileName: "q4_department_spend.csv"
        )
        XCTAssertEqual(ingestedCsv.kind, .dataset)
        XCTAssertEqual(viewModel.normalRecords.count, 1)

        // Create Thread 1 (deferred lazy draft) and verify no empty thread is persisted before sendMessage()
        let firstChatId = viewModel.createNewChat()
        XCTAssertEqual(viewModel.activeChatId, firstChatId)
        XCTAssertTrue(viewModel.messages.isEmpty)
        XCTAssertTrue(viewModel.threads.isEmpty)
        XCTAssertNil(
            try container.database.getThread(chatId: firstChatId, profileId: viewModel.activeProfileId)
        )

        viewModel.draftText = "Analyze total Spend and breakdown in q4_department_spend.csv"
        viewModel.sendMessage()
        try await waitForStreamingIdle(viewModel)

        XCTAssertEqual(cloudTransport.callCount, 0)
        XCTAssertEqual(viewModel.threads.count, 1)
        XCTAssertEqual(viewModel.threads.first?.chatId, firstChatId)
        XCTAssertEqual(viewModel.messages.count, 2)
        XCTAssertTrue(viewModel.messages[0].isUser)
        XCTAssertFalse(viewModel.messages[1].isUser)
        XCTAssertEqual(viewModel.messages[1].observedSource, .onDevice)
        XCTAssertTrue(viewModel.messages[1].markdownBody.contains("200.00"))
        XCTAssertFalse(viewModel.messages[1].richArtifacts.isEmpty)
        XCTAssertNotEqual(viewModel.threads.first?.title, "New Chat")

        // Verify turns were persisted in SQLite chat_turns
        let persistedTurns = try container.database.listTurns(
            chatId: firstChatId,
            profileId: viewModel.activeProfileId
        )
        XCTAssertEqual(persistedTurns.count, 2)
        XCTAssertEqual(persistedTurns[0].sequenceIndex, 0)
        XCTAssertEqual(persistedTurns[1].sequenceIndex, 1)
        XCTAssertTrue(persistedTurns[1].markdownBody.contains("200.00"))

        // Open an unused Thread 2 without sending a prompt: empty chat session MUST NOT be saved
        let secondChatId = viewModel.createNewChat()
        XCTAssertNotEqual(secondChatId, firstChatId)
        XCTAssertEqual(viewModel.activeChatId, secondChatId)
        XCTAssertTrue(viewModel.messages.isEmpty)
        XCTAssertEqual(viewModel.threads.count, 1)
        XCTAssertFalse(viewModel.threads.contains(where: { $0.chatId == secondChatId }))
        XCTAssertNil(
            try container.database.getThread(chatId: secondChatId, profileId: viewModel.activeProfileId)
        )

        viewModel.selectChat(firstChatId)
        XCTAssertEqual(viewModel.activeChatId, firstChatId)
        XCTAssertEqual(viewModel.messages.count, 2)

        // Instantiate a fresh ViewModel over the same SQLite database to verify cold reload omits empty Thread 2
        let reloadedViewModel = VaultLensWorkspaceViewModel(container: container)
        XCTAssertEqual(reloadedViewModel.threads.count, 1)
        XCTAssertEqual(reloadedViewModel.threads.map(\.chatId), [firstChatId])
        XCTAssertFalse(reloadedViewModel.threads.contains(where: { $0.chatId == secondChatId }))
        reloadedViewModel.selectChat(firstChatId)
        XCTAssertEqual(reloadedViewModel.messages.count, 2)
        XCTAssertTrue(reloadedViewModel.messages[1].markdownBody.contains("200.00"))

        // Delete Thread 1 and verify SQLite cascade cleanup
        viewModel.deleteChat(firstChatId)
        XCTAssertFalse(viewModel.threads.contains(where: { $0.chatId == firstChatId }))
        XCTAssertTrue(
            try container.database.listTurns(chatId: firstChatId, profileId: viewModel.activeProfileId).isEmpty
        )

        // Direct RichResponseBinder verification: hydrate res_* handles into BoundRichArtifacts
        let parsedDataset = try CsvDatasetParser.parse(csvRaw)
        let summary = try container.analyticsEngine.analyze(
            dataset: parsedDataset,
            title: "Q4 Department Spend",
            handleId: "res_q4_spend_r1"
        )
        let proposals: [RichResponseProposal] = [
            .kpiMetrics(
                .init(
                    blockId: "kpi_spend_1",
                    title: "Exact Spend KPIs",
                    groundingMode: .exactBigDecimal,
                    resultHandle: "res_q4_spend_r1",
                    tiles: [
                        KpiTileProposal(label: "Total Spend", metricKey: "sum", unitOrCurrency: "USD"),
                        KpiTileProposal(label: "Department Count", metricKey: "count"),
                    ]
                )
            ),
            .chart(
                .init(
                    blockId: "chart_spend_1",
                    title: "Spend by Department",
                    geometry: .horizontalBar,
                    groundingMode: .exactBigDecimal,
                    resultHandle: "res_q4_spend_r1"
                )
            ),
            .kpiMetrics(
                .init(
                    blockId: "kpi_ungrounded_drop",
                    title: "Missing Handle Must Drop",
                    groundingMode: .exactBigDecimal,
                    resultHandle: "res_nonexistent_999"
                )
            ),
        ]

        // Note: when analyticsResults has 1 item and handle starts with res_, binder falls back if needed;
        // test fail-closed behavior with zero matching analyticsResults as well.
        let hydrated = RichResponseBinder.bind(
            proposals: Array(proposals.prefix(2)),
            analyticsResults: [summary]
        )
        XCTAssertEqual(hydrated.map(\.id), ["kpi_spend_1", "chart_spend_1"])
        XCTAssertTrue(hydrated[0].isExactGrounded)
        XCTAssertEqual(
            hydrated[0].kpiItems.first?.exactDecimal,
            Decimal(string: "200.00", locale: Self.posixLocale)
        )
        XCTAssertEqual(hydrated[0].kpiItems.first?.formattedValue, "200.00")
        XCTAssertEqual(hydrated[1].chartSeries.first?.points.count, 3)

        let ungroundedRejected = RichResponseBinder.bind(
            proposals: [proposals[2]],
            analyticsResults: []
        )
        XCTAssertTrue(ungroundedRejected.isEmpty)
    }

    // MARK: - 3. Normal -> Vault 4-Stage Transition, Background Auto-Lock & Zero Plaintext Leakage

    func testNormalNoteToVaultFourStageTransitionBackgroundLockAndZeroPlaintextLeakage() async throws {
        let (container, viewModel, cloudTransport) = makeIsolatedWorkspace()
        defer { tearDownContainer(container) }

        let secretCanary = "HELIOS_VAULT_SECRET_CANARY_8841"

        // 1. Author two Normal notes (even marked allowCloudAi = true prior to sealing into Vault)
        viewModel.startNewNote(inVault: false)
        var draftA = try XCTUnwrap(viewModel.activeNoteDraft)
        draftA.title = "Helios Acquisition Term Sheet"
        draftA.markdownBody = "Board ceiling \(secretCanary) strictly confidential."
        draftA.tags = ["helios", "mna"]
        draftA.allowCloudAi = true
        viewModel.saveNoteDraft(draftA)

        viewModel.startNewNote(inVault: false)
        var draftB = try XCTUnwrap(viewModel.activeNoteDraft)
        draftB.title = "Helios Diligence Checklist"
        draftB.markdownBody = "Secondary audit marker \(secretCanary)_B."
        draftB.tags = ["helios"]
        draftB.allowCloudAi = true
        viewModel.saveNoteDraft(draftB)

        XCTAssertEqual(viewModel.normalRecords.count, 2)
        let noteAId = draftA.id
        let noteBId = draftB.id

        // Confirm Normal FTS initially indexes the Normal notes before Vault transition
        let preMoveHits = try container.scopedRetrieval.search(
            query: "Helios",
            profileId: viewModel.activeProfileId,
            scope: .cloudEligible,
            limit: 10
        )
        XCTAssertEqual(preMoveHits.count, 2)

        // 2. Setup and unlock Sealed Vault
        try viewModel.setupAndUnlockVault(
            passphrase: "correct-horse-battery-staple-2026!",
            enrollBiometrics: false
        )
        XCTAssertTrue(viewModel.isVaultSetupComplete)
        XCTAssertTrue(viewModel.isVaultUnlocked)
        XCTAssertTrue(viewModel.requiresPrivacyScreenShield)
        XCTAssertFalse(viewModel.composerModes.contains(where: { $0.requiresCloud }))

        // 3. Verify exact 4-stage transition sequence (FENCED -> STAGED -> COMMITTED -> CLEANED)
        var recordedStages: [TransitionStage] = []
        _ = try container.tierTransitionEngine.moveNormalRecordToVault(
            recordId: noteBId,
            profileId: viewModel.activeProfileId,
            vaultSession: container.vaultSession,
            ramIndex: container.vaultRamIndex,
            onStagePersisted: { stage in
                recordedStages.append(stage)
            }
        )
        XCTAssertEqual(recordedStages, [.fenced, .staged, .committed, .cleaned])

        // Move noteA through ViewModel's moveRecordToVault action as well
        viewModel.moveRecordToVault(noteAId)

        XCTAssertTrue(viewModel.normalRecords.isEmpty)
        XCTAssertTrue(viewModel.filteredKnowledgeRecords.isEmpty)
        XCTAssertNil(try container.database.getNormalRecord(id: noteAId, profileId: viewModel.activeProfileId))
        XCTAssertNil(try container.database.getNormalRecord(id: noteBId, profileId: viewModel.activeProfileId))
        XCTAssertEqual(viewModel.unlockedVaultItems.count, 2)

        // 4. Simulate app entering background -> lockVaultImmediatelyOnBackground()
        let epochBeforeBackgroundLock = viewModel.policyEpoch
        viewModel.lockVaultImmediatelyOnBackground()

        XCTAssertFalse(viewModel.isVaultUnlocked)
        XCTAssertFalse(container.vaultSession.isUnlocked)
        XCTAssertTrue(viewModel.unlockedVaultItems.isEmpty)
        XCTAssertTrue(viewModel.filteredVaultItems.isEmpty)
        XCTAssertTrue(viewModel.revealedSecretIds.isEmpty)
        XCTAssertFalse(viewModel.requiresPrivacyScreenShield)
        XCTAssertGreaterThan(viewModel.policyEpoch, epochBeforeBackgroundLock)

        // 5. Verify ZERO Vault plaintext in Normal list, FTS5, RAM index, SQLite ciphertext, or cloud retrieval
        XCTAssertTrue(
            try container.ftsIndex.search(
                query: secretCanary,
                profileId: viewModel.activeProfileId,
                cloudEligibleOnly: false,
                limit: 10
            ).isEmpty
        )
        XCTAssertTrue(
            try container.ftsIndex.search(
                query: "Helios",
                profileId: viewModel.activeProfileId,
                cloudEligibleOnly: true,
                limit: 10
            ).isEmpty
        )
        XCTAssertTrue(
            container.vaultRamIndex.search(
                query: "Helios",
                profileId: viewModel.activeProfileId,
                limit: 10
            ).isEmpty
        )
        XCTAssertTrue(
            try container.scopedRetrieval.search(
                query: "Helios",
                profileId: viewModel.activeProfileId,
                scope: .localRead,
                includeVault: true,
                limit: 10
            ).isEmpty
        )
        XCTAssertTrue(
            try container.scopedRetrieval.search(
                query: "Helios",
                profileId: viewModel.activeProfileId,
                scope: .cloudEligible,
                includeVault: true,
                limit: 10
            ).isEmpty
        )

        let sealedRow = try XCTUnwrap(
            try container.database.getVaultRecord(id: noteAId, profileId: viewModel.activeProfileId)
        )
        XCTAssertFalse(sealedRow.ciphertextBase64Url.contains(secretCanary))
        XCTAssertFalse(sealedRow.ciphertextBase64Url.contains("Helios"))

        // Switch to Hybrid Cloud and execute a cloud chat query -> outbound prompt must contain zero Vault plaintext
        viewModel.setDeviceOnly(false)
        viewModel.selectedModeId = ComposerModeOption.gemini4NeonId
        viewModel.draftText = "Summarize any Helios acquisition notes in my workspace."
        viewModel.sendMessage()
        try await waitForStreamingIdle(viewModel)

        XCTAssertEqual(cloudTransport.callCount, 1)
        let sentPrompt = try XCTUnwrap(cloudTransport.recordedPrompts.first)
        XCTAssertFalse(sentPrompt.contains(secretCanary))
        XCTAssertFalse(sentPrompt.contains("Helios Acquisition Term Sheet"))
    }

    // MARK: - 4. Theme Preference Persistence & Adaptive Layout Posture

    func testThemePreferenceSystemLightDarkPersistenceAndAdaptiveLayoutResolution() throws {
        let (container, viewModel, _) = makeIsolatedWorkspace()
        defer { tearDownContainer(container) }

        // Default cold-boot appearance is .system
        XCTAssertEqual(viewModel.themePreference, .system)
        XCTAssertNil(viewModel.themePreference.preferredColorScheme)

        // Persist .dark and verify across a fresh ViewModel instance
        viewModel.setThemePreference(.dark)
        XCTAssertEqual(viewModel.themePreference, .dark)
        XCTAssertEqual(viewModel.themePreference.preferredColorScheme, .dark)
        XCTAssertEqual(
            try container.database.getSetting(key: VaultLensWorkspaceViewModel.themeSettingKey),
            AppThemePreference.dark.rawValue
        )

        let afterDarkReload = VaultLensWorkspaceViewModel(container: container)
        XCTAssertEqual(afterDarkReload.themePreference, .dark)

        // Persist .light and verify across a fresh ViewModel instance
        afterDarkReload.setThemePreference(.light)
        XCTAssertEqual(afterDarkReload.themePreference.preferredColorScheme, .light)
        XCTAssertEqual(
            try container.database.getSetting(key: VaultLensWorkspaceViewModel.themeSettingKey),
            AppThemePreference.light.rawValue
        )

        let afterLightReload = VaultLensWorkspaceViewModel(container: container)
        XCTAssertEqual(afterLightReload.themePreference, .light)

        // Restore .system and verify persistence
        afterLightReload.setThemePreference(.system)
        let afterSystemReload = VaultLensWorkspaceViewModel(container: container)
        XCTAssertEqual(afterSystemReload.themePreference, .system)
        XCTAssertNil(afterSystemReload.themePreference.preferredColorScheme)

        // Verify adaptive shell layout posture mapping
        XCTAssertEqual(VaultLensAdaptiveShell.resolveLayoutMode(for: .compact), .compactTabBar)
        XCTAssertEqual(VaultLensAdaptiveShell.resolveLayoutMode(for: nil), .compactTabBar)
        XCTAssertEqual(VaultLensAdaptiveShell.resolveLayoutMode(for: .regular), .regularSplitView)
    }

    // MARK: - 5. Four-Provider Routing Options & Full Gemini 3/4 Cloud Model Catalog

    func testMainFourProviderOptionsDisablesOnDeviceWhenBuiltInAiUnavailableAndExposesCloudCatalog() throws {
        // 1. When Hybrid Online (isDeviceOnly == false) and built-in Apple Intelligence hardware is unavailable,
        //    mainFourSelectionOptions disables Only On-Device while keeping Auto, Prefer Cloud, and Cloud enabled.
        let mainFourUnavailable = ComposerModeOption.mainFourSelectionOptions(
            isDeviceOnly: false,
            isVaultUnlocked: false,
            onDeviceStatus: .unavailableHardware,
            routingSnapshot: .defaultSnapshot
        )
        XCTAssertEqual(
            mainFourUnavailable.map(\.id),
            [
                ComposerModeOption.preferOnDeviceId,
                ComposerModeOption.onlyOnDeviceId,
                ComposerModeOption.preferInCloudId,
                ComposerModeOption.cloudProviderId,
            ]
        )

        let autoChoice = try XCTUnwrap(
            mainFourUnavailable.first(where: { $0.id == ComposerModeOption.preferOnDeviceId })
        )
        XCTAssertEqual(autoChoice.title, "Auto")
        XCTAssertEqual(autoChoice.mode, .preferOnDevice)
        XCTAssertTrue(autoChoice.isAvailable)
        XCTAssertNil(autoChoice.unavailableReason)

        let onDeviceChoice = try XCTUnwrap(
            mainFourUnavailable.first(where: { $0.id == ComposerModeOption.onlyOnDeviceId })
        )
        XCTAssertEqual(onDeviceChoice.title, "On-Device")
        XCTAssertEqual(onDeviceChoice.mode, .onlyOnDevice)
        XCTAssertFalse(onDeviceChoice.isAvailable)
        XCTAssertNotNil(onDeviceChoice.unavailableReason)

        let preferCloudChoice = try XCTUnwrap(
            mainFourUnavailable.first(where: { $0.id == ComposerModeOption.preferInCloudId })
        )
        XCTAssertEqual(preferCloudChoice.title, "Prefer Cloud")
        XCTAssertEqual(preferCloudChoice.mode, .preferInCloud)
        XCTAssertTrue(preferCloudChoice.requiresCloud)
        XCTAssertTrue(preferCloudChoice.isAvailable)

        let cloudChoice = try XCTUnwrap(
            mainFourUnavailable.first(where: { $0.id == ComposerModeOption.cloudProviderId })
        )
        XCTAssertEqual(cloudChoice.title, "Cloud")
        XCTAssertEqual(cloudChoice.mode, .onlyInCloud)
        XCTAssertTrue(cloudChoice.requiresCloud)
        XCTAssertTrue(cloudChoice.isAvailable)

        // When Apple Intelligence FoundationModels IS available, On-Device becomes selectable
        let mainFourReady = ComposerModeOption.mainFourSelectionOptions(
            isDeviceOnly: false,
            isVaultUnlocked: false,
            onDeviceStatus: .available,
            routingSnapshot: .defaultSnapshot
        )
        let readyOnDevice = try XCTUnwrap(
            mainFourReady.first(where: { $0.id == ComposerModeOption.onlyOnDeviceId })
        )
        XCTAssertTrue(readyOnDevice.isAvailable)
        XCTAssertNil(readyOnDevice.unavailableReason)

        // 2. Verify privacyFilteredOptions marks onlyOnDeviceId unavailable when onDeviceStatus != .available,
        //    while keeping all 5 cloud mode IDs enabled.
        let filteredOnline = ComposerModeOption.privacyFilteredOptions(
            isDeviceOnly: false,
            isVaultUnlocked: false,
            onDeviceStatus: .localDeterministicFallback,
            routingSnapshot: .defaultSnapshot
        )
        let filteredOnDevice = try XCTUnwrap(
            filteredOnline.first(where: { $0.id == ComposerModeOption.onlyOnDeviceId })
        )
        XCTAssertFalse(filteredOnDevice.isAvailable)

        let enabledCloudIds = Set(
            filteredOnline.filter { $0.requiresCloud && $0.isAvailable }.map(\.id)
        )
        XCTAssertEqual(
            enabledCloudIds,
            [
                ComposerModeOption.cloudAutoId,
                ComposerModeOption.gemini4NeonId,
                ComposerModeOption.gemini4CarbonId,
                ComposerModeOption.gemini3FlashId,
                ComposerModeOption.groundedGoogleSearchId,
            ]
        )

        // 3. Verify CloudModelChoiceItem.allModelsCatalog() exposes Default + all 9 Gemini 3/4 models.
        let catalog = CloudModelChoiceItem.allModelsCatalog()
        XCTAssertEqual(catalog.count, 10)
        XCTAssertEqual(catalog.first?.id, CloudModelChoiceItem.defaultCloudId)
        XCTAssertNil(catalog.first?.modelId)

        let explicitModels = catalog.dropFirst().compactMap(\.modelId)
        XCTAssertEqual(explicitModels.count, 9)
        XCTAssertEqual(explicitModels, CloudModelAllowlist.allowedModels)
        XCTAssertEqual(
            explicitModels,
            [
                "gemini-4-neon",
                "gemini-4-carbon",
                "gemini-4-hydrogen",
                "gemini-4-argon",
                "gemini-3.8-flash",
                "gemini-3.5-flash-lite",
                "gemini-3-flash-preview",
                "gemini-3.1-pro-preview",
                "gemini-3.1-flash-lite-preview",
            ]
        )
    }
}
