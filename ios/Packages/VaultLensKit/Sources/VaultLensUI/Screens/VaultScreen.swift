import Foundation
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import VaultLensContracts
import VaultLensCrypto
import VaultLensPolicy
import VaultLensStorage

/// `FileDocument` wrapper for exporting `.vaultlens.json` encrypted backup archives via `.fileExporter`.
public struct VaultBackupArchiveDocument: FileDocument, Sendable {
    public static var readableContentTypes: [UTType] {
        [.json, .plainText]
    }

    public var jsonText: String

    public init(jsonText: String) {
        self.jsonText = jsonText
    }

    public init(configuration: ReadConfiguration) throws {
        guard let data = configuration.file.regularFileContents,
              let decoded = String(data: data, encoding: .utf8) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        self.jsonText = decoded
    }

    public func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: Data(jsonText.utf8))
    }
}

public extension VaultBiometryKind {
    var displayLabel: String {
        switch self {
        case .faceID:
            return "Face ID"
        case .touchID:
            return "Touch ID"
        case .opticID:
            return "Optic ID"
        case .none:
            return "Biometrics"
        }
    }

    var systemImage: String {
        switch self {
        case .faceID:
            return "faceid"
        case .touchID:
            return "touchid"
        case .opticID:
            return "opticid"
        case .none:
            return "lock.circle"
        }
    }
}

/// Sealed Vault screen handling:
/// - **Locked state**: First-time passphrase setup (`KeyEnvelopeCodec.create` persisted in `app_settings`)
///   OR passphrase unlock + Face ID / Touch ID quick-unlock (`VaultKeychainBiometrics`).
/// - **Unlocked state**: Vault Gold header with `"Lock Vault Now"` button, RAM-only `VaultRamSearchIndex`
///   search bar, `VaultUnlockedItem` secrets & notes (tap to reveal secret + explicit confirmation before
///   clipboard copy via `SafeContentPolicy.evaluateClipboardCopy`), `"Add Vault Secret"` sheet,
///   `"Restore to Normal"` 4-stage transition, and `.vaultlens.json` archive Export & Import (`VaultBackupArchiveCodec`).
public struct VaultScreen: View {
    @Environment(\.colorScheme) private var colorScheme

    @Binding public var searchQuery: String

    public let isVaultSetupComplete: Bool
    public let isVaultUnlocked: Bool
    public let isVaultReadOnly: Bool
    public let isDeviceOnly: Bool
    public let biometryKind: VaultBiometryKind
    public let isBiometricUnlockAvailable: Bool
    public let isBiometricEnrolled: Bool
    public let items: [VaultUnlockedItem]
    public let revealedSecretIds: Set<String>
    public let activeTransitionStage: TransitionStage?
    public let statusMessage: String?
    public let errorMessage: String?

    public let onSetupVault: (_ passphrase: String, _ enrollBiometrics: Bool) throws -> Void
    public let onUnlockWithPassphrase: (_ passphrase: String) throws -> Void
    public let onUnlockWithBiometrics: () async throws -> Void
    public let onEnrollBiometrics: (() throws -> Void)?
    public let onLockVaultNow: () -> Void
    public let onRevealSecret: (String) -> Void
    public let onHideSecret: (String) -> Void
    public let onCopyConfirmed: (VaultUnlockedItem) -> ClipboardTransferDecision
    public let onAddVaultSecret: (_ title: String, _ secretValue: String, _ kind: RecordKind, _ tags: [String]) throws -> Void
    public let onCreateVaultNote: (() -> Void)?
    public let onEditVaultNote: ((VaultUnlockedItem) -> Void)?
    public let onRestoreToNormal: (String) -> Void
    public let onDeleteVaultItem: (String) -> Void
    public let onExportArchive: (_ archivePassphrase: String) throws -> String
    public let onImportArchive: (_ jsonString: String, _ archivePassphrase: String) throws -> Int

    // Sensitive transient UI state (cleared immediately when Vault locks)
    @State private var passphraseInput: String = ""
    @State private var confirmPassphraseInput: String = ""
    @State private var revealPassphraseText: Bool = false
    @State private var enrollBiometricsOnSetup: Bool = false
    @State private var isBusyUnlocking: Bool = false
    @State private var localActionFeedback: String?
    @State private var localActionError: String?

    // Add Secret Sheet
    @State private var showAddSecretSheet: Bool = false
    @State private var newItemTitle: String = ""
    @State private var newItemSecretValue: String = ""
    @State private var newItemKind: RecordKind = .secret
    @State private var newItemTagsText: String = ""

    // Confirmations
    @State private var pendingClipboardCopyItem: VaultUnlockedItem?
    @State private var pendingRestoreItem: VaultUnlockedItem?
    @State private var pendingDeleteItem: VaultUnlockedItem?

    // Archive Export & Import
    @State private var showExportPassphraseSheet: Bool = false
    @State private var archiveExportPassphrase: String = ""
    @State private var exportedArchiveDocument: VaultBackupArchiveDocument?
    @State private var showFileExporter: Bool = false

    @State private var showArchiveFileImporter: Bool = false
    @State private var importedRawArchiveJson: String?
    @State private var archiveImportPassphrase: String = ""

    public init(
        searchQuery: Binding<String>,
        isVaultSetupComplete: Bool,
        isVaultUnlocked: Bool,
        isVaultReadOnly: Bool = false,
        isDeviceOnly: Bool = true,
        biometryKind: VaultBiometryKind = .none,
        isBiometricUnlockAvailable: Bool = false,
        isBiometricEnrolled: Bool = false,
        items: [VaultUnlockedItem] = [],
        revealedSecretIds: Set<String> = [],
        activeTransitionStage: TransitionStage? = nil,
        statusMessage: String? = nil,
        errorMessage: String? = nil,
        onSetupVault: @escaping (_ passphrase: String, _ enrollBiometrics: Bool) throws -> Void,
        onUnlockWithPassphrase: @escaping (_ passphrase: String) throws -> Void,
        onUnlockWithBiometrics: @escaping () async throws -> Void = {},
        onEnrollBiometrics: (() throws -> Void)? = nil,
        onLockVaultNow: @escaping () -> Void,
        onRevealSecret: @escaping (String) -> Void = { _ in },
        onHideSecret: @escaping (String) -> Void = { _ in },
        onCopyConfirmed: @escaping (VaultUnlockedItem) -> ClipboardTransferDecision,
        onAddVaultSecret: @escaping (_ title: String, _ secretValue: String, _ kind: RecordKind, _ tags: [String]) throws -> Void,
        onCreateVaultNote: (() -> Void)? = nil,
        onEditVaultNote: ((VaultUnlockedItem) -> Void)? = nil,
        onRestoreToNormal: @escaping (String) -> Void = { _ in },
        onDeleteVaultItem: @escaping (String) -> Void = { _ in },
        onExportArchive: @escaping (_ archivePassphrase: String) throws -> String,
        onImportArchive: @escaping (_ jsonString: String, _ archivePassphrase: String) throws -> Int
    ) {
        self._searchQuery = searchQuery
        self.isVaultSetupComplete = isVaultSetupComplete
        self.isVaultUnlocked = isVaultUnlocked
        self.isVaultReadOnly = isVaultReadOnly
        self.isDeviceOnly = isDeviceOnly
        self.biometryKind = biometryKind
        self.isBiometricUnlockAvailable = isBiometricUnlockAvailable
        self.isBiometricEnrolled = isBiometricEnrolled
        self.items = items
        self.revealedSecretIds = revealedSecretIds
        self.activeTransitionStage = activeTransitionStage
        self.statusMessage = statusMessage
        self.errorMessage = errorMessage
        self.onSetupVault = onSetupVault
        self.onUnlockWithPassphrase = onUnlockWithPassphrase
        self.onUnlockWithBiometrics = onUnlockWithBiometrics
        self.onEnrollBiometrics = onEnrollBiometrics
        self.onLockVaultNow = onLockVaultNow
        self.onRevealSecret = onRevealSecret
        self.onHideSecret = onHideSecret
        self.onCopyConfirmed = onCopyConfirmed
        self.onAddVaultSecret = onAddVaultSecret
        self.onCreateVaultNote = onCreateVaultNote
        self.onEditVaultNote = onEditVaultNote
        self.onRestoreToNormal = onRestoreToNormal
        self.onDeleteVaultItem = onDeleteVaultItem
        self.onExportArchive = onExportArchive
        self.onImportArchive = onImportArchive
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        Group {
            if isVaultUnlocked {
                unlockedVaultContent(trust: trust)
            } else {
                lockedVaultContent(trust: trust)
            }
        }
        .background(trust.canvasBackground.ignoresSafeArea())
        .onChange(of: isVaultUnlocked) { _, unlocked in
            clearSensitiveInputs()
            if !unlocked {
                exportedArchiveDocument = nil
                showAddSecretSheet = false
                showExportPassphraseSheet = false
            }
        }
        .sheet(isPresented: $showAddSecretSheet) {
            addVaultSecretSheet(trust: trust)
                .presentationDetents([.medium, .large])
        }
        .sheet(isPresented: $showExportPassphraseSheet) {
            exportArchivePassphraseSheet(trust: trust)
                .presentationDetents([.medium])
        }
        .sheet(isPresented: Binding(
            get: { importedRawArchiveJson != nil },
            set: { if !$0 { importedRawArchiveJson = nil; archiveImportPassphrase = "" } }
        )) {
            importArchivePassphraseSheet(trust: trust)
                .presentationDetents([.medium])
        }
        .fileExporter(
            isPresented: $showFileExporter,
            document: exportedArchiveDocument,
            contentType: .json,
            defaultFilename: "vaultlens-backup\(VaultBackupArchiveCodec.fileExtension)"
        ) { result in
            switch result {
            case .success:
                localActionFeedback = "Encrypted .vaultlens.json backup archive exported."
            case .failure(let err):
                localActionError = err.localizedDescription
            }
        }
        .fileImporter(
            isPresented: $showArchiveFileImporter,
            allowedContentTypes: [.json, .plainText],
            allowsMultipleSelection: false
        ) { result in
            handleArchiveImportFile(result)
        }
        .alert(
            "Copy Protected Vault Item to Clipboard?",
            isPresented: Binding(
                get: { pendingClipboardCopyItem != nil },
                set: { if !$0 { pendingClipboardCopyItem = nil } }
            ),
            presenting: pendingClipboardCopyItem
        ) { item in
            Button("Cancel", role: .cancel) {
                pendingClipboardCopyItem = nil
            }
            Button("Copy to Clipboard") {
                pendingClipboardCopyItem = nil
                let decision = onCopyConfirmed(item)
                if decision.allowed {
                    localActionFeedback = decision.userMessage
                    localActionError = nil
                } else {
                    localActionError = decision.userMessage
                }
            }
        } message: { item in
            Text("Copying \"\(SafeContentPolicy.stripHtmlAndScripts(item.title))\" places decrypted text on the system clipboard where other apps could read it.")
        }
        .alert(
            "Restore Record to Normal Workspace?",
            isPresented: Binding(
                get: { pendingRestoreItem != nil },
                set: { if !$0 { pendingRestoreItem = nil } }
            ),
            presenting: pendingRestoreItem
        ) { item in
            Button("Cancel", role: .cancel) {
                pendingRestoreItem = nil
            }
            Button("Restore (Local-Only)") {
                pendingRestoreItem = nil
                onRestoreToNormal(item.id)
            }
        } message: { item in
            Text("\"\(SafeContentPolicy.stripHtmlAndScripts(item.title))\" will be unsealed into Normal Local-Only storage and indexed in local FTS5.")
        }
        .alert(
            "Delete Sealed Vault Item?",
            isPresented: Binding(
                get: { pendingDeleteItem != nil },
                set: { if !$0 { pendingDeleteItem = nil } }
            ),
            presenting: pendingDeleteItem
        ) { item in
            Button("Cancel", role: .cancel) {
                pendingDeleteItem = nil
            }
            Button("Delete Permanently", role: .destructive) {
                pendingDeleteItem = nil
                onDeleteVaultItem(item.id)
            }
        } message: { item in
            Text("Permanently remove \"\(SafeContentPolicy.stripHtmlAndScripts(item.title))\" from your Sealed Vault?")
        }
    }

    // MARK: - Locked State (Setup or Unlock)

    @ViewBuilder
    private func lockedVaultContent(trust: TrustColors) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(spacing: 12) {
                    Image(systemName: "lock.shield.fill")
                        .font(.system(size: 28, weight: .bold))
                        .foregroundStyle(trust.vaultAmber)
                        .frame(width: 52, height: 52)
                        .background(
                            Circle()
                                .fill(trust.vaultAmberContainer)
                        )
                        .overlay(
                            Circle()
                                .strokeBorder(trust.vaultAmberBorder, lineWidth: 1)
                        )

                    VStack(alignment: .leading, spacing: 4) {
                        Text(isVaultSetupComplete ? "Sealed Vault Is Locked" : "Initialize Sealed Vault")
                            .font(.title3.weight(.bold))
                            .foregroundStyle(trust.primaryInk)
                        Text("AES-256-GCM + PBKDF2-HMAC-SHA256 (600,000 iterations) · Zero plaintext on disk · Never enters Cloud AI or Cloud Sync.")
                            .font(.caption)
                            .foregroundStyle(trust.secondaryInk)
                    }
                }
                .vaultSurfaceCard(accentTone: .vaultAmber)

                if let banner = localActionError ?? errorMessage, !banner.isEmpty {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(trust.dangerRed)
                        Text(banner)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(trust.dangerRed)
                        Spacer()
                    }
                    .vaultSurfaceCard(accentTone: .danger)
                } else if let ok = localActionFeedback ?? statusMessage, !ok.isEmpty {
                    HStack(spacing: 8) {
                        Image(systemName: "checkmark.circle.fill")
                            .foregroundStyle(trust.safetyGreen)
                        Text(ok)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(trust.safetyGreen)
                        Spacer()
                    }
                    .vaultSurfaceCard(accentTone: .safetyGreen)
                }

                VStack(alignment: .leading, spacing: 12) {
                    Text(isVaultSetupComplete ? "Unlock with Vault Passphrase" : "Create Master Vault Passphrase")
                        .font(.headline)
                        .foregroundStyle(trust.primaryInk)

                    if !isVaultSetupComplete {
                        Text("Your passphrase wraps a random 256-bit DEK via KeyEnvelope v1. VaultLens never transmits or backs up your passphrase.")
                            .font(.caption)
                            .foregroundStyle(trust.secondaryInk)
                    }

                    HStack(spacing: 8) {
                        Group {
                            if revealPassphraseText {
                                TextField("Vault passphrase", text: $passphraseInput)
                            } else {
                                SecureField("Vault passphrase", text: $passphraseInput)
                            }
                        }
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.body)

                        Button {
                            revealPassphraseText.toggle()
                        } label: {
                            Image(systemName: revealPassphraseText ? "eye.slash" : "eye")
                                .foregroundStyle(trust.secondaryInk)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(revealPassphraseText ? "Hide passphrase" : "Show passphrase")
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

                    if !isVaultSetupComplete {
                        Group {
                            if revealPassphraseText {
                                TextField("Confirm Vault passphrase", text: $confirmPassphraseInput)
                            } else {
                                SecureField("Confirm Vault passphrase", text: $confirmPassphraseInput)
                            }
                        }
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.body)
                        .padding(10)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(trust.surfaceElevated)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(
                                    (!confirmPassphraseInput.isEmpty && confirmPassphraseInput != passphraseInput)
                                        ? trust.dangerBorder
                                        : trust.outlineSubtle,
                                    lineWidth: 1
                                )
                        )

                        if !confirmPassphraseInput.isEmpty && confirmPassphraseInput != passphraseInput {
                            Text("Passphrases do not match.")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(trust.dangerRed)
                        }

                        if isBiometricUnlockAvailable {
                            Toggle(isOn: $enrollBiometricsOnSetup) {
                                Label("Enable \(biometryKind.displayLabel) Quick-Unlock", systemImage: biometryKind.systemImage)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(trust.primaryInk)
                            }
                            .tint(trust.vaultAmber)
                        }
                    }

                    let canSubmit: Bool = {
                        guard !isBusyUnlocking, !passphraseInput.isEmpty else { return false }
                        if isVaultSetupComplete { return true }
                        return passphraseInput == confirmPassphraseInput
                    }()

                    HStack(spacing: 10) {
                        Button {
                            submitPassphraseAction()
                        } label: {
                            HStack(spacing: 6) {
                                if isBusyUnlocking {
                                    ProgressView().controlSize(.small)
                                } else {
                                    Image(systemName: "lock.open.fill")
                                }
                                Text(isVaultSetupComplete ? "Unlock Vault" : "Create & Unlock Vault")
                                    .fontWeight(.semibold)
                            }
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(trust.vaultAmber)
                        .disabled(!canSubmit)

                        if isVaultSetupComplete && isBiometricUnlockAvailable && isBiometricEnrolled {
                            Button {
                                triggerBiometricUnlock()
                            } label: {
                                Label(biometryKind.displayLabel, systemImage: biometryKind.systemImage)
                                    .font(.subheadline.weight(.semibold))
                                    .padding(.vertical, 6)
                            }
                            .buttonStyle(.bordered)
                            .tint(trust.vaultAmber)
                            .disabled(isBusyUnlocking)
                        }
                    }
                }
                .vaultSurfaceCard()
            }
            .padding(16)
        }
    }

    // MARK: - Unlocked State

    @ViewBuilder
    private func unlockedVaultContent(trust: TrustColors) -> some View {
        VStack(spacing: 0) {
            // Vault Gold Sticky Header
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    TrustBadgePill(
                        label: isVaultReadOnly ? "Vault Read-Only" : "Vault Unlocked",
                        systemImage: "lock.open.fill",
                        tone: .vaultAmber,
                        isProminent: true
                    )

                    TrustBadgePill(
                        label: "Cloud Isolated",
                        systemImage: "wifi.slash",
                        tone: .safetyGreen
                    )

                    Spacer()

                    if isBiometricUnlockAvailable && !isBiometricEnrolled, let onEnrollBiometrics {
                        Button {
                            do {
                                try onEnrollBiometrics()
                                localActionFeedback = "\(biometryKind.displayLabel) quick-unlock enrolled."
                                localActionError = nil
                            } catch {
                                localActionError = (error as? LocalizedError)?.errorDescription ?? "Unable to enroll biometrics."
                            }
                        } label: {
                            Label(biometryKind.displayLabel, systemImage: biometryKind.systemImage)
                                .font(.caption.weight(.semibold))
                        }
                        .buttonStyle(.bordered)
                        .tint(trust.vaultAmber)
                        .controlSize(.small)
                    }

                    Button {
                        onLockVaultNow()
                    } label: {
                        Label("Lock Vault Now", systemImage: "lock.fill")
                            .font(.caption.weight(.bold))
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(trust.vaultAmber)
                    .controlSize(.small)
                }

                // In-memory VaultRamSearchIndex search bar
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass")
                        .font(.subheadline)
                        .foregroundStyle(trust.vaultAmber)
                    TextField("Search unlocked Vault in RAM (zero disk index)…", text: $searchQuery)
                        .font(.subheadline)
                        .foregroundStyle(trust.primaryInk)
                    if !searchQuery.isEmpty {
                        Button {
                            searchQuery = ""
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .foregroundStyle(trust.secondaryInk)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.surfaceCard)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(trust.vaultAmberBorder, lineWidth: 1)
                )

                // Action Toolbar
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if !isVaultReadOnly {
                            Button {
                                newItemKind = .secret
                                showAddSecretSheet = true
                            } label: {
                                Label("Add Vault Secret", systemImage: "key.fill")
                                    .font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.borderedProminent)
                            .tint(trust.vaultAmber)
                            .controlSize(.small)

                            if let onCreateVaultNote {
                                Button {
                                    onCreateVaultNote()
                                } label: {
                                    Label("New Vault Note", systemImage: "square.and.pencil")
                                        .font(.caption.weight(.semibold))
                                }
                                .buttonStyle(.bordered)
                                .tint(trust.vaultAmber)
                                .controlSize(.small)
                            }
                        }

                        Button {
                            archiveExportPassphrase = ""
                            showExportPassphraseSheet = true
                        } label: {
                            Label("Export .vaultlens.json", systemImage: "square.and.arrow.up")
                                .font(.caption.weight(.semibold))
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)

                        if !isVaultReadOnly {
                            Button {
                                showArchiveFileImporter = true
                            } label: {
                                Label("Import .vaultlens.json", systemImage: "square.and.arrow.down")
                                    .font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }

                        if let doc = exportedArchiveDocument {
                            ShareLink(
                                item: doc.jsonText,
                                subject: Text("VaultLens Encrypted Backup"),
                                message: Text("Encrypted .vaultlens.json backup archive")
                            ) {
                                Label("Share Archive", systemImage: "paperplane")
                                    .font(.caption.weight(.semibold))
                            }
                            .buttonStyle(.bordered)
                            .tint(trust.vaultAmber)
                            .controlSize(.small)
                        }
                    }
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(trust.vaultAmberContainer.opacity(trust.isDark ? 0.55 : 0.75))
            .overlay(alignment: .bottom) {
                Divider().overlay(trust.vaultAmberBorder)
            }

            if let err = localActionError ?? errorMessage, !err.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(trust.dangerRed)
                    Text(err)
                        .font(.caption)
                        .foregroundStyle(trust.dangerRed)
                    Spacer()
                    Button {
                        localActionError = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(trust.secondaryInk)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(trust.dangerContainer)
            } else if let ok = localActionFeedback ?? statusMessage, !ok.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "checkmark.shield.fill")
                        .foregroundStyle(trust.vaultAmber)
                    Text(ok)
                        .font(.caption)
                        .foregroundStyle(trust.primaryInk)
                    Spacer()
                    Button {
                        localActionFeedback = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(trust.secondaryInk)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .background(trust.surfaceElevated)
            }

            if let stage = activeTransitionStage {
                TierTransitionStepperBanner(activeStage: stage)
                    .padding(.horizontal, 14)
                    .padding(.top, 10)
            }

            if items.isEmpty {
                VStack(spacing: 12) {
                    Spacer()
                    Image(systemName: "lock.doc.fill")
                        .font(.system(size: 36))
                        .foregroundStyle(trust.vaultAmber)
                    Text(searchQuery.isEmpty ? "No Vault Items Yet" : "No Matching Vault Items in RAM")
                        .font(.headline)
                        .foregroundStyle(trust.primaryInk)
                    Text("Add API keys, recovery codes, or confidential notes — or move records from Knowledge into your Sealed Vault.")
                        .font(.subheadline)
                        .foregroundStyle(trust.secondaryInk)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 28)
                    Spacer()
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        ForEach(items) { item in
                            unlockedItemCard(item, trust: trust)
                        }
                    }
                    .padding(14)
                }
            }
        }
    }

    @ViewBuilder
    private func unlockedItemCard(_ item: VaultUnlockedItem, trust: TrustColors) -> some View {
        let isSecret = (item.kind == .secret)
        let isRevealed = !isSecret || revealedSecretIds.contains(item.id)

        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: isSecret ? "key.fill" : "lock.doc.fill")
                    .foregroundStyle(trust.vaultAmber)
                Text(SafeContentPolicy.stripHtmlAndScripts(item.title))
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(trust.primaryInk)
                    .lineLimit(1)

                Spacer()

                TrustBadgePill(
                    label: isSecret ? "Secret" : item.kind.rawValue.capitalized,
                    systemImage: isSecret ? "eye.slash.fill" : "lock.shield.fill",
                    tone: .vaultAmber
                )
            }

            if isRevealed {
                Text(item.secretOrBody)
                    .font(isSecret ? .system(.subheadline, design: .monospaced) : .subheadline)
                    .foregroundStyle(trust.primaryInk)
                    .lineLimit(isSecret ? 6 : 5)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(trust.surfaceElevated)
                    )
            } else {
                HStack(spacing: 8) {
                    Text("••••••••••••••••••••")
                        .font(.system(.subheadline, design: .monospaced))
                        .foregroundStyle(trust.secondaryInk)
                    Spacer()
                    Text("Tap Reveal to view")
                        .font(.caption2)
                        .foregroundStyle(trust.vaultAmber)
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.surfaceElevated)
                )
                .onTapGesture {
                    onRevealSecret(item.id)
                }
            }

            HStack(spacing: 8) {
                if isSecret {
                    Button {
                        if isRevealed {
                            onHideSecret(item.id)
                        } else {
                            onRevealSecret(item.id)
                        }
                    } label: {
                        Label(isRevealed ? "Hide" : "Reveal", systemImage: isRevealed ? "eye.slash" : "eye")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .tint(trust.vaultAmber)
                    .controlSize(.mini)
                } else if let onEditVaultNote, !isVaultReadOnly {
                    Button {
                        onEditVaultNote(item)
                    } label: {
                        Label("Edit", systemImage: "pencil")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.mini)
                }

                Button {
                    pendingClipboardCopyItem = item
                } label: {
                    Label("Copy", systemImage: "doc.on.doc")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .controlSize(.mini)
                .disabled(isSecret && !isRevealed)

                if !isSecret && !isVaultReadOnly {
                    Button {
                        pendingRestoreItem = item
                    } label: {
                        Label("Restore to Normal", systemImage: "arrow.uturn.backward.circle")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .tint(trust.safetyGreen)
                    .controlSize(.mini)
                }

                Spacer()

                if !isVaultReadOnly {
                    Button(role: .destructive) {
                        pendingDeleteItem = item
                    } label: {
                        Image(systemName: "trash")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .tint(trust.dangerRed)
                    .controlSize(.mini)
                }
            }
        }
        .vaultSurfaceCard(accentTone: .vaultAmber)
    }

    // MARK: - Sheets

    @ViewBuilder
    private func addVaultSecretSheet(trust: TrustColors) -> some View {
        NavigationStack {
            Form {
                Section("Vault Item Type") {
                    Picker("Type", selection: $newItemKind) {
                        Text("Protected Secret").tag(RecordKind.secret)
                        Text("Sealed Vault Note").tag(RecordKind.note)
                    }
                    .pickerStyle(.segmented)
                }

                Section(newItemKind == .secret ? "Secret Details" : "Sealed Note Details") {
                    TextField("Title (e.g., Production API Key)", text: $newItemTitle)
                    if newItemKind == .secret {
                        SecureField("Secret value", text: $newItemSecretValue)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                    } else {
                        TextEditor(text: $newItemSecretValue)
                            .frame(minHeight: 120)
                    }
                    TextField("Optional comma-separated tags", text: $newItemTagsText)
                }
            }
            .navigationTitle(newItemKind == .secret ? "Add Vault Secret" : "Add Vault Note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        showAddSecretSheet = false
                        newItemTitle = ""
                        newItemSecretValue = ""
                        newItemTagsText = ""
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Seal & Save") {
                        let tags = newItemTagsText
                            .split(separator: ",")
                            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                            .filter { !$0.isEmpty }
                        do {
                            try onAddVaultSecret(
                                newItemTitle.trimmingCharacters(in: .whitespacesAndNewlines),
                                newItemSecretValue,
                                newItemKind,
                                tags
                            )
                            showAddSecretSheet = false
                            newItemTitle = ""
                            newItemSecretValue = ""
                            newItemTagsText = ""
                            localActionFeedback = "Sealed item into Vault."
                            localActionError = nil
                        } catch {
                            localActionError = (error as? LocalizedError)?.errorDescription ?? "Failed to seal Vault item."
                        }
                    }
                    .fontWeight(.bold)
                    .disabled(
                        newItemTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                        newItemSecretValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                    )
                }
            }
        }
    }

    @ViewBuilder
    private func exportArchivePassphraseSheet(trust: TrustColors) -> some View {
        NavigationStack {
            Form {
                Section {
                    Text("VaultLens wraps every exported record in a fresh PBKDF2-HMAC-SHA256 KeyEnvelope (.vaultlens.json). You will need this passphrase to restore the backup.")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)

                    SecureField("Backup archive passphrase", text: $archiveExportPassphrase)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text("Encrypt .vaultlens.json Backup Archive")
                }
            }
            .navigationTitle("Export Vault Archive")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        archiveExportPassphrase = ""
                        showExportPassphraseSheet = false
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save File") {
                        let pass = archiveExportPassphrase
                        archiveExportPassphrase = ""
                        showExportPassphraseSheet = false
                        do {
                            let encoded = try onExportArchive(pass)
                            exportedArchiveDocument = VaultBackupArchiveDocument(jsonText: encoded)
                            showFileExporter = true
                            localActionError = nil
                        } catch {
                            localActionError = (error as? LocalizedError)?.errorDescription ?? "Archive export failed."
                        }
                    }
                    .fontWeight(.bold)
                    .disabled(archiveExportPassphrase.isEmpty)
                }
            }
        }
    }

    @ViewBuilder
    private func importArchivePassphraseSheet(trust: TrustColors) -> some View {
        NavigationStack {
            Form {
                Section {
                    Text("Enter the passphrase used when this .vaultlens.json archive was created. Canary & AAD integrity are verified before any item enters your Vault.")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)

                    SecureField("Archive passphrase", text: $archiveImportPassphrase)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                } header: {
                    Text("Decrypt & Verify Backup Archive")
                }
            }
            .navigationTitle("Import Vault Archive")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        importedRawArchiveJson = nil
                        archiveImportPassphrase = ""
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Verify & Import") {
                        guard let rawJson = importedRawArchiveJson else { return }
                        let pass = archiveImportPassphrase
                        importedRawArchiveJson = nil
                        archiveImportPassphrase = ""
                        do {
                            let count = try onImportArchive(rawJson, pass)
                            localActionFeedback = "Imported \(count) verified Vault item\(count == 1 ? "" : "s")."
                            localActionError = nil
                        } catch {
                            localActionError = (error as? LocalizedError)?.errorDescription ?? "Archive verification failed."
                        }
                    }
                    .fontWeight(.bold)
                    .disabled(archiveImportPassphrase.isEmpty)
                }
            }
        }
    }

    // MARK: - Helpers

    private func submitPassphraseAction() {
        let entered = passphraseInput
        let enrollBio = enrollBiometricsOnSetup
        clearSensitiveInputs()
        isBusyUnlocking = true
        localActionError = nil

        do {
            if isVaultSetupComplete {
                try onUnlockWithPassphrase(entered)
            } else {
                try onSetupVault(entered, enrollBio)
            }
            isBusyUnlocking = false
        } catch {
            isBusyUnlocking = false
            localActionError = (error as? LocalizedError)?.errorDescription
                ?? "Vault passphrase verification failed."
        }
    }

    private func triggerBiometricUnlock() {
        isBusyUnlocking = true
        localActionError = nil
        Task { @MainActor in
            do {
                try await onUnlockWithBiometrics()
                isBusyUnlocking = false
            } catch {
                isBusyUnlocking = false
                localActionError = (error as? LocalizedError)?.errorDescription
                    ?? "\(biometryKind.displayLabel) unlock did not complete."
            }
        }
    }

    private func handleArchiveImportFile(_ result: Result<[URL], Error>) {
        guard case .success(let urls) = result, let url = urls.first else { return }
        let accessed = url.startAccessingSecurityScopedResource()
        defer {
            if accessed {
                url.stopAccessingSecurityScopedResource()
            }
        }
        guard let data = try? Data(contentsOf: url, options: [.mappedIfSafe]),
              let json = String(data: data, encoding: .utf8) else {
            localActionError = "Selected file is not a valid UTF-8 .vaultlens.json archive."
            return
        }
        archiveImportPassphrase = ""
        importedRawArchiveJson = json
    }

    private func clearSensitiveInputs() {
        passphraseInput = ""
        confirmPassphraseInput = ""
        revealPassphraseText = false
        archiveExportPassphrase = ""
        archiveImportPassphrase = ""
    }
}
