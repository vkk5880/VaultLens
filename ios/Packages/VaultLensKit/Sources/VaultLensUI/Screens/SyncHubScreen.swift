import Foundation
import SwiftUI
import UIKit
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy
import VaultLensSync

/// Multi-device Normal-tier E2EE Cloud Sync Hub featuring:
/// - Honest status banner when `Device Only` is ON explaining Cloud Sync is paused until `Device Only` is turned OFF
/// - Google Sign-In card (`GoogleAuthAdapter` / `SyncAuthProviding`, resolving the active `UIWindowScene` root `UIViewController` on `@MainActor`)
/// - Normal-tier E2EE Sync Key provisioning/unlock card (`KeyProvisioning`), pending `DurableSyncOutbox` counter,
///   `"Sync Now (Push & Pull)"` button (`SyncEngine`), `RecoveryTransferSheet`, and `ConflictResolutionSheet`.
public struct SyncHubScreen: View {
    @Environment(\.colorScheme) private var colorScheme

    public let isDeviceOnly: Bool
    public let isVaultUnlocked: Bool
    public let scopeState: AccountScopeState
    public let isSyncKeyUnlocked: Bool
    public let syncKeyAccessMode: KeyAccessMode?
    public let activeSyncKeyId: String?
    public let pendingOutboxCount: Int
    public let conflicts: [SyncConflictItem]
    public let lastSyncSummary: SyncSummary?
    public let isSyncing: Bool
    public let statusMessage: String?

    @Binding public var showRecoverySheet: Bool
    @Binding public var showConflictSheet: Bool

    public let onToggleDeviceOnly: ((Bool) -> Void)?
    public let onSignInWithGoogle: (_ presentingViewController: UIViewController?) -> Void
    public let onSignOut: () -> Void
    public let onToggleNormalSyncOptIn: (Bool) -> Void
    public let onProvisionOrUnlockKey: (_ passphrase: String) -> Void
    public let onPromoteRecoveryKeyToWriter: (() -> Void)?
    public let onSyncNow: () -> Void
    public let onRevokeSync: () -> Void
    public let onGenerateRecoveryBundle: ((_ recoveryPassphrase: String) throws -> RecoveryTransferBundle)?
    public let onImportRecoveryPayload: (_ rawPayload: String, _ passphrase: String) throws -> Void
    public let onResolveConflict: (_ recordId: String, _ choice: SyncConflictResolutionChoice) -> Void

    @State private var syncPassphraseInput: String = ""
    @State private var showSyncPassphrase: Bool = false
    @State private var showRevokeConfirmation: Bool = false

    public init(
        isDeviceOnly: Bool,
        isVaultUnlocked: Bool = false,
        scopeState: AccountScopeState,
        isSyncKeyUnlocked: Bool,
        syncKeyAccessMode: KeyAccessMode? = nil,
        activeSyncKeyId: String? = nil,
        pendingOutboxCount: Int = 0,
        conflicts: [SyncConflictItem] = [],
        lastSyncSummary: SyncSummary? = nil,
        isSyncing: Bool = false,
        statusMessage: String? = nil,
        showRecoverySheet: Binding<Bool> = .constant(false),
        showConflictSheet: Binding<Bool> = .constant(false),
        onToggleDeviceOnly: ((Bool) -> Void)? = nil,
        onSignInWithGoogle: @escaping (_ presentingViewController: UIViewController?) -> Void,
        onSignOut: @escaping () -> Void,
        onToggleNormalSyncOptIn: @escaping (Bool) -> Void,
        onProvisionOrUnlockKey: @escaping (_ passphrase: String) -> Void,
        onPromoteRecoveryKeyToWriter: (() -> Void)? = nil,
        onSyncNow: @escaping () -> Void,
        onRevokeSync: @escaping () -> Void = {},
        onGenerateRecoveryBundle: ((_ recoveryPassphrase: String) throws -> RecoveryTransferBundle)? = nil,
        onImportRecoveryPayload: @escaping (_ rawPayload: String, _ passphrase: String) throws -> Void = { _, _ in },
        onResolveConflict: @escaping (_ recordId: String, _ choice: SyncConflictResolutionChoice) -> Void = { _, _ in }
    ) {
        self.isDeviceOnly = isDeviceOnly
        self.isVaultUnlocked = isVaultUnlocked
        self.scopeState = scopeState
        self.isSyncKeyUnlocked = isSyncKeyUnlocked
        self.syncKeyAccessMode = syncKeyAccessMode
        self.activeSyncKeyId = activeSyncKeyId
        self.pendingOutboxCount = pendingOutboxCount
        self.conflicts = conflicts
        self.lastSyncSummary = lastSyncSummary
        self.isSyncing = isSyncing
        self.statusMessage = statusMessage
        self._showRecoverySheet = showRecoverySheet
        self._showConflictSheet = showConflictSheet
        self.onToggleDeviceOnly = onToggleDeviceOnly
        self.onSignInWithGoogle = onSignInWithGoogle
        self.onSignOut = onSignOut
        self.onToggleNormalSyncOptIn = onToggleNormalSyncOptIn
        self.onProvisionOrUnlockKey = onProvisionOrUnlockKey
        self.onPromoteRecoveryKeyToWriter = onPromoteRecoveryKeyToWriter
        self.onSyncNow = onSyncNow
        self.onRevokeSync = onRevokeSync
        self.onGenerateRecoveryBundle = onGenerateRecoveryBundle
        self.onImportRecoveryPayload = onImportRecoveryPayload
        self.onResolveConflict = onResolveConflict
    }

    /// Resolves the topmost `UIViewController` of the foreground active `UIWindowScene` cleanly on `@MainActor`.
    @MainActor
    public static func activeRootViewController() -> UIViewController? {
        let windowScenes = UIApplication.shared.connectedScenes
            .compactMap { $0 as? UIWindowScene }
            .sorted { lhs, rhs in
                let lhsScore = lhs.activationState == .foregroundActive ? 0 : 1
                let rhsScore = rhs.activationState == .foregroundActive ? 0 : 1
                return lhsScore < rhsScore
            }

        guard let scene = windowScenes.first else { return nil }
        let rootWindow = scene.windows.first(where: \.isKeyWindow) ?? scene.windows.first
        guard var topController = rootWindow?.rootViewController else { return nil }
        while let presented = topController.presentedViewController {
            topController = presented
        }
        return topController
    }

    private var canRunOnlineSync: Bool {
        !isDeviceOnly &&
            !isVaultUnlocked &&
            scopeState.isSignedIn &&
            scopeState.normalSyncOptIn &&
            isSyncKeyUnlocked &&
            !isSyncing
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                headerRow(trust: trust)

                if isDeviceOnly {
                    deviceOnlyPausedBanner(trust: trust)
                } else if isVaultUnlocked {
                    vaultUnlockedPausedBanner(trust: trust)
                }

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

                googleAccountCard(trust: trust)

                keyProvisioningCard(trust: trust)

                outboxAndSyncExecutionCard(trust: trust)

                if !conflicts.isEmpty {
                    conflictBannerCard(trust: trust)
                }
            }
            .padding(16)
        }
        .background(trust.canvasBackground.ignoresSafeArea())
        .sheet(isPresented: $showRecoverySheet) {
            RecoveryTransferSheet(
                onGenerateBundle: onGenerateRecoveryBundle,
                onImportPayload: onImportRecoveryPayload,
                onClose: { showRecoverySheet = false }
            )
        }
        .sheet(isPresented: $showConflictSheet) {
            ConflictResolutionSheet(
                conflicts: conflicts,
                onResolve: onResolveConflict,
                onClose: { showConflictSheet = false }
            )
        }
        .alert("Revoke Cloud Sync & Clear Outbox?", isPresented: $showRevokeConfirmation) {
            Button("Cancel", role: .cancel) {}
            Button("Revoke Sync", role: .destructive) {
                onRevokeSync()
            }
        } message: {
            Text("This disables Normal-tier sync opt-in, clears pending outbox operations, and restores Device-Only protection.")
        }
    }

    // MARK: - Sections

    @ViewBuilder
    private func headerRow(trust: TrustColors) -> some View {
        HStack {
            VStack(alignment: .leading, spacing: 3) {
                Text("Encrypted Sync Hub")
                    .font(.title3.weight(.bold))
                    .foregroundStyle(trust.primaryInk)
                Text("End-to-end AES-256-GCM sync for opt-in Normal records · Vault records never leave this device")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            }
            Spacer()
            TrustBadgePill(
                label: isDeviceOnly ? "Paused (Device Only)" : (scopeState.normalSyncOptIn ? "Opt-In Active" : "Local"),
                systemImage: isDeviceOnly ? "checkmark.shield.fill" : "arrow.triangle.2.circlepath.icloud.fill",
                tone: isDeviceOnly ? .safetyGreen : .cloudBlue
            )
        }
    }

    @ViewBuilder
    private func deviceOnlyPausedBanner(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "checkmark.shield.fill")
                    .font(.title3)
                    .foregroundStyle(trust.safetyGreen)

                VStack(alignment: .leading, spacing: 4) {
                    Text("Cloud Sync Paused While Device Only Is ON")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(trust.primaryInk)
                    Text("Zero network bytes are transmitted while Device Only Shield is active. Turn off Device Only to sign in or synchronize Normal-tier ciphertext.")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }
            }

            if let onToggleDeviceOnly {
                Button {
                    onToggleDeviceOnly(false)
                } label: {
                    Label("Turn Off Device Only to Enable Sync", systemImage: "cloud.fill")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .tint(trust.cloudBlue)
            }
        }
        .vaultSurfaceCard(accentTone: .safetyGreen)
    }

    @ViewBuilder
    private func vaultUnlockedPausedBanner(trust: TrustColors) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "lock.open.fill")
                .font(.title3)
                .foregroundStyle(trust.vaultAmber)
            VStack(alignment: .leading, spacing: 4) {
                Text("Cloud Sync Paused While Vault Is Unlocked")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(trust.primaryInk)
                Text("Lock the Sealed Vault first so network activity stays strictly isolated from unlocked Vault keys.")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            }
        }
        .vaultSurfaceCard(accentTone: .vaultAmber)
    }

    @ViewBuilder
    private func googleAccountCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Google Sync Identity", systemImage: "person.crop.circle.badge.checkmark")
                    .font(.headline)
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                TrustBadgePill(
                    label: scopeState.isSignedIn ? "Signed In" : "Signed Out",
                    tone: scopeState.isSignedIn ? .cloudBlue : .neutral
                )
            }

            if let account = scopeState.account, scopeState.isSignedIn {
                VStack(alignment: .leading, spacing: 4) {
                    if let email = account.email {
                        Text(email)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                    } else if let name = account.displayName {
                        Text(name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                    }
                    Text("UID: \(account.uid) · Gen \(scopeState.accountGeneration)")
                        .font(.caption2.monospaced())
                        .foregroundStyle(trust.secondaryInk)
                    if let ns = scopeState.namespace {
                        Text("Sync Namespace: \(ns)")
                            .font(.caption2.monospaced())
                            .foregroundStyle(trust.secondaryInk)
                    }
                }

                Toggle(
                    isOn: Binding(
                        get: { scopeState.normalSyncOptIn },
                        set: { onToggleNormalSyncOptIn($0) }
                    )
                ) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Enable Normal-Tier Ciphertext Sync")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                        Text("Only Normal records marked Ciphertext Sync Opt-In are encrypted and uploaded.")
                            .font(.caption2)
                            .foregroundStyle(trust.secondaryInk)
                    }
                }
                .tint(trust.cloudBlue)
                .disabled(isDeviceOnly || isVaultUnlocked)

                Button(role: .destructive) {
                    onSignOut()
                } label: {
                    Label("Sign Out", systemImage: "rectangle.portrait.and.arrow.right")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
            } else {
                Text("Sign in with a non-anonymous Google account to enroll this iPhone for end-to-end encrypted Normal-tier sync.")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)

                Button {
                    let presenter = Self.activeRootViewController()
                    onSignInWithGoogle(presenter)
                } label: {
                    Label("Sign in with Google", systemImage: "person.badge.key.fill")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 4)
                }
                .buttonStyle(.borderedProminent)
                .tint(trust.cloudBlue)
                .disabled(isDeviceOnly || isVaultUnlocked)
            }
        }
        .vaultSurfaceCard()
    }

    @ViewBuilder
    private func keyProvisioningCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Normal-Tier E2EE Sync Key", systemImage: "key.icloud.fill")
                    .font(.headline)
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                if isSyncKeyUnlocked {
                    let isWriter = (syncKeyAccessMode == .writer)
                    TrustBadgePill(
                        label: isWriter ? "Writer Key Active" : "Read-Only Recovery",
                        systemImage: isWriter ? "checkmark.seal.fill" : "eye.fill",
                        tone: isWriter ? .safetyGreen : .vaultAmber
                    )
                } else {
                    TrustBadgePill(label: "Not Provisioned", tone: .neutral)
                }
            }

            if let keyId = activeSyncKeyId {
                Text("Active Key ID: \(keyId)")
                    .font(.caption2.monospaced())
                    .foregroundStyle(trust.secondaryInk)
            }

            if syncKeyAccessMode == .readOnlyRecovery, let onPromoteRecoveryKeyToWriter {
                HStack(spacing: 10) {
                    Text("Imported recovery keys default to Read-Only decrypt. Promote to Writer to encrypt outbound changes.")
                        .font(.caption)
                        .foregroundStyle(trust.vaultAmber)
                    Spacer()
                    Button("Promote to Writer") {
                        onPromoteRecoveryKeyToWriter()
                    }
                    .font(.caption.weight(.semibold))
                    .buttonStyle(.borderedProminent)
                    .tint(trust.vaultAmber)
                }
            }

            HStack(spacing: 8) {
                Group {
                    if showSyncPassphrase {
                        TextField("Sync key passphrase", text: $syncPassphraseInput)
                    } else {
                        SecureField("Sync key passphrase", text: $syncPassphraseInput)
                    }
                }
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.subheadline)

                Button {
                    showSyncPassphrase.toggle()
                } label: {
                    Image(systemName: showSyncPassphrase ? "eye.slash" : "eye")
                        .foregroundStyle(trust.secondaryInk)
                }
                .buttonStyle(.plain)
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

            HStack(spacing: 10) {
                Button {
                    let pass = syncPassphraseInput
                    syncPassphraseInput = ""
                    showSyncPassphrase = false
                    onProvisionOrUnlockKey(pass)
                } label: {
                    Label(
                        isSyncKeyUnlocked ? "Re-Unlock / Verify Key" : "Provision / Unlock Sync Key",
                        systemImage: "key.fill"
                    )
                    .font(.caption.weight(.semibold))
                }
                .buttonStyle(.borderedProminent)
                .tint(trust.safetyGreen)
                .disabled(!scopeState.isSignedIn || syncPassphraseInput.isEmpty)

                Button {
                    showRecoverySheet = true
                } label: {
                    Label("Recovery QR & JSON", systemImage: "qrcode")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .disabled(!scopeState.isSignedIn)
            }
        }
        .vaultSurfaceCard()
    }

    @ViewBuilder
    private func outboxAndSyncExecutionCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("Durable Sync Outbox & Transport", systemImage: "arrow.up.arrow.down.circle.fill")
                    .font(.headline)
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                Text("Device \(scopeState.deviceId.prefix(8))")
                    .font(.caption2.monospaced())
                    .foregroundStyle(trust.secondaryInk)
            }

            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                statTile(label: "Pending Outbox", value: "\(pendingOutboxCount)", tone: .neutral, trust: trust)
                statTile(
                    label: "Active Conflicts",
                    value: "\(conflicts.count)",
                    tone: conflicts.isEmpty ? .safetyGreen : .vaultAmber,
                    trust: trust
                )
                statTile(
                    label: "Last Pushed / Pulled",
                    value: lastSyncSummary.map { "\($0.pushedCount)↑ / \($0.pulledCount)↓" } ?? "—",
                    tone: .cloudBlue,
                    trust: trust
                )
            }

            if let summary = lastSyncSummary {
                Text("Last synced at \(SourceViewerSheet.shortTimestamp(summary.syncedAtIso))")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(trust.secondaryInk)
            }

            HStack(spacing: 10) {
                Button {
                    onSyncNow()
                } label: {
                    HStack(spacing: 6) {
                        if isSyncing {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "arrow.triangle.2.circlepath")
                        }
                        Text("Sync Now (Push & Pull)")
                            .fontWeight(.semibold)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 4)
                }
                .buttonStyle(.borderedProminent)
                .tint(trust.cloudBlue)
                .disabled(!canRunOnlineSync)

                Button(role: .destructive) {
                    showRevokeConfirmation = true
                } label: {
                    Text("Revoke")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .tint(trust.dangerRed)
            }
        }
        .vaultSurfaceCard()
    }

    @ViewBuilder
    private func conflictBannerCard(trust: TrustColors) -> some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(trust.vaultAmber)
            VStack(alignment: .leading, spacing: 2) {
                Text("\(conflicts.count) Sync Conflict\(conflicts.count == 1 ? "" : "s") Detected")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(trust.primaryInk)
                Text("Review and choose Keep Local or Accept Remote.")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            }
            Spacer()
            Button("Resolve") {
                showConflictSheet = true
            }
            .font(.caption.weight(.bold))
            .buttonStyle(.borderedProminent)
            .tint(trust.vaultAmber)
        }
        .vaultSurfaceCard(accentTone: .vaultAmber)
    }

    @ViewBuilder
    private func statTile(label: String, value: String, tone: TrustBadgeTone, trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(trust.secondaryInk)
                .lineLimit(1)
            Text(value)
                .font(.subheadline.monospacedDigit().weight(.bold))
                .foregroundStyle(trust.style(for: tone).foreground)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(10)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(trust.surfaceElevated)
        )
    }
}
