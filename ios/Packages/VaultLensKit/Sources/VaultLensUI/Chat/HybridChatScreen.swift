import Foundation
import SwiftUI
import UIKit
import VaultLensAI
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage
import VaultLensTools

///Pending PII redaction prompt state passed into `HybridChatScreen` when `SanitizeConsentSheet` approval is required.
public struct PendingSanitizePromptState: Sendable, Equatable, Identifiable {
    public let id: String
    public let originalPrompt: String
    public let redactionResult: RedactionResult
    public let targetModelName: String

    public init(
        id: String = UUID().uuidString.lowercased(),
        originalPrompt: String,
        redactionResult: RedactionResult,
        targetModelName: String = "gemini-4-neon"
    ) {
        self.id = id
        self.originalPrompt = originalPrompt
        self.redactionResult = redactionResult
        self.targetModelName = targetModelName
    }
}

/// Primary hybrid chat workspace screen featuring:
/// - Sticky top `Device Only Shield` toggle pill (Safety Green when ON, Cloud Blue when OFF)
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

    public let isDeviceOnly: Bool
    public let isVaultUnlocked: Bool
    public let isGenerating: Bool
    public let threads: [ChatThreadEntity]
    public let activeChatId: String
    public let messages: [ChatMessageUiModel]
    public let modeOptions: [ComposerModeOption]
    public let starterCards: [ChatStarterCardItem]
    public let speechController: OfflineSpeechController?
    public let pendingSanitizeConsent: PendingSanitizePromptState?
    public let statusBannerMessage: String?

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

    @State private var showThreadsSheet: Bool = false
    @State private var inspectedMessageTrace: ExecutionTrace?
    @State private var showAllTracesSheet: Bool = false
    @State private var activeWorkspaceContext: WorkspaceSheetContext?
    @State private var showJumpToLatestPill: Bool = false
    @State private var pendingWebCitationURL: URL?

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
        onSelectLocalSource: ((String) -> Void)? = nil
    ) {
        self._draftText = draftText
        self._selectedModeId = selectedModeId
        self._attachedImage = attachedImage
        self.isDeviceOnly = isDeviceOnly
        self.isVaultUnlocked = isVaultUnlocked
        self.isGenerating = isGenerating
        self.threads = threads
        self.activeChatId = activeChatId
        self.messages = messages
        self.modeOptions = modeOptions ?? ComposerModeOption.privacyFilteredOptions(
            isDeviceOnly: isDeviceOnly,
            isVaultUnlocked: isVaultUnlocked
        )
        self.starterCards = starterCards
        self.speechController = speechController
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
                onIngestDocumentData: onIngestDocumentData
            )
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
        .background(trust.canvasBackground.ignoresSafeArea())
        .sheet(isPresented: $showThreadsSheet) {
            threadSwitcherSheet(trust: trust)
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
                onSendRedacted: { approved in
                    onApproveSanitizedSend?(approved)
                },
                onKeepLocalOnly: {
                    onKeepSanitizedLocalOnly?()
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

    // MARK: - Sticky Top Header

    @ViewBuilder
    private func stickyShieldHeaderBar(trust: TrustColors) -> some View {
        let shieldStyle = trust.style(for: isDeviceOnly ? .safetyGreen : .cloudBlue)

        HStack(spacing: 8) {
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
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(Capsule(style: .continuous).fill(trust.surfaceElevated))
                .overlay(Capsule(style: .continuous).strokeBorder(trust.outlineSubtle, lineWidth: 1))
            }
            .buttonStyle(.plain)

            // Sticky Device Only Shield toggle pill
            Button {
                onToggleDeviceOnly(!isDeviceOnly)
            } label: {
                HStack(spacing: 6) {
                    Circle()
                        .fill(shieldStyle.foreground)
                        .frame(width: 7, height: 7)
                    Image(systemName: isDeviceOnly ? "checkmark.shield.fill" : "cloud.fill")
                        .font(.caption.weight(.bold))
                    Text(isDeviceOnly ? "Device Only Shield" : "Hybrid Cloud")
                        .font(.caption.weight(.bold))
                        .lineLimit(1)
                }
                .foregroundStyle(shieldStyle.foreground)
                .padding(.horizontal, 12)
                .padding(.vertical, 7)
                .background(
                    Capsule(style: .continuous)
                        .fill(shieldStyle.background)
                )
                .overlay(
                    Capsule(style: .continuous)
                        .strokeBorder(shieldStyle.border, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)
            .accessibilityLabel(isDeviceOnly ? "Device Only Shield Active. Tap to switch to Hybrid Cloud." : "Hybrid Cloud Active. Tap to enable Device Only Shield.")

            if isVaultUnlocked {
                TrustBadgePill(
                    label: "Vault",
                    systemImage: "lock.open.fill",
                    tone: .vaultAmber
                )
            }

            Spacer(minLength: 4)

            Button {
                showAllTracesSheet = true
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "eye.circle")
                    Text("Sent")
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(trust.primaryInk)
                .padding(.horizontal, 9)
                .padding(.vertical, 7)
                .background(Capsule(style: .continuous).fill(trust.surfaceElevated))
                .overlay(Capsule(style: .continuous).strokeBorder(trust.outlineSubtle, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Inspect sent payloads and execution traces")

            Button {
                onNewChat()
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: "square.and.pencil")
                    Text("New Chat")
                        .lineLimit(1)
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(trust.safetyGreen)
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(Capsule(style: .continuous).fill(trust.safetyGreenContainer))
                .overlay(Capsule(style: .continuous).strokeBorder(trust.safetyGreenBorder, lineWidth: 1))
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 10)
        .liquidGlassHeader()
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
                    if let attached = message.attachedImageLabel, !attached.isEmpty {
                        HStack(spacing: 5) {
                            Image(systemName: "photo.fill")
                            Text(attached)
                        }
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(trust.secondaryInk)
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
}
