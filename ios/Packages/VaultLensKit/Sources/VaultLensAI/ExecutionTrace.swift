import Foundation
import VaultLensContracts
import VaultLensPolicy

/// Verified external web citation extracted from grounded Google Search metadata.
/// Every `uri` is strictly validated through `SafeContentPolicy.isSafeUrl(..., allowInternalSource: false)`.
public struct GroundedWebCitation: Codable, Sendable, Equatable, Hashable, Identifiable {
    public let id: String
    public let title: String
    public let uri: String
    public let domain: String

    public init(
        id: String? = nil,
        title: String,
        uri: String,
        domain: String? = nil
    ) {
        let trimmedUri = uri.trimmingCharacters(in: .whitespacesAndNewlines)
        let resolvedDomain: String
        if let explicitDomain = domain?.trimmingCharacters(in: .whitespacesAndNewlines), !explicitDomain.isEmpty {
            resolvedDomain = explicitDomain
        } else {
            resolvedDomain = URLComponents(string: trimmedUri)?.host ?? ""
        }
        let cleanTitle = SafeContentPolicy.stripHtmlAndScripts(title)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        let fallbackTitle = resolvedDomain.isEmpty ? "Web Source" : resolvedDomain

        self.uri = trimmedUri
        self.domain = resolvedDomain
        self.title = cleanTitle.isEmpty ? fallbackTitle : cleanTitle
        if let explicitId = id?.trimmingCharacters(in: .whitespacesAndNewlines), !explicitId.isEmpty {
            self.id = explicitId
        } else {
            self.id = trimmedUri
        }
    }

    /// Constructs a `GroundedWebCitation` only if `rawUri` passes `SafeContentPolicy.isSafeUrl`
    /// as an external `https://` URL without embedded credentials or unsafe schemes.
    public static func makeSafe(
        id: String? = nil,
        title: String?,
        rawUri: String?,
        domain: String? = nil
    ) -> GroundedWebCitation? {
        guard let candidateUri = rawUri?.trimmingCharacters(in: .whitespacesAndNewlines),
              !candidateUri.isEmpty,
              SafeContentPolicy.isSafeUrl(candidateUri, allowInternalSource: false) else {
            return nil
        }
        return GroundedWebCitation(
            id: id,
            title: title ?? "",
            uri: candidateUri,
            domain: domain
        )
    }
}

/// Metadata-only execution audit record for every chat turn.
/// Never persists raw unredacted PII maps, Vault secrets, or private file paths.
public struct ExecutionTrace: Codable, Sendable, Equatable, Hashable {
    public static let deviceOnlySentPromptMessage = "Zero cloud bytes transmitted (Device Only)"

    public let traceId: String
    public let requestedMode: RequestedSdkMode
    public let observedSource: ObservedInferenceSource
    public let resolvedModelName: String?
    public let policyEpoch: Int64
    public let deviceOnlyActive: Bool
    public let permitId: String?
    public let localEvidenceCount: Int
    public let analyticsHandleIds: [String]
    public let redactionCount: Int
    public let webSearchQueries: [String]
    public let latencyMs: Int64
    public let routeFallbackReason: String?
    public let sentPromptPreview: String

    public init(
        traceId: String = UUID().uuidString.lowercased(),
        requestedMode: RequestedSdkMode,
        observedSource: ObservedInferenceSource,
        resolvedModelName: String? = nil,
        policyEpoch: Int64,
        deviceOnlyActive: Bool,
        permitId: String? = nil,
        localEvidenceCount: Int = 0,
        analyticsHandleIds: [String] = [],
        redactionCount: Int = 0,
        webSearchQueries: [String] = [],
        latencyMs: Int64 = 0,
        routeFallbackReason: String? = nil,
        sentPromptPreview: String? = nil
    ) {
        self.traceId = traceId
        self.requestedMode = requestedMode
        self.observedSource = observedSource
        self.resolvedModelName = resolvedModelName
        self.policyEpoch = policyEpoch
        self.deviceOnlyActive = deviceOnlyActive
        self.permitId = permitId
        self.localEvidenceCount = max(0, localEvidenceCount)
        self.analyticsHandleIds = analyticsHandleIds
        self.redactionCount = max(0, redactionCount)
        self.webSearchQueries = webSearchQueries
        self.latencyMs = max(0, latencyMs)
        self.routeFallbackReason = routeFallbackReason

        if let explicitPreview = sentPromptPreview {
            self.sentPromptPreview = explicitPreview
        } else if deviceOnlyActive || observedSource == .onDevice {
            self.sentPromptPreview = Self.deviceOnlySentPromptMessage
        } else {
            self.sentPromptPreview = ""
        }
    }
}
