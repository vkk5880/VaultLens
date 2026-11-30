import Foundation
import SwiftUI
import VaultLensContracts
import VaultLensTools

/// Real-time conversational state machine phases for `LiveVoiceSheet`.
public enum LiveVoicePhase: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case idle
    case listening
    case thinking
    case speaking

    public var statusLabel: String {
        switch self {
        case .idle:
            return "Tap Mic to Start"
        case .listening:
            return "Listening…"
        case .thinking:
            return "Thinking…"
        case .speaking:
            return "Speaking Reply…"
        }
    }

    public var orbSystemImage: String {
        switch self {
        case .idle:
            return "mic.fill"
        case .listening:
            return "waveform"
        case .thinking:
            return "sparkles"
        case .speaking:
            return "speaker.wave.3.fill"
        }
    }
}

/// Selectable voice execution route inside `LiveVoiceSheet`.
public enum LiveVoiceRoute: String, Codable, CaseIterable, Sendable, Equatable, Hashable, Identifiable {
    case localPrivate = "LOCAL_PRIVATE"
    case geminiCloud = "GEMINI_CLOUD"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .localPrivate:
            return "Local Private Voice"
        case .geminiCloud:
            return "Gemini Cloud Voice"
        }
    }

    public var systemImage: String {
        switch self {
        case .localPrivate:
            return "checkmark.shield.fill"
        case .geminiCloud:
            return "cloud.fill"
        }
    }
}

/// Completed `(user, assistant)` voice turn recorded in the live session transcript feed.
public struct LiveVoiceSessionTurn: Identifiable, Sendable, Equatable, Hashable {
    public let id: UUID
    public let user: String
    public let assistant: String
    public let isLocalOnly: Bool
    public let createdAt: Date

    public init(
        id: UUID = UUID(),
        user: String,
        assistant: String,
        isLocalOnly: Bool,
        createdAt: Date = Date()
    ) {
        self.id = id
        self.user = user
        self.assistant = assistant
        self.isLocalOnly = isLocalOnly
        self.createdAt = createdAt
    }
}

/// Hands-free real-time **Live Voice Conversation** sheet supporting both:
/// - **Local Private Voice (Zero Cloud Egress)** — automatically enforced whenever `Device Only`, unlocked Vault,
///   or Protected Local AI is active so Live Voice continues working 100% locally with protected documents.
/// - **Gemini Cloud Voice** — low-latency cloud conversational turns when cloud access is permitted.
public struct LiveVoiceSheet: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    public let isDeviceOnly: Bool
    public let isVaultUnlocked: Bool
    public let isProtectedLocalAiEnabled: Bool
    public let isBuiltInAiAvailable: Bool
    public let speechController: OfflineSpeechController
    public let isTtsSpeaking: Bool
    public let onSendVoiceTurn: (_ transcript: String, _ forceLocalOnly: Bool) async -> String
    public let onSpeakReply: (_ replyMarkdown: String) -> Void
    public let onStopSpeaking: () -> Void
    public let onClose: () -> Void

    @State private var selectedRoute: LiveVoiceRoute
    @State private var phase: LiveVoicePhase
    @State private var livePartialTranscript: String = ""
    @State private var pendingUserTranscript: String?
    @State private var isStrictOnDeviceSpeech: Bool = true
    @State private var sessionTurns: [LiveVoiceSessionTurn] = []
    @State private var errorMessage: String?
    @State private var continuousHandsFree: Bool = true
    @State private var ignoreCurrentListeningUpdates: Bool = false
    @State private var didInvokeClose: Bool = false
    @State private var activeTurnTask: Task<Void, Never>?
    @State private var autoResumeMicTask: Task<Void, Never>?
    @State private var speakingSettleTask: Task<Void, Never>?

    public init(
        isDeviceOnly: Bool = false,
        isVaultUnlocked: Bool = false,
        isProtectedLocalAiEnabled: Bool = false,
        isBuiltInAiAvailable: Bool = false,
        speechController: OfflineSpeechController,
        isTtsSpeaking: Bool = false,
        onSendVoiceTurn: @escaping (_ transcript: String, _ forceLocalOnly: Bool) async -> String,
        onSpeakReply: @escaping (_ replyMarkdown: String) -> Void = { _ in },
        onStopSpeaking: @escaping () -> Void = {},
        onClose: @escaping () -> Void = {}
    ) {
        self.isDeviceOnly = isDeviceOnly
        self.isVaultUnlocked = isVaultUnlocked
        self.isProtectedLocalAiEnabled = isProtectedLocalAiEnabled
        self.isBuiltInAiAvailable = isBuiltInAiAvailable
        self.speechController = speechController
        self.isTtsSpeaking = isTtsSpeaking
        self.onSendVoiceTurn = onSendVoiceTurn
        self.onSpeakReply = onSpeakReply
        self.onStopSpeaking = onStopSpeaking
        self.onClose = onClose

        let lockedToLocal = isDeviceOnly || isVaultUnlocked || isProtectedLocalAiEnabled
        let initialRoute: LiveVoiceRoute = (lockedToLocal || isBuiltInAiAvailable) ? .localPrivate : .geminiCloud
        _selectedRoute = State(initialValue: initialRoute)
        _phase = State(initialValue: isTtsSpeaking ? .speaking : .idle)
    }

    // MARK: - Derived Privacy & Routing State

    /// Locks Live Voice to 100% on-device execution whenever Device-Only Shield, unlocked Vault,
    /// or Protected Local AI is active.
    private var isLockedToLocalPrivate: Bool {
        isDeviceOnly || isVaultUnlocked || isProtectedLocalAiEnabled
    }

    private var effectiveRoute: LiveVoiceRoute {
        isLockedToLocalPrivate ? .localPrivate : selectedRoute
    }

    private var forceLocalExecution: Bool {
        effectiveRoute == .localPrivate
    }

    private var trimmedPartialTranscript: String {
        livePartialTranscript.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var canSendUtteranceNow: Bool {
        phase != .thinking && !trimmedPartialTranscript.isEmpty
    }

    private var canStopSpeaking: Bool {
        phase == .speaking || isTtsSpeaking
    }

    private var privacyLockReasonSummary: String {
        var reasons: [String] = []
        if isDeviceOnly {
            reasons.append("Device-Only Shield")
        }
        if isVaultUnlocked {
            reasons.append("Unlocked Vault")
        }
        if isProtectedLocalAiEnabled {
            reasons.append("Protected Docs Local AI")
        }
        if reasons.isEmpty {
            return "On-Device Speech & Local Inference"
        }
        return reasons.joined(separator: " · ")
    }

    private var routeEngineSubtitle: String {
        if forceLocalExecution {
            return isBuiltInAiAvailable
                ? "On-Device Speech + Apple Foundation Model (0 B Egress)"
                : "On-Device Speech + Local Knowledge Retrieval (0 B Egress)"
        }
        return "Streaming Speech + Gemini Live Cloud Synthesis"
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        NavigationStack {
            VStack(spacing: 14) {
                topModeAndPrivacyHeader(trust: trust)
                    .padding(.horizontal, 16)
                    .padding(.top, 8)

                centralVoiceOrbSection(trust: trust)
                    .padding(.horizontal, 16)

                liveTranscriptFeed(trust: trust)

                bottomControlsFooter(trust: trust)
            }
            .background(trust.canvasBackground.ignoresSafeArea())
            .navigationTitle("Live Voice")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Toggle(isOn: $continuousHandsFree) {
                        Label("Auto-Listen", systemImage: "repeat")
                            .font(.caption.weight(.semibold))
                    }
                    .toggleStyle(.button)
                    .tint(forceLocalExecution ? trust.safetyGreen : trust.cloudBlue)
                    .accessibilityLabel("Toggle hands-free auto-listen after spoken reply")
                }

                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") {
                        endVoiceSession()
                    }
                }
            }
        }
        .onChange(of: isDeviceOnly) { _, _ in
            enforcePrivacyLockIfNeeded()
        }
        .onChange(of: isVaultUnlocked) { _, _ in
            enforcePrivacyLockIfNeeded()
        }
        .onChange(of: isProtectedLocalAiEnabled) { _, _ in
            enforcePrivacyLockIfNeeded()
        }
        .onChange(of: isTtsSpeaking) { wasSpeaking, nowSpeaking in
            handleTtsSpeakingChange(wasSpeaking: wasSpeaking, nowSpeaking: nowSpeaking)
        }
        .onDisappear {
            tearDownAudioAndTasks()
        }
    }

    // MARK: - Top Mode Pill & Privacy Lock Header

    @ViewBuilder
    private func topModeAndPrivacyHeader(trust: TrustColors) -> some View {
        VStack(spacing: 10) {
            // Mode pill: Local Private Voice vs Gemini Cloud Voice
            HStack(spacing: 6) {
                ForEach(LiveVoiceRoute.allCases) { route in
                    let isSelected = (effectiveRoute == route)
                    let isCloudBlocked = (route == .geminiCloud && isLockedToLocalPrivate)
                    let tone: TrustBadgeTone = (route == .localPrivate) ? .safetyGreen : .cloudBlue
                    let style = trust.style(for: tone)

                    Button {
                        guard !isCloudBlocked else { return }
                        switchRoute(to: route)
                    } label: {
                        HStack(spacing: 6) {
                            Image(systemName: isCloudBlocked ? "lock.fill" : route.systemImage)
                                .font(.caption.weight(.semibold))
                            Text(route.title)
                                .font(.caption.weight(.semibold))
                                .lineLimit(1)
                                .minimumScaleFactor(0.82)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 9)
                        .padding(.horizontal, 10)
                        .foregroundStyle(
                            isSelected
                                ? Color.white
                                : (isCloudBlocked ? trust.secondaryInk.opacity(0.6) : trust.primaryInk)
                        )
                        .background(
                            Capsule(style: .continuous)
                                .fill(isSelected ? style.foreground : Color.clear)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(isCloudBlocked)
                    .accessibilityLabel(
                        isCloudBlocked
                            ? "\(route.title) locked while privacy protection is active"
                            : route.title
                    )
                }
            }
            .padding(4)
            .background(
                Capsule(style: .continuous)
                    .fill(trust.surfaceElevated)
            )
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(
                        forceLocalExecution ? trust.safetyGreenBorder : trust.cloudBlueBorder,
                        lineWidth: 1
                    )
            )

            // Green privacy badge whenever Device-Only, Unlocked Vault, or Protected Local AI is active
            if isLockedToLocalPrivate {
                VStack(spacing: 4) {
                    HStack(spacing: 6) {
                        Image(systemName: "checkmark.shield.fill")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(trust.safetyGreen)
                        Text("Protected / Local-Only Active — 0 Bytes Cloud Egress")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(trust.safetyGreen)
                            .multilineTextAlignment(.center)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 7)
                    .frame(maxWidth: .infinity)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(trust.safetyGreenContainer)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(trust.safetyGreenBorder, lineWidth: 1)
                    )
                    .accessibilityIdentifier("liveVoiceProtectedLocalBadge")

                    Text("Locked via \(privacyLockReasonSummary) — protected docs remain 100% queryable by voice on-device.")
                        .font(.caption2)
                        .foregroundStyle(trust.secondaryInk)
                        .multilineTextAlignment(.center)
                }
            } else {
                Text(routeEngineSubtitle)
                    .font(.caption2)
                    .foregroundStyle(trust.secondaryInk)
                    .multilineTextAlignment(.center)
            }

            if let errorMessage {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.caption)
                        .foregroundStyle(trust.vaultAmber)
                    Text(errorMessage)
                        .font(.caption)
                        .foregroundStyle(trust.primaryInk)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    Button {
                        self.errorMessage = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.caption)
                            .foregroundStyle(trust.secondaryInk)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Dismiss voice notice")
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.vaultAmberContainer)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(trust.vaultAmberBorder, lineWidth: 1)
                )
            }
        }
    }

    // MARK: - Animated Central Voice Orb

    @ViewBuilder
    private func centralVoiceOrbSection(trust: TrustColors) -> some View {
        let accentColor = forceLocalExecution ? trust.safetyGreen : trust.cloudBlue
        let containerColor = forceLocalExecution ? trust.safetyGreenContainer : trust.cloudBlueContainer
        let borderColor = forceLocalExecution ? trust.safetyGreenBorder : trust.cloudBlueBorder

        VStack(spacing: 10) {
            Button {
                Task { @MainActor in
                    await handleCentralOrbTap()
                }
            } label: {
                PhaseAnimator([false, true]) { pulseExpanded in
                    ZStack {
                        // Outer aura ring
                        Circle()
                            .fill(accentColor.opacity(outerAuraOpacity(expanded: pulseExpanded)))
                            .frame(width: 148, height: 148)
                            .scaleEffect(outerAuraScale(expanded: pulseExpanded))

                        // Middle harmonic ring
                        Circle()
                            .strokeBorder(
                                borderColor.opacity(phase == .idle ? 0.55 : 0.9),
                                lineWidth: phase == .thinking ? 2.5 : 1.5
                            )
                            .background(Circle().fill(containerColor.opacity(0.75)))
                            .frame(width: 116, height: 116)
                            .scaleEffect(middleRingScale(expanded: pulseExpanded))

                        // Core orb
                        Circle()
                            .fill(
                                LinearGradient(
                                    colors: [
                                        accentColor,
                                        accentColor.opacity(trust.isDark ? 0.78 : 0.88)
                                    ],
                                    startPoint: .topLeading,
                                    endPoint: .bottomTrailing
                                )
                            )
                            .frame(width: 86, height: 86)
                            .shadow(
                                color: accentColor.opacity(phase == .idle ? 0.22 : 0.45),
                                radius: pulseExpanded ? 16 : 8,
                                x: 0,
                                y: 4
                            )

                        if phase == .thinking {
                            ProgressView()
                                .tint(.white)
                                .scaleEffect(1.25)
                        } else {
                            Image(systemName: phase.orbSystemImage)
                                .font(.system(size: 30, weight: .bold))
                                .foregroundStyle(Color.white)
                                .scaleEffect(phase == .idle ? 1.0 : (pulseExpanded ? 1.08 : 0.95))
                        }
                    }
                    .frame(height: 156)
                } animation: { _ in
                    orbAnimation(for: phase)
                }
            }
            .buttonStyle(.plain)
            .disabled(phase == .thinking)
            .accessibilityLabel("Voice orb — \(phase.statusLabel)")
            .accessibilityIdentifier("liveVoiceCentralOrb")

            Text(phase.statusLabel)
                .font(.headline.weight(.bold))
                .foregroundStyle(trust.primaryInk)
                .accessibilityIdentifier("liveVoicePhaseLabel")

            HStack(spacing: 6) {
                TrustBadgePill(
                    label: forceLocalExecution ? "Local Private Voice" : "Gemini Cloud Voice",
                    systemImage: forceLocalExecution ? "checkmark.shield.fill" : "cloud.fill",
                    tone: forceLocalExecution ? .safetyGreen : .cloudBlue
                )

                if phase == .listening {
                    TrustBadgePill(
                        label: isStrictOnDeviceSpeech ? "On-Device Mic" : "Live Mic",
                        systemImage: "waveform",
                        tone: isStrictOnDeviceSpeech ? .safetyGreen : .cloudBlue
                    )
                }
            }
        }
    }

    private func orbAnimation(for currentPhase: LiveVoicePhase) -> Animation {
        switch currentPhase {
        case .idle:
            return .easeInOut(duration: 2.0)
        case .listening:
            return .easeInOut(duration: 0.75)
        case .thinking:
            return .easeInOut(duration: 0.55)
        case .speaking:
            return .easeInOut(duration: 0.85)
        }
    }

    private func outerAuraScale(expanded: Bool) -> CGFloat {
        switch phase {
        case .idle:
            return expanded ? 1.03 : 0.97
        case .listening:
            return expanded ? 1.16 : 0.94
        case .thinking:
            return expanded ? 1.09 : 0.96
        case .speaking:
            return expanded ? 1.14 : 0.95
        }
    }

    private func middleRingScale(expanded: Bool) -> CGFloat {
        switch phase {
        case .idle:
            return 1.0
        case .listening:
            return expanded ? 1.08 : 0.96
        case .thinking:
            return expanded ? 1.05 : 0.95
        case .speaking:
            return expanded ? 1.07 : 0.97
        }
    }

    private func outerAuraOpacity(expanded: Bool) -> Double {
        switch phase {
        case .idle:
            return expanded ? 0.12 : 0.06
        case .listening, .speaking:
            return expanded ? 0.24 : 0.10
        case .thinking:
            return expanded ? 0.20 : 0.09
        }
    }

    // MARK: - Live Session Transcript Feed

    @ViewBuilder
    private func liveTranscriptFeed(trust: TrustColors) -> some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 12) {
                    if sessionTurns.isEmpty && trimmedPartialTranscript.isEmpty && pendingUserTranscript == nil {
                        emptySessionCard(trust: trust)
                    }

                    ForEach(sessionTurns) { turn in
                        completedTurnCard(turn, trust: trust)
                            .id(turn.id)
                    }

                    if phase == .listening || !trimmedPartialTranscript.isEmpty {
                        liveListeningDraftCard(trust: trust)
                            .id("live-draft-card")
                    }

                    if let pendingUserTranscript, phase == .thinking {
                        thinkingTurnCard(userText: pendingUserTranscript, trust: trust)
                            .id("live-thinking-card")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 6)
            }
            .onChange(of: sessionTurns.count) { _, _ in
                if let latestId = sessionTurns.last?.id {
                    withAnimation(.easeOut(duration: 0.2)) {
                        proxy.scrollTo(latestId, anchor: .bottom)
                    }
                }
            }
            .onChange(of: livePartialTranscript) { _, _ in
                if !trimmedPartialTranscript.isEmpty {
                    proxy.scrollTo("live-draft-card", anchor: .bottom)
                }
            }
        }
    }

    @ViewBuilder
    private func emptySessionCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: forceLocalExecution ? "lock.shield.fill" : "waveform.and.mic")
                    .foregroundStyle(forceLocalExecution ? trust.safetyGreen : trust.cloudBlue)
                Text(forceLocalExecution ? "Private Hands-Free Conversation" : "Gemini Live Voice Session")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.primaryInk)
            }
            Text(
                forceLocalExecution
                    ? "Tap Start Mic or the voice orb to ask about your notes, spreadsheets, or protected Vault documents with zero cloud egress."
                    : "Tap Start Mic or the voice orb to speak naturally and hear spoken replies. Switch to Local Private Voice anytime for offline zero-egress queries."
            )
            .font(.caption)
            .foregroundStyle(trust.secondaryInk)
            .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .vaultSurfaceCard(
            cornerRadius: 14,
            padding: 14,
            accentTone: forceLocalExecution ? .safetyGreen : .cloudBlue
        )
    }

    @ViewBuilder
    private func liveListeningDraftCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("Hearing You…", systemImage: "waveform")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(forceLocalExecution ? trust.safetyGreen : trust.cloudBlue)
                Spacer()
                if canSendUtteranceNow {
                    Button {
                        sendCurrentUtterance()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.up.circle.fill")
                            Text("Send Utterance")
                        }
                        .font(.caption.weight(.bold))
                        .foregroundStyle(Color.white)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(
                            Capsule(style: .continuous)
                                .fill(forceLocalExecution ? trust.safetyGreen : trust.cloudBlue)
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("liveVoiceSendUtteranceButton")
                }
            }

            Text(trimmedPartialTranscript.isEmpty ? "Speak your question…" : trimmedPartialTranscript)
                .font(.subheadline)
                .foregroundStyle(trimmedPartialTranscript.isEmpty ? trust.secondaryInk : trust.primaryInk)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .vaultSurfaceCard(
            cornerRadius: 14,
            padding: 12,
            accentTone: forceLocalExecution ? .safetyGreen : .cloudBlue
        )
    }

    @ViewBuilder
    private func thinkingTurnCard(userText: String, trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("You")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(trust.secondaryInk)
                Spacer()
                TrustBadgePill(
                    label: forceLocalExecution ? "Local Thinking…" : "Gemini Thinking…",
                    systemImage: "sparkles",
                    tone: forceLocalExecution ? .safetyGreen : .cloudBlue
                )
            }

            Text(userText)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(trust.primaryInk)
        }
        .vaultSurfaceCard(
            cornerRadius: 14,
            padding: 12,
            accentTone: forceLocalExecution ? .safetyGreen : .cloudBlue
        )
    }

    @ViewBuilder
    private func completedTurnCard(_ turn: LiveVoiceSessionTurn, trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            // User utterance row
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "person.wave.2.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(trust.secondaryInk)
                    .padding(.top, 2)
                Text(turn.user)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.primaryInk)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }

            Divider()
                .overlay(trust.outlineSubtle)

            // Assistant reply header + replay control
            HStack(spacing: 8) {
                TrustBadgePill(
                    label: turn.isLocalOnly ? "Local Private" : "Gemini Cloud",
                    systemImage: turn.isLocalOnly ? "checkmark.shield.fill" : "cloud.fill",
                    tone: turn.isLocalOnly ? .safetyGreen : .cloudBlue
                )

                Spacer()

                Button {
                    replayAssistantTurn(turn.assistant)
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "speaker.wave.2.fill")
                        Text("Speak")
                    }
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(turn.isLocalOnly ? trust.safetyGreen : trust.cloudBlue)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(
                        Capsule(style: .continuous)
                            .fill(trust.surfaceElevated)
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Replay spoken assistant reply")
            }

            SafeMarkdownView(
                markdown: turn.assistant,
                isDeviceOnly: turn.isLocalOnly
            )
        }
        .vaultSurfaceCard(
            cornerRadius: 16,
            padding: 14,
            accentTone: turn.isLocalOnly ? .safetyGreen : .cloudBlue
        )
    }

    // MARK: - Bottom Session Controls

    @ViewBuilder
    private func bottomControlsFooter(trust: TrustColors) -> some View {
        let primaryTint = forceLocalExecution ? trust.safetyGreen : trust.cloudBlue

        VStack(spacing: 10) {
            if canSendUtteranceNow {
                Button {
                    sendCurrentUtterance()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "paperplane.fill")
                        Text("Send Utterance")
                    }
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(primaryTint)
            }

            HStack(spacing: 10) {
                // Start / Pause Mic button
                Button {
                    Task { @MainActor in
                        await toggleMicListening()
                    }
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: phase == .listening ? "pause.circle.fill" : "mic.fill")
                        Text(phase == .listening ? "Pause Mic" : "Start Mic")
                            .lineLimit(1)
                            .minimumScaleFactor(0.85)
                    }
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 7)
                }
                .buttonStyle(.borderedProminent)
                .tint(phase == .listening ? trust.vaultAmber : primaryTint)
                .disabled(phase == .thinking)
                .accessibilityLabel(phase == .listening ? "Pause Mic" : "Start Mic")
                .accessibilityIdentifier("liveVoiceStartPauseMicButton")

                // Interrupt / Stop Speaking button
                Button {
                    interruptSpeaking()
                } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "speaker.slash.fill")
                        Text("Interrupt / Stop Speaking")
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                    }
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 7)
                }
                .buttonStyle(.bordered)
                .tint(trust.primaryInk)
                .disabled(!canStopSpeaking)
                .accessibilityLabel("Interrupt / Stop Speaking")
                .accessibilityIdentifier("liveVoiceStopSpeakingButton")
            }

            // End Voice Session button
            Button(role: .destructive) {
                endVoiceSession()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "phone.down.fill")
                    Text("End Voice Session")
                }
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 7)
            }
            .buttonStyle(.bordered)
            .tint(trust.dangerRed)
            .accessibilityLabel("End Voice Session")
            .accessibilityIdentifier("liveVoiceEndSessionButton")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(.ultraThinMaterial)
        .overlay(alignment: .top) {
            Divider().overlay(trust.outlineSubtle)
        }
    }

    // MARK: - Conversational State Machine Actions

    @MainActor
    private func switchRoute(to route: LiveVoiceRoute) {
        guard !isLockedToLocalPrivate else {
            selectedRoute = .localPrivate
            return
        }
        guard selectedRoute != route else { return }
        selectedRoute = route
        if phase == .listening {
            Task { @MainActor in
                await startMicListening()
            }
        }
    }

    @MainActor
    private func enforcePrivacyLockIfNeeded() {
        guard isLockedToLocalPrivate else { return }
        selectedRoute = .localPrivate
        // If currently listening with non-strict recognition, restart strictly on-device
        if phase == .listening && !speechController.isUsingOnDeviceRecognition {
            Task { @MainActor in
                await startMicListening()
            }
        }
    }

    @MainActor
    private func handleCentralOrbTap() async {
        switch phase {
        case .idle:
            await startMicListening()
        case .listening:
            if !trimmedPartialTranscript.isEmpty {
                sendCurrentUtterance()
            } else {
                pauseMicListening()
            }
        case .speaking:
            interruptSpeaking()
            await startMicListening()
        case .thinking:
            break
        }
    }

    @MainActor
    private func toggleMicListening() async {
        if phase == .listening {
            pauseMicListening()
        } else {
            await startMicListening()
        }
    }

    @MainActor
    private func startMicListening() async {
        autoResumeMicTask?.cancel()
        speakingSettleTask?.cancel()

        if phase == .speaking || isTtsSpeaking {
            onStopSpeaking()
        }

        errorMessage = nil
        livePartialTranscript = ""
        ignoreCurrentListeningUpdates = false
        let strictLocal = forceLocalExecution
        isStrictOnDeviceSpeech = strictLocal || speechController.supportsOnDeviceRecognition()
        phase = .listening

        await speechController.startListening(isDeviceOnly: strictLocal) { update in
            guard !ignoreCurrentListeningUpdates else { return }
            isStrictOnDeviceSpeech = update.isStrictOnDevice

            if let err = update.errorMessage, !err.isEmpty {
                errorMessage = err
                if phase == .listening {
                    phase = .idle
                }
                return
            }

            if !update.transcript.isEmpty {
                livePartialTranscript = update.transcript
            }

            if update.isFinal {
                let candidate = (update.transcript.isEmpty ? livePartialTranscript : update.transcript)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                if !candidate.isEmpty && phase == .listening {
                    submitVoiceUtterance(candidate)
                } else if phase == .listening {
                    phase = .idle
                }
            } else if update.status == .cancelled && phase == .listening {
                phase = .idle
            }
        }
    }

    @MainActor
    private func pauseMicListening() {
        autoResumeMicTask?.cancel()
        ignoreCurrentListeningUpdates = true
        phase = .idle
        speechController.stopListening()
    }

    @MainActor
    private func sendCurrentUtterance() {
        let candidate = trimmedPartialTranscript
        guard !candidate.isEmpty, phase != .thinking else { return }
        submitVoiceUtterance(candidate)
    }

    @MainActor
    private func submitVoiceUtterance(_ utterance: String) {
        let cleaned = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleaned.isEmpty, phase != .thinking else { return }

        autoResumeMicTask?.cancel()
        speakingSettleTask?.cancel()
        ignoreCurrentListeningUpdates = true
        speechController.stopListening()

        let forceLocal = forceLocalExecution
        livePartialTranscript = ""
        pendingUserTranscript = cleaned
        errorMessage = nil
        phase = .thinking

        activeTurnTask?.cancel()
        activeTurnTask = Task { @MainActor in
            let rawReply = await onSendVoiceTurn(cleaned, forceLocal)
            guard !Task.isCancelled else { return }

            let trimmedReply = rawReply.trimmingCharacters(in: .whitespacesAndNewlines)
            let resolvedReply = trimmedReply.isEmpty ? "No response generated." : trimmedReply

            sessionTurns.append(
                LiveVoiceSessionTurn(
                    user: cleaned,
                    assistant: resolvedReply,
                    isLocalOnly: forceLocal
                )
            )
            pendingUserTranscript = nil
            phase = .speaking
            onSpeakReply(resolvedReply)

            // If the host caller does not drive `isTtsSpeaking` to true (e.g. muted TTS or test stub),
            // settle cleanly out of `.speaking` after a brief visual beat.
            speakingSettleTask?.cancel()
            speakingSettleTask = Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(1_400))
                guard !Task.isCancelled else { return }
                if phase == .speaking && !isTtsSpeaking {
                    finishSpeakingPhase(allowAutoListen: false)
                }
            }
        }
    }

    @MainActor
    private func replayAssistantTurn(_ markdown: String) {
        autoResumeMicTask?.cancel()
        speakingSettleTask?.cancel()
        if phase == .listening {
            ignoreCurrentListeningUpdates = true
            speechController.stopListening()
        }
        phase = .speaking
        onSpeakReply(markdown)
    }

    @MainActor
    private func interruptSpeaking() {
        autoResumeMicTask?.cancel()
        speakingSettleTask?.cancel()
        onStopSpeaking()
        if phase == .speaking {
            phase = .idle
        }
    }

    @MainActor
    private func handleTtsSpeakingChange(wasSpeaking: Bool, nowSpeaking: Bool) {
        if nowSpeaking {
            speakingSettleTask?.cancel()
            if phase == .idle {
                phase = .speaking
            }
        } else if wasSpeaking && !nowSpeaking && phase == .speaking {
            finishSpeakingPhase(allowAutoListen: continuousHandsFree)
        }
    }

    @MainActor
    private func finishSpeakingPhase(allowAutoListen: Bool) {
        speakingSettleTask?.cancel()
        phase = .idle
        guard allowAutoListen, !didInvokeClose else { return }

        autoResumeMicTask?.cancel()
        autoResumeMicTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(320))
            guard !Task.isCancelled, !didInvokeClose, phase == .idle, !isTtsSpeaking else { return }
            await startMicListening()
        }
    }

    @MainActor
    private func tearDownAudioAndTasks() {
        ignoreCurrentListeningUpdates = true
        activeTurnTask?.cancel()
        activeTurnTask = nil
        autoResumeMicTask?.cancel()
        autoResumeMicTask = nil
        speakingSettleTask?.cancel()
        speakingSettleTask = nil
        speechController.stopListening()
        onStopSpeaking()
        if phase != .idle {
            phase = .idle
        }
    }

    @MainActor
    private func endVoiceSession() {
        tearDownAudioAndTasks()
        if !didInvokeClose {
            didInvokeClose = true
            onClose()
        }
        dismiss()
    }
}
