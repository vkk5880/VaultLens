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
/// - Hidden model selector when `Device Only` is ON; 4-mode selector (`Auto`, `On-Device`, `Prefer Cloud`, `Cloud`)
///   with nested cloud model picker and `Grounded Google Web Search` toggle when `Device Only` is OFF
/// - Disabled `On-Device` option when the device lacks built-in `FoundationModels` AI
/// - `PhotosPicker` image attachment chip
/// - Document attachment chip with `"Send Direct"` vs `"Scan Locally"` capsule picker (when built-in AI is available)
///   or `"Direct to Cloud"` badge (when the device has no built-in AI)
/// - `.fileImporter` CSV / PDF / Markdown attachment & quick-ingest button
/// - On-device `OfflineSpeechController` voice dictation mic toggle
/// - Explicit helper reason banner whenever Send is disabled
public struct ChatComposerCard: View {
    @Environment(\.colorScheme) private var colorScheme

    @Binding public var draftText: String
    @Binding public var selectedModeId: String
    @Binding public var attachedImage: ComposerImageAttachment?
    @Binding public var attachedDocument: ComposerDocumentAttachment?
    @Binding public var selectedCloudModelId: String?
    @Binding public var groundedSearchEnabled: Bool

    public let isDeviceOnly: Bool
    public let isVaultUnlocked: Bool
    public let isGenerating: Bool
    public let onDeviceAiStatus: OnDeviceAiStatus
    public let modeOptions: [ComposerModeOption]
    public let cloudModelChoices: [CloudModelChoiceItem]
    public let speechController: OfflineSpeechController?
    public let externalSendDisabledReason: String?
    public let onSend: () -> Void
    public let onStop: () -> Void
    public let onIngestFileURL: ((URL) -> Void)?
    public let onIngestDocumentData: ((Data, String) -> Void)?
    public let onAttachDocumentData: ((Data, String) -> Void)?

    private let explicitModeOptions: [ComposerModeOption]?

    @State private var showModeSelectorSheet: Bool = false
    @State private var showMoreCloudModels: Bool = false
    @State private var showFileImporter: Bool = false
    @State private var showCameraSheet: Bool = false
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
        onIngestDocumentData: ((Data, String) -> Void)? = nil,
        attachedDocument: Binding<ComposerDocumentAttachment?> = .constant(nil),
        selectedCloudModelId: Binding<String?> = .constant(nil),
        groundedSearchEnabled: Binding<Bool> = .constant(false),
        onDeviceAiStatus: OnDeviceAiStatus = .localDeterministicFallback,
        cloudModelChoices: [CloudModelChoiceItem]? = nil,
        onAttachDocumentData: ((Data, String) -> Void)? = nil
    ) {
        self._draftText = draftText
        self._selectedModeId = selectedModeId
        self._attachedImage = attachedImage
        self._attachedDocument = attachedDocument
        self._selectedCloudModelId = selectedCloudModelId
        self._groundedSearchEnabled = groundedSearchEnabled
        self.isDeviceOnly = isDeviceOnly
        self.isVaultUnlocked = isVaultUnlocked
        self.isGenerating = isGenerating
        self.onDeviceAiStatus = onDeviceAiStatus
        self.explicitModeOptions = modeOptions
        self.modeOptions = modeOptions ?? ComposerModeOption.privacyFilteredOptions(
            isDeviceOnly: isDeviceOnly,
            isVaultUnlocked: isVaultUnlocked,
            onDeviceStatus: onDeviceAiStatus
        )
        self.cloudModelChoices = cloudModelChoices ?? CloudModelChoiceItem.allModelsCatalog()
        self.speechController = speechController
        self.externalSendDisabledReason = externalSendDisabledReason
        self.onSend = onSend
        self.onStop = onStop
        self.onIngestFileURL = onIngestFileURL
        self.onIngestDocumentData = onIngestDocumentData
        self.onAttachDocumentData = onAttachDocumentData
    }

    public init(
        draftText: Binding<String>,
        selectedModeId: Binding<String>,
        attachedImage: Binding<ComposerImageAttachment?> = .constant(nil),
        attachedDocument: Binding<ComposerDocumentAttachment?>,
        selectedCloudModelId: Binding<String?> = .constant(nil),
        groundedSearchEnabled: Binding<Bool> = .constant(false),
        isDeviceOnly: Bool,
        isVaultUnlocked: Bool = false,
        isGenerating: Bool = false,
        onDeviceAiStatus: OnDeviceAiStatus = .localDeterministicFallback,
        modeOptions: [ComposerModeOption]? = nil,
        cloudModelChoices: [CloudModelChoiceItem]? = nil,
        speechController: OfflineSpeechController? = nil,
        externalSendDisabledReason: String? = nil,
        onSend: @escaping () -> Void,
        onStop: @escaping () -> Void = {},
        onIngestFileURL: ((URL) -> Void)? = nil,
        onIngestDocumentData: ((Data, String) -> Void)? = nil,
        onAttachDocumentData: ((Data, String) -> Void)? = nil
    ) {
        self.init(
            draftText: draftText,
            selectedModeId: selectedModeId,
            attachedImage: attachedImage,
            isDeviceOnly: isDeviceOnly,
            isVaultUnlocked: isVaultUnlocked,
            isGenerating: isGenerating,
            modeOptions: modeOptions,
            speechController: speechController,
            externalSendDisabledReason: externalSendDisabledReason,
            onSend: onSend,
            onStop: onStop,
            onIngestFileURL: onIngestFileURL,
            onIngestDocumentData: onIngestDocumentData,
            attachedDocument: attachedDocument,
            selectedCloudModelId: selectedCloudModelId,
            groundedSearchEnabled: groundedSearchEnabled,
            onDeviceAiStatus: onDeviceAiStatus,
            cloudModelChoices: cloudModelChoices,
            onAttachDocumentData: onAttachDocumentData
        )
    }

    // MARK: - Mode & Cloud Model Resolution

    private var inferredRoutingSnapshot: CloudRoutingSnapshot {
        let passedCloudOptions = modeOptions.filter(\.requiresCloud)
        if !passedCloudOptions.isEmpty && passedCloudOptions.allSatisfy({ !$0.isAvailable }) && !isDeviceOnly && !isVaultUnlocked {
            return CloudRoutingSnapshot(cloudEnabled: false)
        }
        return .defaultSnapshot
    }

    private var mainFourOptions: [ComposerModeOption] {
        if let explicitModeOptions {
            let ids = Set(explicitModeOptions.map(\.id))
            if ids.contains(ComposerModeOption.preferInCloudId) || ids.contains(ComposerModeOption.cloudProviderId) {
                return isDeviceOnly
                    ? explicitModeOptions.filter { !$0.requiresCloud }
                    : explicitModeOptions
            }
        }
        return ComposerModeOption.mainFourSelectionOptions(
            isDeviceOnly: isDeviceOnly,
            isVaultUnlocked: isVaultUnlocked,
            onDeviceStatus: onDeviceAiStatus,
            routingSnapshot: inferredRoutingSnapshot
        )
    }

    private var visibleModes: [ComposerModeOption] {
        if isDeviceOnly || isVaultUnlocked {
            let localOnly = modeOptions.filter { !$0.requiresCloud }
            return localOnly.isEmpty
                ? ComposerModeOption.privacyFilteredOptions(
                    isDeviceOnly: true,
                    isVaultUnlocked: isVaultUnlocked,
                    onDeviceStatus: onDeviceAiStatus
                )
                : localOnly
        }
        return modeOptions
    }

    private var activeMode: ComposerModeOption {
        if let exactMain = mainFourOptions.first(where: { $0.id == selectedModeId }) {
            return exactMain
        }
        if let exactLegacy = visibleModes.first(where: { $0.id == selectedModeId }) {
            return exactLegacy
        }
        return mainFourOptions.first ?? ComposerModeOption(
            id: ComposerModeOption.preferOnDeviceId,
            mode: .preferOnDevice,
            title: "Auto",
            subtitle: "On-device privacy-first routing",
            badgeLabel: "Auto",
            requiresCloud: false
        )
    }

    private var activeMainOption: ComposerModeOption {
        let options = mainFourOptions
        if let direct = options.first(where: { $0.id == selectedModeId }) {
            return direct
        }
        if selectedModeId == ComposerModeOption.cloudAutoId,
           let preferCloud = options.first(where: { $0.id == ComposerModeOption.preferInCloudId }) {
            return preferCloud
        }
        if activeMode.mode == .onlyInCloud,
           let cloudProvider = options.first(where: { $0.id == ComposerModeOption.cloudProviderId }) {
            return cloudProvider
        }
        return options.first ?? activeMode
    }

    private var isCloudMainSelected: Bool {
        !isDeviceOnly && (selectedModeId == ComposerModeOption.cloudProviderId || activeMode.mode == .onlyInCloud)
    }

    private var effectiveSelectedCloudModelId: String? {
        if let explicit = selectedCloudModelId?.trimmingCharacters(in: .whitespacesAndNewlines),
           !explicit.isEmpty {
            return explicit
        }
        if let legacyOverride = activeMode.targetModelOverride?.trimmingCharacters(in: .whitespacesAndNewlines),
           !legacyOverride.isEmpty {
            return legacyOverride
        }
        return nil
    }

    private var effectiveUsesGroundedSearch: Bool {
        activeMode.usesGroundedSearch || (isCloudMainSelected && groundedSearchEnabled)
    }

    private var modeSelectorDisplayTitle: String {
        let main = activeMainOption
        if main.id == ComposerModeOption.cloudProviderId || activeMode.mode == .onlyInCloud {
            if let modelId = effectiveSelectedCloudModelId {
                let modelLabel = cloudModelChoices.first(where: { $0.modelId == modelId })?.title ?? modelId
                return "Cloud · \(modelLabel)"
            }
            return "Cloud · Default"
        }
        return main.title
    }

    private var quickPickCloudModels: [CloudModelChoiceItem] {
        cloudModelChoices.filter { $0.modelId != nil && $0.isQuickPick }
    }

    private var defaultCloudModelChoice: CloudModelChoiceItem {
        cloudModelChoices.first(where: { $0.modelId == nil }) ?? CloudModelChoiceItem(
            id: CloudModelChoiceItem.defaultCloudId,
            modelId: nil,
            title: "Default Cloud Model",
            subtitle: "Automatic Firebase Remote Config default model",
            family: "Recommended Default",
            badge: "Default",
            isQuickPick: true
        )
    }

    private var groupedAdditionalCloudModels: [(family: String, items: [CloudModelChoiceItem])] {
        let remaining = cloudModelChoices.filter { $0.modelId != nil && !$0.isQuickPick }
        var orderedFamilies: [String] = []
        var itemsByFamily: [String: [CloudModelChoiceItem]] = [:]
        for item in remaining {
            if itemsByFamily[item.family] == nil {
                orderedFamilies.append(item.family)
                itemsByFamily[item.family] = []
            }
            itemsByFamily[item.family]?.append(item)
        }
        return orderedFamilies.map { family in
            (family: family, items: itemsByFamily[family] ?? [])
        }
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
        if effectiveUsesGroundedSearch && attachedImage != nil {
            return "Remove the photo attachment to run Grounded Google Search, or switch to Gemini Cloud."
        }
        if effectiveUsesGroundedSearch && attachedDocument != nil {
            return "Remove the document attachment to run Grounded Google Search, or turn off Web Search."
        }
        if effectiveUsesGroundedSearch && !trimmedDraft.isEmpty {
            if let violation = PublicQuestionGuard.explainViolation(
                trimmedDraft,
                maxUtf8Bytes: PublicQuestionGuard.maxQuestionUtf8Bytes
            ) {
                return violation
            }
        }
        if trimmedDraft.isEmpty && attachedImage == nil && attachedDocument == nil {
            return "Enter a message or attach a file or image to enable Send."
        }
        return nil
    }

    private var canSend: Bool {
        !isGenerating && resolvedSendDisabledReason == nil
    }

    public static var supportedIngestTypes: [UTType] {
        var types: [UTType] = [
            .commaSeparatedText,
            .tabSeparatedText,
            .spreadsheet,
            .pdf,
            .plainText,
            .json,
        ]
        for ext in ["md", "docx", "xlsx"] {
            if let utType = UTType(filenameExtension: ext), !types.contains(utType) {
                types.append(utType)
            }
        }
        return types
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        VStack(alignment: .leading, spacing: 10) {
            if let image = attachedImage {
                attachedImageChip(image, trust: trust)
            }

            if let doc = attachedDocument {
                attachedDocumentChip(doc, trust: trust)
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
                let isEmptyDraftHint = (trimmedDraft.isEmpty && attachedImage == nil && attachedDocument == nil && externalSendDisabledReason == nil)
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

            // Bottom action row: Mode Pill (ONLY when !isDeviceOnly) + PhotosPicker + File Attach/Ingest + Voice Mic + Send/Stop
            HStack(spacing: 8) {
                if !isDeviceOnly {
                    modeSelectorPill(trust: trust)
                }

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
                    showCameraSheet = true
                } label: {
                    Image(systemName: "camera")
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(trust.primaryInk)
                        .frame(width: 36, height: 36)
                        .background(Circle().fill(trust.surfaceElevated))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Take Photo")
                .accessibilityIdentifier("composerTakePhotoButton")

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
                .accessibilityLabel("Attach or quick-ingest PDF, Word, Excel, CSV, or Markdown file")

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
            if newDeviceOnly {
                showModeSelectorSheet = false
                if activeMode.requiresCloud {
                    selectedModeId = ComposerModeOption.preferOnDeviceId
                }
                selectedCloudModelId = nil
                groundedSearchEnabled = false
            }
        }
        .onChange(of: isVaultUnlocked) { _, newVaultUnlocked in
            if newVaultUnlocked && activeMode.requiresCloud {
                selectedModeId = onDeviceAiStatus.isFoundationModelAvailable
                    ? ComposerModeOption.onlyOnDeviceId
                    : ComposerModeOption.preferOnDeviceId
                selectedCloudModelId = nil
                groundedSearchEnabled = false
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
        .sheet(isPresented: $showCameraSheet) {
            CameraCaptureSheet(
                onCaptureImage: { capturedImage in
                    if let jpegData = capturedImage.jpegData(compressionQuality: 0.85) {
                        attachedImage = ComposerImageAttachment(
                            label: "Camera Photo (\(Int(capturedImage.size.width))×\(Int(capturedImage.size.height)))",
                            mimeType: "image/jpeg",
                            data: jpegData
                        )
                    } else if let pngData = capturedImage.pngData() {
                        attachedImage = ComposerImageAttachment(
                            label: "Camera Photo (\(Int(capturedImage.size.width))×\(Int(capturedImage.size.height)))",
                            mimeType: "image/png",
                            data: pngData
                        )
                    }
                    showCameraSheet = false
                },
                onCancel: {
                    showCameraSheet = false
                }
            )
        }
        .sheet(isPresented: $showModeSelectorSheet) {
            modeSelectionSheet(trust: trust)
                .presentationDetents([.medium, .large])
                .onAppear {
                    if let currentModelId = effectiveSelectedCloudModelId,
                       cloudModelChoices.contains(where: { $0.modelId == currentModelId && !$0.isQuickPick }) {
                        showMoreCloudModels = true
                    }
                }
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
    private func attachedDocumentChip(_ doc: ComposerDocumentAttachment, trust: TrustColors) -> some View {
        let forceDirectToCloud = !onDeviceAiStatus.isFoundationModelAvailable || doc.autoDirectToCloudNoLocalAi

        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "doc.text.fill")
                    .font(.caption)
                    .foregroundStyle(isDeviceOnly ? trust.safetyGreen : trust.cloudBlue)

                Text("\(doc.fileName) · \(doc.sizeSummary)")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(trust.primaryInk)
                    .lineLimit(1)

                Spacer(minLength: 4)

                if !isDeviceOnly && forceDirectToCloud {
                    TrustBadgePill(
                        label: "Direct to Cloud",
                        systemImage: "cloud.fill",
                        tone: .cloudBlue
                    )
                }

                Button {
                    attachedDocument = nil
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Remove attached document")
            }

            if !isDeviceOnly && !forceDirectToCloud {
                HStack(spacing: 6) {
                    ForEach(DocumentSendScanMode.allCases) { mode in
                        let isSelected = (doc.scanMode == mode)
                        let tone: TrustBadgeTone = (mode == .scanLocallyFirst) ? .safetyGreen : .cloudBlue
                        let style = trust.style(for: tone)

                        Button {
                            var updated = doc
                            updated.scanMode = mode
                            attachedDocument = updated
                        } label: {
                            HStack(spacing: 4) {
                                Image(systemName: mode == .scanLocallyFirst ? "checkmark.shield.fill" : "paperplane.fill")
                                    .font(.caption2.weight(.semibold))
                                Text(mode.chipLabel)
                                    .font(.caption2.weight(.semibold))
                                    .lineLimit(1)
                            }
                            .foregroundStyle(isSelected ? style.foreground : trust.secondaryInk)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(
                                Capsule(style: .continuous)
                                    .fill(isSelected ? style.background : trust.surfaceCard)
                            )
                            .overlay(
                                Capsule(style: .continuous)
                                    .strokeBorder(isSelected ? style.border : trust.outlineSubtle, lineWidth: 1)
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(mode.chipLabel)
                    }

                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(trust.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(trust.outlineSubtle, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func modeSelectorPill(trust: TrustColors) -> some View {
        let main = activeMainOption
        let isLocal = !main.requiresCloud || isVaultUnlocked
        let tone: TrustBadgeTone = isLocal ? .safetyGreen : .cloudBlue
        let style = trust.style(for: tone)
        let iconName: String = {
            if isLocal {
                return main.id == ComposerModeOption.onlyOnDeviceId ? "checkmark.shield.fill" : "sparkles"
            }
            return effectiveUsesGroundedSearch ? "globe" : "cloud.fill"
        }()

        Button {
            showModeSelectorSheet = true
        } label: {
            HStack(spacing: 5) {
                Image(systemName: iconName)
                    .font(.caption.weight(.semibold))
                Text(modeSelectorDisplayTitle)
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
        .accessibilityLabel("Select inference mode, current mode \(modeSelectorDisplayTitle)")
    }

    @ViewBuilder
    private func sendOrStopButton(trust: TrustColors) -> some View {
        let activeColor: Color = {
            if isGenerating { return trust.dangerRed }
            if !canSend { return trust.surfaceGrouped }
            return activeMainOption.requiresCloud && !isDeviceOnly && !isVaultUnlocked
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
                if isVaultUnlocked {
                    Section {
                        HStack(spacing: 10) {
                            Image(systemName: "lock.open.fill")
                                .foregroundStyle(trust.vaultAmber)
                            Text("Vault is unlocked — cloud models are disabled to isolate decrypted Vault items locally.")
                                .font(.caption)
                                .foregroundStyle(trust.primaryInk)
                        }
                        .listRowBackground(trust.vaultAmberContainer)
                    }
                }

                Section("Inference Mode") {
                    ForEach(mainFourOptions) { option in
                        let isSelected = (option.id == activeMainOption.id)
                        let isOnDeviceDisabled = (option.id == ComposerModeOption.onlyOnDeviceId && !option.isAvailable)

                        VStack(alignment: .leading, spacing: 10) {
                            Button {
                                guard option.isAvailable else { return }
                                selectMainMode(option)
                            } label: {
                                HStack(alignment: .top, spacing: 10) {
                                    Image(systemName: mainModeIcon(for: option, isDisabledOnDevice: isOnDeviceDisabled))
                                        .foregroundStyle(
                                            !option.isAvailable
                                                ? trust.secondaryInk
                                                : (option.requiresCloud ? trust.cloudBlue : trust.safetyGreen)
                                        )
                                        .padding(.top, 2)

                                    VStack(alignment: .leading, spacing: 3) {
                                        HStack(spacing: 6) {
                                            Text(option.title)
                                                .font(.subheadline.weight(.semibold))
                                                .foregroundStyle(trust.primaryInk)
                                            TrustBadgePill(
                                                label: option.badgeLabel,
                                                tone: !option.isAvailable
                                                    ? .neutral
                                                    : (option.requiresCloud ? .cloudBlue : .safetyGreen)
                                            )
                                        }

                                        Text(option.subtitle)
                                            .font(.caption)
                                            .foregroundStyle(trust.secondaryInk)

                                        if !option.isAvailable {
                                            HStack(spacing: 4) {
                                                Image(systemName: "lock.slash.fill")
                                                    .font(.caption2)
                                                Text(
                                                    isOnDeviceDisabled
                                                        ? "Unsupported on this device — \(option.unavailableReason ?? "Built-in on-device AI is not supported on this device")"
                                                        : (option.unavailableReason ?? "Unavailable")
                                                )
                                                .font(.caption2.weight(.semibold))
                                            }
                                            .foregroundStyle(isOnDeviceDisabled ? trust.secondaryInk : trust.dangerRed)
                                        }
                                    }

                                    Spacer()

                                    if isSelected && option.isAvailable {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(option.requiresCloud ? trust.cloudBlue : trust.safetyGreen)
                                    }
                                }
                                .padding(.vertical, 4)
                                .opacity(option.isAvailable ? 1.0 : 0.5)
                            }
                            .buttonStyle(.plain)
                            .disabled(!option.isAvailable)

                            if option.id == ComposerModeOption.cloudProviderId && isCloudMainSelected && option.isAvailable {
                                nestedCloudModelsSection(trust: trust)
                            }
                        }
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

    @ViewBuilder
    private func nestedCloudModelsSection(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Cloud Model Selection")
                .font(.caption.weight(.bold))
                .foregroundStyle(trust.cloudBlue)
                .textCase(.uppercase)

            // Default Cloud Model (`selectedCloudModelId = nil`)
            nestedDefaultCloudModelRow(trust: trust)

            // Quick-Pick Cloud Models
            ForEach(quickPickCloudModels) { item in
                nestedCloudModelRow(item: item, trust: trust)
            }

            // Deep-nested DisclosureGroup for all remaining allowed models
            if !groupedAdditionalCloudModels.isEmpty {
                DisclosureGroup(
                    "More Cloud Models (All Available)",
                    isExpanded: $showMoreCloudModels
                ) {
                    VStack(alignment: .leading, spacing: 10) {
                        ForEach(groupedAdditionalCloudModels, id: \.family) { group in
                            VStack(alignment: .leading, spacing: 6) {
                                Text(group.family)
                                    .font(.caption2.weight(.bold))
                                    .foregroundStyle(trust.secondaryInk)
                                    .textCase(.uppercase)
                                    .padding(.top, 4)

                                ForEach(group.items) { item in
                                    nestedCloudModelRow(item: item, trust: trust)
                                }
                            }
                        }
                    }
                    .padding(.top, 6)
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(trust.cloudBlue)
                .tint(trust.cloudBlue)
                .padding(.top, 2)
            }

            Divider()
                .overlay(trust.outlineSubtle)

            // Grounded Google Web Search Toggle inside Cloud section
            Toggle(isOn: $groundedSearchEnabled) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Image(systemName: "globe")
                            .foregroundStyle(trust.cloudBlue)
                        Text("Grounded Google Web Search")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                    }
                    Text("Verify public web queries with https:// citations (no private notes attached)")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }
            }
            .tint(trust.cloudBlue)
        }
        .padding(12)
        .padding(.leading, 8)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(trust.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(trust.cloudBlueBorder, lineWidth: 1)
        )
        .padding(.leading, 18)
        .padding(.bottom, 4)
    }

    @ViewBuilder
    private func nestedDefaultCloudModelRow(trust: TrustColors) -> some View {
        let defaultItem = defaultCloudModelChoice
        let isDefaultSelected = (effectiveSelectedCloudModelId == nil)

        Button {
            selectedModeId = ComposerModeOption.cloudProviderId
            selectedCloudModelId = nil
        } label: {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: isDefaultSelected ? "checkmark.circle.fill" : "circle")
                    .font(.subheadline)
                    .foregroundStyle(isDefaultSelected ? trust.cloudBlue : trust.secondaryInk)
                    .padding(.top, 2)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text("Default Cloud Model")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                        TrustBadgePill(label: defaultItem.badge, tone: .cloudBlue)
                    }
                    Text("\(defaultItem.title) — \(defaultItem.subtitle)")
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }

                Spacer(minLength: 0)
            }
            .padding(.vertical, 3)
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder
    private func nestedCloudModelRow(item: CloudModelChoiceItem, trust: TrustColors) -> some View {
        let isItemSelected = (effectiveSelectedCloudModelId == item.modelId)

        Button {
            selectedModeId = ComposerModeOption.cloudProviderId
            selectedCloudModelId = item.modelId
        } label: {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: isItemSelected ? "checkmark.circle.fill" : "circle")
                    .font(.subheadline)
                    .foregroundStyle(isItemSelected ? trust.cloudBlue : trust.secondaryInk)
                    .padding(.top, 2)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(item.title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.primaryInk)
                        TrustBadgePill(label: item.badge, tone: .cloudBlue)
                    }
                    Text(item.subtitle)
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }

                Spacer(minLength: 0)
            }
            .padding(.vertical, 3)
        }
        .buttonStyle(.plain)
    }

    private func mainModeIcon(for option: ComposerModeOption, isDisabledOnDevice: Bool) -> String {
        if isDisabledOnDevice {
            return "lock.slash.fill"
        }
        switch option.id {
        case ComposerModeOption.preferOnDeviceId:
            return "sparkles"
        case ComposerModeOption.onlyOnDeviceId:
            return "checkmark.shield.fill"
        case ComposerModeOption.preferInCloudId:
            return "cloud.bolt.fill"
        default:
            return "cloud.fill"
        }
    }

    private func selectMainMode(_ option: ComposerModeOption) {
        selectedModeId = option.id
        switch option.id {
        case ComposerModeOption.preferOnDeviceId,
             ComposerModeOption.onlyOnDeviceId,
             ComposerModeOption.preferInCloudId:
            selectedCloudModelId = nil
            groundedSearchEnabled = false
        case ComposerModeOption.cloudProviderId:
            break
        default:
            if option.mode != .onlyInCloud {
                selectedCloudModelId = nil
                groundedSearchEnabled = false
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
        let fileName = fileURL.lastPathComponent
        if let onAttachDocumentData {
            if let data = try? Data(contentsOf: fileURL) {
                onAttachDocumentData(data, fileName)
            }
        } else if let onIngestDocumentData {
            if let data = try? Data(contentsOf: fileURL) {
                onIngestDocumentData(data, fileName)
            }
        } else {
            onIngestFileURL?(fileURL)
        }
    }
}
