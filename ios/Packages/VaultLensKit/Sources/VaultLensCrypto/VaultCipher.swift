import CryptoKit
import Foundation
import Security

public struct CiphertextEnvelope: Codable, Sendable, Equatable, Hashable {
    public static let maxEnvelopeBytes = 512 * 1024
    public static let maxCiphertextBase64Chars = ((maxEnvelopeBytes + VaultCipher.tagByteCount) * 4 + 2) / 3

    public let identity: EnvelopeIdentity
    public let iv: String
    public let ciphertext: String

    public init(identity: EnvelopeIdentity, iv: String, ciphertext: String) throws {
        guard iv.utf8.count == 16 else {
            throw VaultCryptoError.invalidInput("CiphertextEnvelope IV must be 16 Base64URL chars")
        }
        guard (22...Self.maxCiphertextBase64Chars).contains(ciphertext.utf8.count) else {
            throw VaultCryptoError.invalidInput("CiphertextEnvelope ciphertext length out of bounds")
        }
        _ = try Base64Url.decode(iv, minBytes: VaultCipher.ivByteCount, maxBytes: VaultCipher.ivByteCount)
        self.identity = identity
        self.iv = iv
        self.ciphertext = ciphertext
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let identity = try container.decode(EnvelopeIdentity.self, forKey: .identity)
        let iv = try container.decode(String.self, forKey: .iv)
        let ciphertext = try container.decode(String.self, forKey: .ciphertext)
        try self.init(identity: identity, iv: iv, ciphertext: ciphertext)
    }

    private enum CodingKeys: String, CodingKey {
        case identity
        case iv
        case ciphertext
    }

    public func toCanonicalJsonString() -> String {
        "{\"identity\":\(identity.toCanonicalJsonString()),\"iv\":\(EnvelopeAad.jsonQuote(iv)),\"ciphertext\":\(EnvelopeAad.jsonQuote(ciphertext))}"
    }
}

public enum VaultCipher {
    public static let keyByteCount = 32
    public static let ivByteCount = 12
    public static let tagByteCount = 16

    public static func generateIv() throws -> Data {
        var iv = Data(count: ivByteCount)
        let status = iv.withUnsafeMutableBytes { rawBuffer -> Int32 in
            guard let baseAddress = rawBuffer.baseAddress else {
                return errSecParam
            }
            return SecRandomCopyBytes(kSecRandomDefault, ivByteCount, baseAddress)
        }
        guard status == errSecSuccess else {
            throw VaultCryptoError.keychainError(status)
        }
        return iv
    }

    public static func seal(
        plaintext: Data,
        key: Data,
        aad: Data,
        iv: Data? = nil
    ) throws -> (ivBase64Url: String, ciphertextAndTagBase64Url: String) {
        guard key.count == keyByteCount else {
            throw VaultCryptoError.invalidInput("AES-256-GCM key must be \(keyByteCount) bytes")
        }

        let resolvedIv: Data
        if let iv {
            guard iv.count == ivByteCount else {
                throw VaultCryptoError.invalidInput("AES-GCM IV must be \(ivByteCount) bytes")
            }
            resolvedIv = iv
        } else {
            resolvedIv = try generateIv()
        }

        let nonce: AES.GCM.Nonce
        do {
            nonce = try AES.GCM.Nonce(data: resolvedIv)
        } catch {
            throw VaultCryptoError.invalidInput("Invalid AES-GCM 12-byte nonce")
        }

        let symmetricKey = SymmetricKey(data: key)
        let sealedBox: AES.GCM.SealedBox
        do {
            sealedBox = try AES.GCM.seal(
                plaintext,
                using: symmetricKey,
                nonce: nonce,
                authenticating: aad
            )
        } catch {
            throw VaultCryptoError.policyDenied("AES-GCM seal failed")
        }

        var ciphertextAndTag = Data()
        ciphertextAndTag.reserveCapacity(plaintext.count + tagByteCount)
        ciphertextAndTag.append(contentsOf: sealedBox.ciphertext)
        ciphertextAndTag.append(contentsOf: sealedBox.tag)

        return (
            ivBase64Url: Base64Url.encode(resolvedIv),
            ciphertextAndTagBase64Url: Base64Url.encode(ciphertextAndTag)
        )
    }

    public static func open(
        ivBase64Url: String,
        ciphertextAndTagBase64Url: String,
        key: Data,
        aad: Data
    ) throws -> Data {
        guard key.count == keyByteCount else {
            throw VaultCryptoError.invalidInput("AES-256-GCM key must be \(keyByteCount) bytes")
        }

        let ivData = try Base64Url.decode(ivBase64Url, minBytes: ivByteCount, maxBytes: ivByteCount)
        let combined = try Base64Url.decode(ciphertextAndTagBase64Url)
        guard combined.count >= tagByteCount else {
            throw VaultCryptoError.authenticationFailed
        }

        let ciphertextLength = combined.count - tagByteCount
        let ciphertext = combined.prefix(ciphertextLength)
        let tag = combined.suffix(tagByteCount)

        do {
            let nonce = try AES.GCM.Nonce(data: ivData)
            let sealedBox = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
            let symmetricKey = SymmetricKey(data: key)
            return try AES.GCM.open(sealedBox, using: symmetricKey, authenticating: aad)
        } catch {
            throw VaultCryptoError.authenticationFailed
        }
    }

    public static func sha256Hex(_ data: Data) -> String {
        let digest = SHA256.hash(data: data)
        var hex = ""
        hex.reserveCapacity(64)
        for byte in digest {
            hex.append(String(format: "%02x", byte))
        }
        return hex
    }

    public static func sha256Hex(_ utf8String: String) -> String {
        sha256Hex(Data(utf8String.utf8))
    }
}
