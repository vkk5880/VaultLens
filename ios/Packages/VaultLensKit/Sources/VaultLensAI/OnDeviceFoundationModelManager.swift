import Foundation
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage
import VaultLensTools

#if canImport(FoundationModels)
import FoundationModels
#endif

/// Readiness posture for on-device Apple Intelligence (`FoundationModels`) and local offline fallback.
public enum OnDeviceAiStatus: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case available = "AVAILABLE"
    case unavailableHardware = "UNAVAILABLE_HARDWARE"
    case appleIntelligenceDisabled = "APPLE_INTELLIGENCE_DISABLED"
    case modelNotReady = "MODEL_NOT_READY"
    case localDeterministicFallback = "LOCAL_DETERMINISTIC_FALLBACK"

    public var isFoundationModelAvailable: Bool {
        self == .available
    }

    public var isOfflineCapable: Bool {
        true
    }

    public var displayLabel: String {
        switch self {
        case .available:
            return "Apple Intelligence On-Device Ready"
        case .unavailableHardware:
            return "Hardware Not Eligible (Local RAG & Decimal Synthesis Active)"
        case .appleIntelligenceDisabled:
            return "Apple Intelligence Disabled (Local RAG & Decimal Synthesis Active)"
        case .modelNotReady:
            return "On-Device Model Preparing (Local RAG & Decimal Synthesis Active)"
        case .localDeterministicFallback:
            return "Local Deterministic RAG & Decimal Synthesis Active"
        }
    }
}

/// Manages Apple Intelligence `FoundationModels` availability and local session execution on iOS 26+,
/// with deterministic local RAG + FTS5 + `Decimal` CSV synthesis fallback whenever `FoundationModels`
/// is unavailable (e.g., iOS 18–25, Simulator, ineligible hardware, or Apple Intelligence disabled).
public final class OnDeviceFoundationModelManager: @unchecked Sendable {
    public typealias StatusProvider = @Sendable () -> OnDeviceAiStatus
    public typealias OnDeviceGenerator = @Sendable (_ systemPrompt: String, _ userPrompt: String) async throws -> String?

    private let statusOverride: StatusProvider?
    private let generatorOverride: OnDeviceGenerator?

    public init(
        statusOverride: StatusProvider? = nil,
        generatorOverride: OnDeviceGenerator? = nil
    ) {
        self.statusOverride = statusOverride
        self.generatorOverride = generatorOverride
    }

    public var status: OnDeviceAiStatus {
        currentStatus()
    }

    public func currentStatus() -> OnDeviceAiStatus {
        if let statusOverride {
            return statusOverride()
        }
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            switch SystemLanguageModel.default.availability {
            case .available:
                return .available
            case .unavailable(let reason):
                switch reason {
                case .deviceNotEligible:
                    return .unavailableHardware
                case .appleIntelligenceNotEnabled:
                    return .appleIntelligenceDisabled
                case .modelNotReady:
                    return .modelNotReady
                @unknown default:
                    return .localDeterministicFallback
                }
            @unknown default:
                return .localDeterministicFallback
            }
        }
        #endif
        return .localDeterministicFallback
    }

    /// Runs Apple Intelligence on-device generation when `SystemLanguageModel.default.availability == .available`,
    /// or returns `nil` when `FoundationModels` is unavailable so callers can seamlessly synthesize an offline answer.
    public func generateOnDevice(
        systemPrompt: String,
        userPrompt: String
    ) async throws -> String? {
        if Task.isCancelled {
            throw SafeError.of(.cancelled)
        }

        let trimmedPrompt = userPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedPrompt.isEmpty else {
            throw SafeError.of(.invalidInput)
        }

        if let generatorOverride {
            let generated = try await generatorOverride(systemPrompt, trimmedPrompt)
            if Task.isCancelled {
                throw SafeError.of(.cancelled)
            }
            let cleaned = generated?.trimmingCharacters(in: .whitespacesAndNewlines)
            return (cleaned?.isEmpty == false) ? cleaned : nil
        }

        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            guard case .available = SystemLanguageModel.default.availability else {
                return nil
            }
            let session = LanguageModelSession(instructions: systemPrompt)
            let reply = try await session.respond(to: trimmedPrompt)
            if Task.isCancelled {
                throw SafeError.of(.cancelled)
            }
            let trimmedReply = reply.content.trimmingCharacters(in: .whitespacesAndNewlines)
            return trimmedReply.isEmpty ? nil : trimmedReply
        }
        #endif

        return nil
    }

    /// Deterministic offline synthesis combining local FTS5 / Vault RAM evidence and exact `Decimal` CSV analytics.
    /// Guarantees `Device Only` mode always produces accurate, grounded responses with zero network bytes.
    public func synthesizeDeterministicLocalAnswer(
        userPrompt: String,
        evidenceSnippets: [RetrievedEvidenceSnippet] = [],
        analyticsResults: [AnalyticsResultSummary] = [],
        attachedImageLabel: String? = nil
    ) -> String {
        var sections: [String] = []

        if !analyticsResults.isEmpty {
            for summary in analyticsResults {
                sections.append(summary.markdownSummary.trimmingCharacters(in: .whitespacesAndNewlines))
            }
        }

        if !evidenceSnippets.isEmpty {
            var lines: [String] = []
            lines.append("### Grounded Local Workspace Matches")
            for (index, item) in evidenceSnippets.prefix(6).enumerated() {
                let cleanTitle = SafeContentPolicy.stripHtmlAndScripts(item.title)
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                let resolvedTitle = cleanTitle.isEmpty ? "Untitled" : cleanTitle
                let cleanSnippet = SafeContentPolicy.stripHtmlAndScripts(item.snippet)
                    .replacingOccurrences(of: "\n", with: " ")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                let tierBadge = item.storageTier == .vault ? " [Vault]" : ""
                let handle = "ev_\(index)_\(item.revision)"
                if cleanSnippet.isEmpty {
                    lines.append("- **\(resolvedTitle)**\(tierBadge) (`\(handle)`)")
                } else {
                    lines.append("- **\(resolvedTitle)**\(tierBadge) (`\(handle)`): \(cleanSnippet)")
                }
            }
            sections.append(lines.joined(separator: "\n"))
        }

        if let attachedImageLabel, !attachedImageLabel.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            let safeLabel = SafeContentPolicy.stripHtmlAndScripts(attachedImageLabel)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            sections.append("_Attached image inspected locally: \(safeLabel) (zero bytes transmitted)._")
        }

        if sections.isEmpty {
            let safePromptPreview = SafeContentPolicy.stripHtmlAndScripts(userPrompt)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let clipped = safePromptPreview.count > 160
                ? String(safePromptPreview.prefix(160)) + "…"
                : safePromptPreview
            return """
            ### Local On-Device Response
            Processed locally under **Device-Only** privacy protection for: _"\(clipped)"_.

            No matching notes, documents, or CSV datasets were found in the active workspace scope yet. Add notes, PDFs, or CSV spreadsheets to your workspace to query them offline with exact `Decimal` analytics and FTS5 retrieval, or switch to **Hybrid Online** if you wish to query cloud models on approved public prompts.
            """
        }

        return sections.joined(separator: "\n\n")
    }
}
