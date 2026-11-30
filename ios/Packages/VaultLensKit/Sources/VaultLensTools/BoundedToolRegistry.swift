import Foundation
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage

public enum BoundedToolName: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case searchMemory = "search_memory"
    case analyzeCsvDataset = "analyze_csv_dataset"
    case readNoteExcerpt = "read_note_excerpt"
    case listRelated = "list_related"
    case queryRecords = "query_records"
    case calculate = "calculate"
    case proposeSave = "propose_save"
    case proposeUpdate = "propose_update"
    case proposeDelete = "propose_delete"

    public var isProposalTool: Bool {
        switch self {
        case .proposeSave, .proposeUpdate, .proposeDelete:
            return true
        case .searchMemory, .analyzeCsvDataset, .readNoteExcerpt, .listRelated, .queryRecords, .calculate:
            return false
        }
    }
}

public struct AiWorkspaceProposal: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let profileId: String
    public let action: String
    public let targetRecordId: String?
    public let title: String
    public let markdownBody: String
    public let createdAtMs: Int64

    public init(
        id: String = UUID().uuidString.lowercased(),
        profileId: String,
        action: String,
        targetRecordId: String? = nil,
        title: String,
        markdownBody: String = "",
        createdAtMs: Int64 = Int64(Date().timeIntervalSince1970 * 1_000.0)
    ) {
        self.id = id
        self.profileId = profileId
        self.action = action
        self.targetRecordId = targetRecordId
        self.title = title
        self.markdownBody = markdownBody
        self.createdAtMs = createdAtMs
    }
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

/// Bounded non-destructive local tool dispatcher enforcing static allowlist (`BoundedToolName`),
/// `OperationContext` epoch/profile/deadline freshness, `RetrievalScope` (`LOCAL_READ` vs `CLOUD_ELIGIBLE`)
/// isolation, and user-reviewable `AiWorkspaceProposal` staging.
public final class BoundedToolRegistry: @unchecked Sendable {
    public static let maxQueryChars = 512
    public static let maxSearchLimit = 20
    public static let defaultSearchLimit = 8
    public static let maxQueryRecordsLimit = 25
    public static let defaultQueryRecordsLimit = 10
    public static let maxRelatedRecordsLimit = 25
    public static let defaultRelatedRecordsLimit = 10
    public static let defaultExcerptChars = 1_200
    public static let maxExcerptChars = 4_096
    public static let maxProposalTitleChars = 256
    public static let maxProposalBodyChars = 32_768
    public static let maxProposalsPerProfile = 64
    public static let maxCalculateValues = 1_000

    private static let leadingCurrencyCodeRegex = try! NSRegularExpression(
        pattern: #"^([A-Z]{3})\s+(.+)$"#,
        options: []
    )
    private static let trailingCurrencyCodeRegex = try! NSRegularExpression(
        pattern: #"^(.+?)\s+([A-Z]{3})$"#,
        options: []
    )
    private static let threeLetterCurrencyRegex = try! NSRegularExpression(
        pattern: #"^[A-Z]{3}$"#,
        options: []
    )
    private static let inlineUuidRegex = try! NSRegularExpression(
        pattern: #"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"#,
        options: []
    )
    private static let currencySymbolsMap: [String: String] = [
        "$": "USD",
        "US$": "USD",
        "€": "EUR",
        "£": "GBP",
        "₹": "INR",
        "¥": "JPY",
        "CA$": "CAD",
        "C$": "CAD",
        "AU$": "AUD",
        "A$": "AUD",
        "NZ$": "NZD",
        "HK$": "HKD",
        "S$": "SGD",
    ]
    private static let lineageTagPrefixes: [String] = [
        "lineage:", "ref:", "source:", "derived_from:", "parent:", "related:",
    ]

    public let retrieval: ScopedRetrieval
    public let database: VaultLensDatabase
    public let blobStore: AttachmentBlobStore?
    public let analyticsEngine: DeterministicAnalyticsEngine
    public let epochStore: PolicyEpochStore
    private let nowElapsedMsProvider: @Sendable () -> Int64
    private let nowWallClockMsProvider: @Sendable () -> Int64

    private let proposalsLock = NSLock()
    private var proposals: [AiWorkspaceProposal] = []

    public init(
        retrieval: ScopedRetrieval,
        database: VaultLensDatabase,
        blobStore: AttachmentBlobStore? = nil,
        analyticsEngine: DeterministicAnalyticsEngine = DeterministicAnalyticsEngine(),
        epochStore: PolicyEpochStore,
        nowElapsedMsProvider: @escaping @Sendable () -> Int64 = {
            Int64(ProcessInfo.processInfo.systemUptime * 1_000.0)
        },
        nowWallClockMsProvider: @escaping @Sendable () -> Int64 = {
            Int64(Date().timeIntervalSince1970 * 1_000.0)
        }
    ) {
        self.retrieval = retrieval
        self.database = database
        self.blobStore = blobStore
        self.analyticsEngine = analyticsEngine
        self.epochStore = epochStore
        self.nowElapsedMsProvider = nowElapsedMsProvider
        self.nowWallClockMsProvider = nowWallClockMsProvider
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

    // MARK: - Pending Workspace Proposals (Non-Destructive In-Memory Store)

    public func pendingProposals(profileId: String? = nil) -> [AiWorkspaceProposal] {
        proposalsLock.lock()
        defer { proposalsLock.unlock() }

        guard let trimmedProfile = profileId?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmedProfile.isEmpty else {
            return proposals
        }
        return proposals.filter {
            $0.profileId.caseInsensitiveCompare(trimmedProfile) == .orderedSame
        }
    }

    public func removeProposal(id: String) {
        let trimmedId = id.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedId.isEmpty else { return }

        proposalsLock.lock()
        defer { proposalsLock.unlock() }
        proposals.removeAll {
            $0.id.caseInsensitiveCompare(trimmedId) == .orderedSame
        }
    }

    public func clearProposals(profileId: String? = nil) {
        proposalsLock.lock()
        defer { proposalsLock.unlock() }

        guard let trimmedProfile = profileId?.trimmingCharacters(in: .whitespacesAndNewlines),
              !trimmedProfile.isEmpty else {
            proposals.removeAll()
            return
        }
        proposals.removeAll {
            $0.profileId.caseInsensitiveCompare(trimmedProfile) == .orderedSame
        }
    }

    private func storeProposal(_ proposal: AiWorkspaceProposal) {
        proposalsLock.lock()
        defer { proposalsLock.unlock() }

        proposals.removeAll {
            $0.id.caseInsensitiveCompare(proposal.id) == .orderedSame
        }
        proposals.append(proposal)

        var profileIndices: [Int] = []
        for (idx, existing) in proposals.enumerated()
        where existing.profileId.caseInsensitiveCompare(proposal.profileId) == .orderedSame {
            profileIndices.append(idx)
        }

        if profileIndices.count > Self.maxProposalsPerProfile {
            let overflow = profileIndices.count - Self.maxProposalsPerProfile
            for idx in profileIndices.prefix(overflow).reversed() {
                proposals.remove(at: idx)
            }
        }
    }

    // MARK: - Tool Dispatch

    public func dispatch(
        request: ToolCallRequest,
        context: OperationContext,
        scope: RetrievalScope,
        includeVault: Bool = false,
        includeProtectedSecrets: Bool = false,
        evidenceTable: EvidenceTable? = nil
    ) -> ToolExecutionResult {
        dispatch(
            toolName: request.name,
            arguments: request.arguments,
            context: context,
            scope: scope,
            includeVault: includeVault,
            includeProtectedSecrets: includeProtectedSecrets,
            evidenceTable: evidenceTable
        )
    }

    public func dispatch(
        toolName: String,
        arguments: [String: String],
        context: OperationContext,
        scope: RetrievalScope,
        includeVault: Bool = false,
        includeProtectedSecrets: Bool = false,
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
                reason: "Tool '\(toolName)' is not in the authorized bounded tool allowlist."
            )
        }

        let effectiveIncludeVault = includeVault && scope == .localRead
        let effectiveIncludeSecrets = includeProtectedSecrets && effectiveIncludeVault
        var stagedProposalId: String?

        let candidateResult: ToolExecutionResult
        switch authorizedTool {
        case .searchMemory:
            candidateResult = executeSearchMemory(
                arguments: arguments,
                context: context,
                scope: scope,
                includeVault: effectiveIncludeVault,
                includeProtectedSecrets: effectiveIncludeSecrets,
                evidenceTable: evidenceTable
            )

        case .analyzeCsvDataset:
            candidateResult = executeAnalyzeCsvDataset(
                arguments: arguments,
                context: context,
                scope: scope,
                includeProtectedSecrets: effectiveIncludeSecrets,
                activeEpoch: preState.epoch,
                evidenceTable: evidenceTable
            )

        case .readNoteExcerpt:
            candidateResult = executeReadNoteExcerpt(
                arguments: arguments,
                context: context,
                scope: scope,
                includeVault: effectiveIncludeVault,
                includeProtectedSecrets: effectiveIncludeSecrets,
                activeEpoch: preState.epoch,
                evidenceTable: evidenceTable
            )

        case .listRelated:
            candidateResult = executeListRelated(
                arguments: arguments,
                context: context,
                scope: scope,
                includeVault: effectiveIncludeVault,
                includeProtectedSecrets: effectiveIncludeSecrets,
                activeEpoch: preState.epoch,
                evidenceTable: evidenceTable
            )

        case .queryRecords:
            candidateResult = executeQueryRecords(
                arguments: arguments,
                context: context,
                scope: scope,
                includeVault: effectiveIncludeVault,
                includeProtectedSecrets: effectiveIncludeSecrets,
                evidenceTable: evidenceTable
            )

        case .calculate:
            candidateResult = executeCalculate(arguments: arguments)

        case .proposeSave, .proposeUpdate, .proposeDelete:
            let proposalOutcome = executeProposalTool(
                tool: authorizedTool,
                arguments: arguments,
                context: context,
                scope: scope,
                includeVault: effectiveIncludeVault,
                includeProtectedSecrets: effectiveIncludeSecrets,
                activeEpoch: preState.epoch,
                evidenceTable: evidenceTable
            )
            candidateResult = proposalOutcome.result
            stagedProposalId = proposalOutcome.createdProposalId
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
            if let stagedProposalId {
                removeProposal(id: stagedProposalId)
            }
            return .denied(
                code: .staleOperation,
                reason: "Policy epoch or deadline changed during tool execution."
            )
        }

        return candidateResult
    }

    // MARK: - Individual Read-Only & Proposal Tool Implementations

    private func executeSearchMemory(
        arguments: [String: String],
        context: OperationContext,
        scope: RetrievalScope,
        includeVault: Bool,
        includeProtectedSecrets: Bool,
        evidenceTable: EvidenceTable?
    ) -> ToolExecutionResult {
        _ = includeProtectedSecrets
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
        includeProtectedSecrets: Bool,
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
                  (row.kind != .secret || includeProtectedSecrets) else {
                return .denied(code: .policyDenied, reason: "Referenced dataset record is missing, modified, or restricted.")
            }
            resolvedRecord = row
            handleSeed = resolvedHandle.handle
        } else if let recordIdArg = arguments["recordId"]?.trimmingCharacters(in: .whitespacesAndNewlines), !recordIdArg.isEmpty {
            guard let canonicalId = try? requireCanonicalUuid(recordIdArg, fieldName: "recordId"),
                  let row = try? database.getNormalRecord(id: canonicalId, profileId: context.profileId),
                  row.state == .active,
                  (row.kind != .secret || includeProtectedSecrets) else {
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
        includeProtectedSecrets: Bool,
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
                if resolved.snippet.kind == .secret && !includeProtectedSecrets {
                    return .denied(code: .policyDenied, reason: "Secret excerpts require explicit protected secret access.")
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
                  (record.kind != .secret || includeProtectedSecrets) else {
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
                  (record.kind != .secret || includeProtectedSecrets) else {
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

    // MARK: - query_records

    private func executeQueryRecords(
        arguments: [String: String],
        context: OperationContext,
        scope: RetrievalScope,
        includeVault: Bool,
        includeProtectedSecrets: Bool,
        evidenceTable: EvidenceTable?
    ) -> ToolExecutionResult {
        _ = includeVault
        var requestedKind: RecordKind?
        if let rawKind = arguments["kind"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawKind.isEmpty {
            let lowerKind = rawKind.lowercased()
            if lowerKind != "all" && lowerKind != "*" {
                guard let parsedKind = RecordKind(rawValue: lowerKind) else {
                    return .denied(
                        code: .invalidInput,
                        reason: "Unsupported record kind '\(rawKind)' in query_records."
                    )
                }
                if parsedKind == .secret && !(scope == .localRead && includeProtectedSecrets) {
                    return .denied(
                        code: .policyDenied,
                        reason: "Secret records cannot be listed in the current tool scope."
                    )
                }
                requestedKind = parsedKind
            }
        }

        let optionalTagFilter = arguments["tag"]?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "#"))
            .lowercased()

        let requestedLimit = arguments["limit"].flatMap(Int.init) ?? Self.defaultQueryRecordsLimit
        let limit = max(1, min(requestedLimit, Self.maxQueryRecordsLimit))

        let rawRecords: [NormalRecordEntity]
        do {
            switch scope {
            case .cloudEligible:
                rawRecords = try database.listCloudEligibleNormalRecords(profileId: context.profileId)
            case .localRead:
                rawRecords = try database.listNormalRecords(profileId: context.profileId)
            }
        } catch let storageErr as VaultStorageError {
            return .denied(code: storageErr.safeErrorCode, reason: storageErr.localizedDescription)
        } catch {
            return .denied(code: .internalError, reason: "Failed to query workspace records.")
        }

        var matchedRecords: [NormalRecordEntity] = []
        matchedRecords.reserveCapacity(min(limit, rawRecords.count))

        for record in rawRecords {
            guard record.profileId.caseInsensitiveCompare(context.profileId) == .orderedSame,
                  record.state == .active,
                  record.storageTier == .normal else {
                continue
            }
            if scope == .cloudEligible && record.egressPolicy != .approvedCloud {
                continue
            }
            if record.kind == .secret && !(scope == .localRead && includeProtectedSecrets) {
                continue
            }
            if let requestedKind, record.kind != requestedKind {
                continue
            }
            if let tagFilter = optionalTagFilter, !tagFilter.isEmpty {
                let normalizedTags = Self.normalizeTagSet(record.tags)
                if !normalizedTags.contains(tagFilter) {
                    continue
                }
            }

            matchedRecords.append(record)
            if matchedRecords.count >= limit {
                break
            }
        }

        var snippets: [RetrievedEvidenceSnippet] = []
        var handleLabels: [String] = []
        var summaryLines: [String] = []
        snippets.reserveCapacity(matchedRecords.count)
        handleLabels.reserveCapacity(matchedRecords.count)
        summaryLines.reserveCapacity(matchedRecords.count)

        for (idx, record) in matchedRecords.enumerated() {
            let preview = Self.makePreviewSnippet(body: record.markdownBody, fallbackTitle: record.title)
            let snippet = RetrievedEvidenceSnippet(
                recordId: record.id,
                title: record.title,
                kind: record.kind,
                snippet: preview,
                score: 1.0,
                egressPolicy: record.egressPolicy,
                contentHash: record.contentHash,
                attachmentBlobHash: record.attachmentBlobHash,
                attachmentMimeType: record.attachmentMimeType,
                storageTier: .normal,
                revision: record.revision,
                policyVersion: record.policyVersion
            )
            let handle = evidenceTable?.register(snippet) ?? "ev_q\(idx)_\(record.revision)"
            snippets.append(snippet)
            handleLabels.append("\(handle):\(record.title)")
            let cleanPreview = SafeContentPolicy.stripHtmlAndScripts(preview)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            summaryLines.append("[\(handle)] \(record.title) (\(record.kind.rawValue)): \(cleanPreview)")
        }

        var payload: [String: String] = [
            "count": "\(snippets.count)",
            "handles": handleLabels.joined(separator: "|"),
            "recordIds": matchedRecords.map(\.id).joined(separator: ","),
            "summary": summaryLines.joined(separator: "\n"),
        ]
        if let requestedKind {
            payload["kind"] = requestedKind.rawValue
        }

        return .success(ToolExecutionOutput(
            toolName: BoundedToolName.queryRecords.rawValue,
            payload: payload,
            evidenceSnippets: snippets
        ))
    }

    // MARK: - list_related

    private struct RelatedCandidate {
        let snippet: RetrievedEvidenceSnippet
        let updatedAt: String
        let reasons: [String]
    }

    private func executeListRelated(
        arguments: [String: String],
        context: OperationContext,
        scope: RetrievalScope,
        includeVault: Bool,
        includeProtectedSecrets: Bool,
        activeEpoch: Int64,
        evidenceTable: EvidenceTable?
    ) -> ToolExecutionResult {
        let requestedLimit = arguments["limit"].flatMap(Int.init) ?? Self.defaultRelatedRecordsLimit
        let limit = max(1, min(requestedLimit, Self.maxRelatedRecordsLimit))

        let anchorId: String
        let anchorTitle: String
        let anchorBody: String
        let anchorTags: [String]
        let anchorBlobHash: String?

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
                    return .denied(code: .policyDenied, reason: "Vault records cannot be inspected outside local unlocked Vault scope.")
                }
                if resolved.snippet.kind == .secret && !includeProtectedSecrets {
                    return .denied(code: .policyDenied, reason: "Secret records require explicit protected secret access.")
                }
                let vaultItem = retrieval.vaultRamIndex
                    .allItems(profileId: context.profileId, limit: 100)
                    .first { $0.id.caseInsensitiveCompare(resolved.recordId) == .orderedSame }
                anchorId = resolved.recordId
                anchorTitle = vaultItem?.title ?? resolved.snippet.title
                anchorBody = vaultItem?.secretOrBody ?? resolved.snippet.snippet
                anchorTags = vaultItem?.tags ?? []
                anchorBlobHash = resolved.snippet.attachmentBlobHash
            } else {
                guard let record = try? database.getNormalRecord(id: resolved.recordId, profileId: context.profileId),
                      record.state == .active,
                      record.revision == resolved.revision,
                      (record.kind != .secret || includeProtectedSecrets) else {
                    return .denied(code: .policyDenied, reason: "Referenced record is missing, modified, or restricted.")
                }
                if scope == .cloudEligible && record.egressPolicy != .approvedCloud {
                    return .denied(code: .policyDenied, reason: "Referenced record does not allow APPROVED_CLOUD egress.")
                }
                anchorId = record.id
                anchorTitle = record.title
                anchorBody = record.markdownBody
                anchorTags = record.tags
                anchorBlobHash = record.attachmentBlobHash
            }
        } else if let recordIdArg = arguments["recordId"]?.trimmingCharacters(in: .whitespacesAndNewlines), !recordIdArg.isEmpty {
            let lookupId = (try? requireCanonicalUuid(recordIdArg, fieldName: "recordId")) ?? recordIdArg
            if let record = try? database.getNormalRecord(id: lookupId, profileId: context.profileId),
               record.state == .active,
               (record.kind != .secret || includeProtectedSecrets) {
                if scope == .cloudEligible && record.egressPolicy != .approvedCloud {
                    return .denied(code: .policyDenied, reason: "Anchor record does not allow APPROVED_CLOUD egress.")
                }
                anchorId = record.id
                anchorTitle = record.title
                anchorBody = record.markdownBody
                anchorTags = record.tags
                anchorBlobHash = record.attachmentBlobHash
            } else if scope == .localRead && includeVault,
                      let vaultItem = retrieval.vaultRamIndex
                          .allItems(profileId: context.profileId, limit: 100)
                          .first(where: { $0.id.caseInsensitiveCompare(lookupId) == .orderedSame }),
                      (vaultItem.kind != .secret || includeProtectedSecrets) {
                anchorId = vaultItem.id
                anchorTitle = vaultItem.title
                anchorBody = vaultItem.secretOrBody
                anchorTags = vaultItem.tags
                anchorBlobHash = nil
            } else {
                return .denied(code: .policyDenied, reason: "Anchor record not found or restricted in active profile.")
            }
        } else {
            return .denied(
                code: .invalidInput,
                reason: "list_related requires either a 'handle' or 'recordId' argument."
            )
        }

        let anchorNormalizedTags = Self.normalizeTagSet(anchorTags)
        let anchorLineageRefs = Self.extractLineageReferences(tags: anchorTags, body: anchorBody)
        let anchorIdLower = anchorId.lowercased()
        let anchorWikiLinkLower = anchorTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? nil
            : "[[\(anchorTitle.trimmingCharacters(in: .whitespacesAndNewlines).lowercased())]]"

        let normalCandidates: [NormalRecordEntity]
        do {
            switch scope {
            case .cloudEligible:
                normalCandidates = try database.listCloudEligibleNormalRecords(profileId: context.profileId)
            case .localRead:
                normalCandidates = try database.listNormalRecords(profileId: context.profileId)
            }
        } catch let storageErr as VaultStorageError {
            return .denied(code: storageErr.safeErrorCode, reason: storageErr.localizedDescription)
        } catch {
            return .denied(code: .internalError, reason: "Failed to scan related workspace records.")
        }

        var related: [RelatedCandidate] = []
        var seenIds: Set<String> = [anchorIdLower]

        for candidate in normalCandidates {
            let candidateIdLower = candidate.id.lowercased()
            guard !seenIds.contains(candidateIdLower),
                  candidate.profileId.caseInsensitiveCompare(context.profileId) == .orderedSame,
                  candidate.state == .active,
                  candidate.storageTier == .normal,
                  (candidate.kind != .secret || (scope == .localRead && includeProtectedSecrets)) else {
                continue
            }
            if scope == .cloudEligible && candidate.egressPolicy != .approvedCloud {
                continue
            }

            let eval = Self.evaluateRelationship(
                anchorIdLower: anchorIdLower,
                anchorWikiLinkLower: anchorWikiLinkLower,
                anchorTags: anchorNormalizedTags,
                anchorLineageRefs: anchorLineageRefs,
                anchorBodyLower: anchorBody.lowercased(),
                anchorBlobHash: anchorBlobHash,
                candidateId: candidate.id,
                candidateTitle: candidate.title,
                candidateTags: candidate.tags,
                candidateBody: candidate.markdownBody,
                candidateOrigin: candidate.origin,
                candidateBlobHash: candidate.attachmentBlobHash
            )
            guard eval.score > 0 else { continue }
            seenIds.insert(candidateIdLower)

            let preview = Self.makePreviewSnippet(body: candidate.markdownBody, fallbackTitle: candidate.title)
            let snippet = RetrievedEvidenceSnippet(
                recordId: candidate.id,
                title: candidate.title,
                kind: candidate.kind,
                snippet: preview,
                score: eval.score,
                egressPolicy: candidate.egressPolicy,
                contentHash: candidate.contentHash,
                attachmentBlobHash: candidate.attachmentBlobHash,
                attachmentMimeType: candidate.attachmentMimeType,
                storageTier: .normal,
                revision: candidate.revision,
                policyVersion: candidate.policyVersion
            )
            related.append(RelatedCandidate(
                snippet: snippet,
                updatedAt: candidate.updatedAt,
                reasons: eval.reasons
            ))
        }

        if scope == .localRead && includeVault {
            let vaultItems = retrieval.vaultRamIndex.allItems(profileId: context.profileId, limit: 100)
            for item in vaultItems {
                let itemIdLower = item.id.lowercased()
                guard !seenIds.contains(itemIdLower),
                      item.profileId.caseInsensitiveCompare(context.profileId) == .orderedSame,
                      (item.kind != .secret || includeProtectedSecrets) else {
                    continue
                }

                let eval = Self.evaluateRelationship(
                    anchorIdLower: anchorIdLower,
                    anchorWikiLinkLower: anchorWikiLinkLower,
                    anchorTags: anchorNormalizedTags,
                    anchorLineageRefs: anchorLineageRefs,
                    anchorBodyLower: anchorBody.lowercased(),
                    anchorBlobHash: anchorBlobHash,
                    candidateId: item.id,
                    candidateTitle: item.title,
                    candidateTags: item.tags,
                    candidateBody: item.secretOrBody,
                    candidateOrigin: .captured,
                    candidateBlobHash: nil
                )
                guard eval.score > 0 else { continue }
                seenIds.insert(itemIdLower)

                let preview = Self.makePreviewSnippet(body: item.secretOrBody, fallbackTitle: item.title)
                let snippet = RetrievedEvidenceSnippet(
                    recordId: item.id,
                    title: item.title,
                    kind: item.kind,
                    snippet: preview,
                    score: eval.score,
                    egressPolicy: .never,
                    contentHash: nil,
                    attachmentBlobHash: nil,
                    attachmentMimeType: nil,
                    storageTier: .vault,
                    revision: item.revision,
                    policyVersion: 1
                )
                related.append(RelatedCandidate(
                    snippet: snippet,
                    updatedAt: item.updatedAt,
                    reasons: eval.reasons
                ))
            }
        }

        let topRelated = Array(
            related.sorted { lhs, rhs in
                if lhs.snippet.score != rhs.snippet.score {
                    return lhs.snippet.score > rhs.snippet.score
                }
                if lhs.updatedAt != rhs.updatedAt {
                    return lhs.updatedAt > rhs.updatedAt
                }
                return lhs.snippet.recordId < rhs.snippet.recordId
            }.prefix(limit)
        )

        var snippets: [RetrievedEvidenceSnippet] = []
        var handleLabels: [String] = []
        var summaryLines: [String] = []
        snippets.reserveCapacity(topRelated.count)
        handleLabels.reserveCapacity(topRelated.count)
        summaryLines.reserveCapacity(topRelated.count)

        for (idx, match) in topRelated.enumerated() {
            let handle = evidenceTable?.register(match.snippet) ?? "ev_rel\(idx)_\(match.snippet.revision)"
            snippets.append(match.snippet)
            handleLabels.append("\(handle):\(match.snippet.title)")
            let reasonLabel = match.reasons.joined(separator: ", ")
            let cleanPreview = SafeContentPolicy.stripHtmlAndScripts(match.snippet.snippet)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            summaryLines.append("[\(handle)] \(match.snippet.title) (\(match.snippet.kind.rawValue); \(reasonLabel)): \(cleanPreview)")
        }

        return .success(ToolExecutionOutput(
            toolName: BoundedToolName.listRelated.rawValue,
            payload: [
                "anchorRecordId": anchorId,
                "count": "\(snippets.count)",
                "handles": handleLabels.joined(separator: "|"),
                "recordIds": snippets.map(\.recordId).joined(separator: ","),
                "summary": summaryLines.joined(separator: "\n"),
            ],
            evidenceSnippets: snippets
        ))
    }

    // MARK: - calculate (Exact Foundation.Decimal Arithmetic)

    private func executeCalculate(arguments: [String: String]) -> ToolExecutionResult {
        guard let rawOp = (arguments["op"] ?? arguments["operation"])?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased(),
              !rawOp.isEmpty else {
            return .denied(
                code: .invalidInput,
                reason: "calculate requires an 'op' argument in [add, sub, mul, div, sum, avg]."
            )
        }

        let canonicalOp: String
        switch rawOp {
        case "add":
            canonicalOp = "add"
        case "sub", "subtract":
            canonicalOp = "sub"
        case "mul", "multiply":
            canonicalOp = "mul"
        case "div", "divide":
            canonicalOp = "div"
        case "sum":
            canonicalOp = "sum"
        case "avg", "average", "mean":
            canonicalOp = "avg"
        default:
            return .denied(
                code: .invalidInput,
                reason: "Unsupported calculate op '\(rawOp)'. Allowed ops: add, sub, mul, div, sum, avg."
            )
        }

        var explicitCurrencies = Set<String>()
        for currencyKey in ["currency", "currencyA", "currencyB", "aCurrency", "bCurrency"] {
            if let rawCode = arguments[currencyKey]?.trimmingCharacters(in: .whitespacesAndNewlines),
               !rawCode.isEmpty {
                guard let normalized = Self.normalizeCurrencyCode(rawCode) else {
                    return .denied(
                        code: .invalidInput,
                        reason: "Invalid currency code '\(rawCode)' in calculate."
                    )
                }
                explicitCurrencies.insert(normalized)
            }
        }

        if explicitCurrencies.count > 1 {
            return .denied(
                code: .invalidInput,
                reason: "Mismatched currency codes cannot be combined in calculate '\(canonicalOp)'."
            )
        }

        let explicitScale: Int?
        if let rawScale = arguments["scale"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawScale.isEmpty {
            guard let parsedScale = Int(rawScale), (0...18).contains(parsedScale) else {
                return .denied(code: .invalidInput, reason: "calculate 'scale' must be an integer in 0..18.")
            }
            explicitScale = parsedScale
        } else {
            explicitScale = nil
        }

        let rawValues = arguments["values"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawA = arguments["a"]?.trimmingCharacters(in: .whitespacesAndNewlines)
        let rawB = arguments["b"]?.trimmingCharacters(in: .whitespacesAndNewlines)

        var parsedOperands: [(amount: Decimal, currency: String?)] = []

        switch canonicalOp {
        case "sub", "div":
            if let rawA, !rawA.isEmpty, let rawB, !rawB.isEmpty {
                guard let opA = Self.parseCalculateOperand(rawA),
                      let opB = Self.parseCalculateOperand(rawB) else {
                    return .denied(code: .invalidInput, reason: "Invalid numeric operand 'a' or 'b' for calculate '\(canonicalOp)'.")
                }
                parsedOperands = [opA, opB]
            } else if let rawValues, !rawValues.isEmpty {
                guard let list = Self.parseCalculateValuesList(rawValues), list.count == 2 else {
                    return .denied(code: .invalidInput, reason: "calculate '\(canonicalOp)' requires 'a' and 'b' (or exactly 2 values).")
                }
                parsedOperands = list
            } else {
                return .denied(code: .invalidInput, reason: "calculate '\(canonicalOp)' requires 'a' and 'b' arguments.")
            }

        case "add", "mul":
            if let rawA, !rawA.isEmpty, let rawB, !rawB.isEmpty {
                guard let opA = Self.parseCalculateOperand(rawA),
                      let opB = Self.parseCalculateOperand(rawB) else {
                    return .denied(code: .invalidInput, reason: "Invalid numeric operand 'a' or 'b' for calculate '\(canonicalOp)'.")
                }
                parsedOperands = [opA, opB]
            } else if let rawValues, !rawValues.isEmpty {
                guard let list = Self.parseCalculateValuesList(rawValues), list.count >= 2 else {
                    return .denied(code: .invalidInput, reason: "calculate '\(canonicalOp)' requires 'a'/'b' or at least 2 comma-separated 'values'.")
                }
                parsedOperands = list
            } else {
                return .denied(code: .invalidInput, reason: "calculate '\(canonicalOp)' requires 'a' and 'b' (or 'values').")
            }

        case "sum", "avg":
            if let rawValues, !rawValues.isEmpty {
                guard let list = Self.parseCalculateValuesList(rawValues), !list.isEmpty else {
                    return .denied(code: .invalidInput, reason: "calculate '\(canonicalOp)' requires one or more valid numeric 'values'.")
                }
                parsedOperands = list
            } else if let rawA, !rawA.isEmpty, let rawB, !rawB.isEmpty {
                guard let opA = Self.parseCalculateOperand(rawA),
                      let opB = Self.parseCalculateOperand(rawB) else {
                    return .denied(code: .invalidInput, reason: "Invalid numeric operand 'a' or 'b' for calculate '\(canonicalOp)'.")
                }
                parsedOperands = [opA, opB]
            } else if let rawA, !rawA.isEmpty {
                guard let opA = Self.parseCalculateOperand(rawA) else {
                    return .denied(code: .invalidInput, reason: "Invalid numeric operand 'a' for calculate '\(canonicalOp)'.")
                }
                parsedOperands = [opA]
            } else {
                return .denied(code: .invalidInput, reason: "calculate '\(canonicalOp)' requires comma-separated 'values'.")
            }

        default:
            return .denied(code: .invalidInput, reason: "Unsupported calculate op '\(canonicalOp)'.")
        }

        var allCurrencies = explicitCurrencies
        for item in parsedOperands {
            if let code = item.currency {
                allCurrencies.insert(code)
            }
        }
        if allCurrencies.count > 1 {
            return .denied(
                code: .invalidInput,
                reason: "Mismatched currencies (\(allCurrencies.sorted().joined(separator: ", "))) cannot be combined in calculate '\(canonicalOp)'."
            )
        }

        // On add/sub/sum/avg, if multiple operands carry currencies or one carries a currency and another does not
        // when no unifying explicit currency parameter was supplied, verify no mixed currency/unitless ambiguity
        // if multiple distinct currencies exist (already caught above).
        let resolvedCurrency = allCurrencies.first

        let exactHandler = NSDecimalNumberHandler(
            roundingMode: .bankers,
            scale: Int16(explicitScale ?? 18),
            raiseOnExactness: false,
            raiseOnOverflow: false,
            raiseOnUnderflow: false,
            raiseOnDivideByZero: false
        )

        let computed: Decimal
        switch canonicalOp {
        case "add", "sum":
            var acc = NSDecimalNumber.zero
            for operand in parsedOperands {
                acc = acc.adding(NSDecimalNumber(decimal: operand.amount), withBehavior: exactHandler)
                if acc.decimalValue.isNaN {
                    return .denied(code: .invalidInput, reason: "Decimal overflow in calculate '\(canonicalOp)'.")
                }
            }
            computed = acc.decimalValue

        case "sub":
            let lhs = NSDecimalNumber(decimal: parsedOperands[0].amount)
            let rhs = NSDecimalNumber(decimal: parsedOperands[1].amount)
            let diff = lhs.subtracting(rhs, withBehavior: exactHandler)
            guard !diff.decimalValue.isNaN else {
                return .denied(code: .invalidInput, reason: "Decimal overflow in calculate 'sub'.")
            }
            computed = diff.decimalValue

        case "mul":
            var prod = NSDecimalNumber(decimal: parsedOperands[0].amount)
            for operand in parsedOperands.dropFirst() {
                prod = prod.multiplying(by: NSDecimalNumber(decimal: operand.amount), withBehavior: exactHandler)
                if prod.decimalValue.isNaN {
                    return .denied(code: .invalidInput, reason: "Decimal overflow in calculate 'mul'.")
                }
            }
            computed = prod.decimalValue

        case "div":
            let numerator = parsedOperands[0].amount
            let denominator = parsedOperands[1].amount
            guard denominator != .zero else {
                return .denied(code: .invalidInput, reason: "Division by zero is not permitted in calculate 'div'.")
            }
            let divScale = explicitScale ?? DeterministicAnalyticsEngine.defaultMeanScale
            do {
                computed = try DeterministicAnalyticsEngine.divideExact(
                    numerator,
                    by: denominator,
                    scale: divScale
                )
            } catch {
                return .denied(code: .invalidInput, reason: "Decimal division failed in calculate 'div'.")
            }

        case "avg":
            guard !parsedOperands.isEmpty else {
                return .denied(code: .invalidInput, reason: "calculate 'avg' requires at least one value.")
            }
            var total = NSDecimalNumber.zero
            let sumHandler = NSDecimalNumberHandler(
                roundingMode: .bankers,
                scale: 18,
                raiseOnExactness: false,
                raiseOnOverflow: false,
                raiseOnUnderflow: false,
                raiseOnDivideByZero: false
            )
            for operand in parsedOperands {
                total = total.adding(NSDecimalNumber(decimal: operand.amount), withBehavior: sumHandler)
                if total.decimalValue.isNaN {
                    return .denied(code: .invalidInput, reason: "Decimal overflow in calculate 'avg'.")
                }
            }
            let avgScale = explicitScale ?? DeterministicAnalyticsEngine.defaultMeanScale
            do {
                computed = try DeterministicAnalyticsEngine.divideExact(
                    total.decimalValue,
                    by: Decimal(parsedOperands.count),
                    scale: avgScale
                )
            } catch {
                return .denied(code: .invalidInput, reason: "Decimal division failed in calculate 'avg'.")
            }

        default:
            return .denied(code: .invalidInput, reason: "Unsupported calculate op '\(canonicalOp)'.")
        }

        let maxFrac: Int
        if let explicitScale {
            maxFrac = explicitScale
        } else if canonicalOp == "div" || canonicalOp == "avg" {
            maxFrac = DeterministicAnalyticsEngine.defaultMeanScale
        } else {
            maxFrac = 8
        }
        let defaultMinFrac = (resolvedCurrency != nil && resolvedCurrency != "JPY" && resolvedCurrency != "KRW") ? 2 : 0
        let minFrac = min(maxFrac, defaultMinFrac)
        let formattedValue = DeterministicAnalyticsEngine.formatDecimal(
            computed,
            maxFractionDigits: maxFrac,
            minFractionDigits: minFrac
        )

        var payload: [String: String] = [
            "op": canonicalOp,
            "result": formattedValue,
            "formatted": resolvedCurrency.map { "\($0) \(formattedValue)" } ?? formattedValue,
            "count": "\(parsedOperands.count)",
        ]
        if let resolvedCurrency {
            payload["currency"] = resolvedCurrency
        }

        return .success(ToolExecutionOutput(
            toolName: BoundedToolName.calculate.rawValue,
            payload: payload
        ))
    }

    // MARK: - propose_save / propose_update / propose_delete (Non-Destructive Local Proposals)

    private func executeProposalTool(
        tool: BoundedToolName,
        arguments: [String: String],
        context: OperationContext,
        scope: RetrievalScope,
        includeVault: Bool,
        includeProtectedSecrets: Bool,
        activeEpoch: Int64,
        evidenceTable: EvidenceTable?
    ) -> (result: ToolExecutionResult, createdProposalId: String?) {
        guard scope == .localRead else {
            return (
                .denied(
                    code: .policyDenied,
                    reason: "Mutation proposal tool '\(tool.rawValue)' is only permitted in LOCAL_READ scope."
                ),
                nil
            )
        }

        let rawBody = arguments["markdownBody"] ?? arguments["body"] ?? arguments["content"] ?? ""
        let cleanBody = String(
            SafeContentPolicy.stripHtmlAndScripts(rawBody)
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .prefix(Self.maxProposalBodyChars)
        )

        let rawTitle = arguments["title"] ?? ""
        let cleanExplicitTitle = String(
            SafeContentPolicy.stripHtmlAndScripts(rawTitle)
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .prefix(Self.maxProposalTitleChars)
        )

        let action: String
        let resolvedTargetId: String?
        let resolvedTitle: String

        switch tool {
        case .proposeSave:
            guard !cleanExplicitTitle.isEmpty else {
                return (
                    .denied(code: .invalidInput, reason: "propose_save requires a non-empty 'title' argument."),
                    nil
                )
            }
            guard !cleanBody.isEmpty else {
                return (
                    .denied(code: .invalidInput, reason: "propose_save requires non-empty 'markdownBody' content."),
                    nil
                )
            }
            action = "SAVE"
            resolvedTargetId = nil
            resolvedTitle = cleanExplicitTitle

        case .proposeUpdate, .proposeDelete:
            let targetResolution = resolveProposalTarget(
                tool: tool,
                arguments: arguments,
                context: context,
                includeVault: includeVault,
                includeProtectedSecrets: includeProtectedSecrets,
                activeEpoch: activeEpoch,
                evidenceTable: evidenceTable
            )
            switch targetResolution {
            case .failure(let denial):
                return (denial, nil)
            case .success(let targetRecordId, let targetExistingTitle):
                resolvedTargetId = targetRecordId
                if tool == .proposeUpdate {
                    action = "UPDATE"
                    let effectiveTitle = cleanExplicitTitle.isEmpty ? (targetExistingTitle ?? "") : cleanExplicitTitle
                    guard !effectiveTitle.isEmpty else {
                        return (
                            .denied(code: .invalidInput, reason: "propose_update requires a non-empty 'title' or resolvable target record."),
                            nil
                        )
                    }
                    guard !cleanBody.isEmpty || !cleanExplicitTitle.isEmpty else {
                        return (
                            .denied(code: .invalidInput, reason: "propose_update requires updated 'markdownBody' or 'title'."),
                            nil
                        )
                    }
                    resolvedTitle = effectiveTitle
                } else {
                    action = "DELETE"
                    if !cleanExplicitTitle.isEmpty {
                        resolvedTitle = cleanExplicitTitle
                    } else if let existingTitle = targetExistingTitle, !existingTitle.isEmpty {
                        resolvedTitle = existingTitle
                    } else {
                        resolvedTitle = "Record \(targetRecordId.prefix(8))"
                    }
                }
            }

        default:
            return (
                .denied(code: .invalidInput, reason: "Unsupported proposal tool '\(tool.rawValue)'."),
                nil
            )
        }

        let proposal = AiWorkspaceProposal(
            id: UUID().uuidString.lowercased(),
            profileId: context.profileId,
            action: action,
            targetRecordId: resolvedTargetId,
            title: resolvedTitle,
            markdownBody: cleanBody,
            createdAtMs: nowWallClockMsProvider()
        )
        storeProposal(proposal)

        let output = ToolExecutionOutput(
            toolName: tool.rawValue,
            payload: [
                "proposalId": proposal.id,
                "status": "PENDING_USER_REVIEW",
                "title": proposal.title,
                "action": proposal.action,
            ]
        )
        return (.success(output), proposal.id)
    }

    private enum ProposalTargetResolution {
        case success(recordId: String, existingTitle: String?)
        case failure(ToolExecutionResult)
    }

    private func resolveProposalTarget(
        tool: BoundedToolName,
        arguments: [String: String],
        context: OperationContext,
        includeVault: Bool,
        includeProtectedSecrets: Bool,
        activeEpoch: Int64,
        evidenceTable: EvidenceTable?
    ) -> ProposalTargetResolution {
        if let handleArg = arguments["handle"]?.trimmingCharacters(in: .whitespacesAndNewlines),
           !handleArg.isEmpty {
            guard let evidenceTable,
                  let resolved = evidenceTable.resolve(
                      handle: handleArg,
                      expectedProfileId: context.profileId,
                      expectedEpoch: activeEpoch
                  ) else {
                return .failure(.denied(code: .policyDenied, reason: "Unknown or stale evidence handle '\(handleArg)'."))
            }
            if resolved.snippet.storageTier == .vault && !includeVault {
                return .failure(.denied(code: .policyDenied, reason: "Vault records cannot be targeted while Vault is locked."))
            }
            if resolved.snippet.kind == .secret && !includeProtectedSecrets {
                return .failure(.denied(code: .policyDenied, reason: "Secret records cannot be targeted without protected secret access."))
            }
            return .success(recordId: resolved.recordId, existingTitle: resolved.snippet.title)
        }

        let rawTarget = (arguments["targetRecordId"] ?? arguments["recordId"])?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !rawTarget.isEmpty else {
            return .failure(.denied(
                code: .invalidInput,
                reason: "\(tool.rawValue) requires a 'targetRecordId', 'recordId', or 'handle' argument."
            ))
        }

        let normalizedId = (try? requireCanonicalUuid(rawTarget, fieldName: "targetRecordId")) ?? rawTarget

        if let existingNormal = try? database.getNormalRecord(id: normalizedId, profileId: context.profileId) {
            guard existingNormal.state == .active else {
                return .failure(.denied(code: .policyDenied, reason: "Target record is not active."))
            }
            if existingNormal.kind == .secret && !includeProtectedSecrets {
                return .failure(.denied(code: .policyDenied, reason: "Secret records cannot be targeted without protected secret access."))
            }
            return .success(recordId: existingNormal.id, existingTitle: existingNormal.title)
        }

        if includeVault,
           let vaultItem = retrieval.vaultRamIndex
               .allItems(profileId: context.profileId, limit: 100)
               .first(where: { $0.id.caseInsensitiveCompare(normalizedId) == .orderedSame }) {
            if vaultItem.kind == .secret && !includeProtectedSecrets {
                return .failure(.denied(code: .policyDenied, reason: "Secret records cannot be targeted without protected secret access."))
            }
            return .success(recordId: vaultItem.id, existingTitle: vaultItem.title)
        }

        return .success(recordId: normalizedId, existingTitle: nil)
    }

    // MARK: - Formatting, Relationship, and Numeric Parsing Helpers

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

    private static func makePreviewSnippet(body: String, fallbackTitle: String) -> String {
        let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
        let source = trimmed.isEmpty ? fallbackTitle : trimmed
        if source.count <= 240 {
            return source
        }
        return String(source.prefix(240)) + "…"
    }

    private static func normalizeTagSet(_ tags: [String]) -> Set<String> {
        var normalized = Set<String>()
        for raw in tags {
            let clean = raw
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .trimmingCharacters(in: CharacterSet(charactersIn: "#"))
                .lowercased()
            if !clean.isEmpty {
                normalized.insert(clean)
            }
        }
        return normalized
    }

    private static func extractLineageReferences(tags: [String], body: String) -> Set<String> {
        var refs = Set<String>()
        for rawTag in tags {
            let trimmed = rawTag.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !trimmed.isEmpty else { continue }
            for prefix in lineageTagPrefixes where trimmed.hasPrefix(prefix) {
                let target = String(trimmed.dropFirst(prefix.count))
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                if !target.isEmpty {
                    refs.insert(target)
                }
            }
            if let uuid = try? requireCanonicalUuid(trimmed) {
                refs.insert(uuid)
            }
        }
        if !body.isEmpty {
            let nsBody = body as NSString
            let matches = inlineUuidRegex.matches(
                in: body,
                options: [],
                range: NSRange(location: 0, length: nsBody.length)
            )
            for match in matches.prefix(32) {
                refs.insert(nsBody.substring(with: match.range).lowercased())
            }
        }
        return refs
    }

    private static func evaluateRelationship(
        anchorIdLower: String,
        anchorWikiLinkLower: String?,
        anchorTags: Set<String>,
        anchorLineageRefs: Set<String>,
        anchorBodyLower: String,
        anchorBlobHash: String?,
        candidateId: String,
        candidateTitle: String,
        candidateTags: [String],
        candidateBody: String,
        candidateOrigin: RecordOrigin,
        candidateBlobHash: String?
    ) -> (score: Double, reasons: [String]) {
        let candidateIdLower = candidateId.lowercased()
        let candidateNormTags = normalizeTagSet(candidateTags)
        let candidateLineageRefs = extractLineageReferences(tags: candidateTags, body: candidateBody)
        let candidateBodyLower = candidateBody.lowercased()
        let candidateTrimmedTitle = candidateTitle.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        var score = 0.0
        var reasons: [String] = []

        // 1. Shared tags
        let sharedTags = anchorTags.intersection(candidateNormTags).sorted()
        if !sharedTags.isEmpty {
            score += Double(sharedTags.count) * 2.0
            reasons.append("tags: \(sharedTags.prefix(4).joined(separator: ","))")
        }

        // 2. Direct lineage or cross-record ID / wiki-link / shared attachment hash references
        var hasLineageLink = false
        if anchorLineageRefs.contains(candidateIdLower)
            || candidateLineageRefs.contains(anchorIdLower)
            || !anchorLineageRefs.isDisjoint(with: candidateLineageRefs) {
            hasLineageLink = true
        } else if anchorBodyLower.contains(candidateIdLower) || candidateBodyLower.contains(anchorIdLower) {
            hasLineageLink = true
        } else if let anchorWikiLinkLower, candidateBodyLower.contains(anchorWikiLinkLower) {
            hasLineageLink = true
        } else if !candidateTrimmedTitle.isEmpty && anchorBodyLower.contains("[[\(candidateTrimmedTitle)]]") {
            hasLineageLink = true
        } else if let aHash = anchorBlobHash, !aHash.isEmpty, aHash == candidateBlobHash {
            hasLineageLink = true
        }

        if hasLineageLink {
            score += (candidateOrigin == .derived ? 3.5 : 3.0)
            reasons.append("lineage")
        }

        return (score, reasons)
    }

    private static func normalizeCurrencyCode(_ raw: String) -> String? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !trimmed.isEmpty else { return nil }
        if let mapped = currencySymbolsMap[trimmed] {
            return mapped
        }
        let ns = trimmed as NSString
        let range = NSRange(location: 0, length: ns.length)
        if threeLetterCurrencyRegex.firstMatch(in: trimmed, options: [], range: range) != nil {
            return trimmed
        }
        return nil
    }

    private static func parseCalculateOperand(_ raw: String) -> (amount: Decimal, currency: String?)? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        if let money = CsvDatasetParser.parseMoneyCell(trimmed) {
            return (amount: money.amount, currency: money.currency)
        }

        // Check arbitrary 3-letter uppercase ISO-style currency prefix/suffix (e.g. "XAU 10.5", "10.5 BTC")
        let upperCheck = trimmed
        let ns = upperCheck as NSString
        let fullRange = NSRange(location: 0, length: ns.length)
        if let leadMatch = leadingCurrencyCodeRegex.firstMatch(in: upperCheck, options: [], range: fullRange),
           leadMatch.numberOfRanges == 3 {
            let code = ns.substring(with: leadMatch.range(at: 1))
            let remainder = ns.substring(with: leadMatch.range(at: 2))
            if let dec = CsvDatasetParser.parseDecimalCell(remainder) ?? Decimal(string: remainder, locale: CsvDatasetParser.posixLocale),
               !dec.isNaN {
                return (amount: dec, currency: code)
            }
        }
        if let trailMatch = trailingCurrencyCodeRegex.firstMatch(in: upperCheck, options: [], range: fullRange),
           trailMatch.numberOfRanges == 3 {
            let remainder = ns.substring(with: trailMatch.range(at: 1))
            let code = ns.substring(with: trailMatch.range(at: 2))
            if let dec = CsvDatasetParser.parseDecimalCell(remainder) ?? Decimal(string: remainder, locale: CsvDatasetParser.posixLocale),
               !dec.isNaN {
                return (amount: dec, currency: code)
            }
        }

        if let cellDec = CsvDatasetParser.parseDecimalCell(trimmed), !cellDec.isNaN {
            return (amount: cellDec, currency: nil)
        }

        if let directDec = Decimal(string: trimmed, locale: CsvDatasetParser.posixLocale), !directDec.isNaN {
            return (amount: directDec, currency: nil)
        }

        return nil
    }

    private static func parseCalculateValuesList(_ rawValues: String) -> [(amount: Decimal, currency: String?)]? {
        var working = rawValues.trimmingCharacters(in: .whitespacesAndNewlines)
        if working.hasPrefix("[") && working.hasSuffix("]") && working.count >= 2 {
            working = String(working.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard !working.isEmpty else { return nil }

        let separator: Character = working.contains(";") ? ";" : ","
        let rawTokens = working.split(separator: separator, omittingEmptySubsequences: false)
        guard !rawTokens.isEmpty, rawTokens.count <= maxCalculateValues else {
            return nil
        }

        var parsed: [(amount: Decimal, currency: String?)] = []
        parsed.reserveCapacity(rawTokens.count)

        for tokenSub in rawTokens {
            let token = String(tokenSub).trimmingCharacters(in: .whitespacesAndNewlines)
            guard !token.isEmpty else { return nil }
            guard let operand = parseCalculateOperand(token) else {
                return nil
            }
            parsed.append(operand)
        }
        return parsed
    }
}
