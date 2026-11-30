import Foundation
import Observation
import SwiftUI
import UIKit
import VaultLensAI
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy
import VaultLensStorage
import VaultLensSync
import VaultLensTools

/// Adaptive layout posture resolved from `@Environment(\.horizontalSizeClass)`.
public enum AdaptiveShellLayoutMode: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case compactTabBar = "COMPACT_TAB_BAR"
    case regularSplitView = "REGULAR_SPLIT_VIEW"
}

/// Root adaptive workspace shell for VaultLens on iOS & iPadOS:
/// - **Compact (`iPhone` / compact split-view)**: 5-tab `TabView` (`Chat`, `Knowledge`, `Vault`, `Sync`, `Settings`)
///   with sheet presentations for `FirstTimeSetupWizardSheet`, `ArtifactWorkspace`, `MarkdownNoteEditorScreen`,
///   `SanitizeConsentSheet`, `ExecutionInspectorSheet`, and `SourceViewerSheet`.
/// - **Regular (`iPad` landscape / regular split-view)**: `NavigationSplitView` sidebar (including Google Sign-In /
///   Profile row) + detail workspace + optional trailing `ArtifactWorkspace` `.inspector` column.
public struct VaultLensAdaptiveShell: View {
    @Environment(\.horizontalSizeClass) private var environmentHorizontalSizeClass
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme

    @Bindable public var viewModel: VaultLensWorkspaceViewModel
    public let horizontalSizeClassOverride: UserInterfaceSizeClass?

    @State private var splitViewVisibility: NavigationSplitViewVisibility = .all

    public init(
        viewModel: VaultLensWorkspaceViewModel,
        horizontalSizeClassOverride: UserInterfaceSizeClass? = nil
    ) {
        self.viewModel = viewModel
        self.horizontalSizeClassOverride = horizontalSizeClassOverride
    }

    public init(
        container: VaultLensAppContainer,
        horizontalSizeClassOverride: UserInterfaceSizeClass? = nil
    ) {
        self.init(
            viewModel: VaultLensWorkspaceViewModel(container: container),
            horizontalSizeClassOverride: horizontalSizeClassOverride
        )
    }

    public static func resolveLayoutMode(
        for horizontalSizeClass: UserInterfaceSizeClass?
    ) -> AdaptiveShellLayoutMode {
        horizontalSizeClass == .regular ? .regularSplitView : .compactTabBar
    }

    private var layoutMode: AdaptiveShellLayoutMode {
        Self.resolveLayoutMode(for: horizontalSizeClassOverride ?? environmentHorizontalSizeClass)
    }

    private var inspectorArtifacts: [BoundRichArtifact] {
        if !viewModel.activeWorkspaceArtifacts.isEmpty {
            return viewModel.activeWorkspaceArtifacts
        }
        return viewModel.messages.last(where: { !$0.isUser && !$0.richArtifacts.isEmpty })?.richArtifacts ?? []
    }

    private var inspectorObservedSource: ObservedInferenceSource {
        if !viewModel.activeWorkspaceArtifacts.isEmpty {
            return viewModel.activeWorkspaceObservedSource
        }
        return viewModel.messages.last(where: { !$0.isUser && !$0.richArtifacts.isEmpty })?.observedSource ?? .onDevice
    }

    private var sidebarProfileInitial: String {
        let source = viewModel.syncScopeState.displayName
            ?? viewModel.syncScopeState.email
            ?? "G"
        return source.trimmingCharacters(in: .whitespacesAndNewlines).first.map { String($0).uppercased() } ?? "G"
    }

    private var sidebarProfilePrimaryLabel: String {
        if let name = viewModel.syncScopeState.displayName?.trimmingCharacters(in: .whitespacesAndNewlines),
           !name.isEmpty {
            return name
        }
        if let email = viewModel.syncScopeState.email?.trimmingCharacters(in: .whitespacesAndNewlines),
           !email.isEmpty {
            return email
        }
        return "Google Account"
    }

    public var body: some View {
        VaultLensTheme(preference: viewModel.themePreference) {
            Group {
                switch layoutMode {
                case .compactTabBar:
                    compactTabShell
                case .regularSplitView:
                    regularSplitShell
                }
            }
            .sheet(
                isPresented: $viewModel.isSetupWizardPresented,
                onDismiss: {
                    viewModel.completeOrSkipSetupWizard()
                }
            ) {
                FirstTimeSetupWizardSheet(
                    isDeviceOnly: viewModel.isDeviceOnly,
                    emergencyLocalOnly: viewModel.emergencyLocalOnly,
                    onDeviceAiStatus: viewModel.onDeviceAiStatus,
                    routingSnapshot: viewModel.routingSnapshot,
                    selectedCloudModelId: viewModel.selectedCloudModelId,
                    isGoogleSignedIn: viewModel.syncScopeState.isSignedIn,
                    googleAccountLabel: viewModel.syncScopeState.accountLabel,
                    isSyncOptIn: viewModel.syncScopeState.normalSyncOptIn,
                    isVaultSetupComplete: viewModel.isVaultSetupComplete,
                    biometryKind: viewModel.biometryKind,
                    isBiometricUnlockAvailable: viewModel.isBiometricUnlockAvailable,
                    themePreference: viewModel.themePreference,
                    statusMessage: viewModel.settingsStatusMessage ?? viewModel.syncStatusMessage,
                    onToggleDeviceOnly: { enabled in
                        viewModel.setDeviceOnly(enabled)
                    },
                    onSelectCloudModel: { modelId in
                        viewModel.selectedCloudModelId = modelId
                    },
                    onSignInWithGoogle: {
                        let presenter = SyncHubScreen.activeRootViewController()
                        Task { @MainActor in
                            await viewModel.signInWithGoogleFromTopBar(presentingViewController: presenter)
                        }
                    },
                    onSignOutGoogle: {
                        viewModel.signOutOfSync()
                    },
                    onToggleSyncOptIn: { enabled in
                        viewModel.setNormalSyncOptIn(enabled)
                    },
                    onSetupVault: { passphrase, enrollBiometrics in
                        try viewModel.setupAndUnlockVault(
                            passphrase: passphrase,
                            enrollBiometrics: enrollBiometrics
                        )
                    },
                    onSelectTheme: { preference in
                        viewModel.setThemePreference(preference)
                    },
                    onSkipOrFinish: {
                        viewModel.completeOrSkipSetupWizard()
                    }
                )
            }
            .sheet(item: $viewModel.activeNoteDraft) { draft in
                MarkdownNoteEditorScreen(
                    draft: draft,
                    isDeviceOnly: viewModel.isDeviceOnly,
                    onSave: { updatedDraft in
                        viewModel.saveNoteDraft(updatedDraft)
                    },
                    onCancel: {
                        viewModel.activeNoteDraft = nil
                    }
                )
            }
            .sheet(item: $viewModel.pendingRedactionApproval) { consent in
                SanitizeConsentSheet(
                    originalPrompt: consent.originalPrompt,
                    redactionResult: consent.redactionResult,
                    targetModelName: consent.targetModelName,
                    isProtectedSourceRedaction: consent.isProtectedSourceRedaction,
                    protectedSourceLabel: consent.protectedSourceLabel,
                    onSendRedacted: { approvedPrompt in
                        viewModel.approvePendingRedaction(approvedPrompt)
                    },
                    onKeepLocalOnly: {
                        viewModel.keepPendingRedactionLocalOnly()
                    }
                )
            }
            .sheet(isPresented: $viewModel.showExecutionInspector) {
                ExecutionInspectorSheet(
                    traces: viewModel.executionTraces,
                    highlightedTraceId: viewModel.executionTraces.first?.traceId,
                    onClose: {
                        viewModel.showExecutionInspector = false
                    }
                )
            }
            .sheet(item: $viewModel.selectedSourceRecord) { record in
                SourceViewerSheet(
                    record: record,
                    isDeviceOnly: viewModel.isDeviceOnly,
                    isVaultUnlocked: viewModel.isVaultUnlocked,
                    parsedDataset: resolveDataset(for: record),
                    onEditNote: record.kind == .note ? { rec in
                        viewModel.selectedSourceRecord = nil
                        viewModel.openNoteEditor(for: rec)
                    } : nil,
                    onAnalyzeCsv: record.kind == .dataset ? { rec in
                        viewModel.selectedSourceRecord = nil
                        viewModel.analyzeCsvRecord(rec)
                    } : nil,
                    onAskAi: { rec in
                        viewModel.askAiAboutRecord(rec)
                    },
                    onMoveToVault: { rec in
                        viewModel.selectedSourceRecord = nil
                        viewModel.moveRecordToVault(rec.id)
                    },
                    onDelete: { rec in
                        viewModel.deleteNormalRecord(rec.id)
                    },
                    onClose: {
                        viewModel.selectedSourceRecord = nil
                    }
                )
            }
            .sheet(isPresented: $viewModel.showProtectedLocalAiSheet) {
                ProtectedLocalAiAccessSheet(
                    isVaultSetupComplete: viewModel.isVaultSetupComplete,
                    onUnlockAndEnable: { passphrase, duration, createVaultIfNeeded in
                        try viewModel.enableProtectedLocalAiAccess(
                            passphrase: passphrase,
                            duration: duration,
                            createVaultIfNeeded: createVaultIfNeeded
                        )
                    },
                    onCancel: {
                        viewModel.showProtectedLocalAiSheet = false
                    }
                )
            }
            .sheet(isPresented: $viewModel.showLiveVoiceSheet) {
                LiveVoiceSheet(
                    isDeviceOnly: viewModel.isDeviceOnly,
                    isVaultUnlocked: viewModel.isVaultUnlocked,
                    isProtectedLocalAiEnabled: viewModel.isProtectedLocalAiEnabled,
                    isBuiltInAiAvailable: viewModel.onDeviceAiStatus.isFoundationModelAvailable,
                    speechController: viewModel.speechController,
                    isTtsSpeaking: viewModel.localTtsController.isSpeaking,
                    onSendVoiceTurn: { transcript, forceLocalOnly in
                        await viewModel.sendLiveVoiceTurn(
                            transcript: transcript,
                            forceLocalOnly: forceLocalOnly
                        )
                    },
                    onSpeakReply: { replyMarkdown in
                        viewModel.localTtsController.speak(
                            turnId: "live-voice-\(UUID().uuidString.lowercased())",
                            markdown: replyMarkdown
                        )
                    },
                    onStopSpeaking: {
                        viewModel.localTtsController.stop()
                    },
                    onClose: {
                        viewModel.localTtsController.stop()
                        viewModel.showLiveVoiceSheet = false
                    }
                )
            }
            .task(id: viewModel.isVaultUnlocked) {
                guard viewModel.isVaultUnlocked else { return }
                while !Task.isCancelled && viewModel.isVaultUnlocked {
                    try? await Task.sleep(for: .seconds(5))
                    if Task.isCancelled { break }
                    viewModel.checkVaultIdleAutoLockIfNeeded()
                }
            }
            .onChange(of: viewModel.selectedTab) { _, _ in
                viewModel.vaultAutoLockController.recordActivity()
            }
            .onChange(of: scenePhase) { _, newPhase in
                if newPhase != .active {
                    viewModel.lockVaultImmediatelyOnBackground()
                } else {
                    viewModel.vaultAutoLockController.recordActivity()
                    viewModel.checkVaultIdleAutoLockIfNeeded()
                }
            }
            .onOpenURL { url in
                _ = viewModel.handleOpenUrl(url)
            }
        }
    }

    // MARK: - Compact TabView Shell (iPhone)

    private var compactTabShell: some View {
        TabView(selection: $viewModel.selectedTab) {
            NavigationStack {
                chatDestinationView
                    .toolbar(.hidden, for: .navigationBar)
            }
            .tabItem {
                Label(VaultLensTab.chat.title, systemImage: VaultLensTab.chat.systemImage)
            }
            .tag(VaultLensTab.chat)

            NavigationStack {
                knowledgeDestinationView
                    .toolbar(.hidden, for: .navigationBar)
            }
            .tabItem {
                Label(VaultLensTab.knowledge.title, systemImage: VaultLensTab.knowledge.systemImage)
            }
            .tag(VaultLensTab.knowledge)

            NavigationStack {
                vaultDestinationView
                    .toolbar(.hidden, for: .navigationBar)
            }
            .tabItem {
                Label(
                    VaultLensTab.vault.title,
                    systemImage: viewModel.isVaultUnlocked ? "lock.open.fill" : VaultLensTab.vault.systemImage
                )
            }
            .badge(viewModel.isVaultUnlocked ? Text("Open") : nil)
            .tag(VaultLensTab.vault)

            NavigationStack {
                syncDestinationView
                    .navigationBarTitleDisplayMode(.inline)
            }
            .tabItem {
                Label(VaultLensTab.sync.title, systemImage: VaultLensTab.sync.systemImage)
            }
            .badge(viewModel.syncConflicts.count)
            .tag(VaultLensTab.sync)

            NavigationStack {
                settingsDestinationView
                    .navigationBarTitleDisplayMode(.inline)
            }
            .tabItem {
                Label(VaultLensTab.settings.title, systemImage: VaultLensTab.settings.systemImage)
            }
            .tag(VaultLensTab.settings)
        }
        .sheet(isPresented: $viewModel.isArtifactWorkspacePresented) {
            artifactWorkspaceView
        }
    }

    // MARK: - Regular NavigationSplitView Shell (iPad Landscape / Split-View)

    private var regularSplitShell: some View {
        let trust = TrustColors.palette(
            for: viewModel.themePreference.preferredColorScheme ?? colorScheme
        )

        return NavigationSplitView(columnVisibility: $splitViewVisibility) {
            regularSidebar(trust: trust)
                .navigationTitle("VaultLens")
                .navigationSplitViewColumnWidth(min: 250, ideal: 280, max: 330)
        } detail: {
            NavigationStack {
                activeTabDestinationView
                    .toolbar {
                        ToolbarItemGroup(placement: .topBarTrailing) {
                            Button {
                                viewModel.showExecutionInspector = true
                            } label: {
                                Label("Sent Trace", systemImage: "eye.circle")
                            }

                            Button {
                                toggleRegularArtifactInspector()
                            } label: {
                                Label(
                                    viewModel.isArtifactWorkspacePresented ? "Hide Workspace" : "Artifacts",
                                    systemImage: "sidebar.right"
                                )
                            }
                            .disabled(inspectorArtifacts.isEmpty && !viewModel.isArtifactWorkspacePresented)
                        }
                    }
            }
            .inspector(isPresented: $viewModel.isArtifactWorkspacePresented) {
                artifactWorkspaceView
                    .inspectorColumnWidth(min: 340, ideal: 420, max: 560)
            }
        }
    }

    @ViewBuilder
    private func regularSidebar(trust: TrustColors) -> some View {
        List {
            Section {
                sidebarPostureCard(trust: trust)
                    .listRowInsets(EdgeInsets(top: 6, leading: 8, bottom: 4, trailing: 8))
                    .listRowBackground(Color.clear)

                sidebarGoogleAccountCard(trust: trust)
                    .listRowInsets(EdgeInsets(top: 4, leading: 8, bottom: 6, trailing: 8))
                    .listRowBackground(Color.clear)
            }

            Section("Workspace") {
                ForEach(VaultLensTab.allCases) { tab in
                    let isSelected = (viewModel.selectedTab == tab)
                    Button {
                        viewModel.selectedTab = tab
                    } label: {
                        HStack(spacing: 10) {
                            Image(
                                systemName: tab == .vault && viewModel.isVaultUnlocked
                                    ? "lock.open.fill"
                                    : tab.systemImage
                            )
                            .foregroundStyle(
                                tab == .vault && viewModel.isVaultUnlocked
                                    ? trust.vaultAmber
                                    : (isSelected ? trust.safetyGreen : trust.secondaryInk)
                            )
                            .frame(width: 22)

                            Text(tab.title)
                                .font(.subheadline.weight(isSelected ? .semibold : .regular))
                                .foregroundStyle(trust.primaryInk)

                            Spacer()

                            if tab == .vault && viewModel.isVaultUnlocked {
                                TrustBadgePill(
                                    label: "Open",
                                    systemImage: "lock.open.fill",
                                    tone: .vaultAmber
                                )
                            } else if tab == .sync && !viewModel.syncConflicts.isEmpty {
                                TrustBadgePill(
                                    label: "\(viewModel.syncConflicts.count)",
                                    systemImage: "exclamationmark.triangle.fill",
                                    tone: .danger
                                )
                            } else if tab == .knowledge && !viewModel.normalRecords.isEmpty {
                                Text("\(viewModel.normalRecords.count)")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(trust.secondaryInk)
                            }
                        }
                        .padding(.vertical, 4)
                        .padding(.horizontal, 8)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(isSelected ? trust.safetyGreenContainer : Color.clear)
                        )
                    }
                    .buttonStyle(.plain)
                }
            }

            Section("Chat Threads") {
                Button {
                    viewModel.selectedTab = .chat
                    _ = viewModel.createNewChat()
                } label: {
                    Label("New Chat", systemImage: "square.and.pencil")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.safetyGreen)
                }

                ForEach(viewModel.threads.prefix(8)) { thread in
                    let active = (viewModel.selectedTab == .chat && thread.chatId == viewModel.activeChatId)
                    Button {
                        viewModel.selectedTab = .chat
                        viewModel.selectChat(thread.chatId)
                    } label: {
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(thread.title)
                                    .font(.caption.weight(active ? .semibold : .regular))
                                    .foregroundStyle(trust.primaryInk)
                                    .lineLimit(1)
                                Text(thread.updatedAt)
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(trust.secondaryInk)
                                    .lineLimit(1)
                            }
                            Spacer()
                            if active {
                                Image(systemName: "checkmark.circle.fill")
                                    .font(.caption)
                                    .foregroundStyle(trust.safetyGreen)
                            }
                        }
                    }
                    .buttonStyle(.plain)
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button(role: .destructive) {
                            viewModel.deleteChat(thread.chatId)
                        } label: {
                            Label("Delete", systemImage: "trash")
                        }
                    }
                }
            }

            Section("Audit & Inspector") {
                Button {
                    viewModel.showExecutionInspector = true
                } label: {
                    Label("Sent Payload Inspector", systemImage: "eye.circle")
                        .font(.caption.weight(.semibold))
                }

                Button {
                    toggleRegularArtifactInspector()
                } label: {
                    Label(
                        viewModel.isArtifactWorkspacePresented
                            ? "Hide Artifact Workspace"
                            : "Open Artifact Workspace",
                        systemImage: "sidebar.right"
                    )
                    .font(.caption.weight(.semibold))
                }
                .disabled(inspectorArtifacts.isEmpty && !viewModel.isArtifactWorkspacePresented)
            }
        }
        .listStyle(.sidebar)
    }

    @ViewBuilder
    private func sidebarGoogleAccountCard(trust: TrustColors) -> some View {
        if viewModel.syncScopeState.isSignedIn {
            HStack(spacing: 8) {
                Button {
                    viewModel.selectedTab = .sync
                } label: {
                    HStack(spacing: 8) {
                        Text(sidebarProfileInitial)
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(Color.white)
                            .frame(width: 24, height: 24)
                            .background(
                                Circle()
                                    .fill(viewModel.isDeviceOnly ? trust.safetyGreen : trust.cloudBlue)
                            )

                        VStack(alignment: .leading, spacing: 1) {
                            Text(sidebarProfilePrimaryLabel)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(trust.primaryInk)
                                .lineLimit(1)

                            Text(
                                viewModel.syncScopeState.normalSyncOptIn
                                    ? "E2EE Sync Active"
                                    : (viewModel.syncScopeState.email ?? "Tap for Sync Hub")
                            )
                            .font(.caption2)
                            .foregroundStyle(trust.secondaryInk)
                            .lineLimit(1)
                        }

                        Spacer(minLength: 4)
                    }
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Google profile: \(sidebarProfilePrimaryLabel). Open Sync Hub.")

                Button(role: .destructive) {
                    viewModel.signOutOfSync()
                } label: {
                    Image(systemName: "rectangle.portrait.and.arrow.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trust.secondaryInk)
                        .padding(6)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Sign out of Google")
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(trust.surfaceCard)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(trust.outlineSubtle, lineWidth: 1)
            )
        } else {
            Button {
                let presenter = SyncHubScreen.activeRootViewController()
                Task { @MainActor in
                    await viewModel.signInWithGoogleFromTopBar(presentingViewController: presenter)
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "person.crop.circle.badge.plus")
                        .font(.caption.weight(.semibold))
                    Text("Sign in with Google")
                        .font(.caption.weight(.semibold))
                        .lineLimit(1)
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.bold))
                }
                .foregroundStyle(trust.cloudBlue)
                .padding(.horizontal, 10)
                .padding(.vertical, 9)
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
            .disabled(viewModel.emergencyLocalOnly)
            .accessibilityLabel("Sign in with Google")
        }
    }

    @ViewBuilder
    private func sidebarPostureCard(trust: TrustColors) -> some View {
        let shieldStyle = trust.style(for: viewModel.isDeviceOnly ? .safetyGreen : .cloudBlue)

        VStack(alignment: .leading, spacing: 8) {
            Button {
                viewModel.setDeviceOnly(!viewModel.isDeviceOnly)
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: viewModel.isDeviceOnly ? "checkmark.shield.fill" : "cloud.fill")
                    Text(viewModel.isDeviceOnly ? "Device Only Shield" : "Hybrid Cloud")
                        .font(.caption.weight(.bold))
                        .lineLimit(1)
                    Spacer()
                }
                .foregroundStyle(shieldStyle.foreground)
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(shieldStyle.background)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(shieldStyle.border, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)

            HStack(spacing: 6) {
                Text("Epoch \(viewModel.policyEpoch)")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(trust.secondaryInk)

                Spacer()

                if viewModel.isVaultUnlocked {
                    Button {
                        viewModel.lockVault()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "lock.fill")
                            Text("Lock Vault")
                        }
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(trust.vaultAmber)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(trust.surfaceCard)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(trust.outlineSubtle, lineWidth: 1)
        )
    }

    // MARK: - Tab Destinations & Shared Helpers

    @ViewBuilder
    private var activeTabDestinationView: some View {
        switch viewModel.selectedTab {
        case .chat:
            chatDestinationView
        case .knowledge:
            knowledgeDestinationView
        case .vault:
            vaultDestinationView
        case .sync:
            syncDestinationView
        case .settings:
            settingsDestinationView
        }
    }

    private var chatDestinationView: some View {
        HybridChatScreen(
            draftText: $viewModel.draftText,
            selectedModeId: $viewModel.selectedModeId,
            attachedImage: $viewModel.attachedImage,
            isDeviceOnly: viewModel.isDeviceOnly,
            isVaultUnlocked: viewModel.isVaultUnlocked,
            isGenerating: viewModel.isGenerating,
            threads: viewModel.threads,
            activeChatId: viewModel.activeChatId,
            messages: viewModel.messages,
            modeOptions: viewModel.composerModes,
            starterCards: ChatStarterCardItem.defaults,
            speechController: viewModel.speechController,
            pendingSanitizeConsent: nil,
            statusBannerMessage: viewModel.chatStatusBanner,
            onToggleDeviceOnly: { enabled in
                viewModel.setDeviceOnly(enabled)
            },
            onSelectThread: { chatId in
                viewModel.selectChat(chatId)
            },
            onNewChat: {
                _ = viewModel.createNewChat()
            },
            onDeleteThread: { chatId in
                viewModel.deleteChat(chatId)
            },
            onSend: {
                viewModel.sendMessage()
            },
            onStop: {
                viewModel.cancelStreamingTurn()
            },
            onApproveSanitizedSend: { approved in
                viewModel.approvePendingRedaction(approved)
            },
            onKeepSanitizedLocalOnly: {
                viewModel.keepPendingRedactionLocalOnly()
            },
            onIngestFileURL: { url in
                viewModel.ingestFile(url: url)
            },
            onIngestDocumentData: { data, fileName in
                _ = try? viewModel.ingestDocumentData(data, fileName: fileName)
            },
            onSelectLocalSource: { sourceId in
                viewModel.openSourceById(sourceId)
            },
            attachedDocument: $viewModel.attachedDocument,
            selectedCloudModelId: $viewModel.selectedCloudModelId,
            groundedSearchEnabled: $viewModel.groundedSearchEnabled,
            onDeviceAiStatus: viewModel.onDeviceAiStatus,
            cloudModelChoices: viewModel.cloudModelChoices,
            isGoogleSignedIn: viewModel.syncScopeState.isSignedIn,
            googleUserDisplayName: viewModel.syncScopeState.displayName,
            googleUserEmail: viewModel.syncScopeState.email,
            onGoogleSignIn: {
                let presenter = SyncHubScreen.activeRootViewController()
                Task { @MainActor in
                    await viewModel.signInWithGoogleFromTopBar(presentingViewController: presenter)
                }
            },
            onGoogleSignOut: {
                viewModel.signOutOfSync()
            },
            onOpenSyncHub: {
                viewModel.selectedTab = .sync
            },
            onAttachDocumentData: { data, fileName in
                viewModel.attachDocumentForChat(data: data, fileName: fileName)
            },
            localTtsController: viewModel.localTtsController,
            isVaultSetupComplete: viewModel.isVaultSetupComplete,
            isProtectedLocalAiEnabled: viewModel.isProtectedLocalAiEnabled,
            protectedLocalAiRemainingLabel: viewModel.protectedLocalAiRemainingLabel,
            showProtectedLocalAiSheet: $viewModel.showProtectedLocalAiSheet,
            showLiveVoiceSheet: $viewModel.showLiveVoiceSheet,
            hostManagesAuxiliarySheets: true,
            onEnableProtectedLocalAi: { passphrase, duration, createVaultIfNeeded in
                try viewModel.enableProtectedLocalAiAccess(
                    passphrase: passphrase,
                    duration: duration,
                    createVaultIfNeeded: createVaultIfNeeded
                )
            },
            onDisableProtectedLocalAi: {
                viewModel.disableProtectedLocalAiAccess()
            },
            onSendLiveVoiceTurn: { transcript, forceLocalOnly in
                await viewModel.sendLiveVoiceTurn(
                    transcript: transcript,
                    forceLocalOnly: forceLocalOnly
                )
            }
        )
    }

    private var knowledgeDestinationView: some View {
        KnowledgeBrowserScreen(viewModel: viewModel)
    }

    private var vaultDestinationView: some View {
        VaultScreen(viewModel: viewModel)
    }

    private var syncDestinationView: some View {
        SyncHubScreen(viewModel: viewModel)
    }

    private var settingsDestinationView: some View {
        SettingsScreen(viewModel: viewModel)
    }

    private var artifactWorkspaceView: some View {
        ArtifactWorkspace(
            artifacts: inspectorArtifacts,
            initialArtifactId: viewModel.selectedWorkspaceArtifactId ?? inspectorArtifacts.first?.id,
            observedSource: inspectorObservedSource,
            onAskFollowUp: { artifact in
                viewModel.closeArtifactWorkspace()
                viewModel.selectedTab = .chat
                viewModel.draftText = "Tell me more about \(artifact.title)."
            },
            onSelectSource: { sourceId in
                if layoutMode == .compactTabBar {
                    viewModel.closeArtifactWorkspace()
                }
                viewModel.openSourceById(sourceId)
            },
            onClose: {
                viewModel.closeArtifactWorkspace()
            }
        )
    }

    private func toggleRegularArtifactInspector() {
        if viewModel.isArtifactWorkspacePresented {
            viewModel.closeArtifactWorkspace()
        } else if !inspectorArtifacts.isEmpty {
            viewModel.openArtifactWorkspace(
                artifacts: inspectorArtifacts,
                initialArtifactId: inspectorArtifacts.first?.id,
                observedSource: inspectorObservedSource
            )
        }
    }

    private func resolveDataset(for record: NormalRecordEntity) -> ParsedCsvDataset? {
        guard record.kind == .dataset else { return nil }
        if let blobHash = record.attachmentBlobHash,
           viewModel.container.blobStore.hasBlob(hash: blobHash),
           let raw = try? viewModel.container.blobStore.readBlob(hash: blobHash) {
            if record.attachmentMimeType == OfficeDocumentExtractor.xlsxMimeType,
               let xlsxCsv = try? OfficeDocumentExtractor.extractXlsxCsv(from: raw),
               let parsedXlsx = try? CsvDatasetParser.parse(xlsxCsv, delimiter: ",") {
                return parsedXlsx
            }
            let isTsv = (record.attachmentMimeType == "text/tab-separated-values")
            if let parsed = try? CsvDatasetParser.parse(data: raw, delimiter: isTsv ? "\t" : nil) {
                return parsed
            }
        }
        return try? CsvDatasetParser.parse(record.markdownBody)
    }
}

// MARK: - ViewModel Convenience Initializers for VaultLensUI Screens

public extension HybridChatScreen {
    @MainActor
    init(
        viewModel: VaultLensWorkspaceViewModel,
        includeInternalSanitizeSheet: Bool = true
    ) {
        self.init(
            draftText: Binding(
                get: { viewModel.draftText },
                set: { viewModel.draftText = $0 }
            ),
            selectedModeId: Binding(
                get: { viewModel.selectedModeId },
                set: { viewModel.selectedModeId = $0 }
            ),
            attachedImage: Binding(
                get: { viewModel.attachedImage },
                set: { viewModel.attachedImage = $0 }
            ),
            isDeviceOnly: viewModel.isDeviceOnly,
            isVaultUnlocked: viewModel.isVaultUnlocked,
            isGenerating: viewModel.isGenerating,
            threads: viewModel.threads,
            activeChatId: viewModel.activeChatId,
            messages: viewModel.messages,
            modeOptions: viewModel.composerModes,
            starterCards: ChatStarterCardItem.defaults,
            speechController: viewModel.speechController,
            pendingSanitizeConsent: includeInternalSanitizeSheet ? viewModel.pendingRedactionApproval : nil,
            statusBannerMessage: viewModel.chatStatusBanner,
            onToggleDeviceOnly: { enabled in
                viewModel.setDeviceOnly(enabled)
            },
            onSelectThread: { chatId in
                viewModel.selectChat(chatId)
            },
            onNewChat: {
                _ = viewModel.createNewChat()
            },
            onDeleteThread: { chatId in
                viewModel.deleteChat(chatId)
            },
            onSend: {
                viewModel.sendMessage()
            },
            onStop: {
                viewModel.cancelStreamingTurn()
            },
            onApproveSanitizedSend: { approved in
                viewModel.approvePendingRedaction(approved)
            },
            onKeepSanitizedLocalOnly: {
                viewModel.keepPendingRedactionLocalOnly()
            },
            onIngestFileURL: { url in
                viewModel.ingestFile(url: url)
            },
            onIngestDocumentData: { data, fileName in
                _ = try? viewModel.ingestDocumentData(data, fileName: fileName)
            },
            onSelectLocalSource: { sourceId in
                viewModel.openSourceById(sourceId)
            },
            attachedDocument: Binding(
                get: { viewModel.attachedDocument },
                set: { viewModel.attachedDocument = $0 }
            ),
            selectedCloudModelId: Binding(
                get: { viewModel.selectedCloudModelId },
                set: { viewModel.selectedCloudModelId = $0 }
            ),
            groundedSearchEnabled: Binding(
                get: { viewModel.groundedSearchEnabled },
                set: { viewModel.groundedSearchEnabled = $0 }
            ),
            onDeviceAiStatus: viewModel.onDeviceAiStatus,
            cloudModelChoices: viewModel.cloudModelChoices,
            isGoogleSignedIn: viewModel.syncScopeState.isSignedIn,
            googleUserDisplayName: viewModel.syncScopeState.displayName,
            googleUserEmail: viewModel.syncScopeState.email,
            onGoogleSignIn: {
                let presenter = SyncHubScreen.activeRootViewController()
                Task { @MainActor in
                    await viewModel.signInWithGoogleFromTopBar(presentingViewController: presenter)
                }
            },
            onGoogleSignOut: {
                viewModel.signOutOfSync()
            },
            onOpenSyncHub: {
                viewModel.selectedTab = .sync
            },
            onAttachDocumentData: { data, fileName in
                viewModel.attachDocumentForChat(data: data, fileName: fileName)
            },
            localTtsController: viewModel.localTtsController,
            isVaultSetupComplete: viewModel.isVaultSetupComplete,
            isProtectedLocalAiEnabled: viewModel.isProtectedLocalAiEnabled,
            protectedLocalAiRemainingLabel: viewModel.protectedLocalAiRemainingLabel,
            showProtectedLocalAiSheet: Binding(
                get: { viewModel.showProtectedLocalAiSheet },
                set: { viewModel.showProtectedLocalAiSheet = $0 }
            ),
            showLiveVoiceSheet: Binding(
                get: { viewModel.showLiveVoiceSheet },
                set: { viewModel.showLiveVoiceSheet = $0 }
            ),
            hostManagesAuxiliarySheets: !includeInternalSanitizeSheet,
            onEnableProtectedLocalAi: { passphrase, duration, createVaultIfNeeded in
                try viewModel.enableProtectedLocalAiAccess(
                    passphrase: passphrase,
                    duration: duration,
                    createVaultIfNeeded: createVaultIfNeeded
                )
            },
            onDisableProtectedLocalAi: {
                viewModel.disableProtectedLocalAiAccess()
            },
            onSendLiveVoiceTurn: { transcript, forceLocalOnly in
                await viewModel.sendLiveVoiceTurn(
                    transcript: transcript,
                    forceLocalOnly: forceLocalOnly
                )
            }
        )
    }
}

public extension KnowledgeBrowserScreen {
    @MainActor
    init(viewModel: VaultLensWorkspaceViewModel) {
        self.init(
            searchQuery: Binding(
                get: { viewModel.knowledgeSearchQuery },
                set: { viewModel.knowledgeSearchQuery = $0 }
            ),
            selectedFilter: Binding(
                get: { viewModel.selectedKnowledgeFilter },
                set: { viewModel.selectedKnowledgeFilter = $0 }
            ),
            records: viewModel.filteredKnowledgeRecords,
            searchSnippetsById: viewModel.knowledgeSnippetsById,
            isDeviceOnly: viewModel.isDeviceOnly,
            isVaultUnlocked: viewModel.isVaultUnlocked,
            activeTransitionStage: viewModel.activeTransitionStage,
            statusMessage: viewModel.knowledgeStatusMessage,
            blobStore: viewModel.container.blobStore,
            onNewNote: {
                viewModel.startNewNote(inVault: false)
            },
            onEditNote: { record in
                viewModel.openNoteEditor(for: record)
            },
            onAnalyzeCsv: { record in
                viewModel.analyzeCsvRecord(record)
            },
            onMoveToVault: { record in
                viewModel.moveRecordToVault(record.id)
            },
            onDeleteRecord: { record in
                viewModel.deleteNormalRecord(record.id)
            },
            onImportFileURL: { url in
                viewModel.ingestFile(url: url)
            },
            onImportDocumentData: { data, fileName in
                _ = try? viewModel.ingestDocumentData(data, fileName: fileName)
            },
            onAskAiAboutRecord: { record in
                viewModel.askAiAboutRecord(record)
            },
            onImportDocumentWithPolicy: { data, fileName, policy in
                _ = try? viewModel.ingestDocumentData(data, fileName: fileName, egressPolicy: policy)
            }
        )
    }
}

public extension VaultScreen {
    @MainActor
    init(viewModel: VaultLensWorkspaceViewModel) {
        self.init(
            searchQuery: Binding(
                get: { viewModel.vaultSearchQuery },
                set: { viewModel.vaultSearchQuery = $0 }
            ),
            isVaultSetupComplete: viewModel.isVaultSetupComplete,
            isVaultUnlocked: viewModel.isVaultUnlocked,
            isVaultReadOnly: viewModel.isVaultReadOnly,
            isDeviceOnly: viewModel.isDeviceOnly,
            biometryKind: viewModel.biometryKind,
            isBiometricUnlockAvailable: viewModel.isBiometricUnlockAvailable,
            isBiometricEnrolled: viewModel.isBiometricEnrolled,
            items: viewModel.filteredVaultItems,
            revealedSecretIds: viewModel.revealedSecretIds,
            activeTransitionStage: viewModel.activeTransitionStage,
            statusMessage: viewModel.vaultStatusMessage,
            errorMessage: viewModel.vaultErrorMessage,
            onSetupVault: { passphrase, enrollBiometrics in
                try viewModel.setupAndUnlockVault(passphrase: passphrase, enrollBiometrics: enrollBiometrics)
            },
            onUnlockWithPassphrase: { passphrase in
                try viewModel.unlockVault(passphrase: passphrase)
            },
            onUnlockWithBiometrics: {
                try await viewModel.unlockVaultWithBiometrics()
            },
            onEnrollBiometrics: {
                try viewModel.enrollVaultBiometrics()
            },
            onLockVaultNow: {
                viewModel.lockVault()
            },
            onRevealSecret: { itemId in
                viewModel.revealVaultSecret(itemId)
            },
            onHideSecret: { itemId in
                viewModel.hideVaultSecret(itemId)
            },
            onCopyConfirmed: { item in
                viewModel.copyVaultItemToClipboard(item, humanConfirmed: true)
            },
            onAddVaultSecret: { title, secretValue, kind, tags in
                try viewModel.addVaultItem(title: title, secretOrBody: secretValue, kind: kind, tags: tags)
            },
            onCreateVaultNote: {
                viewModel.startNewNote(inVault: true)
            },
            onEditVaultNote: { item in
                viewModel.openVaultNoteEditor(for: item)
            },
            onRestoreToNormal: { itemId in
                viewModel.restoreVaultItemToNormal(itemId)
            },
            onDeleteVaultItem: { itemId in
                viewModel.deleteVaultItem(itemId)
            },
            onExportArchive: { archivePassphrase in
                try viewModel.exportVaultArchive(archivePassphrase: archivePassphrase)
            },
            onImportArchive: { jsonString, archivePassphrase in
                try viewModel.importVaultArchive(jsonString: jsonString, archivePassphrase: archivePassphrase)
            }
        )
    }
}

public extension SyncHubScreen {
    @MainActor
    init(viewModel: VaultLensWorkspaceViewModel) {
        self.init(
            isDeviceOnly: viewModel.isDeviceOnly,
            isVaultUnlocked: viewModel.isVaultUnlocked,
            scopeState: viewModel.syncScopeState,
            isSyncKeyUnlocked: viewModel.isNormalSyncKeyUnlocked,
            syncKeyAccessMode: viewModel.normalSyncKeyAccessMode,
            activeSyncKeyId: viewModel.activeNormalSyncKeyId,
            pendingOutboxCount: viewModel.pendingOutboxCount,
            conflicts: viewModel.syncConflicts,
            lastSyncSummary: viewModel.lastSyncSummary,
            isSyncing: viewModel.isSyncing,
            statusMessage: viewModel.syncStatusMessage,
            showRecoverySheet: Binding(
                get: { viewModel.showRecoveryTransferSheet },
                set: { viewModel.showRecoveryTransferSheet = $0 }
            ),
            showConflictSheet: Binding(
                get: { viewModel.showConflictResolutionSheet },
                set: { viewModel.showConflictResolutionSheet = $0 }
            ),
            onToggleDeviceOnly: { enabled in
                viewModel.setDeviceOnly(enabled)
            },
            onSignInWithGoogle: { presenter in
                Task { @MainActor in
                    await viewModel.signInToSyncWithGoogle(presentingViewController: presenter)
                }
            },
            onSignOut: {
                viewModel.signOutOfSync()
            },
            onToggleNormalSyncOptIn: { enabled in
                viewModel.setNormalSyncOptIn(enabled)
            },
            onProvisionOrUnlockKey: { passphrase in
                Task { @MainActor in
                    await viewModel.provisionOrUnlockSyncKey(passphrase: passphrase)
                }
            },
            onPromoteRecoveryKeyToWriter: {
                viewModel.promoteRecoverySyncKeyToWriter()
            },
            onSyncNow: {
                Task { @MainActor in
                    await viewModel.syncNow()
                }
            },
            onRevokeSync: {
                viewModel.revokeCloudSync()
            },
            onGenerateRecoveryBundle: { recoveryPassphrase in
                try viewModel.createRecoveryTransferBundle(recoveryPassphrase: recoveryPassphrase)
            },
            onImportRecoveryPayload: { rawPayload, passphrase in
                try viewModel.importRecoveryTransferPayload(rawPayload, passphrase: passphrase)
            },
            onResolveConflict: { recordId, choice in
                viewModel.resolveSyncConflict(recordId: recordId, choice: choice)
            }
        )
    }
}

public extension SettingsScreen {
    @MainActor
    init(viewModel: VaultLensWorkspaceViewModel) {
        self.init(
            themePreference: viewModel.themePreference,
            isDeviceOnly: viewModel.isDeviceOnly,
            emergencyLocalOnly: viewModel.emergencyLocalOnly,
            policyEpoch: viewModel.policyEpoch,
            activeProfileId: viewModel.activeProfileId,
            onDeviceAiStatus: viewModel.onDeviceAiStatus,
            isOnDeviceSpeechSupported: viewModel.speechController.supportsOnDeviceRecognition(),
            isSpeechRecognizerAvailable: viewModel.speechController.isRecognizerAvailable(
                isDeviceOnly: viewModel.isDeviceOnly
            ),
            routingSnapshot: viewModel.routingSnapshot,
            isRefreshingRouting: viewModel.isRefreshingRouting,
            vaultKeyBudget: viewModel.vaultKeyBudgetState(),
            syncKeyBudget: viewModel.normalSyncKeyBudgetState(),
            statusMessage: viewModel.settingsStatusMessage,
            onSelectTheme: { preference in
                viewModel.setThemePreference(preference)
            },
            onToggleDeviceOnly: { enabled in
                viewModel.setDeviceOnly(enabled)
            },
            onRefreshRoutingPolicy: {
                Task { @MainActor in
                    await viewModel.refreshRemoteRoutingPolicy()
                }
            },
            onSwitchProfile: { profileId in
                try viewModel.switchWorkspaceProfile(profileId)
            },
            onOpenExecutionInspector: {
                viewModel.showExecutionInspector = true
            },
            onWipeAllLocalData: {
                viewModel.wipeAllLocalWorkspaceData()
            },
            selectedCloudModelId: viewModel.selectedCloudModelId,
            onSelectCloudModel: { modelId in
                viewModel.selectedCloudModelId = modelId
            },
            isGoogleSignedIn: viewModel.syncScopeState.isSignedIn,
            googleAccountLabel: viewModel.syncScopeState.accountLabel,
            onGoogleSignIn: {
                let presenter = SyncHubScreen.activeRootViewController()
                Task { @MainActor in
                    await viewModel.signInWithGoogleFromTopBar(presentingViewController: presenter)
                }
            },
            onGoogleSignOut: {
                viewModel.signOutOfSync()
            },
            onOpenSetupWizard: {
                viewModel.openSetupWizard()
            },
            vaultIdleTimeout: viewModel.vaultIdleTimeout,
            onSelectVaultIdleTimeout: { timeout in
                viewModel.vaultIdleTimeout = timeout
            },
            urlContextEnabled: viewModel.urlContextEnabled,
            onToggleUrlContext: { enabled in
                viewModel.urlContextEnabled = enabled
            },
            isVaultSetupComplete: viewModel.isVaultSetupComplete,
            isProtectedLocalAiEnabled: viewModel.isProtectedLocalAiEnabled,
            protectedLocalAiRemainingLabel: viewModel.protectedLocalAiRemainingLabel,
            onRequestEnableProtectedLocalAi: {
                viewModel.showProtectedLocalAiSheet = true
            },
            onEnableProtectedLocalAi: { passphrase, duration, createVaultIfNeeded in
                try viewModel.enableProtectedLocalAiAccess(
                    passphrase: passphrase,
                    duration: duration,
                    createVaultIfNeeded: createVaultIfNeeded
                )
            },
            onDisableProtectedLocalAi: {
                viewModel.disableProtectedLocalAiAccess()
            }
        )
    }
}
