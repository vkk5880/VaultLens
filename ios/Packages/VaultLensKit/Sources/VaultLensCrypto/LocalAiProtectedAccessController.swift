import Foundation

public enum VaultIdleTimeoutOption: Int, Codable, CaseIterable, Sendable, Equatable, Hashable, Identifiable {
    case oneMinute = 60
    case fiveMinutes = 300
    case fifteenMinutes = 900

    public var id: Int {
        rawValue
    }

    public var displayLabel: String {
        switch self {
        case .oneMinute:
            return "1 min"
        case .fiveMinutes:
            return "5 min"
        case .fifteenMinutes:
            return "15 min"
        }
    }

    public var seconds: TimeInterval {
        TimeInterval(rawValue)
    }
}

public enum ProtectedLocalAiDuration: String, Codable, CaseIterable, Sendable, Equatable, Hashable, Identifiable {
    case currentSession = "SESSION"
    case fifteenMinutes = "15_MIN"
    case oneHour = "1_HOUR"

    public var id: String {
        rawValue
    }

    public var displayLabel: String {
        switch self {
        case .currentSession:
            return "This Session"
        case .fifteenMinutes:
            return "15 Minutes"
        case .oneHour:
            return "1 Hour"
        }
    }

    public var durationSeconds: TimeInterval? {
        switch self {
        case .currentSession:
            return nil
        case .fifteenMinutes:
            return 900
        case .oneHour:
            return 3600
        }
    }
}

public final class VaultAutoLockController: @unchecked Sendable {
    public let vaultSession: VaultSession

    private let mutex = NSLock()
    private var _timeoutOption: VaultIdleTimeoutOption
    private var _lastActivityAt: Date

    public init(
        vaultSession: VaultSession,
        initialTimeout: VaultIdleTimeoutOption = .fiveMinutes
    ) {
        self.vaultSession = vaultSession
        self._timeoutOption = initialTimeout
        self._lastActivityAt = Date()
    }

    public var timeoutOption: VaultIdleTimeoutOption {
        get {
            mutex.lock()
            defer { mutex.unlock() }
            return _timeoutOption
        }
        set {
            mutex.lock()
            _timeoutOption = newValue
            mutex.unlock()
        }
    }

    public var lastActivityAt: Date {
        mutex.lock()
        defer { mutex.unlock() }
        return _lastActivityAt
    }

    public func recordActivity(now: Date = Date()) {
        mutex.lock()
        _lastActivityAt = now
        mutex.unlock()
    }

    @discardableResult
    public func checkIdleAndLockIfNeeded(now: Date = Date()) -> Bool {
        guard vaultSession.isUnlocked else {
            return false
        }

        let shouldLock: Bool = {
            mutex.lock()
            defer { mutex.unlock() }
            return now.timeIntervalSince(_lastActivityAt) >= _timeoutOption.seconds
        }()

        guard shouldLock, vaultSession.isUnlocked else {
            return false
        }

        vaultSession.lock()
        return true
    }
}

public final class LocalAiProtectedAccessController: @unchecked Sendable {
    public let vaultSession: VaultSession

    private let mutex = NSLock()
    private var enabledFlag: Bool = false
    private var _activeDuration: ProtectedLocalAiDuration?
    private var _expiresAt: Date?
    private var observers: [UUID: @Sendable (Bool) -> Void] = [:]
    private var lockListenerId: UUID?

    public init(vaultSession: VaultSession) {
        self.vaultSession = vaultSession
        self.lockListenerId = vaultSession.addLockListener { [weak self] _ in
            self?.disable()
        }
    }

    deinit {
        if let lockListenerId {
            vaultSession.removeLockListener(lockListenerId)
        }
    }

    public var isEnabled: Bool {
        evaluateState(at: Date()).isEnabled
    }

    @discardableResult
    public func isEnabled(at now: Date) -> Bool {
        evaluateState(at: now).isEnabled
    }

    public var activeDuration: ProtectedLocalAiDuration? {
        mutex.lock()
        defer { mutex.unlock() }
        return _activeDuration
    }

    public var expiresAt: Date? {
        mutex.lock()
        defer { mutex.unlock() }
        return _expiresAt
    }

    public func remainingLabel(now: Date = Date()) -> String? {
        let state = evaluateState(at: now)
        guard state.isEnabled else {
            return nil
        }
        guard let currentExpiresAt = state.expiresAt else {
            return "Session"
        }
        let remainingSeconds = currentExpiresAt.timeIntervalSince(now)
        guard remainingSeconds > 0 else {
            return nil
        }
        let minutes = max(1, Int((remainingSeconds / 60.0).rounded(.up)))
        return "\(minutes)m left"
    }

    public func enableWithPassphrase(
        passphrase: String,
        envelope: KeyEnvelope,
        duration: ProtectedLocalAiDuration = .currentSession,
        now: Date = Date()
    ) throws {
        let startingEpoch = vaultSession.lockEpoch

        if !vaultSession.isUnlocked {
            try vaultSession.unlock(envelope: envelope, passphrase: passphrase)
        } else {
            if let activeNamespace = vaultSession.activeNamespace,
               let activeKeyId = vaultSession.activeKeyId {
                guard envelope.namespace.caseInsensitiveCompare(activeNamespace) == .orderedSame,
                      envelope.keyId.caseInsensitiveCompare(activeKeyId) == .orderedSame else {
                    throw VaultCryptoError.policyDenied("KeyEnvelope identity does not match active Vault session")
                }
            }
            var dek = try KeyEnvelopeCodec.unlock(envelope: envelope, passphrase: passphrase)
            defer {
                if !dek.isEmpty {
                    dek.resetBytes(in: 0..<dek.count)
                }
            }
        }

        guard vaultSession.isUnlocked, vaultSession.lockEpoch == startingEpoch else {
            throw VaultCryptoError.staleOperation("Vault session locked during protected Local AI grant")
        }

        let computedExpiry = duration.durationSeconds.map { now.addingTimeInterval($0) }
        let snapshotObservers: [@Sendable (Bool) -> Void] = {
            mutex.lock()
            defer { mutex.unlock() }
            enabledFlag = true
            _activeDuration = duration
            _expiresAt = computedExpiry
            return Array(observers.values)
        }()

        for observer in snapshotObservers {
            observer(true)
        }
    }

    public func disable() {
        let snapshotObservers: [@Sendable (Bool) -> Void] = {
            mutex.lock()
            defer { mutex.unlock() }
            enabledFlag = false
            _activeDuration = nil
            _expiresAt = nil
            return Array(observers.values)
        }()

        for observer in snapshotObservers {
            observer(false)
        }
    }

    @discardableResult
    public func addObserver(_ observer: @escaping @Sendable (Bool) -> Void) -> UUID {
        let id = UUID()
        mutex.lock()
        observers[id] = observer
        mutex.unlock()
        return id
    }

    public func removeObserver(_ id: UUID) {
        mutex.lock()
        observers.removeValue(forKey: id)
        mutex.unlock()
    }

    private func evaluateState(at now: Date) -> (isEnabled: Bool, expiresAt: Date?) {
        let sessionUnlocked = vaultSession.isUnlocked

        var revokedObservers: [@Sendable (Bool) -> Void] = []
        let result: (isEnabled: Bool, expiresAt: Date?) = {
            mutex.lock()
            defer { mutex.unlock() }

            guard enabledFlag else {
                return (false, nil)
            }

            if !sessionUnlocked {
                enabledFlag = false
                _activeDuration = nil
                _expiresAt = nil
                revokedObservers = Array(observers.values)
                return (false, nil)
            }

            if let currentExpiresAt = _expiresAt, now >= currentExpiresAt {
                enabledFlag = false
                _activeDuration = nil
                _expiresAt = nil
                revokedObservers = Array(observers.values)
                return (false, nil)
            }

            return (true, _expiresAt)
        }()

        for observer in revokedObservers {
            observer(false)
        }

        return result
    }
}
