import Foundation
import SwiftUI
import VaultLensAI
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy

/// Descriptor for an allowlisted Firebase AI Logic Gemini model displayed in `SettingsScreen` and setup flows.
public struct CloudModelCatalogEntry: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let displayName: String
    public let summary: String
    public let seriesTitle: String

    public init(
        id: String,
        displayName: String,
        summary: String,
        seriesTitle: String
    ) {
        self.id = id
        self.displayName = displayName
        self.summary = summary
        self.seriesTitle = seriesTitle
    }
}

/// Series grouping over `CloudModelAllowlist.allowedModels` for deep-nested Settings exploration.
public struct CloudModelSeriesGroup: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let title: String
    public let models: [CloudModelCatalogEntry]

    public init(id: String, title: String, models: [CloudModelCatalogEntry]) {
        self.id = id
        self.title = title
        self.models = models
    }
}

/// Self-contained catalog helper built directly over `CloudModelAllowlist.allowedModels`.
public enum SettingsCloudModelCatalog {
    private static let metadataById: [String: (displayName: String, summary: String, seriesTitle: String)] = [
        "gemini-4-neon": (
            "Gemini 4 Neon",
            "Balanced flagship reasoning & multimodal default",
            "Gemini 4 Series"
        ),
        "gemini-4-carbon": (
            "Gemini 4 Carbon",
            "Deep synthesis, structured artifacts & complex analysis",
            "Gemini 4 Series"
        ),
        "gemini-4-hydrogen": (
            "Gemini 4 Hydrogen",
            "Ultra-fast low-latency cloud responses",
            "Gemini 4 Series"
        ),
        "gemini-4-argon": (
            "Gemini 4 Argon",
            "High-stability enterprise workspace reasoning",
            "Gemini 4 Series"
        ),
        "gemini-3.8-flash": (
            "Gemini 3.8 Flash",
            "Fast general-purpose Gemini 3.8 generation",
            "Gemini 3.8 & 3.5 Series"
        ),
        "gemini-3.5-flash-lite": (
            "Gemini 3.5 Flash-Lite",
            "Compact high-throughput cloud inference",
            "Gemini 3.8 & 3.5 Series"
        ),
        "gemini-3-flash-preview": (
            "Gemini 3 Flash Preview",
            "Universal fallback & responsive preview model",
            "Gemini 3 Preview Series"
        ),
        "gemini-3.1-pro-preview": (
            "Gemini 3.1 Pro Preview",
            "Extended analytical reasoning preview",
            "Gemini 3 Preview Series"
        ),
        "gemini-3.1-flash-lite-preview": (
            "Gemini 3.1 Flash-Lite Preview",
            "Lightweight low-cost preview tier",
            "Gemini 3 Preview Series"
        ),
    ]

    public static func entry(for modelId: String) -> CloudModelCatalogEntry {
        if let meta = metadataById[modelId] {
            return CloudModelCatalogEntry(
                id: modelId,
                displayName: meta.displayName,
                summary: meta.summary,
                seriesTitle: meta.seriesTitle
            )
        }
        return CloudModelCatalogEntry(
            id: modelId,
            displayName: modelId,
            summary: "Allowlisted Firebase AI Logic model",
            seriesTitle: "Additional Allowlisted Models"
        )
    }

    public static func displayTitle(for modelId: String) -> String {
        entry(for: modelId).displayName
    }

    public static var quickTopModels: [CloudModelCatalogEntry] {
        let preferredIds = [
            "gemini-4-neon",
            "gemini-4-carbon",
            "gemini-4-hydrogen",
            "gemini-3-flash-preview",
        ]
        return preferredIds
            .filter { CloudModelAllowlist.allowedSet.contains($0) }
            .map { entry(for: $0) }
    }

    public static var seriesGroups: [CloudModelSeriesGroup] {
        let gemini4Ids = [
            "gemini-4-neon",
            "gemini-4-carbon",
            "gemini-4-hydrogen",
            "gemini-4-argon",
        ].filter { CloudModelAllowlist.allowedSet.contains($0) }

        let gemini38And35Ids = [
            "gemini-3.8-flash",
            "gemini-3.5-flash-lite",
        ].filter { CloudModelAllowlist.allowedSet.contains($0) }

        let gemini3PreviewIds = [
            "gemini-3-flash-preview",
            "gemini-3.1-pro-preview",
            "gemini-3.1-flash-lite-preview",
        ].filter { CloudModelAllowlist.allowedSet.contains($0) }

        let covered = Set(gemini4Ids + gemini38And35Ids + gemini3PreviewIds)
        let extraIds = CloudModelAllowlist.allowedModels.filter { !covered.contains($0) }

        var groups: [CloudModelSeriesGroup] = [
            CloudModelSeriesGroup(
                id: "gemini-4-series",
                title: "Gemini 4 Series",
                models: gemini4Ids.map { entry(for: $0) }
            ),
            CloudModelSeriesGroup(
                id: "gemini-3-8-3-5-series",
                title: "Gemini 3.8 & 3.5 Series",
                models: gemini38And35Ids.map { entry(for: $0) }
            ),
            CloudModelSeriesGroup(
                id: "gemini-3-preview-series",
                title: "Gemini 3 Preview Series",
                models: gemini3PreviewIds.map { entry(for: $0) }
            ),
        ].filter { !$0.models.isEmpty }

        if !extraIds.isEmpty {
            groups.append(
                CloudModelSeriesGroup(
                    id: "additional-series",
                    title: "Additional Allowlisted Models",
                    models: extraIds.map { entry(for: $0) }
                )
            )
        }

        return groups
    }
}

/// Named workspace profile presets displayed in `SettingsScreen`.
public struct WorkspaceProfilePreset: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let name: String
    public let subtitle: String

    public init(id: String, name: String, subtitle: String) {
        self.id = id.lowercased()
        self.name = name
        self.subtitle = subtitle
    }

    public static let defaults: [WorkspaceProfilePreset] = [
        WorkspaceProfilePreset(
            id: PolicyEpochStore.defaultProfileId,
            name: "Primary Workspace",
            subtitle: "Default isolated personal workspace"
        ),
        WorkspaceProfilePreset(
            id: "00000000-0000-4000-8000-000000000002",
            name: "Work & Research",
            subtitle: "Isolated FTS5, chat, and Vault namespace"
        ),
        WorkspaceProfilePreset(
            id: "00000000-0000-4000-8000-000000000003",
            name: "Financial Ledger",
            subtitle: "Dedicated CSV & budget analysis profile"
        ),
    ]
}

/// Settings & Privacy Governance screen featuring:
/// - Google Account & Guided First-Time Setup card
/// - Appearance picker (`System` / `Light` / `Dark` persisted in `app_settings`)
/// - `Device Only` Shield toggle (`DeviceOnlyState`)
/// - On-Device Apple Intelligence (`FoundationModels`) & Speech readiness card
/// - Deep-Nested Cloud AI Models Catalog (`Firebase AI Logic` Gemini 4 / 3.8 / 3.5 / 3 Preview series)
/// - Remote Config routing status (`CloudRoutingSnapshot`) + `"Refresh Routing Policy"` button
/// - Active `PolicyEpochStore` profile switcher
/// - `KeyUsageBudget` AES-GCM `2^24` invocation health
/// - `"Wipe All Local Workspace Data"` destructive confirmation.
public struct SettingsScreen: View {
    @Environment(\.colorScheme) private var colorScheme

    public let themePreference: AppThemePreference
    public let isDeviceOnly: Bool
    public let emergencyLocalOnly: Bool
    public let policyEpoch: Int64
    public let activeProfileId: String
    public let onDeviceAiStatus: OnDeviceAiStatus
    public let isOnDeviceSpeechSupported: Bool
    public let isSpeechRecognizerAvailable: Bool
    public let routingSnapshot: CloudRoutingSnapshot
    public let isRefreshingRouting: Bool
    public let vaultKeyBudget: KeyBudgetState?
    public let syncKeyBudget: KeyBudgetState?
    public let statusMessage: String?

    public let onSelectTheme: (AppThemePreference) -> Void
    public let onToggleDeviceOnly: (Bool) -> Void
    public let onRefreshRoutingPolicy: () -> Void
    public let onSwitchProfile: (_ profileId: String) throws -> Void
    public let onOpenExecutionInspector: (() -> Void)?
    public let onWipeAllLocalData: () -> Void

    public let selectedCloudModelId: String?
    public let onSelectCloudModel: ((String?) -> Void)?
    public let isGoogleSignedIn: Bool
    public let googleAccountLabel: String?
    public let onGoogleSignIn: (() -> Void)?
    public let onGoogleSignOut: (() -> Void)?
    public let onOpenSetupWizard: (() -> Void)?

    public let vaultIdleTimeout: VaultIdleTimeoutOption
    public let onSelectVaultIdleTimeout: ((VaultIdleTimeoutOption) -> Void)?
    public let urlContextEnabled: Bool
    public let onToggleUrlContext: ((Bool) -> Void)?
    public let isVaultSetupComplete: Bool
    public let isProtectedLocalAiEnabled: Bool
    public let protectedLocalAiRemainingLabel: String?
    public let onRequestEnableProtectedLocalAi: (() -> Void)?
    public let onEnableProtectedLocalAi: ((_ passphrase: String, _ duration: ProtectedLocalAiDuration, _ createVaultIfNeeded: Bool) throws -> Void)?
    public let onDisableProtectedLocalAi: (() -> Void)?

    @State private var customProfileUuidInput: String = ""
    @State private var localProfileError: String?
    @State private var showWipeConfirmation: Bool = false
    @State private var showFallbackSetupWizard: Bool = false
    @State private var showFallbackProtectedAiSheet: Bool = false
    @State private var localSelectedCloudModelId: String?
    @State private var localVaultIdleTimeout: VaultIdleTimeoutOption
    @State private var localUrlContextEnabled: Bool

    @State private var isCloudModelsExpanded: Bool = true
    @State private var isAllSeriesExpanded: Bool = false
    @State private var isGemini4SeriesExpanded: Bool = true
    @State private var isGemini38And35SeriesExpanded: Bool = false
    @State private var isGemini3PreviewSeriesExpanded: Bool = false

    public init(
        themePreference: AppThemePreference,
        isDeviceOnly: Bool,
        emergencyLocalOnly: Bool = false,
        policyEpoch: Int64 = 1,
        activeProfileId: String = PolicyEpochStore.defaultProfileId,
        onDeviceAiStatus: OnDeviceAiStatus = .localDeterministicFallback,
        isOnDeviceSpeechSupported: Bool = false,
        isSpeechRecognizerAvailable: Bool = false,
        routingSnapshot: CloudRoutingSnapshot = .defaultSnapshot,
        isRefreshingRouting: Bool = false,
        vaultKeyBudget: KeyBudgetState? = nil,
        syncKeyBudget: KeyBudgetState? = nil,
        statusMessage: String? = nil,
        onSelectTheme: @escaping (AppThemePreference) -> Void,
        onToggleDeviceOnly: @escaping (Bool) -> Void,
        onRefreshRoutingPolicy: @escaping () -> Void,
        onSwitchProfile: @escaping (_ profileId: String) throws -> Void,
        onOpenExecutionInspector: (() -> Void)? = nil,
        onWipeAllLocalData: @escaping () -> Void,
        selectedCloudModelId: String? = nil,
        onSelectCloudModel: ((String?) -> Void)? = nil,
        isGoogleSignedIn: Bool = false,
        googleAccountLabel: String? = nil,
        onGoogleSignIn: (() -> Void)? = nil,
        onGoogleSignOut: (() -> Void)? = nil,
        onOpenSetupWizard: (() -> Void)? = nil,
        vaultIdleTimeout: VaultIdleTimeoutOption = .fiveMinutes,
        onSelectVaultIdleTimeout: ((VaultIdleTimeoutOption) -> Void)? = nil,
        urlContextEnabled: Bool = true,
        onToggleUrlContext: ((Bool) -> Void)? = nil,
        isVaultSetupComplete: Bool = false,
        isProtectedLocalAiEnabled: Bool = false,
        protectedLocalAiRemainingLabel: String? = nil,
        onRequestEnableProtectedLocalAi: (() -> Void)? = nil,
        onEnableProtectedLocalAi: ((_ passphrase: String, _ duration: ProtectedLocalAiDuration, _ createVaultIfNeeded: Bool) throws -> Void)? = nil,
        onDisableProtectedLocalAi: (() -> Void)? = nil
    ) {
        self.themePreference = themePreference
        self.isDeviceOnly = isDeviceOnly
        self.emergencyLocalOnly = emergencyLocalOnly
        self.policyEpoch = policyEpoch
        self.activeProfileId = activeProfileId
        self.onDeviceAiStatus = onDeviceAiStatus
        self.isOnDeviceSpeechSupported = isOnDeviceSpeechSupported
        self.isSpeechRecognizerAvailable = isSpeechRecognizerAvailable
        self.routingSnapshot = routingSnapshot
        self.isRefreshingRouting = isRefreshingRouting
        self.vaultKeyBudget = vaultKeyBudget
        self.syncKeyBudget = syncKeyBudget
        self.statusMessage = statusMessage
        self.onSelectTheme = onSelectTheme
        self.onToggleDeviceOnly = onToggleDeviceOnly
        self.onRefreshRoutingPolicy = onRefreshRoutingPolicy
        self.onSwitchProfile = onSwitchProfile
        self.onOpenExecutionInspector = onOpenExecutionInspector
        self.onWipeAllLocalData = onWipeAllLocalData
        self.selectedCloudModelId = selectedCloudModelId
        self.onSelectCloudModel = onSelectCloudModel
        self.isGoogleSignedIn = isGoogleSignedIn
        self.googleAccountLabel = googleAccountLabel
        self.onGoogleSignIn = onGoogleSignIn
        self.onGoogleSignOut = onGoogleSignOut
        self.onOpenSetupWizard = onOpenSetupWizard
        self.vaultIdleTimeout = vaultIdleTimeout
        self.onSelectVaultIdleTimeout = onSelectVaultIdleTimeout
        self.urlContextEnabled = urlContextEnabled
        self.onToggleUrlContext = onToggleUrlContext
        self.isVaultSetupComplete = isVaultSetupComplete
        self.isProtectedLocalAiEnabled = isProtectedLocalAiEnabled
        self.protectedLocalAiRemainingLabel = protectedLocalAiRemainingLabel
        self.onRequestEnableProtectedLocalAi = onRequestEnableProtectedLocalAi
        self.onEnableProtectedLocalAi = onEnableProtectedLocalAi
        self.onDisableProtectedLocalAi = onDisableProtectedLocalAi
        self._localSelectedCloudModelId = State(initialValue: selectedCloudModelId)
        self._localVaultIdleTimeout = State(initialValue: vaultIdleTimeout)
        self._localUrlContextEnabled = State(initialValue: urlContextEnabled)
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                Text("Settings & Privacy")
                    .font(.title3.weight(.bold))
                    .foregroundStyle(trust.primaryInk)

                if let statusMessage, !statusMessage.isEmpty {
                    HStack(spacing: 8) {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(trust.safetyGreen)
                        Text(statusMessage)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(trust.primaryInk)
                        Spacer()
                    }
                    .vaultSurfaceCard(accentTone: .safetyGreen)
                }

                googleAccountAndGuidedSetupCard(trust: trust)

                appearanceAndShieldSection(trust: trust)

                vaultSecurityAndProtectedLocalAiCard(trust: trust)

                onDeviceCapabilitiesCard(trust: trust)

                deepNestedCloudModelsCard(trust: trust)

                remoteConfigRoutingCard(trust: trust)

                profileEpochSwitcherCard(trust: trust)

                keyUsageBudgetCard(trust: trust)

                destructiveWipeCard(trust: trust)
            }
            .padding(16)
        }
        .background(trust.canvasBackground.ignoresSafeArea())
        .onChange(of: selectedCloudModelId) { _, updated in
            localSelectedCloudModelId = updated
        }
        .onChange(of: vaultIdleTimeout) { _, updated in
            localVaultIdleTimeout = updated
        }
        .onChange(of: urlContextEnabled) { _, updated in
            localUrlContextEnabled = updated
        }
        .sheet(isPresented: $showFallbackProtectedAiSheet) {
            ProtectedLocalAiAccessSheet(
                isVaultSetupComplete: isVaultSetupComplete,
                onUnlockAndEnable: { passphrase, duration, createVaultIfNeeded in
                    if let onEnableProtectedLocalAi {
                        try onEnableProtectedLocalAi(passphrase, duration, createVaultIfNeeded)
                    }
                    showFallbackProtectedAiSheet = false
                },
                onCancel: {
                    showFallbackProtectedAiSheet = false
                }
            )
        }
        .sheet(isPresented: $showFallbackSetupWizard) {
            FirstTimeSetupWizardSheet(
                isDeviceOnly: isDeviceOnly,
                emergencyLocalOnly: emergencyLocalOnly,
                onDeviceAiStatus: onDeviceAiStatus,
                routingSnapshot: routingSnapshot,
                selectedCloudModelId: localSelectedCloudModelId,
                isGoogleSignedIn: isGoogleSignedIn,
                googleAccountLabel: googleAccountLabel,
                themePreference: themePreference,
                statusMessage: statusMessage,
                onToggleDeviceOnly: onToggleDeviceOnly,
                onSelectCloudModel: { modelId in
                    localSelectedCloudModelId = modelId
                    onSelectCloudModel?(modelId)
                },
                onSignInWithGoogle: {
                    onGoogleSignIn?()
                },
                onSignOutGoogle: onGoogleSignOut,
                onSelectTheme: onSelectTheme,
                onSkipOrFinish: {
                    showFallbackSetupWizard = false
                }
            )
        }
        .alert("Wipe All Local Workspace Data?", isPresented: $showWipeConfirmation) {
            Button("Cancel", role: .cancel) {}
            Button("Wipe Everything", role: .destructive) {
                onWipeAllLocalData()
            }
        } message: {
            Text("This permanently erases all local notes, CSV datasets, attachment blobs, chat threads, Sealed Vault records, sync outbox entries, and Keychain keys on this device.")
        }
    }

    // MARK: - 0. Google Account & Guided Setup Card

    @ViewBuilder
    private func googleAccountAndGuidedSetupCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Google Account & Guided Setup", systemImage: "person.crop.circle.badge.sparkles")
                    .font(.headline)
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                TrustBadgePill(
                    label: isGoogleSignedIn ? "Signed In" : "Local Guest",
                    tone: isGoogleSignedIn ? .cloudBlue : .neutral
                )
            }

            if isGoogleSignedIn {
                HStack(spacing: 10) {
                    Image(systemName: "person.crop.circle.fill.badge.checkmark")
                        .font(.title3)
                        .foregroundStyle(trust.cloudBlue)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(googleAccountLabel ?? "Signed in with Google")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                        Text("Connected for end-to-end encrypted Normal-tier sync.")
                            .font(.caption2)
                            .foregroundStyle(trust.secondaryInk)
                    }
                    Spacer()
                    if let onGoogleSignOut {
                        Button(role: .destructive) {
                            onGoogleSignOut()
                        } label: {
                            Text("Sign Out")
                                .font(.caption.weight(.semibold))
                        }
                        .buttonStyle(.bordered)
                    }
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.cloudBlueContainer)
                )
            } else {
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Not signed in to Google")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                        Text("Sign in anytime to enable Normal-tier E2EE sync across devices.")
                            .font(.caption2)
                            .foregroundStyle(trust.secondaryInk)
                    }
                    Spacer()
                    Button {
                        onGoogleSignIn?()
                    } label: {
                        Label("Sign in with Google", systemImage: "person.badge.key.fill")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(trust.cloudBlue)
                    .disabled(isDeviceOnly || onGoogleSignIn == nil)
                }
            }

            Divider().overlay(trust.outlineSubtle)

            Button {
                if let onOpenSetupWizard {
                    onOpenSetupWizard()
                } else {
                    showFallbackSetupWizard = true
                }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: "wand.and.stars")
                    Text("Open First-Time Setup Wizard")
                        .fontWeight(.semibold)
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.bold))
                }
                .font(.subheadline)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
            }
            .buttonStyle(.bordered)
            .tint(trust.cloudBlue)
        }
        .vaultSurfaceCard(accentTone: isGoogleSignedIn ? .cloudBlue : nil)
    }

    // MARK: - 1. Appearance & Device Only Shield

    @ViewBuilder
    private func appearanceAndShieldSection(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Appearance & Default Privacy Shield", systemImage: "shield.lefthalf.filled")
                .font(.headline)
                .foregroundStyle(trust.primaryInk)

            Picker(
                "Appearance",
                selection: Binding(
                    get: { themePreference },
                    set: { onSelectTheme($0) }
                )
            ) {
                ForEach(AppThemePreference.allCases) { pref in
                    Text(pref.title).tag(pref)
                }
            }
            .pickerStyle(.segmented)

            Divider().overlay(trust.outlineSubtle)

            Toggle(
                isOn: Binding(
                    get: { isDeviceOnly },
                    set: { onToggleDeviceOnly($0) }
                )
            ) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Device Only Shield")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                    Text(
                        emergencyLocalOnly
                            ? "Enforced by Remote Emergency Local-Only kill-switch."
                            : "Blocks all Cloud AI, Grounded Search, Cloud Sync, and Remote Config requests when enabled (Auto Hybrid mode is default on new devices)."
                    )
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
                }
            }
            .tint(trust.safetyGreen)
            .disabled(emergencyLocalOnly)

            if let onOpenExecutionInspector {
                Button {
                    onOpenExecutionInspector()
                } label: {
                    Label("Open Sent Payload & Execution Inspector", systemImage: "eye.circle")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
            }
        }
        .vaultSurfaceCard(accentTone: isDeviceOnly ? .safetyGreen : .cloudBlue)
    }

    // MARK: - 1B. Vault Auto-Lock Timer & Password-Protected Local AI Access

    @ViewBuilder
    private func vaultSecurityAndProtectedLocalAiCard(trust: TrustColors) -> some View {
        let activeWindowLabel = (protectedLocalAiRemainingLabel?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap {
            $0.isEmpty ? nil : $0
        } ?? "Session"

        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Vault Security & Protected Local AI", systemImage: "lock.shield.fill")
                    .font(.headline)
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                TrustBadgePill(
                    label: isProtectedLocalAiEnabled ? "Active · \(activeWindowLabel)" : "Locked",
                    systemImage: isProtectedLocalAiEnabled ? "checkmark.shield.fill" : "lock.fill",
                    tone: isProtectedLocalAiEnabled ? .safetyGreen : .vaultAmber
                )
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Label("Vault Auto-Lock Timer", systemImage: "timer")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                    Spacer()
                }

                Picker(
                    "Vault Auto-Lock Timer",
                    selection: Binding(
                        get: { localVaultIdleTimeout },
                        set: { selected in
                            localVaultIdleTimeout = selected
                            onSelectVaultIdleTimeout?(selected)
                        }
                    )
                ) {
                    ForEach(VaultIdleTimeoutOption.allCases) { option in
                        Text(option.displayLabel).tag(option)
                    }
                }
                .pickerStyle(.segmented)
                .accessibilityIdentifier("settingsVaultIdleTimeoutPicker")

                Text("Automatically locks your Sealed Vault and scrubs RAM search tokens after \(localVaultIdleTimeout.displayLabel) of inactivity (or immediately when backgrounded).")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            }

            Divider().overlay(trust.outlineSubtle)

            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: isProtectedLocalAiEnabled ? "lock.open.rotation" : "lock.shield")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(isProtectedLocalAiEnabled ? trust.safetyGreen : trust.vaultAmber)
                        .padding(.top, 2)

                    VStack(alignment: .leading, spacing: 3) {
                        Text("Password-Protected Local AI Access")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                        Text(
                            isProtectedLocalAiEnabled
                                ? "On-Device Local AI can read and search unlocked Vault notes, documents, and secrets in RAM (\(activeWindowLabel)) while Cloud AI stays 100% blocked."
                                : "Allow On-Device Local AI to search and summarize password-protected Vault notes, documents, and secrets in milliseconds with zero cloud egress."
                        )
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                    }
                }

                if isProtectedLocalAiEnabled {
                    Button(role: .destructive) {
                        onDisableProtectedLocalAi?()
                    } label: {
                        Label("Disable Protected Local AI", systemImage: "lock.fill")
                            .font(.caption.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 4)
                    }
                    .buttonStyle(.bordered)
                    .tint(trust.vaultAmber)
                    .accessibilityIdentifier("settingsDisableProtectedLocalAiButton")
                } else {
                    Button {
                        if let onRequestEnableProtectedLocalAi {
                            onRequestEnableProtectedLocalAi()
                        } else {
                            showFallbackProtectedAiSheet = true
                        }
                    } label: {
                        Label("Enable Protected Local AI", systemImage: "checkmark.shield.fill")
                            .font(.caption.weight(.semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 4)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(trust.vaultAmber)
                    .accessibilityIdentifier("settingsEnableProtectedLocalAiButton")
                }
            }
        }
        .vaultSurfaceCard(accentTone: isProtectedLocalAiEnabled ? .safetyGreen : .vaultAmber)
    }

    // MARK: - 2. On-Device Apple Intelligence & Speech Readiness

    @ViewBuilder
    private func onDeviceCapabilitiesCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("On-Device Intelligence & Speech", systemImage: "cpu.fill")
                .font(.headline)
                .foregroundStyle(trust.primaryInk)

            HStack(alignment: .top, spacing: 10) {
                Image(systemName: onDeviceAiStatus.isFoundationModelAvailable ? "apple.intelligence" : "exclamationmark.shield.fill")
                    .foregroundStyle(onDeviceAiStatus.isFoundationModelAvailable ? trust.safetyGreen : trust.vaultAmber)
                VStack(alignment: .leading, spacing: 3) {
                    Text("Apple FoundationModels")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                    Text(
                        onDeviceAiStatus.isFoundationModelAvailable
                            ? onDeviceAiStatus.displayLabel
                            : "\(onDeviceAiStatus.displayLabel) — On-Device Only FoundationModels mode is disabled on this device while Auto routes directly to Firebase Cloud when online."
                    )
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
                }
                Spacer()
                TrustBadgePill(
                    label: onDeviceAiStatus.isFoundationModelAvailable
                        ? "Ready"
                        : "Disabled (Unsupported on Device)",
                    tone: onDeviceAiStatus.isFoundationModelAvailable ? .safetyGreen : .vaultAmber
                )
            }

            Divider().overlay(trust.outlineSubtle)

            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "waveform")
                    .foregroundStyle(isOnDeviceSpeechSupported ? trust.safetyGreen : trust.vaultAmber)
                VStack(alignment: .leading, spacing: 2) {
                    Text("On-Device Speech Dictation")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                    Text(
                        isOnDeviceSpeechSupported
                            ? "SFSpeechRecognizer supports strict on-device dictation with zero audio egress."
                            : (isSpeechRecognizerAvailable
                                ? "Hardware offline recognizer pack not installed; blocked when Device Only is ON."
                                : "Speech recognizer unavailable in current environment/simulator.")
                    )
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
                }
                Spacer()
                TrustBadgePill(
                    label: isOnDeviceSpeechSupported ? "On-Device" : "Limited",
                    tone: isOnDeviceSpeechSupported ? .safetyGreen : .vaultAmber
                )
            }
        }
        .vaultSurfaceCard()
    }

    // MARK: - 2B. Deep-Nested Cloud AI Models Catalog

    @ViewBuilder
    private func deepNestedCloudModelsCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Cloud AI Model Selection", systemImage: "cloud.fill")
                    .font(.headline)
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                if isDeviceOnly {
                    TrustBadgePill(
                        label: "Inactive (Device Only)",
                        systemImage: "checkmark.shield.fill",
                        tone: .safetyGreen
                    )
                } else {
                    let activeBadge = localSelectedCloudModelId.map { SettingsCloudModelCatalog.displayTitle(for: $0) }
                        ?? "Auto (\(routingSnapshot.defaultCloudModel))"
                    TrustBadgePill(
                        label: activeBadge,
                        tone: .cloudBlue
                    )
                }
            }

            if isDeviceOnly {
                Text("Cloud AI Models are inactive while Device Only Shield is ON. Turn off Device Only Shield to select a preferred Firebase AI Logic Gemini model.")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            } else {
                // Level 1 DisclosureGroup
                DisclosureGroup(
                    "Cloud AI Models (Firebase AI Logic)",
                    isExpanded: $isCloudModelsExpanded
                ) {
                    VStack(alignment: .leading, spacing: 10) {
                        Divider().overlay(trust.outlineSubtle)

                        cloudModelSelectionRow(
                            title: "Auto / Default Cloud Model (\(routingSnapshot.defaultCloudModel))",
                            subtitle: "Follows Remote Routing Policy primary model automatically",
                            modelId: nil,
                            trust: trust
                        )

                        Text("Quick Top Models")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(trust.secondaryInk)
                            .padding(.top, 2)

                        ForEach(SettingsCloudModelCatalog.quickTopModels) { entry in
                            cloudModelSelectionRow(
                                title: entry.displayName,
                                subtitle: "\(entry.id) · \(entry.summary)",
                                modelId: entry.id,
                                trust: trust
                            )
                        }

                        // Level 2 Nested DisclosureGroup
                        DisclosureGroup(
                            "All Available Cloud Models by Series",
                            isExpanded: $isAllSeriesExpanded
                        ) {
                            VStack(alignment: .leading, spacing: 10) {
                                ForEach(SettingsCloudModelCatalog.seriesGroups) { group in
                                    // Level 3 Nested DisclosureGroup per Series
                                    DisclosureGroup(
                                        group.title,
                                        isExpanded: seriesExpansionBinding(for: group.title)
                                    ) {
                                        VStack(alignment: .leading, spacing: 6) {
                                            ForEach(group.models) { model in
                                                cloudModelSelectionRow(
                                                    title: model.displayName,
                                                    subtitle: "\(model.id) · \(model.summary)",
                                                    modelId: model.id,
                                                    trust: trust
                                                )
                                            }
                                        }
                                        .padding(.top, 6)
                                    }
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(trust.primaryInk)
                                    .padding(10)
                                    .background(
                                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                                            .fill(trust.surfaceElevated)
                                    )
                                }
                            }
                            .padding(.top, 8)
                        }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                        .padding(.top, 4)
                    }
                    .padding(.top, 6)
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(trust.primaryInk)
                .tint(trust.cloudBlue)
            }
        }
        .vaultSurfaceCard(accentTone: isDeviceOnly ? .safetyGreen : .cloudBlue)
    }

    private func seriesExpansionBinding(for seriesTitle: String) -> Binding<Bool> {
        switch seriesTitle {
        case "Gemini 4 Series":
            return $isGemini4SeriesExpanded
        case "Gemini 3.8 & 3.5 Series":
            return $isGemini38And35SeriesExpanded
        case "Gemini 3 Preview Series":
            return $isGemini3PreviewSeriesExpanded
        default:
            return .constant(true)
        }
    }

    @ViewBuilder
    private func cloudModelSelectionRow(
        title: String,
        subtitle: String,
        modelId: String?,
        trust: TrustColors
    ) -> some View {
        let isSelected = (localSelectedCloudModelId == modelId)
        Button {
            localSelectedCloudModelId = modelId
            onSelectCloudModel?(modelId)
        } label: {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                    Text(subtitle)
                        .font(.caption2)
                        .foregroundStyle(trust.secondaryInk)
                }
                Spacer()
                if isSelected {
                    Image(systemName: "checkmark")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(trust.cloudBlue)
                }
            }
            .padding(10)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(isSelected ? trust.cloudBlueContainer : trust.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(isSelected ? trust.cloudBlueBorder : trust.outlineSubtle, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }

    // MARK: - 3. Remote Config Routing Status

    @ViewBuilder
    private func remoteConfigRoutingCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Remote Routing Policy", systemImage: "slider.horizontal.below.rectangle")
                    .font(.headline)
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                TrustBadgePill(
                    label: routingSnapshot.emergencyLocalOnly
                        ? "Kill-Switch ON"
                        : (routingSnapshot.cloudEnabled ? "Cloud Enabled" : "Cloud Disabled"),
                    tone: routingSnapshot.emergencyLocalOnly
                        ? .danger
                        : (routingSnapshot.cloudEnabled ? .cloudBlue : .vaultAmber)
                )
            }

            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], alignment: .leading, spacing: 8) {
                kvTile(label: "Default Cloud Model", value: routingSnapshot.defaultCloudModel, trust: trust)
                kvTile(label: "Advanced Model", value: routingSnapshot.advancedCloudModel, trust: trust)
                kvTile(label: "Lightweight Model", value: routingSnapshot.lightweightCloudModel, trust: trust)
                kvTile(
                    label: "Grounded Search",
                    value: routingSnapshot.searchEnabled ? "Allowed (when online)" : "Disabled",
                    trust: trust
                )
            }

            Divider().overlay(trust.outlineSubtle)

            Toggle(
                isOn: Binding(
                    get: { localUrlContextEnabled },
                    set: { enabled in
                        localUrlContextEnabled = enabled
                        onToggleUrlContext?(enabled)
                    }
                )
            ) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        Image(systemName: "link.badge.plus")
                            .foregroundStyle(trust.cloudBlue)
                        Text("URL & Public Link Grounding")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                    }
                    Text("Inspect verified public https:// links included in Hybrid Cloud prompts (rejects http://, private IPs, localhost, credentials, and Vault/Device-Only turns).")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }
            }
            .tint(trust.cloudBlue)
            .disabled(isDeviceOnly || emergencyLocalOnly || !routingSnapshot.cloudEnabled)
            .accessibilityIdentifier("settingsUrlContextToggle")

            Divider().overlay(trust.outlineSubtle)

            HStack {
                if isDeviceOnly {
                    Text("Turn off Device Only Shield to fetch updated Firebase Remote Config.")
                        .font(.caption2)
                        .foregroundStyle(trust.secondaryInk)
                } else if let fetchedAtMs = routingSnapshot.fetchedAtMs {
                    let date = Date(timeIntervalSince1970: Double(fetchedAtMs) / 1_000.0)
                    Text("Fetched \(SourceViewerSheet.shortTimestamp(formatUtcInstant(date)))")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(trust.secondaryInk)
                }

                Spacer()

                Button {
                    onRefreshRoutingPolicy()
                } label: {
                    HStack(spacing: 5) {
                        if isRefreshingRouting {
                            ProgressView().controlSize(.mini)
                        } else {
                            Image(systemName: "arrow.clockwise")
                        }
                        Text("Refresh Routing Policy")
                    }
                    .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .tint(trust.cloudBlue)
                .disabled(isDeviceOnly || isRefreshingRouting)
            }
        }
        .vaultSurfaceCard()
    }

    // MARK: - 4. PolicyEpochStore Profile Switcher

    @ViewBuilder
    private func profileEpochSwitcherCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Workspace Profile & Policy Epoch", systemImage: "person.2.badge.key.fill")
                    .font(.headline)
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                TrustBadgePill(
                    label: "Epoch \(policyEpoch)",
                    systemImage: "clock.badge.checkmark",
                    tone: .safetyGreen
                )
            }

            Text("Active Profile UUID: \(activeProfileId)")
                .font(.caption2.monospaced())
                .foregroundStyle(trust.secondaryInk)

            ForEach(WorkspaceProfilePreset.defaults) { preset in
                let isCurrent = (preset.id.caseInsensitiveCompare(activeProfileId) == .orderedSame)
                Button {
                    guard !isCurrent else { return }
                    do {
                        try onSwitchProfile(preset.id)
                        localProfileError = nil
                    } catch {
                        localProfileError = (error as? LocalizedError)?.errorDescription
                    }
                } label: {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(preset.name)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(trust.primaryInk)
                            Text(preset.subtitle)
                                .font(.caption2)
                                .foregroundStyle(trust.secondaryInk)
                        }
                        Spacer()
                        if isCurrent {
                            Image(systemName: "checkmark.circle.fill")
                                .foregroundStyle(trust.safetyGreen)
                        }
                    }
                    .padding(10)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(isCurrent ? trust.safetyGreenContainer : trust.surfaceElevated)
                    )
                }
                .buttonStyle(.plain)
            }

            HStack(spacing: 8) {
                TextField("Custom canonical UUID profile…", text: $customProfileUuidInput)
                    .font(.caption.monospaced())
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)

                Button("Switch") {
                    do {
                        try onSwitchProfile(customProfileUuidInput.trimmingCharacters(in: .whitespacesAndNewlines))
                        customProfileUuidInput = ""
                        localProfileError = nil
                    } catch {
                        localProfileError = (error as? LocalizedError)?.errorDescription ?? "Invalid canonical UUID."
                    }
                }
                .font(.caption.weight(.semibold))
                .buttonStyle(.bordered)
                .disabled(customProfileUuidInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }

            if let localProfileError {
                Text(localProfileError)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(trust.dangerRed)
            }
        }
        .vaultSurfaceCard()
    }

    // MARK: - 5. Key Usage Budget Health

    @ViewBuilder
    private func keyUsageBudgetCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("AES-256-GCM Key Usage Budget Health", systemImage: "gauge.with.dots.needle.33percent")
                .font(.headline)
                .foregroundStyle(trust.primaryInk)

            Text("Every encryption key enforces a durable hard cap of 2²⁴ (16,777,216) AES-GCM invocations to guarantee zero IV/nonce collision risk.")
                .font(.caption)
                .foregroundStyle(trust.secondaryInk)

            budgetRow(
                title: "Sealed Vault Key",
                state: vaultKeyBudget,
                emptyNote: "Unlock Sealed Vault once to inspect active Vault key budget.",
                trust: trust
            )

            budgetRow(
                title: "Normal Sync Key",
                state: syncKeyBudget,
                emptyNote: "No Normal-tier sync key provisioned yet.",
                trust: trust
            )
        }
        .vaultSurfaceCard()
    }

    @ViewBuilder
    private func budgetRow(
        title: String,
        state: KeyBudgetState?,
        emptyNote: String,
        trust: TrustColors
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                if let state {
                    TrustBadgePill(
                        label: state.accessMode == .writer ? "Writer" : "Read-Only",
                        tone: state.canEncrypt ? .safetyGreen : .vaultAmber
                    )
                }
            }

            if let state {
                let fraction = Double(state.usedInvocations) / Double(KeyUsageBudget.maxInvocationsPerKey)
                ProgressView(value: min(1.0, max(0.0, fraction)))
                    .tint(fraction > 0.85 ? trust.dangerRed : trust.safetyGreen)
                Text("\(state.usedInvocations) used · \(state.remainingInvocations) remaining (Key \(state.keyId.prefix(8)))")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(trust.secondaryInk)
            } else {
                Text(emptyNote)
                    .font(.caption2)
                    .foregroundStyle(trust.secondaryInk)
            }
        }
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(trust.surfaceElevated)
        )
    }

    // MARK: - 6. Wipe All Local Workspace Data

    @ViewBuilder
    private func destructiveWipeCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("Local Workspace Reset", systemImage: "trash.slash.fill")
                .font(.headline)
                .foregroundStyle(trust.dangerRed)

            Text("Erases all local SQLite tables, FTS5 indexes, content-addressed attachment blobs, Sealed Vault ciphertexts, and Keychain keys on this iPhone.")
                .font(.caption)
                .foregroundStyle(trust.secondaryInk)

            Button(role: .destructive) {
                showWipeConfirmation = true
            } label: {
                Label("Wipe All Local Workspace Data", systemImage: "trash.fill")
                    .font(.subheadline.weight(.bold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .tint(trust.dangerRed)
        }
        .vaultSurfaceCard(accentTone: .danger)
    }

    @ViewBuilder
    private func kvTile(label: String, value: String, trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(trust.secondaryInk)
            Text(value)
                .font(.caption.monospaced().weight(.medium))
                .foregroundStyle(trust.primaryInk)
                .lineLimit(1)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(8)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(trust.surfaceElevated)
        )
    }
}
