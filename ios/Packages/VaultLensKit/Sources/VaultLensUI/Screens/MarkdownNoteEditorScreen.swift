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

    // MARK: - Smart Auto-Naming

    private static let fencedCodeBlockRegex = try! NSRegularExpression(
        pattern: #"(?:```|~~~)[\s\S]*?(?:```|~~~)"#,
        options: []
    )
    private static let markdownImageInlineRegex = try! NSRegularExpression(
        pattern: #"!\[([^\]]*)\]\([^)]*\)"#,
        options: []
    )
    private static let markdownLinkInlineRegex = try! NSRegularExpression(
        pattern: #"\[([^\]]+)\]\([^)]*\)"#,
        options: []
    )
    private static let leadingListMarkerRegex = try! NSRegularExpression(
        pattern: #"^(?:[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+[.)]\s+)"#,
        options: []
    )
    private static let horizontalRuleOrTableSepRegex = try! NSRegularExpression(
        pattern: #"^[\s|\-:_*]+$"#,
        options: []
    )

    private static let conversationalPrefixes: [String] = [
        "just a quick note about ",
        "just a quick note on ",
        "just a note about ",
        "just a note on ",
        "this is a quick note about ",
        "this is a quick note on ",
        "this is a note about ",
        "this is a note on ",
        "this note is about ",
        "i need to remember to ",
        "don't forget to ",
        "do not forget to ",
        "remember to ",
        "i would like to ",
        "i want to ",
        "i need to ",
        "can you please ",
        "could you please ",
        "can you ",
        "could you ",
        "here is a ",
        "here is an ",
        "here is the ",
        "here is my ",
        "here is ",
        "here's a ",
        "here's an ",
        "here's the ",
        "here's my ",
        "here's ",
        "here are the ",
        "here are my ",
        "here are ",
        "this is a ",
        "this is an ",
        "this is the ",
        "this is my ",
        "this is ",
        "quick note: ",
        "quick note - ",
        "quick note about ",
        "quick note on ",
        "notes about ",
        "notes on ",
        "note about ",
        "note on ",
        "untitled note: ",
        "untitled note - ",
        "notes: ",
        "note: ",
        "memo: ",
        "draft: ",
        "please ",
        "hey, ",
        "hey ",
        "hi, ",
        "hi ",
        "hello, ",
        "hello ",
        "okay, ",
        "okay ",
        "ok, ",
        "ok ",
        "well, ",
        "so, ",
    ]

    private static let minorTitleWords: Set<String> = [
        "a", "an", "the", "and", "or", "but", "for", "nor",
        "on", "at", "to", "from", "by", "of", "in", "with", "vs", "via",
    ]

    private static let trailingDanglingWords: Set<String> = [
        "a", "an", "the", "and", "&", "or", "but", "for", "nor",
        "of", "to", "in", "on", "at", "by", "with", "from", "about",
    ]

    private static let knownAcronyms: [String: String] = [
        "ai": "AI",
        "rag": "RAG",
        "ocr": "OCR",
        "csv": "CSV",
        "tsv": "TSV",
        "pdf": "PDF",
        "sql": "SQL",
        "api": "API",
        "pii": "PII",
        "e2ee": "E2EE",
        "ram": "RAM",
        "fts5": "FTS5",
        "ios": "iOS",
        "ipados": "iPadOS",
        "macos": "macOS",
    ]

    /// Generates a crisp smart title from `markdownBody` (stripping Markdown `#`/`*`/fences/HTML,
    /// removing conversational prefixes, taking up to 6 meaningful words / 56 chars, capitalizing cleanly,
    /// with fallback `"Workspace Note"`).
    public static func generateSmartTitle(from markdownBody: String) -> String {
        let htmlStripped = SafeContentPolicy.stripHtmlAndScripts(markdownBody)
        let outsideFences = replaceRegex(fencedCodeBlockRegex, in: htmlStripped, with: "\n")

        if let proseTitle = extractSmartTitleCandidate(from: outsideFences) {
            return proseTitle
        }
        if let codeFallbackTitle = extractSmartTitleCandidate(from: htmlStripped) {
            return codeFallbackTitle
        }
        return "Workspace Note"
    }

    private static func extractSmartTitleCandidate(from text: String) -> String? {
        let trimPunctuation = CharacterSet(charactersIn: ".,;:!?\"'()[]{}<>—–-")

        for rawLine in text.components(separatedBy: .newlines) {
            let trimmedLine = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmedLine.isEmpty else { continue }
            if trimmedLine.hasPrefix("```") || trimmedLine.hasPrefix("~~~") {
                continue
            }
            let fullRange = NSRange(trimmedLine.startIndex..<trimmedLine.endIndex, in: trimmedLine)
            if horizontalRuleOrTableSepRegex.firstMatch(in: trimmedLine, options: [], range: fullRange) != nil {
                continue
            }

            var cleaned = replaceRegex(markdownImageInlineRegex, in: trimmedLine, with: "$1")
            cleaned = replaceRegex(markdownLinkInlineRegex, in: cleaned, with: "$1")

            // Strip leading heading '#', blockquote '>', and list / checklist markers
            while true {
                let next = cleaned
                    .drop(while: { $0 == "#" || $0 == ">" || $0.isWhitespace })
                let candidate = String(next)
                let listStripped = replaceRegex(leadingListMarkerRegex, in: candidate, with: "")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                if listStripped == cleaned {
                    break
                }
                cleaned = listStripped
            }

            cleaned = cleaned
                .replacingOccurrences(of: "|", with: " ")
                .replacingOccurrences(of: "**", with: "")
                .replacingOccurrences(of: "__", with: "")
                .replacingOccurrences(of: "~~", with: "")
                .replacingOccurrences(of: "`", with: "")
                .replacingOccurrences(of: "*", with: "")
                .replacingOccurrences(of: " _", with: " ")
                .replacingOccurrences(of: "_ ", with: " ")
                .trimmingCharacters(in: CharacterSet(charactersIn: "_ ").union(.whitespacesAndNewlines))

            cleaned = stripConversationalPrefixes(from: cleaned)
            guard !cleaned.isEmpty else { continue }
            if cleaned.caseInsensitiveCompare("Untitled Note") == .orderedSame ||
                cleaned.caseInsensitiveCompare("Untitled") == .orderedSame {
                continue
            }

            let rawTokens = cleaned
                .split(whereSeparator: { $0.isWhitespace })
                .map { String($0).trimmingCharacters(in: trimPunctuation) }
                .filter { token in
                    token == "&" || token.unicodeScalars.contains(where: { CharacterSet.alphanumerics.contains($0) })
                }

            guard !rawTokens.isEmpty else { continue }

            var chosen: [String] = []
            var charCount = 0
            for token in rawTokens {
                if chosen.count >= 6 { break }
                if chosen.isEmpty {
                    let first = token.count > 56 ? String(token.prefix(56)) : token
                    chosen.append(first)
                    charCount = first.count
                } else {
                    let candidateLength = charCount + 1 + token.count
                    if candidateLength > 56 {
                        break
                    }
                    chosen.append(token)
                    charCount = candidateLength
                }
            }

            while chosen.count > 1, let last = chosen.last, trailingDanglingWords.contains(last.lowercased()) {
                chosen.removeLast()
            }
            while chosen.count > 1, let first = chosen.first, first == "&" {
                chosen.removeFirst()
            }

            guard !chosen.isEmpty else { continue }

            let formatted = chosen.enumerated().map { idx, word -> String in
                let lower = word.lowercased()
                let isEdgeWord = (idx == 0 || idx == chosen.count - 1)
                if !isEdgeWord && minorTitleWords.contains(lower) {
                    return lower
                }
                return smartCapitalizeWord(word)
            }.joined(separator: " ")

            let finalTitle = formatted.trimmingCharacters(in: .whitespacesAndNewlines)
            if !finalTitle.isEmpty {
                return String(finalTitle.prefix(56)).trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }

        return nil
    }

    private static func stripConversationalPrefixes(from input: String) -> String {
        var current = input.trimmingCharacters(in: .whitespacesAndNewlines)
        var strippedAny = false

        while !current.isEmpty {
            let lower = current.lowercased()
            var matchedPrefix: String?
            for prefix in conversationalPrefixes {
                if lower.hasPrefix(prefix) {
                    matchedPrefix = prefix
                    break
                }
            }
            guard let prefix = matchedPrefix else { break }
            strippedAny = true
            current = String(current.dropFirst(prefix.count))
                .trimmingCharacters(in: CharacterSet(charactersIn: ":-—–, ").union(.whitespacesAndNewlines))
        }

        if strippedAny {
            let lower = current.lowercased()
            for article in ["a ", "an ", "the "] {
                if lower.hasPrefix(article) {
                    let remainder = String(current.dropFirst(article.count))
                        .trimmingCharacters(in: .whitespacesAndNewlines)
                    if !remainder.isEmpty {
                        current = remainder
                    }
                    break
                }
            }
        }

        return current
    }

    private static func smartCapitalizeWord(_ word: String) -> String {
        guard !word.isEmpty else { return word }
        let lower = word.lowercased()
        if let acronym = knownAcronyms[lower] {
            return acronym
        }
        // Preserve intentional internal uppercase (e.g., VaultLens, SQLite, Q3, AES-256-GCM)
        if word.dropFirst().contains(where: { $0.isUppercase }) {
            return word
        }
        guard let first = word.first else { return word }
        return String(first).uppercased() + word.dropFirst()
    }

    private static func replaceRegex(
        _ regex: NSRegularExpression,
        in text: String,
        with template: String
    ) -> String {
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.stringByReplacingMatches(in: text, options: [], range: range, withTemplate: template)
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
/// - Compact collapsible single-row privacy summary pill (`Vault • Strongly Protected (Local AI Only)` vs
///   `Online-Allowed • Cloud & Local RAG` vs `Protected • Local AI RAG Only`) that expands on tap so the
///   editor viewport preserves >70% vertical writing height!
/// - Smart auto-naming when the note title is left blank or `"Untitled Note"`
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

    public static func generateSmartTitle(from markdownBody: String) -> String {
        NoteEditorDraft.generateSmartTitle(from: markdownBody)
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
            return ("Vault • Strongly Protected (Local AI Only)", "lock.shield.fill", .vaultAmber)
        }
        if draft.allowCloudAi {
            let syncSuffix = draft.allowCiphertextSync ? " · E2EE Sync" : ""
            return ("Online-Allowed • Cloud & Local RAG\(syncSuffix)", "cloud.fill", .cloudBlue)
        }
        let syncSuffix = draft.allowCiphertextSync ? " · E2EE Sync" : ""
        return ("Protected • Local AI RAG Only\(syncSuffix)", "checkmark.shield.fill", .safetyGreen)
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
                        Image(systemName: isPrivacyPillExpanded ? "chevron.up" : "chevron.down")
                            .font(.system(size: 9, weight: .bold))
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
            if isPrivacyPillExpanded {
                VStack(alignment: .leading, spacing: 10) {
                    if draft.isVaultTier {
                        ragTierRow(
                            title: "Vault • Strongly Protected (Local AI Only)",
                            subtitle: "Encrypted at rest (AES-256-GCM), RAM-only RAG for Local AI, never sent directly to cloud.",
                            icon: "lock.shield.fill",
                            tone: .vaultAmber,
                            isSelected: true,
                            trust: trust,
                            onSelect: nil
                        )
                    } else {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("RAG Data Privacy Tier")
                                .font(.caption2.weight(.bold))
                                .foregroundStyle(trust.secondaryInk)

                            ragTierRow(
                                title: "Protected • Local AI RAG Only",
                                subtitle: "Indexed locally for Local AI RAG; requires Local AI redaction + user preview confirmation before Cloud sharing.",
                                icon: "checkmark.shield.fill",
                                tone: .safetyGreen,
                                isSelected: !draft.allowCloudAi,
                                trust: trust
                            ) {
                                draft.allowCloudAi = false
                            }

                            ragTierRow(
                                title: "Online-Allowed • Cloud & Local RAG",
                                subtitle: "Indexed for both Local AI and direct Cloud AI RAG when Device-Only Shield is OFF.",
                                icon: "cloud.fill",
                                tone: .cloudBlue,
                                isSelected: draft.allowCloudAi,
                                trust: trust
                            ) {
                                draft.allowCloudAi = true
                            }

                            HStack(alignment: .top, spacing: 6) {
                                Image(systemName: "lock.shield.fill")
                                    .font(.caption2)
                                    .foregroundStyle(trust.vaultAmber)
                                Text("Vault • Strongly Protected (Local AI Only): encrypted at rest, RAM-only RAG for Local AI, never sent directly to cloud (seal via Move to Vault).")
                                    .font(.caption2)
                                    .foregroundStyle(trust.secondaryInk)
                            }
                            .padding(.top, 2)
                        }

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
                    }

                    HStack(spacing: 8) {
                        Text("Tags:")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(trust.secondaryInk)
                        TextField("comma-separated tags", text: $tagsInput)
                            .font(.caption)
                            .textFieldStyle(.roundedBorder)

                        if !draft.isVaultTier && (draft.allowCloudAi || draft.allowCiphertextSync) {
                            Button("Protected Only") {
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
            TextField("Note title (leave blank to auto-name with AI)…", text: $draft.title)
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

    @ViewBuilder
    private func ragTierRow(
        title: String,
        subtitle: String,
        icon: String,
        tone: TrustBadgeTone,
        isSelected: Bool,
        trust: TrustColors,
        onSelect: (() -> Void)?
    ) -> some View {
        let style = trust.style(for: tone)
        let rowContent = HStack(alignment: .top, spacing: 8) {
            Image(systemName: icon)
                .font(.caption.weight(.semibold))
                .foregroundStyle(style.foreground)
                .padding(.top, 2)

            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(title)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(isSelected ? style.foreground : trust.primaryInk)
                    Spacer()
                    Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(isSelected ? style.foreground : trust.secondaryInk)
                }
                Text(subtitle)
                    .font(.caption2)
                    .foregroundStyle(trust.secondaryInk)
                    .multilineTextAlignment(.leading)
            }
        }
        .padding(8)
        .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .fill(isSelected ? style.background : trust.surfaceCard)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(isSelected ? style.border : trust.outlineSubtle, lineWidth: 1)
        )

        if let onSelect {
            Button(action: onSelect) {
                rowContent
            }
            .buttonStyle(.plain)
            .accessibilityAddTraits(isSelected ? .isSelected : [])
        } else {
            rowContent
        }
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
        if cleanTitle.isEmpty || cleanTitle.caseInsensitiveCompare("Untitled Note") == .orderedSame {
            updated.title = NoteEditorDraft.generateSmartTitle(from: updated.markdownBody)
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
