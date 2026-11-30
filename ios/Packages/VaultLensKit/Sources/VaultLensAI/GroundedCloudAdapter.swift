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
    public let urlContextUrls: [String]

    public init(
        context: OperationContext,
        modelName: String,
        systemInstruction: String? = nil,
        publicPrompt: String,
        omissions: [String] = [],
        recordPolicies: [RecordPolicy] = [],
        vaultActive: Bool = false,
        humanConfirmed: Bool = true,
        urlContextUrls: [String] = []
    ) {
        self.context = context
        self.modelName = modelName
        self.systemInstruction = systemInstruction
        self.publicPrompt = publicPrompt
        self.omissions = omissions
        self.recordPolicies = recordPolicies
        self.vaultActive = vaultActive
        self.humanConfirmed = humanConfirmed
        self.urlContextUrls = urlContextUrls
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

/// Policy-gated Google Search and public URL context grounding adapter.
/// Enforces:
/// 1. `PublicQuestionGuard` public-safety check before outbound transmission
/// 2. `UrlContextGrounding` public HTTPS link verification when `urlContextUrls` is provided
/// 3. `NetworkAdmissionBroker` `.groundedSearch` permit acquisition + mid-stream verification + `defer` release
/// 4. Strict URL filtering via `SafeContentPolicy.isSafeUrl(..., allowInternalSource: false)` (`https://` only) on every `GroundedWebCitation`.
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
        let prepared = try prepareGroundedExecution(request)

        let effectRequest = EffectRequest(
            kind: .groundedSearch,
            context: request.context,
            recordPolicies: request.recordPolicies,
            vaultActive: request.vaultActive,
            humanConfirmed: request.humanConfirmed,
            payloadBytes: prepared.outboundPrompt.utf8.count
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
            promptText: prepared.outboundPrompt,
            attachedImageData: nil,
            attachedImageMimeType: nil,
            enableGoogleSearch: true
        )

        if Task.isCancelled {
            throw SafeError.of(.cancelled)
        }
        try broker.verifyActive(permit)

        let safeCitations = Self.filterAndDeduplicateCitations(
            response.citations + prepared.urlContextCitations
        )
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
                    let prepared = try self.prepareGroundedExecution(request)

                    let effectRequest = EffectRequest(
                        kind: .groundedSearch,
                        context: request.context,
                        recordPolicies: request.recordPolicies,
                        vaultActive: request.vaultActive,
                        humanConfirmed: request.humanConfirmed,
                        payloadBytes: prepared.outboundPrompt.utf8.count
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
                        promptText: prepared.outboundPrompt,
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
                            if let verified = GroundedWebCitation.makeSafe(
                                id: c.id,
                                title: c.title,
                                rawUri: c.uri,
                                domain: c.domain
                            ),
                               verified.uri.lowercased().hasPrefix("https://"),
                               seenUris.insert(verified.uri).inserted {
                                collectedCitations.append(verified)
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

                    var mergedUrlContextCitation = false
                    for c in prepared.urlContextCitations {
                        if c.uri.lowercased().hasPrefix("https://"),
                           SafeContentPolicy.isSafeUrl(c.uri, allowInternalSource: false),
                           seenUris.insert(c.uri).inserted {
                            collectedCitations.append(c)
                            mergedUrlContextCitation = true
                        }
                    }
                    if mergedUrlContextCitation {
                        continuation.yield(.groundingMetadata(queries: collectedQueries, citations: collectedCitations))
                    }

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

    // MARK: - Pre-Flight Validation & Citation Helpers

    private struct PreparedGroundedExecution {
        let outboundPrompt: String
        let safeContextUrls: [URL]
        let urlContextCitations: [GroundedWebCitation]
    }

    private func prepareGroundedExecution(_ request: GroundedSearchRequest) throws -> PreparedGroundedExecution {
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

        let safeContextUrls = Self.resolveSafeUrlContextUrls(request.urlContextUrls)

        if safeContextUrls.isEmpty {
            guard PublicQuestionGuard.isPublicQuestionValid(
                normalized,
                omissions: request.omissions,
                maxUtf8Bytes: PublicQuestionGuard.maxQuestionUtf8Bytes,
                allowPublicHttpsUrls: true
            ) else {
                throw SafeError.of(.policyDenied)
            }
        } else {
            guard Self.isPromptValidWithVerifiedUrlContext(
                normalized,
                verifiedUrls: safeContextUrls,
                omissions: request.omissions
            ) else {
                throw SafeError.of(.policyDenied)
            }
        }

        let outboundPrompt: String
        if safeContextUrls.isEmpty {
            outboundPrompt = normalized
        } else {
            let directive = UrlContextGrounding.buildUrlContextPromptPrefix(urls: safeContextUrls)
            if directive.isEmpty || normalized.contains("[URL Context Grounding]") {
                outboundPrompt = normalized
            } else {
                outboundPrompt = "\(directive)\n\n\(normalized)"
            }
        }

        if outboundPrompt.utf8.count > ContractBudgets.chatPromptLimit {
            throw SafeError.of(.quota)
        }

        let urlContextCitations = Self.makeUrlContextCitations(from: safeContextUrls)
        return PreparedGroundedExecution(
            outboundPrompt: outboundPrompt,
            safeContextUrls: safeContextUrls,
            urlContextCitations: urlContextCitations
        )
    }

    internal static func resolveSafeUrlContextUrls(_ rawUrls: [String]) -> [URL] {
        guard !rawUrls.isEmpty else { return [] }
        var verified: [URL] = []
        var seen = Set<String>()
        for raw in rawUrls {
            if let valid = UrlContextGrounding.validateSinglePublicHttpsUrl(raw),
               seen.insert(valid.absoluteString).inserted {
                verified.append(valid)
            } else {
                let extracted = UrlContextGrounding.extractSafePublicHttpsUrls(from: raw, maxUrls: 1)
                if let first = extracted.first,
                   seen.insert(first.absoluteString).inserted {
                    verified.append(first)
                }
            }
        }
        return verified
    }

    internal static func makeUrlContextCitations(from urls: [URL]) -> [GroundedWebCitation] {
        var citations: [GroundedWebCitation] = []
        var seen = Set<String>()
        for url in urls {
            let rawUri = url.absoluteString
            guard rawUri.lowercased().hasPrefix("https://"),
                  let safe = GroundedWebCitation.makeSafe(
                      id: rawUri,
                      title: url.host ?? rawUri,
                      rawUri: rawUri,
                      domain: url.host
                  ),
                  seen.insert(safe.uri).inserted else {
                continue
            }
            citations.append(safe)
        }
        return citations
    }

    private static func isPromptValidWithVerifiedUrlContext(
        _ normalizedPrompt: String,
        verifiedUrls: [URL],
        omissions: [String]
    ) -> Bool {
        if PublicQuestionGuard.isPublicQuestionValid(
            normalizedPrompt,
            omissions: omissions,
            maxUtf8Bytes: PublicQuestionGuard.maxQuestionUtf8Bytes,
            allowPublicHttpsUrls: true
        ) {
            return true
        }

        // Ensure no marked private omission appears anywhere in the full prompt or URL strings.
        let lowerFull = normalizedPrompt.precomposedStringWithCompatibilityMapping.lowercased()
        for item in omissions {
            let normItem = item.precomposedStringWithCompatibilityMapping
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .lowercased()
            if !normItem.isEmpty && lowerFull.contains(normItem) {
                return false
            }
        }

        // Replace ONLY exact verified public HTTPS URLs with their bare origin so benign public URL paths/params
        // do not false-positive while all surrounding text and any unverified URLs still undergo full PublicQuestionGuard inspection.
        var promptForGuard = normalizedPrompt
        for url in verifiedUrls.sorted(by: { $0.absoluteString.count > $1.absoluteString.count }) {
            let host = url.host ?? "example.com"
            promptForGuard = promptForGuard.replacingOccurrences(of: url.absoluteString, with: "https://\(host)")
        }

        return PublicQuestionGuard.isPublicQuestionValid(
            promptForGuard,
            omissions: omissions,
            maxUtf8Bytes: PublicQuestionGuard.maxQuestionUtf8Bytes,
            allowPublicHttpsUrls: true
        )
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
                  verified.uri.lowercased().hasPrefix("https://"),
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
