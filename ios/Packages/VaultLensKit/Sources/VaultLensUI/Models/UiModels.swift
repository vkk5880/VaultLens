import Foundation
import VaultLensAI
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage
import VaultLensTools

/// Primary navigation tabs in the VaultLens iOS workspace shell.
public enum VaultLensTab: String, CaseIterable, Sendable, Identifiable, Codable, Equatable, Hashable {
    case chat = "CHAT"
    case knowledge = "KNOWLEDGE"
    case vault = "VAULT"
    case sync = "SYNC"
    case settings = "SETTINGS"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .chat:
            return "Chat"
        case .knowledge:
            return "Knowledge"
        case .vault:
            return "Vault"
        case .sync:
            return "Sync"
        case .settings:
            return "Settings"
        }
    }

    public var systemImage: String {
        switch self {
        case .chat:
            return "bubble.left.and.bubble.right.fill"
        case .knowledge:
            return "books.vertical.fill"
        case .vault:
            return "lock.shield.fill"
        case .sync:
            return "arrow.triangle.2.circlepath.icloud.fill"
        case .settings:
            return "slider.horizontal.3"
        }
    }
}

/// Discriminator for structured `RichResponseProposal` blocks bound into interactive SwiftUI cards.
public enum RichResponseBlockKind: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case kpiMetrics = "KPI_METRICS"
    case chart = "CHART"
    case dataTable = "DATA_TABLE"
    case sheetView = "SHEET_VIEW"
    case diagram = "DIAGRAM"
    case comparisonCallout = "COMPARISON_CALLOUT"
    case sourcePreview = "SOURCE_PREVIEW"

    public static var callout: RichResponseBlockKind { .comparisonCallout }
    public static var sourceEvidence: RichResponseBlockKind { .sourcePreview }

    public var displayTitle: String {
        switch self {
        case .kpiMetrics:
            return "KPI Metrics"
        case .chart:
            return "Chart"
        case .dataTable:
            return "Data Table"
        case .sheetView:
            return "Sheet Explorer"
        case .diagram:
            return "Diagram"
        case .comparisonCallout:
            return "Comparison"
        case .sourcePreview:
            return "Source Evidence"
        }
    }

    public var systemImage: String {
        switch self {
        case .kpiMetrics:
            return "square.grid.2x2.fill"
        case .chart:
            return "chart.bar.xaxis"
        case .dataTable:
            return "tablecells"
        case .sheetView:
            return "tablecells.badge.ellipsis"
        case .diagram:
            return "point.3.connected.trianglepath.dotted"
        case .comparisonCallout:
            return "rectangle.split.2x1"
        case .sourcePreview:
            return "doc.text.magnifyingglass"
        }
    }
}

public extension RichResponseProposal {
    var blockKind: RichResponseBlockKind {
        switch self {
        case .kpiMetrics:
            return .kpiMetrics
        case .chart:
            return .chart
        case .dataTable:
            return .dataTable
        case .sheetView:
            return .sheetView
        case .diagram:
            return .diagram
        case .comparisonCallout:
            return .comparisonCallout
        case .sourcePreview:
            return .sourcePreview
        }
    }

    var groundingMode: ProposalGroundingMode {
        switch self {
        case .kpiMetrics(let b):
            return b.groundingMode
        case .chart(let b):
            return b.groundingMode
        case .dataTable(let b):
            return b.groundingMode
        case .sheetView(let b):
            return b.groundingMode
        case .diagram(let b):
            return b.groundingMode
        case .comparisonCallout(let b):
            return b.groundingMode
        case .sourcePreview:
            return .illustrative
        }
    }
}

/// Hydrated KPI tile model backed by exact `Decimal` metrics or validated illustrative numbers.
public struct KpiMetricItem: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let label: String
    public let formattedValue: String
    public let exactDecimal: Decimal?
    public let unitOrCurrency: String?
    public let deltaLabel: String?
    public let isGroundedExact: Bool

    public init(
        id: String = UUID().uuidString.lowercased(),
        label: String,
        formattedValue: String,
        exactDecimal: Decimal? = nil,
        unitOrCurrency: String? = nil,
        deltaLabel: String? = nil,
        isGroundedExact: Bool = false
    ) {
        self.id = id
        self.label = label
        self.formattedValue = formattedValue
        self.exactDecimal = exactDecimal
        self.unitOrCurrency = unitOrCurrency
        self.deltaLabel = deltaLabel
        self.isGroundedExact = isGroundedExact
    }
}

/// Supported native `Swift Charts` rendering families.
public enum BoundChartRenderStyle: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case bar = "BAR"
    case line = "LINE"
    case area = "AREA"
    case stackedBar = "STACKED_BAR"
    case pieOrDonut = "PIE_OR_DONUT"

    public var displayLabel: String {
        switch self {
        case .bar:
            return "Bar"
        case .line:
            return "Line"
        case .area:
            return "Area"
        case .stackedBar:
            return "Stacked Bar"
        case .pieOrDonut:
            return "Donut"
        }
    }
}

/// Single plotted data point with exact `Foundation.Decimal` truth and formatted callout text.
public struct BoundChartPoint: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let category: String
    public let seriesName: String
    public let exactDecimal: Decimal
    public let plotValue: Double
    public let formattedValue: String
    public let unitOrCurrency: String?
    public let count: Int?

    public init(
        id: String? = nil,
        category: String,
        seriesName: String = "Value",
        exactDecimal: Decimal,
        formattedValue: String? = nil,
        unitOrCurrency: String? = nil,
        count: Int? = nil
    ) {
        let minFrac = (unitOrCurrency?.isEmpty == false) ? 2 : 0
        let resolvedFormatted = formattedValue
            ?? DeterministicAnalyticsEngine.formatDecimal(
                exactDecimal,
                maxFractionDigits: 4,
                minFractionDigits: minFrac
            )
        self.id = id ?? "\(seriesName)::\(category)"
        self.category = category
        self.seriesName = seriesName
        self.exactDecimal = exactDecimal
        self.plotValue = NSDecimalNumber(decimal: exactDecimal).doubleValue
        self.formattedValue = resolvedFormatted
        self.unitOrCurrency = unitOrCurrency
        self.count = count
    }
}

/// Plotted series inside a `BoundRichArtifact` chart block.
public struct BoundChartSeries: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let name: String
    public let unitOrCurrency: String?
    public let points: [BoundChartPoint]

    public init(
        id: String,
        name: String,
        unitOrCurrency: String? = nil,
        points: [BoundChartPoint]
    ) {
        self.id = id
        self.name = name
        self.unitOrCurrency = unitOrCurrency
        self.points = points
    }
}

/// Safe laid-out diagram node for native SwiftUI `Canvas` flowchart & sequence rendering.
public struct DiagramNode: Codable, Sendable, Equatable, Identifiable, Hashable {
    public var id: String { nodeId }

    public let nodeId: String
    public let label: String
    public let statusTag: String?
    public let rank: Int
    public let lane: Int

    public init(
        nodeId: String,
        label: String,
        statusTag: String? = nil,
        rank: Int = 0,
        lane: Int = 0
    ) {
        self.nodeId = nodeId
        self.label = label
        self.statusTag = statusTag
        self.rank = max(0, rank)
        self.lane = max(0, lane)
    }
}

/// Safe directional or bidirectional edge connecting two `DiagramNode`s.
public struct DiagramEdge: Codable, Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let fromNodeId: String
    public let toNodeId: String
    public let label: String?
    public let directed: Bool

    public init(
        id: String? = nil,
        fromNodeId: String,
        toNodeId: String,
        label: String? = nil,
        directed: Bool = true
    ) {
        self.fromNodeId = fromNodeId
        self.toNodeId = toNodeId
        self.label = label
        self.directed = directed
        self.id = id ?? "\(fromNodeId)->\(toNodeId)::\(label ?? "")"
    }
}

/// Hydrated rich response artifact combining a validated `RichResponseProposal` with bound local
/// `ParsedCsvDataset` rows, exact `Decimal` `AnalyticsResultSummary` metrics, and `RetrievedEvidenceSnippet` lineage.
public struct BoundRichArtifact: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let title: String
    public let kind: RichResponseBlockKind
    public let proposal: RichResponseProposal
    public let resolvedDataset: ParsedCsvDataset?
    public let analyticsSummary: AnalyticsResultSummary?
    public let resolvedSnippet: RetrievedEvidenceSnippet?
    public let kpiItems: [KpiMetricItem]
    public let chartSeries: [BoundChartSeries]
    public let chartStyle: BoundChartRenderStyle
    public let isHorizontalBar: Bool
    public let diagramNodes: [DiagramNode]
    public let diagramEdges: [DiagramEdge]

    public var caption: String? {
        proposal.caption
    }

    public var isExactGrounded: Bool {
        proposal.groundingMode == .exactBigDecimal && (analyticsSummary != nil || resolvedDataset != nil)
    }

    public init(
        id: String,
        title: String,
        kind: RichResponseBlockKind,
        proposal: RichResponseProposal,
        resolvedDataset: ParsedCsvDataset? = nil,
        analyticsSummary: AnalyticsResultSummary? = nil,
        resolvedSnippet: RetrievedEvidenceSnippet? = nil,
        kpiItems: [KpiMetricItem]? = nil,
        chartSeries: [BoundChartSeries]? = nil,
        chartStyle: BoundChartRenderStyle? = nil,
        isHorizontalBar: Bool? = nil,
        diagramNodes: [DiagramNode]? = nil,
        diagramEdges: [DiagramEdge]? = nil
    ) {
        let effectiveDataset = resolvedDataset
            ?? analyticsSummary?.dataset
            ?? RichResponseBinder.synthesizeFallbackDataset(from: proposal)

        let derivedChart = RichResponseBinder.hydrateChart(
            proposal: proposal,
            analyticsSummary: analyticsSummary,
            resolvedDataset: effectiveDataset
        )
        let derivedDiagram = RichResponseBinder.hydrateDiagram(from: proposal)

        self.id = id
        self.title = title
        self.kind = kind
        self.proposal = proposal
        self.resolvedDataset = effectiveDataset
        self.analyticsSummary = analyticsSummary
        self.resolvedSnippet = resolvedSnippet
        self.kpiItems = kpiItems ?? RichResponseBinder.hydrateKpiItems(
            proposal: proposal,
            analyticsSummary: analyticsSummary
        )
        self.chartSeries = chartSeries ?? derivedChart.series
        self.chartStyle = chartStyle ?? derivedChart.style
        self.isHorizontalBar = isHorizontalBar ?? derivedChart.isHorizontalBar
        self.diagramNodes = diagramNodes ?? derivedDiagram.nodes
        self.diagramEdges = diagramEdges ?? derivedDiagram.edges
    }
}

/// Presentation model for a user or assistant turn in `HybridChatScreen`.
public struct ChatMessageUiModel: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let chatId: String
    public let isUser: Bool
    public let markdownBody: String
    public let observedSource: ObservedInferenceSource
    public let durationLabel: String?
    public let requestedModeLabel: String?
    public let routeFallbackReason: String?
    public let attachedImageLabel: String?
    public let attachedDocumentLabel: String?
    public let richArtifacts: [BoundRichArtifact]
    public let webCitations: [GroundedWebCitation]
    public let evidenceSnippets: [RetrievedEvidenceSnippet]
    public let trace: ExecutionTrace?
    public let createdAt: String
    public let isStreaming: Bool

    public init(
        id: String,
        chatId: String,
        isUser: Bool,
        markdownBody: String,
        observedSource: ObservedInferenceSource = .unknown,
        durationLabel: String? = nil,
        requestedModeLabel: String? = nil,
        routeFallbackReason: String? = nil,
        attachedImageLabel: String? = nil,
        richArtifacts: [BoundRichArtifact] = [],
        webCitations: [GroundedWebCitation] = [],
        evidenceSnippets: [RetrievedEvidenceSnippet] = [],
        trace: ExecutionTrace? = nil,
        createdAt: String = formatUtcInstant(),
        isStreaming: Bool = false,
        attachedDocumentLabel: String? = nil
    ) {
        self.id = id
        self.chatId = chatId
        self.isUser = isUser
        self.markdownBody = markdownBody
        self.observedSource = observedSource
        self.durationLabel = durationLabel
        self.requestedModeLabel = requestedModeLabel
        self.routeFallbackReason = routeFallbackReason
        self.attachedImageLabel = attachedImageLabel
        self.attachedDocumentLabel = attachedDocumentLabel
        self.richArtifacts = richArtifacts
        self.webCitations = webCitations
        self.evidenceSnippets = evidenceSnippets
        self.trace = trace
        self.createdAt = createdAt
        self.isStreaming = isStreaming
    }

    public init(entity: ChatTurnEntity, richArtifacts: [BoundRichArtifact] = []) {
        self.init(
            id: entity.turnId,
            chatId: entity.chatId,
            isUser: entity.isUser,
            markdownBody: entity.markdownBody,
            observedSource: entity.observedSource,
            durationLabel: entity.durationLabel,
            requestedModeLabel: entity.requestedModeLabel,
            routeFallbackReason: entity.routeFallbackReason,
            attachedImageLabel: entity.attachedImageLabel,
            richArtifacts: richArtifacts,
            webCitations: [],
            evidenceSnippets: [],
            trace: nil,
            createdAt: entity.createdAt,
            isStreaming: false
        )
    }

    public var isGroundedWebSearchTurn: Bool {
        !webCitations.isEmpty || (trace?.webSearchQueries.isEmpty == false)
    }
}

/// Privacy-governed route & model preset displayed in `ChatComposerCard`.
public struct ComposerModeOption: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let mode: RequestedSdkMode
    public let targetModelOverride: String?
    public let title: String
    public let subtitle: String
    public let badgeLabel: String
    public let requiresCloud: Bool
    public let isAvailable: Bool
    public let unavailableReason: String?
    public let usesGroundedSearch: Bool

    public init(
        id: String,
        mode: RequestedSdkMode,
        targetModelOverride: String? = nil,
        title: String,
        subtitle: String,
        badgeLabel: String,
        requiresCloud: Bool,
        isAvailable: Bool = true,
        unavailableReason: String? = nil,
        usesGroundedSearch: Bool = false
    ) {
        self.id = id
        self.mode = mode
        self.targetModelOverride = targetModelOverride
        self.title = title
        self.subtitle = subtitle
        self.badgeLabel = badgeLabel
        self.requiresCloud = requiresCloud
        self.isAvailable = isAvailable
        self.unavailableReason = unavailableReason
        self.usesGroundedSearch = usesGroundedSearch
    }

    public static let preferOnDeviceId = "PREFER_ON_DEVICE"
    public static let onlyOnDeviceId = "ONLY_ON_DEVICE"
    public static let preferInCloudId = "PREFER_IN_CLOUD"
    public static let cloudProviderId = "CLOUD_PROVIDER"
    public static let cloudAutoId = "GEMINI_CLOUD_AUTO"
    public static let gemini4NeonId = "GEMINI_4_NEON"
    public static let gemini4CarbonId = "GEMINI_4_CARBON"
    public static let gemini3FlashId = "GEMINI_3_FLASH"
    public static let groundedGoogleSearchId = "GROUNDED_GOOGLE_SEARCH"

    /// Builds the privacy-filtered list of composer route options:
    /// - Always includes `Prefer On-Device` and `Only On-Device` (disabling `Only On-Device` when `!isDeviceOnly`
    ///   and the device lacks built-in `FoundationModels` AI).
    /// - Includes `Gemini Cloud (Auto)`, `Gemini 4 Neon`, `Gemini 4 Carbon`, `Gemini 3 Flash`,
    ///   and `Grounded Google Search` ONLY when `isDeviceOnly == false` and `isVaultUnlocked == false`.
    public static func privacyFilteredOptions(
        isDeviceOnly: Bool,
        isVaultUnlocked: Bool,
        onDeviceStatus: OnDeviceAiStatus = .localDeterministicFallback,
        routingSnapshot: CloudRoutingSnapshot = .defaultSnapshot,
        isProtectedLocalAiEnabled: Bool = false
    ) -> [ComposerModeOption] {
        let onDeviceSubtitle = onDeviceStatus == .available
            ? "Apple Intelligence FoundationModels + local FTS5 & Decimal math"
            : "Local FTS5 retrieval + exact Decimal CSV analytics (zero egress)"
        let onlyOnDeviceAvailable = isDeviceOnly || isProtectedLocalAiEnabled || onDeviceStatus.isFoundationModelAvailable
        let onlyOnDeviceUnavailableReason: String? = onlyOnDeviceAvailable
            ? nil
            : "Built-in iOS on-device AI is unavailable on this device"

        var options: [ComposerModeOption] = [
            ComposerModeOption(
                id: preferOnDeviceId,
                mode: .preferOnDevice,
                targetModelOverride: nil,
                title: "Prefer On-Device",
                subtitle: (isDeviceOnly || isProtectedLocalAiEnabled)
                    ? "Strictly confined on-device with zero cloud egress"
                    : "Runs locally first; falls back to approved cloud only when needed",
                badgeLabel: "On-Device",
                requiresCloud: false,
                isAvailable: true,
                unavailableReason: nil,
                usesGroundedSearch: false
            ),
            ComposerModeOption(
                id: onlyOnDeviceId,
                mode: .onlyOnDevice,
                targetModelOverride: nil,
                title: "Only On-Device",
                subtitle: onDeviceSubtitle,
                badgeLabel: onlyOnDeviceAvailable ? "Zero Cloud" : "Disabled",
                requiresCloud: false,
                isAvailable: onlyOnDeviceAvailable,
                unavailableReason: onlyOnDeviceUnavailableReason,
                usesGroundedSearch: false
            ),
        ]

        let effectiveOffline = isDeviceOnly || isVaultUnlocked || isProtectedLocalAiEnabled || routingSnapshot.emergencyLocalOnly
        guard !effectiveOffline else {
            return options
        }

        let cloudAllowed = routingSnapshot.cloudEnabled
        let cloudDisabledReason = cloudAllowed ? nil : "Cloud AI is disabled by remote configuration."
        let searchAllowed = cloudAllowed && routingSnapshot.searchEnabled
        let searchDisabledReason: String? = {
            if !cloudAllowed { return "Cloud AI is disabled by remote configuration." }
            if !routingSnapshot.searchEnabled { return "Grounded Google Search is disabled by remote configuration." }
            return nil
        }()

        options.append(contentsOf: [
            ComposerModeOption(
                id: cloudAutoId,
                mode: .preferInCloud,
                targetModelOverride: nil,
                title: "Gemini Cloud (Auto)",
                subtitle: "Firebase AI Logic default (\(routingSnapshot.defaultCloudModel)) with PII redaction gate",
                badgeLabel: "Cloud Auto",
                requiresCloud: true,
                isAvailable: cloudAllowed,
                unavailableReason: cloudDisabledReason,
                usesGroundedSearch: false
            ),
            ComposerModeOption(
                id: gemini4NeonId,
                mode: .onlyInCloud,
                targetModelOverride: "gemini-4-neon",
                title: "Gemini 4 Neon",
                subtitle: "Balanced multimodal cloud reasoning & structured rich artifacts",
                badgeLabel: "Cloud",
                requiresCloud: true,
                isAvailable: cloudAllowed,
                unavailableReason: cloudDisabledReason,
                usesGroundedSearch: false
            ),
            ComposerModeOption(
                id: gemini4CarbonId,
                mode: .onlyInCloud,
                targetModelOverride: "gemini-4-carbon",
                title: "Gemini 4 Carbon",
                subtitle: "Deepest analytical & synthesis model via Firebase AI Logic",
                badgeLabel: "Cloud Pro",
                requiresCloud: true,
                isAvailable: cloudAllowed,
                unavailableReason: cloudDisabledReason,
                usesGroundedSearch: false
            ),
            ComposerModeOption(
                id: gemini3FlashId,
                mode: .onlyInCloud,
                targetModelOverride: "gemini-3-flash-preview",
                title: "Gemini 3 Flash",
                subtitle: "Low-latency everyday cloud responses",
                badgeLabel: "Fast Cloud",
                requiresCloud: true,
                isAvailable: cloudAllowed,
                unavailableReason: cloudDisabledReason,
                usesGroundedSearch: false
            ),
            ComposerModeOption(
                id: groundedGoogleSearchId,
                mode: .onlyInCloud,
                targetModelOverride: nil,
                title: "Grounded Google Search",
                subtitle: "Public web search with verified https:// citations (no private notes attached)",
                badgeLabel: "Web Search",
                requiresCloud: true,
                isAvailable: searchAllowed,
                unavailableReason: searchDisabledReason,
                usesGroundedSearch: true
            ),
        ])

        return options
    }

    /// Builds the 4 top-level composer routing choices (`Auto`, `On-Device`, `Prefer Cloud`, `Cloud`)
    /// when `!isDeviceOnly`, disabling `On-Device` on hardware without built-in `FoundationModels`.
    public static func mainFourSelectionOptions(
        isDeviceOnly: Bool,
        isVaultUnlocked: Bool = false,
        onDeviceStatus: OnDeviceAiStatus = .localDeterministicFallback,
        routingSnapshot: CloudRoutingSnapshot = .defaultSnapshot,
        isProtectedLocalAiEnabled: Bool = false
    ) -> [ComposerModeOption] {
        let hasFoundationModel = onDeviceStatus.isFoundationModelAvailable
        let autoSubtitle: String = {
            if isDeviceOnly {
                return "Strictly confined on-device while Device Only Shield is ON"
            }
            if isProtectedLocalAiEnabled || isVaultUnlocked {
                return "Strictly confined on-device while Sealed Vault / Protected Local AI is active"
            }
            if hasFoundationModel {
                return "Runs built-in iOS AI on-device first; falls back to approved Firebase Cloud when needed"
            }
            return "Automatic direct Firebase Cloud (\(routingSnapshot.defaultCloudModel)) when built-in on-device AI is unavailable"
        }()

        let autoOption = ComposerModeOption(
            id: preferOnDeviceId,
            mode: .preferOnDevice,
            targetModelOverride: nil,
            title: "Auto",
            subtitle: autoSubtitle,
            badgeLabel: (hasFoundationModel || isProtectedLocalAiEnabled || isVaultUnlocked) ? "Auto" : "Auto Cloud",
            requiresCloud: false,
            isAvailable: true,
            unavailableReason: nil,
            usesGroundedSearch: false
        )

        let onDeviceAvailable = (isDeviceOnly || isProtectedLocalAiEnabled) ? true : hasFoundationModel
        let onDeviceOption = ComposerModeOption(
            id: onlyOnDeviceId,
            mode: .onlyOnDevice,
            targetModelOverride: nil,
            title: "On-Device",
            subtitle: hasFoundationModel
                ? "Strictly local Apple Intelligence FoundationModels (zero cloud bytes)"
                : (isProtectedLocalAiEnabled
                    ? "Local on-device RAG & deterministic Vault synthesis (zero cloud bytes)"
                    : "Built-in Apple Intelligence FoundationModels hardware required"),
            badgeLabel: onDeviceAvailable ? "On-Device" : "Disabled",
            requiresCloud: false,
            isAvailable: onDeviceAvailable,
            unavailableReason: onDeviceAvailable ? nil : "Built-in on-device AI is not supported on this device",
            usesGroundedSearch: false
        )

        guard !isDeviceOnly else {
            return [autoOption, onDeviceOption]
        }

        let cloudAllowed = routingSnapshot.cloudEnabled
            && !routingSnapshot.emergencyLocalOnly
            && !isVaultUnlocked
            && !isProtectedLocalAiEnabled
        let cloudUnavailableReason: String? = {
            if isProtectedLocalAiEnabled {
                return "Cloud routing is disabled while Protected Local AI access is active."
            }
            if isVaultUnlocked {
                return "Cloud routing is disabled while Vault is unlocked."
            }
            if routingSnapshot.emergencyLocalOnly {
                return "Cloud routing is disabled by Emergency Local-Only mode."
            }
            if !routingSnapshot.cloudEnabled {
                return "Cloud AI is disabled by remote configuration."
            }
            return nil
        }()

        let preferCloudOption = ComposerModeOption(
            id: preferInCloudId,
            mode: .preferInCloud,
            targetModelOverride: nil,
            title: "Prefer Cloud",
            subtitle: "Default Firebase Cloud (\(routingSnapshot.defaultCloudModel)) with 3-pass PII redaction gate",
            badgeLabel: cloudAllowed ? "Prefer Cloud" : "Disabled",
            requiresCloud: true,
            isAvailable: cloudAllowed,
            unavailableReason: cloudUnavailableReason,
            usesGroundedSearch: false
        )

        let cloudOption = ComposerModeOption(
            id: cloudProviderId,
            mode: .onlyInCloud,
            targetModelOverride: nil,
            title: "Cloud",
            subtitle: "Select specific Gemini 3 / Gemini 4 cloud models",
            badgeLabel: cloudAllowed ? "Cloud" : "Disabled",
            requiresCloud: true,
            isAvailable: cloudAllowed,
            unavailableReason: cloudUnavailableReason,
            usesGroundedSearch: false
        )

        return [autoOption, onDeviceOption, preferCloudOption, cloudOption]
    }
}

/// Selectable cloud model catalog entry rendered inside the nested `Cloud` section of `ChatComposerCard`.
public struct CloudModelChoiceItem: Sendable, Equatable, Identifiable, Hashable {
    public static let defaultCloudId = "DEFAULT_CLOUD"

    public let id: String
    public let modelId: String?
    public let title: String
    public let subtitle: String
    public let family: String
    public let badge: String
    public let isQuickPick: Bool

    public init(
        id: String,
        modelId: String?,
        title: String,
        subtitle: String,
        family: String,
        badge: String,
        isQuickPick: Bool = false
    ) {
        self.id = id
        self.modelId = modelId
        self.title = title
        self.subtitle = subtitle
        self.family = family
        self.badge = badge
        self.isQuickPick = isQuickPick
    }

    /// Returns `"Default Cloud"` followed by all 9 `CloudModelAllowlist.allowedModels`.
    public static func allModelsCatalog(
        routingSnapshot: CloudRoutingSnapshot = .defaultSnapshot
    ) -> [CloudModelChoiceItem] {
        [
            CloudModelChoiceItem(
                id: defaultCloudId,
                modelId: nil,
                title: "Default Cloud (\(routingSnapshot.defaultCloudModel))",
                subtitle: "Automatic Firebase Remote Config default model",
                family: "Recommended Default",
                badge: "Default",
                isQuickPick: true
            ),
            CloudModelChoiceItem(
                id: "gemini-4-neon",
                modelId: "gemini-4-neon",
                title: "Gemini 4 Neon",
                subtitle: "Balanced multimodal cloud reasoning & structured rich artifacts",
                family: "Gemini 4 Series",
                badge: "Balanced",
                isQuickPick: true
            ),
            CloudModelChoiceItem(
                id: "gemini-4-carbon",
                modelId: "gemini-4-carbon",
                title: "Gemini 4 Carbon",
                subtitle: "Deep analytical synthesis & multi-source reasoning",
                family: "Gemini 4 Series",
                badge: "Pro",
                isQuickPick: true
            ),
            CloudModelChoiceItem(
                id: "gemini-4-hydrogen",
                modelId: "gemini-4-hydrogen",
                title: "Gemini 4 Hydrogen",
                subtitle: "Fast lightweight Gemini 4 cloud responses",
                family: "Gemini 4 Series",
                badge: "Fast",
                isQuickPick: true
            ),
            CloudModelChoiceItem(
                id: "gemini-4-argon",
                modelId: "gemini-4-argon",
                title: "Gemini 4 Argon",
                subtitle: "Extended deep-context analysis across workspace datasets",
                family: "Gemini 4 Series",
                badge: "Deep Context",
                isQuickPick: false
            ),
            CloudModelChoiceItem(
                id: "gemini-3.8-flash",
                modelId: "gemini-3.8-flash",
                title: "Gemini 3.8 Flash",
                subtitle: "High-speed Gemini 3.8 Flash cloud generation",
                family: "Gemini 3.8 & 3.5 Series",
                badge: "Fast",
                isQuickPick: false
            ),
            CloudModelChoiceItem(
                id: "gemini-3.5-flash-lite",
                modelId: "gemini-3.5-flash-lite",
                title: "Gemini 3.5 Flash Lite",
                subtitle: "Compact low-latency Gemini 3.5 Flash Lite responses",
                family: "Gemini 3.8 & 3.5 Series",
                badge: "Lite",
                isQuickPick: false
            ),
            CloudModelChoiceItem(
                id: "gemini-3-flash-preview",
                modelId: "gemini-3-flash-preview",
                title: "Gemini 3 Flash Preview",
                subtitle: "Reliable low-latency fallback preview model",
                family: "Gemini 3 Preview Series",
                badge: "Fallback",
                isQuickPick: true
            ),
            CloudModelChoiceItem(
                id: "gemini-3.1-pro-preview",
                modelId: "gemini-3.1-pro-preview",
                title: "Gemini 3.1 Pro Preview",
                subtitle: "Preview Pro reasoning model via Firebase AI Logic",
                family: "Gemini 3 Preview Series",
                badge: "Preview Pro",
                isQuickPick: false
            ),
            CloudModelChoiceItem(
                id: "gemini-3.1-flash-lite-preview",
                modelId: "gemini-3.1-flash-lite-preview",
                title: "Gemini 3.1 Flash Lite Preview",
                subtitle: "Preview Lite model for rapid everyday queries",
                family: "Gemini 3 Preview Series",
                badge: "Preview Lite",
                isQuickPick: false
            ),
        ]
    }
}

/// User-selected document attachment handling mode when sending an attached document in `ChatComposerCard`.
public enum DocumentSendScanMode: String, Codable, CaseIterable, Sendable, Equatable, Hashable, Identifiable {
    case sendWithoutScan = "SEND_WITHOUT_SCAN"
    case scanLocallyFirst = "SCAN_LOCALLY_FIRST"

    public var id: String { rawValue }

    public var shortLabel: String {
        switch self {
        case .sendWithoutScan:
            return "Send Direct"
        case .scanLocallyFirst:
            return "Scan First"
        }
    }

    public var chipLabel: String {
        switch self {
        case .sendWithoutScan:
            return "Send Direct"
        case .scanLocallyFirst:
            return "Scan Locally"
        }
    }
}

/// Document attachment staged in `ChatComposerCard` with optional local scan vs direct-send posture.
public struct ComposerDocumentAttachment: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let fileName: String
    public let mimeType: String
    public let data: Data
    public let extractedText: String
    public var scanMode: DocumentSendScanMode
    public let autoDirectToCloudNoLocalAi: Bool

    public var sizeSummary: String {
        ByteCountFormatter.string(fromByteCount: Int64(data.count), countStyle: .file)
    }

    public init(
        id: String = UUID().uuidString.lowercased(),
        fileName: String,
        mimeType: String = "text/plain",
        data: Data,
        extractedText: String = "",
        scanMode: DocumentSendScanMode = .sendWithoutScan,
        autoDirectToCloudNoLocalAi: Bool = false
    ) {
        self.id = id
        self.fileName = fileName
        self.mimeType = mimeType
        self.data = data
        self.extractedText = extractedText
        self.scanMode = scanMode
        self.autoDirectToCloudNoLocalAi = autoDirectToCloudNoLocalAi
    }
}

/// Image attachment selected via `PhotosPicker` in `ChatComposerCard`.
public struct ComposerImageAttachment: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let label: String
    public let mimeType: String
    public let data: Data

    public var sizeSummary: String {
        ByteCountFormatter.string(fromByteCount: Int64(data.count), countStyle: .file)
    }

    public init(
        id: String = UUID().uuidString.lowercased(),
        label: String,
        mimeType: String = "image/jpeg",
        data: Data
    ) {
        self.id = id
        self.label = label
        self.mimeType = mimeType
        self.data = data
    }
}

/// Starter prompt card model rendered on an empty chat thread.
public struct ChatStarterCardItem: Sendable, Equatable, Identifiable, Hashable {
    public let id: String
    public let title: String
    public let subtitle: String
    public let prompt: String
    public let systemImage: String
    public let badgeTone: TrustBadgeTone

    public init(
        id: String,
        title: String,
        subtitle: String,
        prompt: String,
        systemImage: String,
        badgeTone: TrustBadgeTone = .safetyGreen
    ) {
        self.id = id
        self.title = title
        self.subtitle = subtitle
        self.prompt = prompt
        self.systemImage = systemImage
        self.badgeTone = badgeTone
    }

    public static let defaults: [ChatStarterCardItem] = [
        ChatStarterCardItem(
            id: "starter_csv_kpi",
            title: "Analyze CSV Totals & Charts",
            subtitle: "Exact base-10 Decimal sums, averages, and interactive charts",
            prompt: "Summarize the totals, averages, and category breakdown from my CSV datasets with a chart and KPI cards.",
            systemImage: "chart.bar.doc.horizontal.fill",
            badgeTone: .safetyGreen
        ),
        ChatStarterCardItem(
            id: "starter_workspace_search",
            title: "Search Workspace Notes",
            subtitle: "Grounded FTS5 retrieval across local notes and PDFs",
            prompt: "Find key takeaways and action items across my saved workspace notes.",
            systemImage: "magnifyingglass.circle.fill",
            badgeTone: .safetyGreen
        ),
        ChatStarterCardItem(
            id: "starter_architecture_diagram",
            title: "Sketch a Process Flowchart",
            subtitle: "Native Canvas diagram with zero WebView execution",
            prompt: "Create a clear flowchart diagram comparing local Device-Only processing and sanitized Cloud routing.",
            systemImage: "point.3.connected.trianglepath.dotted",
            badgeTone: .vaultAmber
        ),
    ]
}
