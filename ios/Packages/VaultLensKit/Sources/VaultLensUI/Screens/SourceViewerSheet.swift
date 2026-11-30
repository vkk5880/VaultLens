import Foundation
import SwiftUI
import UIKit
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage
import VaultLensTools

/// Modal / detail sheet previewing a local `NormalRecordEntity` (Markdown note, extracted PDF/OCR document text,
/// or interactive CSV `SheetResultExplorer`), displaying egress/sync policy badges, optional `Utf16Offsets` span
/// highlights, and quick actions (`Analyze CSV`, `Edit Note`, `Ask AI`, `Move to Vault`, `Delete`).
public struct SourceViewerSheet: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    public let record: NormalRecordEntity
    public let isDeviceOnly: Bool
    public let isVaultUnlocked: Bool
    public let parsedDataset: ParsedCsvDataset?
    public let highlightedOffsets: Utf16Offsets?
    public let pageNumber: Int?
    public let totalPageCount: Int?

    public let onEditNote: ((NormalRecordEntity) -> Void)?
    public let onAnalyzeCsv: ((NormalRecordEntity) -> Void)?
    public let onAskAi: ((NormalRecordEntity) -> Void)?
    public let onMoveToVault: ((NormalRecordEntity) -> Void)?
    public let onDelete: ((NormalRecordEntity) -> Void)?
    public let onClose: (() -> Void)?

    @State private var showDeleteConfirmation: Bool = false
    @State private var copyFeedbackMessage: String?

    public init(
        record: NormalRecordEntity,
        isDeviceOnly: Bool = true,
        isVaultUnlocked: Bool = false,
        parsedDataset: ParsedCsvDataset? = nil,
        highlightedOffsets: Utf16Offsets? = nil,
        pageNumber: Int? = nil,
        totalPageCount: Int? = nil,
        onEditNote: ((NormalRecordEntity) -> Void)? = nil,
        onAnalyzeCsv: ((NormalRecordEntity) -> Void)? = nil,
        onAskAi: ((NormalRecordEntity) -> Void)? = nil,
        onMoveToVault: ((NormalRecordEntity) -> Void)? = nil,
        onDelete: ((NormalRecordEntity) -> Void)? = nil,
        onClose: (() -> Void)? = nil
    ) {
        self.record = record
        self.isDeviceOnly = isDeviceOnly
        self.isVaultUnlocked = isVaultUnlocked
        if let parsedDataset {
            self.parsedDataset = parsedDataset
        } else if record.kind == .dataset {
            self.parsedDataset = try? CsvDatasetParser.parse(record.markdownBody)
        } else {
            self.parsedDataset = nil
        }
        self.highlightedOffsets = highlightedOffsets
        self.pageNumber = pageNumber
        self.totalPageCount = totalPageCount
        self.onEditNote = onEditNote
        self.onAnalyzeCsv = onAnalyzeCsv
        self.onAskAi = onAskAi
        self.onMoveToVault = onMoveToVault
        self.onDelete = onDelete
        self.onClose = onClose
    }

    private var egressBadge: (label: String, icon: String, tone: TrustBadgeTone) {
        switch record.egressPolicy {
        case .never:
            return ("Local Only", "checkmark.shield.fill", .safetyGreen)
        case .ciphertextOnly:
            return ("Ciphertext Egress", "lock.shield.fill", .vaultAmber)
        case .approvedCloud:
            return ("Cloud AI Approved", "cloud.fill", .cloudBlue)
        }
    }

    private var syncBadge: (label: String, icon: String, tone: TrustBadgeTone) {
        switch record.syncPolicy {
        case .never:
            return ("Sync Off", "icloud.slash", .neutral)
        case .ciphertextOptIn:
            return ("Ciphertext Sync Opt-In", "lock.icloud.fill", .vaultAmber)
        }
    }

    private var effectiveDeviceOnlyForMarkdown: Bool {
        isDeviceOnly || record.egressPolicy != .approvedCloud
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    metadataHeaderCard(trust: trust)

                    if let copyFeedbackMessage {
                        HStack(spacing: 6) {
                            Image(systemName: "info.circle.fill")
                                .foregroundStyle(trust.vaultAmber)
                            Text(copyFeedbackMessage)
                                .font(.caption)
                                .foregroundStyle(trust.primaryInk)
                            Spacer()
                        }
                        .padding(10)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(trust.vaultAmberContainer)
                        )
                    }

                    if let offsets = highlightedOffsets, offsets.isValid(for: record.markdownBody) {
                        highlightedSpanCard(offsets: offsets, trust: trust)
                    }

                    contentPreviewSection(trust: trust)
                }
                .padding(16)
            }
            .background(trust.canvasBackground.ignoresSafeArea())
            .navigationTitle(SafeContentPolicy.stripHtmlAndScripts(record.title))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        closeSheet()
                    }
                    .fontWeight(.semibold)
                }
            }
            .safeAreaInset(edge: .bottom) {
                actionFooterBar(trust: trust)
            }
            .alert(
                "Delete Workspace Source?",
                isPresented: $showDeleteConfirmation
            ) {
                Button("Cancel", role: .cancel) {}
                Button("Delete", role: .destructive) {
                    onDelete?(record)
                    closeSheet()
                }
            } message: {
                Text("Remove \"\(SafeContentPolicy.stripHtmlAndScripts(record.title))\" from your local knowledge workspace and FTS5 index?")
            }
        }
    }

    // MARK: - Sections

    @ViewBuilder
    private func metadataHeaderCard(trust: TrustColors) -> some View {
        let eBadge = egressBadge
        let sBadge = syncBadge

        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                TrustBadgePill(
                    label: eBadge.label,
                    systemImage: eBadge.icon,
                    tone: eBadge.tone
                )
                TrustBadgePill(
                    label: sBadge.label,
                    systemImage: sBadge.icon,
                    tone: sBadge.tone
                )
                TrustBadgePill(
                    label: record.kind.rawValue.capitalized,
                    systemImage: Self.iconName(for: record.kind),
                    tone: .neutral
                )
                Spacer()
            }

            if !record.tags.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(record.tags, id: \.self) { tag in
                            Text("#\(SafeContentPolicy.stripHtmlAndScripts(tag))")
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(trust.secondaryInk)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(
                                    Capsule(style: .continuous)
                                        .fill(trust.surfaceElevated)
                                )
                        }
                    }
                }
            }

            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], alignment: .leading, spacing: 8) {
                metaTile(label: "Revision", value: "v\(record.revision) · Policy v\(record.policyVersion)", trust: trust)
                metaTile(label: "Updated", value: Self.shortTimestamp(record.updatedAt), trust: trust)

                if let fileName = record.attachmentFileName, !fileName.isEmpty {
                    metaTile(label: "Source File", value: fileName, trust: trust)
                }
                if let mime = record.attachmentMimeType, !mime.isEmpty {
                    metaTile(label: "Format", value: mime, trust: trust)
                }
                if let rows = record.datasetRowCount {
                    metaTile(label: "Dataset Rows", value: "\(rows) rows", trust: trust)
                }
                if let pageNumber {
                    let pageStr = totalPageCount.map { "Page \(pageNumber) of \($0)" } ?? "Page \(pageNumber)"
                    metaTile(label: "Citation Page", value: pageStr, trust: trust)
                }
            }
        }
        .vaultSurfaceCard(accentTone: eBadge.tone)
    }

    @ViewBuilder
    private func highlightedSpanCard(offsets: Utf16Offsets, trust: TrustColors) -> some View {
        let startIdx = String.Index(utf16Offset: Int(offsets.start), in: record.markdownBody)
        let endIdx = String.Index(utf16Offset: Int(offsets.end), in: record.markdownBody)
        let excerpt = startIdx <= endIdx ? String(record.markdownBody[startIdx..<endIdx]) : ""

        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: "text.magnifyingglass")
                    .foregroundStyle(trust.safetyGreen)
                Text("Cited Evidence Span")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(trust.safetyGreen)
            }
            Text(SafeContentPolicy.stripHtmlAndScripts(excerpt))
                .font(.subheadline)
                .foregroundStyle(trust.primaryInk)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.safetyGreenContainer)
                )
        }
        .vaultSurfaceCard(accentTone: .safetyGreen)
    }

    @ViewBuilder
    private func contentPreviewSection(trust: TrustColors) -> some View {
        if let dataset = parsedDataset, !dataset.headers.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Label("Interactive Spreadsheet Explorer", systemImage: "tablecells.badge.ellipsis")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                    Spacer()
                    if let onAnalyzeCsv {
                        Button {
                            onAnalyzeCsv(record)
                            closeSheet()
                        } label: {
                            Label("Analyze CSV", systemImage: "chart.bar.xaxis")
                                .font(.caption.weight(.semibold))
                        }
                        .buttonStyle(.borderedProminent)
                        .tint(trust.safetyGreen)
                        .controlSize(.small)
                    }
                }

                SheetResultExplorer(
                    dataset: dataset,
                    title: record.title,
                    subtitle: "\(dataset.totalRowCount) rows × \(dataset.headers.count) columns · Exact Decimal Quick-Stats",
                    isInlinePreview: false,
                    isEmbeddedInWorkspace: true
                )
            }
            .vaultSurfaceCard()
        } else if record.attachmentMimeType == "application/pdf" || record.kind == .document {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Label(
                        record.attachmentMimeType == "application/pdf" ? "Extracted PDF Text" : "Extracted Document Text",
                        systemImage: "doc.text.fill"
                    )
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.primaryInk)

                    Spacer()

                    Text("\(record.markdownBody.utf8.count) B")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(trust.secondaryInk)
                }

                if record.markdownBody.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text("No extractable text was found in this document.")
                        .font(.subheadline)
                        .foregroundStyle(trust.secondaryInk)
                        .padding(.vertical, 8)
                } else {
                    SafeMarkdownView(
                        markdown: record.markdownBody,
                        isDeviceOnly: effectiveDeviceOnlyForMarkdown
                    )
                }
            }
            .vaultSurfaceCard()
        } else {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Label("Markdown Note Preview", systemImage: "note.text")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                    Spacer()
                    Button {
                        handleCopyNoteBody()
                    } label: {
                        Label("Copy", systemImage: "doc.on.doc")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }

                if record.markdownBody.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text("(Empty note)")
                        .font(.subheadline)
                        .foregroundStyle(trust.secondaryInk)
                } else {
                    SafeMarkdownView(
                        markdown: record.markdownBody,
                        isDeviceOnly: effectiveDeviceOnlyForMarkdown
                    )
                }
            }
            .vaultSurfaceCard()
        }
    }

    @ViewBuilder
    private func actionFooterBar(trust: TrustColors) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                if let onAskAi {
                    Button {
                        onAskAi(record)
                        closeSheet()
                    } label: {
                        Label("Ask AI", systemImage: "sparkles")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(trust.safetyGreen)
                }

                if record.kind == .dataset, let onAnalyzeCsv {
                    Button {
                        onAnalyzeCsv(record)
                        closeSheet()
                    } label: {
                        Label("Analyze CSV", systemImage: "chart.bar.doc.horizontal")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .tint(trust.safetyGreen)
                }

                if record.kind == .note, let onEditNote {
                    Button {
                        onEditNote(record)
                        closeSheet()
                    } label: {
                        Label("Edit Note", systemImage: "pencil")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                }

                if let onMoveToVault {
                    Button {
                        onMoveToVault(record)
                        closeSheet()
                    } label: {
                        Label(
                            isVaultUnlocked ? "Move to Vault" : "Unlock Vault to Seal",
                            systemImage: "lock.shield"
                        )
                        .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .tint(trust.vaultAmber)
                }

                if onDelete != nil {
                    Button(role: .destructive) {
                        showDeleteConfirmation = true
                    } label: {
                        Label("Delete", systemImage: "trash")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .tint(trust.dangerRed)
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
        }
        .background(.ultraThinMaterial)
        .overlay(alignment: .top) {
            Divider().overlay(trust.outlineSubtle)
        }
    }

    @ViewBuilder
    private func metaTile(label: String, value: String, trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(trust.secondaryInk)
            Text(SafeContentPolicy.stripHtmlAndScripts(value))
                .font(.caption.weight(.medium))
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

    // MARK: - Helpers

    private func handleCopyNoteBody() {
        let decision = SafeContentPolicy.evaluateClipboardCopy(
            policy: record.recordPolicy,
            isSecret: false,
            deviceOnly: isDeviceOnly,
            vaultUnlocked: isVaultUnlocked,
            humanConfirmed: true
        )
        if decision.allowed {
            UIPasteboard.general.string = record.markdownBody
        }
        copyFeedbackMessage = decision.userMessage
    }

    private func closeSheet() {
        if let onClose {
            onClose()
        } else {
            dismiss()
        }
    }

    internal static func iconName(for kind: RecordKind) -> String {
        switch kind {
        case .note:
            return "note.text"
        case .dataset:
            return "tablecells.fill"
        case .document:
            return "doc.richtext.fill"
        case .secret:
            return "key.fill"
        default:
            return "doc.text"
        }
    }

    internal static func shortTimestamp(_ iso: String) -> String {
        guard iso.count >= 16 else { return iso }
        let prefix = String(iso.prefix(16)).replacingOccurrences(of: "T", with: " ")
        return "\(prefix) UTC"
    }
}
