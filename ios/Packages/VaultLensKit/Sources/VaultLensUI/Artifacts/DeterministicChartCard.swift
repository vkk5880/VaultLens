import Charts
import Foundation
import SwiftUI
import VaultLensContracts
import VaultLensTools

/// Native Apple `Swift Charts` card rendering `.bar`, `.line`, `.area`, `.stackedBar`, and `.pieOrDonut` (`SectorMark`)
/// from a `BoundRichArtifact`, with interactive touch-scrubbing (`chartOverlay` + `DragGesture(minimumDistance: 0)`),
/// exact `Foundation.Decimal` floating callout header, and `"Expand in Workspace"` action.
public struct DeterministicChartCard: View {
    @Environment(\.colorScheme) private var colorScheme

    public let artifact: BoundRichArtifact
    public let observedSource: ObservedInferenceSource
    public let isEmbeddedInWorkspace: Bool
    public let onExpandWorkspace: ((BoundRichArtifact) -> Void)?

    @State private var scrubbedCategory: String?
    @State private var showDataTableFallback: Bool = false
    @State private var styleOverride: BoundChartRenderStyle?

    public init(
        artifact: BoundRichArtifact,
        observedSource: ObservedInferenceSource = .onDevice,
        isEmbeddedInWorkspace: Bool = false,
        onExpandWorkspace: ((BoundRichArtifact) -> Void)? = nil
    ) {
        self.artifact = artifact
        self.observedSource = observedSource
        self.isEmbeddedInWorkspace = isEmbeddedInWorkspace
        self.onExpandWorkspace = onExpandWorkspace
    }

    private var activeStyle: BoundChartRenderStyle {
        styleOverride ?? artifact.chartStyle
    }

    private var allPoints: [BoundChartPoint] {
        artifact.chartSeries.flatMap(\.points)
    }

    private var primaryPoints: [BoundChartPoint] {
        artifact.chartSeries.first?.points ?? []
    }

    private var unitOrCurrency: String? {
        artifact.chartSeries.first?.unitOrCurrency
            ?? artifact.analyticsSummary?.primaryColumnSummary?.currency
    }

    private var scrubbedPoints: [BoundChartPoint] {
        guard let scrubbedCategory else { return [] }
        return allPoints.filter { $0.category == scrubbedCategory }
    }

    private var xAxisLabel: String? {
        if case .chart(let c) = artifact.proposal {
            return c.xAxisLabel
        }
        return nil
    }

    private var yAxisLabel: String? {
        if case .chart(let c) = artifact.proposal {
            return c.yAxisLabel
        }
        return nil
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        VStack(alignment: .leading, spacing: 12) {
            headerSection(trust: trust)

            if let selectedFirst = scrubbedPoints.first {
                scrubCalloutHeader(primary: selectedFirst, matching: scrubbedPoints, trust: trust)
            }

            if allPoints.isEmpty {
                Text("No numeric data points available for this chart.")
                    .font(.subheadline)
                    .foregroundStyle(trust.secondaryInk)
                    .padding(.vertical, 12)
            } else if showDataTableFallback {
                accessibleTableFallback(trust: trust)
            } else {
                chartPlotView(trust: trust)
                    .frame(height: resolvedPlotHeight)
            }

            footerSection(trust: trust)
        }
        .modifier(ConditionalArtifactCardModifier(enabled: !isEmbeddedInWorkspace))
        .accessibilityElement(children: .contain)
    }

    private var resolvedPlotHeight: CGFloat {
        let base: CGFloat = isEmbeddedInWorkspace ? 300 : 220
        if activeStyle == .bar && artifact.isHorizontalBar {
            let dynamic = CGFloat(max(3, primaryPoints.count)) * 34
            return min(max(140, dynamic), isEmbeddedInWorkspace ? 380 : 260)
        }
        return base
    }

    // MARK: - Subviews

    @ViewBuilder
    private func headerSection(trust: TrustColors) -> some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 4) {
                if !isEmbeddedInWorkspace {
                    Text(artifact.title)
                        .font(.headline)
                        .foregroundStyle(trust.primaryInk)
                }
                if let caption = artifact.caption, !caption.isEmpty {
                    Text(caption)
                        .font(.caption)
                        .foregroundStyle(trust.secondaryInk)
                }
            }

            Spacer(minLength: 6)

            Menu {
                Button {
                    showDataTableFallback = false
                } label: {
                    Label("Chart View", systemImage: "chart.bar.xaxis")
                }
                Button {
                    showDataTableFallback = true
                } label: {
                    Label("Exact Values Table", systemImage: "tablecells")
                }
                Divider()
                ForEach(compatibleStyles, id: \.self) { candidate in
                    Button {
                        showDataTableFallback = false
                        styleOverride = candidate
                    } label: {
                        if activeStyle == candidate && !showDataTableFallback {
                            Label(candidate.displayLabel, systemImage: "checkmark")
                        } else {
                            Text(candidate.displayLabel)
                        }
                    }
                }
            } label: {
                HStack(spacing: 4) {
                    Image(systemName: showDataTableFallback ? "tablecells" : "chart.xyaxis.line")
                    Text(showDataTableFallback ? "Table" : activeStyle.displayLabel)
                }
                .font(.caption.weight(.semibold))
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
        }
    }

    private var compatibleStyles: [BoundChartRenderStyle] {
        var styles: [BoundChartRenderStyle] = [.bar, .line, .area]
        if artifact.chartSeries.count > 1 {
            styles.append(.stackedBar)
        }
        let canDonut = artifact.chartSeries.count == 1
            && (2...8).contains(primaryPoints.count)
            && primaryPoints.allSatisfy { $0.exactDecimal >= .zero }
            && primaryPoints.contains { $0.exactDecimal > .zero }
        if canDonut {
            styles.append(.pieOrDonut)
        }
        return styles
    }

    @ViewBuilder
    private func scrubCalloutHeader(
        primary: BoundChartPoint,
        matching: [BoundChartPoint],
        trust: TrustColors
    ) -> some View {
        HStack(alignment: .center, spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(primary.category)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(trust.primaryInk)
                    .lineLimit(1)

                if matching.count > 1 {
                    let breakdown = matching.map { pt in
                        let unit = pt.unitOrCurrency.map { " \($0)" } ?? ""
                        return "\(pt.seriesName): \(pt.formattedValue)\(unit)"
                    }.joined(separator: " · ")
                    Text(breakdown)
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(trust.secondaryInk)
                        .lineLimit(2)
                } else if let count = primary.count {
                    Text("\(count) row\(count == 1 ? "" : "s") in group")
                        .font(.caption2)
                        .foregroundStyle(trust.secondaryInk)
                }
            }

            Spacer(minLength: 6)

            let unitSuffix = (primary.unitOrCurrency ?? unitOrCurrency).map { " \($0)" } ?? ""
            Text("\(primary.formattedValue)\(unitSuffix)")
                .font(.callout.monospacedDigit().weight(.bold))
                .foregroundStyle(primary.exactDecimal < .zero ? trust.dangerRed : trust.safetyGreen)

            Button {
                scrubbedCategory = nil
            } label: {
                Image(systemName: "xmark.circle.fill")
                    .foregroundStyle(trust.secondaryInk)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Clear selected data point")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(trust.surfaceElevated)
        )
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(trust.outlineStrong, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func chartPlotView(trust: TrustColors) -> some View {
        let palette: [Color] = [
            trust.safetyGreen,
            trust.cloudBlue,
            trust.vaultAmber,
            trust.dangerRed,
        ]

        Chart {
            switch activeStyle {
            case .bar:
                if artifact.isHorizontalBar && styleOverride == nil {
                    ForEach(primaryPoints) { point in
                        BarMark(
                            x: .value(yAxisLabel ?? "Value", point.plotValue),
                            y: .value(xAxisLabel ?? "Category", point.category)
                        )
                        .cornerRadius(5)
                        .foregroundStyle(
                            point.exactDecimal < .zero
                                ? trust.dangerRed
                                : (scrubbedCategory == nil || scrubbedCategory == point.category
                                    ? trust.safetyGreen
                                    : trust.safetyGreen.opacity(0.45))
                        )
                    }
                    if let scrubbedCategory {
                        RuleMark(y: .value("Selected", scrubbedCategory))
                            .foregroundStyle(trust.outlineStrong.opacity(0.5))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                    }
                } else {
                    ForEach(allPoints) { point in
                        BarMark(
                            x: .value(xAxisLabel ?? "Category", point.category),
                            y: .value(yAxisLabel ?? "Value", point.plotValue)
                        )
                        .cornerRadius(5)
                        .foregroundStyle(by: .value("Series", point.seriesName))
                        .opacity(scrubbedCategory == nil || scrubbedCategory == point.category ? 1.0 : 0.45)
                    }
                    if let scrubbedCategory {
                        RuleMark(x: .value("Selected", scrubbedCategory))
                            .foregroundStyle(trust.outlineStrong)
                            .lineStyle(StrokeStyle(lineWidth: 1.2, dash: [4, 3]))
                    }
                }

            case .stackedBar:
                ForEach(allPoints) { point in
                    BarMark(
                        x: .value(xAxisLabel ?? "Category", point.category),
                        y: .value(yAxisLabel ?? "Value", point.plotValue)
                    )
                    .cornerRadius(4)
                    .foregroundStyle(by: .value("Series", point.seriesName))
                    .opacity(scrubbedCategory == nil || scrubbedCategory == point.category ? 1.0 : 0.45)
                }
                if let scrubbedCategory {
                    RuleMark(x: .value("Selected", scrubbedCategory))
                        .foregroundStyle(trust.outlineStrong)
                        .lineStyle(StrokeStyle(lineWidth: 1.2, dash: [4, 3]))
                }

            case .line:
                ForEach(allPoints) { point in
                    LineMark(
                        x: .value(xAxisLabel ?? "Category", point.category),
                        y: .value(yAxisLabel ?? "Value", point.plotValue)
                    )
                    .interpolationMethod(.monotone)
                    .foregroundStyle(by: .value("Series", point.seriesName))

                    PointMark(
                        x: .value(xAxisLabel ?? "Category", point.category),
                        y: .value(yAxisLabel ?? "Value", point.plotValue)
                    )
                    .symbolSize(scrubbedCategory == point.category ? 90 : 38)
                    .foregroundStyle(by: .value("Series", point.seriesName))
                }
                if let scrubbedCategory {
                    RuleMark(x: .value("Selected", scrubbedCategory))
                        .foregroundStyle(trust.outlineStrong)
                        .lineStyle(StrokeStyle(lineWidth: 1.2, dash: [4, 3]))
                }

            case .area:
                ForEach(allPoints) { point in
                    AreaMark(
                        x: .value(xAxisLabel ?? "Category", point.category),
                        y: .value(yAxisLabel ?? "Value", point.plotValue)
                    )
                    .interpolationMethod(.monotone)
                    .foregroundStyle(by: .value("Series", point.seriesName))
                    .opacity(0.26)

                    LineMark(
                        x: .value(xAxisLabel ?? "Category", point.category),
                        y: .value(yAxisLabel ?? "Value", point.plotValue)
                    )
                    .interpolationMethod(.monotone)
                    .foregroundStyle(by: .value("Series", point.seriesName))
                }
                if let scrubbedCategory {
                    RuleMark(x: .value("Selected", scrubbedCategory))
                        .foregroundStyle(trust.outlineStrong)
                        .lineStyle(StrokeStyle(lineWidth: 1.2, dash: [4, 3]))
                }

            case .pieOrDonut:
                ForEach(primaryPoints) { point in
                    SectorMark(
                        angle: .value("Value", max(0.0, point.plotValue)),
                        innerRadius: .ratio(0.56),
                        angularInset: 1.5
                    )
                    .cornerRadius(5)
                    .foregroundStyle(by: .value("Category", point.category))
                    .opacity(scrubbedCategory == nil || scrubbedCategory == point.category ? 1.0 : 0.45)
                }
            }
        }
        .chartForegroundStyleScale(range: palette)
        .chartOverlay { proxy in
            GeometryReader { geo in
                Rectangle()
                    .fill(Color.clear)
                    .contentShape(Rectangle())
                    .gesture(
                        DragGesture(minimumDistance: 0)
                            .onChanged { drag in
                                handleScrubGesture(at: drag.location, proxy: proxy, geometry: geo)
                            }
                    )
            }
        }
    }

    @ViewBuilder
    private func accessibleTableFallback(trust: TrustColors) -> some View {
        VStack(spacing: 0) {
            HStack {
                Text(xAxisLabel ?? "Category")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(trust.secondaryInk)
                Spacer()
                Text(yAxisLabel ?? (unitOrCurrency ?? "Exact Value"))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(trust.secondaryInk)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .background(trust.surfaceElevated)

            ForEach(Array(primaryPoints.enumerated()), id: \.element.id) { idx, pt in
                if idx > 0 {
                    Divider().overlay(trust.outlineSubtle)
                }
                HStack {
                    Text(pt.category)
                        .font(.subheadline)
                        .foregroundStyle(trust.primaryInk)
                    Spacer()
                    let suffix = (pt.unitOrCurrency ?? unitOrCurrency).map { " \($0)" } ?? ""
                    Text("\(pt.formattedValue)\(suffix)")
                        .font(.subheadline.monospacedDigit().weight(.medium))
                        .foregroundStyle(pt.exactDecimal < .zero ? trust.dangerRed : trust.safetyGreen)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(trust.outlineSubtle, lineWidth: 1)
        )
    }

    @ViewBuilder
    private func footerSection(trust: TrustColors) -> some View {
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

            if let colSummary = artifact.analyticsSummary?.primaryColumnSummary, colSummary.nullCount > 0 {
                Text("\(colSummary.nullCount) nulls")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(trust.secondaryInk)
            }

            Spacer(minLength: 4)

            if !isEmbeddedInWorkspace, let onExpandWorkspace {
                Button {
                    onExpandWorkspace(artifact)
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

    // MARK: - Touch Scrubbing Hit-Testing

    private func handleScrubGesture(
        at location: CGPoint,
        proxy: ChartProxy,
        geometry: GeometryProxy
    ) {
        let categories = primaryPoints.map(\.category)
        guard !categories.isEmpty else { return }

        let plotRect: CGRect = {
            if let anchor = proxy.plotFrame {
                return geometry[anchor]
            }
            return CGRect(origin: .zero, size: geometry.size)
        }()
        guard plotRect.width > 1, plotRect.height > 1 else { return }

        if activeStyle == .pieOrDonut {
            let dx = location.x - plotRect.midX
            let dy = location.y - plotRect.midY
            let rawDegrees = atan2(dy, dx) * 180.0 / .pi
            let normalizedClockwiseFromTop = (rawDegrees + 90.0 + 360.0).truncatingRemainder(dividingBy: 360.0)

            let totalDec = DeterministicAnalyticsEngine.exactSum(primaryPoints.map { max(.zero, $0.exactDecimal) })
            let totalDouble = max(0.000_001, NSDecimalNumber(decimal: totalDec).doubleValue)
            var cumulative = 0.0
            for pt in primaryPoints {
                let val = max(0.0, pt.plotValue)
                cumulative += (val / totalDouble) * 360.0
                if normalizedClockwiseFromTop <= cumulative {
                    scrubbedCategory = pt.category
                    return
                }
            }
            scrubbedCategory = primaryPoints.last?.category
            return
        }

        if activeStyle == .bar && artifact.isHorizontalBar && styleOverride == nil {
            let localY = location.y - plotRect.origin.y
            if let matched: String = proxy.value(atY: localY), categories.contains(matched) {
                scrubbedCategory = matched
                return
            }
            let ratio = min(max(0.0, localY / plotRect.height), 0.9999)
            let idx = min(categories.count - 1, max(0, Int(ratio * Double(categories.count))))
            scrubbedCategory = categories[idx]
            return
        }

        let localX = location.x - plotRect.origin.x
        if let matched: String = proxy.value(atX: localX), categories.contains(matched) {
            scrubbedCategory = matched
            return
        }
        let ratio = min(max(0.0, localX / plotRect.width), 0.9999)
        let idx = min(categories.count - 1, max(0, Int((ratio * Double(categories.count - 1)).rounded())))
        scrubbedCategory = categories[idx]
    }
}

internal struct ConditionalArtifactCardModifier: ViewModifier {
    let enabled: Bool

    func body(content: Content) -> some View {
        if enabled {
            content.vaultSurfaceCard()
        } else {
            content
        }
    }
}
