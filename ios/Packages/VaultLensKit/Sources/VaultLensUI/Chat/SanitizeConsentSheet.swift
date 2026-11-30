import Foundation
import SwiftUI
import VaultLensContracts
import VaultLensPolicy

/// Interactive PII redaction diff sheet displaying scrubbed `[EMAIL_1]` / `[PHONE_1]` / `[SECRET_1]` / `[URL_1]` / `[ID_1]`
/// tokens from `RedactionEngine`, live `PublicQuestionGuard` validation, and `"Send Redacted"` vs `"Keep Local Only"` choices.
public struct SanitizeConsentSheet: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    public let originalPrompt: String
    public let redactionResult: RedactionResult
    public let targetModelName: String
    public let customOmissions: [String]
    public let onSendRedacted: (String) -> Void
    public let onKeepLocalOnly: () -> Void

    @State private var editableSanitizedPrompt: String
    @State private var revealOriginalPrompt: Bool = false

    public init(
        originalPrompt: String,
        redactionResult: RedactionResult,
        targetModelName: String = "gemini-4-neon",
        customOmissions: [String] = [],
        onSendRedacted: @escaping (String) -> Void,
        onKeepLocalOnly: @escaping () -> Void
    ) {
        self.originalPrompt = originalPrompt
        self.redactionResult = redactionResult
        self.targetModelName = targetModelName
        self.customOmissions = customOmissions
        self.onSendRedacted = onSendRedacted
        self.onKeepLocalOnly = onKeepLocalOnly
        _editableSanitizedPrompt = State(initialValue: redactionResult.sanitizedText)
    }

    private var utf8ByteCount: Int {
        editableSanitizedPrompt.utf8.count
    }

    private var violationReason: String? {
        PublicQuestionGuard.explainViolation(
            editableSanitizedPrompt,
            omissions: customOmissions,
            maxUtf8Bytes: PublicQuestionGuard.maxChatPromptUtf8Bytes,
            allowPublicHttpsUrls: true
        )
    }

    private var canSendRedacted: Bool {
        violationReason == nil && !editableSanitizedPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    bannerCard(trust: trust)

                    redactedTokensSection(trust: trust)

                    outboundEditorSection(trust: trust)

                    originalDiffSection(trust: trust)
                }
                .padding(16)
            }
            .background(trust.canvasBackground.ignoresSafeArea())
            .navigationTitle("Review Redacted Prompt")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        dismiss()
                    }
                }
            }
            .safeAreaInset(edge: .bottom) {
                decisionFooter(trust: trust)
            }
        }
    }

    // MARK: - Sections

    @ViewBuilder
    private func bannerCard(trust: TrustColors) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: "shield.lefthalf.filled.badge.checkmark")
                .font(.title2)
                .foregroundStyle(trust.cloudBlue)

            VStack(alignment: .leading, spacing: 4) {
                Text("Sensitive Identifiers Scrubbed Locally")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(trust.primaryInk)
                Text("VaultLens detected \(redactionResult.redactions.count) sensitive token\(redactionResult.redactions.count == 1 ? "" : "s") before contacting \(targetModelName). Placeholders stay in the cloud request and rehydrate locally on this device.")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            }
        }
        .vaultSurfaceCard(accentTone: .cloudBlue)
    }

    @ViewBuilder
    private func redactedTokensSection(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Scrubbed Placeholders")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                TrustBadgePill(
                    label: "\(redactionResult.redactions.count) scrubbed",
                    systemImage: "eye.slash.fill",
                    tone: .safetyGreen
                )
            }

            if redactionResult.redactions.isEmpty {
                Text("No automatic PII placeholders required.")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            } else {
                ForEach(Array(redactionResult.redactions.enumerated()), id: \.offset) { _, span in
                    HStack(spacing: 10) {
                        Text(span.placeholder)
                            .font(.caption.monospaced().weight(.bold))
                            .foregroundStyle(trust.cloudBlue)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                            .background(
                                RoundedRectangle(cornerRadius: 6, style: .continuous)
                                    .fill(trust.cloudBlueContainer)
                            )

                        VStack(alignment: .leading, spacing: 2) {
                            Text(span.category)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(trust.primaryInk)
                            Text("Masked local preview: \(span.originalPreview)")
                                .font(.caption2.monospaced())
                                .foregroundStyle(trust.secondaryInk)
                        }
                        Spacer()
                    }
                    .padding(10)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(trust.surfaceElevated)
                    )
                }
            }
        }
        .vaultSurfaceCard()
    }

    @ViewBuilder
    private func outboundEditorSection(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Exact Outbound Cloud Payload")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.cloudBlue)
                Spacer()
                Text("\(utf8ByteCount) / \(PublicQuestionGuard.maxChatPromptUtf8Bytes) B")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(utf8ByteCount > PublicQuestionGuard.maxChatPromptUtf8Bytes ? trust.dangerRed : trust.secondaryInk)
            }

            TextEditor(text: $editableSanitizedPrompt)
                .font(.system(.subheadline, design: .monospaced))
                .frame(minHeight: 110)
                .padding(8)
                .scrollContentBackground(.hidden)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(violationReason == nil ? trust.cloudBlueBorder : trust.dangerBorder, lineWidth: 1)
                )

            if let violationReason {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(trust.dangerRed)
                    Text(violationReason)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(trust.dangerRed)
                }
            } else {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(trust.safetyGreen)
                    Text("Verified safe for \(targetModelName) cloud review.")
                        .font(.caption)
                        .foregroundStyle(trust.safetyGreen)
                }
            }
        }
        .vaultSurfaceCard(accentTone: violationReason == nil ? .cloudBlue : .danger)
    }

    @ViewBuilder
    private func originalDiffSection(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Toggle(isOn: $revealOriginalPrompt) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Reveal Unredacted Local Original")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                    Text("Stays strictly on-device; hidden by default to prevent shoulder-surfing.")
                        .font(.caption2)
                        .foregroundStyle(trust.secondaryInk)
                }
            }
            .tint(trust.vaultAmber)

            if revealOriginalPrompt {
                Text(originalPrompt)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(trust.primaryInk)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(trust.vaultAmberContainer.opacity(trust.isDark ? 0.5 : 0.7))
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(trust.vaultAmberBorder, lineWidth: 1)
                    )
            }
        }
        .vaultSurfaceCard(accentTone: .vaultAmber)
    }

    @ViewBuilder
    private func decisionFooter(trust: TrustColors) -> some View {
        HStack(spacing: 12) {
            Button {
                onKeepLocalOnly()
                dismiss()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "checkmark.shield.fill")
                    Text("Keep Local Only")
                }
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
            }
            .buttonStyle(.bordered)
            .tint(trust.safetyGreen)

            Button {
                let scrubbed = RedactionEngine.redact(editableSanitizedPrompt, omissions: customOmissions).sanitizedText
                onSendRedacted(scrubbed)
                dismiss()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "paperplane.fill")
                    Text("Send Redacted")
                }
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .tint(trust.cloudBlue)
            .disabled(!canSendRedacted)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(.ultraThinMaterial)
        .overlay(alignment: .top) {
            Divider().overlay(trust.outlineSubtle)
        }
    }
}
