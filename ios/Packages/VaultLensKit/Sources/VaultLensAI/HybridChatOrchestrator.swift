import Foundation
import VaultLensContracts
import VaultLensPolicy
import VaultLensStorage
import VaultLensTools

/// System/prompt schema suffix instructing Gemini 3/4 models how to emit grounded `vaultlens-rich-v1`
/// structured artifacts (`kpi_metrics`, `chart`, `data_table`, `diagram`, `source_evidence`, `callout`)
/// referencing verified `res_*` / `ev_*` opaque handles or validated illustrative values.
public let RICH_RESPONSE_SCHEMA_GUIDE: String = """
[VaultLens Rich Response Schema v1]
Write clear, well-structured Markdown prose first so your explanation streams smoothly to the user.
When the prompt asks for KPI metrics (`kpi_metrics`), charts (`chart`), data tables (`data_table`), diagrams (`diagram`), comparisons (`callout`), or source previews (`source_evidence`) — or when visual structure clarifies the answer — append ONE fenced JSON envelope at the very end using ```vaultlens-rich-v1:
```vaultlens-rich-v1
{"schemaVersion":1,"blocks":[...]}
```
Strict rules:
1. Emit a single valid JSON object inside the fence with no trailing prose after the closing ```.
2. Identifiers (`blockId`, `nodeId`) must match `[A-Za-z0-9_-]{1,64}` and be unique.
3. Never include HTML/script tags, external media URLs, security-override keys, NaN/Infinity, or spreadsheet formulas starting with `=`, `+`, `-`, or `@`.
4. When exact local analytics handles (`res_*`) are provided in context, reference `"groundingMode":"EXACT_BIG_DECIMAL"` and `"resultHandle":"res_..."` without fabricating numbers. Otherwise use `"groundingMode":"ILLUSTRATIVE"` with finite POSIX decimal strings.
Supported block `"kind"` shapes:
- KPI Metrics (`kpi_metrics`): `{"kind":"KPI_METRICS","blockId":"kpi_1","title":"...","groundingMode":"EXACT_BIG_DECIMAL","resultHandle":"res_...","tiles":[{"label":"Total","metricKey":"sum","unitOrCurrency":"USD"}]}` or `"ILLUSTRATIVE"` with `"illustrativeValue":"42.5"`.
- Chart (`chart`): `{"kind":"CHART","blockId":"chart_1","title":"...","geometry":"HORIZONTAL_BAR","groundingMode":"ILLUSTRATIVE","xAxisLabel":"Category","yAxisLabel":"Value","series":[{"seriesName":"Series","unitOrCurrency":"USD","points":[{"label":"Item","illustrativeValue":"10.5"}]}]}` (`geometry`: `HORIZONTAL_BAR|VERTICAL_BAR|GROUPED_BAR|LINE|AREA_TREND|SCATTER|VALIDATED_DONUT`).
- Data Table (`data_table`): `{"kind":"DATA_TABLE","blockId":"tbl_1","title":"...","groundingMode":"ILLUSTRATIVE","inlinePreviewRowCount":8,"pageRowSize":100,"columns":[{"name":"Column","typeHint":"TEXT"}],"illustrativeRows":[["Value"]]}` (`typeHint`: `TEXT|INTEGER|DECIMAL|MONEY|DATE_ONLY|BOOLEAN`).
- Diagram (`diagram`): `{"kind":"DIAGRAM","blockId":"diag_1","title":"...","diagramKind":"FLOWCHART","groundingMode":"ILLUSTRATIVE","nodes":[{"nodeId":"n1","label":"Step 1"},{"nodeId":"n2","label":"Step 2"}],"edges":[{"fromNodeId":"n1","toNodeId":"n2","label":"next","directed":true}]}` (`diagramKind`: `FLOWCHART|SEQUENCE|HIERARCHY|COMPARISON`).
- Comparison Callout (`callout`): `{"kind":"COMPARISON_CALLOUT","blockId":"cmp_1","title":"...","leftHeader":"Option A","rightHeader":"Option B","groundingMode":"ILLUSTRATIVE","rows":[{"criterion":"Factor","leftValue":"...","rightValue":"..."}]}`.
- Source Evidence (`source_evidence`): `{"kind":"SOURCE_PREVIEW","blockId":"src_1","title":"...","evidenceHandle":"ev_0_1","page":1}`.
"""

public struct ChatTurnRequest: Sendable, Equatable {
    public let chatId: String
    public let profileId: String
    public let userPrompt: String
    public let requestedMode: RequestedSdkMode
    public let targetModelOverride: String?
    public let attachedImageData: Data?
    public let attachedImageMimeType: String?
    public let attachedImageLabel: String?
    public let vaultUnlocked: Bool
    public let approvedRedactedPrompt: String?
    public let humanConfirmedCloudSend: Bool
    public let groundedSearchRequested: Bool
    public let conversationHistory: [String]
    public let customRedactionOmissions: [String]
    public let attachedDocumentText: String?
    public let attachedDocumentLabel: String?
    public let requiresProtectedRedactionReview: Bool
    public let protectedContextForRedaction: String?
    public let skipPromptRedactionConfirmation: Bool
    public let allowProtectedSecretsForLocalAi: Bool
    public let urlContextEnabled: Bool

    public var prompt: String { userPrompt }

    public init(
        chatId: String = UUID().uuidString.lowercased(),
        profileId: String,
        userPrompt: String,
        requestedMode: RequestedSdkMode = .onlyOnDevice,
        targetModelOverride: String? = nil,
        attachedImageData: Data? = nil,
        attachedImageMimeType: String? = nil,
        attachedImageLabel: String? = nil,
        vaultUnlocked: Bool = false,
        approvedRedactedPrompt: String? = nil,
        humanConfirmedCloudSend: Bool = false,
        groundedSearchRequested: Bool = false,
        conversationHistory: [String] = [],
        customRedactionOmissions: [String] = [],
        attachedDocumentText: String? = nil,
        attachedDocumentLabel: String? = nil,
        requiresProtectedRedactionReview: Bool = false,
        protectedContextForRedaction: String? = nil,
        skipPromptRedactionConfirmation: Bool = false,
        allowProtectedSecretsForLocalAi: Bool = false,
        urlContextEnabled: Bool = true
    ) {
        self.chatId = chatId
        self.profileId = profileId
        self.userPrompt = userPrompt
        self.requestedMode = requestedMode
        self.targetModelOverride = targetModelOverride
        self.attachedImageData = attachedImageData
        self.attachedImageMimeType = attachedImageMimeType
        self.attachedImageLabel = attachedImageLabel
        self.vaultUnlocked = vaultUnlocked
        self.approvedRedactedPrompt = approvedRedactedPrompt
        self.humanConfirmedCloudSend = humanConfirmedCloudSend
        self.groundedSearchRequested = groundedSearchRequested
        self.conversationHistory = conversationHistory
        self.customRedactionOmissions = customRedactionOmissions
        self.attachedDocumentText = attachedDocumentText
        self.attachedDocumentLabel = attachedDocumentLabel
        self.requiresProtectedRedactionReview = requiresProtectedRedactionReview
        self.protectedContextForRedaction = protectedContextForRedaction
        self.skipPromptRedactionConfirmation = skipPromptRedactionConfirmation
        self.allowProtectedSecretsForLocalAi = allowProtectedSecretsForLocalAi
        self.urlContextEnabled = urlContextEnabled
    }
}

public struct ChatOrchestratorResponse: Codable, Sendable, Equatable {
    public let cleanMarkdown: String
    public let richProposals: [RichResponseProposal]
    public let analyticsResults: [AnalyticsResultSummary]
    public let evidenceSnippets: [RetrievedEvidenceSnippet]
    public let webCitations: [GroundedWebCitation]
    public let observedSource: ObservedInferenceSource
    public let trace: ExecutionTrace

    public init(
        cleanMarkdown: String,
        richProposals: [RichResponseProposal] = [],
        analyticsResults: [AnalyticsResultSummary] = [],
        evidenceSnippets: [RetrievedEvidenceSnippet] = [],
        webCitations: [GroundedWebCitation] = [],
        observedSource: ObservedInferenceSource,
        trace: ExecutionTrace
    ) {
        self.cleanMarkdown = cleanMarkdown
        self.richProposals = richProposals
        self.analyticsResults = analyticsResults
        self.evidenceSnippets = evidenceSnippets
        self.webCitations = webCitations
        self.observedSource = observedSource
        self.trace = trace
    }
}

public enum ChatStreamUpdate: Sendable, Equatable {
    case started(mode: ObservedInferenceSource)
    case partialText(String)
    case requiresRedactionApproval(RedactionResult)
    case completed(ChatOrchestratorResponse)
    case failed(SafeError)
}

/// Coordinates end-to-end hybrid chat turns across:
/// 1. `ScopedRetrieval` (`.localRead` for on-device modes; `.cloudEligible` strictly for cloud modes)
/// 2. Local `DeterministicAnalyticsEngine` exact `Decimal` dataset computation (`res_*` handles)
/// 3. 3-pass `RedactionEngine` PII gate (`SanitizeConsentSheet` approval flow + local rehydration)
/// 4. On-device `OnDeviceFoundationModelManager` OR policy-brokered `HybridInferenceAdapter` / `GroundedCloudAdapter`
/// 5. `StructuredOutputValidator` `vaultlens-rich-v1` validation and metadata-only `ExecutionTrace`.
public final class HybridChatOrchestrator: @unchecked Sendable {
    public static let richResponseSchemaGuide: String = RICH_RESPONSE_SCHEMA_GUIDE
    public static let maxEvidenceSnippetsInPrompt = 6
    public static let maxSnippetCharsInPrompt = 360
    public static let maxAnalyticsDatasetsPerTurn = 3
    public static let maxHistoryCharsInPrompt = 8_000

    public let database: VaultLensDatabase
    public let retrieval: ScopedRetrieval
    public let blobStore: AttachmentBlobStore?
    public let toolRegistry: BoundedToolRegistry
    public let analyticsEngine: DeterministicAnalyticsEngine
    public let broker: NetworkAdmissionBroker
    public let deviceOnlyState: DeviceOnlyState
    public let epochStore: PolicyEpochStore
    public let routingService: RemoteRoutingConfigService
    public let onDeviceManager: OnDeviceFoundationModelManager
    public let cloudAdapter: HybridInferenceAdapter
    public let groundedAdapter: GroundedCloudAdapter

    private let nowElapsedMsProvider: @Sendable () -> Int64
    private let lock = NSLock()
    private var activeTask: Task<Void, Never>?

    public init(
        database: VaultLensDatabase,
        retrieval: ScopedRetrieval,
        blobStore: AttachmentBlobStore? = nil,
        toolRegistry: BoundedToolRegistry? = nil,
        analyticsEngine: DeterministicAnalyticsEngine = DeterministicAnalyticsEngine(),
        broker: NetworkAdmissionBroker,
        deviceOnlyState: DeviceOnlyState? = nil,
        epochStore: PolicyEpochStore? = nil,
        routingService: RemoteRoutingConfigService? = nil,
        onDeviceManager: OnDeviceFoundationModelManager = OnDeviceFoundationModelManager(),
        cloudTransport: CloudTransportClient = FirebaseAiLogicTransportClient(),
        cloudAdapter: HybridInferenceAdapter? = nil,
        groundedAdapter: GroundedCloudAdapter? = nil,
        nowElapsedMsProvider: @escaping @Sendable () -> Int64 = {
            Int64(ProcessInfo.processInfo.systemUptime * 1_000.0)
        }
    ) {
        let resolvedDeviceOnly = deviceOnlyState ?? broker.deviceOnlyState
        let resolvedEpochStore = epochStore ?? broker.epochStore

        self.database = database
        self.retrieval = retrieval
        self.blobStore = blobStore
        self.analyticsEngine = analyticsEngine
        self.broker = broker
        self.deviceOnlyState = resolvedDeviceOnly
        self.epochStore = resolvedEpochStore
        self.toolRegistry = toolRegistry ?? BoundedToolRegistry(
            retrieval: retrieval,
            database: database,
            blobStore: blobStore,
            analyticsEngine: analyticsEngine,
            epochStore: resolvedEpochStore,
            nowElapsedMsProvider: nowElapsedMsProvider
        )
        self.routingService = routingService ?? RemoteRoutingConfigService(
            broker: broker,
            deviceOnlyState: resolvedDeviceOnly,
            epochStore: resolvedEpochStore
        )
        self.onDeviceManager = onDeviceManager
        self.cloudAdapter = cloudAdapter ?? HybridInferenceAdapter(
            broker: broker,
            transport: cloudTransport
        )
        self.groundedAdapter = groundedAdapter ?? GroundedCloudAdapter(
            broker: broker,
            transport: cloudTransport
        )
        self.nowElapsedMsProvider = nowElapsedMsProvider
    }

    public func stopActiveTurn() {
        let taskToCancel: Task<Void, Never>? = lock.withLock {
            let current = activeTask
            activeTask = nil
            return current
        }
        taskToCancel?.cancel()
    }

    /// Streams `ChatStreamUpdate` events for a single chat turn, cancelling any superseded in-flight turn.
    public func streamTurn(_ request: ChatTurnRequest) -> AsyncStream<ChatStreamUpdate> {
        AsyncStream { continuation in
            let turnTask = Task { [self] in
                await self.runPipeline(request: request) { update in
                    continuation.yield(update)
                }
                continuation.finish()
            }

            self.lock.withLock {
                self.activeTask?.cancel()
                self.activeTask = turnTask
            }

            continuation.onTermination = { _ in
                turnTask.cancel()
            }
        }
    }

    /// Convenience single-shot execution returning the completed `ChatOrchestratorResponse`
    /// or throwing a `SafeError` (including `.policyDenied` if unconfirmed PII redaction approval is required).
    public func executeTurn(_ request: ChatTurnRequest) async throws -> ChatOrchestratorResponse {
        var finalResponse: ChatOrchestratorResponse?
        var terminalError: SafeError?

        for await update in streamTurn(request) {
            switch update {
            case .started, .partialText:
                continue
            case .requiresRedactionApproval:
                terminalError = SafeError.of(.policyDenied)
            case .completed(let response):
                finalResponse = response
            case .failed(let error):
                terminalError = error
            }
        }

        if let error = terminalError {
            throw error
        }
        guard let response = finalResponse else {
            throw SafeError.of(.internalError)
        }
        return response
    }

    // MARK: - Core Pipeline

    private func runPipeline(
        request: ChatTurnRequest,
        emit: @Sendable (ChatStreamUpdate) -> Void
    ) async {
        let startMs = nowElapsedMsProvider()
        let initialSnapshot = epochStore.snapshot()
        let startEpoch = initialSnapshot.epoch
        let onDeviceStatus = onDeviceManager.currentStatus()
        let remoteSnapshot = routingService.currentSnapshot
        let effectiveDeviceOnly = deviceOnlyState.effectiveDeviceOnly || remoteSnapshot.emergencyLocalOnly
        let effectiveVaultUnlocked = request.vaultUnlocked || request.allowProtectedSecretsForLocalAi
        let isForceLocalTurn = request.requestedMode == .onlyOnDevice
            || (effectiveDeviceOnly && request.requestedMode != .onlyInCloud && !request.groundedSearchRequested)

        let canonicalProfileId: String
        do {
            canonicalProfileId = try requireCanonicalUuid(request.profileId, fieldName: "profileId")
        } catch {
            if isForceLocalTurn {
                canonicalProfileId = initialSnapshot.profileId
            } else {
                emit(.failed(SafeError.of(.invalidInput)))
                return
            }
        }

        if !isForceLocalTurn && canonicalProfileId.caseInsensitiveCompare(initialSnapshot.profileId) != .orderedSame {
            emit(.failed(SafeError.of(.staleOperation)))
            return
        }

        let rawTrimmedPrompt = request.userPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasAttachedDocument = (request.attachedDocumentText?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
        if rawTrimmedPrompt.isEmpty && !isForceLocalTurn {
            emit(.failed(SafeError.of(.invalidInput)))
            return
        }
        let nonEmptyRawPrompt: String
        if !rawTrimmedPrompt.isEmpty {
            nonEmptyRawPrompt = rawTrimmedPrompt
        } else if hasAttachedDocument {
            nonEmptyRawPrompt = "Summarize attached document."
        } else if request.attachedImageLabel != nil {
            nonEmptyRawPrompt = "Describe attached image."
        } else {
            nonEmptyRawPrompt = "Summarize workspace."
        }

        let boundedForClassification = OnDeviceFoundationModelManager.truncatePromptToUtf8Budget(
            nonEmptyRawPrompt,
            maxBytes: ContractBudgets.chatDraftLimit
        )

        let opContext: OperationContext
        do {
            opContext = try OperationContext(
                profileId: isForceLocalTurn ? initialSnapshot.profileId : canonicalProfileId,
                policyEpoch: startEpoch,
                purpose: .infer,
                deadlineElapsedMs: startMs + ContractBudgets.maxOperationDurationMs
            )
        } catch {
            emit(.failed(SafeError.of(.invalidInput)))
            return
        }

        // 1. Pre-classify prompt and resolve initial route against DeviceOnlyState, Vault, URL context, and Remote Config.
        let baseClassification = LocalRequestClassifier.classify(
            prompt: boundedForClassification,
            hasCsvContext: false,
            vaultUnlocked: effectiveVaultUnlocked
        )
        let hasAttachedImage = request.attachedImageData != nil
        let hasProtectedReviewPayload = request.requiresProtectedRedactionReview
            || (request.protectedContextForRedaction?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
        let allowApprovedRedactedCloudSend = request.humanConfirmedCloudSend
            && request.approvedRedactedPrompt != nil
            && !request.allowProtectedSecretsForLocalAi
        let isPendingProtectedRedactionGate = !isForceLocalTurn
            && !request.allowProtectedSecretsForLocalAi
            && hasProtectedReviewPayload
            && !request.humanConfirmedCloudSend
            && !effectiveDeviceOnly
            && remoteSnapshot.cloudEnabled

        let extractedPublicUrls: [URL]
        if request.urlContextEnabled
            && request.requestedMode != .onlyOnDevice
            && !effectiveDeviceOnly
            && !effectiveVaultUnlocked
            && !request.allowProtectedSecretsForLocalAi
            && !hasAttachedImage
            && !hasAttachedDocument
            && !hasProtectedReviewPayload {
            extractedPublicUrls = UrlContextGrounding.extractSafePublicHttpsUrls(from: boundedForClassification)
        } else {
            extractedPublicUrls = []
        }
        let candidateUrlContextStrings = extractedPublicUrls.map(\.absoluteString)
        let shouldEnableUrlContextGrounding = !candidateUrlContextStrings.isEmpty
            && remoteSnapshot.cloudEnabled
            && remoteSnapshot.searchEnabled
            && baseClassification.sensitivity != .secretRestricted

        let effectiveGroundedSearchRequested: Bool = (request.requestedMode == .onlyOnDevice)
            ? false
            : (request.groundedSearchRequested || shouldEnableUrlContextGrounding)

        let routeClassification: LocalPromptClassification = isPendingProtectedRedactionGate
            ? LocalRequestClassifier.classify(prompt: boundedForClassification, hasCsvContext: false, vaultUnlocked: false)
            : baseClassification

        var routeDetail = RoutePolicyEngine.resolveDetailed(
            requestedMode: request.requestedMode,
            isDeviceOnly: deviceOnlyState.effectiveDeviceOnly,
            vaultUnlocked: isPendingProtectedRedactionGate ? false : effectiveVaultUnlocked,
            hasVaultEvidence: false,
            remoteSnapshot: remoteSnapshot,
            onDeviceStatus: onDeviceStatus,
            targetModelOverride: request.targetModelOverride,
            classification: routeClassification,
            groundedSearchRequested: effectiveGroundedSearchRequested,
            hasAttachedImage: hasAttachedImage,
            allowApprovedRedactedCloudSend: allowApprovedRedactedCloudSend
        )

        if case .blocked(let code, _) = routeDetail.route {
            if isForceLocalTurn {
                routeDetail = RouteResolutionDetail(
                    route: .onDeviceLocal,
                    fallbackReason: "on_device_deterministic_synthesis"
                )
            } else {
                emit(.failed(SafeError.of(code)))
                return
            }
        }

        if routeDetail.route.isCloudRoute && nonEmptyRawPrompt.utf8.count > ContractBudgets.chatDraftLimit {
            emit(.failed(SafeError.of(.quota)))
            return
        }
        let trimmedPrompt = routeDetail.route.isCloudRoute
            ? nonEmptyRawPrompt
            : boundedForClassification

        // 2. Scoped Retrieval: `.localRead` for on-device modes; `.cloudEligible` STRICTLY for cloud modes
        //    so `NEVER`, `VAULT`, and protected secret records NEVER enter a cloud prompt.
        let isCloudRoute = routeDetail.route.isCloudRoute
        let retrievalScope: RetrievalScope = isCloudRoute ? .cloudEligible : .localRead
        let includeVault = !isCloudRoute && effectiveVaultUnlocked
        let includeProtectedSecrets = !isCloudRoute && request.allowProtectedSecretsForLocalAi

        let evidenceTable = EvidenceTable(profileId: canonicalProfileId, policyEpoch: startEpoch)
        let retrievedSnippets: [RetrievedEvidenceSnippet]

        if case .groundedGoogleSearch = routeDetail.route {
            // Grounded Google Search queries only public web context and never attaches workspace notes.
            retrievedSnippets = []
        } else {
            retrievedSnippets = performScopedSearch(
                prompt: trimmedPrompt,
                classification: baseClassification,
                profileId: canonicalProfileId,
                scope: retrievalScope,
                includeVault: includeVault,
                includeProtectedSecrets: includeProtectedSecrets,
                evidenceTable: evidenceTable
            )
        }

        // Re-verify route if any Vault or secret evidence matched locally
        let hasVaultEvidence = retrievedSnippets.contains(where: { $0.storageTier == .vault || $0.kind == .secret })
        if hasVaultEvidence && routeDetail.route.isCloudRoute {
            routeDetail = RoutePolicyEngine.resolveDetailed(
                requestedMode: request.requestedMode,
                isDeviceOnly: deviceOnlyState.effectiveDeviceOnly,
                vaultUnlocked: effectiveVaultUnlocked,
                hasVaultEvidence: true,
                remoteSnapshot: remoteSnapshot,
                onDeviceStatus: onDeviceStatus,
                targetModelOverride: request.targetModelOverride,
                classification: baseClassification,
                groundedSearchRequested: effectiveGroundedSearchRequested,
                hasAttachedImage: hasAttachedImage,
                allowApprovedRedactedCloudSend: allowApprovedRedactedCloudSend
            )
            if case .blocked(let code, _) = routeDetail.route {
                emit(.failed(SafeError.of(code)))
                return
            }
        }

        // 3. Deterministic CSV Analytics (`DeterministicAnalyticsEngine`) locally first when CSV datasets
        //    match or exist in the workspace and the prompt asks for numbers, analytics, charts, or tables.
        let analyticsResults: [AnalyticsResultSummary]
        let analyticsRecordPolicies: [RecordPolicy]
        if case .groundedGoogleSearch = routeDetail.route {
            analyticsResults = []
            analyticsRecordPolicies = []
        } else {
            let computed = computeLocalCsvAnalyticsIfApplicable(
                classification: baseClassification,
                retrievedSnippets: retrievedSnippets,
                profileId: canonicalProfileId,
                scope: retrievalScope,
                context: opContext,
                evidenceTable: evidenceTable
            )
            analyticsResults = computed.summaries
            analyticsRecordPolicies = computed.policies
        }

        if routeDetail.route.isCloudRoute {
            if Task.isCancelled {
                emit(.failed(SafeError.of(.cancelled)))
                return
            }
            guard isContextStillCurrent(opContext) else {
                emit(.failed(SafeError.of(.staleOperation)))
                return
            }
        }

        // 4. Protected Content Redaction & Confirmation Gate (`SanitizeConsentSheet` hook) STRICTLY for Cloud Routes.
        //    Local AI NEVER emits `.requiresRedactionApproval` and NEVER asks permission to read user documents.
        var rehydrationMap: [String: String] = [:]
        var redactionCount = 0
        let outboundUserPrompt: String
        let activeUrlContextUrls: [String]
        if case .groundedGoogleSearch = routeDetail.route, shouldEnableUrlContextGrounding {
            activeUrlContextUrls = candidateUrlContextStrings
        } else {
            activeUrlContextUrls = []
        }

        if routeDetail.route.isCloudRoute {
            if (request.requiresProtectedRedactionReview || request.protectedContextForRedaction != nil)
                && !request.humanConfirmedCloudSend {
                let combinedForReview = Self.combineProtectedReviewPayload(
                    trimmedPrompt: trimmedPrompt,
                    protectedContext: request.protectedContextForRedaction,
                    attachedDocumentText: request.attachedDocumentText,
                    attachedDocumentLabel: request.attachedDocumentLabel
                )
                let redacted = RedactionEngine.redact(
                    combinedForReview,
                    omissions: request.customRedactionOmissions
                )
                emit(.requiresRedactionApproval(redacted))
                return
            } else if let approvedPrompt = request.approvedRedactedPrompt?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !approvedPrompt.isEmpty {
                let rehydrationSource = Self.combineProtectedReviewPayload(
                    trimmedPrompt: trimmedPrompt,
                    protectedContext: request.protectedContextForRedaction,
                    attachedDocumentText: request.attachedDocumentText,
                    attachedDocumentLabel: request.attachedDocumentLabel
                )
                let baseRedaction = RedactionEngine.redact(
                    rehydrationSource,
                    omissions: request.customRedactionOmissions
                )
                // Re-scrub approved prompt defensively so user edits cannot accidentally re-introduce raw PII/secrets.
                let secondaryScrub = RedactionEngine.redact(
                    approvedPrompt,
                    omissions: request.customRedactionOmissions
                )
                outboundUserPrompt = secondaryScrub.sanitizedText
                rehydrationMap = baseRedaction.rehydrationMap.merging(secondaryScrub.rehydrationMap) { first, _ in first }
                redactionCount = max(baseRedaction.redactions.count, secondaryScrub.redactions.count)
            } else {
                let promptRedaction = RedactionEngine.redact(
                    trimmedPrompt,
                    omissions: request.customRedactionOmissions
                )
                let verifiedPublicUrlSet = Set(activeUrlContextUrls)
                let nonPublicUrlSpans = promptRedaction.redactions.filter { span in
                    guard span.category == "URL",
                          let rawMatched = promptRedaction.rehydrationMap[span.placeholder] else {
                        return true
                    }
                    return !verifiedPublicUrlSet.contains(rawMatched)
                }

                if !nonPublicUrlSpans.isEmpty
                    && !request.humanConfirmedCloudSend
                    && !request.skipPromptRedactionConfirmation {
                    emit(.requiresRedactionApproval(promptRedaction))
                    return
                }

                if nonPublicUrlSpans.isEmpty && !verifiedPublicUrlSet.isEmpty {
                    outboundUserPrompt = trimmedPrompt
                    rehydrationMap = [:]
                    redactionCount = 0
                } else if request.skipPromptRedactionConfirmation && !request.humanConfirmedCloudSend {
                    if case .groundedGoogleSearch = routeDetail.route {
                        var nonPublicMap: [String: String] = [:]
                        var restoreSafeUrlsMap: [String: String] = [:]
                        for (placeholder, original) in promptRedaction.rehydrationMap {
                            if verifiedPublicUrlSet.contains(original) {
                                restoreSafeUrlsMap[placeholder] = original
                            } else {
                                nonPublicMap[placeholder] = original
                            }
                        }
                        let baseSanitized = promptRedaction.hasRedactions ? promptRedaction.sanitizedText : trimmedPrompt
                        outboundUserPrompt = restoreSafeUrlsMap.isEmpty
                            ? baseSanitized
                            : RedactionEngine.rehydrate(baseSanitized, map: restoreSafeUrlsMap)
                        rehydrationMap = nonPublicMap
                        redactionCount = nonPublicUrlSpans.count
                    } else {
                        outboundUserPrompt = trimmedPrompt
                        rehydrationMap = [:]
                        redactionCount = 0
                    }
                } else {
                    var nonPublicMap: [String: String] = [:]
                    var restoreSafeUrlsMap: [String: String] = [:]
                    for (placeholder, original) in promptRedaction.rehydrationMap {
                        if verifiedPublicUrlSet.contains(original) {
                            restoreSafeUrlsMap[placeholder] = original
                        } else {
                            nonPublicMap[placeholder] = original
                        }
                    }
                    let baseSanitized = promptRedaction.hasRedactions ? promptRedaction.sanitizedText : trimmedPrompt
                    outboundUserPrompt = restoreSafeUrlsMap.isEmpty
                        ? baseSanitized
                        : RedactionEngine.rehydrate(baseSanitized, map: restoreSafeUrlsMap)
                    rehydrationMap = nonPublicMap
                    redactionCount = nonPublicUrlSpans.count
                }
            }
        } else {
            outboundUserPrompt = trimmedPrompt
        }

        // Build set of valid opaque handles (`ev_*`, `res_*`) for StructuredOutputValidator handle verification.
        var allowedHandles = Set<String>()
        for entry in evidenceTable.allEntries() {
            allowedHandles.insert(entry.handle)
        }
        for summary in analyticsResults {
            allowedHandles.insert(summary.handleId)
        }

        // 5. Execute Inference (On-Device Local vs Firebase Cloud vs Grounded Google Search).
        switch routeDetail.route {
        case .blocked(let code, _):
            emit(.failed(SafeError.of(code)))
            return

        case .onDeviceLocal:
            emit(.started(mode: .onDevice))
            await executeOnDeviceBranch(
                request: request,
                userPrompt: outboundUserPrompt,
                opContext: opContext,
                startMs: startMs,
                onDeviceStatus: onDeviceStatus,
                routeFallbackReason: routeDetail.fallbackReason,
                evidenceTable: evidenceTable,
                evidenceSnippets: retrievedSnippets,
                analyticsResults: analyticsResults,
                allowedHandles: allowedHandles,
                emit: emit
            )

        case .firebaseCloud(let modelName):
            emit(.started(mode: .inCloud))
            await executeFirebaseCloudBranch(
                request: request,
                modelName: modelName,
                sanitizedUserPrompt: outboundUserPrompt,
                rehydrationMap: rehydrationMap,
                redactionCount: redactionCount,
                opContext: opContext,
                startMs: startMs,
                routeFallbackReason: routeDetail.fallbackReason,
                evidenceTable: evidenceTable,
                evidenceSnippets: retrievedSnippets,
                analyticsResults: analyticsResults,
                analyticsRecordPolicies: analyticsRecordPolicies,
                allowedHandles: allowedHandles,
                emit: emit
            )

        case .groundedGoogleSearch(let modelName):
            emit(.started(mode: .inCloud))
            await executeGroundedSearchBranch(
                request: request,
                modelName: modelName,
                sanitizedPublicPrompt: outboundUserPrompt,
                urlContextUrls: activeUrlContextUrls,
                rehydrationMap: rehydrationMap,
                redactionCount: redactionCount,
                opContext: opContext,
                startMs: startMs,
                routeFallbackReason: routeDetail.fallbackReason,
                allowedHandles: allowedHandles,
                emit: emit
            )
        }
    }

    // MARK: - Execution Branches

    private func executeOnDeviceBranch(
        request: ChatTurnRequest,
        userPrompt: String,
        opContext: OperationContext,
        startMs: Int64,
        onDeviceStatus: OnDeviceAiStatus,
        routeFallbackReason: String?,
        evidenceTable: EvidenceTable,
        evidenceSnippets: [RetrievedEvidenceSnippet],
        analyticsResults: [AnalyticsResultSummary],
        allowedHandles: Set<String>,
        allowRuntimeFallback: Bool = true,
        emit: @Sendable (ChatStreamUpdate) -> Void
    ) async {
        let onDeviceMaxBytes = min(OnDeviceFoundationModelManager.maxOnDevicePromptBytes, ContractBudgets.chatDraftLimit)
        let effectiveVaultUnlocked = request.vaultUnlocked || request.allowProtectedSecretsForLocalAi
        let localDocumentText = Self.composeLocalDocumentPayload(
            attachedDocumentText: request.attachedDocumentText,
            protectedContext: request.protectedContextForRedaction,
            maxUtf8Bytes: onDeviceMaxBytes * 2
        )

        func buildSynthesisSnippets() -> [RetrievedEvidenceSnippet] {
            var synthesisSnippets = evidenceSnippets
            if let docText = localDocumentText?.trimmingCharacters(in: .whitespacesAndNewlines),
               !docText.isEmpty {
                let docTitle = request.attachedDocumentLabel?.trimmingCharacters(in: .whitespacesAndNewlines)
                let boundedExcerpt = OnDeviceFoundationModelManager.truncatePromptToUtf8Budget(
                    docText,
                    maxBytes: 1_200
                )
                synthesisSnippets.insert(
                    RetrievedEvidenceSnippet(
                        recordId: "attached-document",
                        title: (docTitle?.isEmpty == false ? docTitle! : "Attached Document"),
                        kind: .document,
                        snippet: boundedExcerpt,
                        score: 1.0,
                        egressPolicy: .never,
                        storageTier: .normal,
                        revision: 1,
                        policyVersion: 1
                    ),
                    at: 0
                )
            }
            return synthesisSnippets
        }

        do {
            let systemPrompt = Self.buildSystemPrompt(includeRichSchemaGuide: true, isOnDevice: true)
            let groundedLocalPrompt = buildPromptWithContext(
                userPrompt: userPrompt,
                history: request.conversationHistory,
                evidenceEntries: evidenceTable.allEntries(),
                analyticsResults: analyticsResults,
                attachedImageLabel: request.attachedImageLabel,
                attachedDocumentText: localDocumentText,
                attachedDocumentLabel: request.attachedDocumentLabel,
                maxBytes: onDeviceMaxBytes
            )

            let modelReply: String?
            do {
                modelReply = try await onDeviceManager.generateOnDevice(
                    systemPrompt: systemPrompt,
                    userPrompt: groundedLocalPrompt
                )
            } catch {
                // Frictionless zero-error local execution: catch ANY FoundationModel/generator error
                // and fall back cleanly to deterministic local document/RAG synthesis.
                modelReply = nil
            }

            let hasLocalOnlyPayload = (localDocumentText?.isEmpty == false)
                || request.requiresProtectedRedactionReview
            if (modelReply == nil || modelReply?.isEmpty == true)
                && allowRuntimeFallback
                && onDeviceStatus == .available
                && request.requestedMode == .preferOnDevice
                && !deviceOnlyState.effectiveDeviceOnly
                && !routingService.currentSnapshot.emergencyLocalOnly
                && !effectiveVaultUnlocked
                && !hasLocalOnlyPayload
                && !evidenceSnippets.contains(where: { $0.storageTier == .vault || $0.kind == .secret })
                && isContextStillCurrent(opContext)
                && routingService.currentSnapshot.cloudEnabled {
                await fallbackFromOnDeviceToCloud(
                    request: request,
                    userPrompt: userPrompt,
                    opContext: opContext,
                    startMs: startMs,
                    evidenceSnippets: evidenceSnippets,
                    emit: emit
                )
                return
            }

            let rawText: String
            let resolvedModelLabel: String
            let effectiveFallback: String?

            if let modelReply, !modelReply.isEmpty {
                rawText = modelReply
                resolvedModelLabel = "apple-foundation-models"
                effectiveFallback = routeFallbackReason
            } else {
                let synthesisSnippets = buildSynthesisSnippets()
                rawText = onDeviceManager.synthesizeDeterministicLocalAnswer(
                    userPrompt: userPrompt,
                    evidenceSnippets: synthesisSnippets,
                    analyticsResults: analyticsResults,
                    attachedImageLabel: request.attachedImageLabel
                )
                resolvedModelLabel = "local-deterministic-synthesis"
                effectiveFallback = routeFallbackReason ?? (onDeviceStatus == .available ? "on_device_runtime_deterministic_fallback" : "on_device_deterministic_synthesis")
            }

            let extracted = StructuredOutputValidator.extractAndValidate(
                from: rawText,
                allowedHandles: allowedHandles
            )
            let mergedProposals = Self.mergeRichProposals(
                analyticsResults: analyticsResults,
                modelProposals: extracted.proposals,
                allowedHandles: allowedHandles
            )
            let cleanMarkdown = extracted.cleanMarkdown

            if !cleanMarkdown.isEmpty {
                emit(.partialText(cleanMarkdown))
            }

            let latencyMs = max(0, nowElapsedMsProvider() - startMs)
            let trace = ExecutionTrace(
                requestedMode: request.requestedMode,
                observedSource: .onDevice,
                resolvedModelName: resolvedModelLabel,
                policyEpoch: opContext.policyEpoch,
                deviceOnlyActive: deviceOnlyState.effectiveDeviceOnly,
                permitId: nil,
                localEvidenceCount: evidenceSnippets.count,
                analyticsHandleIds: analyticsResults.map(\.handleId),
                redactionCount: 0,
                webSearchQueries: [],
                latencyMs: latencyMs,
                routeFallbackReason: effectiveFallback,
                sentPromptPreview: ExecutionTrace.deviceOnlySentPromptMessage
            )

            let response = ChatOrchestratorResponse(
                cleanMarkdown: cleanMarkdown,
                richProposals: mergedProposals,
                analyticsResults: analyticsResults,
                evidenceSnippets: evidenceSnippets,
                webCitations: [],
                observedSource: .onDevice,
                trace: trace
            )
            emit(.completed(response))
        } catch {
            // Guaranteed zero-error local completion fallback
            let fallbackText = onDeviceManager.synthesizeDeterministicLocalAnswer(
                userPrompt: userPrompt,
                evidenceSnippets: buildSynthesisSnippets(),
                analyticsResults: analyticsResults,
                attachedImageLabel: request.attachedImageLabel
            )
            if !fallbackText.isEmpty {
                emit(.partialText(fallbackText))
            }
            let latencyMs = max(0, nowElapsedMsProvider() - startMs)
            let trace = ExecutionTrace(
                requestedMode: request.requestedMode,
                observedSource: .onDevice,
                resolvedModelName: "local-deterministic-synthesis",
                policyEpoch: opContext.policyEpoch,
                deviceOnlyActive: deviceOnlyState.effectiveDeviceOnly,
                permitId: nil,
                localEvidenceCount: evidenceSnippets.count,
                analyticsHandleIds: analyticsResults.map(\.handleId),
                redactionCount: 0,
                webSearchQueries: [],
                latencyMs: latencyMs,
                routeFallbackReason: routeFallbackReason ?? "on_device_deterministic_synthesis",
                sentPromptPreview: ExecutionTrace.deviceOnlySentPromptMessage
            )
            let response = ChatOrchestratorResponse(
                cleanMarkdown: fallbackText,
                richProposals: Self.mergeRichProposals(
                    analyticsResults: analyticsResults,
                    modelProposals: [],
                    allowedHandles: allowedHandles
                ),
                analyticsResults: analyticsResults,
                evidenceSnippets: evidenceSnippets,
                webCitations: [],
                observedSource: .onDevice,
                trace: trace
            )
            emit(.completed(response))
        }
    }

    private func executeFirebaseCloudBranch(
        request: ChatTurnRequest,
        modelName: String,
        sanitizedUserPrompt: String,
        rehydrationMap: [String: String],
        redactionCount: Int,
        opContext: OperationContext,
        startMs: Int64,
        routeFallbackReason: String?,
        evidenceTable: EvidenceTable,
        evidenceSnippets: [RetrievedEvidenceSnippet],
        analyticsResults: [AnalyticsResultSummary],
        analyticsRecordPolicies: [RecordPolicy],
        allowedHandles: Set<String>,
        allowRuntimeFallback: Bool = true,
        emit: @Sendable (ChatStreamUpdate) -> Void
    ) async {
        var emittedAnyDelta = false
        do {
            // Double-check every evidence snippet is strictly NORMAL + APPROVED_CLOUD and scrub any residual PII.
            var combinedRehydration = rehydrationMap
            var totalRedactions = redactionCount
            var scrubbedEntries: [OpaqueEvidenceHandle] = []
            var recordPolicies: [RecordPolicy] = analyticsRecordPolicies

            for entry in evidenceTable.allEntries() {
                let snippet = entry.snippet
                guard snippet.storageTier == .normal,
                      snippet.egressPolicy == .approvedCloud,
                      snippet.kind != .secret else {
                    continue
                }
                let policy = try RecordPolicy(
                    storage: .normal,
                    egress: .approvedCloud,
                    sync: .never,
                    version: max(1, snippet.policyVersion)
                )
                recordPolicies.append(policy)

                let scrubbedTitle = RedactionEngine.redact(snippet.title, omissions: request.customRedactionOmissions)
                let scrubbedBody = RedactionEngine.redact(snippet.snippet, omissions: request.customRedactionOmissions)
                totalRedactions += scrubbedTitle.redactions.count + scrubbedBody.redactions.count
                combinedRehydration.merge(scrubbedTitle.rehydrationMap) { first, _ in first }
                combinedRehydration.merge(scrubbedBody.rehydrationMap) { first, _ in first }

                let sanitizedSnippet = RetrievedEvidenceSnippet(
                    recordId: snippet.recordId,
                    title: scrubbedTitle.sanitizedText,
                    kind: snippet.kind,
                    snippet: scrubbedBody.sanitizedText,
                    score: snippet.score,
                    egressPolicy: .approvedCloud,
                    contentHash: snippet.contentHash,
                    attachmentBlobHash: snippet.attachmentBlobHash,
                    attachmentMimeType: snippet.attachmentMimeType,
                    storageTier: .normal,
                    revision: snippet.revision,
                    policyVersion: snippet.policyVersion
                )
                scrubbedEntries.append(
                    OpaqueEvidenceHandle(
                        handle: entry.handle,
                        profileId: entry.profileId,
                        recordId: entry.recordId,
                        revision: entry.revision,
                        policyEpoch: entry.policyEpoch,
                        snippet: sanitizedSnippet
                    )
                )
            }

            let scrubbedHistory = request.conversationHistory.map { turn in
                let r = RedactionEngine.redact(turn, omissions: request.customRedactionOmissions)
                totalRedactions += r.redactions.count
                combinedRehydration.merge(r.rehydrationMap) { first, _ in first }
                return r.sanitizedText
            }

            let outboundMaxBytes = ContractBudgets.chatDraftLimit - 512
            var preparedDocumentText: String?
            var preparedDocumentLabel: String? = request.attachedDocumentLabel

            let promptAlreadyIncludesDocument = request.approvedRedactedPrompt != nil
                && sanitizedUserPrompt.contains("[Document:")
            if !promptAlreadyIncludesDocument,
               let rawDoc = request.attachedDocumentText?.trimmingCharacters(in: .whitespacesAndNewlines),
               !rawDoc.isEmpty {
                let preBoundedDoc = Self.utf8Prefix(rawDoc, maxUtf8Bytes: outboundMaxBytes)
                if request.skipPromptRedactionConfirmation {
                    preparedDocumentText = preBoundedDoc
                } else {
                    let scrubbedDoc = RedactionEngine.redact(
                        preBoundedDoc,
                        omissions: request.customRedactionOmissions
                    )
                    totalRedactions += scrubbedDoc.redactions.count
                    combinedRehydration.merge(scrubbedDoc.rehydrationMap) { first, _ in first }
                    preparedDocumentText = scrubbedDoc.sanitizedText

                    if let rawLabel = request.attachedDocumentLabel?.trimmingCharacters(in: .whitespacesAndNewlines),
                       !rawLabel.isEmpty {
                        let scrubbedLabel = RedactionEngine.redact(
                            rawLabel,
                            omissions: request.customRedactionOmissions
                        )
                        totalRedactions += scrubbedLabel.redactions.count
                        combinedRehydration.merge(scrubbedLabel.rehydrationMap) { first, _ in first }
                        preparedDocumentLabel = scrubbedLabel.sanitizedText
                    }
                }
            }

            let outboundPrompt = buildPromptWithContext(
                userPrompt: sanitizedUserPrompt,
                history: scrubbedHistory,
                evidenceEntries: scrubbedEntries,
                analyticsResults: analyticsResults,
                attachedImageLabel: request.attachedImageLabel,
                attachedDocumentText: preparedDocumentText,
                attachedDocumentLabel: preparedDocumentLabel,
                maxBytes: outboundMaxBytes
            )

            let isApprovedRedactedSend = request.humanConfirmedCloudSend && request.approvedRedactedPrompt != nil
            let systemInstruction = Self.buildSystemPrompt(includeRichSchemaGuide: true, isOnDevice: false)
            let cloudRequest = HybridCloudCallRequest(
                context: opContext,
                modelName: modelName,
                systemInstruction: systemInstruction,
                promptText: outboundPrompt,
                recordPolicies: recordPolicies,
                vaultActive: isApprovedRedactedSend ? false : request.vaultUnlocked,
                humanConfirmed: true,
                attachedImageData: request.attachedImageData,
                attachedImageMimeType: request.attachedImageMimeType
            )

            var permitId: String?
            var rawAccumulated = ""
            var lastEmittedPartial = ""

            for try await event in cloudAdapter.stream(cloudRequest) {
                switch event {
                case .permitAcquired(let id):
                    permitId = id
                case .delta(let delta):
                    if !delta.isEmpty {
                        emittedAnyDelta = true
                    }
                    rawAccumulated = appendChatPreview(previous: rawAccumulated, chunk: delta)
                    let stripped = StructuredOutputValidator.stripStreamingRichFence(rawAccumulated)
                    let rehydratedPartial = RedactionEngine.rehydrate(stripped, map: combinedRehydration)
                    if !rehydratedPartial.isEmpty && rehydratedPartial != lastEmittedPartial {
                        lastEmittedPartial = rehydratedPartial
                        emit(.partialText(rehydratedPartial))
                    }
                }
            }

            guard isContextStillCurrent(opContext), !deviceOnlyState.effectiveDeviceOnly else {
                emit(.failed(SafeError.of(deviceOnlyState.effectiveDeviceOnly ? .policyDenied : .staleOperation)))
                return
            }

            let extracted = StructuredOutputValidator.extractAndValidate(
                from: rawAccumulated,
                allowedHandles: allowedHandles
            )
            let mergedProposals = Self.mergeRichProposals(
                analyticsResults: analyticsResults,
                modelProposals: extracted.proposals,
                allowedHandles: allowedHandles
            )
            let rehydratedMarkdown = RedactionEngine.rehydrate(
                extracted.cleanMarkdown,
                map: combinedRehydration
            )

            let cloudSafeSnippets = evidenceSnippets.filter {
                $0.storageTier == .normal && $0.egressPolicy == .approvedCloud && $0.kind != .secret
            }
            let latencyMs = max(0, nowElapsedMsProvider() - startMs)
            let trace = ExecutionTrace(
                requestedMode: request.requestedMode,
                observedSource: .inCloud,
                resolvedModelName: modelName,
                policyEpoch: opContext.policyEpoch,
                deviceOnlyActive: false,
                permitId: permitId,
                localEvidenceCount: scrubbedEntries.count,
                analyticsHandleIds: analyticsResults.map(\.handleId),
                redactionCount: totalRedactions,
                webSearchQueries: [],
                latencyMs: latencyMs,
                routeFallbackReason: routeFallbackReason,
                sentPromptPreview: outboundPrompt
            )

            let response = ChatOrchestratorResponse(
                cleanMarkdown: rehydratedMarkdown,
                richProposals: mergedProposals,
                analyticsResults: analyticsResults,
                evidenceSnippets: cloudSafeSnippets,
                webCitations: [],
                observedSource: .inCloud,
                trace: trace
            )
            emit(.completed(response))
        } catch {
            let mappedError = SafeInferenceErrorMapper.map(error)
            if allowRuntimeFallback
                && !emittedAnyDelta
                && request.requestedMode == .preferInCloud
                && !request.groundedSearchRequested
                && mappedError.code != .cancelled
                && !Task.isCancelled
                && isContextStillCurrent(opContext) {
                await fallbackFromCloudToOnDevice(
                    request: request,
                    opContext: opContext,
                    startMs: startMs,
                    emit: emit
                )
                return
            }
            emit(.failed(mappedError))
        }
    }

    private func fallbackFromOnDeviceToCloud(
        request: ChatTurnRequest,
        userPrompt: String,
        opContext: OperationContext,
        startMs: Int64,
        evidenceSnippets: [RetrievedEvidenceSnippet],
        emit: @Sendable (ChatStreamUpdate) -> Void
    ) async {
        let trimmedPrompt = userPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        var rehydrationMap: [String: String] = [:]
        var redactionCount = 0
        let outboundUserPrompt: String

        if (request.requiresProtectedRedactionReview || request.protectedContextForRedaction != nil)
            && !request.humanConfirmedCloudSend {
            let combinedForReview = Self.combineProtectedReviewPayload(
                trimmedPrompt: trimmedPrompt,
                protectedContext: request.protectedContextForRedaction,
                attachedDocumentText: request.attachedDocumentText,
                attachedDocumentLabel: request.attachedDocumentLabel
            )
            let redacted = RedactionEngine.redact(
                combinedForReview,
                omissions: request.customRedactionOmissions
            )
            emit(.requiresRedactionApproval(redacted))
            return
        } else if let approvedPrompt = request.approvedRedactedPrompt?.trimmingCharacters(in: .whitespacesAndNewlines),
                  !approvedPrompt.isEmpty {
            let rehydrationSource = Self.combineProtectedReviewPayload(
                trimmedPrompt: trimmedPrompt,
                protectedContext: request.protectedContextForRedaction,
                attachedDocumentText: request.attachedDocumentText,
                attachedDocumentLabel: request.attachedDocumentLabel
            )
            let baseRedaction = RedactionEngine.redact(
                rehydrationSource,
                omissions: request.customRedactionOmissions
            )
            let secondaryScrub = RedactionEngine.redact(
                approvedPrompt,
                omissions: request.customRedactionOmissions
            )
            outboundUserPrompt = secondaryScrub.sanitizedText
            rehydrationMap = baseRedaction.rehydrationMap.merging(secondaryScrub.rehydrationMap) { first, _ in first }
            redactionCount = max(baseRedaction.redactions.count, secondaryScrub.redactions.count)
        } else {
            let promptRedaction = RedactionEngine.redact(
                trimmedPrompt,
                omissions: request.customRedactionOmissions
            )
            if promptRedaction.hasRedactions
                && !request.humanConfirmedCloudSend
                && !request.skipPromptRedactionConfirmation {
                emit(.requiresRedactionApproval(promptRedaction))
                return
            }
            if request.skipPromptRedactionConfirmation && !request.humanConfirmedCloudSend {
                outboundUserPrompt = trimmedPrompt
                rehydrationMap = [:]
                redactionCount = 0
            } else {
                outboundUserPrompt = promptRedaction.hasRedactions ? promptRedaction.sanitizedText : trimmedPrompt
                rehydrationMap = promptRedaction.rehydrationMap
                redactionCount = promptRedaction.redactions.count
            }
        }

        let cloudSafeSnippets = evidenceSnippets.filter {
            $0.storageTier == .normal && $0.egressPolicy == .approvedCloud && $0.kind != .secret
        }
        let cloudEvidenceTable = EvidenceTable(
            profileId: opContext.profileId,
            policyEpoch: opContext.policyEpoch
        )
        for snippet in cloudSafeSnippets {
            cloudEvidenceTable.register(snippet)
        }

        let classification = LocalRequestClassifier.classify(
            prompt: trimmedPrompt,
            hasCsvContext: false,
            vaultUnlocked: false
        )
        let cloudComputed = computeLocalCsvAnalyticsIfApplicable(
            classification: classification,
            retrievedSnippets: cloudSafeSnippets,
            profileId: opContext.profileId,
            scope: .cloudEligible,
            context: opContext,
            evidenceTable: cloudEvidenceTable
        )

        var cloudAllowedHandles = Set<String>()
        for entry in cloudEvidenceTable.allEntries() {
            cloudAllowedHandles.insert(entry.handle)
        }
        for summary in cloudComputed.summaries {
            cloudAllowedHandles.insert(summary.handleId)
        }

        let cloudModelName = RoutePolicyEngine.selectCloudModel(
            remoteSnapshot: routingService.currentSnapshot,
            targetModelOverride: request.targetModelOverride,
            classification: classification
        )

        emit(.started(mode: .inCloud))
        await executeFirebaseCloudBranch(
            request: request,
            modelName: cloudModelName,
            sanitizedUserPrompt: outboundUserPrompt,
            rehydrationMap: rehydrationMap,
            redactionCount: redactionCount,
            opContext: opContext,
            startMs: startMs,
            routeFallbackReason: "on_device_runtime_cloud_fallback",
            evidenceTable: cloudEvidenceTable,
            evidenceSnippets: cloudSafeSnippets,
            analyticsResults: cloudComputed.summaries,
            analyticsRecordPolicies: cloudComputed.policies,
            allowedHandles: cloudAllowedHandles,
            allowRuntimeFallback: false,
            emit: emit
        )
    }

    private func fallbackFromCloudToOnDevice(
        request: ChatTurnRequest,
        opContext: OperationContext,
        startMs: Int64,
        emit: @Sendable (ChatStreamUpdate) -> Void
    ) async {
        let effectiveVaultUnlocked = request.vaultUnlocked || request.allowProtectedSecretsForLocalAi
        let rawTrimmed = request.userPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedPrompt = OnDeviceFoundationModelManager.truncatePromptToUtf8Budget(
            rawTrimmed.isEmpty ? "Summarize workspace." : rawTrimmed,
            maxBytes: ContractBudgets.chatDraftLimit
        )
        let classification = LocalRequestClassifier.classify(
            prompt: trimmedPrompt,
            hasCsvContext: false,
            vaultUnlocked: effectiveVaultUnlocked
        )
        let localEvidenceTable = EvidenceTable(
            profileId: opContext.profileId,
            policyEpoch: opContext.policyEpoch
        )
        let localSnippets = performScopedSearch(
            prompt: trimmedPrompt,
            classification: classification,
            profileId: opContext.profileId,
            scope: .localRead,
            includeVault: effectiveVaultUnlocked,
            includeProtectedSecrets: request.allowProtectedSecretsForLocalAi,
            evidenceTable: localEvidenceTable
        )
        let localComputed = computeLocalCsvAnalyticsIfApplicable(
            classification: classification,
            retrievedSnippets: localSnippets,
            profileId: opContext.profileId,
            scope: .localRead,
            context: opContext,
            evidenceTable: localEvidenceTable
        )

        var localAllowedHandles = Set<String>()
        for entry in localEvidenceTable.allEntries() {
            localAllowedHandles.insert(entry.handle)
        }
        for summary in localComputed.summaries {
            localAllowedHandles.insert(summary.handleId)
        }

        emit(.started(mode: .onDevice))
        await executeOnDeviceBranch(
            request: request,
            userPrompt: trimmedPrompt,
            opContext: opContext,
            startMs: startMs,
            onDeviceStatus: onDeviceManager.currentStatus(),
            routeFallbackReason: "cloud_unavailable_on_device_fallback",
            evidenceTable: localEvidenceTable,
            evidenceSnippets: localSnippets,
            analyticsResults: localComputed.summaries,
            allowedHandles: localAllowedHandles,
            allowRuntimeFallback: false,
            emit: emit
        )
    }

    private func executeGroundedSearchBranch(
        request: ChatTurnRequest,
        modelName: String,
        sanitizedPublicPrompt: String,
        urlContextUrls: [String] = [],
        rehydrationMap: [String: String],
        redactionCount: Int,
        opContext: OperationContext,
        startMs: Int64,
        routeFallbackReason: String?,
        allowedHandles: Set<String>,
        emit: @Sendable (ChatStreamUpdate) -> Void
    ) async {
        do {
            let boundedPublicPrompt = Self.utf8Prefix(
                sanitizedPublicPrompt,
                maxUtf8Bytes: PublicQuestionGuard.maxQuestionUtf8Bytes
            )
            let systemInstruction = Self.buildSystemPrompt(includeRichSchemaGuide: true, isOnDevice: false)

            let groundedRequest = GroundedSearchRequest(
                context: opContext,
                modelName: modelName,
                systemInstruction: systemInstruction,
                publicPrompt: boundedPublicPrompt,
                omissions: request.customRedactionOmissions,
                recordPolicies: [],
                vaultActive: request.vaultUnlocked,
                humanConfirmed: true,
                urlContextUrls: urlContextUrls
            )

            var permitId: String?
            var rawAccumulated = ""
            var lastEmittedPartial = ""
            var webQueries: [String] = []
            var webCitations: [GroundedWebCitation] = []

            for try await event in groundedAdapter.stream(groundedRequest) {
                switch event {
                case .permitAcquired(let id):
                    permitId = id
                case .delta(let delta):
                    rawAccumulated = appendChatPreview(previous: rawAccumulated, chunk: delta)
                    let stripped = StructuredOutputValidator.stripStreamingRichFence(rawAccumulated)
                    let rehydratedPartial = RedactionEngine.rehydrate(stripped, map: rehydrationMap)
                    if !rehydratedPartial.isEmpty && rehydratedPartial != lastEmittedPartial {
                        lastEmittedPartial = rehydratedPartial
                        emit(.partialText(rehydratedPartial))
                    }
                case .groundingMetadata(let queries, let citations):
                    webQueries = queries
                    webCitations = citations
                }
            }

            guard isContextStillCurrent(opContext), !deviceOnlyState.effectiveDeviceOnly else {
                emit(.failed(SafeError.of(deviceOnlyState.effectiveDeviceOnly ? .policyDenied : .staleOperation)))
                return
            }

            let extracted = StructuredOutputValidator.extractAndValidate(
                from: rawAccumulated,
                allowedHandles: allowedHandles
            )
            let rehydratedMarkdown = RedactionEngine.rehydrate(
                extracted.cleanMarkdown,
                map: rehydrationMap
            )

            let latencyMs = max(0, nowElapsedMsProvider() - startMs)
            let trace = ExecutionTrace(
                requestedMode: request.requestedMode,
                observedSource: .inCloud,
                resolvedModelName: modelName,
                policyEpoch: opContext.policyEpoch,
                deviceOnlyActive: false,
                permitId: permitId,
                localEvidenceCount: 0,
                analyticsHandleIds: [],
                redactionCount: redactionCount,
                webSearchQueries: webQueries,
                latencyMs: latencyMs,
                routeFallbackReason: routeFallbackReason,
                sentPromptPreview: boundedPublicPrompt
            )

            let response = ChatOrchestratorResponse(
                cleanMarkdown: rehydratedMarkdown,
                richProposals: extracted.proposals,
                analyticsResults: [],
                evidenceSnippets: [],
                webCitations: webCitations,
                observedSource: .inCloud,
                trace: trace
            )
            emit(.completed(response))
        } catch {
            emit(.failed(SafeInferenceErrorMapper.map(error)))
        }
    }

    // MARK: - Retrieval, Local Analytics & Prompt Builders

    private func performScopedSearch(
        prompt: String,
        classification: LocalPromptClassification,
        profileId: String,
        scope: RetrievalScope,
        includeVault: Bool,
        includeProtectedSecrets: Bool = false,
        evidenceTable: EvidenceTable
    ) -> [RetrievedEvidenceSnippet] {
        var collected: [RetrievedEvidenceSnippet] = []
        var seenIds = Set<String>()
        let allowLocalSecrets = (scope == .localRead) && includeProtectedSecrets

        func appendVerified(_ candidates: [RetrievedEvidenceSnippet]) {
            for item in candidates {
                if !allowLocalSecrets {
                    guard item.kind != .secret else { continue }
                }
                if scope == .cloudEligible {
                    guard item.storageTier == .normal
                        && item.egressPolicy == .approvedCloud
                        && item.kind != .secret else {
                        continue
                    }
                }
                if seenIds.insert(item.recordId).inserted {
                    evidenceTable.register(item)
                    collected.append(item)
                }
            }
        }

        // Primary query using extracted keywords or full prompt
        let keywordQuery = classification.searchKeywords.joined(separator: " ")
        let primaryQuery = keywordQuery.isEmpty ? prompt : keywordQuery
        if scope == .localRead {
            if let tiered = try? retrieval.retrieveTiered(
                query: primaryQuery,
                profileId: profileId,
                includeVault: includeVault,
                includeProtectedSecrets: allowLocalSecrets,
                limit: Self.maxEvidenceSnippetsInPrompt
            ) {
                appendVerified(tiered.allLocalSnippets)
            }
        } else if let hits = try? retrieval.retrieve(
            query: primaryQuery,
            profileId: profileId,
            scope: scope,
            includeVault: false,
            includeProtectedSecrets: false,
            limit: Self.maxEvidenceSnippetsInPrompt
        ) {
            appendVerified(hits)
        }

        // Fallback to individual high-signal keywords when multi-word FTS returns empty
        if collected.isEmpty && classification.searchKeywords.count > 1 {
            let promptIsBroadOverview = ScopedRetrieval.isBroadWorkspaceOverviewQuery(prompt)
            let candidateTerms = classification.searchKeywords.filter { term in
                promptIsBroadOverview || !ScopedRetrieval.isBroadWorkspaceOverviewQuery(term)
            }
            let sortedTerms = candidateTerms.sorted { $0.count > $1.count }.prefix(3)
            for term in sortedTerms {
                if collected.count >= Self.maxEvidenceSnippetsInPrompt { break }
                if let termHits = try? retrieval.retrieve(
                    query: term,
                    profileId: profileId,
                    scope: scope,
                    includeVault: includeVault,
                    includeProtectedSecrets: allowLocalSecrets,
                    limit: Self.maxEvidenceSnippetsInPrompt
                ) {
                    appendVerified(termHits)
                }
            }
        }

        return Array(collected.prefix(Self.maxEvidenceSnippetsInPrompt))
    }

    private func computeLocalCsvAnalyticsIfApplicable(
        classification: LocalPromptClassification,
        retrievedSnippets: [RetrievedEvidenceSnippet],
        profileId: String,
        scope: RetrievalScope,
        context: OperationContext,
        evidenceTable: EvidenceTable
    ) -> (summaries: [AnalyticsResultSummary], policies: [RecordPolicy]) {
        let hasMatchedDataset = retrievedSnippets.contains {
            $0.kind == .dataset
                || $0.attachmentMimeType == "text/csv"
                || $0.attachmentMimeType == "text/tab-separated-values"
        }

        guard hasMatchedDataset || classification.needsAnalytics || classification.requestsVisualArtifact else {
            return ([], [])
        }

        var candidateRecordIds: [String] = []
        var seenIds = Set<String>()

        for snippet in retrievedSnippets where snippet.storageTier == .normal {
            if snippet.kind == .dataset
                || snippet.attachmentMimeType == "text/csv"
                || snippet.attachmentMimeType == "text/tab-separated-values" {
                if seenIds.insert(snippet.recordId).inserted {
                    candidateRecordIds.append(snippet.recordId)
                }
            }
        }

        // If user asked for analytics/numbers/charts/tables and FTS did not match the dataset title directly,
        // inspect active workspace dataset records strictly within the allowed retrieval scope.
        if candidateRecordIds.isEmpty && (classification.needsAnalytics || classification.requestsVisualArtifact) {
            let candidateRecords: [NormalRecordEntity]
            if scope == .cloudEligible {
                candidateRecords = (try? database.listCloudEligibleNormalRecords(profileId: profileId)) ?? []
            } else {
                candidateRecords = (try? database.listNormalRecords(profileId: profileId)) ?? []
            }
            for rec in candidateRecords {
                guard rec.state == .active && rec.kind != .secret else { continue }
                if scope == .cloudEligible && (rec.storageTier != .normal || rec.egressPolicy != .approvedCloud) {
                    continue
                }
                if rec.kind == .dataset
                    || rec.attachmentMimeType == "text/csv"
                    || rec.attachmentMimeType == "text/tab-separated-values" {
                    if seenIds.insert(rec.id).inserted {
                        candidateRecordIds.append(rec.id)
                    }
                }
            }
        }

        var summaries: [AnalyticsResultSummary] = []
        var policies: [RecordPolicy] = []

        for recordId in candidateRecordIds.prefix(Self.maxAnalyticsDatasetsPerTurn) {
            let result = toolRegistry.dispatch(
                toolName: BoundedToolName.analyzeCsvDataset.rawValue,
                arguments: ["recordId": recordId],
                context: context,
                scope: scope,
                includeVault: false,
                evidenceTable: evidenceTable
            )
            if case .success(let output) = result, let summary = output.analyticsSummary {
                summaries.append(summary)
                if let rec = try? database.getNormalRecord(id: recordId, profileId: profileId) {
                    policies.append(rec.recordPolicy)
                }
            }
        }

        // Also support in-RAM Vault CSV snippets when running locally with Vault unlocked
        if scope == .localRead {
            for snippet in retrievedSnippets where snippet.storageTier == .vault && snippet.kind == .dataset {
                guard summaries.count < Self.maxAnalyticsDatasetsPerTurn else { break }
                let seed = String(snippet.recordId.replacingOccurrences(of: "-", with: "").prefix(12))
                let handleId = "res_vault_\(seed)_r\(snippet.revision)"
                if let vaultSummary = try? DeterministicAnalyticsEngine.analyze(
                    csvText: snippet.snippet,
                    title: snippet.title,
                    handleId: handleId
                ) {
                    evidenceTable.registerAnalyticsResult(vaultSummary)
                    summaries.append(vaultSummary)
                }
            }
        }

        return (summaries, policies)
    }

    private func buildPromptWithContext(
        userPrompt: String,
        history: [String],
        evidenceEntries: [OpaqueEvidenceHandle],
        analyticsResults: [AnalyticsResultSummary],
        attachedImageLabel: String?,
        attachedDocumentText: String? = nil,
        attachedDocumentLabel: String? = nil,
        maxBytes: Int
    ) -> String {
        var leadingSections: [String] = []

        if !analyticsResults.isEmpty {
            var analyticsLines = ["[Deterministic Local Decimal Analytics]"]
            for summary in analyticsResults {
                let metricsPairs = summary.metrics
                    .sorted { $0.key < $1.key }
                    .prefix(12)
                    .map { "\($0.key)=\($0.value)" }
                    .joined(separator: ", ")
                analyticsLines.append("- Handle `\(summary.handleId)` (\(summary.title)): \(metricsPairs)")
            }
            leadingSections.append(analyticsLines.joined(separator: "\n"))
        }

        if !evidenceEntries.isEmpty {
            var evidenceLines = ["[Grounded Workspace Evidence]"]
            for entry in evidenceEntries.prefix(Self.maxEvidenceSnippetsInPrompt) {
                let cleanTitle = SafeContentPolicy.stripHtmlAndScripts(entry.snippet.title)
                    .replacingOccurrences(of: "\n", with: " ")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                let cleanBody = SafeContentPolicy.stripHtmlAndScripts(entry.snippet.snippet)
                    .replacingOccurrences(of: "\n", with: " ")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                let clippedBody = String(cleanBody.prefix(Self.maxSnippetCharsInPrompt))
                evidenceLines.append("- [\(entry.handle)] \(cleanTitle): \(clippedBody)")
            }
            leadingSections.append(evidenceLines.joined(separator: "\n"))
        }

        let hasDocument = (attachedDocumentText?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
        let historyCharCap = min(
            Self.maxHistoryCharsInPrompt,
            max(512, hasDocument ? (maxBytes / 6) : (maxBytes / 2))
        )
        if !history.isEmpty {
            let cappedHistory = Self.capHistory(history, maxChars: historyCharCap)
            if !cappedHistory.isEmpty {
                leadingSections.append("[Recent Conversation]\n\(cappedHistory)")
            }
        }

        let boundedPrompt = hasDocument
            ? Self.utf8Prefix(userPrompt, maxUtf8Bytes: max(256, maxBytes / 2))
            : userPrompt
        var userLine = boundedPrompt
        if let label = attachedImageLabel?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty {
            let cleanLabel = SafeContentPolicy.stripHtmlAndScripts(label)
            userLine = "[Attached Image: \(cleanLabel)]\n\(boundedPrompt)"
        }

        var sections = leadingSections
        if let rawDoc = attachedDocumentText?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawDoc.isEmpty {
            let cleanDocLabel: String
            if let docLabel = attachedDocumentLabel?.trimmingCharacters(in: .whitespacesAndNewlines),
               !docLabel.isEmpty {
                let stripped = SafeContentPolicy.stripHtmlAndScripts(docLabel)
                    .replacingOccurrences(of: "\n", with: " ")
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                cleanDocLabel = stripped.isEmpty ? "Attachment" : stripped
            } else {
                cleanDocLabel = "Attachment"
            }
            let preTruncatedDoc = Self.utf8Prefix(rawDoc, maxUtf8Bytes: max(4_096, maxBytes * 2))
            let cleanDocBody = SafeContentPolicy.stripHtmlAndScripts(preTruncatedDoc)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if !cleanDocBody.isEmpty {
                let header = "[Attached Document: \(cleanDocLabel)]\n"
                var effectiveLeading = leadingSections
                var baseWithoutDoc = (effectiveLeading + [userLine]).joined(separator: "\n\n")
                var availableForDoc = maxBytes - baseWithoutDoc.utf8.count - header.utf8.count - 8
                if availableForDoc < 256 && !effectiveLeading.isEmpty {
                    // Ensure attached documents always retain room in the prompt budget even alongside rich workspace history.
                    effectiveLeading = Array(effectiveLeading.prefix(1))
                    sections = effectiveLeading
                    baseWithoutDoc = (effectiveLeading + [userLine]).joined(separator: "\n\n")
                    availableForDoc = maxBytes - baseWithoutDoc.utf8.count - header.utf8.count - 8
                }
                if availableForDoc < 128 && !effectiveLeading.isEmpty {
                    effectiveLeading = []
                    sections = []
                    baseWithoutDoc = userLine
                    availableForDoc = maxBytes - baseWithoutDoc.utf8.count - header.utf8.count - 8
                }
                if availableForDoc >= 64 {
                    let boundedDoc = Self.utf8Prefix(cleanDocBody, maxUtf8Bytes: availableForDoc)
                    if !boundedDoc.isEmpty {
                        sections.append("\(header)\(boundedDoc)")
                    }
                }
            }
        }

        sections.append(userLine)

        let assembled = sections.joined(separator: "\n\n")
        if assembled.utf8.count <= maxBytes {
            return assembled
        }
        return Self.utf8Prefix(assembled, maxUtf8Bytes: max(256, maxBytes))
    }

    private static func composeLocalDocumentPayload(
        attachedDocumentText: String?,
        protectedContext: String?,
        maxUtf8Bytes: Int
    ) -> String? {
        var parts: [String] = []
        if let doc = attachedDocumentText?.trimmingCharacters(in: .whitespacesAndNewlines), !doc.isEmpty {
            parts.append(utf8Prefix(doc, maxUtf8Bytes: maxUtf8Bytes))
        }
        if let ctx = protectedContext?.trimmingCharacters(in: .whitespacesAndNewlines), !ctx.isEmpty {
            parts.append(utf8Prefix(ctx, maxUtf8Bytes: maxUtf8Bytes))
        }
        guard !parts.isEmpty else { return nil }
        return utf8Prefix(parts.joined(separator: "\n\n"), maxUtf8Bytes: maxUtf8Bytes)
    }

    private static func combineProtectedReviewPayload(
        trimmedPrompt: String,
        protectedContext: String?,
        attachedDocumentText: String?,
        attachedDocumentLabel: String?
    ) -> String {
        var combined = trimmedPrompt
        if let protectedCtx = protectedContext, !protectedCtx.isEmpty {
            combined += "\n\n[Context Excerpt]\n\(protectedCtx)"
        }
        if let docText = attachedDocumentText, !docText.isEmpty {
            let resolvedLabel = attachedDocumentLabel ?? "Attachment"
            combined += "\n\n[Document: \(resolvedLabel)]\n\(String(docText.prefix(6_000)))"
        }
        return combined
    }

    private static func utf8Prefix(_ text: String, maxUtf8Bytes: Int) -> String {
        guard maxUtf8Bytes > 0, !text.isEmpty else { return "" }
        if text.utf8.count <= maxUtf8Bytes {
            return text
        }
        var result = ""
        result.reserveCapacity(min(text.count, maxUtf8Bytes))
        var usedBytes = 0
        for ch in text {
            let chBytes = String(ch).utf8.count
            if usedBytes + chBytes > maxUtf8Bytes {
                break
            }
            result.append(ch)
            usedBytes += chBytes
        }
        return result
    }

    private static func buildSystemPrompt(includeRichSchemaGuide: Bool, isOnDevice: Bool) -> String {
        let base = isOnDevice
            ? "You are VaultLens, a privacy-first local AI assistant running strictly on-device. Ground every claim in the provided workspace evidence and exact Decimal analytics handles (`res_*`, `ev_*`) without inventing figures."
            : "You are VaultLens, a grounded analytical assistant. Cite provided opaque handles (`ev_*`, `res_*`), respect redacted placeholders such as `[EMAIL_1]` verbatim so the device can rehydrate them locally, and never fabricate exact metrics."
        guard includeRichSchemaGuide else { return base }
        return "\(base)\n\n\(RICH_RESPONSE_SCHEMA_GUIDE)"
    }

    private static func mergeRichProposals(
        analyticsResults: [AnalyticsResultSummary],
        modelProposals: [RichResponseProposal],
        allowedHandles: Set<String>
    ) -> [RichResponseProposal] {
        var combined: [RichResponseProposal] = []
        for summary in analyticsResults {
            combined.append(contentsOf: summary.richBlocks)
        }
        combined.append(contentsOf: modelProposals)
        return StructuredOutputValidator.filterValidProposals(combined, allowedHandles: allowedHandles)
    }

    private static func capHistory(_ history: [String], maxChars: Int) -> String {
        guard !history.isEmpty, maxChars > 0 else { return "" }
        var keptReversed: [String] = []
        var remaining = maxChars
        for turn in history.suffix(6).reversed() {
            let trimmed = turn.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { continue }
            if trimmed.count <= remaining {
                keptReversed.append(trimmed)
                remaining -= (trimmed.count + 1)
            } else if keptReversed.isEmpty {
                keptReversed.append(String(trimmed.prefix(remaining)))
                break
            } else {
                break
            }
        }
        return keptReversed.reversed().joined(separator: "\n")
    }

    private func isContextStillCurrent(_ context: OperationContext) -> Bool {
        let state = epochStore.snapshot()
        return context.isCurrent(
            activeEpoch: state.epoch,
            activeProfileId: state.profileId,
            nowElapsedMs: nowElapsedMsProvider(),
            cancelled: Task.isCancelled
        )
    }
}
