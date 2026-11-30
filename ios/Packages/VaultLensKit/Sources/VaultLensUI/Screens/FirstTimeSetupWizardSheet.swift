import Foundation
import SwiftUI
import UIKit
import VaultLensAI
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy
import VaultLensSync

/// Ordered steps in the guided first-time VaultLens setup sequence.
public enum FirstTimeSetupStep: Int, CaseIterable, Sendable, Equatable, Hashable, Identifiable {
    case aiRouting = 0
    case googleSync = 1
    case sealedVault = 2
    case appearanceReady = 3

    public var id: Int { rawValue }

    public var stepNumber: Int { rawValue + 1 }

    public static var totalSteps: Int { allCases.count }

    public var progressHeaderText: String {
        "Step \(stepNumber) of \(Self.totalSteps)"
    }

    public var isOptional: Bool {
        switch self {
        case .aiRouting, .appearanceReady:
            return false
        case .googleSync, .sealedVault:
            return true
        }
    }

    public var requirementBadgeText: String {
        isOptional ? "Optional — Can Skip" : "Recommended — Pre-configured"
    }

    public var requirementBadgeTone: TrustBadgeTone {
        switch self {
        case .aiRouting, .appearanceReady:
            return .safetyGreen
        case .googleSync:
            return .cloudBlue
        case .sealedVault:
            return .vaultAmber
        }
    }

    public var title: String {
        switch self {
        case .aiRouting:
            return "AI Routing & Built-In AI Check"
        case .googleSync:
            return "Google Account & Encrypted Sync"
        case .sealedVault:
            return "Sealed Vault Protection"
        case .appearanceReady:
            return "Appearance & Ready to Launch"
        }
    }

    public var subtitle: String {
        switch self {
        case .aiRouting:
            return "Auto (Hybrid Cloud + On-Device) is pre-configured so VaultLens works immediately on every iPhone and iPad."
        case .googleSync:
            return "Sign in with Google to synchronize end-to-end encrypted Normal-tier notes across your devices, or skip anytime."
        case .sealedVault:
            return "Create a local-only AES-256-GCM Sealed Vault passphrase for sensitive secrets that never leave this device."
        case .appearanceReady:
            return "Choose your preferred color theme and review your privacy & AI posture before launching VaultLens."
        }
    }

    public var systemImage: String {
        switch self {
        case .aiRouting:
            return "sparkles"
        case .googleSync:
            return "person.crop.circle.badge.checkmark"
        case .sealedVault:
            return "lock.shield.fill"
        case .appearanceReady:
            return "checkmark.seal.fill"
        }
    }
}

/// Guided 4-step First-Time Setup modal sheet (`NavigationStack`) walking new users through:
/// - **Step 0 (`Step 1 of 4`)**: AI Routing (`Auto` default vs `Device Only Shield`), live iOS Built-in AI readiness,
///   and preferred Cloud Gemini model selection (`Recommended — Pre-configured`).
/// - **Step 1 (`Step 2 of 4`)**: Google Sign-In & Normal-tier E2EE Cloud Sync opt-in (`Optional — Can Skip`).
/// - **Step 2 (`Step 3 of 4`)**: Sealed Vault passphrase (`>= 10` characters) & Face ID / Touch ID enrollment (`Optional — Can Skip`).
/// - **Step 3 (`Step 4 of 4`)**: `AppThemePreference` (`System` / `Light` / `Dark`), configuration summary, and launch CTA.
public struct FirstTimeSetupWizardSheet: View {
    @Environment(\.colorScheme) private var colorScheme

    public static let minimumVaultPassphraseLength = 10

    public let initialStep: Int
    public let isDeviceOnly: Bool
    public let emergencyLocalOnly: Bool
    public let onDeviceAiStatus: OnDeviceAiStatus
    public let routingSnapshot: CloudRoutingSnapshot
    public let selectedCloudModelId: String?
    public let isGoogleSignedIn: Bool
    public let googleAccountLabel: String?
    public let isSyncOptIn: Bool
    public let isVaultSetupComplete: Bool
    public let biometryKind: VaultBiometryKind
    public let isBiometricUnlockAvailable: Bool
    public let themePreference: AppThemePreference
    public let statusMessage: String?

    public let onToggleDeviceOnly: (Bool) -> Void
    public let onSelectCloudModel: (String?) -> Void
    public let onSignInWithGoogle: () -> Void
    public let onSignOutGoogle: (() -> Void)?
    public let onToggleSyncOptIn: (Bool) -> Void
    public let onSetupVault: (_ passphrase: String, _ enrollBiometrics: Bool) throws -> Void
    public let onSelectTheme: (AppThemePreference) -> Void
    public let onSkipOrFinish: () -> Void

    @State private var currentStepIndex: Int
    @State private var localIsDeviceOnly: Bool
    @State private var localSelectedCloudModelId: String?
    @State private var localIsSyncOptIn: Bool
    @State private var localIsVaultSetupComplete: Bool
    @State private var localThemePreference: AppThemePreference

    @State private var vaultPassphraseInput: String = ""
    @State private var vaultConfirmPassphraseInput: String = ""
    @State private var revealVaultPassphrase: Bool = false
    @State private var enrollBiometricsOnSetup: Bool = false
    @State private var vaultSetupFeedback: String?
    @State private var vaultSetupError: String?

    public init(
        initialStep: Int = 0,
        isDeviceOnly: Bool = false,
        emergencyLocalOnly: Bool = false,
        onDeviceAiStatus: OnDeviceAiStatus = .localDeterministicFallback,
        routingSnapshot: CloudRoutingSnapshot = .defaultSnapshot,
        selectedCloudModelId: String? = nil,
        isGoogleSignedIn: Bool = false,
        googleAccountLabel: String? = nil,
        isSyncOptIn: Bool = false,
        isVaultSetupComplete: Bool = false,
        biometryKind: VaultBiometryKind = .none,
        isBiometricUnlockAvailable: Bool = true,
        themePreference: AppThemePreference = .system,
        statusMessage: String? = nil,
        onToggleDeviceOnly: @escaping (Bool) -> Void = { _ in },
        onSelectCloudModel: @escaping (String?) -> Void = { _ in },
        onSignInWithGoogle: @escaping () -> Void = {},
        onSignOutGoogle: (() -> Void)? = nil,
        onToggleSyncOptIn: @escaping (Bool) -> Void = { _ in },
        onSetupVault: @escaping (_ passphrase: String, _ enrollBiometrics: Bool) throws -> Void = { _, _ in },
        onSelectTheme: @escaping (AppThemePreference) -> Void = { _ in },
        onSkipOrFinish: @escaping () -> Void = {}
    ) {
        let clampedStep = min(max(0, initialStep), FirstTimeSetupStep.totalSteps - 1)
        self.initialStep = clampedStep
        self.isDeviceOnly = isDeviceOnly
        self.emergencyLocalOnly = emergencyLocalOnly
        self.onDeviceAiStatus = onDeviceAiStatus
        self.routingSnapshot = routingSnapshot
        self.selectedCloudModelId = selectedCloudModelId
        self.isGoogleSignedIn = isGoogleSignedIn
        self.googleAccountLabel = googleAccountLabel
        self.isSyncOptIn = isSyncOptIn
        self.isVaultSetupComplete = isVaultSetupComplete
        self.biometryKind = biometryKind
        self.isBiometricUnlockAvailable = isBiometricUnlockAvailable
        self.themePreference = themePreference
        self.statusMessage = statusMessage
        self.onToggleDeviceOnly = onToggleDeviceOnly
        self.onSelectCloudModel = onSelectCloudModel
        self.onSignInWithGoogle = onSignInWithGoogle
        self.onSignOutGoogle = onSignOutGoogle
        self.onToggleSyncOptIn = onToggleSyncOptIn
        self.onSetupVault = onSetupVault
        self.onSelectTheme = onSelectTheme
        self.onSkipOrFinish = onSkipOrFinish

        self._currentStepIndex = State(initialValue: clampedStep)
        self._localIsDeviceOnly = State(initialValue: isDeviceOnly)
        self._localSelectedCloudModelId = State(initialValue: selectedCloudModelId)
        self._localIsSyncOptIn = State(initialValue: isSyncOptIn)
        self._localIsVaultSetupComplete = State(initialValue: isVaultSetupComplete)
        self._localThemePreference = State(initialValue: themePreference)
    }

    @MainActor
    public init(
        viewModel: VaultLensWorkspaceViewModel,
        initialStep: Int = 0,
        selectedCloudModelId: String? = nil,
        onSelectCloudModel: @escaping (String?) -> Void = { _ in },
        onSkipOrFinish: @escaping () -> Void = {}
    ) {
        let resolvedAccountLabel: String? = {
            guard viewModel.syncScopeState.isSignedIn,
                  let account = viewModel.syncScopeState.account else {
                return nil
            }
            if let email = account.email, !email.isEmpty {
                return email
            }
            if let displayName = account.displayName, !displayName.isEmpty {
                return displayName
            }
            return account.uid
        }()

        self.init(
            initialStep: initialStep,
            isDeviceOnly: viewModel.isDeviceOnly,
            emergencyLocalOnly: viewModel.emergencyLocalOnly,
            onDeviceAiStatus: viewModel.onDeviceAiStatus,
            routingSnapshot: viewModel.routingSnapshot,
            selectedCloudModelId: selectedCloudModelId,
            isGoogleSignedIn: viewModel.syncScopeState.isSignedIn,
            googleAccountLabel: resolvedAccountLabel,
            isSyncOptIn: viewModel.syncScopeState.normalSyncOptIn,
            isVaultSetupComplete: viewModel.isVaultSetupComplete,
            biometryKind: viewModel.biometryKind,
            isBiometricUnlockAvailable: viewModel.isBiometricUnlockAvailable,
            themePreference: viewModel.themePreference,
            statusMessage: viewModel.settingsStatusMessage,
            onToggleDeviceOnly: { enabled in
                viewModel.setDeviceOnly(enabled)
            },
            onSelectCloudModel: onSelectCloudModel,
            onSignInWithGoogle: {
                let presenter = SyncHubScreen.activeRootViewController()
                Task { @MainActor in
                    await viewModel.signInToSyncWithGoogle(presentingViewController: presenter)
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
            onSkipOrFinish: onSkipOrFinish
        )
    }

    private var activeStep: FirstTimeSetupStep {
        FirstTimeSetupStep(rawValue: currentStepIndex) ?? .aiRouting
    }

    private var biometricToggleTitle: String {
        switch biometryKind {
        case .faceID, .touchID, .opticID:
            return "Enable \(biometryKind.displayLabel) Quick-Unlock"
        case .none:
            return "Enable Face ID / Touch ID Quick-Unlock"
        }
    }

    private var biometricToggleIcon: String {
        switch biometryKind {
        case .faceID, .touchID, .opticID:
            return biometryKind.systemImage
        case .none:
            return "faceid"
        }
    }

    private var effectiveCloudModelLabel: String {
        if let selected = localSelectedCloudModelId, CloudModelAllowlist.isAllowed(selected) {
            return SettingsCloudModelCatalog.displayTitle(for: selected)
        }
        return "Auto (\(SettingsCloudModelCatalog.displayTitle(for: routingSnapshot.defaultCloudModel)))"
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        NavigationStack {
            VStack(spacing: 0) {
                stepProgressHeader(trust: trust)

                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        stepTitleBanner(trust: trust)

                        if let statusMessage, !statusMessage.isEmpty {
                            HStack(spacing: 8) {
                                Image(systemName: "info.circle.fill")
                                    .foregroundStyle(trust.cloudBlue)
                                Text(statusMessage)
                                    .font(.caption.weight(.medium))
                                    .foregroundStyle(trust.primaryInk)
                                Spacer()
                            }
                            .vaultSurfaceCard(accentTone: .cloudBlue)
                        }

                        switch activeStep {
                        case .aiRouting:
                            stepZeroAiRoutingContent(trust: trust)
                        case .googleSync:
                            stepOneGoogleSyncContent(trust: trust)
                        case .sealedVault:
                            stepTwoSealedVaultContent(trust: trust)
                        case .appearanceReady:
                            stepThreeAppearanceReadyContent(trust: trust)
                        }
                    }
                    .padding(16)
                }

                bottomNavigationBar(trust: trust)
            }
            .background(trust.canvasBackground.ignoresSafeArea())
            .navigationTitle("Welcome to VaultLens")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Skip All") {
                        clearSensitiveVaultDrafts()
                        onSkipOrFinish()
                    }
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.secondaryInk)
                }
            }
        }
        .onChange(of: isDeviceOnly) { _, updated in
            localIsDeviceOnly = updated
        }
        .onChange(of: selectedCloudModelId) { _, updated in
            localSelectedCloudModelId = updated
        }
        .onChange(of: isSyncOptIn) { _, updated in
            localIsSyncOptIn = updated
        }
        .onChange(of: isVaultSetupComplete) { _, updated in
            localIsVaultSetupComplete = updated
        }
        .onChange(of: themePreference) { _, updated in
            localThemePreference = updated
        }
    }

    // MARK: - Step Progress Header & Requirement Badge

    @ViewBuilder
    private func stepProgressHeader(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(activeStep.progressHeaderText)
                    .font(.caption.weight(.bold).monospacedDigit())
                    .foregroundStyle(trust.primaryInk)

                Spacer()

                TrustBadgePill(
                    label: activeStep.requirementBadgeText,
                    systemImage: activeStep.isOptional ? "forward.end" : "checkmark.circle.fill",
                    tone: activeStep.requirementBadgeTone
                )
            }

            HStack(spacing: 6) {
                ForEach(FirstTimeSetupStep.allCases) { step in
                    let isReached = step.rawValue <= currentStepIndex
                    let isCurrent = step.rawValue == currentStepIndex
                    Button {
                        withAnimation(.easeInOut(duration: 0.2)) {
                            currentStepIndex = step.rawValue
                        }
                    } label: {
                        Capsule(style: .continuous)
                            .fill(
                                isCurrent
                                    ? trust.cloudBlue
                                    : (isReached ? trust.safetyGreen : trust.surfaceGrouped)
                            )
                            .frame(height: 6)
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("\(step.progressHeaderText): \(step.title)")
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .liquidGlassHeader()
    }

    @ViewBuilder
    private func stepTitleBanner(trust: TrustColors) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: activeStep.systemImage)
                .font(.system(size: 22, weight: .bold))
                .foregroundStyle(trust.style(for: activeStep.requirementBadgeTone).foreground)
                .frame(width: 44, height: 44)
                .background(
                    Circle()
                        .fill(trust.style(for: activeStep.requirementBadgeTone).background)
                )
                .overlay(
                    Circle()
                        .strokeBorder(trust.style(for: activeStep.requirementBadgeTone).border, lineWidth: 1)
                )

            VStack(alignment: .leading, spacing: 4) {
                Text(activeStep.title)
                    .font(.title3.weight(.bold))
                    .foregroundStyle(trust.primaryInk)
                Text(activeStep.subtitle)
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            }
        }
    }

    // MARK: - Step 0: AI Routing & Built-In AI Check

    @ViewBuilder
    private func stepZeroAiRoutingContent(trust: TrustColors) -> some View {
        // Default Auto Hybrid Banner
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Label("Auto (Hybrid Cloud + On-Device)", systemImage: "sparkles")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                TrustBadgePill(
                    label: localIsDeviceOnly ? "Custom: Device Only" : "Automatic Default",
                    tone: localIsDeviceOnly ? .safetyGreen : .cloudBlue
                )
            }

            Text("Every new VaultLens installation starts in Auto (Hybrid Cloud + On-Device) mode so you get fast local answers when available and approved Firebase Cloud Gemini intelligence for complex reasoning—while PII redaction consent and Sealed Vault isolation stay enforced at all times.")
                .font(.caption)
                .foregroundStyle(trust.secondaryInk)
        }
        .vaultSurfaceCard(accentTone: localIsDeviceOnly ? .safetyGreen : .cloudBlue)

        // Live iOS Built-in AI Readiness Card
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: onDeviceAiStatus.isFoundationModelAvailable ? "apple.intelligence" : "cpu")
                    .font(.title3)
                    .foregroundStyle(onDeviceAiStatus.isFoundationModelAvailable ? trust.safetyGreen : trust.vaultAmber)

                VStack(alignment: .leading, spacing: 4) {
                    Text("iOS Built-In AI Status")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(trust.primaryInk)

                    if onDeviceAiStatus.isFoundationModelAvailable {
                        TrustBadgePill(
                            label: "iOS Built-in AI Ready",
                            systemImage: "checkmark.seal.fill",
                            tone: .safetyGreen
                        )
                        Text("Apple FoundationModels is ready on this device. Auto mode blends zero-egress on-device generation with Firebase Cloud Gemini models.")
                            .font(.caption)
                            .foregroundStyle(trust.secondaryInk)
                    } else {
                        TrustBadgePill(
                            label: "On-Device AI Not Supported on This Device (Disabled)",
                            systemImage: "exclamationmark.shield",
                            tone: .vaultAmber
                        )
                        Text("On-device FoundationModels is unavailable on this hardware/OS (\(onDeviceAiStatus.displayLabel)). You don't need to configure anything—Auto mode seamlessly routes directly to Firebase Cloud Gemini models without bothering you, while offline FTS5 & exact Decimal CSV synthesis remain ready anytime.")
                            .font(.caption)
                            .foregroundStyle(trust.secondaryInk)
                    }
                }
            }
        }
        .vaultSurfaceCard(accentTone: onDeviceAiStatus.isFoundationModelAvailable ? .safetyGreen : .vaultAmber)

        // Device Only Shield Toggle OR Cloud Gemini Model Picker
        VStack(alignment: .leading, spacing: 12) {
            Toggle(
                isOn: Binding(
                    get: { localIsDeviceOnly },
                    set: { enabled in
                        localIsDeviceOnly = enabled
                        onToggleDeviceOnly(enabled)
                    }
                )
            ) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Device Only Shield")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                    Text(
                        emergencyLocalOnly
                            ? "Enforced by Remote Emergency Local-Only kill-switch."
                            : "Turn ON only if you want strict zero-network offline execution (blocks all Cloud AI, Search, and Sync)."
                    )
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
                }
            }
            .tint(trust.safetyGreen)
            .disabled(emergencyLocalOnly)

            if !localIsDeviceOnly {
                Divider().overlay(trust.outlineSubtle)

                VStack(alignment: .leading, spacing: 8) {
                    Text("Preferred Default Cloud Gemini Model")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)

                    Text("Choose Auto to follow Remote Routing Policy (\(routingSnapshot.defaultCloudModel)), or pin a preferred Gemini 3 / Gemini 4 model.")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)

                    wizardCloudModelRow(
                        title: "Auto / Default Cloud Model (\(routingSnapshot.defaultCloudModel))",
                        subtitle: "Recommended · Automatically selects balanced primary model",
                        modelId: nil,
                        trust: trust
                    )

                    ForEach(SettingsCloudModelCatalog.quickTopModels, id: \.id) { entry in
                        wizardCloudModelRow(
                            title: entry.displayName,
                            subtitle: "\(entry.id) · \(entry.summary)",
                            modelId: entry.id,
                            trust: trust
                        )
                    }
                }
            }
        }
        .vaultSurfaceCard()
    }

    @ViewBuilder
    private func wizardCloudModelRow(
        title: String,
        subtitle: String,
        modelId: String?,
        trust: TrustColors
    ) -> some View {
        let isSelected = (localSelectedCloudModelId == modelId)
        Button {
            localSelectedCloudModelId = modelId
            onSelectCloudModel(modelId)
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
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(trust.cloudBlue)
                } else {
                    Image(systemName: "circle")
                        .foregroundStyle(trust.outlineStrong)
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

    // MARK: - Step 1: Google Account & Encrypted Sync

    @ViewBuilder
    private func stepOneGoogleSyncContent(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Google Account & Normal-Tier E2EE Sync", systemImage: "icloud.and.arrow.up.fill")
                    .font(.headline)
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                TrustBadgePill(
                    label: isGoogleSignedIn ? "Signed In" : "Not Signed In",
                    tone: isGoogleSignedIn ? .cloudBlue : .neutral
                )
            }

            if localIsDeviceOnly {
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: "checkmark.shield.fill")
                        .foregroundStyle(trust.safetyGreen)
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Device Only Shield is currently ON.")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                        Text("Cloud Sync remains paused while Device Only is active. You can skip this step or switch back to Auto mode.")
                            .font(.caption2)
                            .foregroundStyle(trust.secondaryInk)
                    }
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.safetyGreenContainer)
                )
            }

            if isGoogleSignedIn {
                HStack(spacing: 10) {
                    Image(systemName: "person.crop.circle.fill.badge.checkmark")
                        .font(.title2)
                        .foregroundStyle(trust.cloudBlue)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(googleAccountLabel ?? "Signed in with Google")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                        Text("Google identity ready for client-side AES-256-GCM encrypted Normal-tier sync.")
                            .font(.caption2)
                            .foregroundStyle(trust.secondaryInk)
                    }
                    Spacer()
                }
                .padding(12)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.cloudBlueContainer)
                )

                Toggle(
                    isOn: Binding(
                        get: { localIsSyncOptIn },
                        set: { enabled in
                            localIsSyncOptIn = enabled
                            onToggleSyncOptIn(enabled)
                        }
                    )
                ) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Enable Encrypted Normal-Tier Sync")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                        Text("Synchronizes only Normal records explicitly marked for E2EE sync. Sealed Vault items never leave this device.")
                            .font(.caption)
                            .foregroundStyle(trust.secondaryInk)
                    }
                }
                .tint(trust.cloudBlue)
                .disabled(localIsDeviceOnly)

                if let onSignOutGoogle {
                    Button(role: .destructive) {
                        onSignOutGoogle()
                    } label: {
                        Label("Sign Out of Google", systemImage: "rectangle.portrait.and.arrow.right")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                }
            } else {
                Text("Sign in with Google if you want multi-device encrypted backup & sync for Normal-tier notes. VaultLens works 100% locally without an account.")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)

                Button {
                    onSignInWithGoogle()
                } label: {
                    Label("Sign in with Google", systemImage: "person.badge.key.fill")
                        .font(.subheadline.weight(.bold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(trust.cloudBlue)
                .disabled(localIsDeviceOnly)
            }

            Button {
                advanceStep()
            } label: {
                Label("Skip for Later", systemImage: "arrow.right.circle")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.bordered)
            .tint(trust.secondaryInk)
        }
        .vaultSurfaceCard(accentTone: isGoogleSignedIn ? .cloudBlue : nil)
    }

    // MARK: - Step 2: Sealed Vault Protection

    @ViewBuilder
    private func stepTwoSealedVaultContent(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Local-Only Sealed Vault", systemImage: "lock.shield.fill")
                    .font(.headline)
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                TrustBadgePill(
                    label: localIsVaultSetupComplete ? "Sealed Vault Ready" : "Not Yet Configured",
                    systemImage: localIsVaultSetupComplete ? "checkmark.shield.fill" : "lock.circle",
                    tone: localIsVaultSetupComplete ? .safetyGreen : .vaultAmber
                )
            }

            Text("Sealed Vault encrypts sensitive credentials and private notes with AES-256-GCM + PBKDF2-HMAC-SHA256 (600,000 iterations). Vault data never touches Cloud AI, Grounded Search, or Cloud Sync.")
                .font(.caption)
                .foregroundStyle(trust.secondaryInk)

            if let vaultSetupError, !vaultSetupError.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(trust.dangerRed)
                    Text(vaultSetupError)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(trust.dangerRed)
                    Spacer()
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.dangerContainer)
                )
            }

            if localIsVaultSetupComplete {
                HStack(spacing: 10) {
                    Image(systemName: "checkmark.seal.fill")
                        .font(.title2)
                        .foregroundStyle(trust.safetyGreen)
                    VStack(alignment: .leading, spacing: 3) {
                        Text("Sealed Vault Ready")
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(trust.primaryInk)
                        Text(vaultSetupFeedback ?? "Your master Sealed Vault key envelope is configured on this device.")
                            .font(.caption)
                            .foregroundStyle(trust.secondaryInk)
                    }
                    Spacer()
                }
                .padding(12)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.safetyGreenContainer)
                )
            } else {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text("Create Vault Passphrase (min \(Self.minimumVaultPassphraseLength) characters)")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                        Spacer()
                        Text("\(vaultPassphraseInput.count)/\(Self.minimumVaultPassphraseLength)+")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(
                                vaultPassphraseInput.count >= Self.minimumVaultPassphraseLength
                                    ? trust.safetyGreen
                                    : trust.secondaryInk
                            )
                    }

                    HStack(spacing: 8) {
                        Group {
                            if revealVaultPassphrase {
                                TextField("New Vault passphrase (10+ characters)", text: $vaultPassphraseInput)
                            } else {
                                SecureField("New Vault passphrase (10+ characters)", text: $vaultPassphraseInput)
                            }
                        }
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.subheadline)

                        Button {
                            revealVaultPassphrase.toggle()
                        } label: {
                            Image(systemName: revealVaultPassphrase ? "eye.slash" : "eye")
                                .foregroundStyle(trust.secondaryInk)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(revealVaultPassphrase ? "Hide passphrase" : "Show passphrase")
                    }
                    .padding(10)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(trust.surfaceElevated)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(trust.outlineSubtle, lineWidth: 1)
                    )

                    Group {
                        if revealVaultPassphrase {
                            TextField("Confirm Vault passphrase", text: $vaultConfirmPassphraseInput)
                        } else {
                            SecureField("Confirm Vault passphrase", text: $vaultConfirmPassphraseInput)
                        }
                    }
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.subheadline)
                    .padding(10)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(trust.surfaceElevated)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(
                                (!vaultConfirmPassphraseInput.isEmpty && vaultConfirmPassphraseInput != vaultPassphraseInput)
                                    ? trust.dangerBorder
                                    : trust.outlineSubtle,
                                lineWidth: 1
                            )
                    )

                    if !vaultPassphraseInput.isEmpty && vaultPassphraseInput.count < Self.minimumVaultPassphraseLength {
                        Text("Passphrase must be at least \(Self.minimumVaultPassphraseLength) characters.")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(trust.vaultAmber)
                    } else if !vaultConfirmPassphraseInput.isEmpty && vaultConfirmPassphraseInput != vaultPassphraseInput {
                        Text("Passphrases do not match.")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(trust.dangerRed)
                    }

                    Toggle(isOn: $enrollBiometricsOnSetup) {
                        VStack(alignment: .leading, spacing: 2) {
                            Label(biometricToggleTitle, systemImage: biometricToggleIcon)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(trust.primaryInk)
                            Text(
                                isBiometricUnlockAvailable
                                    ? "Wraps unlock secret in hardware-backed Keychain protected by biometrics."
                                    : "Biometrics not currently enrolled on this device; passphrase unlock remains active."
                            )
                            .font(.caption2)
                            .foregroundStyle(trust.secondaryInk)
                        }
                    }
                    .tint(trust.vaultAmber)
                    .disabled(!isBiometricUnlockAvailable)

                    let canCreateVault = vaultPassphraseInput.count >= Self.minimumVaultPassphraseLength &&
                        vaultPassphraseInput == vaultConfirmPassphraseInput

                    Button {
                        submitVaultSetup()
                    } label: {
                        Label("Create Sealed Vault", systemImage: "lock.shield.fill")
                            .font(.subheadline.weight(.bold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(trust.vaultAmber)
                    .disabled(!canCreateVault)
                }
            }

            Button {
                clearSensitiveVaultDrafts()
                advanceStep()
            } label: {
                Label("Skip for Later", systemImage: "arrow.right.circle")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.bordered)
            .tint(trust.secondaryInk)
        }
        .vaultSurfaceCard(accentTone: localIsVaultSetupComplete ? .safetyGreen : .vaultAmber)
    }

    // MARK: - Step 3: Appearance & Ready to Launch

    @ViewBuilder
    private func stepThreeAppearanceReadyContent(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("Appearance Theme", systemImage: "paintbrush.pointed.fill")
                .font(.headline)
                .foregroundStyle(trust.primaryInk)

            Picker(
                "Appearance",
                selection: Binding(
                    get: { localThemePreference },
                    set: { pref in
                        localThemePreference = pref
                        onSelectTheme(pref)
                    }
                )
            ) {
                ForEach(AppThemePreference.allCases) { pref in
                    Text(pref.title).tag(pref)
                }
            }
            .pickerStyle(.segmented)

            Text("Follows iOS system appearance by default, or locks Light / Dark semantic Trust Colors.")
                .font(.caption)
                .foregroundStyle(trust.secondaryInk)
        }
        .vaultSurfaceCard()

        VStack(alignment: .leading, spacing: 10) {
            Label("Configured Privacy & AI Posture Summary", systemImage: "shield.checkered")
                .font(.headline)
                .foregroundStyle(trust.primaryInk)

            summaryRow(
                label: "AI Routing Mode",
                value: localIsDeviceOnly ? "Device Only Shield (Offline)" : "Auto (Hybrid Cloud + On-Device)",
                tone: localIsDeviceOnly ? .safetyGreen : .cloudBlue,
                trust: trust
            )

            summaryRow(
                label: "Cloud Gemini Model",
                value: localIsDeviceOnly ? "Inactive (Device Only)" : effectiveCloudModelLabel,
                tone: localIsDeviceOnly ? .neutral : .cloudBlue,
                trust: trust
            )

            summaryRow(
                label: "iOS Built-In AI",
                value: onDeviceAiStatus.isFoundationModelAvailable
                    ? "iOS Built-in AI Ready"
                    : "Unsupported on Device (Auto -> Cloud)",
                tone: onDeviceAiStatus.isFoundationModelAvailable ? .safetyGreen : .vaultAmber,
                trust: trust
            )

            summaryRow(
                label: "Google E2EE Sync",
                value: isGoogleSignedIn
                    ? (localIsSyncOptIn ? "Signed In · Sync Enabled" : "Signed In · Local Only")
                    : "Skipped (Local Workspace)",
                tone: isGoogleSignedIn ? .cloudBlue : .neutral,
                trust: trust
            )

            summaryRow(
                label: "Sealed Vault",
                value: localIsVaultSetupComplete ? "Sealed Vault Ready" : "Skipped (Configure Anytime in Vault Tab)",
                tone: localIsVaultSetupComplete ? .safetyGreen : .neutral,
                trust: trust
            )

            summaryRow(
                label: "Appearance",
                value: localThemePreference.title,
                tone: .neutral,
                trust: trust
            )
        }
        .vaultSurfaceCard(accentTone: .safetyGreen)

        Button {
            clearSensitiveVaultDrafts()
            onSkipOrFinish()
        } label: {
            Label("Start Using VaultLens", systemImage: "arrow.right.circle.fill")
                .font(.headline.weight(.bold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
        }
        .buttonStyle(.borderedProminent)
        .tint(trust.safetyGreen)
    }

    @ViewBuilder
    private func summaryRow(
        label: String,
        value: String,
        tone: TrustBadgeTone,
        trust: TrustColors
    ) -> some View {
        HStack(spacing: 8) {
            Text(label)
                .font(.caption.weight(.medium))
                .foregroundStyle(trust.secondaryInk)
            Spacer()
            TrustBadgePill(label: value, tone: tone)
        }
    }

    // MARK: - Bottom Step Controls & Actions

    @ViewBuilder
    private func bottomNavigationBar(trust: TrustColors) -> some View {
        HStack(spacing: 12) {
            if currentStepIndex > 0 {
                Button {
                    withAnimation(.easeInOut(duration: 0.2)) {
                        currentStepIndex = max(0, currentStepIndex - 1)
                    }
                } label: {
                    Label("Back", systemImage: "chevron.left")
                        .font(.subheadline.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .tint(trust.secondaryInk)
            }

            Spacer()

            if activeStep != .appearanceReady {
                Button {
                    advanceStep()
                } label: {
                    HStack(spacing: 6) {
                        Text("Continue")
                        Image(systemName: "chevron.right")
                    }
                    .font(.subheadline.weight(.bold))
                }
                .buttonStyle(.borderedProminent)
                .tint(trust.cloudBlue)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(trust.surfaceCard)
        .overlay(alignment: .top) {
            Divider().overlay(trust.outlineSubtle)
        }
    }

    private func advanceStep() {
        withAnimation(.easeInOut(duration: 0.2)) {
            currentStepIndex = min(FirstTimeSetupStep.totalSteps - 1, currentStepIndex + 1)
        }
    }

    private func submitVaultSetup() {
        guard vaultPassphraseInput.count >= Self.minimumVaultPassphraseLength else {
            vaultSetupError = "Passphrase must be at least \(Self.minimumVaultPassphraseLength) characters."
            return
        }
        guard vaultPassphraseInput == vaultConfirmPassphraseInput else {
            vaultSetupError = "Passphrases do not match."
            return
        }

        do {
            let shouldEnrollBiometrics = isBiometricUnlockAvailable && enrollBiometricsOnSetup
            try onSetupVault(vaultPassphraseInput, shouldEnrollBiometrics)
            localIsVaultSetupComplete = true
            vaultSetupError = nil
            vaultSetupFeedback = shouldEnrollBiometrics
                ? "Sealed Vault initialized with \(biometricToggleTitle)."
                : "Sealed Vault initialized with master passphrase."
            clearSensitiveVaultDrafts()
        } catch {
            vaultSetupError = (error as? LocalizedError)?.errorDescription ?? error.localizedDescription
        }
    }

    private func clearSensitiveVaultDrafts() {
        vaultPassphraseInput = ""
        vaultConfirmPassphraseInput = ""
        revealVaultPassphrase = false
    }
}
