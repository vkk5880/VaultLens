import Foundation
import VaultLensContracts

public final class VaultSession: @unchecked Sendable {
    private final class SecureDekBuffer {
        private let pointer: UnsafeMutablePointer<UInt8>
        private let count: Int
        private var isZeroized = false

        init(dek: Data) {
            precondition(dek.count == VaultCipher.keyByteCount)
            self.count = VaultCipher.keyByteCount
            self.pointer = UnsafeMutablePointer<UInt8>.allocate(capacity: VaultCipher.keyByteCount)
            dek.withUnsafeBytes { rawBuffer in
                if let src = rawBuffer.bindMemory(to: UInt8.self).baseAddress {
                    self.pointer.initialize(from: src, count: VaultCipher.keyByteCount)
                }
            }
        }

        func copyData() -> Data {
            if isZeroized {
                return Data()
            }
            return Data(bytes: pointer, count: count)
        }

        func zeroize() {
            guard !isZeroized else { return }
            for index in 0..<count {
                pointer[index] = 0
            }
            isZeroized = true
        }

        deinit {
            zeroize()
            pointer.deallocate()
        }
    }

    private let mutex = NSLock()
    private var dekBuffer: SecureDekBuffer?
    private var _lockEpoch: Int64
    private var _activeKeyId: String?
    private var _activeNamespace: String?
    private var _activeEnvelope: KeyEnvelope?
    private var _isReadOnly: Bool = false
    private var _consecutiveFailedUnlocks: Int = 0
    private var lockListeners: [UUID: @Sendable (Int64) -> Void] = [:]

    public let keyUsageBudget: KeyUsageBudget

    public init(
        keyUsageBudget: KeyUsageBudget = KeyUsageBudget(),
        initialLockEpoch: Int64 = 0
    ) {
        self.keyUsageBudget = keyUsageBudget
        self._lockEpoch = max(0, initialLockEpoch)
    }

    deinit {
        mutex.lock()
        dekBuffer?.zeroize()
        dekBuffer = nil
        mutex.unlock()
    }

    public var isUnlocked: Bool {
        mutex.lock()
        defer { mutex.unlock() }
        return dekBuffer != nil
    }

    public var lockEpoch: Int64 {
        mutex.lock()
        defer { mutex.unlock() }
        return _lockEpoch
    }

    public var activeKeyId: String? {
        mutex.lock()
        defer { mutex.unlock() }
        return _activeKeyId
    }

    public var activeNamespace: String? {
        mutex.lock()
        defer { mutex.unlock() }
        return _activeNamespace
    }

    public var activeEnvelope: KeyEnvelope? {
        mutex.lock()
        defer { mutex.unlock() }
        return _activeEnvelope
    }

    public var isReadOnly: Bool {
        mutex.lock()
        defer { mutex.unlock() }
        return _isReadOnly
    }

    public var consecutiveFailedUnlocks: Int {
        mutex.lock()
        defer { mutex.unlock() }
        return _consecutiveFailedUnlocks
    }

    @discardableResult
    public func addLockListener(_ listener: @escaping @Sendable (Int64) -> Void) -> UUID {
        let id = UUID()
        mutex.lock()
        lockListeners[id] = listener
        mutex.unlock()
        return id
    }

    public func removeLockListener(_ id: UUID) {
        mutex.lock()
        lockListeners.removeValue(forKey: id)
        mutex.unlock()
    }

    public func unlock(envelope: KeyEnvelope, passphrase: String) throws {
        try unlockInternal(envelope: envelope, passphrase: passphrase, readOnly: false)
    }

    public func unlockReadOnly(envelope: KeyEnvelope, passphrase: String) throws {
        try unlockInternal(envelope: envelope, passphrase: passphrase, readOnly: true)
    }

    private func unlockInternal(envelope: KeyEnvelope, passphrase: String, readOnly: Bool) throws {
        let startingEpoch: Int64 = {
            mutex.lock()
            defer { mutex.unlock() }
            return _lockEpoch
        }()

        // Run expensive PBKDF2 outside the lock so concurrent scene-phase lock() never blocks.
        var derivedDek: Data
        do {
            derivedDek = try KeyEnvelopeCodec.unlock(envelope: envelope, passphrase: passphrase)
        } catch {
            mutex.lock()
            _consecutiveFailedUnlocks += 1
            mutex.unlock()
            throw error
        }
        defer {
            if !derivedDek.isEmpty {
                derivedDek.resetBytes(in: 0..<derivedDek.count)
            }
        }

        let canonicalNamespace = try requireCanonicalUuid(envelope.namespace, fieldName: "namespace")
        let canonicalKeyId = try requireCanonicalUuid(envelope.keyId, fieldName: "keyId")

        if readOnly {
            try keyUsageBudget.registerImportedRecoveryKey(namespace: canonicalNamespace, keyId: canonicalKeyId)
        } else {
            try keyUsageBudget.registerLocalWriterKey(namespace: canonicalNamespace, keyId: canonicalKeyId)
        }

        mutex.lock()
        defer { mutex.unlock() }

        // If lock() occurred while PBKDF2 was running, fail closed and discard the derived key.
        guard _lockEpoch == startingEpoch else {
            throw VaultCryptoError.staleOperation("Vault session locked during unlock")
        }

        clearUnlockedStateLocked()
        dekBuffer = SecureDekBuffer(dek: derivedDek)
        _activeKeyId = canonicalKeyId
        _activeNamespace = canonicalNamespace
        _activeEnvelope = envelope
        _isReadOnly = readOnly
        _consecutiveFailedUnlocks = 0
    }

    public func unlockWithRawDek(dek: Data, keyId: String, namespace: String) throws {
        try unlockWithRawDek(dek: dek, keyId: keyId, namespace: namespace, envelope: nil, readOnly: false)
    }

    public func unlockWithRawDek(
        dek: Data,
        keyId: String,
        namespace: String,
        envelope: KeyEnvelope?,
        readOnly: Bool = false
    ) throws {
        guard dek.count == VaultCipher.keyByteCount else {
            throw VaultCryptoError.invalidInput("Raw DEK must be exactly \(VaultCipher.keyByteCount) bytes")
        }
        let canonicalKeyId: String
        let canonicalNamespace: String
        do {
            canonicalKeyId = try requireCanonicalUuid(keyId, fieldName: "keyId")
            canonicalNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
        } catch {
            throw VaultCryptoError.invalidInput("keyId and namespace must be canonical UUIDs")
        }

        if let envelope {
            guard envelope.keyId.caseInsensitiveCompare(canonicalKeyId) == .orderedSame,
                  envelope.namespace.caseInsensitiveCompare(canonicalNamespace) == .orderedSame else {
                throw VaultCryptoError.policyDenied("KeyEnvelope identity mismatch")
            }
            try KeyEnvelopeCodec.verifyCanary(envelope: envelope, dek: dek)
        }

        if readOnly {
            try keyUsageBudget.registerImportedRecoveryKey(namespace: canonicalNamespace, keyId: canonicalKeyId)
        } else {
            try keyUsageBudget.registerLocalWriterKey(namespace: canonicalNamespace, keyId: canonicalKeyId)
        }

        mutex.lock()
        defer { mutex.unlock() }

        clearUnlockedStateLocked()
        dekBuffer = SecureDekBuffer(dek: dek)
        _activeKeyId = canonicalKeyId
        _activeNamespace = canonicalNamespace
        _activeEnvelope = envelope
        _isReadOnly = readOnly
        _consecutiveFailedUnlocks = 0
    }

    public func lock() {
        let (newEpoch, listeners): (Int64, [@Sendable (Int64) -> Void]) = {
            mutex.lock()
            defer { mutex.unlock() }
            clearUnlockedStateLocked()
            _lockEpoch += 1
            return (_lockEpoch, Array(lockListeners.values))
        }()

        for listener in listeners {
            listener(newEpoch)
        }
    }

    public func sealRecord(
        recordId: String,
        revision: Int64,
        plaintext: Data,
        namespace: String
    ) throws -> (keyId: String, ivBase64Url: String, ciphertextBase64Url: String) {
        let canonicalRecordId: String
        let canonicalNamespace: String
        do {
            canonicalRecordId = try requireCanonicalUuid(recordId, fieldName: "recordId")
            canonicalNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
        } catch {
            throw VaultCryptoError.invalidInput("recordId and namespace must be canonical UUIDs")
        }
        guard revision >= 1 else {
            throw VaultCryptoError.invalidInput("revision must be >= 1")
        }
        guard plaintext.count <= CiphertextEnvelope.maxEnvelopeBytes else {
            throw VaultCryptoError.quotaExceeded("Vault record plaintext exceeds \(CiphertextEnvelope.maxEnvelopeBytes) bytes")
        }

        let snapshot = try snapshotActiveWriterKey(expectedNamespace: canonicalNamespace)
        var dekCopy = snapshot.dek
        defer {
            if !dekCopy.isEmpty {
                dekCopy.resetBytes(in: 0..<dekCopy.count)
            }
        }

        // Reserve key invocation budget durably BEFORE running AES-GCM encryption.
        _ = try keyUsageBudget.reserve(namespace: canonicalNamespace, keyId: snapshot.keyId)

        let aad = EnvelopeAad.recordAad(
            version: 1,
            purpose: EnvelopePurpose.record.rawValue,
            namespace: canonicalNamespace,
            tier: .vault,
            recordId: canonicalRecordId,
            revision: revision,
            schemaVersion: 1,
            keyId: snapshot.keyId
        )

        let sealed = try VaultCipher.seal(plaintext: plaintext, key: dekCopy, aad: aad)

        // Ensure session was not locked concurrently during encryption.
        guard lockEpoch == snapshot.epoch else {
            throw VaultCryptoError.staleOperation("Vault session locked during sealRecord")
        }

        return (
            keyId: snapshot.keyId,
            ivBase64Url: sealed.ivBase64Url,
            ciphertextBase64Url: sealed.ciphertextAndTagBase64Url
        )
    }

    public func sealRecord(
        recordId: String,
        revision: Int64,
        plaintext: Data
    ) throws -> (keyId: String, ivBase64Url: String, ciphertextBase64Url: String) {
        guard let ns = activeNamespace else {
            throw VaultCryptoError.vaultLocked
        }
        return try sealRecord(recordId: recordId, revision: revision, plaintext: plaintext, namespace: ns)
    }

    public func openRecord(
        recordId: String,
        revision: Int64,
        keyId: String,
        ivBase64Url: String,
        ciphertextBase64Url: String,
        namespace: String
    ) throws -> Data {
        let canonicalRecordId: String
        let canonicalKeyId: String
        let canonicalNamespace: String
        do {
            canonicalRecordId = try requireCanonicalUuid(recordId, fieldName: "recordId")
            canonicalKeyId = try requireCanonicalUuid(keyId, fieldName: "keyId")
            canonicalNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
        } catch {
            throw VaultCryptoError.invalidInput("recordId, keyId, and namespace must be canonical UUIDs")
        }
        guard revision >= 1 else {
            throw VaultCryptoError.invalidInput("revision must be >= 1")
        }

        let snapshot = try snapshotActiveReaderKey(
            expectedNamespace: canonicalNamespace,
            expectedKeyId: canonicalKeyId
        )
        var dekCopy = snapshot.dek
        defer {
            if !dekCopy.isEmpty {
                dekCopy.resetBytes(in: 0..<dekCopy.count)
            }
        }

        let aad = EnvelopeAad.recordAad(
            version: 1,
            purpose: EnvelopePurpose.record.rawValue,
            namespace: canonicalNamespace,
            tier: .vault,
            recordId: canonicalRecordId,
            revision: revision,
            schemaVersion: 1,
            keyId: canonicalKeyId
        )

        var plaintext = try VaultCipher.open(
            ivBase64Url: ivBase64Url,
            ciphertextAndTagBase64Url: ciphertextBase64Url,
            key: dekCopy,
            aad: aad
        )

        guard lockEpoch == snapshot.epoch else {
            if !plaintext.isEmpty {
                plaintext.resetBytes(in: 0..<plaintext.count)
            }
            throw VaultCryptoError.staleOperation("Vault session locked during openRecord")
        }

        return plaintext
    }

    public func openRecord(
        recordId: String,
        revision: Int64,
        keyId: String,
        ivBase64Url: String,
        ciphertextBase64Url: String
    ) throws -> Data {
        guard let ns = activeNamespace else {
            throw VaultCryptoError.vaultLocked
        }
        return try openRecord(
            recordId: recordId,
            revision: revision,
            keyId: keyId,
            ivBase64Url: ivBase64Url,
            ciphertextBase64Url: ciphertextBase64Url,
            namespace: ns
        )
    }

    public func sealEnvelope(
        identity: EnvelopeIdentity,
        plaintext: Data
    ) throws -> CiphertextEnvelope {
        guard identity.tier == .vault else {
            throw VaultCryptoError.policyDenied("VaultSession only seals VAULT tier envelopes")
        }
        guard plaintext.count <= CiphertextEnvelope.maxEnvelopeBytes else {
            throw VaultCryptoError.quotaExceeded("Envelope plaintext exceeds \(CiphertextEnvelope.maxEnvelopeBytes) bytes")
        }

        let snapshot = try snapshotActiveWriterKey(expectedNamespace: identity.namespace)
        guard snapshot.keyId == identity.keyId else {
            throw VaultCryptoError.policyDenied("Envelope keyId does not match active Vault keyId")
        }

        var dekCopy = snapshot.dek
        defer {
            if !dekCopy.isEmpty {
                dekCopy.resetBytes(in: 0..<dekCopy.count)
            }
        }

        _ = try keyUsageBudget.reserve(namespace: identity.namespace, keyId: snapshot.keyId)
        let aad = EnvelopeAad.authenticatedData(identity)
        let sealed = try VaultCipher.seal(plaintext: plaintext, key: dekCopy, aad: aad)

        guard lockEpoch == snapshot.epoch else {
            throw VaultCryptoError.staleOperation("Vault session locked during sealEnvelope")
        }

        return try CiphertextEnvelope(
            identity: identity,
            iv: sealed.ivBase64Url,
            ciphertext: sealed.ciphertextAndTagBase64Url
        )
    }

    public func openEnvelope(
        expectedIdentity: EnvelopeIdentity,
        envelope: CiphertextEnvelope
    ) throws -> Data {
        let expectedAad = EnvelopeAad.authenticatedData(expectedIdentity)
        let claimedAad = EnvelopeAad.authenticatedData(envelope.identity)
        guard expectedAad == claimedAad else {
            throw VaultCryptoError.policyDenied("CiphertextEnvelope identity mismatch")
        }

        let snapshot = try snapshotActiveReaderKey(
            expectedNamespace: expectedIdentity.namespace,
            expectedKeyId: expectedIdentity.keyId
        )
        var dekCopy = snapshot.dek
        defer {
            if !dekCopy.isEmpty {
                dekCopy.resetBytes(in: 0..<dekCopy.count)
            }
        }

        var plaintext = try VaultCipher.open(
            ivBase64Url: envelope.iv,
            ciphertextAndTagBase64Url: envelope.ciphertext,
            key: dekCopy,
            aad: expectedAad
        )

        guard lockEpoch == snapshot.epoch else {
            if !plaintext.isEmpty {
                plaintext.resetBytes(in: 0..<plaintext.count)
            }
            throw VaultCryptoError.staleOperation("Vault session locked during openEnvelope")
        }

        return plaintext
    }

    public func enrollBiometricQuickUnlock(using biometrics: VaultKeychainBiometrics) throws {
        let snapshot: (dek: Data, keyId: String, namespace: String) = try {
            mutex.lock()
            defer { mutex.unlock() }
            guard let buffer = dekBuffer,
                  let keyId = _activeKeyId,
                  let namespace = _activeNamespace else {
                throw VaultCryptoError.vaultLocked
            }
            return (buffer.copyData(), keyId, namespace)
        }()
        var dekCopy = snapshot.dek
        defer {
            if !dekCopy.isEmpty {
                dekCopy.resetBytes(in: 0..<dekCopy.count)
            }
        }
        try biometrics.saveDek(dekCopy, keyId: snapshot.keyId, namespace: snapshot.namespace)
    }

    public func unlockWithBiometrics(
        using biometrics: VaultKeychainBiometrics,
        envelope: KeyEnvelope,
        localizedReason: String = "Unlock Sealed Vault",
        readOnly: Bool = false
    ) async throws {
        var loadedDek = try await biometrics.loadDek(
            keyId: envelope.keyId,
            namespace: envelope.namespace,
            localizedReason: localizedReason
        )
        defer {
            if !loadedDek.isEmpty {
                loadedDek.resetBytes(in: 0..<loadedDek.count)
            }
        }
        try unlockWithRawDek(
            dek: loadedDek,
            keyId: envelope.keyId,
            namespace: envelope.namespace,
            envelope: envelope,
            readOnly: readOnly
        )
    }

    private func snapshotActiveWriterKey(expectedNamespace: String) throws -> (dek: Data, keyId: String, epoch: Int64) {
        mutex.lock()
        defer { mutex.unlock() }

        guard let buffer = dekBuffer,
              let keyId = _activeKeyId,
              let namespace = _activeNamespace else {
            throw VaultCryptoError.vaultLocked
        }
        guard !_isReadOnly else {
            throw VaultCryptoError.policyDenied("Vault session is unlocked in read-only mode")
        }
        guard namespace == expectedNamespace else {
            throw VaultCryptoError.policyDenied("Vault namespace mismatch")
        }
        return (buffer.copyData(), keyId, _lockEpoch)
    }

    private func snapshotActiveReaderKey(
        expectedNamespace: String,
        expectedKeyId: String
    ) throws -> (dek: Data, epoch: Int64) {
        mutex.lock()
        defer { mutex.unlock() }

        guard let buffer = dekBuffer,
              let keyId = _activeKeyId,
              let namespace = _activeNamespace else {
            throw VaultCryptoError.vaultLocked
        }
        guard namespace == expectedNamespace && keyId == expectedKeyId else {
            throw VaultCryptoError.policyDenied("Vault keyId or namespace mismatch")
        }
        return (buffer.copyData(), _lockEpoch)
    }

    private func clearUnlockedStateLocked() {
        dekBuffer?.zeroize()
        dekBuffer = nil
        _activeKeyId = nil
        _activeNamespace = nil
        _activeEnvelope = nil
        _isReadOnly = false
    }
}
