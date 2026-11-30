import Foundation
import VaultLensContracts
import VaultLensPolicy

public struct StructuredOutputExtraction: Sendable, Equatable {
    public let cleanMarkdown: String
    public let proposals: [RichResponseProposal]
    public let droppedBlockCount: Int

    public init(
        cleanMarkdown: String,
        proposals: [RichResponseProposal] = [],
        droppedBlockCount: Int = 0
    ) {
        self.cleanMarkdown = cleanMarkdown
        self.proposals = proposals
        self.droppedBlockCount = max(0, droppedBlockCount)
    }
}

/// Extracts, strips, decodes, and validates optional `vaultlens-rich-v1` (or trailing `json`)
/// structured visual blocks from model output.
/// Validates every block via `RichResponseProposalValidator.validate(...)` and drops invalid blocks
/// safely without failing the user-visible Markdown prose.
public enum StructuredOutputValidator {
    public static let fenceTag = "vaultlens-rich-v1"

    private static let richBlockKinds: Set<String> = [
        "KPI_METRICS",
        "CHART",
        "DATA_TABLE",
        "SHEET_VIEW",
        "DIAGRAM",
        "COMPARISON_CALLOUT",
        "SOURCE_PREVIEW",
    ]

    private static let forbiddenOverrideKeys: Set<String> = [
        "observedSource",
        "policyEpoch",
        "storageTier",
        "egressPolicy",
        "syncPolicy",
        "isVault",
        "vaultUnlocked",
        "trustLevel",
    ]

    private static let explicitRichFenceRegex = try! NSRegularExpression(
        pattern: #"```vaultlens-rich-v1[ \t]*\r?\n([\s\S]*?)```"#,
        options: [.caseInsensitive]
    )

    private static let trailingJsonFenceRegex = try! NSRegularExpression(
        pattern: #"```(?:json)?[ \t]*\r?\n([\s\S]*?)```\s*$"#,
        options: [.caseInsensitive]
    )

    /// Strips any in-progress or completed `vaultlens-rich-v1` fence from streaming partial text
    /// so raw JSON tokens never flash in the live chat bubble while chunks arrive.
    public static func stripStreamingRichFence(_ partialText: String) -> String {
        guard !partialText.isEmpty else { return "" }
        var working = partialText

        let fullRange = NSRange(working.startIndex..<working.endIndex, in: working)
        if explicitRichFenceRegex.firstMatch(in: working, options: [], range: fullRange) != nil {
            working = explicitRichFenceRegex.stringByReplacingMatches(
                in: working,
                options: [],
                range: fullRange,
                withTemplate: ""
            )
        }

        if let openRange = working.range(of: "```vaultlens-rich-v1", options: [.caseInsensitive, .backwards]) {
            working = String(working[..<openRange.lowerBound])
        }

        return working.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Extracts validated `[RichResponseProposal]` blocks and clean user-visible Markdown from `rawModelOutput`.
    public static func extractAndValidate(
        from rawModelOutput: String,
        allowedHandles: Set<String>? = nil
    ) -> StructuredOutputExtraction {
        guard !rawModelOutput.isEmpty else {
            return StructuredOutputExtraction(cleanMarkdown: "", proposals: [], droppedBlockCount: 0)
        }

        var workingMarkdown = rawModelOutput
        var rawPayloads: [String] = []

        // 1. Extract all explicit ```vaultlens-rich-v1 ... ``` fenced blocks anywhere in the output.
        let nsWorking = workingMarkdown as NSString
        let explicitMatches = explicitRichFenceRegex.matches(
            in: workingMarkdown,
            options: [],
            range: NSRange(location: 0, length: nsWorking.length)
        )

        if !explicitMatches.isEmpty {
            for match in explicitMatches {
                if match.numberOfRanges > 1 {
                    let bodyRange = match.range(at: 1)
                    if bodyRange.location != NSNotFound {
                        rawPayloads.append(nsWorking.substring(with: bodyRange))
                    }
                }
            }
            for match in explicitMatches.reversed() {
                if let swiftRange = Range(match.range, in: workingMarkdown) {
                    workingMarkdown.replaceSubrange(swiftRange, with: "")
                }
            }
        } else {
            // 2. Check if there is an unclosed ```vaultlens-rich-v1 fence at the tail (e.g. truncated output).
            if let unclosedRange = workingMarkdown.range(of: "```vaultlens-rich-v1", options: [.caseInsensitive, .backwards]) {
                let candidateTail = String(workingMarkdown[unclosedRange.upperBound...])
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                workingMarkdown = String(workingMarkdown[..<unclosedRange.lowerBound])
                if !candidateTail.isEmpty {
                    rawPayloads.append(candidateTail)
                }
            } else {
                // 3. Check for a trailing ```json ... ``` (or bare ``` ... ```) block that represents a rich proposal.
                let tailCheckRange = NSRange(workingMarkdown.startIndex..<workingMarkdown.endIndex, in: workingMarkdown)
                if let trailingMatch = trailingJsonFenceRegex.firstMatch(in: workingMarkdown, options: [], range: tailCheckRange),
                   trailingMatch.numberOfRanges > 1,
                   let bodyRange = Range(trailingMatch.range(at: 1), in: workingMarkdown),
                   let fullFenceRange = Range(trailingMatch.range(at: 0), in: workingMarkdown) {
                    let candidateJson = String(workingMarkdown[bodyRange]).trimmingCharacters(in: .whitespacesAndNewlines)
                    if looksLikeRichProposalJson(candidateJson) {
                        rawPayloads.append(candidateJson)
                        workingMarkdown.replaceSubrange(fullFenceRange, with: "")
                    }
                } else if looksLikeRichProposalJson(workingMarkdown.trimmingCharacters(in: .whitespacesAndNewlines)) {
                    // Pure JSON response without markdown prose
                    rawPayloads.append(workingMarkdown.trimmingCharacters(in: .whitespacesAndNewlines))
                    workingMarkdown = ""
                }
            }
        }

        let cleanedMarkdown = collapseExcessBlankLines(workingMarkdown)
            .trimmingCharacters(in: .whitespacesAndNewlines)

        guard !rawPayloads.isEmpty else {
            return StructuredOutputExtraction(
                cleanMarkdown: cleanedMarkdown,
                proposals: [],
                droppedBlockCount: 0
            )
        }

        var validProposals: [RichResponseProposal] = []
        var seenBlockIds = Set<String>()
        var droppedCount = 0

        for rawPayload in rawPayloads {
            let parsed = decodeAndValidateBlocks(
                rawJson: rawPayload,
                existingBlockIds: &seenBlockIds,
                remainingCapacity: max(0, RichProposalCaps.maxBlocksPerTurn - validProposals.count),
                allowedHandles: allowedHandles
            )
            validProposals.append(contentsOf: parsed.valid)
            droppedCount += parsed.dropped
        }

        // If the model emitted ONLY a rich proposal block with empty prose, synthesize a clean markdown fallback header.
        let finalMarkdown: String
        if cleanedMarkdown.isEmpty && !validProposals.isEmpty {
            let envelope = RichResponseEnvelopeProposal(
                schemaVersion: RichProposalCaps.supportedSchemaVersion,
                blocks: validProposals
            )
            finalMarkdown = envelope.toPlainMarkdownFallback()
        } else {
            finalMarkdown = cleanedMarkdown
        }

        return StructuredOutputExtraction(
            cleanMarkdown: finalMarkdown,
            proposals: validProposals,
            droppedBlockCount: droppedCount
        )
    }

    /// Validates an already-decoded list of `RichResponseProposal` items one-by-one via `RichResponseProposalValidator`,
    /// deduplicating `blockId` and dropping any invalid blocks safely.
    public static func filterValidProposals(
        _ candidates: [RichResponseProposal],
        allowedHandles: Set<String>? = nil
    ) -> [RichResponseProposal] {
        var kept: [RichResponseProposal] = []
        var seenIds = Set<String>()

        for block in candidates {
            guard kept.count < RichProposalCaps.maxBlocksPerTurn else { break }
            guard seenIds.insert(block.blockId).inserted else { continue }
            if let allowedHandles, !handlesArePermitted(in: block, allowedHandles: allowedHandles) {
                continue
            }
            let singleEnvelope = RichResponseEnvelopeProposal(
                schemaVersion: RichProposalCaps.supportedSchemaVersion,
                blocks: [block]
            )
            if case .valid = RichResponseProposalValidator.validate(singleEnvelope) {
                kept.append(block)
            }
        }
        return kept
    }

    // MARK: - Internal Helpers

    private static func looksLikeRichProposalJson(_ candidate: String) -> Bool {
        let utf8Count = candidate.utf8.count
        guard utf8Count >= 2,
              utf8Count <= RichProposalCaps.maxProposalJsonBytes,
              let data = candidate.data(using: .utf8),
              let jsonObj = try? JSONSerialization.jsonObject(with: data, options: []) else {
            return false
        }

        if let dict = jsonObj as? [String: Any] {
            if dict["blocks"] is [Any] || dict["proposals"] is [Any] {
                return true
            }
            if let kind = dict["kind"] as? String, richBlockKinds.contains(kind) {
                return true
            }
            return false
        }

        if let arr = jsonObj as? [Any], let first = arr.first as? [String: Any],
           let kind = first["kind"] as? String, richBlockKinds.contains(kind) {
            return true
        }

        return false
    }

    private static func decodeAndValidateBlocks(
        rawJson: String,
        existingBlockIds: inout Set<String>,
        remainingCapacity: Int,
        allowedHandles: Set<String>?
    ) -> (valid: [RichResponseProposal], dropped: Int) {
        let trimmed = rawJson.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return ([], 0) }

        if trimmed.utf8.count > RichProposalCaps.maxProposalJsonBytes {
            return ([], 1)
        }

        guard let data = trimmed.data(using: .utf8),
              let rootObj = try? JSONSerialization.jsonObject(with: data, options: []) else {
            return ([], 1)
        }

        if containsForbiddenOverrideKey(rootObj, depth: 1) {
            return ([], 1)
        }

        var rawBlockObjects: [Any] = []
        if let dict = rootObj as? [String: Any] {
            if let versionNum = dict["schemaVersion"] as? NSNumber,
               versionNum.intValue != RichProposalCaps.supportedSchemaVersion {
                return ([], 1)
            }
            if let blocksArray = dict["blocks"] as? [Any] {
                rawBlockObjects = blocksArray
            } else if let proposalsArray = dict["proposals"] as? [Any] {
                rawBlockObjects = proposalsArray
            } else if dict["kind"] is String {
                rawBlockObjects = [dict]
            } else {
                return ([], 1)
            }
        } else if let arr = rootObj as? [Any] {
            rawBlockObjects = arr
        } else {
            return ([], 1)
        }

        guard !rawBlockObjects.isEmpty else {
            return ([], 1)
        }

        let decoder = JSONDecoder()
        var validBlocks: [RichResponseProposal] = []
        var dropped = 0

        for element in rawBlockObjects {
            guard validBlocks.count < remainingCapacity else {
                dropped += 1
                continue
            }
            if containsForbiddenOverrideKey(element, depth: 1) {
                dropped += 1
                continue
            }
            guard JSONSerialization.isValidJSONObject(element),
                  let elementData = try? JSONSerialization.data(withJSONObject: element, options: []),
                  let proposal = try? decoder.decode(RichResponseProposal.self, from: elementData) else {
                dropped += 1
                continue
            }

            guard existingBlockIds.insert(proposal.blockId).inserted else {
                dropped += 1
                continue
            }

            if let allowedHandles, !handlesArePermitted(in: proposal, allowedHandles: allowedHandles) {
                existingBlockIds.remove(proposal.blockId)
                dropped += 1
                continue
            }

            let singleEnvelope = RichResponseEnvelopeProposal(
                schemaVersion: RichProposalCaps.supportedSchemaVersion,
                blocks: [proposal]
            )
            switch RichResponseProposalValidator.validate(singleEnvelope) {
            case .valid:
                validBlocks.append(proposal)
            case .rejected:
                existingBlockIds.remove(proposal.blockId)
                dropped += 1
            }
        }

        return (validBlocks, dropped)
    }

    private static func handlesArePermitted(
        in block: RichResponseProposal,
        allowedHandles: Set<String>
    ) -> Bool {
        func checkOptional(_ handle: String?) -> Bool {
            guard let handle else { return true }
            return allowedHandles.contains(handle)
        }

        switch block {
        case .kpiMetrics(let b):
            return checkOptional(b.evidenceHandle) && checkOptional(b.resultHandle)
        case .chart(let b):
            return checkOptional(b.evidenceHandle) && checkOptional(b.resultHandle)
        case .dataTable(let b):
            return checkOptional(b.evidenceHandle) && checkOptional(b.resultHandle)
        case .sheetView(let b):
            return checkOptional(b.evidenceHandle) && checkOptional(b.resultHandle)
        case .diagram(let b):
            return checkOptional(b.evidenceHandle)
        case .comparisonCallout(let b):
            return checkOptional(b.evidenceHandle)
        case .sourcePreview(let b):
            return allowedHandles.contains(b.evidenceHandle)
        }
    }

    private static func containsForbiddenOverrideKey(_ obj: Any, depth: Int) -> Bool {
        if depth > 12 { return true }
        if let dict = obj as? [String: Any] {
            for (k, v) in dict {
                if forbiddenOverrideKeys.contains(k) { return true }
                if containsForbiddenOverrideKey(v, depth: depth + 1) { return true }
            }
        } else if let arr = obj as? [Any] {
            for item in arr where containsForbiddenOverrideKey(item, depth: depth + 1) {
                return true
            }
        }
        return false
    }

    private static func collapseExcessBlankLines(_ text: String) -> String {
        guard let regex = try? NSRegularExpression(pattern: #"\n{3,}"#, options: []) else {
            return text
        }
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        return regex.stringByReplacingMatches(in: text, options: [], range: range, withTemplate: "\n\n")
    }
}
