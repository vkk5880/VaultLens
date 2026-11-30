import Foundation
import VaultLensContracts

public enum ExternalEffectKind: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case cloudAi = "CLOUD_AI"
    case groundedSearch = "GROUNDED_SEARCH"
    case cloudSync = "CLOUD_SYNC"
    case remoteConfig = "REMOTE_CONFIG"

    /// Maximum outbound payload size permitted by `ContractBudgets` for this effect kind.
    public var maxPayloadBytes: Int {
        switch self {
        case .cloudAi:
            return ContractBudgets.chatDraftLimit
        case .groundedSearch:
            return ContractBudgets.chatPromptLimit
        case .cloudSync:
            return ContractBudgets.syncCanonicalWireLimitBytes
        case .remoteConfig:
            return ContractBudgets.chatPromptLimit
        }
    }
}

public struct EffectRequest: Sendable, Equatable, Hashable {
    public let kind: ExternalEffectKind
    public let context: OperationContext
    public let recordPolicies: [RecordPolicy]
    public let vaultActive: Bool
    public let humanConfirmed: Bool
    public let payloadBytes: Int

    public init(
        kind: ExternalEffectKind,
        context: OperationContext,
        recordPolicies: [RecordPolicy] = [],
        vaultActive: Bool = false,
        humanConfirmed: Bool = true,
        payloadBytes: Int = 0
    ) {
        self.kind = kind
        self.context = context
        self.recordPolicies = recordPolicies
        self.vaultActive = vaultActive
        self.humanConfirmed = humanConfirmed
        self.payloadBytes = payloadBytes
    }
}

public enum PolicyDecision: Sendable, Equatable, Hashable {
    case allowed(permitId: String, policyEpoch: Int64)
    case denied(code: SafeErrorCode, reason: String)

    public var isAllowed: Bool {
        if case .allowed = self { return true }
        return false
    }

    public var permitId: String? {
        if case .allowed(let id, _) = self { return id }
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

/// Evaluates all external network effect requests against `DeviceOnlyState`, Vault isolation,
/// per-record `RecordPolicy` invariants, `PolicyEpochStore` freshness, and `ContractBudgets`.
public final class PolicyEvaluator: @unchecked Sendable {
    public static let defaultPolicy: RecordPolicy = RecordPolicy.defaultLocalOnly()

    public let deviceOnlyState: DeviceOnlyState
    public let epochStore: PolicyEpochStore

    public init(deviceOnlyState: DeviceOnlyState, epochStore: PolicyEpochStore) {
        self.deviceOnlyState = deviceOnlyState
        self.epochStore = epochStore
    }

    public func evaluate(_ request: EffectRequest) -> PolicyDecision {
        // 1. Zero external egress whenever Device-Only or Emergency Local-Only is active.
        if deviceOnlyState.effectiveDeviceOnly {
            return .denied(
                code: .policyDenied,
                reason: "External network egress is blocked while Device-Only mode is active."
            )
        }

        // 2. Block all cloud effects when Vault is active or any record resides in VAULT storage.
        if request.vaultActive {
            return .denied(
                code: .policyDenied,
                reason: "External cloud effects are blocked while Vault is active."
            )
        }
        if request.recordPolicies.contains(where: { $0.storage == .vault }) {
            return .denied(
                code: .policyDenied,
                reason: "VAULT storage records cannot participate in external network effects."
            )
        }

        // 3. Validate OperationContext policyEpoch and active profile against PolicyEpochStore.
        let state = epochStore.snapshot()
        if request.context.policyEpoch != state.epoch {
            return .denied(
                code: .staleOperation,
                reason: "Operation policyEpoch (\(request.context.policyEpoch)) does not match current epoch (\(state.epoch))."
            )
        }
        if request.context.profileId.caseInsensitiveCompare(state.profileId) != .orderedSame {
            return .denied(
                code: .staleOperation,
                reason: "Operation profileId does not match active profile."
            )
        }

        // 4. Enforce non-negative payload size and ContractBudgets caps.
        if request.payloadBytes < 0 {
            return .denied(
                code: .invalidInput,
                reason: "Payload byte count must be non-negative."
            )
        }
        let budgetLimit = request.kind.maxPayloadBytes
        if request.payloadBytes > budgetLimit {
            return .denied(
                code: .quota,
                reason: "Payload (\(request.payloadBytes) bytes) exceeds \(request.kind.rawValue) budget (\(budgetLimit) bytes)."
            )
        }

        // 5. Enforce effect-specific RecordPolicy and human-confirmation invariants.
        switch request.kind {
        case .cloudAi, .groundedSearch:
            if !request.humanConfirmed {
                return .denied(
                    code: .policyDenied,
                    reason: "Human confirmation is required before sending data to \(request.kind.rawValue)."
                )
            }
            if request.recordPolicies.contains(where: { $0.egress != .approvedCloud }) {
                return .denied(
                    code: .policyDenied,
                    reason: "All records participating in \(request.kind.rawValue) must have APPROVED_CLOUD egress policy."
                )
            }

        case .cloudSync:
            if request.recordPolicies.contains(where: { $0.sync != .ciphertextOptIn || $0.egress == .never }) {
                return .denied(
                    code: .policyDenied,
                    reason: "All records participating in CLOUD_SYNC must have CIPHERTEXT_OPT_IN sync policy."
                )
            }

        case .remoteConfig:
            if request.recordPolicies.contains(where: { $0.egress == .never }) {
                return .denied(
                    code: .policyDenied,
                    reason: "NEVER-egress records cannot be attached to REMOTE_CONFIG requests."
                )
            }
        }

        let permitId = UUID().uuidString.lowercased()
        return .allowed(permitId: permitId, policyEpoch: state.epoch)
    }

    /// Computes the strictest intersection across ancestor `RecordPolicy` values so derived
    /// records/summaries inherit the tightest storage, egress, and sync constraints.
    public static func intersectAncestorPolicies(_ ancestors: [RecordPolicy]) -> RecordPolicy {
        guard !ancestors.isEmpty else { return defaultPolicy }

        let strictestStorage: StorageTier = ancestors.contains(where: { $0.storage == .vault })
            ? .vault
            : .normal

        let strictestEgress: EgressPolicy
        if ancestors.contains(where: { $0.egress == .never }) {
            strictestEgress = .never
        } else if ancestors.contains(where: { $0.egress == .ciphertextOnly }) || strictestStorage == .vault {
            strictestEgress = .ciphertextOnly
        } else {
            strictestEgress = .approvedCloud
        }

        let strictestSync: SyncPolicy = (strictestEgress == .never || ancestors.contains(where: { $0.sync == .never }))
            ? .never
            : .ciphertextOptIn

        let maxVersion = max(1, ancestors.map(\.version).max() ?? 1)
        return try! RecordPolicy(
            storage: strictestStorage,
            egress: strictestEgress,
            sync: strictestSync,
            version: maxVersion
        )
    }
}
