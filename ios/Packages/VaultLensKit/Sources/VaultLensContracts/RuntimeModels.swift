import Foundation

public enum ContractBudgets {
    public static let chatPromptLimit = 4_000
    public static let chatDraftLimit = 32_768
    public static let chatResponseBytes = 49_152
    public static let maxOperationDurationMs: Int64 = 120_000
    public static let syncPlaintextLimitBytes = 90 * 1024
    public static let syncCanonicalWireLimitBytes = 128 * 1024
    public static let syncBrokerEnvelopeMaxChars = 180_000
}

public enum OperationPurpose: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case capture = "capture"
    case retrieve = "retrieve"
    case infer = "infer"
    case mutate = "mutate"
    case sync = "sync"
    case probe = "probe"
    case export = "export"
}

public struct OperationContext: Codable, Sendable, Equatable, Hashable {
    public let operationId: String
    public let profileId: String
    public let policyEpoch: Int64
    public let configVersion: Int64
    public let capabilityVersion: Int64
    public let purpose: OperationPurpose
    public let deadlineElapsedMs: Int64?

    public init(
        operationId: String = UUID().uuidString.lowercased(),
        profileId: String,
        policyEpoch: Int64,
        configVersion: Int64 = 1,
        capabilityVersion: Int64 = 1,
        purpose: OperationPurpose,
        deadlineElapsedMs: Int64? = nil
    ) throws {
        _ = try requireCanonicalUuid(operationId, fieldName: "operationId")
        _ = try requireCanonicalUuid(profileId, fieldName: "profileId")
        guard policyEpoch >= 0 else {
            throw VaultLensContractError.validationFailed("policyEpoch must be >= 0")
        }
        guard configVersion >= 1 else {
            throw VaultLensContractError.validationFailed("configVersion must be >= 1")
        }
        guard capabilityVersion >= 1 else {
            throw VaultLensContractError.validationFailed("capabilityVersion must be >= 1")
        }
        self.operationId = operationId.lowercased()
        self.profileId = profileId.lowercased()
        self.policyEpoch = policyEpoch
        self.configVersion = configVersion
        self.capabilityVersion = capabilityVersion
        self.purpose = purpose
        self.deadlineElapsedMs = deadlineElapsedMs
    }

    public func isCurrent(
        activeEpoch: Int64,
        activeProfileId: String,
        nowElapsedMs: Int64,
        cancelled: Bool
    ) -> Bool {
        if cancelled { return false }
        if policyEpoch != activeEpoch || profileId.caseInsensitiveCompare(activeProfileId) != .orderedSame {
            return false
        }
        guard let deadline = deadlineElapsedMs else { return true }
        return nowElapsedMs < deadline
    }
}

public enum RequestedSdkMode: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case onlyOnDevice = "ONLY_ON_DEVICE"
    case onlyInCloud = "ONLY_IN_CLOUD"
    case preferOnDevice = "PREFER_ON_DEVICE"
    case preferInCloud = "PREFER_IN_CLOUD"
}

public enum ObservedInferenceSource: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case onDevice = "ON_DEVICE"
    case inCloud = "IN_CLOUD"
    case unknown = "UNKNOWN"
}

public enum SafeErrorCode: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case policyDenied = "POLICY_DENIED"
    case staleOperation = "STALE_OPERATION"
    case conflict = "CONFLICT"
    case quota = "QUOTA"
    case invalidInput = "INVALID_INPUT"
    case storageUnavailable = "STORAGE_UNAVAILABLE"
    case capabilityUnavailable = "CAPABILITY_UNAVAILABLE"
    case modelUnavailable = "MODEL_UNAVAILABLE"
    case storageFull = "STORAGE_FULL"
    case timeout = "TIMEOUT"
    case cancelled = "CANCELLED"
    case internalError = "INTERNAL"

    public var isRetryableByDefault: Bool {
        switch self {
        case .conflict, .quota, .storageUnavailable, .capabilityUnavailable, .modelUnavailable, .storageFull, .timeout:
            return true
        case .policyDenied, .staleOperation, .invalidInput, .cancelled, .internalError:
            return false
        }
    }
}

public struct SafeError: Error, Codable, Sendable, Equatable, Hashable {
    public let code: SafeErrorCode
    public let retryable: Bool

    public init(code: SafeErrorCode, retryable: Bool? = nil) throws {
        let resolved = retryable ?? code.isRetryableByDefault
        guard resolved == code.isRetryableByDefault else {
            throw VaultLensContractError.validationFailed("SafeError retryable mismatch for \(code.rawValue)")
        }
        self.code = code
        self.retryable = resolved
    }

    public static func of(_ code: SafeErrorCode) -> SafeError {
        try! SafeError(code: code, retryable: code.isRetryableByDefault)
    }
}

public enum ExecutionOutcome: Codable, Sendable, Equatable, Hashable {
    case success(
        requestedMode: RequestedSdkMode,
        observedSource: ObservedInferenceSource,
        configVersion: Int64
    )
    case failure(
        requestedMode: RequestedSdkMode,
        observedSource: ObservedInferenceSource,
        configVersion: Int64,
        error: SafeError
    )
}

public func appendChatPreview(previous: String, chunk: String) -> String {
    guard !chunk.isEmpty else { return previous }
    let prevBytes = previous.utf8.count
    let remainingBytes = ContractBudgets.chatResponseBytes - prevBytes
    let remainingChars = ContractBudgets.chatResponseBytes - previous.count
    guard remainingBytes > 0, remainingChars > 0 else { return previous }

    if chunk.count <= remainingChars && chunk.utf8.count <= remainingBytes {
        return previous + chunk
    }

    var result = previous
    var addedBytes = 0
    var addedChars = 0
    for ch in chunk {
        let charBytes = String(ch).utf8.count
        if addedChars + 1 > remainingChars || addedBytes + charBytes > remainingBytes {
            break
        }
        result.append(ch)
        addedChars += 1
        addedBytes += charBytes
    }
    return result
}
