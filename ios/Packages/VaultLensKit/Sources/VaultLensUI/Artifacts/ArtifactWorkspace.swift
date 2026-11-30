import Foundation
import SwiftUI
import UIKit
import VaultLensContracts
import VaultLensTools

public enum ArtifactWorkspaceInspectorTab: String, CaseIterable, Sendable, Identifiable {
    case primary = "PRIMARY"
    case table = "TABLE"
    case sheet = "SHEET"
    case markdown = "MARKDOWN"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .primary:
            return "Visual"
        case .table:
            return "Table"
        case .sheet:
            return "Spreadsheet"
        case .markdown:
            return "Summary"
        }
    }
}

/// Full-screen or split-pane `ArtifactWorkspace` sheet/inspector allowing deep exploration of
/// charts, exact `Decimal` tables, spreadsheet quick-stats, native diagrams, and source lineage.
public struct ArtifactWorkspace: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    public let artifacts: [BoundRichArtifact]
    public let initialArtifactId: String?
    public let observedSource: ObservedInferenceSource
    public let onAskFollowUp: ((BoundRichArtifact) -> Void)?
    public let onSelectSource: ((String) -> Void)?
    public let onClose: (() -> Void)?

    @State private var selectedArtifactId: String
    @State private var activeTab: ArtifactWorkspaceInspectorTab = .primary
    @State private var copyToast: String?

    public init(
        artifacts: [BoundRichArtifact],
        initialArtifactId: String? = nil,
        observedSource: ObservedInferenceSource = .onDevice,
        onAskFollowUp: ((BoundRichArtifact) -> Void)? = nil,
        onSelectSource: ((String) -> Void)? = nil,
        onClose: (() -> Void)? = nil
    ) {
        self.artifacts = artifacts
        self.initialArtifactId = initialArtifactId
        self.observedSource = observedSource
        self.onAskFollowUp = onAskFollowUp
        self.onSelectSource = onSelectSource
        self.onClose = onClose
        let initial = initialArtifactId
            ?? artifacts.first?.id
            ?? ""
        _selectedArtifactId = State(initialValue: initial)
    }

    public init(
        artifact: BoundRichArtifact,
        observedSource: ObservedInferenceSource = .onDevice,
        onAskFollowUp: ((BoundRichArtifact) -> Void)? = nil,
        onSelectSource: ((String) -> Void)? = nil,
        onClose: (() -> Void)? = nil
    ) {
        self.init(
            artifacts: [artifact],
            initialArtifactId: artifact.id,
            observedSource: observedSource,
            onAskFollowUp: onAskFollowUp,
            onSelectSource: onSelectSource,
            onClose: onClose
        )
    }

    private var activeArtifact: BoundRichArtifact? {
        artifacts.first(where: { $0.id == selectedArtifactId }) ?? artifacts.first
    }

    private func availableTabs(for artifact: BoundRichArtifact) -> [ArtifactWorkspaceInspectorTab] {
        var tabs: [ArtifactWorkspaceInspectorTab] = [.primary]
        if artifact.resolvedDataset != nil {
            if artifact.kind != .dataTable {
                tabs.append(.table)
            }
            if artifact.kind != .sheetView {
                tabs.append(.sheet)
            }
        }
        tabs.append(.markdown)
        return tabs
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        NavigationStack {
            Group {
                if let artifact = activeArtifact {
                    VStack(spacing: 0) {
                        headerStrip(for: artifact, trust: trust)

                        ScrollView {
                            VStack(alignment: .leading, spacing: 16) {
                                tabBody(for: artifact, trust: trust)
                            }
                            .padding(16)
                        }

                        bottomActionToolbar(for: artifact, trust: trust)
                    }
                    .background(trust.canvasBackground.ignoresSafeArea())
                } else {
                    ContentUnavailableView(
                        "No Artifact Selected",
                        systemImage: "square.stack.3d.up.slash",
                        description: Text("Select a chart, table, spreadsheet, or diagram from a chat response to inspect it.")
                    )
                }
            }
            .navigationTitle(activeArtifact?.title ?? "Artifact Workspace")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Done") {
                        if let onClose {
                            onClose()
                        } else {
                            dismiss()
                        }
                    }
                    .fontWeight(.semibold)
                }
            }
        }
    }

    // MARK: - Subviews

    @ViewBuilder
    private func headerStrip(for artifact: BoundRichArtifact, trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                TrustBadgePill(
                    label: observedSource.badgeLabel,
                    systemImage: observedSource.badgeSystemImage,
                    tone: observedSource.badgeTone
                )
                TrustBadgePill(
                    label: artifact.isExactGrounded ? "Exact Decimal" : "Illustrative",
                    systemImage: artifact.isExactGrounded ? "checkmark.seal.fill" : "sparkles",
                    tone: artifact.isExactGrounded ? .safetyGreen : .vaultAmber
                )
                TrustBadgePill(
                    label: artifact.kind.displayTitle,
                    systemImage: artifact.kind.systemImage,
                    tone: .neutral
                )
                Spacer()
            }

            if artifacts.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(artifacts.enumerated()), id: \.element.id) { idx, item in
                            let selected = (item.id == artifact.id)
                            Button {
                                selectedArtifactId = item.id
                                activeTab = .primary
                            } label: {
                                HStack(spacing: 5) {
                                    Image(systemName: item.kind.systemImage)
                                    Text("\(idx + 1). \(item.title)")
                                        .lineLimit(1)
                                }
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(selected ? trust.safetyGreen : trust.secondaryInk)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(
                                    Capsule(style: .continuous)
                                        .fill(selected ? trust.safetyGreenContainer : trust.surfaceElevated)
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

            let tabs = availableTabs(for: artifact)
            if tabs.count > 1 {
                Picker("Inspector View", selection: $activeTab) {
                    ForEach(tabs) { tab in
                        Text(tab.title).tag(tab)
                    }
                }
                .pickerStyle(.segmented)
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .liquidGlassHeader()
    }

    @ViewBuilder
    private func tabBody(for artifact: BoundRichArtifact, trust: TrustColors) -> some View {
        let tabs = availableTabs(for: artifact)
        let effectiveTab = tabs.contains(activeTab) ? activeTab : .primary

        switch effectiveTab {
        case .primary:
            BoundRichArtifactView(
                artifact: artifact,
                observedSource: observedSource,
                isInlinePreview: false,
                isEmbeddedInWorkspace: true,
                onExpandWorkspace: nil,
                onSelectSource: onSelectSource
            )
            .vaultSurfaceCard()

        case .table:
            ResponseDataTable(
                artifact: artifact,
                observedSource: observedSource,
                isInlinePreview: false,
                isEmbeddedInWorkspace: true,
                onExpandWorkspace: nil
            )
            .vaultSurfaceCard()

        case .sheet:
            if let dataset = artifact.resolvedDataset {
                SheetResultExplorer(
                    dataset: dataset,
                    title: artifact.title,
                    subtitle: artifact.caption,
                    isInlinePreview: false,
                    isEmbeddedInWorkspace: true,
                    onExpandWorkspace: nil
                )
                .vaultSurfaceCard()
            }

        case .markdown:
            VStack(alignment: .leading, spacing: 10) {
                Text("Plain Markdown Fallback & Audit Summary")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.primaryInk)

                let summaryText = artifact.analyticsSummary?.markdownSummary
                    ?? artifact.proposal.toPlainMarkdownFallback()
                Text(summaryText)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(trust.primaryInk)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(trust.surfaceElevated)
                    )
            }
            .vaultSurfaceCard()
        }
    }

    @ViewBuilder
    private func bottomActionToolbar(for artifact: BoundRichArtifact, trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let copyToast {
                Text(copyToast)
                    .font(.caption2)
                    .foregroundStyle(trust.safetyGreen)
            }

            HStack(spacing: 10) {
                if let onAskFollowUp {
                    Button {
                        onAskFollowUp(artifact)
                        if let onClose {
                            onClose()
                        } else {
                            dismiss()
                        }
                    } label: {
                        Label("Ask About View", systemImage: "sparkles")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(trust.safetyGreen)
                }

                Button {
                    let md = artifact.analyticsSummary?.markdownSummary ?? artifact.proposal.toPlainMarkdownFallback()
                    UIPasteboard.general.string = md
                    copyToast = "Markdown summary copied to clipboard"
                } label: {
                    Label("Copy Summary", systemImage: "doc.on.doc")
                        .font(.caption.weight(.semibold))
                }
                .buttonStyle(.bordered)

                if let dataset = artifact.resolvedDataset, !dataset.headers.isEmpty {
                    let safeCsv = CsvDatasetParser.exportToCsv(dataset)
                    ShareLink(
                        item: safeCsv,
                        subject: Text(artifact.title),
                        message: Text("Formula-safe CSV exported from VaultLens")
                    ) {
                        Label("Export CSV", systemImage: "square.and.arrow.up")
                            .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                }

                Spacer()
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
        .background(.ultraThinMaterial)
        .overlay(alignment: .top) {
            Divider().overlay(trust.outlineSubtle)
        }
    }
}
