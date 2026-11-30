import Foundation
import VaultLensContracts

public enum KeyAccessMode: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case writer = "WRITER"
    case readOnlyRecovery = "READ_ONLY_RECOVERY"
}

public struct KeyBudgetState: Codable, Sendable, Equatable, Hashable {
    public let namespace: String
    public let keyId: String
    public var usedInvocations: Int64
    public var accessMode: KeyAccessMode

    public init(
        namespace: String,
        keyId: String,
        usedInvocations: Int64 = 0,
        accessMode: KeyAccessMode = .writer
    ) throws {
        let canonicalNamespace: String
        let canonicalKeyId: String
        do {
            canonicalNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
            canonicalKeyId = try requireCanonicalUuid(keyId, fieldName: "keyId")
        } catch {
            throw VaultCryptoError.invalidInput("KeyBudgetState requires canonical UUIDs")
        }
        guard usedInvocations >= 0 && usedInvocations <= KeyUsageBudget.maxInvocationsPerKey else {
            throw VaultCryptoError.invalidInput("KeyBudgetState usedInvocations out of bounds")
        }
        self.namespace = canonicalNamespace
        self.keyId = canonicalKeyId
        self.usedInvocations = usedInvocations
        self.accessMode = accessMode
    }

    public var canEncrypt: Bool {
        accessMode == .writer && usedInvocations < KeyUsageBudget.maxInvocationsPerKey
    }

    public var remainingInvocations: Int64 {
        max(0, KeyUsageBudget.maxInvocationsPerKey - usedInvocations)
    }
}

public protocol KeyUsageBudgetStore: Sendable {
    func loadState(namespace: String, keyId: String) throws -> KeyBudgetState?
    func saveState(_ state: KeyBudgetState) throws
}

public final class KeyUsageBudget: @unchecked Sendable {
    /// Hard cap of 2^24 (16,777,216) AES-GCM encryption invocations per key across sessions/restores.
    public static let maxInvocationsPerKey: Int64 = 16_777_216
    public static let keyInvocationCap: Int64 = 16_777_216

    private struct CompositeKey: Hashable {
        let namespace: String
        let keyId: String
    }

    private let lock = NSLock()
    private var states: [CompositeKey: KeyBudgetState] = [:]
    private let persistence: (any KeyUsageBudgetStore)?

    public init(
        initialStates: [KeyBudgetState] = [],
        persistence: (any KeyUsageBudgetStore)? = nil
    ) {
        self.persistence = persistence
        for state in initialStates {
            let key = CompositeKey(namespace: state.namespace, keyId: state.keyId)
            self.states[key] = state
        }
    }

    public func registerLocalWriterKey(
        namespace: String,
        keyId: String,
        initialUsedInvocations: Int64 = 0
    ) throws {
        let canonical = try makeCompositeKey(namespace: namespace, keyId: keyId)
        guard (0...Self.maxInvocationsPerKey).contains(initialUsedInvocations) else {
            throw VaultCryptoError.invalidInput("Initial invocation count out of bounds")
        }

        lock.lock()
        defer { lock.unlock() }

        if let existing = try loadStateLocked(for: canonical) {
            if existing.accessMode == .readOnlyRecovery {
                // Imported recovery keys remain read-only until an explicit promotion decision passes.
                return
            }
            let mergedCount = max(existing.usedInvocations, initialUsedInvocations)
            let updated = try KeyBudgetState(
                namespace: canonical.namespace,
                keyId: canonical.keyId,
                usedInvocations: mergedCount,
                accessMode: .writer
            )
            try persistStateLocked(updated, for: canonical)
            return
        }

        let created = try KeyBudgetState(
            namespace: canonical.namespace,
            keyId: canonical.keyId,
            usedInvocations: initialUsedInvocations,
            accessMode: .writer
        )
        try persistStateLocked(created, for: canonical)
    }

    /// Imported recovery keys default strictly to read-only decrypt until an explicit writer budget is granted.
    public func registerImportedRecoveryKey(
        namespace: String,
        keyId: String,
        initialUsedInvocations: Int64 = 0
    ) throws {
        let canonical = try makeCompositeKey(namespace: namespace, keyId: keyId)
        guard (0...Self.maxInvocationsPerKey).contains(initialUsedInvocations) else {
            throw VaultCryptoError.invalidInput("Initial invocation count out of bounds")
        }

        lock.lock()
        defer { lock.unlock() }

        let baseUsed = try loadStateLocked(for: canonical)?.usedInvocations ?? 0
        let state = try KeyBudgetState(
            namespace: canonical.namespace,
            keyId: canonical.keyId,
            usedInvocations: max(baseUsed, initialUsedInvocations),
            accessMode: .readOnlyRecovery
        )
        try persistStateLocked(state, for: canonical)
    }

    public func promoteRecoveryKeyToWriter(
        namespace: String,
        keyId: String,
        startingUsedInvocations: Int64 = 0
    ) throws {
        let canonical = try makeCompositeKey(namespace: namespace, keyId: keyId)
        guard startingUsedInvocations >= 0 else {
            throw VaultCryptoError.invalidInput("Starting invocation count must be >= 0")
        }
        guard startingUsedInvocations < Self.maxInvocationsPerKey else {
            throw VaultCryptoError.quotaExceeded("Cannot promote key at or above 2^24 invocation cap")
        }

        lock.lock()
        defer { lock.unlock() }

        let existingUsed = try loadStateLocked(for: canonical)?.usedInvocations ?? 0
        let resolvedUsed = max(existingUsed, startingUsedInvocations)
        guard resolvedUsed < Self.maxInvocationsPerKey else {
            throw VaultCryptoError.quotaExceeded("Cannot promote exhausted key")
        }

        let promoted = try KeyBudgetState(
            namespace: canonical.namespace,
            keyId: canonical.keyId,
            usedInvocations: resolvedUsed,
            accessMode: .writer
        )
        try persistStateLocked(promoted, for: canonical)
    }

    public func state(namespace: String, keyId: String) -> KeyBudgetState? {
        guard let canonical = try? makeCompositeKey(namespace: namespace, keyId: keyId) else {
            return nil
        }
        lock.lock()
        defer { lock.unlock() }
        return try? loadStateLocked(for: canonical)
    }

    public func usedCount(namespace: String, keyId: String) -> Int64 {
        state(namespace: namespace, keyId: keyId)?.usedInvocations ?? 0
    }

    public func canEncrypt(namespace: String, keyId: String) -> Bool {
        guard let current = state(namespace: namespace, keyId: keyId) else {
            return true
        }
        return current.canEncrypt
    }

    @discardableResult
    public func reserve(
        namespace: String,
        keyId: String,
        count: Int64 = 1,
        isImportedRecoveryDefault: Bool = false
    ) throws -> Int64 {
        guard count >= 1 else {
            throw VaultCryptoError.invalidInput("Reservation count must be >= 1")
        }
        let canonical = try makeCompositeKey(namespace: namespace, keyId: keyId)

        lock.lock()
        defer { lock.unlock() }

        let current: KeyBudgetState
        if let existing = try loadStateLocked(for: canonical) {
            current = existing
        } else if isImportedRecoveryDefault {
            let recoveryState = try KeyBudgetState(
                namespace: canonical.namespace,
                keyId: canonical.keyId,
                usedInvocations: 0,
                accessMode: .readOnlyRecovery
            )
            try persistStateLocked(recoveryState, for: canonical)
            throw VaultCryptoError.policyDenied("Imported recovery key is read-only by default")
        } else {
            current = try KeyBudgetState(
                namespace: canonical.namespace,
                keyId: canonical.keyId,
                usedInvocations: 0,
                accessMode: .writer
            )
        }

        guard current.accessMode == .writer else {
            throw VaultCryptoError.policyDenied("Read-only recovery key cannot seal new ciphertexts")
        }

        let (nextUsed, overflow) = current.usedInvocations.addingReportingOverflow(count)
        guard !overflow && nextUsed <= Self.maxInvocationsPerKey else {
            throw VaultCryptoError.quotaExceeded("AES-GCM key invocation cap (2^24 = \(Self.maxInvocationsPerKey)) reached")
        }

        let updated = try KeyBudgetState(
            namespace: canonical.namespace,
            keyId: canonical.keyId,
            usedInvocations: nextUsed,
            accessMode: .writer
        )
        try persistStateLocked(updated, for: canonical)
        return nextUsed
    }

    private func makeCompositeKey(namespace: String, keyId: String) throws -> CompositeKey {
        do {
            let canonicalNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
            let canonicalKeyId = try requireCanonicalUuid(keyId, fieldName: "keyId")
            return CompositeKey(namespace: canonicalNamespace, keyId: canonicalKeyId)
        } catch {
            throw VaultCryptoError.invalidInput("Invalid UUID for KeyUsageBudget")
        }
    }

    private func loadStateLocked(for key: CompositeKey) throws -> KeyBudgetState? {
        if let cached = states[key] {
            return cached
        }
        if let persistence, let loaded = try persistence.loadState(namespace: key.namespace, keyId: key.keyId) {
            states[key] = loaded
            return loaded
        }
        return nil
    }

    private func persistStateLocked(_ state: KeyBudgetState, for key: CompositeKey) throws {
        if let persistence {
            try persistence.saveState(state)
        }
        states[key] = state
    }
}
