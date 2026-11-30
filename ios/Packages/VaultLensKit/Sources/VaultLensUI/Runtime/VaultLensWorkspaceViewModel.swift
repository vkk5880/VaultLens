import Foundation
import Observation
import UIKit
import VaultLensAI
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy
import VaultLensStorage
import VaultLensSync
import VaultLensTools

/// `@MainActor` `@Observable` workspace view-model coordinating all 5 VaultLens tabs (`Chat`, `Knowledge`,
/// `Vault`, `Sync`, `Settings`), multi-chat thread lifecycle, streaming hybrid AI + PII redaction consent,
/// FTS5 knowledge CRUD + file ingestion + exact `Decimal` CSV analytics, Sealed Vault lifecycle + biometrics +
/// `.vaultlens.json` backup archives, E2EE Cloud Sync + QR recovery + conflict resolution, and `ArtifactWorkspace`.
@MainActor
@Observable
public final class VaultLensWorkspaceViewModel {
    public static let themeSettingKey = "ui:theme_preference"
    public static let vaultEnvelopeSettingPrefix = "vault:key_envelope:"

    public let container: VaultLensAppContainer
    public let speechController: OfflineSpeechController

    // MARK: - Navigation, Theme & Privacy Posture

    public var selectedTab: VaultLensTab = .chat

    public var themePreference: AppThemePreference {
        didSet {
            guard oldValue != themePreference else { return }
            try? container.database.setSetting(
                key: Self.themeSettingKey,
                value: themePreference.rawValue
            )
        }
    }

    public var isDeviceOnly: Bool {
        didSet {
            guard !suppressDeviceOnlyObserver, oldValue != isDeviceOnly else { return }
            applyDeviceOnlyTransition(enabled: isDeviceOnly)
        }
    }

    public private(set) var emergencyLocalOnly: Bool
    public private(set) var policyEpoch: Int64
    public private(set) var activeProfileId: String
    public private(set) var onDeviceAiStatus: OnDeviceAiStatus
    public private(set) var routingSnapshot: CloudRoutingSnapshot
    public private(set) var isRefreshingRouting: Bool = false
    public private(set) var composerModes: [ComposerModeOption] = []

    // MARK: - Chat Threads & Streaming State

    public private(set) var threads: [ChatThreadEntity] = []
    public private(set) var activeChatId: String = ""
    public private(set) var messages: [ChatMessageUiModel] = []
    public var draftText: String = ""
    public var selectedModeId: String = ComposerModeOption.preferOnDeviceId
    public var attachedImage: ComposerImageAttachment?
    public private(set) var isGenerating: Bool = false
    public var pendingRedactionApproval: PendingSanitizePromptState?
    public var chatStatusBanner: String?
    public var showExecutionInspector: Bool = false

    // MARK: - Knowledge Browser & Editor State

    public var knowledgeSearchQuery: String = ""
    public var selectedKnowledgeFilter: KnowledgeFilterChip = .all
    public private(set) var normalRecords: [NormalRecordEntity] = []
    public var selectedSourceRecord: NormalRecordEntity?
    public var activeNoteDraft: NoteEditorDraft?
    public private(set) var activeTransitionStage: TransitionStage?
    public var knowledgeStatusMessage: String?

    // MARK: - Sealed Vault State

    public private(set) var isVaultSetupComplete: Bool = false
    public private(set) var isVaultUnlocked: Bool = false
    public private(set) var isVaultReadOnly: Bool = false
    public private(set) var biometryKind: VaultBiometryKind = .none
    public private(set) var isBiometricUnlockAvailable: Bool = false
    public private(set) var isBiometricEnrolled: Bool = false
    public var vaultSearchQuery: String = ""
    public private(set) var unlockedVaultItems: [VaultUnlockedItem] = []
    public private(set) var revealedSecretIds: Set<String> = []
    public var vaultStatusMessage: String?
    public var vaultErrorMessage: String?

    // MARK: - Sync Hub State

    public private(set) var syncScopeState: AccountScopeState
    public private(set) var isNormalSyncKeyUnlocked: Bool = false
    public private(set) var normalSyncKeyAccessMode: KeyAccessMode?
    public private(set) var activeNormalSyncKeyId: String?
    public private(set) var pendingOutboxCount: Int = 0
    public private(set) var syncConflicts: [SyncConflictItem] = []
    public private(set) var lastSyncSummary: SyncSummary?
    public private(set) var isSyncing: Bool = false
    public var syncStatusMessage: String?
    public var showRecoveryTransferSheet: Bool = false
    public var showConflictResolutionSheet: Bool = false

    // MARK: - Settings & Artifact Workspace State

    public var settingsStatusMessage: String?
    public var activeWorkspaceArtifacts: [BoundRichArtifact] = []
    public var selectedWorkspaceArtifactId: String?
    public var activeWorkspaceObservedSource: ObservedInferenceSource = .onDevice
    public var isArtifactWorkspacePresented: Bool = false

    // MARK: - Private Runtime Bookkeeping

    private struct PendingTurnResumeContext {
        let chatId: String
        let userTurnId: String
        let userPrompt: String
        let requestedMode: RequestedSdkMode
        let targetModelOverride: String?
        let groundedSearchRequested: Bool
        let attachedImage: ComposerImageAttachment?
        let history: [String]
    }

    private var suppressDeviceOnlyObserver: Bool = false
    private var streamingTask: Task<Void, Never>?
    private var pendingResumeContext: PendingTurnResumeContext?
    private var inMemoryMessagesByChatId: [String: [ChatMessageUiModel]] = [:]
    private var richArtifactsByTurnId: [String: [BoundRichArtifact]] = [:]
    private var tracesByTurnId: [String: ExecutionTrace] = [:]
    private var allExecutionTraces: [ExecutionTrace] = []
    private var vaultLockListenerId: UUID?

    public init(container: VaultLensAppContainer = .makeLive()) {
        self.container = container
        self.speechController = OfflineSpeechController(deviceOnlyState: container.deviceOnlyState)

        let storedThemeRaw = try? container.database.getSetting(key: Self.themeSettingKey)
        self.themePreference = storedThemeRaw.flatMap(AppThemePreference.init(rawValue:)) ?? .system

        let epochSnap = container.epochStore.snapshot()
        self.policyEpoch = epochSnap.epoch
        self.activeProfileId = epochSnap.profileId

        let initialSnap = container.routingService.loadCachedOrDefault()
        self.routingSnapshot = initialSnap
        self.emergencyLocalOnly = container.deviceOnlyState.emergencyLocalOnly
        self.isDeviceOnly = container.deviceOnlyState.effectiveDeviceOnly
        self.onDeviceAiStatus = container.onDeviceModelManager.currentStatus()

        let initialSyncState = (try? container.accountScope.loadPersistedState(profileId: epochSnap.profileId))
            ?? AccountScopeState(
                profileId: epochSnap.profileId,
                deviceId: (try? container.accountScope.getOrCreateDeviceId()) ?? UUID().uuidString.lowercased(),
                policyEpoch: epochSnap.epoch
            )
        self.syncScopeState = initialSyncState

        self.vaultLockListenerId = container.vaultSession.addLockListener { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.syncVaultLockedUiState()
            }
        }

        reloadAllProfileState()
    }

    // MARK: - Derived Computed Properties

    /// Returns `true` whenever `PrivacyScreenShield` should obscure screenshots and app-switcher snapshots.
    public var requiresPrivacyScreenShield: Bool {
        isVaultUnlocked || !revealedSecretIds.isEmpty
    }

    /// Execution traces ordered newest-first across the current session.
    public var executionTraces: [ExecutionTrace] {
        let messageTraces = messages.compactMap(\.trace)
        var seen = Set<String>()
        var combined: [ExecutionTrace] = []
        for trace in (allExecutionTraces + messageTraces).reversed() {
            if seen.insert(trace.traceId).inserted {
                combined.append(trace)
            }
        }
        return combined
    }

    /// Filtered `NormalRecordEntity` list honoring FTS5 search query and `selectedKnowledgeFilter`.
    public var filteredKnowledgeRecords: [NormalRecordEntity] {
        let trimmed = knowledgeSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        let baseRecords: [NormalRecordEntity]
        if trimmed.isEmpty {
            baseRecords = normalRecords
        } else if let hits = try? container.ftsIndex.search(
            query: trimmed,
            profileId: activeProfileId,
            cloudEligibleOnly: false,
            limit: 50
        ), !hits.isEmpty {
            baseRecords = hits.map(\.record)
        } else {
            let lower = trimmed.lowercased()
            baseRecords = normalRecords.filter {
                $0.title.lowercased().contains(lower) ||
                    $0.markdownBody.lowercased().contains(lower) ||
                    $0.tags.contains(where: { $0.lowercased().contains(lower) })
            }
        }
        return baseRecords.filter { selectedKnowledgeFilter.matches($0) }
    }

    /// FTS5 snippet map keyed by `record.id` when `knowledgeSearchQuery` is non-empty.
    public var knowledgeSnippetsById: [String: String] {
        let trimmed = knowledgeSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty,
              let hits = try? container.ftsIndex.search(
                  query: trimmed,
                  profileId: activeProfileId,
                  cloudEligibleOnly: false,
                  limit: 50
              ) else {
            return [:]
        }
        return Dictionary(uniqueKeysWithValues: hits.map { ($0.record.id, $0.snippet) })
    }

    /// Filtered `VaultUnlockedItem` list powered by RAM-only `VaultRamSearchIndex` (plus title match for `.secret` items).
    public var filteredVaultItems: [VaultUnlockedItem] {
        guard isVaultUnlocked else { return [] }
        let trimmed = vaultSearchQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return unlockedVaultItems }

        let ramMatches = container.vaultRamIndex.search(
            query: trimmed,
            profileId: activeProfileId,
            limit: 50
        )
        let matchedIds = Set(ramMatches.map(\.id))
        let lower = trimmed.lowercased()
        let secretMatches = unlockedVaultItems.filter { item in
            item.kind == .secret && item.title.lowercased().contains(lower)
        }

        var seen = Set<String>()
        var combined: [VaultUnlockedItem] = []
        for item in (secretMatches + ramMatches + unlockedVaultItems.filter { matchedIds.contains($0.id) }) {
            if seen.insert(item.id).inserted {
                combined.append(item)
            }
        }
        return combined
    }

    // MARK: - Posture, Theme & URL Handling

    public func setThemePreference(_ preference: AppThemePreference) {
        themePreference = preference
    }

    public func setDeviceOnly(_ enabled: Bool) {
        if emergencyLocalOnly && !enabled {
            chatStatusBanner = "Emergency Local-Only kill-switch is active; Device Only cannot be disabled."
            return
        }
        if isDeviceOnly != enabled {
            isDeviceOnly = enabled
        } else {
            applyDeviceOnlyTransition(enabled: enabled)
        }
    }

    private func applyDeviceOnlyTransition(enabled: Bool) {
        let resolved = enabled || container.deviceOnlyState.emergencyLocalOnly
        container.deviceOnlyState.setDeviceOnly(resolved)
        policyEpoch = container.epochStore.bumpEpoch()
        container.broker.revokeAllPermits()

        if resolved {
            pendingRedactionApproval = nil
            pendingResumeContext = nil
            let currentMode = composerModes.first(where: { $0.id == selectedModeId })
            if isGenerating && (currentMode?.requiresCloud == true) {
                cancelStreamingTurn()
                chatStatusBanner = "Switched to Device Only Shield — active cloud request revoked."
            }
        } else {
            chatStatusBanner = nil
        }

        suppressDeviceOnlyObserver = true
        isDeviceOnly = resolved
        suppressDeviceOnlyObserver = false

        refreshComposerModes()
    }

    public func refreshComposerModes() {
        onDeviceAiStatus = container.onDeviceModelManager.currentStatus()
        routingSnapshot = container.routingService.currentSnapshot
        emergencyLocalOnly = container.deviceOnlyState.emergencyLocalOnly

        let nextModes = ComposerModeOption.privacyFilteredOptions(
            isDeviceOnly: isDeviceOnly,
            isVaultUnlocked: isVaultUnlocked,
            onDeviceStatus: onDeviceAiStatus,
            routingSnapshot: routingSnapshot
        )
        composerModes = nextModes

        if !nextModes.contains(where: { $0.id == selectedModeId && $0.isAvailable }) {
            selectedModeId = isVaultUnlocked
                ? ComposerModeOption.onlyOnDeviceId
                : ComposerModeOption.preferOnDeviceId
        }
    }

    public func handleOpenUrl(_ url: URL) -> Bool {
        container.handleOpenUrl(url)
    }

    // MARK: - Multi-Chat Thread Lifecycle & Streaming Chat

    @discardableResult
    public func createNewChat() -> String {
        cancelStreamingTurn()
        pendingRedactionApproval = nil
        pendingResumeContext = nil
        chatStatusBanner = nil

        let newChatId = UUID().uuidString.lowercased()
        let nowIso = formatUtcInstant()
        let thread = ChatThreadEntity(
            profileId: activeProfileId,
            chatId: newChatId,
            title: "New Chat",
            selectedModeId: selectedModeId,
            createdAt: nowIso,
            updatedAt: nowIso
        )

        if !isVaultUnlocked {
            try? container.database.upsertThread(thread)
        }
        threads.insert(thread, at: 0)
        activeChatId = newChatId
        messages = []
        inMemoryMessagesByChatId[newChatId] = []
        return newChatId
    }

    public func selectChat(_ chatId: String) {
        guard chatId != activeChatId else { return }
        cancelStreamingTurn()
        pendingRedactionApproval = nil
        pendingResumeContext = nil
        chatStatusBanner = nil

        activeChatId = chatId
        if let thread = threads.first(where: { $0.chatId == chatId }),
           composerModes.contains(where: { $0.id == thread.selectedModeId && $0.isAvailable }) {
            selectedModeId = thread.selectedModeId
        }
        loadMessages(for: chatId)
    }

    public func deleteChat(_ chatId: String) {
        if chatId == activeChatId {
            cancelStreamingTurn()
            pendingRedactionApproval = nil
            pendingResumeContext = nil
        }
        try? container.database.deleteThread(chatId: chatId, profileId: activeProfileId)
        inMemoryMessagesByChatId.removeValue(forKey: chatId)
        threads.removeAll(where: { $0.chatId == chatId })

        if activeChatId == chatId {
            if let next = threads.first {
                activeChatId = next.chatId
                loadMessages(for: next.chatId)
            } else {
                activeChatId = ""
                messages = []
            }
        }
    }

    public func sendMessage() {
        let prompt = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !prompt.isEmpty || attachedImage != nil else { return }

        let resolvedPrompt = prompt.isEmpty ? "Describe and analyze the attached image." : prompt
        let imageSnapshot = attachedImage
        draftText = ""
        attachedImage = nil
        chatStatusBanner = nil

        let targetChatId = activeChatId.isEmpty ? createNewChat() : activeChatId
        let activeOption = composerModes.first(where: { $0.id == selectedModeId }) ?? ComposerModeOption(
            id: ComposerModeOption.preferOnDeviceId,
            mode: .preferOnDevice,
            title: "Prefer On-Device",
            subtitle: "",
            badgeLabel: "On-Device",
            requiresCloud: false
        )

        let historyTurns = messages.suffix(6).map { turn in
            "\(turn.isUser ? "User" : "Assistant"): \(turn.markdownBody)"
        }

        let userTurnId = UUID().uuidString.lowercased()
        let userMessage = ChatMessageUiModel(
            id: userTurnId,
            chatId: targetChatId,
            isUser: true,
            markdownBody: resolvedPrompt,
            observedSource: .unknown,
            attachedImageLabel: imageSnapshot?.label,
            createdAt: formatUtcInstant()
        )
        messages.append(userMessage)
        inMemoryMessagesByChatId[targetChatId] = messages
        updateThreadTitleIfNeeded(chatId: targetChatId, firstPrompt: resolvedPrompt)

        let resumeCtx = PendingTurnResumeContext(
            chatId: targetChatId,
            userTurnId: userTurnId,
            userPrompt: resolvedPrompt,
            requestedMode: activeOption.mode,
            targetModelOverride: activeOption.targetModelOverride,
            groundedSearchRequested: activeOption.usesGroundedSearch,
            attachedImage: imageSnapshot,
            history: historyTurns
        )

        startStreamingTurn(
            context: resumeCtx,
            approvedRedactedPrompt: nil,
            humanConfirmedCloudSend: false,
            forceLocalOnly: false
        )
    }

    public func cancelStreamingTurn() {
        streamingTask?.cancel()
        streamingTask = nil
        container.chatOrchestrator.stopActiveTurn()
        if isGenerating {
            isGenerating = false
            if let lastIdx = messages.indices.last, messages[lastIdx].isStreaming {
                if messages[lastIdx].markdownBody.isEmpty {
                    messages.remove(at: lastIdx)
                } else {
                    let partial = messages[lastIdx]
                    messages[lastIdx] = ChatMessageUiModel(
                        id: partial.id,
                        chatId: partial.chatId,
                        isUser: false,
                        markdownBody: partial.markdownBody,
                        observedSource: partial.observedSource,
                        createdAt: partial.createdAt,
                        isStreaming: false
                    )
                }
                inMemoryMessagesByChatId[activeChatId] = messages
            }
        }
    }

    public func approvePendingRedaction(_ sanitizedPrompt: String) {
        guard let ctx = pendingResumeContext else {
            pendingRedactionApproval = nil
            return
        }
        pendingRedactionApproval = nil
        pendingResumeContext = nil
        startStreamingTurn(
            context: ctx,
            approvedRedactedPrompt: sanitizedPrompt,
            humanConfirmedCloudSend: true,
            forceLocalOnly: false
        )
    }

    public func keepPendingRedactionLocalOnly() {
        guard let ctx = pendingResumeContext else {
            pendingRedactionApproval = nil
            return
        }
        pendingRedactionApproval = nil
        pendingResumeContext = nil
        startStreamingTurn(
            context: ctx,
            approvedRedactedPrompt: nil,
            humanConfirmedCloudSend: false,
            forceLocalOnly: true
        )
    }

    private func startStreamingTurn(
        context: PendingTurnResumeContext,
        approvedRedactedPrompt: String?,
        humanConfirmedCloudSend: Bool,
        forceLocalOnly: Bool
    ) {
        let effectiveMode: RequestedSdkMode = forceLocalOnly ? .onlyOnDevice : context.requestedMode
        let effectiveOverride: String? = forceLocalOnly ? nil : context.targetModelOverride
        let effectiveGrounded: Bool = forceLocalOnly ? false : context.groundedSearchRequested

        let request = ChatTurnRequest(
            chatId: context.chatId,
            profileId: activeProfileId,
            userPrompt: context.userPrompt,
            requestedMode: effectiveMode,
            targetModelOverride: effectiveOverride,
            attachedImageData: context.attachedImage?.data,
            attachedImageMimeType: context.attachedImage?.mimeType,
            attachedImageLabel: context.attachedImage?.label,
            vaultUnlocked: isVaultUnlocked,
            approvedRedactedPrompt: approvedRedactedPrompt,
            humanConfirmedCloudSend: humanConfirmedCloudSend,
            groundedSearchRequested: effectiveGrounded,
            conversationHistory: context.history
        )

        let assistantTurnId = UUID().uuidString.lowercased()
        let placeholder = ChatMessageUiModel(
            id: assistantTurnId,
            chatId: context.chatId,
            isUser: false,
            markdownBody: "",
            observedSource: forceLocalOnly || isDeviceOnly ? .onDevice : .unknown,
            createdAt: formatUtcInstant(),
            isStreaming: true
        )
        messages.append(placeholder)
        inMemoryMessagesByChatId[context.chatId] = messages
        isGenerating = true

        streamingTask?.cancel()
        streamingTask = Task { @MainActor [weak self] in
            guard let self else { return }
            let stream = self.container.chatOrchestrator.streamTurn(request)

            for await event in stream {
                if Task.isCancelled { break }
                switch event {
                case .started(let source):
                    self.updateStreamingAssistantMessage(
                        id: assistantTurnId,
                        chatId: context.chatId,
                        markdown: nil,
                        source: source
                    )

                case .partialText(let partial):
                    self.updateStreamingAssistantMessage(
                        id: assistantTurnId,
                        chatId: context.chatId,
                        markdown: partial,
                        source: nil
                    )

                case .requiresRedactionApproval(let redactionResult):
                    self.removeAssistantPlaceholder(id: assistantTurnId, chatId: context.chatId)
                    self.isGenerating = false
                    self.pendingResumeContext = context
                    let modelLabel = effectiveOverride ?? self.routingSnapshot.defaultCloudModel
                    self.pendingRedactionApproval = PendingSanitizePromptState(
                        originalPrompt: context.userPrompt,
                        redactionResult: redactionResult,
                        targetModelName: modelLabel
                    )
                    return

                case .completed(let response):
                    self.finalizeCompletedTurn(
                        context: context,
                        assistantTurnId: assistantTurnId,
                        response: response
                    )
                    self.isGenerating = false
                    return

                case .failed(let safeError):
                    self.removeAssistantPlaceholder(id: assistantTurnId, chatId: context.chatId)
                    self.isGenerating = false
                    if safeError.code != .cancelled {
                        self.chatStatusBanner = Self.describeSafeError(safeError)
                    }
                    return
                }
            }
            self.isGenerating = false
        }
    }

    private func updateStreamingAssistantMessage(
        id: String,
        chatId: String,
        markdown: String?,
        source: ObservedInferenceSource?
    ) {
        guard activeChatId == chatId,
              let idx = messages.firstIndex(where: { $0.id == id }) else {
            return
        }
        let existing = messages[idx]
        messages[idx] = ChatMessageUiModel(
            id: existing.id,
            chatId: existing.chatId,
            isUser: false,
            markdownBody: markdown ?? existing.markdownBody,
            observedSource: source ?? existing.observedSource,
            createdAt: existing.createdAt,
            isStreaming: true
        )
        inMemoryMessagesByChatId[chatId] = messages
    }

    private func removeAssistantPlaceholder(id: String, chatId: String) {
        if activeChatId == chatId {
            messages.removeAll(where: { $0.id == id })
            inMemoryMessagesByChatId[chatId] = messages
        }
    }

    private func finalizeCompletedTurn(
        context: PendingTurnResumeContext,
        assistantTurnId: String,
        response: ChatOrchestratorResponse
    ) {
        let boundArtifacts = RichResponseBinder.bind(response: response)
        richArtifactsByTurnId[assistantTurnId] = boundArtifacts
        tracesByTurnId[assistantTurnId] = response.trace
        allExecutionTraces.append(response.trace)

        let createdAt = formatUtcInstant()
        let completedAssistant = ChatMessageUiModel(
            id: assistantTurnId,
            chatId: context.chatId,
            isUser: false,
            markdownBody: response.cleanMarkdown,
            observedSource: response.observedSource,
            durationLabel: "\(response.trace.latencyMs) ms",
            requestedModeLabel: response.trace.requestedMode.rawValue,
            routeFallbackReason: response.trace.routeFallbackReason,
            richArtifacts: boundArtifacts,
            webCitations: response.webCitations,
            evidenceSnippets: response.evidenceSnippets,
            trace: response.trace,
            createdAt: createdAt,
            isStreaming: false
        )

        if activeChatId == context.chatId {
            if let idx = messages.firstIndex(where: { $0.id == assistantTurnId }) {
                messages[idx] = completedAssistant
            } else {
                messages.append(completedAssistant)
            }
            inMemoryMessagesByChatId[context.chatId] = messages
        }

        // Persist chat turns ONLY when neither Vault session nor Vault evidence was involved.
        let touchedVault = isVaultUnlocked || response.evidenceSnippets.contains(where: { $0.storageTier == .vault })
        if !touchedVault {
            persistChatExchange(
                chatId: context.chatId,
                userTurnId: context.userTurnId,
                userPrompt: context.userPrompt,
                attachedImageLabel: context.attachedImage?.label,
                assistantMessage: completedAssistant
            )
        }
    }

    private func persistChatExchange(
        chatId: String,
        userTurnId: String,
        userPrompt: String,
        attachedImageLabel: String?,
        assistantMessage: ChatMessageUiModel
    ) {
        let existingTurns = (try? container.database.listTurns(chatId: chatId, profileId: activeProfileId)) ?? []
        let baseSeq = (existingTurns.map(\.sequenceIndex).max() ?? -1) + 1

        let userEntity = ChatTurnEntity(
            profileId: activeProfileId,
            turnId: userTurnId,
            chatId: chatId,
            sequenceIndex: baseSeq,
            isUser: true,
            markdownBody: userPrompt,
            observedSource: .unknown,
            attachedImageLabel: attachedImageLabel,
            createdAt: formatUtcInstant()
        )

        let persistedCitations = assistantMessage.evidenceSnippets.map {
            PersistedChatCitation(handle: $0.recordId, label: $0.title)
        }
        let assistantEntity = ChatTurnEntity(
            profileId: activeProfileId,
            turnId: assistantMessage.id,
            chatId: chatId,
            sequenceIndex: baseSeq + 1,
            isUser: false,
            markdownBody: assistantMessage.markdownBody,
            observedSource: assistantMessage.observedSource,
            durationLabel: assistantMessage.durationLabel,
            requestedModeLabel: assistantMessage.requestedModeLabel,
            routeFallbackReason: assistantMessage.routeFallbackReason,
            citationsJson: ChatCitationCodec.encode(persistedCitations),
            createdAt: assistantMessage.createdAt
        )

        try? container.database.upsertTurns([userEntity, assistantEntity])

        if let threadIdx = threads.firstIndex(where: { $0.chatId == chatId }) {
            let existingThread = threads[threadIdx]
            let updatedThread = ChatThreadEntity(
                profileId: activeProfileId,
                chatId: chatId,
                title: existingThread.title,
                selectedModeId: selectedModeId,
                createdAt: existingThread.createdAt,
                updatedAt: assistantMessage.createdAt
            )
            try? container.database.upsertThread(updatedThread)
            threads.remove(at: threadIdx)
            threads.insert(updatedThread, at: 0)
        }
    }

    private func updateThreadTitleIfNeeded(chatId: String, firstPrompt: String) {
        guard let idx = threads.firstIndex(where: { $0.chatId == chatId }) else { return }
        let current = threads[idx]
        guard current.title == "New Chat" else { return }
        let cleaned = SafeContentPolicy.stripHtmlAndScripts(firstPrompt)
            .replacingOccurrences(of: "\n", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty else { return }
        let title = cleaned.count > 44 ? String(cleaned.prefix(44)) + "…" : cleaned
        let updated = ChatThreadEntity(
            profileId: current.profileId,
            chatId: current.chatId,
            title: title,
            selectedModeId: selectedModeId,
            createdAt: current.createdAt,
            updatedAt: formatUtcInstant()
        )
        threads[idx] = updated
        if !isVaultUnlocked {
            try? container.database.upsertThread(updated)
        }
    }

    private func loadMessages(for chatId: String) {
        if let cached = inMemoryMessagesByChatId[chatId], !cached.isEmpty {
            messages = cached
            return
        }
        let persisted = (try? container.database.listTurns(chatId: chatId, profileId: activeProfileId)) ?? []
        let mapped = persisted.map { turn in
            ChatMessageUiModel(
                id: turn.turnId,
                chatId: turn.chatId,
                isUser: turn.isUser,
                markdownBody: turn.markdownBody,
                observedSource: turn.observedSource,
                durationLabel: turn.durationLabel,
                requestedModeLabel: turn.requestedModeLabel,
                routeFallbackReason: turn.routeFallbackReason,
                attachedImageLabel: turn.attachedImageLabel,
                richArtifacts: richArtifactsByTurnId[turn.turnId] ?? [],
                trace: tracesByTurnId[turn.turnId],
                createdAt: turn.createdAt,
                isStreaming: false
            )
        }
        messages = mapped
        inMemoryMessagesByChatId[chatId] = mapped
    }

    // MARK: - Knowledge CRUD, File Ingestion & CSV Analytics

    public func refreshKnowledgeRecords() {
        normalRecords = (try? container.database.listNormalRecords(profileId: activeProfileId)) ?? []
    }

    public func startNewNote(inVault: Bool = false) {
        activeNoteDraft = NoteEditorDraft(
            id: UUID().uuidString.lowercased(),
            title: "",
            markdownBody: "",
            tags: [],
            isVaultTier: inVault,
            allowCloudAi: false,
            allowCiphertextSync: false,
            baseRevision: nil,
            isNewNote: true
        )
    }

    public func openNoteEditor(for record: NormalRecordEntity) {
        activeNoteDraft = NoteEditorDraft(normalRecord: record)
    }

    public func openVaultNoteEditor(for item: VaultUnlockedItem) {
        activeNoteDraft = NoteEditorDraft(vaultItem: item)
    }

    public func saveNoteDraft(_ draft: NoteEditorDraft) {
        if draft.isVaultTier {
            guard isVaultUnlocked, !isVaultReadOnly else {
                vaultErrorMessage = "Unlock your Sealed Vault in Writer mode to save Vault notes."
                return
            }
            let nextRev = (draft.baseRevision ?? 0) + 1
            let payload = VaultUnlockedPayload(
                title: draft.title,
                secretOrBody: draft.markdownBody,
                tags: draft.tags,
                origin: .captured
            )
            do {
                _ = try container.tierTransitionEngine.saveVaultRecord(
                    id: draft.id,
                    profileId: activeProfileId,
                    revision: max(1, nextRev),
                    kind: .note,
                    payload: payload,
                    vaultSession: container.vaultSession,
                    ramIndex: container.vaultRamIndex
                )
                reloadUnlockedVaultItems()
                vaultStatusMessage = "Saved sealed note \"\(draft.title)\"."
            } catch {
                vaultErrorMessage = (error as? LocalizedError)?.errorDescription ?? "Failed to save Vault note."
            }
            activeNoteDraft = nil
            return
        }

        let existing = try? container.database.getNormalRecord(id: draft.id, profileId: activeProfileId)
        let nextRevision = (existing?.revision ?? draft.baseRevision ?? 0) + 1
        let nextPolicyVersion = (existing?.policyVersion ?? 0) + 1
        let resolvedPolicy = draft.resolvedRecordPolicy(version: max(1, nextPolicyVersion))
        let nowIso = formatUtcInstant()
        let createdIso = existing?.createdAt ?? nowIso
        let contentHash = VaultCipher.sha256Hex(draft.markdownBody)

        let entity = NormalRecordEntity(
            id: draft.id,
            profileId: activeProfileId,
            revision: max(1, nextRevision),
            kind: existing?.kind ?? .note,
            title: draft.title,
            markdownBody: draft.markdownBody,
            tags: draft.tags,
            storageTier: .normal,
            egressPolicy: resolvedPolicy.egress,
            syncPolicy: resolvedPolicy.sync,
            policyVersion: resolvedPolicy.version,
            state: .active,
            origin: existing?.origin ?? .captured,
            contentHash: contentHash,
            attachmentBlobHash: existing?.attachmentBlobHash,
            attachmentMimeType: existing?.attachmentMimeType,
            attachmentFileName: existing?.attachmentFileName,
            datasetColumnsJson: existing?.datasetColumnsJson,
            datasetRowCount: existing?.datasetRowCount,
            createdAt: createdIso,
            updatedAt: nowIso
        )

        do {
            try container.database.upsertNormalRecord(entity)
            if entity.syncPolicy == .ciphertextOptIn {
                _ = try? container.syncEngine.enqueueUpsert(entity)
            } else {
                try? container.syncOutbox.removeForRecord(recordId: entity.id, profileId: activeProfileId)
            }
            refreshKnowledgeRecords()
            refreshSyncState()
            knowledgeStatusMessage = "Saved \"\(entity.title)\"."
        } catch {
            knowledgeStatusMessage = (error as? LocalizedError)?.errorDescription ?? "Unable to save note."
        }
        activeNoteDraft = nil
    }

    public func deleteNormalRecord(_ recordId: String) {
        let existing = try? container.database.getNormalRecord(id: recordId, profileId: activeProfileId)
        do {
            try container.database.deleteNormalRecord(id: recordId, profileId: activeProfileId)
            if let blobHash = existing?.attachmentBlobHash {
                let remaining = (try? container.database.countActiveNormalRecordsReferencingBlob(hash: blobHash)) ?? 0
                if remaining == 0 {
                    _ = container.blobStore.deleteBlob(hash: blobHash)
                }
            }
            if existing?.syncPolicy == .ciphertextOptIn {
                _ = try? container.syncEngine.enqueueDelete(
                    recordId: recordId,
                    profileId: activeProfileId,
                    localRevision: (existing?.revision ?? 1) + 1
                )
            } else {
                try? container.syncOutbox.removeForRecord(recordId: recordId, profileId: activeProfileId)
            }
            if selectedSourceRecord?.id == recordId {
                selectedSourceRecord = nil
            }
            refreshKnowledgeRecords()
            refreshSyncState()
        } catch {
            knowledgeStatusMessage = (error as? LocalizedError)?.errorDescription ?? "Failed to delete record."
        }
    }

    public func ingestFile(
        url: URL,
        egressPolicy: EgressPolicy = .never,
        syncPolicy: SyncPolicy = .never
    ) {
        let accessed = url.startAccessingSecurityScopedResource()
        defer {
            if accessed {
                url.stopAccessingSecurityScopedResource()
            }
        }
        do {
            let data = try Data(contentsOf: url, options: [.mappedIfSafe])
            let saved = try ingestDocumentData(
                data,
                fileName: url.lastPathComponent,
                egressPolicy: egressPolicy,
                syncPolicy: syncPolicy
            )
            knowledgeStatusMessage = "Imported \"\(saved.title)\" (\(saved.kind.rawValue))."
        } catch {
            knowledgeStatusMessage = (error as? LocalizedError)?.errorDescription ?? "File import failed."
        }
    }

    @discardableResult
    public func ingestDocumentData(
        _ data: Data,
        fileName: String,
        mimeTypeHint: String? = nil,
        egressPolicy: EgressPolicy = .never,
        syncPolicy: SyncPolicy = .never
    ) throws -> NormalRecordEntity {
        let ingested = try container.documentIngestor.ingest(
            data: data,
            fileName: fileName,
            mimeTypeHint: mimeTypeHint
        )

        let blobHash = try container.blobStore.putBlob(data)
        let columnsJson: String? = {
            guard let csv = ingested.parsedCsv else { return nil }
            guard let encoded = try? JSONEncoder().encode(csv.headers),
                  let str = String(data: encoded, encoding: .utf8) else {
                return nil
            }
            return str
        }()

        let resolvedEgress: EgressPolicy = (syncPolicy == .ciphertextOptIn && egressPolicy == .never)
            ? .ciphertextOnly
            : egressPolicy

        let nowIso = formatUtcInstant()
        let bodyForRecord: String = {
            if let csv = ingested.parsedCsv {
                return CsvDatasetParser.exportToCsv(csv)
            }
            return ingested.extractedText
        }()

        let entity = NormalRecordEntity(
            id: UUID().uuidString.lowercased(),
            profileId: activeProfileId,
            revision: 1,
            kind: ingested.kind,
            title: ingested.title,
            markdownBody: bodyForRecord,
            tags: [],
            storageTier: .normal,
            egressPolicy: resolvedEgress,
            syncPolicy: syncPolicy,
            policyVersion: 1,
            state: .active,
            origin: .captured,
            contentHash: VaultCipher.sha256Hex(bodyForRecord),
            attachmentBlobHash: blobHash,
            attachmentMimeType: ingested.mimeType,
            attachmentFileName: (fileName as NSString).lastPathComponent,
            datasetColumnsJson: columnsJson,
            datasetRowCount: ingested.parsedCsv?.totalRowCount,
            createdAt: nowIso,
            updatedAt: nowIso
        )

        try container.database.upsertNormalRecord(entity)
        if entity.syncPolicy == .ciphertextOptIn {
            _ = try? container.syncEngine.enqueueUpsert(entity)
        }
        refreshKnowledgeRecords()
        refreshSyncState()
        knowledgeStatusMessage = "Imported \"\(entity.title)\"."
        return entity
    }

    public func analyzeCsvRecord(_ record: NormalRecordEntity) {
        do {
            let dataset: ParsedCsvDataset
            if let blobHash = record.attachmentBlobHash,
               container.blobStore.hasBlob(hash: blobHash) {
                let rawBytes = try container.blobStore.readBlob(hash: blobHash)
                let isTsv = (record.attachmentMimeType == "text/tab-separated-values")
                dataset = try CsvDatasetParser.parse(data: rawBytes, delimiter: isTsv ? "\t" : nil)
            } else {
                dataset = try CsvDatasetParser.parse(record.markdownBody)
            }

            let handleSeed = String(record.id.replacingOccurrences(of: "-", with: "").prefix(12))
            let summary = try container.analyticsEngine.analyze(
                dataset: dataset,
                title: record.title,
                handleId: "res_\(handleSeed)_r\(record.revision)"
            )
            let artifacts = RichResponseBinder.bind(
                proposals: summary.richBlocks,
                analyticsResults: [summary]
            )
            openArtifactWorkspace(
                artifacts: artifacts,
                initialArtifactId: artifacts.first?.id,
                observedSource: .onDevice
            )
        } catch {
            knowledgeStatusMessage = (error as? LocalizedError)?.errorDescription ?? "CSV analysis failed."
        }
    }

    public func moveRecordToVault(_ recordId: String) {
        guard isVaultUnlocked, !isVaultReadOnly else {
            selectedTab = .vault
            vaultStatusMessage = "Unlock your Sealed Vault first to move records into Vault storage."
            return
        }

        do {
            _ = try container.tierTransitionEngine.moveNormalRecordToVault(
                recordId: recordId,
                profileId: activeProfileId,
                vaultSession: container.vaultSession,
                ramIndex: container.vaultRamIndex,
                onStagePersisted: { [weak self] stage in
                    self?.activeTransitionStage = stage
                }
            )
            refreshKnowledgeRecords()
            reloadUnlockedVaultItems()
            refreshSyncState()
            knowledgeStatusMessage = "Record sealed into Vault and purged from Normal FTS5."

            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(900))
                self?.activeTransitionStage = nil
            }
        } catch {
            activeTransitionStage = nil
            knowledgeStatusMessage = (error as? LocalizedError)?.errorDescription ?? "Tier transition failed."
        }
    }

    public func openSourceById(_ recordId: String) {
        let cleanId = recordId
            .replacingOccurrences(of: "vaultlens-source:", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if let normal = try? container.database.getNormalRecord(id: cleanId, profileId: activeProfileId),
           normal.state == .active {
            selectedSourceRecord = normal
        }
    }

    public func askAiAboutRecord(_ record: NormalRecordEntity) {
        selectedSourceRecord = nil
        selectedTab = .chat
        draftText = "Summarize the key points from \"\(record.title)\"."
    }

    // MARK: - Sealed Vault Setup, Unlock, Lock, Biometrics & Backup Archives

    public func setupAndUnlockVault(passphrase: String, enrollBiometrics: Bool = false) throws {
        let vaultNamespace = UUID().uuidString.lowercased()
        let created = try KeyEnvelopeCodec.create(
            passphrase: passphrase,
            namespace: vaultNamespace
        )
        var dekCopy = created.dek
        defer {
            if !dekCopy.isEmpty {
                dekCopy.resetBytes(in: 0..<dekCopy.count)
            }
        }

        let canonicalJson = RecoveryTransferCodec.canonicalEnvelopeJson(created.envelope)
        try container.database.setSetting(
            key: Self.vaultEnvelopeSettingKey(for: activeProfileId),
            value: canonicalJson
        )

        try container.vaultSession.unlockWithRawDek(
            dek: dekCopy,
            keyId: created.envelope.keyId,
            namespace: created.envelope.namespace,
            envelope: created.envelope,
            readOnly: false
        )

        if enrollBiometrics && container.biometrics.isBiometricAvailable {
            try? container.vaultSession.enrollBiometricQuickUnlock(using: container.biometrics)
        }

        vaultErrorMessage = nil
        vaultStatusMessage = "Sealed Vault created and unlocked."
        refreshVaultCapabilitiesAndState()
        reloadUnlockedVaultItems()
        refreshComposerModes()
    }

    public func unlockVault(passphrase: String) throws {
        guard let envelope = loadPersistedVaultEnvelope() else {
            throw VaultCryptoError.invalidInput("Vault has not been set up for this workspace profile yet.")
        }
        try container.vaultSession.unlock(envelope: envelope, passphrase: passphrase)
        _ = try? container.tierTransitionEngine.recoverPendingTransitions(
            profileId: activeProfileId,
            namespace: envelope.namespace,
            vaultSession: container.vaultSession,
            ramIndex: container.vaultRamIndex
        )
        vaultErrorMessage = nil
        vaultStatusMessage = nil
        refreshVaultCapabilitiesAndState()
        reloadUnlockedVaultItems()
        refreshKnowledgeRecords()
        refreshComposerModes()
    }

    public func unlockVaultWithBiometrics() async throws {
        guard let envelope = loadPersistedVaultEnvelope() else {
            throw VaultCryptoError.invalidInput("Vault has not been initialized yet.")
        }
        try await container.vaultSession.unlockWithBiometrics(
            using: container.biometrics,
            envelope: envelope,
            localizedReason: "Unlock Sealed Vault"
        )
        _ = try? container.tierTransitionEngine.recoverPendingTransitions(
            profileId: activeProfileId,
            namespace: envelope.namespace,
            vaultSession: container.vaultSession,
            ramIndex: container.vaultRamIndex
        )
        vaultErrorMessage = nil
        vaultStatusMessage = nil
        refreshVaultCapabilitiesAndState()
        reloadUnlockedVaultItems()
        refreshComposerModes()
    }

    public func enrollVaultBiometrics() throws {
        try container.vaultSession.enrollBiometricQuickUnlock(using: container.biometrics)
        refreshVaultCapabilitiesAndState()
    }

    public func lockVault() {
        container.vaultSession.lock()
        syncVaultLockedUiState()
    }

    /// Immediately zeroes unlocked Vault session keys, purges `VaultRamSearchIndex`, hides revealed secrets,
    /// closes any open Vault note editor, and bumps `PolicyEpochStore` when the app leaves foreground `.active`.
    public func lockVaultImmediatelyOnBackground() {
        let wasUnlocked = container.vaultSession.isUnlocked || isVaultUnlocked || !revealedSecretIds.isEmpty
        container.vaultSession.lock()
        syncVaultLockedUiState()
        if wasUnlocked {
            policyEpoch = container.epochStore.bumpEpoch()
            container.broker.revokeAllPermits()
            refreshComposerModes()
        }
    }

    private func syncVaultLockedUiState() {
        container.vaultRamIndex.clear()
        isVaultUnlocked = false
        isVaultReadOnly = false
        unlockedVaultItems.removeAll()
        revealedSecretIds.removeAll()
        vaultSearchQuery = ""
        if activeNoteDraft?.isVaultTier == true {
            activeNoteDraft = nil
        }
        refreshVaultCapabilitiesAndState()
        refreshComposerModes()
    }

    public func addVaultItem(
        title: String,
        secretOrBody: String,
        kind: RecordKind = .secret,
        tags: [String] = []
    ) throws {
        guard isVaultUnlocked, !isVaultReadOnly else {
            throw VaultCryptoError.vaultLocked
        }
        let payload = VaultUnlockedPayload(
            title: title,
            secretOrBody: secretOrBody,
            tags: tags,
            origin: .captured
        )
        _ = try container.tierTransitionEngine.saveVaultRecord(
            id: UUID().uuidString.lowercased(),
            profileId: activeProfileId,
            revision: 1,
            kind: kind,
            payload: payload,
            vaultSession: container.vaultSession,
            ramIndex: container.vaultRamIndex
        )
        reloadUnlockedVaultItems()
    }

    public func deleteVaultItem(_ recordId: String) {
        revealedSecretIds.remove(recordId)
        container.vaultRamIndex.remove(id: recordId, profileId: activeProfileId)
        try? container.database.deleteVaultRecord(id: recordId, profileId: activeProfileId)
        reloadUnlockedVaultItems()
    }

    public func restoreVaultItemToNormal(_ recordId: String) {
        guard isVaultUnlocked else { return }
        do {
            _ = try container.tierTransitionEngine.restoreVaultRecordToNormal(
                recordId: recordId,
                profileId: activeProfileId,
                vaultSession: container.vaultSession,
                ramIndex: container.vaultRamIndex,
                egressPolicy: .never,
                syncPolicy: .never,
                explicitUserConfirmation: true,
                onStagePersisted: { [weak self] stage in
                    self?.activeTransitionStage = stage
                }
            )
            revealedSecretIds.remove(recordId)
            reloadUnlockedVaultItems()
            refreshKnowledgeRecords()
            vaultStatusMessage = "Restored item to Normal Local-Only storage."

            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(900))
                self?.activeTransitionStage = nil
            }
        } catch {
            activeTransitionStage = nil
            vaultErrorMessage = (error as? LocalizedError)?.errorDescription ?? "Restore to Normal failed."
        }
    }

    public func revealVaultSecret(_ recordId: String) {
        guard isVaultUnlocked else { return }
        revealedSecretIds.insert(recordId)
    }

    public func hideVaultSecret(_ recordId: String) {
        revealedSecretIds.remove(recordId)
    }

    public func copyVaultItemToClipboard(
        _ item: VaultUnlockedItem,
        humanConfirmed: Bool = true
    ) -> ClipboardTransferDecision {
        let vaultPolicy = (try? RecordPolicy(
            storage: .vault,
            egress: .ciphertextOnly,
            sync: .never,
            version: 1
        )) ?? RecordPolicy.defaultLocalOnly(tier: .vault)

        let isSecret = (item.kind == .secret)
        let isRevealed = !isSecret || revealedSecretIds.contains(item.id)
        let decision = SafeContentPolicy.evaluateClipboardCopy(
            policy: vaultPolicy,
            isSecret: isSecret,
            deviceOnly: isDeviceOnly,
            vaultUnlocked: isVaultUnlocked,
            humanConfirmed: humanConfirmed,
            explicitSecretRevealConfirmed: isRevealed
        )
        if decision.allowed {
            UIPasteboard.general.string = item.secretOrBody
        }
        return decision
    }

    public func exportVaultArchive(archivePassphrase: String) throws -> String {
        guard isVaultUnlocked else {
            throw VaultCryptoError.vaultLocked
        }
        let vaultPolicy = try RecordPolicy(storage: .vault, egress: .never, sync: .never, version: 1)
        let nowIso = formatUtcInstant()

        let entries: [VaultPackageEntry] = try unlockedVaultItems.map { item in
            let created = (try? parseUtcInstant(item.createdAt)) != nil ? item.createdAt : nowIso
            let updated: String = {
                if let cDate = try? parseUtcInstant(created),
                   let uDate = try? parseUtcInstant(item.updatedAt),
                   uDate >= cDate {
                    return item.updatedAt
                }
                return created
            }()

            let normalizedKind: RecordKind = (item.kind == .document || item.kind == .dataset) ? .note : item.kind
            let meta = try RecordMetadata(
                schemaVersion: 1,
                id: item.id,
                profileId: activeProfileId,
                revision: max(1, item.revision),
                kind: normalizedKind,
                policy: vaultPolicy,
                createdAt: created,
                updatedAt: updated,
                state: .active,
                lineage: [],
                origin: .captured
            )
            return try VaultPackageEntry(
                metadata: meta,
                title: String(item.title.prefix(VaultPackageEntry.maxTitleChars)),
                tags: Array(item.tags.prefix(VaultPackageEntry.maxTags)),
                capturedAt: created,
                mime: nil,
                hash: nil,
                text: String(item.secretOrBody.prefix(VaultPackageEntry.maxTextChars)),
                attachmentIds: []
            )
        }

        let archiveNamespace = container.vaultSession.activeNamespace ?? UUID().uuidString.lowercased()
        return try VaultBackupArchiveCodec.encodeArchive(
            entries: entries,
            passphrase: archivePassphrase,
            namespace: archiveNamespace
        )
    }

    @discardableResult
    public func importVaultArchive(jsonString: String, archivePassphrase: String) throws -> Int {
        if !isVaultUnlocked {
            if !isVaultSetupComplete {
                try setupAndUnlockVault(passphrase: archivePassphrase, enrollBiometrics: false)
            } else {
                throw VaultCryptoError.vaultLocked
            }
        }
        guard !isVaultReadOnly else {
            throw VaultCryptoError.policyDenied("Vault is unlocked in read-only recovery mode")
        }

        let entries = try VaultBackupArchiveCodec.decodeAndVerifyArchive(
            jsonString: jsonString,
            passphrase: archivePassphrase,
            profileId: activeProfileId
        )

        for entry in entries {
            let existing = try? container.database.getVaultRecord(
                id: entry.metadata.id,
                profileId: activeProfileId
            )
            let nextRevision = max(entry.metadata.revision, (existing?.revision ?? 0) + 1)
            let payload = VaultUnlockedPayload(
                title: entry.title,
                secretOrBody: entry.text,
                tags: entry.tags,
                origin: entry.metadata.origin
            )
            _ = try container.tierTransitionEngine.saveVaultRecord(
                id: entry.metadata.id,
                profileId: activeProfileId,
                revision: max(1, nextRevision),
                kind: entry.metadata.kind,
                payload: payload,
                policyVersion: entry.metadata.policy.version,
                createdAt: entry.metadata.createdAt,
                updatedAt: entry.metadata.updatedAt,
                vaultSession: container.vaultSession,
                ramIndex: container.vaultRamIndex
            )
        }

        reloadUnlockedVaultItems()
        return entries.count
    }

    private func loadPersistedVaultEnvelope() -> KeyEnvelope? {
        guard let rawJson = try? container.database.getSetting(
            key: Self.vaultEnvelopeSettingKey(for: activeProfileId)
        ),
              let data = rawJson.data(using: .utf8) else {
            return nil
        }
        return try? JSONDecoder().decode(KeyEnvelope.self, from: data)
    }

    private func refreshVaultCapabilitiesAndState() {
        let persistedEnvelope = loadPersistedVaultEnvelope()
        isVaultSetupComplete = (persistedEnvelope != nil)
        isVaultUnlocked = container.vaultSession.isUnlocked
        isVaultReadOnly = container.vaultSession.isReadOnly
        biometryKind = container.biometrics.biometryKind
        isBiometricUnlockAvailable = container.biometrics.isBiometricAvailable
        if let env = persistedEnvelope, isBiometricUnlockAvailable {
            isBiometricEnrolled = container.biometrics.hasEnrolledDek(
                keyId: env.keyId,
                namespace: env.namespace
            )
        } else {
            isBiometricEnrolled = false
        }
    }

    private func reloadUnlockedVaultItems() {
        guard container.vaultSession.isUnlocked else {
            unlockedVaultItems = []
            container.vaultRamIndex.clear()
            return
        }
        let sealedRows = (try? container.database.listVaultRecords(profileId: activeProfileId)) ?? []
        var opened: [VaultUnlockedItem] = []
        opened.reserveCapacity(sealedRows.count)

        for row in sealedRows {
            if let item = try? container.tierTransitionEngine.unlockVaultItem(
                row,
                vaultSession: container.vaultSession
            ) {
                opened.append(item)
            }
        }
        unlockedVaultItems = opened
        container.vaultRamIndex.replaceItems(opened)
    }

    // MARK: - Sync Hub Lifecycle

    public func refreshSyncState() {
        if let loaded = try? container.accountScope.currentState() {
            syncScopeState = loaded
        }
        policyEpoch = container.epochStore.currentEpoch

        if let uid = syncScopeState.uid,
           let unlockedKey = try? container.normalKeyStore.loadKey(uid: uid, profileId: activeProfileId) {
            isNormalSyncKeyUnlocked = true
            normalSyncKeyAccessMode = unlockedKey.accessMode
            activeNormalSyncKeyId = unlockedKey.keyId
        } else {
            isNormalSyncKeyUnlocked = false
            normalSyncKeyAccessMode = nil
            activeNormalSyncKeyId = nil
        }

        let pending = (try? container.syncOutbox.listPending(
            profileId: activeProfileId,
            uid: syncScopeState.uid
        )) ?? []
        pendingOutboxCount = pending.count
        syncConflicts = container.syncEngine.activeConflicts(profileId: activeProfileId)
    }

    public func signInToSyncWithGoogle(presentingViewController: UIViewController? = nil) async {
        guard !isDeviceOnly else {
            syncStatusMessage = "Turn off Device Only Shield before signing in to Google Sync."
            return
        }
        guard !isVaultUnlocked else {
            syncStatusMessage = "Lock your Sealed Vault before signing in to Cloud Sync."
            return
        }
        let presenter = presentingViewController ?? SyncHubScreen.activeRootViewController()
        guard let presenter else {
            syncStatusMessage = "No active window presenter available for Google Sign-In."
            return
        }

        do {
            let account = try await container.authProvider.signInWithGoogle(
                presentingViewController: presenter
            )
            if container.authProvider is GoogleAuthAdapter {
                // GoogleAuthAdapter already invokes accountScope.onAuthenticated when wired.
            } else {
                _ = try container.accountScope.onAuthenticated(account)
            }
            refreshSyncState()
            syncStatusMessage = "Signed in as \(account.accountLabel). Opt in and provision your sync key when ready."
        } catch let safeErr as SafeError {
            if safeErr.code != .cancelled {
                syncStatusMessage = Self.describeSafeError(safeErr)
            }
        } catch {
            syncStatusMessage = "Google Sign-In could not complete."
        }
    }

    public func signOutOfSync() {
        do {
            try container.authProvider.signOut()
            if !(container.authProvider is GoogleAuthAdapter) {
                _ = try container.accountScope.signOut()
            }
            refreshSyncState()
            syncStatusMessage = "Signed out of Cloud Sync."
        } catch {
            syncStatusMessage = "Sign-out failed."
        }
    }

    public func setNormalSyncOptIn(_ enabled: Bool) {
        do {
            syncScopeState = try container.accountScope.setNormalSyncOptIn(enabled)
            if enabled {
                enqueueEligibleNormalRecordsIfReady()
            }
            refreshSyncState()
            syncStatusMessage = enabled
                ? "Normal-tier ciphertext sync enabled."
                : "Normal-tier ciphertext sync paused."
        } catch let safeErr as SafeError {
            syncStatusMessage = Self.describeSafeError(safeErr)
        } catch {
            syncStatusMessage = "Unable to update sync opt-in preference."
        }
    }

    public func provisionOrUnlockSyncKey(passphrase: String) async {
        guard let uid = syncScopeState.uid else {
            syncStatusMessage = "Sign in with Google first."
            return
        }

        var remoteDescriptor: RemoteSyncKeyDescriptor? = nil
        if !isDeviceOnly && !isVaultUnlocked {
            if let opContext = try? container.epochStore.makeOperationContext(purpose: .sync) {
                let req = EffectRequest(
                    kind: .cloudSync,
                    context: opContext,
                    recordPolicies: [
                        try! RecordPolicy(storage: .normal, egress: .ciphertextOnly, sync: .ciphertextOptIn, version: 1)
                    ],
                    vaultActive: isVaultUnlocked,
                    humanConfirmed: true,
                    payloadBytes: 0
                )
                remoteDescriptor = try? await container.broker.executeEffect(req) { _ in
                    try await self.container.syncEngine.transport.fetchRemoteKeyDescriptor(uid: uid, keyId: nil)
                }
            }
        }

        do {
            let outcome = try KeyProvisioning.provisionOrUnlock(
                uid: uid,
                profileId: activeProfileId,
                namespace: syncScopeState.namespace,
                deviceId: syncScopeState.deviceId,
                passphrase: passphrase,
                keyStore: container.normalKeyStore,
                remoteDescriptor: remoteDescriptor
            )

            switch outcome {
            case .ready(let key, let decision):
                refreshSyncState()
                if syncScopeState.normalSyncOptIn && key.canEncrypt {
                    enqueueEligibleNormalRecordsIfReady()
                    refreshSyncState()
                }
                syncStatusMessage = "Sync key ready (\(decision.rawValue), \(key.accessMode.rawValue))."

            case .recoveryRequired:
                refreshSyncState()
                showRecoveryTransferSheet = true
                syncStatusMessage = "Existing remote sync key detected — import your Recovery Transfer QR/JSON."

            case .namespaceMismatch:
                refreshSyncState()
                syncStatusMessage = "Sync namespace mismatch detected; key import refused."
            }
        } catch let safeErr as SafeError {
            syncStatusMessage = Self.describeSafeError(safeErr)
        } catch {
            syncStatusMessage = (error as? LocalizedError)?.errorDescription ?? "Sync key provisioning failed."
        }
    }

    public func promoteRecoverySyncKeyToWriter() {
        guard let uid = syncScopeState.uid else { return }
        do {
            _ = try container.normalKeyStore.promoteToWriter(uid: uid, profileId: activeProfileId)
            refreshSyncState()
            syncStatusMessage = "Promoted Normal sync key to Writer mode."
        } catch {
            syncStatusMessage = "Unable to promote sync key to Writer mode."
        }
    }

    public func createRecoveryTransferBundle(recoveryPassphrase: String) throws -> RecoveryTransferBundle {
        guard let uid = syncScopeState.uid,
              let key = try container.normalKeyStore.loadKey(uid: uid, profileId: activeProfileId) else {
            throw SafeError.of(.policyDenied)
        }
        return try RecoveryTransferCodec.createBundle(
            dek: key.dek,
            namespace: key.namespace,
            keyId: key.keyId,
            recoveryPassphrase: recoveryPassphrase,
            tier: .normal,
            deviceLabel: UIDevice.current.name
        )
    }

    public func importRecoveryTransferPayload(_ rawInput: String, passphrase: String) throws {
        guard let uid = syncScopeState.uid else {
            throw SafeError.of(.policyDenied)
        }
        let bundle = try RecoveryTransferCodec.decode(rawInput, defaultTier: .normal)
        _ = try KeyProvisioning.unlockRemoteEnvelope(
            bundle.envelope,
            passphrase: passphrase,
            uid: uid,
            profileId: activeProfileId,
            expectedNamespace: syncScopeState.namespace,
            accessMode: .readOnlyRecovery,
            keyStore: container.normalKeyStore
        )
        refreshSyncState()
    }

    public func syncNow() async {
        guard !isSyncing else { return }
        isSyncing = true
        defer {
            isSyncing = false
            refreshSyncState()
            refreshKnowledgeRecords()
        }

        enqueueEligibleNormalRecordsIfReady()

        do {
            let summary = try await container.syncEngine.syncNow(enrollRemoteDeviceIfNeeded: true)
            lastSyncSummary = summary
            if summary.conflictCount > 0 {
                showConflictResolutionSheet = true
            }
            syncStatusMessage = "Synced \(summary.pushedCount) pushed, \(summary.pulledCount) pulled, \(summary.conflictCount) conflicts."
        } catch let safeErr as SafeError {
            syncStatusMessage = Self.describeSafeError(safeErr)
        } catch {
            syncStatusMessage = "Cloud Sync encountered an error."
        }
    }

    public func resolveSyncConflict(recordId: String, choice: SyncConflictResolutionChoice) {
        do {
            try container.syncEngine.resolveConflict(
                recordId: recordId,
                choice: choice,
                profileId: activeProfileId
            )
            refreshSyncState()
            refreshKnowledgeRecords()
            syncStatusMessage = "Conflict resolved (\(choice == .keepLocal ? "Kept Local" : "Accepted Remote"))."
            if syncConflicts.isEmpty {
                showConflictResolutionSheet = false
            }
        } catch {
            syncStatusMessage = "Failed to resolve sync conflict."
        }
    }

    public func revokeCloudSync() {
        Task { @MainActor [weak self] in
            guard let self else { return }
            try? await self.container.syncEngine.revokeSync(enterDeviceOnly: true)
            self.suppressDeviceOnlyObserver = true
            self.isDeviceOnly = self.container.deviceOnlyState.effectiveDeviceOnly
            self.suppressDeviceOnlyObserver = false
            self.policyEpoch = self.container.epochStore.currentEpoch
            self.refreshSyncState()
            self.refreshComposerModes()
            self.syncStatusMessage = "Cloud Sync revoked and Device-Only Shield engaged."
        }
    }

    private func enqueueEligibleNormalRecordsIfReady() {
        guard syncScopeState.isSignedIn,
              syncScopeState.normalSyncOptIn,
              isNormalSyncKeyUnlocked,
              normalSyncKeyAccessMode == .writer else {
            return
        }
        let records = (try? container.database.listNormalRecords(profileId: activeProfileId)) ?? []
        for rec in records where rec.syncPolicy == .ciphertextOptIn && rec.egressPolicy != .never {
            let alreadyQueued = (try? container.syncOutbox.hasPendingOperations(
                profileId: activeProfileId,
                uid: syncScopeState.uid,
                recordId: rec.id
            )) ?? false
            let knownRev = (try? container.syncOutbox.knownRemoteLocalRevision(
                profileId: activeProfileId,
                uid: syncScopeState.uid ?? "",
                recordId: rec.id
            ))
            if !alreadyQueued && knownRev != rec.revision {
                _ = try? container.syncEngine.enqueueUpsert(rec)
            }
        }
    }

    // MARK: - Settings, Profile Switching, Remote Config & Complete Wipe

    public func refreshRemoteRoutingPolicy() async {
        guard !isDeviceOnly else {
            settingsStatusMessage = "Turn off Device Only Shield to refresh Remote Config."
            return
        }
        isRefreshingRouting = true
        defer { isRefreshingRouting = false }

        do {
            let updated = try await container.routingService.refresh()
            routingSnapshot = updated
            emergencyLocalOnly = container.deviceOnlyState.emergencyLocalOnly
            suppressDeviceOnlyObserver = true
            isDeviceOnly = container.deviceOnlyState.effectiveDeviceOnly
            suppressDeviceOnlyObserver = false
            policyEpoch = container.epochStore.currentEpoch
            refreshComposerModes()
            settingsStatusMessage = "Refreshed Remote Config (\(updated.defaultCloudModel))."
        } catch let safeErr as SafeError {
            settingsStatusMessage = Self.describeSafeError(safeErr)
        } catch {
            settingsStatusMessage = "Remote Config refresh unavailable."
        }
    }

    public func switchWorkspaceProfile(_ profileId: String) throws {
        cancelStreamingTurn()
        lockVault()
        let newEpoch = try container.epochStore.switchProfile(profileId)
        container.broker.revokeAllPermits()
        policyEpoch = newEpoch
        activeProfileId = container.epochStore.activeProfileId
        inMemoryMessagesByChatId.removeAll()
        selectedSourceRecord = nil
        activeNoteDraft = nil
        closeArtifactWorkspace()
        reloadAllProfileState()
        settingsStatusMessage = "Switched to workspace profile \(activeProfileId.prefix(8)) (Epoch \(policyEpoch))."
    }

    public func vaultKeyBudgetState() -> KeyBudgetState? {
        if let env = container.vaultSession.activeEnvelope ?? loadPersistedVaultEnvelope() {
            return container.keyUsageBudget.state(namespace: env.namespace, keyId: env.keyId)
        }
        return nil
    }

    public func normalSyncKeyBudgetState() -> KeyBudgetState? {
        guard let uid = syncScopeState.uid,
              let env = try? container.normalKeyStore.loadEnvelope(uid: uid, profileId: activeProfileId) else {
            return nil
        }
        return container.normalKeyStore.keyUsageBudget.state(namespace: env.namespace, keyId: env.keyId)
    }

    public func wipeAllLocalWorkspaceData() {
        cancelStreamingTurn()
        container.vaultSession.lock()
        container.vaultRamIndex.clear()
        try? container.biometrics.deleteAll()
        try? container.normalKeyStore.deleteAllKeys()
        try? container.authProvider.signOut()
        container.blobStore.clearAllBlobs()
        try? container.database.wipeAllLocalData()

        container.deviceOnlyState.setEmergencyLocalOnly(false)
        container.deviceOnlyState.setDeviceOnly(true)
        _ = try? container.epochStore.switchProfile(PolicyEpochStore.defaultProfileId)
        container.broker.revokeAllPermits()

        suppressDeviceOnlyObserver = true
        isDeviceOnly = true
        suppressDeviceOnlyObserver = false
        emergencyLocalOnly = false
        themePreference = .system
        policyEpoch = container.epochStore.currentEpoch
        activeProfileId = container.epochStore.activeProfileId

        inMemoryMessagesByChatId.removeAll()
        richArtifactsByTurnId.removeAll()
        tracesByTurnId.removeAll()
        allExecutionTraces.removeAll()
        threads = []
        activeChatId = ""
        messages = []
        draftText = ""
        attachedImage = nil
        pendingRedactionApproval = nil
        pendingResumeContext = nil
        selectedSourceRecord = nil
        activeNoteDraft = nil
        closeArtifactWorkspace()

        reloadAllProfileState()
        settingsStatusMessage = "Wiped all local workspace data and reset to Device Only."
    }

    // MARK: - Active ArtifactWorkspace Coordination

    public func openArtifactWorkspace(
        artifacts: [BoundRichArtifact],
        initialArtifactId: String? = nil,
        observedSource: ObservedInferenceSource = .onDevice
    ) {
        guard !artifacts.isEmpty else { return }
        activeWorkspaceArtifacts = artifacts
        selectedWorkspaceArtifactId = initialArtifactId ?? artifacts.first?.id
        activeWorkspaceObservedSource = observedSource
        isArtifactWorkspacePresented = true
    }

    public func closeArtifactWorkspace() {
        isArtifactWorkspacePresented = false
        activeWorkspaceArtifacts = []
        selectedWorkspaceArtifactId = nil
    }

    // MARK: - Internal Reload & Helpers

    private func reloadAllProfileState() {
        _ = try? container.tierTransitionEngine.recoverPendingTransitions(profileId: activeProfileId)
        refreshVaultCapabilitiesAndState()
        if isVaultUnlocked {
            reloadUnlockedVaultItems()
        }
        refreshKnowledgeRecords()
        refreshSyncState()
        refreshComposerModes()

        let persistedThreads = (try? container.database.listThreads(profileId: activeProfileId)) ?? []
        threads = persistedThreads
        if let first = persistedThreads.first {
            activeChatId = first.chatId
            if composerModes.contains(where: { $0.id == first.selectedModeId && $0.isAvailable }) {
                selectedModeId = first.selectedModeId
            }
            loadMessages(for: first.chatId)
        } else {
            activeChatId = ""
            messages = []
        }
    }

    public static func vaultEnvelopeSettingKey(for profileId: String) -> String {
        "\(vaultEnvelopeSettingPrefix)\(profileId.lowercased())"
    }

    public static func describeSafeError(_ error: SafeError) -> String {
        switch error.code {
        case .policyDenied:
            return "Blocked by active privacy policy or Device-Only Shield."
        case .staleOperation:
            return "Operation superseded because privacy posture or profile epoch changed."
        case .conflict:
            return "Revision conflict detected; review changes before retrying."
        case .quota:
            return "Payload or storage budget limit reached."
        case .invalidInput:
            return "Invalid input format or parameters."
        case .storageUnavailable:
            return "Local database or Keychain storage is temporarily unavailable."
        case .capabilityUnavailable:
            return "Cloud or hardware capability is unavailable in this environment."
        case .modelUnavailable:
            return "Selected inference model is currently unavailable."
        case .storageFull:
            return "Device storage is full."
        case .timeout:
            return "Request timed out."
        case .cancelled:
            return "Operation cancelled."
        case .internalError:
            return "An unexpected internal error occurred."
        }
    }
}
