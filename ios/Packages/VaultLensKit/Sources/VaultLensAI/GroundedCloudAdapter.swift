import Foundation
import VaultLensContracts
import VaultLensPolicy

public struct GroundedSearchRequest: Sendable, Equatable {
    public let context: OperationContext
    public let modelName: String
    public let systemInstruction: String?
    public let publicPrompt: String
    public let omissions: [String]
    public let recordPolicies: [RecordPolicy]
    public let vaultActive: Bool
    public let humanConfirmed: Bool

    public init(
        context: OperationContext,
        modelName: String,
        systemInstruction: String? = nil,
        publicPrompt: String,
        omissions: [String] = [],
        recordPolicies: [RecordPolicy] = [],
        vaultActive: Bool = false,
        humanConfirmed: Bool = true
    ) {
        self.context = context
        self.modelName = modelName
        self.systemInstruction = systemInstruction
        self.publicPrompt = publicPrompt
        self.omissions = omissions
        self.recordPolicies = recordPolicies
        self.vaultActive = vaultActive
        self.humanConfirmed = humanConfirmed
    }
}

public struct GroundedSearchResult: Sendable, Equatable {
    public let text: String
    public let webSearchQueries: [String]
    public let citations: [GroundedWebCitation]
    public let permitId: String
    public let allowLocalIndexing: Bool

    public init(
        text: String,
        webSearchQueries: [String],
        citations: [GroundedWebCitation],
        permitId: String,
        allowLocalIndexing: Bool = false
    ) {
        self.text = text
        self.webSearchQueries = webSearchQueries
        self.citations = citations
        self.permitId = permitId
        self.allowLocalIndexing = allowLocalIndexing
    }
}

public enum GroundedStreamEvent: Sendable, Equatable {
    case permitAcquired(permitId: String)
    case delta(String)
    case groundingMetadata(queries: [String], citations: [GroundedWebCitation])
}

/// Policy-gated Google Search grounding adapter.
/// Enforces:
/// 1. `PublicQuestionGuard` public-safety check before outbound transmission
/// 2. `NetworkAdmissionBroker` `.groundedSearch` permit acquisition + mid-stream verification + `defer` release
/// 3. Strict URL filtering via `SafeContentPolicy.isSafeUrl(..., allowInternalSource: false)` on every `GroundedWebCitation`.
public final class GroundedCloudAdapter: @unchecked Sendable {
    public let broker: NetworkAdmissionBroker
    public let transport: CloudTransportClient

    public init(
        broker: NetworkAdmissionBroker,
        transport: CloudTransportClient = FirebaseAiLogicTransportClient()
    ) {
        self.broker = broker
        self.transport = transport
    }

    public func query(_ request: GroundedSearchRequest) async throws -> GroundedSearchResult {
        let normalizedPrompt = try validateGroundedPreFlight(request)

        let effectRequest = EffectRequest(
            kind: .groundedSearch,
            context: request.context,
            recordPolicies: request.recordPolicies,
            vaultActive: request.vaultActive,
            humanConfirmed: request.humanConfirmed,
            payloadBytes: normalizedPrompt.utf8.count
        )

        let permit = try broker.acquirePermit(effectRequest)
        defer { broker.releasePermit(permit) }

        try broker.verifyActive(permit)
        if Task.isCancelled {
            throw SafeError.of(.cancelled)
        }

        let response = try await transport.generate(
            modelName: request.modelName,
            systemInstruction: request.systemInstruction,
            promptText: normalizedPrompt,
            attachedImageData: nil,
            attachedImageMimeType: nil,
            enableGoogleSearch: true
        )

        if Task.isCancelled {
            throw SafeError.of(.cancelled)
        }
        try broker.verifyActive(permit)

        let safeCitations = Self.filterAndDeduplicateCitations(response.citations)
        let cleanQueries = Self.deduplicateQueries(response.webSearchQueries)

        return GroundedSearchResult(
            text: response.text,
            webSearchQueries: cleanQueries,
            citations: safeCitations,
            permitId: permit.permitId,
            allowLocalIndexing: false
        )
    }

    public func stream(_ request: GroundedSearchRequest) -> AsyncThrowingStream<GroundedStreamEvent, Error> {
        AsyncThrowingStream { [self] continuation in
            let task = Task { [self] in
                do {
                    let normalizedPrompt = try self.validateGroundedPreFlight(request)

                    let effectRequest = EffectRequest(
                        kind: .groundedSearch,
                        context: request.context,
                        recordPolicies: request.recordPolicies,
                        vaultActive: request.vaultActive,
                        humanConfirmed: request.humanConfirmed,
                        payloadBytes: normalizedPrompt.utf8.count
                    )

                    let permit = try self.broker.acquirePermit(effectRequest)
                    defer { self.broker.releasePermit(permit) }

                    try self.broker.verifyActive(permit)
                    if Task.isCancelled {
                        throw SafeError.of(.cancelled)
                    }

                    continuation.yield(.permitAcquired(permitId: permit.permitId))

                    var buffered = ""
                    var collectedQueries: [String] = []
                    var seenQueries = Set<String>()
                    var collectedCitations: [GroundedWebCitation] = []
                    var seenUris = Set<String>()

                    let upstream = self.transport.stream(
                        modelName: request.modelName,
                        systemInstruction: request.systemInstruction,
                        promptText: normalizedPrompt,
                        attachedImageData: nil,
                        attachedImageMimeType: nil,
                        enableGoogleSearch: true
                    )

                    for try await chunk in upstream {
                        if Task.isCancelled {
                            throw SafeError.of(.cancelled)
                        }
                        try self.broker.verifyActive(permit)

                        if !chunk.textDelta.isEmpty {
                            let nextBuffered = appendChatPreview(previous: buffered, chunk: chunk.textDelta)
                            if nextBuffered.count > buffered.count {
                                let startIdx = nextBuffered.index(nextBuffered.startIndex, offsetBy: buffered.count)
                                let boundedDelta = String(nextBuffered[startIdx...])
                                buffered = nextBuffered
                                continuation.yield(.delta(boundedDelta))
                            }
                        }

                        var addedMeta = false
                        for q in chunk.webSearchQueries {
                            let trimmed = q.trimmingCharacters(in: .whitespacesAndNewlines)
                            if !trimmed.isEmpty, seenQueries.insert(trimmed).inserted {
                                collectedQueries.append(trimmed)
                                addedMeta = true
                            }
                        }
                        for c in chunk.citations {
                            if SafeContentPolicy.isSafeUrl(c.uri, allowInternalSource: false),
                               seenUris.insert(c.uri).inserted {
                                collectedCitations.append(c)
                                addedMeta = true
                            }
                        }
                        if addedMeta {
                            continuation.yield(.groundingMetadata(queries: collectedQueries, citations: collectedCitations))
                        }
                    }

                    if Task.isCancelled {
                        throw SafeError.of(.cancelled)
                    }
                    try self.broker.verifyActive(permit)
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: SafeInferenceErrorMapper.map(error))
                }
            }

            continuation.onTermination = { _ in
                task.cancel()
            }
        }
    }

    private func validateGroundedPreFlight(_ request: GroundedSearchRequest) throws -> String {
        guard CloudModelAllowlist.isAllowed(request.modelName) else {
            throw SafeError.of(.invalidInput)
        }
        let normalized = request.publicPrompt.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !normalized.isEmpty else {
            throw SafeError.of(.invalidInput)
        }
        if normalized.utf8.count > PublicQuestionGuard.maxQuestionUtf8Bytes {
            throw SafeError.of(.quota)
        }
        guard PublicQuestionGuard.isPublicQuestionValid(
            normalized,
            omissions: request.omissions,
            maxUtf8Bytes: PublicQuestionGuard.maxQuestionUtf8Bytes,
            allowPublicHttpsUrls: true
        ) else {
            throw SafeError.of(.policyDenied)
        }
        return normalized
    }

    internal static func filterAndDeduplicateCitations(_ candidates: [GroundedWebCitation]) -> [GroundedWebCitation] {
        var seen = Set<String>()
        var safe: [GroundedWebCitation] = []
        for c in candidates {
            guard let verified = GroundedWebCitation.makeSafe(
                id: c.id,
                title: c.title,
                rawUri: c.uri,
                domain: c.domain
            ),
                  seen.insert(verified.uri).inserted else {
                continue
            }
            safe.append(verified)
        }
        return safe
    }

    internal static func deduplicateQueries(_ queries: [String]) -> [String] {
        var seen = Set<String>()
        var result: [String] = []
        for q in queries {
            let trimmed = q.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty, seen.insert(trimmed).inserted {
                result.append(trimmed)
            }
        }
        return result
    }
}
