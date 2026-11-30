import Foundation
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage

public enum BoundedToolName: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case searchMemory = "search_memory"
    case analyzeCsvDataset = "analyze_csv_dataset"
    case readNoteExcerpt = "read_note_excerpt"
}

public struct OpaqueEvidenceHandle: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String { handle }

    public let handle: String
    public let profileId: String
    public let recordId: String
    public let revision: Int64
    public let policyEpoch: Int64
    public let snippet: RetrievedEvidenceSnippet

    public init(
        handle: String,
        profileId: String,
        recordId: String,
        revision: Int64,
        policyEpoch: Int64,
        snippet: RetrievedEvidenceSnippet
    ) {
        self.handle = handle
        self.profileId = profileId
        self.recordId = recordId
        self.revision = revision
        self.policyEpoch = policyEpoch
        self.snippet = snippet
    }
}

/// Operation-scoped handle registry mapping model-visible opaque handles (`ev_0_1`, `res_...`)
/// to canonical records and computed `AnalyticsResultSummary` values under strict `(profileId, policyEpoch)` checks.
public final class EvidenceTable: @unchecked Sendable {
    public let profileId: String
    public let policyEpoch: Int64

    private let lock = NSLock()
    private var nextSequence: Int = 0
    private var entriesByHandle: [String: OpaqueEvidenceHandle] = [:]
    private var orderedHandles: [String] = []
    private var analyticsByHandle: [String: AnalyticsResultSummary] = [:]
    private var orderedAnalyticsHandles: [String] = []

    public init(profileId: String, policyEpoch: Int64) {
        self.profileId = profileId.lowercased()
        self.policyEpoch = policyEpoch
    }

    @discardableResult
    public func register(_ snippet: RetrievedEvidenceSnippet) -> String {
        lock.lock()
        defer { lock.unlock() }

        if let existing = orderedHandles.compactMap({ entriesByHandle[$0] }).first(where: {
            $0.recordId == snippet.recordId && $0.revision == snippet.revision
        }) {
            return existing.handle
        }

        let seq = nextSequence
        nextSequence += 1
        let handle = "ev_\(seq)_\(snippet.revision)"
        let entry = OpaqueEvidenceHandle(
            handle: handle,
            profileId: profileId,
            recordId: snippet.recordId,
            revision: snippet.revision,
            policyEpoch: policyEpoch,
            snippet: snippet
        )
        entriesByHandle[handle] = entry
        orderedHandles.append(handle)
        return handle
    }

    public func resolve(
        handle: String,
        expectedProfileId: String,
        expectedEpoch: Int64
    ) -> OpaqueEvidenceHandle? {
        lock.lock()
        defer { lock.unlock() }

        guard let entry = entriesByHandle[handle] else { return nil }
        guard entry.policyEpoch == expectedEpoch,
              entry.profileId.caseInsensitiveCompare(expectedProfileId) == .orderedSame else {
            return nil
        }
        return entry
    }

    public func allEntries() -> [OpaqueEvidenceHandle] {
        lock.lock()
        defer { lock.unlock() }
        return orderedHandles.compactMap { entriesByHandle[$0] }
    }

    public func registerAnalyticsResult(_ summary: AnalyticsResultSummary) {
        lock.lock()
        defer { lock.unlock() }
        if analyticsByHandle[summary.handleId] == nil {
            orderedAnalyticsHandles.append(summary.handleId)
        }
        analyticsByHandle[summary.handleId] = summary
    }

    public func resolveAnalyticsResult(
        handleId: String,
        expectedProfileId: String,
        expectedEpoch: Int64
    ) -> AnalyticsResultSummary? {
        lock.lock()
        defer { lock.unlock() }
        guard policyEpoch == expectedEpoch,
              profileId.caseInsensitiveCompare(expectedProfileId) == .orderedSame else {
            return nil
        }
        return analyticsByHandle[handleId]
    }

    public func allAnalyticsResults() -> [AnalyticsResultSummary] {
        lock.lock()
        defer { lock.unlock() }
        return orderedAnalyticsHandles.compactMap { analyticsByHandle[$0] }
    }
}

public struct ToolCallRequest: Codable, Sendable, Equatable, Hashable {
    public let name: String
    public let arguments: [String: String]

    public init(name: String, arguments: [String: String] = [:]) {
        self.name = name
        self.arguments = arguments
    }
}

public struct ToolExecutionOutput: Sendable, Equatable {
    public let toolName: String
    public let payload: [String: String]
    public let evidenceSnippets: [RetrievedEvidenceSnippet]
    public let analyticsSummary: AnalyticsResultSummary?
    public let richBlocks: [RichResponseProposal]

    public init(
        toolName: String,
        payload: [String: String],
        evidenceSnippets: [RetrievedEvidenceSnippet] = [],
        analyticsSummary: AnalyticsResultSummary? = nil,
        richBlocks: [RichResponseProposal] = []
    ) {
        self.toolName = toolName
        self.payload = payload
        self.evidenceSnippets = evidenceSnippets
        self.analyticsSummary = analyticsSummary
        self.richBlocks = richBlocks
    }
}

public enum ToolExecutionResult: Sendable, Equatable {
    case success(ToolExecutionOutput)
    case denied(code: SafeErrorCode, reason: String)

    public var isSuccess: Bool {
        if case .success = self { return true }
        return false
    }

    public var output: ToolExecutionOutput? {
        if case .success(let out) = self { return out }
        return nil
    }

    public var deniedCode: SafeErrorCode? {
        if case .denied(let code, _) = self { return code }
        return nil
    }

    public var deniedReason: String? {
        if case .denied(_, let reason) = self { return reason }
        return nil
    }
}

/// Bounded read-only local tool dispatcher enforcing static allowlist (`search_memory`,
/// `analyze_csv_dataset`, `read_note_excerpt`), `OperationContext` epoch/profile/deadline freshness,
/// and `RetrievalScope` (`LOCAL_READ` vs `CLOUD_ELIGIBLE`) isolation.
public final class BoundedToolRegistry: @unchecked Sendable {
    public static let maxQueryChars = 512
    public static let maxSearchLimit = 20
    public static let defaultSearchLimit = 8
    public static let defaultExcerptChars = 1_200
    public static let maxExcerptChars = 4_096

    public let retrieval: ScopedRetrieval
    public let database: VaultLensDatabase
    public let blobStore: AttachmentBlobStore?
    public let analyticsEngine: DeterministicAnalyticsEngine
    public let epochStore: PolicyEpochStore
    private let nowElapsedMsProvider: @Sendable () -> Int64

    public init(
        retrieval: ScopedRetrieval,
        database: VaultLensDatabase,
        blobStore: AttachmentBlobStore? = nil,
        analyticsEngine: DeterministicAnalyticsEngine = DeterministicAnalyticsEngine(),
        epochStore: PolicyEpochStore,
        nowElapsedMsProvider: @escaping @Sendable () -> Int64 = {
            Int64(ProcessInfo.processInfo.systemUptime * 1_000.0)
        }
    ) {
        self.retrieval = retrieval
        self.database = database
        self.blobStore = blobStore
        self.analyticsEngine = analyticsEngine
        self.epochStore = epochStore
        self.nowElapsedMsProvider = nowElapsedMsProvider
    }

    public convenience init(
        database: VaultLensDatabase,
        retrieval: ScopedRetrieval,
        epochStore: PolicyEpochStore,
        blobStore: AttachmentBlobStore? = nil,
        analyticsEngine: DeterministicAnalyticsEngine = DeterministicAnalyticsEngine()
    ) {
        self.init(
            retrieval: retrieval,
            database: database,
            blobStore: blobStore,
            analyticsEngine: analyticsEngine,
            epochStore: epochStore
        )
    }

    // MARK: - Tool Dispatch

    public func dispatch(
        request: ToolCallRequest,
        context: OperationContext,
        scope: RetrievalScope,
        includeVault: Bool = false,
        evidenceTable: EvidenceTable? = nil
    ) -> ToolExecutionResult {
        dispatch(
            toolName: request.name,
            arguments: request.arguments,
            context: context,
            scope: scope,
            includeVault: includeVault,
            evidenceTable: evidenceTable
        )
    }

    public func dispatch(
        toolName: String,
        arguments: [String: String],
        context: OperationContext,
        scope: RetrievalScope,
        includeVault: Bool = false,
        evidenceTable: EvidenceTable? = nil
    ) -> ToolExecutionResult {
        // 1. Pre-flight OperationContext epoch, profile, cancellation, and deadline verification
        let preState = epochStore.snapshot()
        let nowMs = nowElapsedMsProvider()
        guard context.isCurrent(
            activeEpoch: preState.epoch,
            activeProfileId: preState.profileId,
            nowElapsedMs: nowMs,
            cancelled: Task.isCancelled
        ) else {
            return .denied(
                code: .staleOperation,
                reason: "OperationContext is stale, expired, or cancelled before tool dispatch."
            )
        }

        if let evidenceTable {
            guard evidenceTable.policyEpoch == preState.epoch,
                  evidenceTable.profileId.caseInsensitiveCompare(context.profileId) == .orderedSame else {
                return .denied(
                    code: .policyDenied,
                    reason: "EvidenceTable scope or policyEpoch does not match active OperationContext."
                )
            }
        }

        guard let authorizedTool = BoundedToolName(rawValue: toolName.trimmingCharacters(in: .whitespacesAndNewlines)) else {
            return .denied(
                code: .invalidInput,
                reason: "Tool '\(toolName)' is not in the authorized read-only allowlist."
            )
        }

        let candidateResult: ToolExecutionResult
        switch authorizedTool {
        case .searchMemory:
            candidateResult = executeSearchMemory(
                arguments: arguments,
                context: context,
                scope: scope,
                includeVault: includeVault && scope == .localRead,
                evidenceTable: evidenceTable
            )

        case .analyzeCsvDataset:
            candidateResult = executeAnalyzeCsvDataset(
                arguments: arguments,
                context: context,
                scope: scope,
                activeEpoch: preState.epoch,
                evidenceTable: evidenceTable
            )

        case .readNoteExcerpt:
            candidateResult = executeReadNoteExcerpt(
                arguments: arguments,
                context: context,
                scope: scope,
                includeVault: includeVault && scope == .localRead,
                activeEpoch: preState.epoch,
                evidenceTable: evidenceTable
            )
        }

        // 2. Post-flight epoch re-check to ensure posture did not tighten mid-dispatch
        let postState = epochStore.snapshot()
        let postNowMs = nowElapsedMsProvider()
        guard context.isCurrent(
            activeEpoch: postState.epoch,
            activeProfileId: postState.profileId,
            nowElapsedMs: postNowMs,
            cancelled: Task.isCancelled
        ) else {
            return .denied(
                code: .staleOperation,
                reason: "Policy epoch or deadline changed during tool execution."
            )
        }

        return candidateResult
    }

    // MARK: - Individual Read-Only Tool Implementations

    private func executeSearchMemory(
        arguments: [String: String],
        context: OperationContext,
        scope: RetrievalScope,
        includeVault: Bool,
        evidenceTable: EvidenceTable?
    ) -> ToolExecutionResult {
        guard let rawQuery = arguments["query"]?.trimmingCharacters(in: .whitespacesAndNewlines),
              !rawQuery.isEmpty else {
            return .denied(code: .invalidInput, reason: "search_memory requires a non-empty 'query' argument.")
        }

        let boundedQuery = String(rawQuery.prefix(Self.maxQueryChars))
        let requestedLimit = arguments["limit"].flatMap(Int.init) ?? Self.defaultSearchLimit
        let limit = max(1, min(requestedLimit, Self.maxSearchLimit))

        let snippets: [RetrievedEvidenceSnippet]
        do {
            snippets = try retrieval.search(
                query: boundedQuery,
                profileId: context.profileId,
                scope: scope,
                includeVault: includeVault,
                limit: limit
            )
        } catch let storageErr as VaultStorageError {
            return .denied(code: storageErr.safeErrorCode, reason: storageErr.localizedDescription)
        } catch {
            return .denied(code: .internalError, reason: "Local search failed.")
        }

        var handleLabels: [String] = []
        var summaryLines: [String] = []
        handleLabels.reserveCapacity(snippets.count)
        summaryLines.reserveCapacity(snippets.count)

        for (idx, snippet) in snippets.enumerated() {
            let handle = evidenceTable?.register(snippet) ?? "ev_\(idx)_\(snippet.revision)"
            handleLabels.append("\(handle):\(snippet.title)")
            let cleanSnippet = SafeContentPolicy.stripHtmlAndScripts(snippet.snippet)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            summaryLines.append("[\(handle)] \(snippet.title) (\(snippet.kind.rawValue)): \(cleanSnippet)")
        }

        let payload: [String: String] = [
            "count": "\(snippets.count)",
            "handles": handleLabels.joined(separator: "|"),
            "summary": summaryLines.joined(separator: "\n"),
        ]

        return .success(ToolExecutionOutput(
            toolName: BoundedToolName.searchMemory.rawValue,
            payload: payload,
            evidenceSnippets: snippets
        ))
    }

    private func executeAnalyzeCsvDataset(
        arguments: [String: String],
        context: OperationContext,
        scope: RetrievalScope,
        activeEpoch: Int64,
        evidenceTable: EvidenceTable?
    ) -> ToolExecutionResult {
        let resolvedRecord: NormalRecordEntity
        let handleSeed: String

        if let handleArg = arguments["handle"]?.trimmingCharacters(in: .whitespacesAndNewlines), !handleArg.isEmpty {
            guard let evidenceTable,
                  let resolvedHandle = evidenceTable.resolve(
                      handle: handleArg,
                      expectedProfileId: context.profileId,
                      expectedEpoch: activeEpoch
                  ) else {
                return .denied(code: .policyDenied, reason: "Unknown or stale evidence handle '\(handleArg)'.")
            }

            if resolvedHandle.snippet.storageTier == .vault {
                return .denied(
                    code: .policyDenied,
                    reason: "Vault datasets must be analyzed directly through an unlocked Vault session."
                )
            }

            guard let row = try? database.getNormalRecord(id: resolvedHandle.recordId, profileId: context.profileId),
                  row.state == .active,
                  row.revision == resolvedHandle.revision,
                  row.kind != .secret else {
                return .denied(code: .policyDenied, reason: "Referenced dataset record is missing, modified, or restricted.")
            }
            resolvedRecord = row
            handleSeed = resolvedHandle.handle
        } else if let recordIdArg = arguments["recordId"]?.trimmingCharacters(in: .whitespacesAndNewlines), !recordIdArg.isEmpty {
            guard let canonicalId = try? requireCanonicalUuid(recordIdArg, fieldName: "recordId"),
                  let row = try? database.getNormalRecord(id: canonicalId, profileId: context.profileId),
                  row.state == .active,
                  row.kind != .secret else {
                return .denied(code: .policyDenied, reason: "Dataset record not found or restricted in active profile.")
            }
            resolvedRecord = row
            handleSeed = String(canonicalId.replacingOccurrences(of: "-", with: "").prefix(12))
        } else {
            return .denied(
                code: .invalidInput,
                reason: "analyze_csv_dataset requires either a 'handle' or 'recordId' argument."
            )
        }

        if scope == .cloudEligible && resolvedRecord.egressPolicy != .approvedCloud {
            return .denied(
                code: .policyDenied,
                reason: "Dataset record does not permit APPROVED_CLOUD egress."
            )
        }

        let dataset: ParsedCsvDataset
        do {
            if let blobHash = resolvedRecord.attachmentBlobHash,
               let blobStore,
               blobStore.hasBlob(hash: blobHash) {
                let rawBytes = try blobStore.readBlob(hash: blobHash)
                let isTsv = resolvedRecord.attachmentMimeType == "text/tab-separated-values"
                dataset = try CsvDatasetParser.parse(data: rawBytes, delimiter: isTsv ? "\t" : nil)
            } else {
                dataset = try CsvDatasetParser.parse(resolvedRecord.markdownBody)
            }
        } catch let toolErr as VaultToolsError {
            return .denied(code: toolErr.safeErrorCode, reason: toolErr.localizedDescription)
        } catch let storageErr as VaultStorageError {
            return .denied(code: storageErr.safeErrorCode, reason: storageErr.localizedDescription)
        } catch {
            return .denied(code: .invalidInput, reason: "Record content could not be parsed as a CSV dataset.")
        }

        let metricCol = arguments["metricColumn"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        let groupCol = arguments["groupByColumn"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        let resultHandleId = "res_\(handleSeed)_r\(resolvedRecord.revision)"

        do {
            let summary = try analyticsEngine.analyze(
                dataset: dataset,
                title: resolvedRecord.title,
                handleId: resultHandleId,
                preferredMetricColumn: (metricCol?.isEmpty == false) ? metricCol : nil,
                preferredGroupByColumn: (groupCol?.isEmpty == false) ? groupCol : nil
            )
            evidenceTable?.registerAnalyticsResult(summary)

            var payload = summary.metrics
            payload["handleId"] = summary.handleId
            payload["title"] = summary.title
            payload["markdownSummary"] = summary.markdownSummary

            return .success(ToolExecutionOutput(
                toolName: BoundedToolName.analyzeCsvDataset.rawValue,
                payload: payload,
                analyticsSummary: summary,
                richBlocks: summary.richBlocks
            ))
        } catch let toolErr as VaultToolsError {
            return .denied(code: toolErr.safeErrorCode, reason: toolErr.localizedDescription)
        } catch {
            return .denied(code: .invalidInput, reason: "Dataset analysis failed.")
        }
    }

    private func executeReadNoteExcerpt(
        arguments: [String: String],
        context: OperationContext,
        scope: RetrievalScope,
        includeVault: Bool,
        activeEpoch: Int64,
        evidenceTable: EvidenceTable?
    ) -> ToolExecutionResult {
        let requestedMax = arguments["maxChars"].flatMap(Int.init) ?? Self.defaultExcerptChars
        let maxChars = max(64, min(requestedMax, Self.maxExcerptChars))
        let startOffset = max(0, arguments["offset"].flatMap(Int.init) ?? 0)

        if let handleArg = arguments["handle"]?.trimmingCharacters(in: .whitespacesAndNewlines), !handleArg.isEmpty {
            guard let evidenceTable,
                  let resolved = evidenceTable.resolve(
                      handle: handleArg,
                      expectedProfileId: context.profileId,
                      expectedEpoch: activeEpoch
                  ) else {
                return .denied(code: .policyDenied, reason: "Unknown or stale evidence handle '\(handleArg)'.")
            }

            if resolved.snippet.storageTier == .vault {
                guard scope == .localRead && includeVault else {
                    return .denied(code: .policyDenied, reason: "Vault excerpts are prohibited outside local unlocked Vault scope.")
                }
                let sliced = Self.sliceExcerpt(resolved.snippet.snippet, offset: startOffset, maxChars: maxChars)
                return .success(ToolExecutionOutput(
                    toolName: BoundedToolName.readNoteExcerpt.rawValue,
                    payload: [
                        "handle": resolved.handle,
                        "title": resolved.snippet.title,
                        "kind": resolved.snippet.kind.rawValue,
                        "revision": "\(resolved.revision)",
                        "excerpt": sliced.text,
                        "truncated": sliced.truncated ? "true" : "false",
                    ],
                    evidenceSnippets: [resolved.snippet]
                ))
            }

            guard let record = try? database.getNormalRecord(id: resolved.recordId, profileId: context.profileId),
                  record.state == .active,
                  record.revision == resolved.revision,
                  record.kind != .secret else {
                return .denied(code: .policyDenied, reason: "Referenced note is missing, modified, or restricted.")
            }
            if scope == .cloudEligible && record.egressPolicy != .approvedCloud {
                return .denied(code: .policyDenied, reason: "Referenced note does not allow APPROVED_CLOUD egress.")
            }

            let sliced = Self.sliceExcerpt(record.markdownBody, offset: startOffset, maxChars: maxChars)
            return .success(ToolExecutionOutput(
                toolName: BoundedToolName.readNoteExcerpt.rawValue,
                payload: [
                    "handle": resolved.handle,
                    "title": record.title,
                    "kind": record.kind.rawValue,
                    "revision": "\(record.revision)",
                    "excerpt": sliced.text,
                    "truncated": sliced.truncated ? "true" : "false",
                ],
                evidenceSnippets: [resolved.snippet]
            ))
        }

        if let recordIdArg = arguments["recordId"]?.trimmingCharacters(in: .whitespacesAndNewlines), !recordIdArg.isEmpty {
            guard let canonicalId = try? requireCanonicalUuid(recordIdArg, fieldName: "recordId"),
                  let record = try? database.getNormalRecord(id: canonicalId, profileId: context.profileId),
                  record.state == .active,
                  record.kind != .secret else {
                return .denied(code: .policyDenied, reason: "Note record not found or restricted in active profile.")
            }
            if scope == .cloudEligible && record.egressPolicy != .approvedCloud {
                return .denied(code: .policyDenied, reason: "Note record does not allow APPROVED_CLOUD egress.")
            }

            let sliced = Self.sliceExcerpt(record.markdownBody, offset: startOffset, maxChars: maxChars)
            let snippet = RetrievedEvidenceSnippet(
                recordId: record.id,
                title: record.title,
                kind: record.kind,
                snippet: sliced.text,
                score: 1.0,
                egressPolicy: record.egressPolicy,
                contentHash: record.contentHash,
                attachmentBlobHash: record.attachmentBlobHash,
                attachmentMimeType: record.attachmentMimeType,
                storageTier: .normal,
                revision: record.revision,
                policyVersion: record.policyVersion
            )
            let handle = evidenceTable?.register(snippet) ?? "ev_direct_\(record.revision)"

            return .success(ToolExecutionOutput(
                toolName: BoundedToolName.readNoteExcerpt.rawValue,
                payload: [
                    "handle": handle,
                    "title": record.title,
                    "kind": record.kind.rawValue,
                    "revision": "\(record.revision)",
                    "excerpt": sliced.text,
                    "truncated": sliced.truncated ? "true" : "false",
                ],
                evidenceSnippets: [snippet]
            ))
        }

        return .denied(
            code: .invalidInput,
            reason: "read_note_excerpt requires either a 'handle' or 'recordId' argument."
        )
    }

    private static func sliceExcerpt(
        _ rawBody: String,
        offset: Int,
        maxChars: Int
    ) -> (text: String, truncated: Bool) {
        let sanitized = SafeContentPolicy.stripHtmlAndScripts(rawBody)
        guard !sanitized.isEmpty, offset < sanitized.count else {
            return ("", false)
        }
        let startIdx = sanitized.index(sanitized.startIndex, offsetBy: offset)
        let remaining = sanitized.distance(from: startIdx, to: sanitized.endIndex)
        if remaining <= maxChars {
            return (String(sanitized[startIdx...]), false)
        }
        let endIdx = sanitized.index(startIdx, offsetBy: maxChars)
        return (String(sanitized[startIdx..<endIdx]), true)
    }
}
