import Foundation
import UIKit
import FirebaseCore
import FirebaseAILogic
import VaultLensContracts
import VaultLensPolicy

public struct CloudStreamChunk: Sendable, Equatable {
    public let textDelta: String
    public let webSearchQueries: [String]
    public let citations: [GroundedWebCitation]

    public init(
        textDelta: String,
        webSearchQueries: [String] = [],
        citations: [GroundedWebCitation] = []
    ) {
        self.textDelta = textDelta
        self.webSearchQueries = webSearchQueries
        self.citations = citations
    }
}

public struct CloudGenerationResponse: Sendable, Equatable {
    public let text: String
    public let webSearchQueries: [String]
    public let citations: [GroundedWebCitation]

    public init(
        text: String,
        webSearchQueries: [String] = [],
        citations: [GroundedWebCitation] = []
    ) {
        self.text = text
        self.webSearchQueries = webSearchQueries
        self.citations = citations
    }
}

/// Injectable cloud transport abstraction so unit tests can verify streaming, policy permits,
/// mid-stream epoch revocation, and grounding without requiring `FirebaseApp.configure()` or live network,
/// while production uses `FirebaseAiLogicTransportClient` with limited-use App Check tokens.
public protocol CloudTransportClient: Sendable {
    func generate(
        modelName: String,
        systemInstruction: String?,
        promptText: String,
        attachedImageData: Data?,
        attachedImageMimeType: String?,
        enableGoogleSearch: Bool
    ) async throws -> CloudGenerationResponse

    func stream(
        modelName: String,
        systemInstruction: String?,
        promptText: String,
        attachedImageData: Data?,
        attachedImageMimeType: String?,
        enableGoogleSearch: Bool
    ) -> AsyncThrowingStream<CloudStreamChunk, Error>
}

extension CloudTransportClient {
    public func generate(
        modelName: String,
        systemInstruction: String? = nil,
        promptText: String
    ) async throws -> CloudGenerationResponse {
        try await generate(
            modelName: modelName,
            systemInstruction: systemInstruction,
            promptText: promptText,
            attachedImageData: nil,
            attachedImageMimeType: nil,
            enableGoogleSearch: false
        )
    }

    public func stream(
        modelName: String,
        systemInstruction: String? = nil,
        promptText: String
    ) -> AsyncThrowingStream<CloudStreamChunk, Error> {
        stream(
            modelName: modelName,
            systemInstruction: systemInstruction,
            promptText: promptText,
            attachedImageData: nil,
            attachedImageMimeType: nil,
            enableGoogleSearch: false
        )
    }
}

/// Maps Firebase AI Logic, URLSession, and cancellation errors onto leak-free `SafeError` codes.
public enum SafeInferenceErrorMapper {
    public static func map(_ error: Error) -> SafeError {
        if let safe = error as? SafeError {
            return safe
        }
        if error is CancellationError {
            return SafeError.of(.cancelled)
        }

        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain {
            switch nsError.code {
            case NSURLErrorCancelled:
                return SafeError.of(.cancelled)
            case NSURLErrorTimedOut:
                return SafeError.of(.timeout)
            default:
                return SafeError.of(.capabilityUnavailable)
            }
        }

        let lowerDesc = String(describing: error).lowercased() + " " + nsError.localizedDescription.lowercased()
        if lowerDesc.contains("cancelled") || lowerDesc.contains("canceled") {
            return SafeError.of(.cancelled)
        }
        if lowerDesc.contains("timeout") || lowerDesc.contains("timed out") || lowerDesc.contains("deadline_exceeded") || lowerDesc.contains("504") {
            return SafeError.of(.timeout)
        }
        if lowerDesc.contains("quota") || lowerDesc.contains("resource_exhausted") || lowerDesc.contains("rate limit") || lowerDesc.contains("429") {
            return SafeError.of(.quota)
        }
        if lowerDesc.contains("app check") || lowerDesc.contains("appcheck") || lowerDesc.contains("permission_denied") || lowerDesc.contains("safety") {
            return SafeError.of(.policyDenied)
        }
        if lowerDesc.contains("model") && (lowerDesc.contains("not found") || lowerDesc.contains("unavailable") || lowerDesc.contains("404") || lowerDesc.contains("503")) {
            return SafeError.of(.modelUnavailable)
        }
        if lowerDesc.contains("network") || lowerDesc.contains("offline") || lowerDesc.contains("unauthenticated") {
            return SafeError.of(.capabilityUnavailable)
        }
        return SafeError.of(.internalError)
    }
}

/// Production `FirebaseAILogic` client (`firebase-ios-sdk` `13.2.0`) enforcing:
/// - `FirebaseApp.app() != nil` pre-check (never crashes in unit tests)
/// - `FirebaseAI.firebaseAI(app: app, backend: .googleAI(), useLimitedUseAppCheckTokens: true)`
/// - Validated Gemini 3/4 model allowlist
/// - Validated multimodal `UIImage` bounds (`<= 15 MiB`, `1...4096` px)
/// - Safe `https://` grounding URL extraction via `SafeContentPolicy.isSafeUrl`.
public final class FirebaseAiLogicTransportClient: CloudTransportClient, Sendable {
    public static let maxImageBytes = 15 * 1024 * 1024
    public static let maxImageDimensionPx = 4_096

    public let temperature: Float
    public let maxOutputTokens: Int

    public init(
        temperature: Float = 0.2,
        maxOutputTokens: Int = 4_096
    ) {
        self.temperature = temperature
        self.maxOutputTokens = maxOutputTokens
    }

    public func generate(
        modelName: String,
        systemInstruction: String?,
        promptText: String,
        attachedImageData: Data?,
        attachedImageMimeType: String?,
        enableGoogleSearch: Bool
    ) async throws -> CloudGenerationResponse {
        guard CloudModelAllowlist.isAllowed(modelName) else {
            throw SafeError.of(.invalidInput)
        }
        guard let app = FirebaseApp.app() else {
            throw SafeError.of(.capabilityUnavailable)
        }

        let validatedImage = try Self.decodeValidatedImageIfPresent(
            data: attachedImageData,
            mimeType: attachedImageMimeType
        )

        let model = Self.makeGenerativeModel(
            app: app,
            modelName: modelName,
            temperature: temperature,
            maxOutputTokens: maxOutputTokens,
            systemInstruction: systemInstruction,
            enableGoogleSearch: enableGoogleSearch
        )

        do {
            let response: GenerateContentResponse
            if let image = validatedImage {
                response = try await model.generateContent(image, promptText)
            } else {
                response = try await model.generateContent(promptText)
            }
            let extracted = Self.extractGroundingMetadata(from: response)
            return CloudGenerationResponse(
                text: response.text ?? "",
                webSearchQueries: extracted.queries,
                citations: extracted.citations
            )
        } catch {
            throw SafeInferenceErrorMapper.map(error)
        }
    }

    public func stream(
        modelName: String,
        systemInstruction: String?,
        promptText: String,
        attachedImageData: Data?,
        attachedImageMimeType: String?,
        enableGoogleSearch: Bool
    ) -> AsyncThrowingStream<CloudStreamChunk, Error> {
        AsyncThrowingStream { [self] continuation in
            let streamTask = Task { [self] in
                do {
                    guard CloudModelAllowlist.isAllowed(modelName) else {
                        throw SafeError.of(.invalidInput)
                    }
                    guard let app = FirebaseApp.app() else {
                        throw SafeError.of(.capabilityUnavailable)
                    }

                    let validatedImage = try Self.decodeValidatedImageIfPresent(
                        data: attachedImageData,
                        mimeType: attachedImageMimeType
                    )

                    let model = Self.makeGenerativeModel(
                        app: app,
                        modelName: modelName,
                        temperature: self.temperature,
                        maxOutputTokens: self.maxOutputTokens,
                        systemInstruction: systemInstruction,
                        enableGoogleSearch: enableGoogleSearch
                    )

                    // `generateContentStream` in FirebaseAILogic 13.2.0 is a synchronous throwing method.
                    if let image = validatedImage {
                        let contentStream = try model.generateContentStream(image, promptText)
                        for try await chunk in contentStream {
                            if Task.isCancelled {
                                throw SafeError.of(.cancelled)
                            }
                            let grounding = Self.extractGroundingMetadata(from: chunk)
                            continuation.yield(
                                CloudStreamChunk(
                                    textDelta: chunk.text ?? "",
                                    webSearchQueries: grounding.queries,
                                    citations: grounding.citations
                                )
                            )
                        }
                    } else {
                        let contentStream = try model.generateContentStream(promptText)
                        for try await chunk in contentStream {
                            if Task.isCancelled {
                                throw SafeError.of(.cancelled)
                            }
                            let grounding = Self.extractGroundingMetadata(from: chunk)
                            continuation.yield(
                                CloudStreamChunk(
                                    textDelta: chunk.text ?? "",
                                    webSearchQueries: grounding.queries,
                                    citations: grounding.citations
                                )
                            )
                        }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: SafeInferenceErrorMapper.map(error))
                }
            }

            continuation.onTermination = { _ in
                streamTask.cancel()
            }
        }
    }

    // MARK: - Internal Helpers

    private static func makeGenerativeModel(
        app: FirebaseApp,
        modelName: String,
        temperature: Float,
        maxOutputTokens: Int,
        systemInstruction: String?,
        enableGoogleSearch: Bool
    ) -> GenerativeModel {
        let ai = FirebaseAI.firebaseAI(
            app: app,
            backend: .googleAI(),
            useLimitedUseAppCheckTokens: true
        )
        let generationConfig = GenerationConfig(
            temperature: temperature,
            maxOutputTokens: maxOutputTokens
        )
        let systemContent: ModelContent?
        if let trimmedSystem = systemInstruction?.trimmingCharacters(in: .whitespacesAndNewlines),
           !trimmedSystem.isEmpty {
            systemContent = ModelContent(role: "system", parts: trimmedSystem)
        } else {
            systemContent = nil
        }

        if enableGoogleSearch {
            return ai.generativeModel(
                modelName: modelName,
                generationConfig: generationConfig,
                tools: [.googleSearch()],
                systemInstruction: systemContent
            )
        } else {
            return ai.generativeModel(
                modelName: modelName,
                generationConfig: generationConfig,
                tools: nil,
                systemInstruction: systemContent
            )
        }
    }

    internal static func decodeValidatedImageIfPresent(
        data: Data?,
        mimeType: String?
    ) throws -> UIImage? {
        guard let data else { return nil }
        guard !data.isEmpty, data.count <= maxImageBytes else {
            throw SafeError.of(.invalidInput)
        }
        if let mime = mimeType?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           !mime.isEmpty {
            let allowedMimes: Set<String> = ["image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic"]
            guard allowedMimes.contains(mime) else {
                throw SafeError.of(.invalidInput)
            }
        }
        guard let image = UIImage(data: data) else {
            throw SafeError.of(.invalidInput)
        }
        let pixelWidth: Int
        let pixelHeight: Int
        if let cgImage = image.cgImage {
            pixelWidth = cgImage.width
            pixelHeight = cgImage.height
        } else {
            pixelWidth = Int((image.size.width * image.scale).rounded())
            pixelHeight = Int((image.size.height * image.scale).rounded())
        }
        guard (1...maxImageDimensionPx).contains(pixelWidth),
              (1...maxImageDimensionPx).contains(pixelHeight) else {
            throw SafeError.of(.invalidInput)
        }
        return image
    }

    internal static func extractGroundingMetadata(
        from response: GenerateContentResponse
    ) -> (queries: [String], citations: [GroundedWebCitation]) {
        guard let groundingMetadata = response.candidates.first?.groundingMetadata else {
            return ([], [])
        }

        var seenQueries = Set<String>()
        var queries: [String] = []
        for rawQuery in groundingMetadata.webSearchQueries {
            let clean = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)
            if !clean.isEmpty, seenQueries.insert(clean).inserted {
                queries.append(clean)
            }
        }

        var seenUris = Set<String>()
        var citations: [GroundedWebCitation] = []
        for chunk in groundingMetadata.groundingChunks {
            guard let web = chunk.web,
                  let safeCitation = GroundedWebCitation.makeSafe(
                      title: web.title,
                      rawUri: web.uri
                  ),
                  seenUris.insert(safeCitation.uri).inserted else {
                continue
            }
            citations.append(safeCitation)
        }

        return (queries, citations)
    }
}

public struct HybridCloudCallRequest: Sendable, Equatable {
    public let context: OperationContext
    public let modelName: String
    public let systemInstruction: String?
    public let promptText: String
    public let recordPolicies: [RecordPolicy]
    public let vaultActive: Bool
    public let humanConfirmed: Bool
    public let attachedImageData: Data?
    public let attachedImageMimeType: String?

    public init(
        context: OperationContext,
        modelName: String,
        systemInstruction: String? = nil,
        promptText: String,
        recordPolicies: [RecordPolicy] = [],
        vaultActive: Bool = false,
        humanConfirmed: Bool = true,
        attachedImageData: Data? = nil,
        attachedImageMimeType: String? = nil
    ) {
        self.context = context
        self.modelName = modelName
        self.systemInstruction = systemInstruction
        self.promptText = promptText
        self.recordPolicies = recordPolicies
        self.vaultActive = vaultActive
        self.humanConfirmed = humanConfirmed
        self.attachedImageData = attachedImageData
        self.attachedImageMimeType = attachedImageMimeType
    }
}

public struct HybridCloudCallResult: Sendable, Equatable {
    public let text: String
    public let permitId: String
    public let observedSource: ObservedInferenceSource

    public init(
        text: String,
        permitId: String,
        observedSource: ObservedInferenceSource = .inCloud
    ) {
        self.text = text
        self.permitId = permitId
        self.observedSource = observedSource
    }
}

public enum HybridCloudStreamEvent: Sendable, Equatable {
    case permitAcquired(permitId: String)
    case delta(String)
}

/// Policy-gated Firebase AI Logic cloud inference adapter.
/// Acquires a `.cloudAi` `AdmissionPermit`, verifies `broker.verifyActive(permit)` before starting
/// AND on every streamed chunk, and releases the permit via `defer`.
public final class HybridInferenceAdapter: @unchecked Sendable {
    public let broker: NetworkAdmissionBroker
    public let transport: CloudTransportClient

    public init(
        broker: NetworkAdmissionBroker,
        transport: CloudTransportClient = FirebaseAiLogicTransportClient()
    ) {
        self.broker = broker
        self.transport = transport
    }

    public func generate(_ request: HybridCloudCallRequest) async throws -> HybridCloudCallResult {
        try validatePreFlight(request)

        let effectRequest = buildEffectRequest(for: request)
        let permit = try broker.acquirePermit(effectRequest)
        defer { broker.releasePermit(permit) }

        try broker.verifyActive(permit)
        if Task.isCancelled {
            throw SafeError.of(.cancelled)
        }

        let response = try await transport.generate(
            modelName: request.modelName,
            systemInstruction: request.systemInstruction,
            promptText: request.promptText,
            attachedImageData: request.attachedImageData,
            attachedImageMimeType: request.attachedImageMimeType,
            enableGoogleSearch: false
        )

        if Task.isCancelled {
            throw SafeError.of(.cancelled)
        }
        try broker.verifyActive(permit)

        return HybridCloudCallResult(
            text: response.text,
            permitId: permit.permitId,
            observedSource: .inCloud
        )
    }

    public func stream(_ request: HybridCloudCallRequest) -> AsyncThrowingStream<HybridCloudStreamEvent, Error> {
        AsyncThrowingStream { [self] continuation in
            let task = Task { [self] in
                do {
                    try self.validatePreFlight(request)

                    let effectRequest = self.buildEffectRequest(for: request)
                    let permit = try self.broker.acquirePermit(effectRequest)
                    defer { self.broker.releasePermit(permit) }

                    try self.broker.verifyActive(permit)
                    if Task.isCancelled {
                        throw SafeError.of(.cancelled)
                    }

                    continuation.yield(.permitAcquired(permitId: permit.permitId))

                    var buffered = ""
                    let upstream = self.transport.stream(
                        modelName: request.modelName,
                        systemInstruction: request.systemInstruction,
                        promptText: request.promptText,
                        attachedImageData: request.attachedImageData,
                        attachedImageMimeType: request.attachedImageMimeType,
                        enableGoogleSearch: false
                    )

                    for try await chunk in upstream {
                        if Task.isCancelled {
                            throw SafeError.of(.cancelled)
                        }
                        try self.broker.verifyActive(permit)

                        guard !chunk.textDelta.isEmpty else { continue }
                        let nextBuffered = appendChatPreview(previous: buffered, chunk: chunk.textDelta)
                        if nextBuffered.count > buffered.count {
                            let startIdx = nextBuffered.index(nextBuffered.startIndex, offsetBy: buffered.count)
                            let boundedDelta = String(nextBuffered[startIdx...])
                            buffered = nextBuffered
                            continuation.yield(.delta(boundedDelta))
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

    private func validatePreFlight(_ request: HybridCloudCallRequest) throws {
        guard CloudModelAllowlist.isAllowed(request.modelName) else {
            throw SafeError.of(.invalidInput)
        }
        let trimmedPrompt = request.promptText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedPrompt.isEmpty else {
            throw SafeError.of(.invalidInput)
        }
        if request.attachedImageData != nil {
            _ = try FirebaseAiLogicTransportClient.decodeValidatedImageIfPresent(
                data: request.attachedImageData,
                mimeType: request.attachedImageMimeType
            )
        }
    }

    private func buildEffectRequest(for request: HybridCloudCallRequest) -> EffectRequest {
        let imageDescriptorBytes: Int
        if let imageData = request.attachedImageData {
            let mime = request.attachedImageMimeType ?? "image/jpeg"
            imageDescriptorBytes = "\n[image:\(mime):\(imageData.count)]".utf8.count
        } else {
            imageDescriptorBytes = 0
        }
        let totalPayloadBytes = request.promptText.utf8.count + imageDescriptorBytes
        return EffectRequest(
            kind: .cloudAi,
            context: request.context,
            recordPolicies: request.recordPolicies,
            vaultActive: request.vaultActive,
            humanConfirmed: request.humanConfirmed,
            payloadBytes: totalPayloadBytes
        )
    }
}
