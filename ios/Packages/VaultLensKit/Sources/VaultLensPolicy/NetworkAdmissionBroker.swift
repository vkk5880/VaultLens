import Foundation
import VaultLensContracts

public struct AdmissionPermit: Codable, Sendable, Equatable, Hashable {
    public let permitId: String
    public let kind: ExternalEffectKind
    public let policyEpoch: Int64
    public let issuedAtMs: Int64

    public init(
        permitId: String,
        kind: ExternalEffectKind,
        policyEpoch: Int64,
        issuedAtMs: Int64
    ) {
        self.permitId = permitId
        self.kind = kind
        self.policyEpoch = policyEpoch
        self.issuedAtMs = issuedAtMs
    }
}

/// Sole runtime admission gateway for all external network effects (`CLOUD_AI`, `GROUNDED_SEARCH`,
/// `CLOUD_SYNC`, `REMOTE_CONFIG`). Validates pre-flight policy posture and discards mid-stream
/// or post-flight results if `DeviceOnlyState.effectiveDeviceOnly` turns ON or `policyEpoch` changes.
public final class NetworkAdmissionBroker: @unchecked Sendable {
    private static let maxRevokedHistory = 1_024

    public let evaluator: PolicyEvaluator
    public let deviceOnlyState: DeviceOnlyState
    public let epochStore: PolicyEpochStore

    private let lock = NSLock()
    private var activePermits: [String: AdmissionPermit] = [:]
    private var revokedPermitIds: Set<String> = []
    private var revokedOrder: [String] = []

    public init(
        evaluator: PolicyEvaluator,
        deviceOnlyState: DeviceOnlyState,
        epochStore: PolicyEpochStore
    ) {
        self.evaluator = evaluator
        self.deviceOnlyState = deviceOnlyState
        self.epochStore = epochStore
    }

    public convenience init(
        deviceOnlyState: DeviceOnlyState,
        epochStore: PolicyEpochStore
    ) {
        self.init(
            evaluator: PolicyEvaluator(deviceOnlyState: deviceOnlyState, epochStore: epochStore),
            deviceOnlyState: deviceOnlyState,
            epochStore: epochStore
        )
    }

    public var activePermitCount: Int {
        lock.withLock { activePermits.count }
    }

    /// Evaluates `request` via `PolicyEvaluator` and issues an `AdmissionPermit`,
    /// or throws a typed `SafeError` when denied.
    public func acquirePermit(_ request: EffectRequest) throws -> AdmissionPermit {
        switch evaluator.evaluate(request) {
        case .allowed(let permitId, let policyEpoch):
            let permit = AdmissionPermit(
                permitId: permitId,
                kind: request.kind,
                policyEpoch: policyEpoch,
                issuedAtMs: Self.currentEpochMs()
            )
            lock.withLock {
                activePermits[permit.permitId] = permit
            }
            return permit

        case .denied(let code, _):
            throw SafeError.of(code)
        }
    }

    /// Verifies that `permit` is still valid mid-stream or immediately prior to returning a response.
    /// Throws `SafeError.of(.policyDenied)` if `deviceOnlyState.effectiveDeviceOnly` turned ON,
    /// or `SafeError.of(.staleOperation)` if `policyEpoch` changed or the permit was revoked.
    public func verifyActive(_ permit: AdmissionPermit) throws {
        if deviceOnlyState.effectiveDeviceOnly {
            throw SafeError.of(.policyDenied)
        }
        if permit.policyEpoch != epochStore.currentEpoch {
            throw SafeError.of(.staleOperation)
        }
        let isRevoked = lock.withLock {
            revokedPermitIds.contains(permit.permitId)
        }
        if isRevoked {
            throw SafeError.of(.staleOperation)
        }
        if permit.issuedAtMs > 0 {
            let elapsedMs = Self.currentEpochMs() - permit.issuedAtMs
            if elapsedMs > ContractBudgets.maxOperationDurationMs {
                throw SafeError.of(.timeout)
            }
        }
    }

    /// Releases an `AdmissionPermit` and marks it consumed so it cannot be replayed.
    public func releasePermit(_ permit: AdmissionPermit) {
        lock.withLock {
            activePermits.removeValue(forKey: permit.permitId)
            recordRevokedLocked(permit.permitId)
        }
    }

    /// Revokes all currently active permits immediately (e.g., on Emergency Local-Only transition).
    public func revokeAllPermits() {
        lock.withLock {
            for id in activePermits.keys {
                recordRevokedLocked(id)
            }
            activePermits.removeAll()
        }
    }

    /// Acquires a permit, executes `operation`, re-verifies that neither `effectiveDeviceOnly`
    /// nor `policyEpoch` changed while `operation` was suspended, and releases the permit on exit.
    public func executeEffect<T>(
        _ request: EffectRequest,
        operation: (AdmissionPermit) async throws -> T
    ) async throws -> T {
        let permit = try acquirePermit(request)
        defer { releasePermit(permit) }

        if Task.isCancelled {
            throw SafeError.of(.cancelled)
        }

        let result = try await operation(permit)

        if Task.isCancelled {
            throw SafeError.of(.cancelled)
        }
        try verifyActive(permit)
        return result
    }

    private func recordRevokedLocked(_ permitId: String) {
        guard !revokedPermitIds.contains(permitId) else { return }
        if revokedOrder.count >= Self.maxRevokedHistory {
            let oldest = revokedOrder.removeFirst()
            revokedPermitIds.remove(oldest)
        }
        revokedOrder.append(permitId)
        revokedPermitIds.insert(permitId)
    }

    private static func currentEpochMs() -> Int64 {
        Int64(Date().timeIntervalSince1970 * 1_000.0)
    }
}
