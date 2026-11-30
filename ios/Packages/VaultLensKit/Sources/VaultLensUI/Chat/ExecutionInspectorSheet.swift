import Foundation
import SwiftUI
import VaultLensAI
import VaultLensContracts

/// `"Sent"` payload & execution trace inspector proving zero cloud bytes when `Device Only` is ON
/// (`"Zero cloud bytes transmitted (Device Only)"`), or displaying exact model, `AdmissionPermit` ID,
/// policy epoch, local evidence count, redaction count, and sanitized prompt preview when Cloud is used.
public struct ExecutionInspectorSheet: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    public let traces: [ExecutionTrace]
    public let highlightedTraceId: String?
    public let onClose: (() -> Void)?

    public init(
        traces: [ExecutionTrace],
        highlightedTraceId: String? = nil,
        onClose: (() -> Void)? = nil
    ) {
        self.traces = traces
        self.highlightedTraceId = highlightedTraceId
        self.onClose = onClose
    }

    public init(
        trace: ExecutionTrace,
        onClose: (() -> Void)? = nil
    ) {
        self.init(
            traces: [trace],
            highlightedTraceId: trace.traceId,
            onClose: onClose
        )
    }

    private var orderedTraces: [ExecutionTrace] {
        guard let highlightedTraceId else { return traces }
        let matching = traces.filter { $0.traceId == highlightedTraceId }
        let others = traces.filter { $0.traceId != highlightedTraceId }
        return matching + others
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)

        NavigationStack {
            Group {
                if orderedTraces.isEmpty {
                    ContentUnavailableView(
                        "No Execution Traces Yet",
                        systemImage: "checkmark.shield",
                        description: Text("Send a chat message to inspect its routing provenance, permit ID, and outbound payload proof.")
                    )
                } else {
                    ScrollView {
                        VStack(alignment: .leading, spacing: 14) {
                            ForEach(orderedTraces, id: \.traceId) { trace in
                                traceCard(trace, trust: trust)
                            }
                        }
                        .padding(16)
                    }
                    .background(trust.canvasBackground.ignoresSafeArea())
                }
            }
            .navigationTitle("Sent Payload & Trace Inspector")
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

    // MARK: - Trace Card

    @ViewBuilder
    private func traceCard(_ trace: ExecutionTrace, trust: TrustColors) -> some View {
        let isZeroCloud = trace.deviceOnlyActive || trace.observedSource == .onDevice
        let accentTone: TrustBadgeTone = isZeroCloud ? .safetyGreen : .cloudBlue
        let isHighlighted = (trace.traceId == highlightedTraceId)

        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                TrustBadgePill(
                    label: isZeroCloud
                        ? "On-Device · 0 Cloud Bytes"
                        : (!trace.webSearchQueries.isEmpty ? "Grounded Search" : "Firebase Cloud"),
                    systemImage: isZeroCloud ? "checkmark.shield.fill" : "cloud.fill",
                    tone: accentTone,
                    isProminent: isHighlighted
                )

                TrustBadgePill(
                    label: "Epoch \(trace.policyEpoch)",
                    systemImage: "clock.badge.checkmark",
                    tone: .neutral
                )

                Spacer()

                Text("\(trace.latencyMs) ms")
                    .font(.caption.monospacedDigit().weight(.semibold))
                    .foregroundStyle(trust.secondaryInk)
            }

            LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], alignment: .leading, spacing: 8) {
                metadataCell(
                    label: "Resolved Model",
                    value: trace.resolvedModelName ?? (isZeroCloud ? "local-on-device" : "unspecified"),
                    trust: trust
                )
                metadataCell(
                    label: "Requested Mode",
                    value: trace.requestedMode.rawValue,
                    trust: trust
                )
                metadataCell(
                    label: "Admission Permit",
                    value: trace.permitId ?? "None (Zero Network)",
                    trust: trust
                )
                metadataCell(
                    label: "Local Evidence / Scrubs",
                    value: "\(trace.localEvidenceCount) items · \(trace.redactionCount) redacted",
                    trust: trust
                )
            }

            if !trace.analyticsHandleIds.isEmpty {
                HStack(spacing: 6) {
                    Image(systemName: "function")
                        .font(.caption)
                        .foregroundStyle(trust.safetyGreen)
                    Text("Exact Decimal Handles: \(trace.analyticsHandleIds.joined(separator: ", "))")
                        .font(.caption2.monospaced())
                        .foregroundStyle(trust.secondaryInk)
                }
            }

            if !trace.webSearchQueries.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Grounded Web Search Queries")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(trust.cloudBlue)
                    Text(trace.webSearchQueries.joined(separator: " · "))
                        .font(.caption)
                        .foregroundStyle(trust.primaryInk)
                }
            }

            if let fallback = trace.routeFallbackReason, !fallback.isEmpty {
                Text("Route Note: \(fallback)")
                    .font(.caption2)
                    .foregroundStyle(trust.vaultAmber)
            }

            Divider().overlay(trust.outlineSubtle)

            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Image(systemName: isZeroCloud ? "lock.shield.fill" : "paperplane.circle.fill")
                        .foregroundStyle(isZeroCloud ? trust.safetyGreen : trust.cloudBlue)
                    Text(isZeroCloud ? "Zero Cloud Egress Proof" : "Sanitized Outbound Prompt Preview")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(trust.primaryInk)
                }

                let preview = trace.sentPromptPreview.isEmpty
                    ? (isZeroCloud ? ExecutionTrace.deviceOnlySentPromptMessage : "(Empty outbound payload)")
                    : trace.sentPromptPreview

                Text(preview)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(isZeroCloud ? trust.safetyGreen : trust.primaryInk)
                    .textSelection(.enabled)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(isZeroCloud ? trust.safetyGreenContainer : trust.surfaceElevated)
                    )
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(isZeroCloud ? trust.safetyGreenBorder : trust.outlineSubtle, lineWidth: 1)
                    )
            }
        }
        .vaultSurfaceCard(accentTone: accentTone)
    }

    @ViewBuilder
    private func metadataCell(label: String, value: String, trust: TrustColors) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(trust.secondaryInk)
            Text(value)
                .font(.caption.monospaced().weight(.medium))
                .foregroundStyle(trust.primaryInk)
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(8)
        .background(
            RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(trust.surfaceElevated)
        )
    }
}
