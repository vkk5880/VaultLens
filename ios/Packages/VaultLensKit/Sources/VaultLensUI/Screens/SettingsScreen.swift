import Foundation
import SwiftUI
import VaultLensAI
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy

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
/// - Appearance picker (`System` / `Light` / `Dark` persisted in `app_settings`)
/// - `Device Only` default toggle (`DeviceOnlyState`)
/// - On-Device Apple Intelligence (`FoundationModels`) & Speech readiness card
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

    @State private var customProfileUuidInput: String = ""
    @State private var localProfileError: String?
    @State private var showWipeConfirmation: Bool = false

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
        onWipeAllLocalData: @escaping () -> Void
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

                appearanceAndShieldSection(trust: trust)

                onDeviceCapabilitiesCard(trust: trust)

                remoteConfigRoutingCard(trust: trust)

                profileEpochSwitcherCard(trust: trust)

                keyUsageBudgetCard(trust: trust)

                destructiveWipeCard(trust: trust)
            }
            .padding(16)
        }
        .background(trust.canvasBackground.ignoresSafeArea())
        .alert("Wipe All Local Workspace Data?", isPresented: $showWipeConfirmation) {
            Button("Cancel", role: .cancel) {}
            Button("Wipe Everything", role: .destructive) {
                onWipeAllLocalData()
            }
        } message: {
            Text("This permanently erases all local notes, CSV datasets, attachment blobs, chat threads, Sealed Vault records, sync outbox entries, and Keychain keys on this device.")
        }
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
                            : "Default ON on cold boot — blocks all Cloud AI, Grounded Search, Cloud Sync, and Remote Config requests."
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

    // MARK: - 2. On-Device Apple Intelligence & Speech Readiness

    @ViewBuilder
    private func onDeviceCapabilitiesCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("On-Device Intelligence & Speech", systemImage: "cpu.fill")
                .font(.headline)
                .foregroundStyle(trust.primaryInk)

            HStack(alignment: .top, spacing: 10) {
                Image(systemName: onDeviceAiStatus.isFoundationModelAvailable ? "apple.intelligence" : "checkmark.shield.fill")
                    .foregroundStyle(trust.safetyGreen)
                VStack(alignment: .leading, spacing: 2) {
                    Text("Apple FoundationModels")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                    Text(onDeviceAiStatus.displayLabel)
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }
                Spacer()
                TrustBadgePill(
                    label: onDeviceAiStatus.isFoundationModelAvailable ? "Ready" : "Offline RAG",
                    tone: .safetyGreen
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
