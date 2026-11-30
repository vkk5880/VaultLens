import Foundation
import SwiftUI
import UniformTypeIdentifiers
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage
import VaultLensTools

/// Filter chips available in `KnowledgeBrowserScreen`.
public enum KnowledgeFilterChip: String, CaseIterable, Sendable, Identifiable, Codable, Equatable, Hashable {
    case all = "ALL"
    case notes = "NOTES"
    case datasets = "DATASETS"
    case documents = "DOCUMENTS"
    case cloudApproved = "CLOUD_APPROVED"
    case localOnly = "LOCAL_ONLY"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .all:
            return "All"
        case .notes:
            return "Notes"
        case .datasets:
            return "Datasets"
        case .documents:
            return "Documents"
        case .cloudApproved:
            return "Cloud-Approved"
        case .localOnly:
            return "Local-Only"
        }
    }

    public var systemImage: String {
        switch self {
        case .all:
            return "tray.full.fill"
        case .notes:
            return "note.text"
        case .datasets:
            return "tablecells.fill"
        case .documents:
            return "doc.text.fill"
        case .cloudApproved:
            return "cloud.fill"
        case .localOnly:
            return "checkmark.shield.fill"
        }
    }

    public func matches(_ record: NormalRecordEntity) -> Bool {
        switch self {
        case .all:
            return true
        case .notes:
            return record.kind == .note
        case .datasets:
            return record.kind == .dataset
        case .documents:
            return record.kind == .document || (record.kind != .note && record.kind != .dataset)
        case .cloudApproved:
            return record.egressPolicy == .approvedCloud
        case .localOnly:
            return record.egressPolicy == .never
        }
    }
}

/// Visual 4-stage `TierTransitionEngine` progress banner (`FENCED -> STAGED -> COMMITTED -> CLEANED`).
public struct TierTransitionStepperBanner: View {
    @Environment(\.colorScheme) private var colorScheme

    public let activeStage: TransitionStage

    public init(activeStage: TransitionStage) {
        self.activeStage = activeStage
    }

    private static let orderedStages: [(stage: TransitionStage, title: String)] = [
        (.fenced, "1. Fence FTS"),
        (.staged, "2. Seal AES-GCM"),
        (.committed, "3. Commit Tier"),
        (.cleaned, "4. Purge Source"),
    ]

    private var activeIndex: Int {
        Self.orderedStages.firstIndex(where: { $0.stage == activeStage }) ?? 0
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: "lock.rotation")
                    .foregroundStyle(trust.vaultAmber)
                Text("4-Stage Crash-Atomic Tier Transition")
                    .font(.caption.weight(.bold))
                    .foregroundStyle(trust.primaryInk)
                Spacer()
                Text(activeStage.rawValue)
                    .font(.caption2.monospaced().weight(.semibold))
                    .foregroundStyle(trust.vaultAmber)
            }

            HStack(spacing: 6) {
                ForEach(Array(Self.orderedStages.enumerated()), id: \.element.stage) { idx, entry in
                    let completed = idx <= activeIndex
                    Text(entry.title)
                        .font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(completed ? trust.vaultAmber : trust.secondaryInk)
                        .lineLimit(1)
                        .minimumScaleFactor(0.8)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 5)
                        .frame(maxWidth: .infinity)
                        .background(
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .fill(completed ? trust.vaultAmberContainer : trust.surfaceElevated)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .strokeBorder(completed ? trust.vaultAmberBorder : trust.outlineSubtle, lineWidth: 1)
                        )
                }
            }
        }
        .vaultSurfaceCard(accentTone: .vaultAmber)
    }
}

/// Selectable RAG privacy tier applied to newly imported files when `Device-Only Shield` is OFF.
public enum KnowledgeImportPrivacyTier: String, CaseIterable, Sendable, Identifiable, Codable, Equatable, Hashable {
    case onlineAllowedRag = "ONLINE_ALLOWED_RAG"
    case protectedLocalOnly = "PROTECTED_LOCAL_ONLY"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .onlineAllowedRag:
            return "Online-Allowed RAG"
        case .protectedLocalOnly:
            return "Protected Local-Only"
        }
    }

    public var systemImage: String {
        switch self {
        case .onlineAllowedRag:
            return "cloud.fill"
        case .protectedLocalOnly:
            return "checkmark.shield.fill"
        }
    }

    public var badgeTone: TrustBadgeTone {
        switch self {
        case .onlineAllowedRag:
            return .cloudBlue
        case .protectedLocalOnly:
            return .safetyGreen
        }
    }

    public var egressPolicy: EgressPolicy {
        switch self {
        case .onlineAllowedRag:
            return .approvedCloud
        case .protectedLocalOnly:
            return .never
        }
    }
}

/// Workspace Knowledge Browser featuring:
/// - Full-text FTS5 search bar (`NormalFtsIndex`)
/// - Filter chips (`All`, `Notes`, `Datasets`, `Documents`, `Cloud-Approved`, `Local-Only`)
/// - Compact file import privacy tier choice (`Online-Allowed RAG` vs `Protected Local-Only`) when `!isDeviceOnly`
/// - Record cards with egress & sync policy badges
/// - `"New Note"` button & `.fileImporter` button for PDF / CSV / Markdown / Image OCR import (`DocumentIngestor`)
/// - `"Analyze CSV"` quick action, `"Move to Vault"` 4-stage `TierTransitionEngine` action, swipe-to-delete, and `SourceViewerSheet`.
public struct KnowledgeBrowserScreen: View {
    @Environment(\.colorScheme) private var colorScheme

    @Binding public var searchQuery: String
    @Binding public var selectedFilter: KnowledgeFilterChip

    public let records: [NormalRecordEntity]
    public let searchSnippetsById: [String: String]
    public let isDeviceOnly: Bool
    public let isVaultUnlocked: Bool
    public let activeTransitionStage: TransitionStage?
    public let statusMessage: String?
    public let blobStore: AttachmentBlobStore?

    public let onNewNote: () -> Void
    public let onEditNote: (NormalRecordEntity) -> Void
    public let onAnalyzeCsv: (NormalRecordEntity) -> Void
    public let onMoveToVault: (NormalRecordEntity) -> Void
    public let onDeleteRecord: (NormalRecordEntity) -> Void
    public let onImportFileURL: ((URL) -> Void)?
    public let onImportDocumentData: ((Data, String) -> Void)?
    public let onImportDocumentWithPolicy: ((Data, String, EgressPolicy) -> Void)?
    public let onAskAiAboutRecord: ((NormalRecordEntity) -> Void)?

    @State private var showFileImporter: Bool = false
    @State private var selectedImportTier: KnowledgeImportPrivacyTier = .onlineAllowedRag
    @State private var inspectedRecord: NormalRecordEntity?
    @State private var pendingDeleteRecord: NormalRecordEntity?

    public static var supportedImportTypes: [UTType] {
        var types: [UTType] = [
            .pdf,
            .commaSeparatedText,
            .tabSeparatedText,
            .spreadsheet,
            .plainText,
            .json,
            .png,
            .jpeg,
            .heic,
            .webP,
        ]
        for ext in ["md", "docx", "xlsx"] {
            if let utType = UTType(filenameExtension: ext), !types.contains(utType) {
                types.append(utType)
            }
        }
        return types
    }

    /// Resolves the effective `EgressPolicy` for newly imported files:
    /// defaults to `.approvedCloud` (`Online-Allowed RAG`) when `!isDeviceOnly`, and `.never` when `isDeviceOnly`.
    public static func resolvedImportEgressPolicy(
        isDeviceOnly: Bool,
        selectedTier: KnowledgeImportPrivacyTier = .onlineAllowedRag
    ) -> EgressPolicy {
        isDeviceOnly ? .never : selectedTier.egressPolicy
    }

    private var effectiveImportEgressPolicy: EgressPolicy {
        Self.resolvedImportEgressPolicy(isDeviceOnly: isDeviceOnly, selectedTier: selectedImportTier)
    }

    public init(
        searchQuery: Binding<String>,
        selectedFilter: Binding<KnowledgeFilterChip>,
        records: [NormalRecordEntity],
        searchSnippetsById: [String: String] = [:],
        isDeviceOnly: Bool = true,
        isVaultUnlocked: Bool = false,
        activeTransitionStage: TransitionStage? = nil,
        statusMessage: String? = nil,
        blobStore: AttachmentBlobStore? = nil,
        onNewNote: @escaping () -> Void,
        onEditNote: @escaping (NormalRecordEntity) -> Void = { _ in },
        onAnalyzeCsv: @escaping (NormalRecordEntity) -> Void = { _ in },
        onMoveToVault: @escaping (NormalRecordEntity) -> Void = { _ in },
        onDeleteRecord: @escaping (NormalRecordEntity) -> Void = { _ in },
        onImportFileURL: ((URL) -> Void)? = nil,
        onImportDocumentData: ((Data, String) -> Void)? = nil,
        onAskAiAboutRecord: ((NormalRecordEntity) -> Void)? = nil,
        onImportDocumentWithPolicy: ((Data, String, EgressPolicy) -> Void)? = nil
    ) {
        self._searchQuery = searchQuery
        self._selectedFilter = selectedFilter
        self.records = records
        self.searchSnippetsById = searchSnippetsById
        self.isDeviceOnly = isDeviceOnly
        self.isVaultUnlocked = isVaultUnlocked
        self.activeTransitionStage = activeTransitionStage
        self.statusMessage = statusMessage
        self.blobStore = blobStore
        self.onNewNote = onNewNote
        self.onEditNote = onEditNote
        self.onAnalyzeCsv = onAnalyzeCsv
        self.onMoveToVault = onMoveToVault
        self.onDeleteRecord = onDeleteRecord
        self.onImportFileURL = onImportFileURL
        self.onImportDocumentData = onImportDocumentData
        self.onImportDocumentWithPolicy = onImportDocumentWithPolicy
        self.onAskAiAboutRecord = onAskAiAboutRecord
    }

    public init(
        searchQuery: Binding<String>,
        selectedFilter: Binding<KnowledgeFilterChip>,
        records: [NormalRecordEntity],
        searchSnippetsById: [String: String] = [:],
        isDeviceOnly: Bool = true,
        isVaultUnlocked: Bool = false,
        activeTransitionStage: TransitionStage? = nil,
        statusMessage: String? = nil,
        blobStore: AttachmentBlobStore? = nil,
        onNewNote: @escaping () -> Void,
        onEditNote: @escaping (NormalRecordEntity) -> Void = { _ in },
        onAnalyzeCsv: @escaping (NormalRecordEntity) -> Void = { _ in },
        onMoveToVault: @escaping (NormalRecordEntity) -> Void = { _ in },
        onDeleteRecord: @escaping (NormalRecordEntity) -> Void = { _ in },
        onImportFileURL: ((URL) -> Void)? = nil,
        onImportDocumentData: ((Data, String) -> Void)? = nil,
        onImportDocumentWithPolicy: ((Data, String, EgressPolicy) -> Void)?,
        onAskAiAboutRecord: ((NormalRecordEntity) -> Void)?
    ) {
        self.init(
            searchQuery: searchQuery,
            selectedFilter: selectedFilter,
            records: records,
            searchSnippetsById: searchSnippetsById,
            isDeviceOnly: isDeviceOnly,
            isVaultUnlocked: isVaultUnlocked,
            activeTransitionStage: activeTransitionStage,
            statusMessage: statusMessage,
            blobStore: blobStore,
            onNewNote: onNewNote,
            onEditNote: onEditNote,
            onAnalyzeCsv: onAnalyzeCsv,
            onMoveToVault: onMoveToVault,
            onDeleteRecord: onDeleteRecord,
            onImportFileURL: onImportFileURL,
            onImportDocumentData: onImportDocumentData,
            onAskAiAboutRecord: onAskAiAboutRecord,
            onImportDocumentWithPolicy: onImportDocumentWithPolicy
        )
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        VStack(spacing: 0) {
            topHeaderBar(trust: trust)

            if let statusMessage, !statusMessage.isEmpty {
                HStack(spacing: 8) {
                    Image(systemName: "info.circle.fill")
                        .foregroundStyle(trust.safetyGreen)
                    Text(statusMessage)
                        .font(.caption)
                        .foregroundStyle(trust.primaryInk)
                    Spacer()
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
                .background(trust.safetyGreenContainer)
            }

            if let stage = activeTransitionStage {
                TierTransitionStepperBanner(activeStage: stage)
                    .padding(.horizontal, 16)
                    .padding(.top, 10)
            }

            if records.isEmpty {
                emptyCorpusState(trust: trust)
            } else {
                List {
                    ForEach(records) { record in
                        recordCardRow(record, trust: trust)
                            .listRowInsets(EdgeInsets(top: 6, leading: 14, bottom: 6, trailing: 14))
                            .listRowSeparator(.hidden)
                            .listRowBackground(Color.clear)
                            .swipeActions(edge: .trailing, allowsFullSwipe: false) {
                                Button(role: .destructive) {
                                    pendingDeleteRecord = record
                                } label: {
                                    Label("Delete", systemImage: "trash")
                                }

                                Button {
                                    onMoveToVault(record)
                                } label: {
                                    Label("Move to Vault", systemImage: "lock.shield")
                                }
                                .tint(trust.vaultAmber)
                            }
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            }
        }
        .background(trust.canvasBackground.ignoresSafeArea())
        .fileImporter(
            isPresented: $showFileImporter,
            allowedContentTypes: Self.supportedImportTypes,
            allowsMultipleSelection: false
        ) { result in
            handleImportedFile(result)
        }
        .sheet(item: $inspectedRecord) { record in
            let resolvedDataset = resolveCsvDataset(for: record)
            SourceViewerSheet(
                record: record,
                isDeviceOnly: isDeviceOnly,
                isVaultUnlocked: isVaultUnlocked,
                parsedDataset: resolvedDataset,
                onEditNote: { target in
                    inspectedRecord = nil
                    onEditNote(target)
                },
                onAnalyzeCsv: { target in
                    inspectedRecord = nil
                    onAnalyzeCsv(target)
                },
                onAskAi: onAskAiAboutRecord.map { cb in
                    { target in
                        inspectedRecord = nil
                        cb(target)
                    }
                },
                onMoveToVault: { target in
                    inspectedRecord = nil
                    onMoveToVault(target)
                },
                onDelete: { target in
                    inspectedRecord = nil
                    onDeleteRecord(target)
                },
                onClose: {
                    inspectedRecord = nil
                }
            )
        }
        .alert(
            "Delete Workspace Record?",
            isPresented: Binding(
                get: { pendingDeleteRecord != nil },
                set: { if !$0 { pendingDeleteRecord = nil } }
            ),
            presenting: pendingDeleteRecord
        ) { target in
            Button("Cancel", role: .cancel) {
                pendingDeleteRecord = nil
            }
            Button("Delete", role: .destructive) {
                pendingDeleteRecord = nil
                onDeleteRecord(target)
            }
        } message: { target in
            Text("Delete \"\(SafeContentPolicy.stripHtmlAndScripts(target.title))\" from your local knowledge database and FTS5 index?")
        }
    }

    // MARK: - Top Search, Actions & Filter Strip

    @ViewBuilder
    private func topHeaderBar(trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Knowledge")
                        .font(.title3.weight(.bold))
                        .foregroundStyle(trust.primaryInk)
                    Text("\(records.count) active source\(records.count == 1 ? "" : "s") · SQLite FTS5")
                        .font(.caption2)
                        .foregroundStyle(trust.secondaryInk)
                }

                Spacer()

                Button {
                    showFileImporter = true
                } label: {
                    Label("Import", systemImage: "doc.badge.plus")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .accessibilityLabel("Import PDF, Word, Excel, CSV, Markdown, or Image OCR")

                Button {
                    onNewNote()
                } label: {
                    Label("New Note", systemImage: "square.and.pencil")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.borderedProminent)
                .tint(trust.safetyGreen)
                .controlSize(.small)
            }

            if !isDeviceOnly {
                importPrivacySegmentedBar(trust: trust)
            }

            // Full-text FTS5 Search Bar
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .font(.subheadline)
                    .foregroundStyle(trust.secondaryInk)

                TextField("Search notes, PDFs, OCR text & CSV datasets…", text: $searchQuery)
                    .font(.subheadline)
                    .foregroundStyle(trust.primaryInk)
                    .submitLabel(.search)

                if !searchQuery.isEmpty {
                    Button {
                        searchQuery = ""
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                            .foregroundStyle(trust.secondaryInk)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear search query")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(trust.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(trust.outlineSubtle, lineWidth: 1)
            )

            // Filter Chips
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(KnowledgeFilterChip.allCases) { chip in
                        let selected = (selectedFilter == chip)
                        Button {
                            selectedFilter = chip
                        } label: {
                            HStack(spacing: 5) {
                                Image(systemName: chip.systemImage)
                                    .font(.caption2)
                                Text(chip.title)
                                    .font(.caption.weight(.semibold))
                            }
                            .foregroundStyle(selected ? Color.white : trust.primaryInk)
                            .padding(.horizontal, 11)
                            .padding(.vertical, 6)
                            .background(
                                Capsule(style: .continuous)
                                    .fill(selected ? trust.safetyGreen : trust.surfaceElevated)
                            )
                            .overlay(
                                Capsule(style: .continuous)
                                    .strokeBorder(selected ? trust.safetyGreenBorder : trust.outlineSubtle, lineWidth: 1)
                            )
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .liquidGlassHeader()
    }

    @ViewBuilder
    private func importPrivacySegmentedBar(trust: TrustColors) -> some View {
        HStack(spacing: 6) {
            Text("Import:")
                .font(.caption2.weight(.semibold))
                .foregroundStyle(trust.secondaryInk)

            HStack(spacing: 4) {
                ForEach(KnowledgeImportPrivacyTier.allCases) { tier in
                    let isSelected = (selectedImportTier == tier)
                    let style = trust.style(for: tier.badgeTone)
                    Button {
                        withAnimation(.easeInOut(duration: 0.16)) {
                            selectedImportTier = tier
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: tier.systemImage)
                                .font(.caption2.weight(.semibold))
                            Text(tier.title)
                                .font(.caption2.weight(.semibold))
                                .lineLimit(1)
                                .minimumScaleFactor(0.82)
                        }
                        .foregroundStyle(isSelected ? style.foreground : trust.secondaryInk)
                        .padding(.horizontal, 9)
                        .padding(.vertical, 5)
                        .frame(maxWidth: .infinity)
                        .background(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .fill(isSelected ? style.background : Color.clear)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .strokeBorder(isSelected ? style.border : Color.clear, lineWidth: 1)
                        )
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Import privacy tier: \(tier.title)")
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
            .padding(3)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(trust.surfaceElevated)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(trust.outlineSubtle, lineWidth: 1)
            )
        }
    }

    // MARK: - Empty State

    @ViewBuilder
    private func emptyCorpusState(trust: TrustColors) -> some View {
        let hasActiveFilters = !searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || selectedFilter != .all

        VStack(spacing: 14) {
            Spacer()
            Image(systemName: hasActiveFilters ? "magnifyingglass" : "books.vertical.fill")
                .font(.system(size: 38))
                .foregroundStyle(trust.safetyGreen)

            Text(hasActiveFilters ? "No Matching Sources" : "Your Local Knowledge Corpus Is Empty")
                .font(.headline)
                .foregroundStyle(trust.primaryInk)

            Text(
                hasActiveFilters
                    ? "No workspace records matched your current FTS5 search query or policy filter."
                    : "Create a Markdown note or import PDFs, CSV spreadsheets, Markdown files, or photos for on-device Vision OCR."
            )
            .font(.subheadline)
            .foregroundStyle(trust.secondaryInk)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 28)

            HStack(spacing: 10) {
                if hasActiveFilters {
                    Button("Clear Filters") {
                        searchQuery = ""
                        selectedFilter = .all
                    }
                    .buttonStyle(.bordered)
                } else {
                    Button {
                        onNewNote()
                    } label: {
                        Label("New Note", systemImage: "square.and.pencil")
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(trust.safetyGreen)

                    Button {
                        showFileImporter = true
                    } label: {
                        Label("Import File", systemImage: "doc.badge.plus")
                    }
                    .buttonStyle(.bordered)
                }
            }
            Spacer()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    // MARK: - Record Card

    @ViewBuilder
    private func recordCardRow(_ record: NormalRecordEntity, trust: TrustColors) -> some View {
        let egressTone: TrustBadgeTone = {
            switch record.egressPolicy {
            case .never:
                return .safetyGreen
            case .ciphertextOnly:
                return .vaultAmber
            case .approvedCloud:
                return .cloudBlue
            }
        }()

        let egressLabel: String = {
            switch record.egressPolicy {
            case .never:
                return "Local Only"
            case .ciphertextOnly:
                return "Ciphertext Only"
            case .approvedCloud:
                return "Cloud Approved"
            }
        }()

        let snippetText: String = {
            if let ftsSnippet = searchSnippetsById[record.id], !ftsSnippet.isEmpty {
                return SafeContentPolicy.stripHtmlAndScripts(ftsSnippet)
            }
            let raw = SafeContentPolicy.stripHtmlAndScripts(record.markdownBody)
                .replacingOccurrences(of: "\n", with: " ")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            return raw.count > 180 ? String(raw.prefix(180)) + "…" : raw
        }()

        VStack(alignment: .leading, spacing: 10) {
            Button {
                inspectedRecord = record
            } label: {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: SourceViewerSheet.iconName(for: record.kind))
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(trust.style(for: egressTone).foreground)
                            .frame(width: 26, height: 26)
                            .background(
                                RoundedRectangle(cornerRadius: 7, style: .continuous)
                                    .fill(trust.style(for: egressTone).background)
                            )

                        VStack(alignment: .leading, spacing: 2) {
                            Text(SafeContentPolicy.stripHtmlAndScripts(record.title))
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(trust.primaryInk)
                                .lineLimit(1)

                            Text("\(record.kind.rawValue.capitalized) · v\(record.revision)\(record.datasetRowCount.map { " · \($0) rows" } ?? "") · \(SourceViewerSheet.shortTimestamp(record.updatedAt))")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(trust.secondaryInk)
                        }

                        Spacer(minLength: 4)

                        VStack(alignment: .trailing, spacing: 4) {
                            TrustBadgePill(
                                label: egressLabel,
                                systemImage: record.egressPolicy == .approvedCloud ? "cloud.fill" : "checkmark.shield.fill",
                                tone: egressTone
                            )
                            if record.syncPolicy == .ciphertextOptIn {
                                TrustBadgePill(
                                    label: "E2EE Sync",
                                    systemImage: "lock.icloud.fill",
                                    tone: .vaultAmber
                                )
                            }
                        }
                    }

                    if !snippetText.isEmpty {
                        Text(snippetText)
                            .font(.caption)
                            .foregroundStyle(trust.secondaryInk)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                }
            }
            .buttonStyle(.plain)

            Divider().overlay(trust.outlineSubtle)

            HStack(spacing: 8) {
                Button {
                    inspectedRecord = record
                } label: {
                    Label("Preview", systemImage: "eye")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .controlSize(.mini)

                if record.kind == .dataset {
                    Button {
                        onAnalyzeCsv(record)
                    } label: {
                        Label("Analyze CSV", systemImage: "chart.bar.xaxis")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(trust.safetyGreen)
                    .controlSize(.mini)
                } else if record.kind == .note {
                    Button {
                        onEditNote(record)
                    } label: {
                        Label("Edit", systemImage: "pencil")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.mini)
                }

                Button {
                    onMoveToVault(record)
                } label: {
                    Label("Move to Vault", systemImage: "lock.shield")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .tint(trust.vaultAmber)
                .controlSize(.mini)

                Spacer()

                Button(role: .destructive) {
                    pendingDeleteRecord = record
                } label: {
                    Image(systemName: "trash")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)
                .tint(trust.dangerRed)
                .controlSize(.mini)
                .accessibilityLabel("Delete \(record.title)")
            }
        }
        .vaultSurfaceCard()
    }

    // MARK: - Helpers

    private func resolveCsvDataset(for record: NormalRecordEntity) -> ParsedCsvDataset? {
        guard record.kind == .dataset else { return nil }
        if let hash = record.attachmentBlobHash,
           let blobStore,
           blobStore.hasBlob(hash: hash),
           let rawData = try? blobStore.readBlob(hash: hash) {
            if record.attachmentMimeType == OfficeDocumentExtractor.xlsxMimeType,
               let xlsxCsv = try? OfficeDocumentExtractor.extractXlsxCsv(from: rawData),
               let parsedXlsx = try? CsvDatasetParser.parse(xlsxCsv, delimiter: ",") {
                return parsedXlsx
            }
            let isTsv = (record.attachmentMimeType == "text/tab-separated-values")
            if let parsed = try? CsvDatasetParser.parse(data: rawData, delimiter: isTsv ? "\t" : nil) {
                return parsed
            }
        }
        return try? CsvDatasetParser.parse(record.markdownBody)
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
        let importPolicy = effectiveImportEgressPolicy
        if let onImportDocumentWithPolicy {
            if let data = try? Data(contentsOf: fileURL, options: [.mappedIfSafe]) {
                onImportDocumentWithPolicy(data, fileURL.lastPathComponent, importPolicy)
            } else {
                onImportFileURL?(fileURL)
            }
        } else if let onImportDocumentData {
            if let data = try? Data(contentsOf: fileURL, options: [.mappedIfSafe]) {
                onImportDocumentData(data, fileURL.lastPathComponent)
            } else {
                onImportFileURL?(fileURL)
            }
        } else {
            onImportFileURL?(fileURL)
        }
    }
}
