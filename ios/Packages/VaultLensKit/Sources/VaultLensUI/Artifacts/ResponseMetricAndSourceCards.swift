import Foundation
import SwiftUI
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage

/// KPI metric grid card rendering exact `Decimal` or labeled illustrative `[KpiMetricItem]` tiles.
public struct ResponseKpiMetricsCard: View {
    @Environment(\.colorScheme) private var colorScheme

    public let title: String
    public let caption: String?
    public let items: [KpiMetricItem]
    public let observedSource: ObservedInferenceSource
    public let isGroundedExact: Bool
    public let isEmbeddedInWorkspace: Bool
    public let onExpandWorkspace: (() -> Void)?

    public init(
        title: String,
        caption: String? = nil,
        items: [KpiMetricItem],
        observedSource: ObservedInferenceSource = .onDevice,
        isGroundedExact: Bool = true,
        isEmbeddedInWorkspace: Bool = false,
        onExpandWorkspace: (() -> Void)? = nil
    ) {
        self.title = title
        self.caption = caption
        self.items = items
        self.observedSource = observedSource
        self.isGroundedExact = isGroundedExact
        self.isEmbeddedInWorkspace = isEmbeddedInWorkspace
        self.onExpandWorkspace = onExpandWorkspace
    }

    public init(
        artifact: BoundRichArtifact,
        observedSource: ObservedInferenceSource = .onDevice,
        isEmbeddedInWorkspace: Bool = false,
        onExpandWorkspace: ((BoundRichArtifact) -> Void)? = nil
    ) {
        self.init(
            title: artifact.title,
            caption: artifact.caption,
            items: artifact.kpiItems,
            observedSource: observedSource,
            isGroundedExact: artifact.isExactGrounded,
            isEmbeddedInWorkspace: isEmbeddedInWorkspace,
            onExpandWorkspace: onExpandWorkspace.map { cb in { cb(artifact) } }
        )
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)
        let columns = [GridItem(.adaptive(minimum: 138), spacing: 10)]

        VStack(alignment: .leading, spacing: 12) {
            if !isEmbeddedInWorkspace {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .font(.headline)
                        .foregroundStyle(trust.primaryInk)
                    if let caption, !caption.isEmpty {
                        Text(caption)
                            .font(.caption)
                            .foregroundStyle(trust.secondaryInk)
                    }
                }
            }

            LazyVGrid(columns: columns, alignment: .leading, spacing: 10) {
                ForEach(items) { item in
                    VStack(alignment: .leading, spacing: 5) {
                        Text(item.label)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(trust.secondaryInk)
                            .lineLimit(2)

                        HStack(alignment: .firstTextBaseline, spacing: 4) {
                            Text(item.formattedValue)
                                .font(.title3.monospacedDigit().weight(.bold))
                                .foregroundStyle(trust.primaryInk)
                                .lineLimit(1)
                                .minimumScaleFactor(0.75)

                            if let unit = item.unitOrCurrency, !unit.isEmpty {
                                Text(unit)
                                    .font(.caption2.monospaced().weight(.semibold))
                                    .foregroundStyle(trust.secondaryInk)
                            }
                        }

                        if let delta = item.deltaLabel, !delta.isEmpty {
                            let deltaColor: Color = {
                                if delta.hasPrefix("+") { return trust.safetyGreen }
                                if delta.hasPrefix("-") { return trust.dangerRed }
                                return trust.secondaryInk
                            }()
                            Text(delta)
                                .font(.caption2.monospacedDigit().weight(.semibold))
                                .foregroundStyle(deltaColor)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
                    .background(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .fill(trust.surfaceElevated)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 12, style: .continuous)
                            .strokeBorder(trust.outlineSubtle, lineWidth: 1)
                    )
                }
            }

            HStack(spacing: 8) {
                TrustBadgePill(
                    label: observedSource.badgeLabel,
                    systemImage: observedSource.badgeSystemImage,
                    tone: observedSource.badgeTone
                )
                TrustBadgePill(
                    label: isGroundedExact ? "Exact Decimal" : "Illustrative",
                    systemImage: isGroundedExact ? "checkmark.seal.fill" : "sparkles",
                    tone: isGroundedExact ? .safetyGreen : .vaultAmber
                )
                Spacer()
                if !isEmbeddedInWorkspace, let onExpandWorkspace {
                    Button {
                        onExpandWorkspace()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.up.left.and.arrow.down.right")
                            Text("Expand in Workspace")
                        }
                        .font(.caption.weight(.semibold))
                    }
                    .buttonStyle(.bordered)
                    .tint(trust.safetyGreen)
                }
            }
        }
        .modifier(ConditionalArtifactCardModifier(enabled: !isEmbeddedInWorkspace))
    }
}

/// Clickable local workspace source evidence card & compact citation chip.
public struct SourceEvidenceCard: View {
    @Environment(\.colorScheme) private var colorScheme

    public let title: String
    public let snippetText: String
    public let recordId: String?
    public let kind: RecordKind
    public let storageTier: StorageTier
    public let egressPolicy: EgressPolicy
    public let revision: Int64
    public let page: Int?
    public let isCompactChip: Bool
    public let onSelectSource: ((String) -> Void)?

    public init(
        title: String,
        snippetText: String,
        recordId: String? = nil,
        kind: RecordKind = .note,
        storageTier: StorageTier = .normal,
        egressPolicy: EgressPolicy = .never,
        revision: Int64 = 1,
        page: Int? = nil,
        isCompactChip: Bool = false,
        onSelectSource: ((String) -> Void)? = nil
    ) {
        self.title = title
        self.snippetText = snippetText
        self.recordId = recordId
        self.kind = kind
        self.storageTier = storageTier
        self.egressPolicy = egressPolicy
        self.revision = revision
        self.page = page
        self.isCompactChip = isCompactChip
        self.onSelectSource = onSelectSource
    }

    public init(
        snippet: RetrievedEvidenceSnippet,
        isCompactChip: Bool = false,
        onSelectSource: ((String) -> Void)? = nil
    ) {
        self.init(
            title: snippet.title,
            snippetText: snippet.snippet,
            recordId: snippet.recordId,
            kind: snippet.kind,
            storageTier: snippet.storageTier,
            egressPolicy: snippet.egressPolicy,
            revision: snippet.revision,
            page: nil,
            isCompactChip: isCompactChip,
            onSelectSource: onSelectSource
        )
    }

    public init(
        artifact: BoundRichArtifact,
        onSelectSource: ((String) -> Void)? = nil
    ) {
        let previewPage: Int? = {
            if case .sourcePreview(let s) = artifact.proposal { return s.page }
            return nil
        }()
        if let resolved = artifact.resolvedSnippet {
            self.init(
                title: resolved.title,
                snippetText: resolved.snippet,
                recordId: resolved.recordId,
                kind: resolved.kind,
                storageTier: resolved.storageTier,
                egressPolicy: resolved.egressPolicy,
                revision: resolved.revision,
                page: previewPage,
                isCompactChip: false,
                onSelectSource: onSelectSource
            )
        } else {
            let handleLabel: String = {
                if case .sourcePreview(let s) = artifact.proposal { return s.evidenceHandle }
                return artifact.id
            }()
            self.init(
                title: artifact.title,
                snippetText: artifact.caption ?? "Source handle \(handleLabel)",
                recordId: handleLabel,
                kind: .document,
                storageTier: .normal,
                egressPolicy: .never,
                revision: 1,
                page: previewPage,
                isCompactChip: false,
                onSelectSource: onSelectSource
            )
        }
    }

    private var tierTone: TrustBadgeTone {
        if storageTier == .vault { return .vaultAmber }
        if egressPolicy == .approvedCloud { return .cloudBlue }
        return .safetyGreen
    }

    private var tierBadgeText: String {
        if storageTier == .vault { return "Vault E2EE" }
        if egressPolicy == .approvedCloud { return "Cloud Eligible" }
        return "Local Only"
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        if isCompactChip {
            Button {
                if let recordId {
                    onSelectSource?(recordId)
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: storageTier == .vault ? "lock.fill" : "doc.text.fill")
                        .font(.caption2)
                        .foregroundStyle(trust.style(for: tierTone).foreground)
                    Text(SafeContentPolicy.stripHtmlAndScripts(title))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                        .lineLimit(1)
                    if let page {
                        Text("p.\(page)")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(trust.secondaryInk)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(
                    Capsule(style: .continuous)
                        .fill(trust.surfaceElevated)
                )
                .overlay(
                    Capsule(style: .continuous)
                        .strokeBorder(trust.style(for: tierTone).border, lineWidth: 1)
                )
            }
            .buttonStyle(.plain)
        } else {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    Image(systemName: storageTier == .vault ? "lock.doc.fill" : "doc.text.magnifyingglass")
                        .foregroundStyle(trust.style(for: tierTone).foreground)
                    Text(SafeContentPolicy.stripHtmlAndScripts(title))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(trust.primaryInk)
                        .lineLimit(1)
                    Spacer()
                    TrustBadgePill(label: tierBadgeText, tone: tierTone)
                }

                if !snippetText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    Text(SafeContentPolicy.stripHtmlAndScripts(snippetText))
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                        .lineLimit(4)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .fill(trust.surfaceElevated)
                        )
                }

                HStack {
                    Text("\(kind.rawValue.uppercased()) · rev \(revision)\(page.map { " · Page \($0)" } ?? "")")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(trust.secondaryInk)
                    Spacer()
                    if let recordId, let onSelectSource {
                        Button {
                            onSelectSource(recordId)
                        } label: {
                            Label("Open Source", systemImage: "arrow.up.right.square")
                                .font(.caption.weight(.semibold))
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                    }
                }
            }
            .vaultSurfaceCard(accentTone: tierTone)
        }
    }
}

/// Structured comparison matrix and callout notice card (`ComparisonCalloutProposal` + notice alerts).
public struct CalloutNoticeCard: View {
    @Environment(\.colorScheme) private var colorScheme

    public let title: String
    public let message: String?
    public let tone: TrustBadgeTone
    public let leftHeader: String?
    public let rightHeader: String?
    public let comparisonRows: [ComparisonRowProposal]
    public let isEmbeddedInWorkspace: Bool

    public init(
        title: String,
        message: String? = nil,
        tone: TrustBadgeTone = .vaultAmber,
        leftHeader: String? = nil,
        rightHeader: String? = nil,
        comparisonRows: [ComparisonRowProposal] = [],
        isEmbeddedInWorkspace: Bool = false
    ) {
        self.title = title
        self.message = message
        self.tone = tone
        self.leftHeader = leftHeader
        self.rightHeader = rightHeader
        self.comparisonRows = comparisonRows
        self.isEmbeddedInWorkspace = isEmbeddedInWorkspace
    }

    public init(artifact: BoundRichArtifact, isEmbeddedInWorkspace: Bool = false) {
        if case .comparisonCallout(let cmp) = artifact.proposal {
            self.init(
                title: artifact.title,
                message: cmp.caption,
                tone: .cloudBlue,
                leftHeader: cmp.leftHeader,
                rightHeader: cmp.rightHeader,
                comparisonRows: Array(cmp.rows.prefix(RichProposalCaps.maxComparisonRows)),
                isEmbeddedInWorkspace: isEmbeddedInWorkspace
            )
        } else {
            self.init(
                title: artifact.title,
                message: artifact.caption,
                tone: .vaultAmber,
                isEmbeddedInWorkspace: isEmbeddedInWorkspace
            )
        }
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)
        let style = trust.style(for: tone)

        VStack(alignment: .leading, spacing: 10) {
            if !isEmbeddedInWorkspace {
                HStack(spacing: 8) {
                    Image(systemName: comparisonRows.isEmpty ? "exclamationmark.shield.fill" : "rectangle.split.2x1.fill")
                        .foregroundStyle(style.foreground)
                    Text(SafeContentPolicy.stripHtmlAndScripts(title))
                        .font(.headline)
                        .foregroundStyle(trust.primaryInk)
                }
            }

            if let message, !message.isEmpty {
                Text(SafeContentPolicy.stripHtmlAndScripts(message))
                    .font(.subheadline)
                    .foregroundStyle(trust.secondaryInk)
            }

            if !comparisonRows.isEmpty {
                VStack(spacing: 0) {
                    HStack(spacing: 8) {
                        Text("Criterion")
                            .font(.caption.weight(.bold))
                            .foregroundStyle(trust.secondaryInk)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(SafeContentPolicy.stripHtmlAndScripts(leftHeader ?? "Option A"))
                            .font(.caption.weight(.bold))
                            .foregroundStyle(trust.primaryInk)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text(SafeContentPolicy.stripHtmlAndScripts(rightHeader ?? "Option B"))
                            .font(.caption.weight(.bold))
                            .foregroundStyle(trust.safetyGreen)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .background(trust.surfaceElevated)

                    ForEach(Array(comparisonRows.enumerated()), id: \.offset) { idx, row in
                        Divider().overlay(trust.outlineSubtle)
                        HStack(alignment: .top, spacing: 8) {
                            Text(SafeContentPolicy.stripHtmlAndScripts(row.criterion))
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(trust.primaryInk)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            Text(SafeContentPolicy.stripHtmlAndScripts(row.leftValue))
                                .font(.caption)
                                .foregroundStyle(trust.secondaryInk)
                                .frame(maxWidth: .infinity, alignment: .leading)
                            Text(SafeContentPolicy.stripHtmlAndScripts(row.rightValue))
                                .font(.caption.weight(.medium))
                                .foregroundStyle(trust.primaryInk)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .background(idx.isMultiple(of: 2) ? trust.surfaceCard : trust.surfaceElevated.opacity(0.4))
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(trust.outlineSubtle, lineWidth: 1)
                )
            }
        }
        .modifier(ConditionalArtifactCardModifier(enabled: !isEmbeddedInWorkspace))
    }
}

/// Renders any `BoundRichArtifact` inline inside a chat message or inside `ArtifactWorkspace`.
public struct BoundRichArtifactView: View {
    public let artifact: BoundRichArtifact
    public let observedSource: ObservedInferenceSource
    public let isInlinePreview: Bool
    public let isEmbeddedInWorkspace: Bool
    public let onExpandWorkspace: ((BoundRichArtifact) -> Void)?
    public let onSelectSource: ((String) -> Void)?

    public init(
        artifact: BoundRichArtifact,
        observedSource: ObservedInferenceSource = .onDevice,
        isInlinePreview: Bool = true,
        isEmbeddedInWorkspace: Bool = false,
        onExpandWorkspace: ((BoundRichArtifact) -> Void)? = nil,
        onSelectSource: ((String) -> Void)? = nil
    ) {
        self.artifact = artifact
        self.observedSource = observedSource
        self.isInlinePreview = isInlinePreview
        self.isEmbeddedInWorkspace = isEmbeddedInWorkspace
        self.onExpandWorkspace = onExpandWorkspace
        self.onSelectSource = onSelectSource
    }

    public var body: some View {
        switch artifact.kind {
        case .kpiMetrics:
            ResponseKpiMetricsCard(
                artifact: artifact,
                observedSource: observedSource,
                isEmbeddedInWorkspace: isEmbeddedInWorkspace,
                onExpandWorkspace: onExpandWorkspace
            )
        case .chart:
            DeterministicChartCard(
                artifact: artifact,
                observedSource: observedSource,
                isEmbeddedInWorkspace: isEmbeddedInWorkspace,
                onExpandWorkspace: onExpandWorkspace
            )
        case .dataTable:
            ResponseDataTable(
                artifact: artifact,
                observedSource: observedSource,
                isInlinePreview: isInlinePreview,
                isEmbeddedInWorkspace: isEmbeddedInWorkspace,
                onExpandWorkspace: onExpandWorkspace
            )
        case .sheetView:
            SheetResultExplorer(
                artifact: artifact,
                isInlinePreview: isInlinePreview,
                isEmbeddedInWorkspace: isEmbeddedInWorkspace,
                onExpandWorkspace: onExpandWorkspace
            )
        case .diagram:
            ResponseDiagramCard(
                artifact: artifact,
                observedSource: observedSource,
                isEmbeddedInWorkspace: isEmbeddedInWorkspace,
                onExpandWorkspace: onExpandWorkspace
            )
        case .comparisonCallout:
            CalloutNoticeCard(
                artifact: artifact,
                isEmbeddedInWorkspace: isEmbeddedInWorkspace
            )
        case .sourcePreview:
            SourceEvidenceCard(
                artifact: artifact,
                onSelectSource: onSelectSource
            )
        }
    }
}
