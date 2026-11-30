import Foundation
import VaultLensContracts
import VaultLensCrypto

/// Portable cross-platform recovery transfer payload containing a PBKDF2-wrapped `KeyEnvelope`,
/// explicit `namespace` + `keyId`, `tier`, and a tamper-evident SHA-256 checksum.
///
/// Strictly NEVER embeds or transports raw unwrapped DEK bytes.
public struct RecoveryTransferBundle: Codable, Sendable, Equatable, Hashable {
    public let version: Int
    public let tier: StorageTier
    public let namespace: String
    public let keyId: String
    public let envelope: KeyEnvelope
    public let sha256Hex: String
    public let deviceLabel: String

    public init(
        version: Int = 1,
        tier: StorageTier = .normal,
        namespace: String? = nil,
        keyId: String? = nil,
        envelope: KeyEnvelope,
        sha256Hex: String? = nil,
        deviceLabel: String = ""
    ) throws {
        guard version == 1 else {
            throw SafeError.of(.invalidInput, message: "Unsupported RecoveryTransferBundle version")
        }
        do {
            try envelope.validate()
        } catch {
            throw SafeError.of(.invalidInput, message: "Invalid KeyEnvelope inside RecoveryTransferBundle")
        }

        let cleanLabel = String(deviceLabel.trimmingCharacters(in: .whitespacesAndNewlines).prefix(64))
        let resolvedNamespace: String
        if let namespace {
            let canonical = (try? requireCanonicalUuid(namespace, fieldName: "namespace")) ?? ""
            guard canonical == envelope.namespace else {
                throw SafeError.of(.policyDenied, message: "RecoveryTransferBundle namespace mismatch")
            }
            resolvedNamespace = canonical
        } else {
            resolvedNamespace = envelope.namespace
        }

        let resolvedKeyId: String
        if let keyId {
            let canonical = (try? requireCanonicalUuid(keyId, fieldName: "keyId")) ?? ""
            guard canonical == envelope.keyId else {
                throw SafeError.of(.policyDenied, message: "RecoveryTransferBundle keyId mismatch")
            }
            resolvedKeyId = canonical
        } else {
            resolvedKeyId = envelope.keyId
        }

        let expectedChecksum = RecoveryTransferCodec.computeChecksum(
            version: version,
            tier: tier,
            envelope: envelope,
            deviceLabel: cleanLabel
        )
        let resolvedChecksum = sha256Hex ?? expectedChecksum
        guard isLowerHexSha256(resolvedChecksum) && resolvedChecksum == expectedChecksum else {
            throw SafeError.of(.policyDenied, message: "RecoveryTransferBundle SHA-256 checksum verification failed")
        }

        self.version = version
        self.tier = tier
        self.namespace = resolvedNamespace
        self.keyId = resolvedKeyId
        self.envelope = envelope
        self.sha256Hex = resolvedChecksum
        self.deviceLabel = cleanLabel
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let version = try container.decodeIfPresent(Int.self, forKey: .version) ?? 1
        let tier = try container.decode(StorageTier.self, forKey: .tier)
        let envelope = try container.decode(KeyEnvelope.self, forKey: .envelope)
        let namespace = try container.decodeIfPresent(String.self, forKey: .namespace)
        let keyId = try container.decodeIfPresent(String.self, forKey: .keyId)
        let sha256Hex = try container.decode(String.self, forKey: .sha256Hex)
        let deviceLabel = try container.decodeIfPresent(String.self, forKey: .deviceLabel) ?? ""

        try self.init(
            version: version,
            tier: tier,
            namespace: namespace,
            keyId: keyId,
            envelope: envelope,
            sha256Hex: sha256Hex,
            deviceLabel: deviceLabel
        )
    }

    private enum CodingKeys: String, CodingKey {
        case version
        case tier
        case namespace
        case keyId
        case envelope
        case sha256Hex
        case deviceLabel
    }
}

public typealias RecoveryTransferPayload = RecoveryTransferBundle

/// Encodes and decodes portable JSON and `vaultlens-recovery://v1/` QR recovery bundles
/// with deterministic SHA-256 integrity verification matching Web and Android.
public enum RecoveryTransferCodec {
    public static let qrUriPrefix = "vaultlens-recovery://v1/"
    public static let maxTransferChars = 24_576
    public static let maxUriDecodedBytes = 16_384

    private static let forbiddenRawKeyFields: Set<String> = [
        "dek", "rawDek", "rawKey", "unwrappedKey", "secretBytes",
    ]

    /// Emits `KeyEnvelope` JSON in exact cross-platform Web/Android key insertion order:
    /// `version`, `namespace`, `keyId`, `kdf` (`version`, `iterations`, `salt`),
    /// `wrapped` (`iv`, `ciphertext`), `canary` (`iv`, `ciphertext`).
    public static func canonicalEnvelopeJson(_ envelope: KeyEnvelope) -> String {
        let kdfJson = "{\"version\":\(envelope.kdf.version),\"iterations\":\(envelope.kdf.iterations),\"salt\":\(EnvelopeAad.jsonQuote(envelope.kdf.salt))}"
        let wrappedJson = "{\"iv\":\(EnvelopeAad.jsonQuote(envelope.wrapIv)),\"ciphertext\":\(EnvelopeAad.jsonQuote(envelope.wrappedKey))}"
        let canaryJson = "{\"iv\":\(EnvelopeAad.jsonQuote(envelope.canaryIv)),\"ciphertext\":\(EnvelopeAad.jsonQuote(envelope.canaryCiphertext))}"
        return "{\"version\":\(envelope.version),\"namespace\":\(EnvelopeAad.jsonQuote(envelope.namespace)),\"keyId\":\(EnvelopeAad.jsonQuote(envelope.keyId)),\"kdf\":\(kdfJson),\"wrapped\":\(wrappedJson),\"canary\":\(canaryJson)}"
    }

    public static func computeChecksum(
        version: Int = 1,
        tier: StorageTier,
        envelope: KeyEnvelope,
        deviceLabel: String = ""
    ) -> String {
        let cleanLabel = String(deviceLabel.trimmingCharacters(in: .whitespacesAndNewlines).prefix(64))
        let canonical = "\(version)|\(tier.rawValue)|\(canonicalEnvelopeJson(envelope))|\(cleanLabel)"
        return VaultCipher.sha256Hex(canonical)
    }

    public static func encodeJson(_ bundle: RecoveryTransferBundle) -> String {
        let envJson = canonicalEnvelopeJson(bundle.envelope)
        return "{\"version\":\(bundle.version),\"tier\":\(EnvelopeAad.jsonQuote(bundle.tier.rawValue)),\"namespace\":\(EnvelopeAad.jsonQuote(bundle.namespace)),\"keyId\":\(EnvelopeAad.jsonQuote(bundle.keyId)),\"envelope\":\(envJson),\"sha256Hex\":\(EnvelopeAad.jsonQuote(bundle.sha256Hex)),\"deviceLabel\":\(EnvelopeAad.jsonQuote(bundle.deviceLabel))}"
    }

    public static func encodeJson(
        envelope: KeyEnvelope,
        tier: StorageTier = .normal,
        deviceLabel: String = "iOS"
    ) throws -> String {
        let bundle = try RecoveryTransferBundle(
            version: 1,
            tier: tier,
            namespace: envelope.namespace,
            keyId: envelope.keyId,
            envelope: envelope,
            deviceLabel: deviceLabel
        )
        return encodeJson(bundle)
    }

    public static func encodeQrPayload(_ bundle: RecoveryTransferBundle) -> String {
        let json = encodeJson(bundle)
        return qrUriPrefix + Base64Url.encode(Data(json.utf8))
    }

    public static func encodeQrPayload(
        envelope: KeyEnvelope,
        tier: StorageTier = .normal,
        deviceLabel: String = "iOS"
    ) throws -> String {
        let bundle = try RecoveryTransferBundle(
            version: 1,
            tier: tier,
            namespace: envelope.namespace,
            keyId: envelope.keyId,
            envelope: envelope,
            deviceLabel: deviceLabel
        )
        return encodeQrPayload(bundle)
    }

    /// Wraps an already-unlocked 32-byte `dek` under a user-chosen `recoveryPassphrase`
    /// (preserving exact UTF-8 passphrase bytes without trimming or Unicode normalization)
    /// into a signed `RecoveryTransferBundle`.
    public static func createBundle(
        dek: Data,
        namespace: String,
        keyId: String,
        recoveryPassphrase: String,
        tier: StorageTier = .normal,
        deviceLabel: String = "iOS",
        iterations: Int = KeyDerivation.defaultIterations
    ) throws -> RecoveryTransferBundle {
        guard dek.count == VaultCipher.keyByteCount else {
            throw SafeError.of(.invalidInput, message: "DEK must be 32 bytes")
        }
        guard (1...KeyDerivation.maxPasswordUtf8Bytes).contains(recoveryPassphrase.utf8.count) else {
            throw SafeError.of(.invalidInput, message: "Recovery passphrase UTF-8 byte length must be 1...1024")
        }
        let wrapped: (envelope: KeyEnvelope, dek: Data)
        do {
            wrapped = try KeyEnvelopeCodec.create(
                passphrase: recoveryPassphrase,
                namespace: namespace,
                keyId: keyId,
                dek: dek,
                iterations: iterations
            )
        } catch let cryptoError as VaultCryptoError {
            throw cryptoError.safeError
        }
        var copy = wrapped.dek
        if !copy.isEmpty {
            copy.resetBytes(in: 0..<copy.count)
        }
        return try RecoveryTransferBundle(
            version: 1,
            tier: tier,
            namespace: wrapped.envelope.namespace,
            keyId: wrapped.envelope.keyId,
            envelope: wrapped.envelope,
            deviceLabel: deviceLabel
        )
    }

    /// Decodes a `RecoveryTransferBundle` from portable JSON, a `vaultlens-recovery://v1/` QR payload,
    /// or a raw Web `KeyEnvelope` v1 JSON object while strictly verifying SHA-256 checksums and rejecting
    /// any payload containing raw unwrapped key fields.
    public static func decode(
        _ rawInput: String,
        defaultTier: StorageTier = .normal
    ) throws -> RecoveryTransferBundle {
        let trimmed = rawInput.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty && trimmed.utf8.count <= maxTransferChars else {
            throw SafeError.of(.invalidInput, message: "Recovery transfer payload is empty or exceeds size limit")
        }

        let jsonString: String
        let isQrUri = trimmed.hasPrefix(qrUriPrefix)
        if isQrUri {
            let encoded = String(trimmed.dropFirst(qrUriPrefix.count)).trimmingCharacters(in: .whitespacesAndNewlines)
            let decodedData: Data
            do {
                decodedData = try Base64Url.decode(encoded, minBytes: 1, maxBytes: maxUriDecodedBytes)
            } catch {
                throw SafeError.of(.invalidInput, message: "Invalid Base64URL in recovery QR URI")
            }
            guard let str = String(data: decodedData, encoding: .utf8) else {
                throw SafeError.of(.invalidInput, message: "Recovery QR payload is not valid UTF-8")
            }
            jsonString = str
        } else {
            jsonString = trimmed
        }

        guard let jsonData = jsonString.data(using: .utf8),
              let jsonObj = try? JSONSerialization.jsonObject(with: jsonData, options: []) as? [String: Any] else {
            throw SafeError.of(.invalidInput, message: "Recovery payload must be a valid JSON object")
        }

        if containsForbiddenKey(jsonObj, depth: 1) {
            throw SafeError.of(.policyDenied, message: "Recovery payload must never contain raw unwrapped DEK fields")
        }

        let isWrappedBundle = isQrUri ||
            jsonObj["envelope"] != nil ||
            jsonObj["sha256Hex"] != nil ||
            jsonObj["tier"] != nil

        if isWrappedBundle {
            do {
                return try JSONDecoder().decode(RecoveryTransferBundle.self, from: jsonData)
            } catch let safeError as SafeError {
                throw safeError
            } catch {
                throw SafeError.of(.invalidInput, message: "Malformed RecoveryTransferBundle JSON")
            }
        }

        let rawEnvelope: KeyEnvelope
        do {
            rawEnvelope = try JSONDecoder().decode(KeyEnvelope.self, from: jsonData)
        } catch {
            throw SafeError.of(.invalidInput, message: "Malformed raw KeyEnvelope JSON")
        }

        return try RecoveryTransferBundle(
            version: 1,
            tier: defaultTier,
            namespace: rawEnvelope.namespace,
            keyId: rawEnvelope.keyId,
            envelope: rawEnvelope,
            deviceLabel: ""
        )
    }

    /// Unlocks and canary-verifies a `RecoveryTransferBundle` with `passphrase`, returning the 32-byte DEK.
    public static func unlockBundle(
        _ bundle: RecoveryTransferBundle,
        passphrase: String,
        expectedNamespace: String? = nil,
        expectedKeyId: String? = nil
    ) throws -> Data {
        let targetNs = expectedNamespace ?? bundle.namespace
        let targetKeyId = expectedKeyId ?? bundle.keyId
        guard KeyProvisioning.verifyRecoveryIdentity(
            envelope: bundle.envelope,
            expectedNamespace: targetNs,
            expectedKeyId: targetKeyId
        ) else {
            throw SafeError.of(.policyDenied, message: "RecoveryTransferBundle identity mismatch")
        }
        do {
            return try KeyEnvelopeCodec.unlock(envelope: bundle.envelope, passphrase: passphrase)
        } catch let cryptoError as VaultCryptoError {
            throw cryptoError.safeError
        }
    }

    private static func containsForbiddenKey(_ value: Any, depth: Int) -> Bool {
        if depth > 8 { return true }
        if let dict = value as? [String: Any] {
            for (k, v) in dict {
                if forbiddenRawKeyFields.contains(k) {
                    return true
                }
                if containsForbiddenKey(v, depth: depth + 1) {
                    return true
                }
            }
        } else if let array = value as? [Any] {
            for item in array where containsForbiddenKey(item, depth: depth + 1) {
                return true
            }
        }
        return false
    }
}
