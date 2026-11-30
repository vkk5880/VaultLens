import Foundation
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import VaultLensAI
import VaultLensContracts
import VaultLensPolicy
import VaultLensTools

/// Privacy-governed hybrid chat composer card featuring:
/// - Privacy-filtered mode selector sheet (`Prefer On-Device`, `Only On-Device`, and—when `Device Only` is OFF
///   and Vault is locked—`Gemini Cloud (Auto)`, `Gemini 4 Neon`, `Gemini 4 Carbon`, `Gemini 3 Flash`, `Grounded Google Search`)
/// - `PhotosPicker` image attachment chip
/// - `.fileImporter` CSV / PDF / Markdown quick-ingest button
/// - On-device `OfflineSpeechController` voice dictation mic toggle
/// - Explicit helper reason banner whenever Send is disabled
public struct ChatComposerCard: View {
    @Environment(\.colorScheme) private var colorScheme

    @Binding public var draftText: String
    @Binding public var selectedModeId: String
    @Binding public var attachedImage: ComposerImageAttachment?

    public let isDeviceOnly: Bool
    public let isVaultUnlocked: Bool
    public let isGenerating: Bool
    public let modeOptions: [ComposerModeOption]
    public let speechController: OfflineSpeechController?
    public let externalSendDisabledReason: String?
    public let onSend: () -> Void
    public let onStop: () -> Void
    public let onIngestFileURL: ((URL) -> Void)?
    public let onIngestDocumentData: ((Data, String) -> Void)?

    @State private var showModeSelectorSheet: Bool = false
    @State private var showFileImporter: Bool = false
    @State private var selectedPhotoItem: PhotosPickerItem?
    @State private var isDictating: Bool = false
    @State private var speechFeedbackBanner: String?
    @State private var fallbackSpeechController: OfflineSpeechController?

    public init(
        draftText: Binding<String>,
        selectedModeId: Binding<String>,
        attachedImage: Binding<ComposerImageAttachment?> = .constant(nil),
        isDeviceOnly: Bool,
        isVaultUnlocked: Bool = false,
        isGenerating: Bool = false,
        modeOptions: [ComposerModeOption]? = nil,
        speechController: OfflineSpeechController? = nil,
        externalSendDisabledReason: String? = nil,
        onSend: @escaping () -> Void,
        onStop: @escaping () -> Void = {},
        onIngestFileURL: ((URL) -> Void)? = nil,
        onIngestDocumentData: ((Data, String) -> Void)? = nil
    ) {
        self._draftText = draftText
        self._selectedModeId = selectedModeId
        self._attachedImage = attachedImage
        self.isDeviceOnly = isDeviceOnly
        self.isVaultUnlocked = isVaultUnlocked
        self.isGenerating = isGenerating
        self.modeOptions = modeOptions ?? ComposerModeOption.privacyFilteredOptions(
            isDeviceOnly: isDeviceOnly,
            isVaultUnlocked: isVaultUnlocked
        )
        self.speechController = speechController
        self.externalSendDisabledReason = externalSendDisabledReason
        self.onSend = onSend
        self.onStop = onStop
        self.onIngestFileURL = onIngestFileURL
        self.onIngestDocumentData = onIngestDocumentData
    }

    private var visibleModes: [ComposerModeOption] {
        if isDeviceOnly || isVaultUnlocked {
            let localOnly = modeOptions.filter { !$0.requiresCloud }
            return localOnly.isEmpty
                ? ComposerModeOption.privacyFilteredOptions(isDeviceOnly: true, isVaultUnlocked: isVaultUnlocked)
                : localOnly
        }
        return modeOptions
    }

    private var activeMode: ComposerModeOption {
        if let exact = visibleModes.first(where: { $0.id == selectedModeId }) {
            return exact
        }
        return visibleModes.first ?? ComposerModeOption(
            id: ComposerModeOption.preferOnDeviceId,
            mode: .preferOnDevice,
            title: "Prefer On-Device",
            subtitle: "On-device privacy-first routing",
            badgeLabel: "On-Device",
            requiresCloud: false
        )
    }

    private var trimmedDraft: String {
        draftText.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Explicit reason explaining why Send is disabled (`nil` when Send is enabled).
    public var resolvedSendDisabledReason: String? {
        if let externalSendDisabledReason, !externalSendDisabledReason.isEmpty {
            return externalSendDisabledReason
        }
        if !activeMode.isAvailable {
            return activeMode.unavailableReason ?? "\(activeMode.title) is currently unavailable."
        }
        if (isDeviceOnly || isVaultUnlocked) && activeMode.requiresCloud {
            return isDeviceOnly
                ? "Cloud modes are blocked while Device Only Shield is ON. Select an On-Device mode."
                : "Cloud modes are blocked while Vault is unlocked."
        }
        if draftText.utf8.count > ContractBudgets.chatDraftLimit {
            return "Prompt exceeds the \(ContractBudgets.chatDraftLimit)-byte maximum length."
        }
        if activeMode.usesGroundedSearch && attachedImage != nil {
            return "Remove the photo attachment to run Grounded Google Search, or switch to Gemini Cloud."
        }
        if activeMode.usesGroundedSearch && !trimmedDraft.isEmpty {
            if let violation = PublicQuestionGuard.explainViolation(
                trimmedDraft,
                maxUtf8Bytes: PublicQuestionGuard.maxQuestionUtf8Bytes
            ) {
                return violation
            }
        }
        if trimmedDraft.isEmpty && attachedImage == nil {
            return "Enter a message or attach an image to enable Send."
        }
        return nil
    }

    private var canSend: Bool {
        !isGenerating && resolvedSendDisabledReason == nil
    }

    private static var supportedIngestTypes: [UTType] {
        var types: [UTType] = [
            .commaSeparatedText,
            .tabSeparatedText,
            .pdf,
            .plainText,
            .json,
        ]
        if let md = UTType(filenameExtension: "md") {
            types.append(md)
        }
        return types
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        VStack(alignment: .leading, spacing: 10) {
            if let image = attachedImage {
                attachedImageChip(image, trust: trust)
            }

            if isDictating {
                HStack(spacing: 6) {
                    Image(systemName: "waveform.circle.fill")
                        .foregroundStyle(trust.safetyGreen)
                    Text(isDeviceOnly ? "Listening strictly on-device — tap mic to finish" : "Listening — tap mic to finish")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trust.safetyGreen)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(
                    Capsule(style: .continuous)
                        .fill(trust.safetyGreenContainer)
                )
            }

            if let speechFeedbackBanner {
                HStack(spacing: 6) {
                    Image(systemName: "mic.slash.fill")
                        .foregroundStyle(trust.vaultAmber)
                    Text(speechFeedbackBanner)
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                    Spacer()
                    Button {
                        self.speechFeedbackBanner = nil
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(trust.secondaryInk)
                    }
                    .buttonStyle(.plain)
                }
            }

            // Text input field
            TextField(
                isDeviceOnly ? "Ask VaultLens privately on-device…" : "Ask VaultLens…",
                text: $draftText,
                axis: .vertical
            )
            .lineLimit(1...6)
            .font(.body)
            .foregroundStyle(trust.primaryInk)
            .padding(.horizontal, 4)

            // Explicit helper reason banner whenever Send is disabled
            if !isGenerating, let reason = resolvedSendDisabledReason {
                let isEmptyDraftHint = (trimmedDraft.isEmpty && attachedImage == nil && externalSendDisabledReason == nil)
                HStack(spacing: 6) {
                    Image(systemName: isEmptyDraftHint ? "info.circle" : "exclamationmark.triangle.fill")
                        .font(.caption)
                        .foregroundStyle(isEmptyDraftHint ? trust.secondaryInk : trust.vaultAmber)
                    Text(reason)
                        .font(.caption)
                        .foregroundStyle(isEmptyDraftHint ? trust.secondaryInk : trust.primaryInk)
                        .lineLimit(2)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(isEmptyDraftHint ? trust.surfaceElevated : trust.vaultAmberContainer)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(isEmptyDraftHint ? trust.outlineSubtle : trust.vaultAmberBorder, lineWidth: 1)
                )
            }

            // Bottom action row: Mode Pill + PhotosPicker + File Ingest + Voice Mic + Send/Stop
            HStack(spacing: 8) {
                modeSelectorPill(trust: trust)

                Spacer(minLength: 4)

                PhotosPicker(
                    selection: $selectedPhotoItem,
                    matching: .images,
                    photoLibrary: .shared()
                ) {
                    Image(systemName: "photo.on.rectangle.angled")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(trust.primaryInk)
                        .frame(width: 36, height: 36)
                        .background(Circle().fill(trust.surfaceElevated))
                }
                .accessibilityLabel("Attach photo")

                Button {
                    showFileImporter = true
                } label: {
                    Image(systemName: "doc.badge.plus")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(trust.primaryInk)
                        .frame(width: 36, height: 36)
                        .background(Circle().fill(trust.surfaceElevated))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Quick-ingest CSV, PDF, or Markdown file")

                Button {
                    Task { @MainActor in
                        await toggleVoiceDictation()
                    }
                } label: {
                    Image(systemName: isDictating ? "mic.fill" : "mic")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(isDictating ? Color.white : trust.primaryInk)
                        .frame(width: 36, height: 36)
                        .background(
                            Circle().fill(isDictating ? trust.safetyGreen : trust.surfaceElevated)
                        )
                }
                .buttonStyle(.plain)
                .accessibilityLabel(isDictating ? "Stop voice dictation" : "Start voice dictation")

                sendOrStopButton(trust: trust)
            }
        }
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .fill(trust.surfaceCard)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 20, style: .continuous)
                .strokeBorder(trust.outlineSubtle, lineWidth: 1)
        )
        .shadow(color: Color.black.opacity(trust.isDark ? 0.25 : 0.06), radius: 8, x: 0, y: 2)
        .onChange(of: isDeviceOnly) { _, newDeviceOnly in
            if newDeviceOnly && activeMode.requiresCloud {
                selectedModeId = ComposerModeOption.preferOnDeviceId
            }
        }
        .onChange(of: isVaultUnlocked) { _, newVaultUnlocked in
            if newVaultUnlocked && activeMode.requiresCloud {
                selectedModeId = ComposerModeOption.onlyOnDeviceId
            }
        }
        .onChange(of: selectedPhotoItem) { _, newItem in
            guard let newItem else { return }
            Task { @MainActor in
                if let rawData = try? await newItem.loadTransferable(type: Data.self),
                   let uiImage = UIImage(data: rawData),
                   let jpegData = uiImage.jpegData(compressionQuality: 0.85) {
                    attachedImage = ComposerImageAttachment(
                        label: "Photo (\(Int(uiImage.size.width))×\(Int(uiImage.size.height)))",
                        mimeType: "image/jpeg",
                        data: jpegData
                    )
                }
                selectedPhotoItem = nil
            }
        }
        .fileImporter(
            isPresented: $showFileImporter,
            allowedContentTypes: Self.supportedIngestTypes,
            allowsMultipleSelection: false
        ) { result in
            handleImportedFile(result)
        }
        .sheet(isPresented: $showModeSelectorSheet) {
            modeSelectionSheet(trust: trust)
                .presentationDetents([.medium, .large])
        }
    }

    // MARK: - Subviews

    @ViewBuilder
    private func attachedImageChip(_ attachment: ComposerImageAttachment, trust: TrustColors) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "photo.fill")
                .font(.caption)
                .foregroundStyle(trust.cloudBlue)
            Text("\(attachment.label) · \(attachment.sizeSummary)")
                .font(.caption.weight(.semibold))
                .foregroundStyle(trust.primaryInk)
                .lineLimit(1)
            Button {
                attachedImage = nil
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .font(.caption)
                    .foregroundStyle(trust.secondaryInk)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Remove attached image")
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(
            Capsule(style: .continuous)
                .fill(trust.surfaceElevated)
        )
        .overlay(
            Capsule(style: .continuous)
                .strokeBorder(trust.outlineSubtle, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func modeSelectorPill(trust: TrustColors) -> some View {
        let isLocal = !activeMode.requiresCloud || isDeviceOnly || isVaultUnlocked
        let tone: TrustBadgeTone = isLocal ? .safetyGreen : .cloudBlue
        let style = trust.style(for: tone)

        Button {
            showModeSelectorSheet = true
        } label: {
            HStack(spacing: 5) {
                Image(systemName: isLocal ? "checkmark.shield.fill" : (activeMode.usesGroundedSearch ? "globe" : "cloud.fill"))
                    .font(.caption.weight(.semibold))
                Text(activeMode.title)
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 9, weight: .bold))
            }
            .foregroundStyle(style.foreground)
            .padding(.horizontal, 10)
            .padding(.vertical, 7)
            .background(
                Capsule(style: .continuous)
                    .fill(style.background)
            )
            .overlay(
                Capsule(style: .continuous)
                    .strokeBorder(style.border, lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func sendOrStopButton(trust: TrustColors) -> some View {
        let activeColor: Color = {
            if isGenerating { return trust.dangerRed }
            if !canSend { return trust.surfaceGrouped }
            return activeMode.requiresCloud && !isDeviceOnly && !isVaultUnlocked
                ? trust.cloudBlue
                : trust.safetyGreen
        }()

        Button {
            if isGenerating {
                onStop()
            } else if canSend {
                onSend()
            }
        } label: {
            Image(systemName: isGenerating ? "stop.fill" : "arrow.up")
                .font(.system(size: 16, weight: .bold))
                .foregroundStyle((isGenerating || canSend) ? Color.white : trust.secondaryInk)
                .frame(width: 38, height: 38)
                .background(Circle().fill(activeColor))
        }
        .buttonStyle(.plain)
        .disabled(!isGenerating && !canSend)
        .accessibilityLabel(isGenerating ? "Stop generation" : "Send message")
    }

    @ViewBuilder
    private func modeSelectionSheet(trust: TrustColors) -> some View {
        NavigationStack {
            List {
                if isDeviceOnly {
                    Section {
                        HStack(spacing: 10) {
                            Image(systemName: "checkmark.shield.fill")
                                .foregroundStyle(trust.safetyGreen)
                            Text("Device Only Shield is ON — cloud models are hidden so zero bytes leave your iPhone.")
                                .font(.caption)
                                .foregroundStyle(trust.primaryInk)
                        }
                        .listRowBackground(trust.safetyGreenContainer)
                    }
                } else if isVaultUnlocked {
                    Section {
                        HStack(spacing: 10) {
                            Image(systemName: "lock.open.fill")
                                .foregroundStyle(trust.vaultAmber)
                            Text("Vault is unlocked — cloud models are hidden to isolate decrypted Vault items locally.")
                                .font(.caption)
                                .foregroundStyle(trust.primaryInk)
                        }
                        .listRowBackground(trust.vaultAmberContainer)
                    }
                }

                Section("Routing & Model Presets") {
                    ForEach(visibleModes) { option in
                        let isSelected = (option.id == activeMode.id)
                        Button {
                            guard option.isAvailable else { return }
                            selectedModeId = option.id
                            showModeSelectorSheet = false
                        } label: {
                            HStack(alignment: .top, spacing: 10) {
                                Image(systemName: option.requiresCloud ? (option.usesGroundedSearch ? "globe" : "cloud.fill") : "checkmark.shield.fill")
                                    .foregroundStyle(option.requiresCloud ? trust.cloudBlue : trust.safetyGreen)
                                    .padding(.top, 2)

                                VStack(alignment: .leading, spacing: 3) {
                                    HStack(spacing: 6) {
                                        Text(option.title)
                                            .font(.subheadline.weight(.semibold))
                                            .foregroundStyle(trust.primaryInk)
                                        TrustBadgePill(
                                            label: option.badgeLabel,
                                            tone: option.requiresCloud ? .cloudBlue : .safetyGreen
                                        )
                                    }
                                    Text(option.subtitle)
                                        .font(.caption)
                                        .foregroundStyle(trust.secondaryInk)
                                    if let reason = option.unavailableReason, !option.isAvailable {
                                        Text(reason)
                                            .font(.caption2.weight(.semibold))
                                            .foregroundStyle(trust.dangerRed)
                                    }
                                }

                                Spacer()

                                if isSelected {
                                    Image(systemName: "checkmark.circle.fill")
                                        .foregroundStyle(option.requiresCloud ? trust.cloudBlue : trust.safetyGreen)
                                }
                            }
                            .padding(.vertical, 4)
                        }
                        .disabled(!option.isAvailable)
                    }
                }
            }
            .navigationTitle("Select Inference Mode")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        showModeSelectorSheet = false
                    }
                }
            }
        }
    }

    // MARK: - Actions

    @MainActor
    private func toggleVoiceDictation() async {
        let controller: OfflineSpeechController
        if let speechController {
            controller = speechController
        } else if let existing = fallbackSpeechController {
            controller = existing
        } else {
            let created = OfflineSpeechController()
            fallbackSpeechController = created
            controller = created
        }
        if controller.isListening || isDictating {
            controller.stopDictation()
            isDictating = false
            return
        }

        speechFeedbackBanner = nil
        let prefixText = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            isDictating = true
            try await controller.startDictation(
                isDeviceOnly: isDeviceOnly,
                onTranscript: { partial, isFinal in
                    if prefixText.isEmpty {
                        draftText = partial
                    } else {
                        draftText = "\(prefixText) \(partial)"
                    }
                    if isFinal {
                        isDictating = false
                    }
                },
                onError: { message in
                    isDictating = false
                    speechFeedbackBanner = message
                }
            )
        } catch {
            isDictating = false
            speechFeedbackBanner = controller.lastErrorMessage
                ?? (error as? LocalizedError)?.errorDescription
                ?? "Voice dictation is unavailable on this device."
        }
    }

    private func handleImportedFile(_ result: Result<[URL], Error>) {
        guard case .success(let urls) = result, let fileURL = urls.first else {
            return
        }
        let accessed = fileURL.startAccessingSecurityScopedResource()
        defer {
            if accessed {
                fileURL.stopAccessingSecurityScopedResource()
            }
        }
        if let onIngestDocumentData, let data = try? Data(contentsOf: fileURL) {
            onIngestDocumentData(data, fileURL.lastPathComponent)
        }
        onIngestFileURL?(fileURL)
    }
}
