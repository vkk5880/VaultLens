import Foundation
import SwiftUI
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage

/// Editable note draft model supporting both `NORMAL` workspace notes and `VAULT` sealed notes.
public struct NoteEditorDraft: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public var title: String
    public var markdownBody: String
    public var tags: [String]
    public var isVaultTier: Bool
    public var allowCloudAi: Bool
    public var allowCiphertextSync: Bool
    public let baseRevision: Int64?
    public let isNewNote: Bool

    public init(
        id: String = UUID().uuidString.lowercased(),
        title: String = "",
        markdownBody: String = "",
        tags: [String] = [],
        isVaultTier: Bool = false,
        allowCloudAi: Bool = false,
        allowCiphertextSync: Bool = false,
        baseRevision: Int64? = nil,
        isNewNote: Bool = true
    ) {
        self.id = id
        self.title = title
        self.markdownBody = markdownBody
        self.tags = tags
        self.isVaultTier = isVaultTier
        self.allowCloudAi = isVaultTier ? false : allowCloudAi
        self.allowCiphertextSync = isVaultTier ? false : allowCiphertextSync
        self.baseRevision = baseRevision
        self.isNewNote = isNewNote
    }

    public init(normalRecord: NormalRecordEntity) {
        self.init(
            id: normalRecord.id,
            title: normalRecord.title,
            markdownBody: normalRecord.markdownBody,
            tags: normalRecord.tags,
            isVaultTier: false,
            allowCloudAi: normalRecord.egressPolicy == .approvedCloud,
            allowCiphertextSync: normalRecord.syncPolicy == .ciphertextOptIn,
            baseRevision: normalRecord.revision,
            isNewNote: false
        )
    }

    public init(vaultItem: VaultUnlockedItem) {
        self.init(
            id: vaultItem.id,
            title: vaultItem.title,
            markdownBody: vaultItem.secretOrBody,
            tags: vaultItem.tags,
            isVaultTier: true,
            allowCloudAi: false,
            allowCiphertextSync: false,
            baseRevision: vaultItem.revision,
            isNewNote: false
        )
    }

    /// Resolves a contract-valid `RecordPolicy` for this note draft.
    /// Guarantees `egress == .ciphertextOnly` when `allowCiphertextSync && !allowCloudAi`
    /// so `RecordPolicy` invariant (`NEVER egress requires NEVER sync`) holds 100%.
    public func resolvedRecordPolicy(version: Int64 = 1) -> RecordPolicy {
        if isVaultTier {
            return RecordPolicy.defaultLocalOnly(tier: .vault, version: max(1, version))
        }
        let egress: EgressPolicy
        let sync: SyncPolicy
        if allowCloudAi && allowCiphertextSync {
            egress = .approvedCloud
            sync = .ciphertextOptIn
        } else if allowCloudAi {
            egress = .approvedCloud
            sync = .never
        } else if allowCiphertextSync {
            egress = .ciphertextOnly
            sync = .ciphertextOptIn
        } else {
            egress = .never
            sync = .never
        }
        return (try? RecordPolicy(
            storage: .normal,
            egress: egress,
            sync: sync,
            version: max(1, version)
        )) ?? RecordPolicy.defaultLocalOnly(tier: .normal, version: max(1, version))
    }
}

/// Markdown formatting toolbar snippets for `MarkdownNoteEditorScreen`.
public enum MarkdownFormatAction: String, CaseIterable, Sendable, Identifiable {
    case h1 = "H1"
    case h2 = "H2"
    case bold = "Bold"
    case italic = "Italic"
    case bullet = "Bullet"
    case checklist = "Checklist"
    case code = "Code"
    case table = "Table"

    public var id: String { rawValue }

    public var label: String { rawValue }

    public var systemImage: String {
        switch self {
        case .h1:
            return "textformat.size.larger"
        case .h2:
            return "textformat.size"
        case .bold:
            return "bold"
        case .italic:
            return "italic"
        case .bullet:
            return "list.bullet"
        case .checklist:
            return "checklist"
        case .code:
            return "chevron.left.forwardslash.chevron.right"
        case .table:
            return "tablecells"
        }
    }

    public func apply(to currentText: String) -> String {
        let needsLeadingNewline = !currentText.isEmpty && !currentText.hasSuffix("\n")
        let linePrefix = needsLeadingNewline ? "\n" : ""

        switch self {
        case .h1:
            return currentText + "\(linePrefix)# "
        case .h2:
            return currentText + "\(linePrefix)## "
        case .bold:
            return currentText + "**bold**"
        case .italic:
            return currentText + "_italic_"
        case .bullet:
            return currentText + "\(linePrefix)- "
        case .checklist:
            return currentText + "\(linePrefix)- [ ] "
        case .code:
            return currentText + "\(linePrefix)```\ncode\n```\n"
        case .table:
            return currentText + "\(linePrefix)| Column A | Column B |\n| --- | --- |\n| Value 1 | Value 2 |\n"
        }
    }
}

public enum MarkdownEditorTabMode: String, CaseIterable, Sendable, Identifiable {
    case write = "WRITE"
    case preview = "PREVIEW"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .write:
            return "Write"
        case .preview:
            return "Preview"
        }
    }
}

/// Full-height Markdown note editor featuring:
/// - Compact collapsible single-row privacy summary pill (`Normal • Local Only` vs `Cloud AI Approved`
///   vs `Ciphertext Sync Opt-In`) that expands on tap so the editor viewport preserves >70% vertical writing height!
/// - Horizontal scrolling Markdown formatting toolbar (`H1`, `H2`, `Bold`, `Italic`, `Bullet`, `Checklist`, `Code`, `Table`)
/// - `Write` / `Preview` segmented toggle (`SafeMarkdownView`) + `Save` button.
public struct MarkdownNoteEditorScreen: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    @State private var draft: NoteEditorDraft
    @State private var initialSnapshot: NoteEditorDraft
    @State private var editorMode: MarkdownEditorTabMode = .write
    @State private var isPrivacyPillExpanded: Bool = false
    @State private var tagsInput: String
    @State private var showDiscardConfirmation: Bool = false

    public let isDeviceOnly: Bool
    public let onSave: (NoteEditorDraft) -> Void
    public let onCancel: (() -> Void)?

    public init(
        draft: NoteEditorDraft = NoteEditorDraft(),
        isDeviceOnly: Bool = true,
        onSave: @escaping (NoteEditorDraft) -> Void,
        onCancel: (() -> Void)? = nil
    ) {
        self._draft = State(initialValue: draft)
        self._initialSnapshot = State(initialValue: draft)
        self._tagsInput = State(initialValue: draft.tags.joined(separator: ", "))
        self.isDeviceOnly = isDeviceOnly
        self.onSave = onSave
        self.onCancel = onCancel
    }

    private var isDirty: Bool {
        draft != initialSnapshot || parsedTags != initialSnapshot.tags
    }

    private var parsedTags: [String] {
        tagsInput
            .split(separator: ",")
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
    }

    private var canSave: Bool {
        !draft.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
            !draft.markdownBody.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var wordCount: Int {
        draft.markdownBody
            .split(whereSeparator: { $0.isWhitespace || $0.isNewline })
            .count
    }

    private var privacySummaryDescriptor: (label: String, icon: String, tone: TrustBadgeTone) {
        if draft.isVaultTier {
            return ("Vault • Sealed E2EE", "lock.shield.fill", .vaultAmber)
        }
        if draft.allowCloudAi && draft.allowCiphertextSync {
            return ("Cloud AI Approved • Ciphertext Sync Opt-In", "cloud.fill", .cloudBlue)
        }
        if draft.allowCloudAi {
            return ("Cloud AI Approved", "cloud.fill", .cloudBlue)
        }
        if draft.allowCiphertextSync {
            return ("Ciphertext Sync Opt-In", "lock.icloud.fill", .vaultAmber)
        }
        return ("Normal • Local Only", "checkmark.shield.fill", .safetyGreen)
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        NavigationStack {
            VStack(spacing: 8) {
                compactControlsHeader(trust: trust)

                if editorMode == .write {
                    formattingToolbar(trust: trust)

                    TextEditor(text: $draft.markdownBody)
                        .font(.system(.body, design: .default))
                        .foregroundStyle(trust.primaryInk)
                        .scrollContentBackground(.hidden)
                        .padding(10)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                        .background(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .fill(trust.surfaceCard)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 14, style: .continuous)
                                .strokeBorder(trust.outlineSubtle, lineWidth: 1)
                        )
                        .padding(.horizontal, 12)
                        .padding(.bottom, 8)
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 12) {
                            if draft.markdownBody.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                Text("Nothing to preview yet — switch to Write to author Markdown.")
                                    .font(.subheadline)
                                    .foregroundStyle(trust.secondaryInk)
                            } else {
                                SafeMarkdownView(
                                    markdown: draft.markdownBody,
                                    isDeviceOnly: isDeviceOnly || draft.isVaultTier || !draft.allowCloudAi
                                )
                            }
                        }
                        .padding(14)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .fill(trust.surfaceCard)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 14, style: .continuous)
                            .strokeBorder(trust.outlineSubtle, lineWidth: 1)
                    )
                    .padding(.horizontal, 12)
                    .padding(.bottom, 8)
                }
            }
            .padding(.top, 6)
            .background(trust.canvasBackground.ignoresSafeArea())
            .navigationTitle(draft.isNewNote ? "New Markdown Note" : "Edit Note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        if isDirty {
                            showDiscardConfirmation = true
                        } else {
                            closeEditor()
                        }
                    }
                }

                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        commitSave()
                    }
                    .fontWeight(.bold)
                    .disabled(!canSave)
                }
            }
            .alert("Discard Unsaved Note Changes?", isPresented: $showDiscardConfirmation) {
                Button("Keep Editing", role: .cancel) {}
                Button("Discard", role: .destructive) {
                    closeEditor()
                }
            } message: {
                Text("Your local Markdown edits have not been saved yet.")
            }
        }
    }

    // MARK: - Compact Privacy Summary Pill & Title Row

    @ViewBuilder
    private func compactControlsHeader(trust: TrustColors) -> some View {
        let summary = privacySummaryDescriptor
        let pillStyle = trust.style(for: summary.tone)

        VStack(alignment: .leading, spacing: 8) {
            // Single-row compact collapsible privacy summary pill + Write/Preview segmented toggle
            HStack(spacing: 8) {
                Button {
                    guard !draft.isVaultTier else { return }
                    withAnimation(.easeInOut(duration: 0.18)) {
                        isPrivacyPillExpanded.toggle()
                    }
                } label: {
                    HStack(spacing: 5) {
                        Image(systemName: summary.icon)
                            .font(.caption2.weight(.semibold))
                        Text(summary.label)
                            .font(.caption.weight(.semibold))
                            .lineLimit(1)
                        if !draft.isVaultTier {
                            Image(systemName: isPrivacyPillExpanded ? "chevron.up" : "chevron.down")
                                .font(.system(size: 9, weight: .bold))
                        }
                    }
                    .foregroundStyle(pillStyle.foreground)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(
                        Capsule(style: .continuous)
                            .fill(pillStyle.background)
                    )
                    .overlay(
                        Capsule(style: .continuous)
                            .strokeBorder(pillStyle.border, lineWidth: 1)
                    )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Note privacy policy: \(summary.label)")

                Spacer(minLength: 4)

                Text("\(wordCount)w")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(trust.secondaryInk)

                Picker("Mode", selection: $editorMode) {
                    ForEach(MarkdownEditorTabMode.allCases) { mode in
                        Text(mode.title).tag(mode)
                    }
                }
                .pickerStyle(.segmented)
                .frame(width: 142)
            }

            // Expanded privacy policy drawer (collapsed by default so editor gets >70% height)
            if isPrivacyPillExpanded && !draft.isVaultTier {
                VStack(alignment: .leading, spacing: 10) {
                    Toggle(isOn: $draft.allowCloudAi) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Cloud AI Approved")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(trust.primaryInk)
                            Text("Allow PII-scrubbed excerpts in Hybrid Cloud prompts when Device Only is OFF.")
                                .font(.caption2)
                                .foregroundStyle(trust.secondaryInk)
                        }
                    }
                    .tint(trust.cloudBlue)

                    Toggle(isOn: $draft.allowCiphertextSync) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("Ciphertext Sync Opt-In")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(trust.primaryInk)
                            Text("Sync AES-256-GCM encrypted ciphertext across your signed-in devices.")
                                .font(.caption2)
                                .foregroundStyle(trust.secondaryInk)
                        }
                    }
                    .tint(trust.vaultAmber)

                    HStack(spacing: 8) {
                        Text("Tags:")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(trust.secondaryInk)
                        TextField("comma-separated tags", text: $tagsInput)
                            .font(.caption)
                            .textFieldStyle(.roundedBorder)

                        if draft.allowCloudAi || draft.allowCiphertextSync {
                            Button("Local Only") {
                                draft.allowCloudAi = false
                                draft.allowCiphertextSync = false
                            }
                            .font(.caption.weight(.semibold))
                            .buttonStyle(.bordered)
                            .tint(trust.safetyGreen)
                            .controlSize(.mini)
                        }
                    }
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .fill(trust.surfaceElevated)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(trust.outlineSubtle, lineWidth: 1)
                )
            }

            // Compact Note Title Field
            TextField("Note title…", text: $draft.title)
                .font(.headline)
                .foregroundStyle(trust.primaryInk)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(trust.surfaceCard)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(trust.outlineSubtle, lineWidth: 1)
                )
        }
        .padding(.horizontal, 12)
    }

    // MARK: - Horizontal Markdown Formatting Toolbar

    @ViewBuilder
    private func formattingToolbar(trust: TrustColors) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(MarkdownFormatAction.allCases) { action in
                    Button {
                        draft.markdownBody = action.apply(to: draft.markdownBody)
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: action.systemImage)
                                .font(.caption2.weight(.semibold))
                            Text(action.label)
                                .font(.caption.weight(.semibold))
                        }
                        .foregroundStyle(trust.primaryInk)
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
                    .buttonStyle(.plain)
                    .accessibilityLabel("Insert \(action.label) Markdown")
                }
            }
            .padding(.horizontal, 12)
        }
    }

    // MARK: - Actions

    private func commitSave() {
        var updated = draft
        let cleanTitle = updated.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if cleanTitle.isEmpty {
            let firstLine = updated.markdownBody
                .split(separator: "\n")
                .first
                .map { String($0).trimmingCharacters(in: CharacterSet(charactersIn: "# ").union(.whitespaces)) }
                ?? ""
            updated.title = firstLine.isEmpty ? "Untitled Note" : String(firstLine.prefix(120))
        } else {
            updated.title = String(cleanTitle.prefix(256))
        }
        updated.tags = parsedTags
        onSave(updated)
        closeEditor()
    }

    private func closeEditor() {
        if let onCancel {
            onCancel()
        } else {
            dismiss()
        }
    }
}
