import Foundation
import Security
import VaultLensContracts

public struct KdfParams: Codable, Sendable, Equatable, Hashable {
    public let version: Int
    public let iterations: Int
    public let salt: String

    public init(
        version: Int = KeyDerivation.kdfVersion,
        iterations: Int = KeyDerivation.defaultIterations,
        salt: String
    ) {
        self.version = version
        self.iterations = iterations
        self.salt = salt
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let version = try container.decode(Int.self, forKey: .version)
        let iterations = try container.decode(Int.self, forKey: .iterations)
        let salt = try container.decode(String.self, forKey: .salt)
        let candidate = KdfParams(version: version, iterations: iterations, salt: salt)
        try candidate.validate()
        self = candidate
    }

    public func validate() throws {
        guard version == KeyDerivation.kdfVersion else {
            throw VaultCryptoError.invalidInput("Unsupported KdfParams version: \(version)")
        }
        guard (KeyDerivation.minIterations...KeyDerivation.maxIterations).contains(iterations) else {
            throw VaultCryptoError.invalidInput("KdfParams iterations out of bounds: \(iterations)")
        }
        guard (22...86).contains(salt.utf8.count) else {
            throw VaultCryptoError.invalidInput("KdfParams salt Base64URL length out of bounds")
        }
        _ = try Base64Url.decode(
            salt,
            minBytes: KeyDerivation.minSaltBytes,
            maxBytes: KeyDerivation.maxSaltBytes
        )
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case iterations
        case salt
    }
}

public struct KeySealedBox: Codable, Sendable, Equatable, Hashable {
    public let iv: String
    public let ciphertext: String

    public init(iv: String, ciphertext: String) {
        self.iv = iv
        self.ciphertext = ciphertext
    }
}

public struct KeyEnvelope: Codable, Sendable, Equatable, Hashable {
    public static let canaryString = "VaultLens:key-canary:v1"

    public let version: Int
    public let namespace: String
    public let keyId: String
    public let kdf: KdfParams
    public let wrapIv: String
    public let wrappedKey: String
    public let canaryIv: String
    public let canaryCiphertext: String

    public var wrapped: KeySealedBox {
        KeySealedBox(iv: wrapIv, ciphertext: wrappedKey)
    }

    public var canary: KeySealedBox {
        KeySealedBox(iv: canaryIv, ciphertext: canaryCiphertext)
    }

    public init(
        version: Int = 1,
        namespace: String,
        keyId: String,
        kdf: KdfParams,
        wrapIv: String,
        wrappedKey: String,
        canaryIv: String,
        canaryCiphertext: String
    ) {
        self.version = version
        self.namespace = namespace.lowercased()
        self.keyId = keyId.lowercased()
        self.kdf = kdf
        self.wrapIv = wrapIv
        self.wrappedKey = wrappedKey
        self.canaryIv = canaryIv
        self.canaryCiphertext = canaryCiphertext
    }

    public init(
        version: Int = 1,
        namespace: String,
        keyId: String,
        kdf: KdfParams,
        wrapped: KeySealedBox,
        canary: KeySealedBox
    ) {
        self.init(
            version: version,
            namespace: namespace,
            keyId: keyId,
            kdf: kdf,
            wrapIv: wrapped.iv,
            wrappedKey: wrapped.ciphertext,
            canaryIv: canary.iv,
            canaryCiphertext: canary.ciphertext
        )
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let version = try container.decode(Int.self, forKey: .version)
        let namespace = try container.decode(String.self, forKey: .namespace)
        let keyId = try container.decode(String.self, forKey: .keyId)
        let kdf = try container.decode(KdfParams.self, forKey: .kdf)

        let resolvedWrapIv: String
        let resolvedWrappedKey: String
        let resolvedCanaryIv: String
        let resolvedCanaryCiphertext: String

        if container.contains(.wrapped) || container.contains(.canary) {
            let wrappedBox = try container.decode(KeySealedBox.self, forKey: .wrapped)
            let canaryBox = try container.decode(KeySealedBox.self, forKey: .canary)
            resolvedWrapIv = wrappedBox.iv
            resolvedWrappedKey = wrappedBox.ciphertext
            resolvedCanaryIv = canaryBox.iv
            resolvedCanaryCiphertext = canaryBox.ciphertext
        } else {
            resolvedWrapIv = try container.decode(String.self, forKey: .wrapIv)
            resolvedWrappedKey = try container.decode(String.self, forKey: .wrappedKey)
            resolvedCanaryIv = try container.decode(String.self, forKey: .canaryIv)
            resolvedCanaryCiphertext = try container.decode(String.self, forKey: .canaryCiphertext)
        }

        let candidate = KeyEnvelope(
            version: version,
            namespace: namespace,
            keyId: keyId,
            kdf: kdf,
            wrapIv: resolvedWrapIv,
            wrappedKey: resolvedWrappedKey,
            canaryIv: resolvedCanaryIv,
            canaryCiphertext: resolvedCanaryCiphertext
        )
        try candidate.validate()
        self = candidate
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: WireCodingKeys.self)
        try container.encode(version, forKey: .version)
        try container.encode(namespace, forKey: .namespace)
        try container.encode(keyId, forKey: .keyId)
        try container.encode(kdf, forKey: .kdf)
        try container.encode(wrapped, forKey: .wrapped)
        try container.encode(canary, forKey: .canary)
    }

    public func validate() throws {
        guard version == 1 else {
            throw VaultCryptoError.invalidInput("Unsupported KeyEnvelope version: \(version)")
        }
        do {
            _ = try requireCanonicalUuid(namespace, fieldName: "namespace")
            _ = try requireCanonicalUuid(keyId, fieldName: "keyId")
        } catch {
            throw VaultCryptoError.invalidInput("Invalid UUID in KeyEnvelope")
        }
        try kdf.validate()

        let expectedWrappedBytes = VaultCipher.keyByteCount + VaultCipher.tagByteCount
        let expectedCanaryBytes = KeyEnvelopeCodec.canaryData.count + VaultCipher.tagByteCount
        _ = try Base64Url.decode(wrapIv, minBytes: VaultCipher.ivByteCount, maxBytes: VaultCipher.ivByteCount)
        _ = try Base64Url.decode(wrappedKey, minBytes: expectedWrappedBytes, maxBytes: expectedWrappedBytes)
        _ = try Base64Url.decode(canaryIv, minBytes: VaultCipher.ivByteCount, maxBytes: VaultCipher.ivByteCount)
        _ = try Base64Url.decode(canaryCiphertext, minBytes: expectedCanaryBytes, maxBytes: expectedCanaryBytes)
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case namespace
        case keyId
        case kdf
        case wrapped
        case canary
        case wrapIv
        case wrappedKey
        case canaryIv
        case canaryCiphertext
    }

    private enum WireCodingKeys: String, CodingKey {
        case version
        case namespace
        case keyId
        case kdf
        case wrapped
        case canary
    }
}

public enum KeyEnvelopeCodec {
    public static let canaryPlaintext = "VaultLens:key-canary:v1"
    public static let canaryData = Data(canaryPlaintext.utf8)

    public static func generateDek() throws -> Data {
        var dek = Data(count: VaultCipher.keyByteCount)
        let status = dek.withUnsafeMutableBytes { rawBuffer -> Int32 in
            guard let baseAddress = rawBuffer.baseAddress else {
                return errSecParam
            }
            return SecRandomCopyBytes(kSecRandomDefault, VaultCipher.keyByteCount, baseAddress)
        }
        guard status == errSecSuccess else {
            throw VaultCryptoError.keychainError(status)
        }
        return dek
    }

    public static func create(
        passphrase: String,
        namespace: String,
        keyId: String = UUID().uuidString.lowercased(),
        dek: Data? = nil,
        iterations: Int = KeyDerivation.defaultIterations
    ) throws -> (envelope: KeyEnvelope, dek: Data) {
        let canonicalNamespace: String
        let canonicalKeyId: String
        do {
            canonicalNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
            canonicalKeyId = try requireCanonicalUuid(keyId, fieldName: "keyId")
        } catch {
            throw VaultCryptoError.invalidInput("KeyEnvelope namespace and keyId must be canonical UUIDs")
        }

        let rawDek: Data
        if let dek {
            guard dek.count == VaultCipher.keyByteCount else {
                throw VaultCryptoError.invalidInput("DEK must be exactly \(VaultCipher.keyByteCount) bytes")
            }
            rawDek = dek
        } else {
            rawDek = try generateDek()
        }

        let kdf = try KeyDerivation.freshKdfParams(iterations: iterations)
        var kek = try KeyDerivation.deriveKek(passphrase: passphrase, params: kdf)
        defer {
            if !kek.isEmpty {
                kek.resetBytes(in: 0..<kek.count)
            }
        }

        let wrapAad = EnvelopeAad.wrappingAad(
            version: 1,
            namespace: canonicalNamespace,
            keyId: canonicalKeyId,
            kdfVersion: kdf.version,
            iterations: kdf.iterations,
            saltBase64Url: kdf.salt
        )
        let wrapped = try VaultCipher.seal(plaintext: rawDek, key: kek, aad: wrapAad)

        let cAad = EnvelopeAad.canaryAad(
            version: 1,
            namespace: canonicalNamespace,
            keyId: canonicalKeyId
        )
        let canary = try VaultCipher.seal(plaintext: canaryData, key: rawDek, aad: cAad)

        let envelope = KeyEnvelope(
            version: 1,
            namespace: canonicalNamespace,
            keyId: canonicalKeyId,
            kdf: kdf,
            wrapIv: wrapped.ivBase64Url,
            wrappedKey: wrapped.ciphertextAndTagBase64Url,
            canaryIv: canary.ivBase64Url,
            canaryCiphertext: canary.ciphertextAndTagBase64Url
        )
        return (envelope: envelope, dek: rawDek)
    }

    public static func unlock(
        envelope: KeyEnvelope,
        passphrase: String
    ) throws -> Data {
        // Validate structural invariants & Base64URL lengths BEFORE spending PBKDF2 CPU budget.
        do {
            try envelope.validate()
        } catch {
            throw VaultCryptoError.policyDenied("Invalid KeyEnvelope structure")
        }

        var kek: Data
        do {
            kek = try KeyDerivation.deriveKek(passphrase: passphrase, params: envelope.kdf)
        } catch {
            throw VaultCryptoError.authenticationFailed
        }
        defer {
            if !kek.isEmpty {
                kek.resetBytes(in: 0..<kek.count)
            }
        }

        let wrapAad = EnvelopeAad.wrappingAad(
            version: envelope.version,
            namespace: envelope.namespace,
            keyId: envelope.keyId,
            kdfVersion: envelope.kdf.version,
            iterations: envelope.kdf.iterations,
            saltBase64Url: envelope.kdf.salt
        )

        var rawDek: Data
        do {
            rawDek = try VaultCipher.open(
                ivBase64Url: envelope.wrapIv,
                ciphertextAndTagBase64Url: envelope.wrappedKey,
                key: kek,
                aad: wrapAad
            )
        } catch {
            throw VaultCryptoError.authenticationFailed
        }

        guard rawDek.count == VaultCipher.keyByteCount else {
            if !rawDek.isEmpty {
                rawDek.resetBytes(in: 0..<rawDek.count)
            }
            throw VaultCryptoError.authenticationFailed
        }

        do {
            try verifyCanary(envelope: envelope, dek: rawDek)
            return rawDek
        } catch {
            rawDek.resetBytes(in: 0..<rawDek.count)
            throw VaultCryptoError.authenticationFailed
        }
    }

    public static func verifyCanary(envelope: KeyEnvelope, dek: Data) throws {
        guard dek.count == VaultCipher.keyByteCount, envelope.version == 1 else {
            throw VaultCryptoError.authenticationFailed
        }
        let expectedCanaryBytes = canaryData.count + VaultCipher.tagByteCount
        _ = try Base64Url.decode(envelope.canaryIv, minBytes: VaultCipher.ivByteCount, maxBytes: VaultCipher.ivByteCount)
        _ = try Base64Url.decode(envelope.canaryCiphertext, minBytes: expectedCanaryBytes, maxBytes: expectedCanaryBytes)

        let cAad = EnvelopeAad.canaryAad(
            version: envelope.version,
            namespace: envelope.namespace,
            keyId: envelope.keyId
        )
        var openedCanary = try VaultCipher.open(
            ivBase64Url: envelope.canaryIv,
            ciphertextAndTagBase64Url: envelope.canaryCiphertext,
            key: dek,
            aad: cAad
        )
        defer {
            if !openedCanary.isEmpty {
                openedCanary.resetBytes(in: 0..<openedCanary.count)
            }
        }
        guard openedCanary == canaryData else {
            throw VaultCryptoError.authenticationFailed
        }
    }

    public static func rewrap(
        envelope: KeyEnvelope,
        oldPassphrase: String,
        newPassphrase: String,
        iterations: Int? = nil
    ) throws -> KeyEnvelope {
        var rawDek = try unlock(envelope: envelope, passphrase: oldPassphrase)
        defer {
            if !rawDek.isEmpty {
                rawDek.resetBytes(in: 0..<rawDek.count)
            }
        }

        let targetIterations = iterations ?? envelope.kdf.iterations
        let nextKdf = try KeyDerivation.freshKdfParams(iterations: targetIterations)
        var nextKek = try KeyDerivation.deriveKek(passphrase: newPassphrase, params: nextKdf)
        defer {
            if !nextKek.isEmpty {
                nextKek.resetBytes(in: 0..<nextKek.count)
            }
        }

        let wrapAad = EnvelopeAad.wrappingAad(
            version: envelope.version,
            namespace: envelope.namespace,
            keyId: envelope.keyId,
            kdfVersion: nextKdf.version,
            iterations: nextKdf.iterations,
            saltBase64Url: nextKdf.salt
        )
        let wrapped = try VaultCipher.seal(plaintext: rawDek, key: nextKek, aad: wrapAad)
        let candidate = KeyEnvelope(
            version: envelope.version,
            namespace: envelope.namespace,
            keyId: envelope.keyId,
            kdf: nextKdf,
            wrapIv: wrapped.ivBase64Url,
            wrappedKey: wrapped.ciphertextAndTagBase64Url,
            canaryIv: envelope.canaryIv,
            canaryCiphertext: envelope.canaryCiphertext
        )

        var verifiedDek = try unlock(envelope: candidate, passphrase: newPassphrase)
        verifiedDek.resetBytes(in: 0..<verifiedDek.count)
        return candidate
    }
}
