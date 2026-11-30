import Foundation
import SwiftUI
import VaultLensCrypto

/// Compact composer/header pill button toggling password-protected Local AI access to Sealed Vault items.
///
/// - When `isEnabled == false`: renders a compact `"Protected Docs"` capsule with `lock.shield` that opens
///   `ProtectedLocalAiAccessSheet` via `onRequestEnable()`.
/// - When `isEnabled == true`: renders a highlighted Vault-Amber + Safety-Green `"Protected AI · <window>"`
///   capsule that immediately revokes password-protected access via `onDisable()` on tap.
public struct ProtectedLocalAiPillButton: View {
    @Environment(\.colorScheme) private var colorScheme

    public let isEnabled: Bool
    public let remainingLabel: String?
    public let onRequestEnable: () -> Void
    public let onDisable: () -> Void

    public init(
        isEnabled: Bool,
        remainingLabel: String? = nil,
        onRequestEnable: @escaping () -> Void,
        onDisable: @escaping () -> Void
    ) {
        self.isEnabled = isEnabled
        self.remainingLabel = remainingLabel
        self.onRequestEnable = onRequestEnable
        self.onDisable = onDisable
    }

    private var resolvedWindowLabel: String {
        if let raw = remainingLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
            return raw
        }
        return "Session"
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        if isEnabled {
            Button {
                onDisable()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "lock.open.rotation")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(trust.vaultAmber)

                    Text("Protected AI · \(resolvedWindowLabel)")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                        .lineLimit(1)

                    Image(systemName: "checkmark.shield.fill")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(trust.safetyGreen)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(
                    Capsule(style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: [
                                    trust.vaultAmberContainer,
                                    trust.safetyGreenContainer,
                                ],
                                startPoint: .leading,
                                endPoint: .trailing
                            )
                        )
                )
                .overlay(
                    Capsule(style: .continuous)
                        .strokeBorder(trust.vaultAmberBorder, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Protected AI active (\(resolvedWindowLabel))")
            .accessibilityHint("Tap to immediately turn off password-protected Local AI access")
            .accessibilityIdentifier("protectedLocalAiPillButton")
        } else {
            Button {
                onRequestEnable()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "lock.shield")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trust.vaultAmber)

                    Text("Protected Docs")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                        .lineLimit(1)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(
                    Capsule(style: .continuous)
                        .fill(trust.surfaceElevated)
                )
                .overlay(
                    Capsule(style: .continuous)
                        .strokeBorder(trust.vaultAmberBorder.opacity(0.65), lineWidth: 1)
                )
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Protected Docs")
            .accessibilityHint("Opens password prompt to enable Local AI access to password-protected Vault items")
            .accessibilityIdentifier("protectedLocalAiPillButton")
        }
    }
}

/// Password-gated unlock sheet enabling On-Device Local AI to read and search password-protected
/// Vault notes, documents, and secrets for the current session or a bounded time window (`15 Minutes`, `1 Hour`)
/// while keeping Cloud AI 100% blocked from protected data.
public struct ProtectedLocalAiAccessSheet: View {
    public static let minimumNewPassphraseLength: Int = 10

    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    public let isVaultSetupComplete: Bool
    public let onUnlockAndEnable: (_ passphrase: String, _ duration: ProtectedLocalAiDuration, _ createVaultIfNeeded: Bool) throws -> Void
    public let onCancel: () -> Void

    @State private var selectedDuration: ProtectedLocalAiDuration = .currentSession
    @State private var passphraseInput: String = ""
    @State private var confirmPassphraseInput: String = ""
    @State private var revealPassphrase: Bool = false
    @State private var isSubmitting: Bool = false
    @State private var errorMessage: String?

    @FocusState private var focusedField: Field?

    private enum Field: Hashable {
        case passphrase
        case confirmPassphrase
    }

    public init(
        isVaultSetupComplete: Bool,
        onUnlockAndEnable: @escaping (_ passphrase: String, _ duration: ProtectedLocalAiDuration, _ createVaultIfNeeded: Bool) throws -> Void,
        onCancel: @escaping () -> Void
    ) {
        self.isVaultSetupComplete = isVaultSetupComplete
        self.onUnlockAndEnable = onUnlockAndEnable
        self.onCancel = onCancel
    }

    private var exceedsMaxBytes: Bool {
        passphraseInput.utf8.count > KeyDerivation.maxPasswordUtf8Bytes
    }

    private var isNewPassphraseTooShort: Bool {
        !isVaultSetupComplete && !passphraseInput.isEmpty && passphraseInput.count < Self.minimumNewPassphraseLength
    }

    private var hasConfirmMismatch: Bool {
        !isVaultSetupComplete && !confirmPassphraseInput.isEmpty && confirmPassphraseInput != passphraseInput
    }

    private var canSubmit: Bool {
        guard !isSubmitting, !passphraseInput.isEmpty, !exceedsMaxBytes else {
            return false
        }
        if isVaultSetupComplete {
            return true
        }
        return passphraseInput.count >= Self.minimumNewPassphraseLength
            && passphraseInput == confirmPassphraseInput
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    plainEnglishGuaranteesCard(trust: trust)

                    if let errorMessage, !errorMessage.isEmpty {
                        errorBannerCard(message: errorMessage, trust: trust)
                    }

                    durationPickerCard(trust: trust)

                    passwordEntryCard(trust: trust)
                }
                .padding(16)
            }
            .background(trust.canvasBackground.ignoresSafeArea())
            .navigationTitle("Protected Local AI")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        cancelAndDismiss()
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                decisionFooter(trust: trust)
            }
            .onAppear {
                focusedField = .passphrase
            }
            .onDisappear {
                clearSensitiveInputs()
            }
        }
    }

    // MARK: - Subviews

    @ViewBuilder
    private func plainEnglishGuaranteesCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                Image(systemName: "lock.shield.fill")
                    .font(.system(size: 24, weight: .bold))
                    .foregroundStyle(trust.vaultAmber)
                    .frame(width: 44, height: 44)
                    .background(
                        Circle()
                            .fill(trust.vaultAmberContainer)
                    )
                    .overlay(
                        Circle()
                            .strokeBorder(trust.vaultAmberBorder, lineWidth: 1)
                    )

                VStack(alignment: .leading, spacing: 3) {
                    Text("Unlock Protected Docs for Local AI")
                        .font(.headline)
                        .foregroundStyle(trust.primaryInk)

                    HStack(spacing: 6) {
                        TrustBadgePill(
                            label: "On-Device Only",
                            systemImage: "checkmark.shield.fill",
                            tone: .safetyGreen
                        )
                        TrustBadgePill(
                            label: "RAM-Only Index",
                            systemImage: "memorychip",
                            tone: .vaultAmber
                        )
                    }
                }
            }

            Divider()
                .overlay(trust.outlineSubtle)

            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "bolt.shield.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.vaultAmber)
                    .frame(width: 22, alignment: .center)

                VStack(alignment: .leading, spacing: 2) {
                    Text("Instant Millisecond Access")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(trust.primaryInk)
                    Text("Local AI can read and search all password-protected Vault notes, documents, and secrets without asking permission on every prompt.")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }
            }

            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "icloud.slash.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.safetyGreen)
                    .frame(width: 22, alignment: .center)

                VStack(alignment: .leading, spacing: 2) {
                    Text("Strict Cloud Isolation")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(trust.primaryInk)
                    Text("Cloud AI remains 100% blocked from accessing any password-protected data.")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }
            }
        }
        .vaultSurfaceCard(accentTone: .vaultAmber)
    }

    @ViewBuilder
    private func errorBannerCard(message: String, trust: TrustColors) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(trust.dangerRed)

            Text(message)
                .font(.caption.weight(.medium))
                .foregroundStyle(trust.dangerRed)
                .fixedSize(horizontal: false, vertical: true)

            Spacer(minLength: 4)

            Button {
                errorMessage = nil
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .foregroundStyle(trust.secondaryInk)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Dismiss error")
        }
        .vaultSurfaceCard(padding: 12, accentTone: .danger)
        .accessibilityIdentifier("protectedLocalAiErrorBanner")
    }

    @ViewBuilder
    private func durationPickerCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Access Window", systemImage: "timer")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(trust.primaryInk)
                Spacer()
            }

            Picker("Access Window", selection: $selectedDuration) {
                ForEach(ProtectedLocalAiDuration.allCases, id: \.self) { duration in
                    Text(duration.displayLabel)
                        .tag(duration)
                }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier("protectedLocalAiDurationPicker")

            Text(durationSummaryText(for: selectedDuration))
                .font(.caption)
                .foregroundStyle(trust.secondaryInk)
        }
        .vaultSurfaceCard()
    }

    @ViewBuilder
    private func passwordEntryCard(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(isVaultSetupComplete ? "Vault Password" : "Create Vault Password")
                .font(.subheadline.weight(.bold))
                .foregroundStyle(trust.primaryInk)

            if !isVaultSetupComplete {
                Text("You haven’t set a Vault password yet. Create one below (at least \(Self.minimumNewPassphraseLength) characters) to initialize your Sealed Vault and enable Protected Local AI right away.")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            }

            HStack(spacing: 8) {
                Group {
                    if revealPassphrase {
                        TextField(
                            isVaultSetupComplete ? "Enter Vault password" : "New Vault password (10+ characters)",
                            text: $passphraseInput
                        )
                        .focused($focusedField, equals: .passphrase)
                    } else {
                        SecureField(
                            isVaultSetupComplete ? "Enter Vault password" : "New Vault password (10+ characters)",
                            text: $passphraseInput
                        )
                        .focused($focusedField, equals: .passphrase)
                    }
                }
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.body)
                .submitLabel(isVaultSetupComplete ? .go : .next)
                .onSubmit {
                    if isVaultSetupComplete {
                        submitUnlockAndEnable()
                    } else {
                        focusedField = .confirmPassphrase
                    }
                }
                .onChange(of: passphraseInput) { _, newValue in
                    if !newValue.isEmpty, errorMessage != nil {
                        errorMessage = nil
                    }
                }
                .accessibilityIdentifier("protectedLocalAiPasswordField")

                Button {
                    revealPassphrase.toggle()
                } label: {
                    Image(systemName: revealPassphrase ? "eye.slash" : "eye")
                        .foregroundStyle(trust.secondaryInk)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(revealPassphrase ? "Hide password" : "Show password")
                .accessibilityIdentifier("protectedLocalAiToggleVisibilityButton")
            }
            .padding(10)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(trust.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(
                        (isNewPassphraseTooShort || exceedsMaxBytes) ? trust.vaultAmberBorder : trust.outlineSubtle,
                        lineWidth: 1
                    )
            )

            if !isVaultSetupComplete {
                HStack(spacing: 8) {
                    Group {
                        if revealPassphrase {
                            TextField("Confirm new Vault password", text: $confirmPassphraseInput)
                                .focused($focusedField, equals: .confirmPassphrase)
                        } else {
                            SecureField("Confirm new Vault password", text: $confirmPassphraseInput)
                                .focused($focusedField, equals: .confirmPassphrase)
                        }
                    }
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.body)
                    .submitLabel(.go)
                    .onSubmit {
                        submitUnlockAndEnable()
                    }
                    .onChange(of: confirmPassphraseInput) { _, newValue in
                        if !newValue.isEmpty, errorMessage != nil {
                            errorMessage = nil
                        }
                    }
                    .accessibilityIdentifier("protectedLocalAiConfirmPasswordField")
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(
                            hasConfirmMismatch ? trust.dangerBorder : trust.outlineSubtle,
                            lineWidth: 1
                        )
                )

                if isNewPassphraseTooShort {
                    Text("Use at least \(Self.minimumNewPassphraseLength) characters (\(passphraseInput.count)/\(Self.minimumNewPassphraseLength)).")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(trust.vaultAmber)
                } else if !passphraseInput.isEmpty && !exceedsMaxBytes {
                    HStack(spacing: 4) {
                        Image(systemName: "checkmark.circle.fill")
                            .font(.caption2)
                            .foregroundStyle(trust.safetyGreen)
                        Text("Meets \(Self.minimumNewPassphraseLength)-character minimum.")
                            .font(.caption)
                            .foregroundStyle(trust.safetyGreen)
                    }
                }

                if hasConfirmMismatch {
                    Text("Passwords do not match.")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trust.dangerRed)
                }
            }

            if exceedsMaxBytes {
                Text("Password exceeds the \(KeyDerivation.maxPasswordUtf8Bytes)-byte maximum length.")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(trust.dangerRed)
            }
        }
        .vaultSurfaceCard()
    }

    @ViewBuilder
    private func decisionFooter(trust: TrustColors) -> some View {
        HStack(spacing: 12) {
            Button {
                cancelAndDismiss()
            } label: {
                Text("Cancel")
                    .font(.subheadline.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
            }
            .buttonStyle(.bordered)
            .tint(trust.secondaryInk)
            .disabled(isSubmitting)
            .accessibilityIdentifier("protectedLocalAiCancelButton")

            Button {
                submitUnlockAndEnable()
            } label: {
                HStack(spacing: 6) {
                    if isSubmitting {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        Image(systemName: "checkmark.shield.fill")
                    }
                    Text("Enable Protected Local AI")
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                }
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .tint(trust.vaultAmber)
            .disabled(!canSubmit)
            .accessibilityIdentifier("protectedLocalAiEnableButton")
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(.ultraThinMaterial)
        .overlay(alignment: .top) {
            Divider()
                .overlay(trust.outlineSubtle)
        }
    }

    // MARK: - Helpers

    private func durationSummaryText(for duration: ProtectedLocalAiDuration) -> String {
        switch duration {
        case .currentSession:
            return "Stays active for this session until you close VaultLens or tap the Protected AI pill to lock."
        case .fifteenMinutes:
            return "Automatically locks and zeroes decrypted Vault RAM after 15 minutes, or tap the pill anytime to lock early."
        case .oneHour:
            return "Automatically locks and zeroes decrypted Vault RAM after 1 hour, or tap the pill anytime to lock early."
        }
    }

    private func submitUnlockAndEnable() {
        guard !isSubmitting else { return }

        if !isVaultSetupComplete && passphraseInput.count < Self.minimumNewPassphraseLength {
            errorMessage = "Vault password must be at least \(Self.minimumNewPassphraseLength) characters."
            return
        }
        if !isVaultSetupComplete && passphraseInput != confirmPassphraseInput {
            errorMessage = "Vault passwords do not match."
            return
        }
        guard canSubmit else { return }

        let enteredPassphrase = passphraseInput
        let chosenDuration = selectedDuration
        let createVaultIfNeeded = !isVaultSetupComplete

        isSubmitting = true
        errorMessage = nil

        do {
            try onUnlockAndEnable(enteredPassphrase, chosenDuration, createVaultIfNeeded)
            isSubmitting = false
            clearSensitiveInputs()
            dismiss()
        } catch {
            isSubmitting = false
            passphraseInput = ""
            confirmPassphraseInput = ""
            if let cryptoError = error as? VaultCryptoError, cryptoError == .authenticationFailed {
                errorMessage = "Incorrect Vault password. Check your password and try again."
            } else if let localized = (error as? LocalizedError)?.errorDescription, !localized.isEmpty {
                errorMessage = localized
            } else {
                errorMessage = "Incorrect Vault password. Check your password and try again."
            }
        }
    }

    private func cancelAndDismiss() {
        clearSensitiveInputs()
        errorMessage = nil
        onCancel()
        dismiss()
    }

    private func clearSensitiveInputs() {
        passphraseInput = ""
        confirmPassphraseInput = ""
        revealPassphrase = false
    }
}
