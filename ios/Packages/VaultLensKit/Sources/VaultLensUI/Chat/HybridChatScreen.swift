import Foundation
import SwiftUI
import UIKit
import VaultLensAI
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy
import VaultLensStorage
import VaultLensTools

/// Pending PII redaction prompt state passed into `HybridChatScreen` when `SanitizeConsentSheet` approval is required.
public struct PendingSanitizePromptState: Sendable, Equatable, Identifiable {
    public let id: String
    public let originalPrompt: String
    public let redactionResult: RedactionResult
    public let targetModelName: String
    public let isProtectedSourceRedaction: Bool
    public let protectedSourceLabel: String?

    public init(
        id: String = UUID().uuidString.lowercased(),
        originalPrompt: String,
        redactionResult: RedactionResult,
        targetModelName: String = "gemini-4-neon",
        isProtectedSourceRedaction: Bool = false,
        protectedSourceLabel: String? = nil
    ) {
        self.id = id
        self.originalPrompt = originalPrompt
        self.redactionResult = redactionResult
        self.targetModelName = targetModelName
        self.isProtectedSourceRedaction = isProtectedSourceRedaction
        self.protectedSourceLabel = protectedSourceLabel
    }
}

/// Primary hybrid chat workspace screen featuring:
/// - Sticky top `Device Only Shield` toggle pill (Safety Green when ON, Cloud Blue when OFF)
/// - Top-bar Google Sign-In / Profile pill & account posture sheet
/// - Thread switcher drawer/sheet + `"New Chat"` button
/// - `ScrollViewReader` transcript with `"Jump to latest"` floating pill
/// - Per-message provenance badge (`On-Device` / `Firebase Cloud` / `Grounded Search`) + `"Sent"` button
/// - Inline `BoundRichArtifact` cards (`BoundRichArtifactView` + `ArtifactWorkspace` inspector)
/// - Clickable web citations & local source chips
/// - Empty-state quick-starter cards
public struct HybridChatScreen: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.openURL) private var systemOpenURL

    @Binding public var draftText: String
    @Binding public var selectedModeId: String
    @Binding public var attachedImage: ComposerImageAttachment?
    @Binding public var attachedDocument: ComposerDocumentAttachment?
    @Binding public var selectedCloudModelId: String?
    @Binding public var groundedSearchEnabled: Bool
    @Binding public var showProtectedLocalAiSheet: Bool
    @Binding public var showLiveVoiceSheet: Bool

    public let isDeviceOnly: Bool
    public let isVaultUnlocked: Bool
    public let isVaultSetupComplete: Bool
    public let isProtectedLocalAiEnabled: Bool
    public let protectedLocalAiRemainingLabel: String?
    public let isGenerating: Bool
    public let threads: [ChatThreadEntity]
    public let activeChatId: String
    public let messages: [ChatMessageUiModel]
    public let modeOptions: [ComposerModeOption]
    public let starterCards: [ChatStarterCardItem]
    public let speechController: OfflineSpeechController?
    public let localTtsController: LocalTtsController?
    public let pendingSanitizeConsent: PendingSanitizePromptState?
    public let statusBannerMessage: String?
    public let onDeviceAiStatus: OnDeviceAiStatus
    public let cloudModelChoices: [CloudModelChoiceItem]?
    public let isGoogleSignedIn: Bool
    public let googleUserDisplayName: String?
    public let googleUserEmail: String?
    public let hostManagesAuxiliarySheets: Bool

    public let onToggleDeviceOnly: (Bool) -> Void
    public let onSelectThread: (String) -> Void
    public let onNewChat: () -> Void
    public let onDeleteThread: ((String) -> Void)?
    public let onSend: () -> Void
    public let onStop: () -> Void
    public let onApproveSanitizedSend: ((String) -> Void)?
    public let onKeepSanitizedLocalOnly: (() -> Void)?
    public let onIngestFileURL: ((URL) -> Void)?
    public let onIngestDocumentData: ((Data, String) -> Void)?
    public let onSelectLocalSource: ((String) -> Void)?
    public let onGoogleSignIn: (() -> Void)?
    public let onGoogleSignOut: (() -> Void)?
    public let onOpenSyncHub: (() -> Void)?
    public let onAttachDocumentData: ((Data, String) -> Void)?
    public let onEnableProtectedLocalAi: ((_ passphrase: String, _ duration: ProtectedLocalAiDuration, _ createVaultIfNeeded: Bool) throws -> Void)?
    public let onDisableProtectedLocalAi: (() -> Void)?
    public let onSendLiveVoiceTurn: ((_ transcript: String, _ forceLocalOnly: Bool) async -> String)?

    @State private var showThreadsSheet: Bool = false
    @State private var showProfileSheet: Bool = false
    @State private var inspectedMessageTrace: ExecutionTrace?
    @State private var showAllTracesSheet: Bool = false
    @State private var activeWorkspaceContext: WorkspaceSheetContext?
    @State private var showJumpToLatestPill: Bool = false
    @State private var pendingWebCitationURL: URL?
    @State private var internalShowProtectedLocalAiSheet: Bool = false
    @State private var internalShowLiveVoiceSheet: Bool = false
    @State private var fallbackSpeechController: OfflineSpeechController?
    @State private var fallbackTtsController: LocalTtsController?

    private static let bottomAnchorId = "vaultlens_transcript_bottom_anchor"

    private struct WorkspaceSheetContext: Identifiable {
        let id: String
        let artifacts: [BoundRichArtifact]
        let selectedArtifactId: String
        let observedSource: ObservedInferenceSource
    }

    public init(
        draftText: Binding<String>,
        selectedModeId: Binding<String>,
        attachedImage: Binding<ComposerImageAttachment?> = .constant(nil),
        isDeviceOnly: Bool,
        isVaultUnlocked: Bool = false,
        isGenerating: Bool = false,
        threads: [ChatThreadEntity] = [],
        activeChatId: String = "",
        messages: [ChatMessageUiModel] = [],
        modeOptions: [ComposerModeOption]? = nil,
        starterCards: [ChatStarterCardItem] = ChatStarterCardItem.defaults,
        speechController: OfflineSpeechController? = nil,
        pendingSanitizeConsent: PendingSanitizePromptState? = nil,
        statusBannerMessage: String? = nil,
        onToggleDeviceOnly: @escaping (Bool) -> Void,
        onSelectThread: @escaping (String) -> Void = { _ in },
        onNewChat: @escaping () -> Void = {},
        onDeleteThread: ((String) -> Void)? = nil,
        onSend: @escaping () -> Void,
        onStop: @escaping () -> Void = {},
        onApproveSanitizedSend: ((String) -> Void)? = nil,
        onKeepSanitizedLocalOnly: (() -> Void)? = nil,
        onIngestFileURL: ((URL) -> Void)? = nil,
        onIngestDocumentData: ((Data, String) -> Void)? = nil,
        onSelectLocalSource: ((String) -> Void)? = nil,
        attachedDocument: Binding<ComposerDocumentAttachment?> = .constant(nil),
        selectedCloudModelId: Binding<String?> = .constant(nil),
        groundedSearchEnabled: Binding<Bool> = .constant(false),
        onDeviceAiStatus: OnDeviceAiStatus = .localDeterministicFallback,
        cloudModelChoices: [CloudModelChoiceItem]? = nil,
        isGoogleSignedIn: Bool = false,
        googleUserDisplayName: String? = nil,
        googleUserEmail: String? = nil,
        onGoogleSignIn: (() -> Void)? = nil,
        onGoogleSignOut: (() -> Void)? = nil,
        onOpenSyncHub: (() -> Void)? = nil,
        onAttachDocumentData: ((Data, String) -> Void)? = nil,
        localTtsController: LocalTtsController? = nil,
        isVaultSetupComplete: Bool = false,
        isProtectedLocalAiEnabled: Bool = false,
        protectedLocalAiRemainingLabel: String? = nil,
        showProtectedLocalAiSheet: Binding<Bool> = .constant(false),
        showLiveVoiceSheet: Binding<Bool> = .constant(false),
        hostManagesAuxiliarySheets: Bool = false,
        onEnableProtectedLocalAi: ((_ passphrase: String, _ duration: ProtectedLocalAiDuration, _ createVaultIfNeeded: Bool) throws -> Void)? = nil,
        onDisableProtectedLocalAi: (() -> Void)? = nil,
        onSendLiveVoiceTurn: ((_ transcript: String, _ forceLocalOnly: Bool) async -> String)? = nil
    ) {
        self._draftText = draftText
        self._selectedModeId = selectedModeId
        self._attachedImage = attachedImage
        self._attachedDocument = attachedDocument
        self._selectedCloudModelId = selectedCloudModelId
        self._groundedSearchEnabled = groundedSearchEnabled
        self._showProtectedLocalAiSheet = showProtectedLocalAiSheet
        self._showLiveVoiceSheet = showLiveVoiceSheet
        self.isDeviceOnly = isDeviceOnly
        self.isVaultUnlocked = isVaultUnlocked
        self.isVaultSetupComplete = isVaultSetupComplete
        self.isProtectedLocalAiEnabled = isProtectedLocalAiEnabled
        self.protectedLocalAiRemainingLabel = protectedLocalAiRemainingLabel
        self.isGenerating = isGenerating
        self.threads = threads
        self.activeChatId = activeChatId
        self.messages = messages
        self.onDeviceAiStatus = onDeviceAiStatus
        self.cloudModelChoices = cloudModelChoices
        self.isGoogleSignedIn = isGoogleSignedIn
        self.googleUserDisplayName = googleUserDisplayName
        self.googleUserEmail = googleUserEmail
        self.hostManagesAuxiliarySheets = hostManagesAuxiliarySheets
        self.modeOptions = modeOptions ?? ComposerModeOption.privacyFilteredOptions(
            isDeviceOnly: isDeviceOnly,
            isVaultUnlocked: isVaultUnlocked,
            onDeviceStatus: onDeviceAiStatus,
            isProtectedLocalAiEnabled: isProtectedLocalAiEnabled
        )
        self.starterCards = starterCards
        self.speechController = speechController
        self.localTtsController = localTtsController
        self.pendingSanitizeConsent = pendingSanitizeConsent
        self.statusBannerMessage = statusBannerMessage
        self.onToggleDeviceOnly = onToggleDeviceOnly
        self.onSelectThread = onSelectThread
        self.onNewChat = onNewChat
        self.onDeleteThread = onDeleteThread
        self.onSend = onSend
        self.onStop = onStop
        self.onApproveSanitizedSend = onApproveSanitizedSend
        self.onKeepSanitizedLocalOnly = onKeepSanitizedLocalOnly
        self.onIngestFileURL = onIngestFileURL
        self.onIngestDocumentData = onIngestDocumentData
        self.onSelectLocalSource = onSelectLocalSource
        self.onGoogleSignIn = onGoogleSignIn
        self.onGoogleSignOut = onGoogleSignOut
        self.onOpenSyncHub = onOpenSyncHub
        self.onAttachDocumentData = onAttachDocumentData
        self.onEnableProtectedLocalAi = onEnableProtectedLocalAi
        self.onDisableProtectedLocalAi = onDisableProtectedLocalAi
        self.onSendLiveVoiceTurn = onSendLiveVoiceTurn
    }

    private var collectedTraces: [ExecutionTrace] {
        messages.compactMap(\.trace).reversed()
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        VStack(spacing: 0) {
            stickyShieldHeaderBar(trust: trust)

            if let statusBannerMessage, !statusBannerMessage.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "info.circle.fill")
                        .foregroundStyle(trust.vaultAmber)
                    Text(statusBannerMessage)
                        .font(.caption)
                        .foregroundStyle(trust.primaryInk)
                    Spacer()
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(trust.vaultAmberContainer)
            }

            ScrollViewReader { proxy in
                ZStack(alignment: .bottom) {
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 16) {
                            if messages.isEmpty {
                                emptyStateStarterView(trust: trust)
                            } else {
                                ForEach(messages) { message in
                                    messageRow(message, trust: trust)
                                        .id(message.id)
                                }
                            }

                            Color.clear
                                .frame(height: 2)
                                .id(Self.bottomAnchorId)
                                .onAppear {
                                    showJumpToLatestPill = false
                                }
                                .onDisappear {
                                    if messages.count >= 2 {
                                        showJumpToLatestPill = true
                                    }
                                }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 14)
                    }
                    .onChange(of: messages.count) { _, _ in
                        if !showJumpToLatestPill {
                            withAnimation(.easeOut(duration: 0.2)) {
                                proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
                            }
                        }
                    }
                    .onChange(of: messages.last?.markdownBody) { _, _ in
                        if !showJumpToLatestPill {
                            proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
                        }
                    }

                    if showJumpToLatestPill && !messages.isEmpty {
                        Button {
                            withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) {
                                proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
                                showJumpToLatestPill = false
                            }
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "arrow.down.circle.fill")
                                Text("Jump to latest")
                            }
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .background(
                                Capsule(style: .continuous)
                                    .fill(.ultraThinMaterial)
                            )
                            .overlay(
                                Capsule(style: .continuous)
                                    .strokeBorder(trust.outlineStrong, lineWidth: 1)
                            )
                            .shadow(color: .black.opacity(0.15), radius: 6, x: 0, y: 2)
                        }
                        .buttonStyle(.plain)
                        .padding(.bottom, 10)
                    }
                }
            }

            ChatComposerCard(
                draftText: $draftText,
                selectedModeId: $selectedModeId,
                attachedImage: $attachedImage,
                isDeviceOnly: isDeviceOnly,
                isVaultUnlocked: isVaultUnlocked,
                isGenerating: isGenerating,
                modeOptions: modeOptions,
                speechController: speechController,
                onSend: onSend,
                onStop: onStop,
                onIngestFileURL: onIngestFileURL,
                onIngestDocumentData: onIngestDocumentData,
                attachedDocument: $attachedDocument,
                selectedCloudModelId: $selectedCloudModelId,
                groundedSearchEnabled: $groundedSearchEnabled,
                onDeviceAiStatus: onDeviceAiStatus,
                cloudModelChoices: cloudModelChoices,
                onAttachDocumentData: onAttachDocumentData
            )
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
        .background(trust.canvasBackground.ignoresSafeArea())
        .sheet(isPresented: $showThreadsSheet) {
            threadSwitcherSheet(trust: trust)
                .presentationDetents([.medium, .large])
        }
        .sheet(isPresented: $showProfileSheet) {
            googleProfileSheet(trust: trust)
                .presentationDetents([.medium, .large])
        }
        .sheet(item: Binding(
            get: { inspectedMessageTrace.map { TraceSheetItem(trace: $0) } },
            set: { inspectedMessageTrace = $0?.trace }
        )) { item in
            ExecutionInspectorSheet(
                traces: collectedTraces.isEmpty ? [item.trace] : collectedTraces,
                highlightedTraceId: item.trace.traceId,
                onClose: { inspectedMessageTrace = nil }
            )
        }
        .sheet(isPresented: $showAllTracesSheet) {
            ExecutionInspectorSheet(
                traces: collectedTraces,
                onClose: { showAllTracesSheet = false }
            )
        }
        .sheet(item: $activeWorkspaceContext) { ctx in
            ArtifactWorkspace(
                artifacts: ctx.artifacts,
                initialArtifactId: ctx.selectedArtifactId,
                observedSource: ctx.observedSource,
                onAskFollowUp: { artifact in
                    draftText = "Tell me more about \(artifact.title)."
                },
                onSelectSource: onSelectLocalSource,
                onClose: { activeWorkspaceContext = nil }
            )
        }
        .sheet(item: Binding(
            get: { pendingSanitizeConsent },
            set: { newValue in
                if newValue == nil {
                    onKeepSanitizedLocalOnly?()
                }
            }
        )) { consent in
            SanitizeConsentSheet(
                originalPrompt: consent.originalPrompt,
                redactionResult: consent.redactionResult,
                targetModelName: consent.targetModelName,
                isProtectedSourceRedaction: consent.isProtectedSourceRedaction,
                protectedSourceLabel: consent.protectedSourceLabel,
                onSendRedacted: { approved in
                    onApproveSanitizedSend?(approved)
                },
                onKeepLocalOnly: {
                    onKeepSanitizedLocalOnly?()
                }
            )
        }
        .sheet(
            isPresented: Binding(
                get: { !hostManagesAuxiliarySheets && (showProtectedLocalAiSheet || internalShowProtectedLocalAiSheet) },
                set: { newValue in
                    showProtectedLocalAiSheet = newValue
                    internalShowProtectedLocalAiSheet = newValue
                }
            )
        ) {
            ProtectedLocalAiAccessSheet(
                isVaultSetupComplete: isVaultSetupComplete,
                onUnlockAndEnable: { passphrase, duration, createVaultIfNeeded in
                    if let onEnableProtectedLocalAi {
                        try onEnableProtectedLocalAi(passphrase, duration, createVaultIfNeeded)
                    }
                    showProtectedLocalAiSheet = false
                    internalShowProtectedLocalAiSheet = false
                },
                onCancel: {
                    showProtectedLocalAiSheet = false
                    internalShowProtectedLocalAiSheet = false
                }
            )
        }
        .sheet(
            isPresented: Binding(
                get: { !hostManagesAuxiliarySheets && (showLiveVoiceSheet || internalShowLiveVoiceSheet) },
                set: { newValue in
                    showLiveVoiceSheet = newValue
                    internalShowLiveVoiceSheet = newValue
                }
            )
        ) {
            let activeSpeech = speechController ?? resolveOrCreateFallbackSpeechController()
            let activeTts = localTtsController ?? resolveOrCreateFallbackTtsController()
            LiveVoiceSheet(
                isDeviceOnly: isDeviceOnly,
                isVaultUnlocked: isVaultUnlocked,
                isProtectedLocalAiEnabled: isProtectedLocalAiEnabled,
                isBuiltInAiAvailable: onDeviceAiStatus.isFoundationModelAvailable,
                speechController: activeSpeech,
                isTtsSpeaking: activeTts.isSpeaking,
                onSendVoiceTurn: { transcript, forceLocalOnly in
                    if let onSendLiveVoiceTurn {
                        return await onSendLiveVoiceTurn(transcript, forceLocalOnly)
                    }
                    return ""
                },
                onSpeakReply: { replyMarkdown in
                    activeTts.speak(
                        turnId: "live-voice-\(UUID().uuidString.lowercased())",
                        markdown: replyMarkdown
                    )
                },
                onStopSpeaking: {
                    activeTts.stop()
                },
                onClose: {
                    activeTts.stop()
                    showLiveVoiceSheet = false
                    internalShowLiveVoiceSheet = false
                }
            )
        }
        .alert(
            "Open External Citation?",
            isPresented: Binding(
                get: { pendingWebCitationURL != nil },
                set: { if !$0 { pendingWebCitationURL = nil } }
            ),
            presenting: pendingWebCitationURL
        ) { targetURL in
            Button("Cancel", role: .cancel) {
                pendingWebCitationURL = nil
            }
            Button("Open in Safari") {
                pendingWebCitationURL = nil
                systemOpenURL(targetURL)
            }
        } message: { targetURL in
            Text("Navigate outside VaultLens to \(targetURL.absoluteString)?")
        }
    }

    private struct TraceSheetItem: Identifiable {
        var id: String { trace.traceId }
        let trace: ExecutionTrace
    }

    // MARK: - Profile & Attachment Helpers

    private var resolvedDisplayTitle: String {
        if let name = googleUserDisplayName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            return name
        }
        if let email = googleUserEmail?.trimmingCharacters(in: .whitespacesAndNewlines), !email.isEmpty {
            return email
        }
        return "Google Account"
    }

    private var resolvedProfileInitial: String {
        let candidate: String
        if let name = googleUserDisplayName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            candidate = name
        } else if let email = googleUserEmail?.trimmingCharacters(in: .whitespacesAndNewlines), !email.isEmpty {
            candidate = email
        } else {
            candidate = "G"
        }
        return candidate.first.map { String($0).uppercased() } ?? "G"
    }

    private var resolvedShortProfileLabel: String {
        if let name = googleUserDisplayName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            return name.split(whereSeparator: \.isWhitespace).first.map(String.init) ?? name
        }
        if let email = googleUserEmail?.trimmingCharacters(in: .whitespacesAndNewlines), !email.isEmpty {
            let localPart = email.split(separator: "@", maxSplits: 1).first.map(String.init) ?? email
            return localPart.isEmpty ? email : localPart
        }
        return "Google"
    }

    private func resolvedAttachedDocumentLabel(for message: ChatMessageUiModel) -> String? {
        if let direct = message.attachedDocumentLabel?.trimmingCharacters(in: .whitespacesAndNewlines),
           !direct.isEmpty {
            return direct
        }
        for child in Mirror(reflecting: message).children where child.label == "attachedDocumentLabel" {
            if let unwrapped = (child.value as? String?)?.flatMap({ $0 }) ?? (child.value as? String),
               !unwrapped.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                return unwrapped
            }
        }
        return nil
    }

    private func isDocumentLikeLabel(_ label: String) -> Bool {
        let lower = label.lowercased()
        let docExtensions = [".pdf", ".docx", ".xlsx", ".csv", ".tsv", ".md", ".markdown", ".txt", ".json"]
        return docExtensions.contains { lower.contains($0) }
    }

    @MainActor
    private func resolveOrCreateFallbackSpeechController() -> OfflineSpeechController {
        if let existing = fallbackSpeechController {
            return existing
        }
        let created = OfflineSpeechController()
        fallbackSpeechController = created
        return created
    }

    @MainActor
    private func resolveOrCreateFallbackTtsController() -> LocalTtsController {
        if let existing = fallbackTtsController {
            return existing
        }
        let created = LocalTtsController()
        fallbackTtsController = created
        return created
    }

    // MARK: - Sticky Top Header

    @ViewBuilder
    private func stickyShieldHeaderBar(trust: TrustColors) -> some View {
        ViewThatFits(in: .horizontal) {
            headerControlsRow(trust: trust, compactLabels: false, includeFlexibleSpacer: true)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)

            ScrollView(.horizontal, showsIndicators: false) {
                headerControlsRow(trust: trust, compactLabels: true, includeFlexibleSpacer: false)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
            }
        }
        .liquidGlassHeader()
    }

    @ViewBuilder
    private func headerControlsRow(
        trust: TrustColors,
        compactLabels: Bool,
        includeFlexibleSpacer: Bool
    ) -> some View {
        let shieldStyle = trust.style(for: isDeviceOnly ? .safetyGreen : .cloudBlue)

        HStack(spacing: compactLabels ? 6 : 8) {
            Button {
                showThreadsSheet = true
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "sidebar.left")
                    Text("Threads")
                        .lineLimit(1)
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(trust.primaryInk)
                .padding(.horizontal, compactLabels ? 9 : 10)
                .padding(.vertical, 7)
                .background(Capsule(style: .continuous).fill(trust.surfaceElevated))
                .overlay(Capsule(style: .continuous).strokeBorder(trust.outlineSubtle, lineWidth: 1))
                .fixedSize(horizontal: true, vertical: false)
            }
            .buttonStyle(.plain)

            // Sticky Device Only Shield toggle pill
            Button {
                onToggleDeviceOnly(!isDeviceOnly)
            } label: {
                HStack(spacing: 5) {
                    Circle()
                        .fill(shieldStyle.foreground)
                        .frame(width: 7, height: 7)
                    Image(systemName: isDeviceOnly ? "checkmark.shield.fill" : "cloud.fill")
                        .font(.caption.weight(.bold))
                    Text(
                        isDeviceOnly
                            ? (compactLabels ? "Device Only" : "Device Only Shield")
                            : "Hybrid Cloud"
                    )
                    .font(.caption.weight(.bold))
                    .lineLimit(1)
                }
                .foregroundStyle(shieldStyle.foreground)
                .padding(.horizontal, compactLabels ? 10 : 12)
                .padding(.vertical, 7)
                .background(
                    Capsule(style: .continuous)
                        .fill(shieldStyle.background)
                )
                .overlay(
                    Capsule(style: .continuous)
                        .strokeBorder(shieldStyle.border, lineWidth: 1)
                )
                .fixedSize(horizontal: true, vertical: false)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(
                isDeviceOnly
                    ? "Device Only Shield Active. Tap to switch to Hybrid Cloud."
                    : "Hybrid Cloud Active. Tap to enable Device Only Shield."
            )

            ProtectedLocalAiPillButton(
                isEnabled: isProtectedLocalAiEnabled,
                remainingLabel: protectedLocalAiRemainingLabel,
                onRequestEnable: {
                    showProtectedLocalAiSheet = true
                    if !hostManagesAuxiliarySheets {
                        internalShowProtectedLocalAiSheet = true
                    }
                },
                onDisable: {
                    onDisableProtectedLocalAi?()
                }
            )
            .fixedSize(horizontal: true, vertical: false)

            if isVaultUnlocked && !isProtectedLocalAiEnabled {
                TrustBadgePill(
                    label: "Vault",
                    systemImage: "lock.open.fill",
                    tone: .vaultAmber
                )
                .fixedSize(horizontal: true, vertical: false)
            }

            if includeFlexibleSpacer {
                Spacer(minLength: 4)
            }

            Button {
                showLiveVoiceSheet = true
                if !hostManagesAuxiliarySheets {
                    internalShowLiveVoiceSheet = true
                }
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "waveform.circle")
                    Text(compactLabels ? "Voice" : "Live Voice")
                        .lineLimit(1)
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(isDeviceOnly || isVaultUnlocked || isProtectedLocalAiEnabled ? trust.safetyGreen : trust.cloudBlue)
                .padding(.horizontal, compactLabels ? 8 : 9)
                .padding(.vertical, 7)
                .background(
                    Capsule(style: .continuous)
                        .fill(isDeviceOnly || isVaultUnlocked || isProtectedLocalAiEnabled ? trust.safetyGreenContainer : trust.cloudBlueContainer)
                )
                .overlay(
                    Capsule(style: .continuous)
                        .strokeBorder(isDeviceOnly || isVaultUnlocked || isProtectedLocalAiEnabled ? trust.safetyGreenBorder : trust.cloudBlueBorder, lineWidth: 1)
                )
                .fixedSize(horizontal: true, vertical: false)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Live Voice")
            .accessibilityIdentifier("hybridChatLiveVoiceButton")

            Button {
                showAllTracesSheet = true
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "eye.circle")
                    Text("Sent")
                        .lineLimit(1)
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(trust.primaryInk)
                .padding(.horizontal, compactLabels ? 8 : 9)
                .padding(.vertical, 7)
                .background(Capsule(style: .continuous).fill(trust.surfaceElevated))
                .overlay(Capsule(style: .continuous).strokeBorder(trust.outlineSubtle, lineWidth: 1))
                .fixedSize(horizontal: true, vertical: false)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Inspect sent payloads and execution traces")

            Button {
                onNewChat()
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "square.and.pencil")
                    Text(compactLabels ? "New" : "New Chat")
                        .lineLimit(1)
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(trust.safetyGreen)
                .padding(.horizontal, compactLabels ? 9 : 10)
                .padding(.vertical, 7)
                .background(Capsule(style: .continuous).fill(trust.safetyGreenContainer))
                .overlay(Capsule(style: .continuous).strokeBorder(trust.safetyGreenBorder, lineWidth: 1))
                .fixedSize(horizontal: true, vertical: false)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("New Chat")

            googleAuthTopBarControl(trust: trust, compactLabels: compactLabels)
        }
    }

    @ViewBuilder
    private func googleAuthTopBarControl(trust: TrustColors, compactLabels: Bool) -> some View {
        if isGoogleSignedIn {
            Button {
                showProfileSheet = true
            } label: {
                HStack(spacing: 6) {
                    Text(resolvedProfileInitial)
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(Color.white)
                        .frame(width: 20, height: 20)
                        .background(
                            Circle()
                                .fill(isDeviceOnly ? trust.safetyGreen : trust.cloudBlue)
                        )

                    Text(resolvedShortProfileLabel)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                        .lineLimit(1)
                        .frame(maxWidth: compactLabels ? 84 : 132, alignment: .leading)
                }
                .padding(.leading, 5)
                .padding(.trailing, 10)
                .padding(.vertical, 5)
                .background(Capsule(style: .continuous).fill(trust.surfaceElevated))
                .overlay(Capsule(style: .continuous).strokeBorder(trust.outlineSubtle, lineWidth: 1))
                .fixedSize(horizontal: true, vertical: false)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Google profile: \(resolvedDisplayTitle). Tap for account and sync settings.")
        } else {
            Button {
                onGoogleSignIn?()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "person.crop.circle.badge.plus")
                        .font(.caption.weight(.semibold))
                    Text(compactLabels ? "Sign in" : "Sign in with Google")
                        .lineLimit(1)
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(trust.cloudBlue)
                .padding(.horizontal, compactLabels ? 9 : 11)
                .padding(.vertical, 7)
                .background(Capsule(style: .continuous).fill(trust.cloudBlueContainer))
                .overlay(Capsule(style: .continuous).strokeBorder(trust.cloudBlueBorder, lineWidth: 1))
                .fixedSize(horizontal: true, vertical: false)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Sign in with Google")
        }
    }

    // MARK: - Empty-State Quick Starters

    @ViewBuilder
    private func emptyStateStarterView(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Image(systemName: isDeviceOnly ? "checkmark.shield.fill" : "sparkles")
                        .font(.title2)
                        .foregroundStyle(isDeviceOnly ? trust.safetyGreen : trust.cloudBlue)
                    Text("Private Hybrid Workspace")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(trust.primaryInk)
                }
                Text(
                    isDeviceOnly
                        ? "Device Only Shield is active — zero bytes leave this device. Query local notes, PDFs, and CSV spreadsheets with exact Decimal math."
                        : "Hybrid mode is active — local FTS5 and Decimal math run first, and any cloud prompt passes through 3-pass PII redaction."
                )
                .font(.subheadline)
                .foregroundStyle(trust.secondaryInk)
            }
            .padding(.top, 8)

            ForEach(starterCards) { card in
                Button {
                    draftText = card.prompt
                } label: {
                    HStack(alignment: .top, spacing: 12) {
                        Image(systemName: card.systemImage)
                            .font(.title3)
                            .foregroundStyle(trust.style(for: card.badgeTone).foreground)
                            .frame(width: 32, height: 32)
                            .background(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .fill(trust.style(for: card.badgeTone).background)
                            )

                        VStack(alignment: .leading, spacing: 3) {
                            Text(card.title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(trust.primaryInk)
                            Text(card.subtitle)
                                .font(.caption)
                                .foregroundStyle(trust.secondaryInk)
                                .multilineTextAlignment(.leading)
                        }
                        Spacer()
                        Image(systemName: "arrow.up.left")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(trust.secondaryInk)
                    }
                    .vaultSurfaceCard()
                }
                .buttonStyle(.plain)
            }
        }
    }

    // MARK: - Message Row

    @ViewBuilder
    private func messageRow(_ message: ChatMessageUiModel, trust: TrustColors) -> some View {
        if message.isUser {
            HStack {
                Spacer(minLength: 42)
                VStack(alignment: .trailing, spacing: 6) {
                    let docLabel = resolvedAttachedDocumentLabel(for: message)
                    if let docLabel {
                        HStack(spacing: 5) {
                            Image(systemName: "doc.text.fill")
                            Text(docLabel)
                                .lineLimit(1)
                        }
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Capsule(style: .continuous).fill(trust.surfaceElevated))
                        .overlay(Capsule(style: .continuous).strokeBorder(trust.outlineSubtle, lineWidth: 1))
                    }

                    if let attached = message.attachedImageLabel, !attached.isEmpty, attached != docLabel {
                        HStack(spacing: 5) {
                            Image(systemName: isDocumentLikeLabel(attached) ? "doc.text.fill" : "photo.fill")
                            Text(attached)
                                .lineLimit(1)
                        }
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(trust.secondaryInk)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(Capsule(style: .continuous).fill(trust.surfaceElevated))
                        .overlay(Capsule(style: .continuous).strokeBorder(trust.outlineSubtle, lineWidth: 1))
                    }

                    Text(message.markdownBody)
                        .font(.body)
                        .foregroundStyle(trust.primaryInk)
                        .textSelection(.enabled)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .background(
                            RoundedRectangle(cornerRadius: 18, style: .continuous)
                                .fill(trust.surfaceElevated)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 18, style: .continuous)
                                .strokeBorder(trust.outlineSubtle, lineWidth: 1)
                        )
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 12) {
                // Assistant Provenance Header + "Sent" Inspector Button
                HStack(spacing: 8) {
                    let provenanceLabel: String = {
                        if message.isGroundedWebSearchTurn {
                            return "Grounded Search"
                        }
                        return message.observedSource.badgeLabel
                    }()
                    let provenanceIcon: String = {
                        if message.isGroundedWebSearchTurn {
                            return "globe"
                        }
                        return message.observedSource.badgeSystemImage
                    }()
                    let provenanceTone: TrustBadgeTone = message.isGroundedWebSearchTurn
                        ? .cloudBlue
                        : message.observedSource.badgeTone

                    TrustBadgePill(
                        label: provenanceLabel,
                        systemImage: provenanceIcon,
                        tone: provenanceTone
                    )

                    if let duration = message.durationLabel, !duration.isEmpty {
                        Text(duration)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(trust.secondaryInk)
                    }

                    if message.isStreaming {
                        ProgressView()
                            .controlSize(.mini)
                    }

                    Spacer()

                    if !message.isStreaming && !message.markdownBody.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        let activeTts = localTtsController ?? fallbackTtsController
                        let isSpeakingThisTurn = (activeTts?.isSpeaking == true && activeTts?.activeTurnId == message.id)

                        Button {
                            if localTtsController != nil {
                                localTtsController?.toggleSpeak(
                                    turnId: message.id,
                                    markdown: message.markdownBody
                                )
                            } else {
                                let fallback = resolveOrCreateFallbackTtsController()
                                fallback.toggleSpeak(
                                    turnId: message.id,
                                    markdown: message.markdownBody
                                )
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: isSpeakingThisTurn ? "stop.circle.fill" : "speaker.wave.2.fill")
                                Text(isSpeakingThisTurn ? "Stop" : "Read Aloud")
                            }
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(isSpeakingThisTurn ? trust.vaultAmber : trust.primaryInk)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(
                                Capsule(style: .continuous)
                                    .fill(isSpeakingThisTurn ? trust.vaultAmberContainer : trust.surfaceElevated)
                            )
                            .overlay(
                                Capsule(style: .continuous)
                                    .strokeBorder(isSpeakingThisTurn ? trust.vaultAmberBorder : trust.outlineSubtle, lineWidth: 1)
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(isSpeakingThisTurn ? "Stop reading aloud" : "Read response aloud")
                        .accessibilityIdentifier("assistantReadAloudButton_\(message.id)")
                    }

                    if let trace = message.trace {
                        Button {
                            inspectedMessageTrace = trace
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: trace.observedSource == .onDevice ? "checkmark.shield" : "paperplane")
                                Text("Sent")
                            }
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(trace.observedSource == .onDevice ? trust.safetyGreen : trust.cloudBlue)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(
                                Capsule(style: .continuous)
                                    .fill(trust.surfaceElevated)
                            )
                            .overlay(
                                Capsule(style: .continuous)
                                    .strokeBorder(trust.outlineSubtle, lineWidth: 1)
                            )
                        }
                        .buttonStyle(.plain)
                    }
                }

                if !message.markdownBody.isEmpty {
                    SafeMarkdownView(
                        markdown: message.markdownBody,
                        isDeviceOnly: isDeviceOnly,
                        onInternalSourceTap: { sourceHref in
                            let stripped = sourceHref.replacingOccurrences(of: "vaultlens-source:", with: "")
                            onSelectLocalSource?(stripped)
                        }
                    )
                }

                // Inline BoundRichArtifact Cards
                ForEach(message.richArtifacts) { artifact in
                    BoundRichArtifactView(
                        artifact: artifact,
                        observedSource: message.observedSource,
                        isInlinePreview: true,
                        isEmbeddedInWorkspace: false,
                        onExpandWorkspace: { selected in
                            activeWorkspaceContext = WorkspaceSheetContext(
                                id: "\(message.id)_\(selected.id)",
                                artifacts: message.richArtifacts,
                                selectedArtifactId: selected.id,
                                observedSource: message.observedSource
                            )
                        },
                        onSelectSource: onSelectLocalSource
                    )
                }

                // Local Workspace Source Chips
                if !message.evidenceSnippets.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(message.evidenceSnippets) { snippet in
                                SourceEvidenceCard(
                                    snippet: snippet,
                                    isCompactChip: true,
                                    onSelectSource: onSelectLocalSource
                                )
                            }
                        }
                    }
                }

                // Grounded Web Citations
                if !message.webCitations.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Verified Web Citations")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(trust.secondaryInk)

                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(message.webCitations) { citation in
                                    Button {
                                        guard !isDeviceOnly,
                                              SafeContentPolicy.isSafeUrl(citation.uri, allowInternalSource: false),
                                              let url = URL(string: citation.uri) else {
                                            return
                                        }
                                        pendingWebCitationURL = url
                                    } label: {
                                        HStack(spacing: 5) {
                                            Image(systemName: isDeviceOnly ? "lock.slash" : "globe")
                                                .font(.caption2)
                                            Text(citation.title)
                                                .font(.caption.weight(.semibold))
                                                .lineLimit(1)
                                            if !citation.domain.isEmpty && citation.domain != citation.title {
                                                Text("(\(citation.domain))")
                                                    .font(.caption2)
                                                    .foregroundStyle(trust.secondaryInk)
                                            }
                                        }
                                        .foregroundStyle(isDeviceOnly ? trust.secondaryInk : trust.cloudBlue)
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 6)
                                        .background(
                                            Capsule(style: .continuous)
                                                .fill(isDeviceOnly ? trust.surfaceElevated : trust.cloudBlueContainer)
                                        )
                                        .overlay(
                                            Capsule(style: .continuous)
                                                .strokeBorder(isDeviceOnly ? trust.outlineSubtle : trust.cloudBlueBorder, lineWidth: 1)
                                        )
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(isDeviceOnly)
                                }
                            }
                        }
                    }
                }
            }
            .vaultSurfaceCard()
        }
    }

    // MARK: - Thread Switcher Drawer/Sheet

    @ViewBuilder
    private func threadSwitcherSheet(trust: TrustColors) -> some View {
        NavigationStack {
            List {
                if threads.isEmpty {
                    Text("No saved threads yet. Start a conversation to create one.")
                        .font(.subheadline)
                        .foregroundStyle(trust.secondaryInk)
                } else {
                    ForEach(threads) { thread in
                        Button {
                            onSelectThread(thread.chatId)
                            showThreadsSheet = false
                        } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(thread.title)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(trust.primaryInk)
                                    Text(thread.updatedAt)
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(trust.secondaryInk)
                                }
                                Spacer()
                                if thread.chatId == activeChatId {
                                    Image(systemName: "checkmark.circle.fill")
                                        .foregroundStyle(trust.safetyGreen)
                                }
                            }
                        }
                        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                            if let onDeleteThread {
                                Button(role: .destructive) {
                                    onDeleteThread(thread.chatId)
                                } label: {
                                    Label("Delete", systemImage: "trash")
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("Chat Threads")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        showThreadsSheet = false
                        onNewChat()
                    } label: {
                        Label("New Chat", systemImage: "plus")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        showThreadsSheet = false
                    }
                }
            }
        }
    }

    // MARK: - Google Account & Privacy Posture Sheet

    @ViewBuilder
    private func googleProfileSheet(trust: TrustColors) -> some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    // User Identity Card
                    HStack(spacing: 14) {
                        Text(resolvedProfileInitial)
                            .font(.title2.weight(.bold))
                            .foregroundStyle(Color.white)
                            .frame(width: 52, height: 52)
                            .background(
                                Circle()
                                    .fill(isDeviceOnly ? trust.safetyGreen : trust.cloudBlue)
                            )

                        VStack(alignment: .leading, spacing: 4) {
                            Text(resolvedDisplayTitle)
                                .font(.headline.weight(.bold))
                                .foregroundStyle(trust.primaryInk)

                            if let email = googleUserEmail?.trimmingCharacters(in: .whitespacesAndNewlines),
                               !email.isEmpty {
                                Text(email)
                                    .font(.subheadline)
                                    .foregroundStyle(trust.secondaryInk)
                            } else {
                                Text("Signed in with Google")
                                    .font(.caption)
                                    .foregroundStyle(trust.secondaryInk)
                            }
                        }

                        Spacer(minLength: 0)
                    }
                    .vaultSurfaceCard(accentTone: isDeviceOnly ? .safetyGreen : .cloudBlue)

                    // Active Privacy Posture Card
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text("Active Privacy Posture")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(trust.primaryInk)
                            Spacer()
                            TrustBadgePill(
                                label: isDeviceOnly ? "Device Only Shield" : "Hybrid Cloud",
                                systemImage: isDeviceOnly ? "checkmark.shield.fill" : "cloud.fill",
                                tone: isDeviceOnly ? .safetyGreen : .cloudBlue
                            )
                        }

                        Text(
                            isDeviceOnly
                                ? "Device Only Shield is ON — sync and cloud inference remain paused locally until you switch to Hybrid Cloud."
                                : "Hybrid Cloud is active — E2EE sync uses client-held keys, and cloud prompts pass through 3-pass PII redaction."
                        )
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)

                        if isVaultUnlocked {
                            HStack(spacing: 6) {
                                Image(systemName: "lock.open.fill")
                                    .foregroundStyle(trust.vaultAmber)
                                Text("Sealed Vault is currently unlocked — cloud inference is isolated until Vault locks.")
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(trust.vaultAmber)
                            }
                        }

                        HStack(spacing: 6) {
                            Image(systemName: "cpu")
                                .font(.caption)
                                .foregroundStyle(trust.secondaryInk)
                            Text(onDeviceAiStatus.displayLabel)
                                .font(.caption2)
                                .foregroundStyle(trust.secondaryInk)
                        }
                    }
                    .vaultSurfaceCard()

                    // Actions
                    VStack(spacing: 10) {
                        Button {
                            showProfileSheet = false
                            onOpenSyncHub?()
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: "arrow.triangle.2.circlepath.icloud.fill")
                                Text("Open Sync Settings")
                                Spacer()
                                Image(systemName: "chevron.right")
                                    .font(.caption.weight(.semibold))
                            }
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.cloudBlue)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 12)
                            .background(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .fill(trust.cloudBlueContainer)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .strokeBorder(trust.cloudBlueBorder, lineWidth: 1)
                            )
                        }
                        .buttonStyle(.plain)

                        Button(role: .destructive) {
                            showProfileSheet = false
                            onGoogleSignOut?()
                        } label: {
                            HStack(spacing: 8) {
                                Image(systemName: "rectangle.portrait.and.arrow.right")
                                Text("Sign Out")
                                Spacer()
                            }
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.dangerRed)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 12)
                            .background(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .fill(trust.dangerContainer)
                            )
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .strokeBorder(trust.dangerBorder, lineWidth: 1)
                            )
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(16)
            }
            .background(trust.canvasBackground.ignoresSafeArea())
            .navigationTitle("Google Account")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        showProfileSheet = false
                    }
                }
            }
        }
    }
}
