import Foundation
import SwiftUI
import VaultLensContracts
import VaultLensPolicy

/// Interactive PII & protected-source redaction diff sheet displaying scrubbed `[EMAIL_1]` / `[PHONE_1]` /
/// `[SECRET_1]` / `[URL_1]` / `[ID_1]` / `[REDACTED_1]` tokens from `RedactionEngine`, on-the-fly custom word
/// stripping, live `PublicQuestionGuard` validation, and `"Send Redacted to Cloud"` vs `"Keep Local Only"` choices.
public struct SanitizeConsentSheet: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    public let originalPrompt: String
    public let redactionResult: RedactionResult
    public let targetModelName: String
    public let customOmissions: [String]
    public let isProtectedSourceRedaction: Bool
    public let protectedSourceLabel: String?
    public let onSendRedacted: (String) -> Void
    public let onKeepLocalOnly: () -> Void

    @State private var editableSanitizedPrompt: String
    @State private var revealOriginalPrompt: Bool = false
    @State private var extraCustomTerm: String = ""
    @State private var userAddedOmissions: [String] = []
    @State private var additionalScrubbedSpans: [RedactionSpan] = []

    public init(
        originalPrompt: String,
        redactionResult: RedactionResult,
        targetModelName: String = "gemini-4-neon",
        customOmissions: [String] = [],
        isProtectedSourceRedaction: Bool = false,
        protectedSourceLabel: String? = nil,
        onSendRedacted: @escaping (String) -> Void,
        onKeepLocalOnly: @escaping () -> Void
    ) {
        self.originalPrompt = originalPrompt
        self.redactionResult = redactionResult
        self.targetModelName = targetModelName
        self.customOmissions = customOmissions
        self.isProtectedSourceRedaction = isProtectedSourceRedaction
        self.protectedSourceLabel = protectedSourceLabel
        self.onSendRedacted = onSendRedacted
        self.onKeepLocalOnly = onKeepLocalOnly
        _editableSanitizedPrompt = State(initialValue: redactionResult.sanitizedText)
    }

    public init(
        originalPrompt: String,
        redactionResult: RedactionResult,
        targetModelName: String = "gemini-4-neon",
        customOmissions: [String] = [],
        onSendRedacted: @escaping (String) -> Void,
        onKeepLocalOnly: @escaping () -> Void,
        isProtectedSourceRedaction: Bool,
        protectedSourceLabel: String? = nil
    ) {
        self.init(
            originalPrompt: originalPrompt,
            redactionResult: redactionResult,
            targetModelName: targetModelName,
            customOmissions: customOmissions,
            isProtectedSourceRedaction: isProtectedSourceRedaction,
            protectedSourceLabel: protectedSourceLabel,
            onSendRedacted: onSendRedacted,
            onKeepLocalOnly: onKeepLocalOnly
        )
    }

    private var effectiveOmissions: [String] {
        customOmissions + userAddedOmissions
    }

    private var combinedRedactionSpans: [RedactionSpan] {
        redactionResult.redactions + additionalScrubbedSpans
    }

    private var utf8ByteCount: Int {
        editableSanitizedPrompt.utf8.count
    }

    private var violationReason: String? {
        PublicQuestionGuard.explainViolation(
            editableSanitizedPrompt,
            omissions: effectiveOmissions,
            maxUtf8Bytes: PublicQuestionGuard.maxChatPromptUtf8Bytes,
            allowPublicHttpsUrls: true
        )
    }

    private var canSendRedacted: Bool {
        violationReason == nil && !editableSanitizedPrompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var canStripCustomTerm: Bool {
        !extraCustomTerm.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && effectiveOmissions.count < PublicQuestionGuard.maxOmissions
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    bannerCard(trust: trust)

                    customStripBarSection(trust: trust)

                    redactedTokensSection(trust: trust)

                    outboundEditorSection(trust: trust)

                    originalDiffSection(trust: trust)
                }
                .padding(16)
            }
            .background(trust.canvasBackground.ignoresSafeArea())
            .navigationTitle(isProtectedSourceRedaction ? "Protected Redaction Preview" : "Review Redacted Prompt")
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

    // MARK: - Actions

    private func applyExtraCustomStrip() {
        let trimmed = String(
            extraCustomTerm
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .prefix(PublicQuestionGuard.maxOmissionChars)
        )
        guard !trimmed.isEmpty else { return }

        if !effectiveOmissions.contains(where: { $0.caseInsensitiveCompare(trimmed) == .orderedSame }),
           effectiveOmissions.count < PublicQuestionGuard.maxOmissions {
            userAddedOmissions.append(trimmed)
        }

        let scrubbed = RedactionEngine.redact(
            editableSanitizedPrompt,
            omissions: customOmissions + userAddedOmissions
        )
        editableSanitizedPrompt = scrubbed.sanitizedText
        if !scrubbed.redactions.isEmpty {
            additionalScrubbedSpans.append(contentsOf: scrubbed.redactions)
        }
        extraCustomTerm = ""
    }

    // MARK: - Sections

    @ViewBuilder
    private func bannerCard(trust: TrustColors) -> some View {
        let accentTone: TrustBadgeTone = isProtectedSourceRedaction ? .vaultAmber : .cloudBlue

        HStack(alignment: .top, spacing: 12) {
            Image(
                systemName: isProtectedSourceRedaction
                    ? "lock.doc.fill"
                    : "shield.lefthalf.filled.badge.checkmark"
            )
            .font(.title2)
            .foregroundStyle(isProtectedSourceRedaction ? trust.vaultAmber : trust.cloudBlue)

            VStack(alignment: .leading, spacing: 6) {
                if isProtectedSourceRedaction {
                    Text("Protected Content Stripped by Local AI — Review redacted preview before confirming Cloud send.")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(trust.primaryInk)

                    if let protectedSourceLabel,
                       !protectedSourceLabel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                        TrustBadgePill(
                            label: protectedSourceLabel,
                            systemImage: "lock.doc.fill",
                            tone: .vaultAmber
                        )
                    }

                    Text("Local AI stripped \(combinedRedactionSpans.count) sensitive span\(combinedRedactionSpans.count == 1 ? "" : "s") on-device before contacting \(targetModelName). Strip any extra terms below or keep execution strictly local.")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                } else {
                    Text("Sensitive Identifiers Scrubbed Locally")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(trust.primaryInk)
                    Text("VaultLens detected \(combinedRedactionSpans.count) sensitive token\(combinedRedactionSpans.count == 1 ? "" : "s") before contacting \(targetModelName). Placeholders stay in the cloud request and rehydrate locally on this device.")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }
            }
        }
        .vaultSurfaceCard(accentTone: accentTone)
    }

    @ViewBuilder
    private func customStripBarSection(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Label("Strip Additional Terms On-Device", systemImage: "scissors")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                if !userAddedOmissions.isEmpty {
                    TrustBadgePill(
                        label: "\(userAddedOmissions.count) added",
                        tone: .vaultAmber
                    )
                }
            }

            HStack(spacing: 8) {
                TextField(
                    "Add word/name to strip before sending…",
                    text: $extraCustomTerm
                )
                .font(.subheadline)
                .foregroundStyle(trust.primaryInk)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.done)
                .onSubmit {
                    applyExtraCustomStrip()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 9)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(trust.outlineSubtle, lineWidth: 1)
                )

                Button {
                    applyExtraCustomStrip()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "scissors")
                        Text("Strip")
                    }
                    .font(.subheadline.weight(.semibold))
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
                    .foregroundStyle(canStripCustomTerm ? Color.white : trust.secondaryInk)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(canStripCustomTerm ? trust.cloudBlue : trust.surfaceGrouped)
                    )
                }
                .buttonStyle(.plain)
                .disabled(!canStripCustomTerm)
                .accessibilityLabel("Strip custom word or name from outbound cloud payload")
            }

            if !userAddedOmissions.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(userAddedOmissions, id: \.self) { term in
                            HStack(spacing: 5) {
                                Image(systemName: "eye.slash.fill")
                                    .font(.caption2)
                                Text(term)
                                    .font(.caption.weight(.semibold))
                                    .lineLimit(1)
                                Button {
                                    userAddedOmissions.removeAll { $0 == term }
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .font(.caption)
                                        .foregroundStyle(trust.secondaryInk)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("Remove custom omission rule \(term)")
                            }
                            .foregroundStyle(trust.vaultAmber)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 5)
                            .background(
                                Capsule(style: .continuous)
                                    .fill(trust.vaultAmberContainer)
                            )
                            .overlay(
                                Capsule(style: .continuous)
                                    .strokeBorder(trust.vaultAmberBorder, lineWidth: 1)
                            )
                        }
                    }
                }
            }
        }
        .vaultSurfaceCard()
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
                    label: "\(combinedRedactionSpans.count) scrubbed",
                    systemImage: "eye.slash.fill",
                    tone: .safetyGreen
                )
            }

            if combinedRedactionSpans.isEmpty {
                Text("No automatic PII placeholders required.")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            } else {
                ForEach(Array(combinedRedactionSpans.enumerated()), id: \.offset) { _, span in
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
                let scrubbed = RedactionEngine.redact(
                    editableSanitizedPrompt,
                    omissions: customOmissions + userAddedOmissions
                ).sanitizedText
                onSendRedacted(scrubbed)
                dismiss()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "paperplane.fill")
                    Text("Send Redacted to Cloud")
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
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
