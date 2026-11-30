import CommonCrypto
import Foundation
import Security

public enum KeyDerivation {
    public static let kdfVersion: Int = 1
    public static let defaultIterations: Int = 600_000
    public static let minIterations: Int = 600_000
    public static let maxIterations: Int = 2_000_000
    public static let defaultSaltBytes: Int = 16
    public static let minSaltBytes: Int = 16
    public static let maxSaltBytes: Int = 64
    public static let maxPasswordUtf8Bytes: Int = 1_024
    public static let derivedKeyBytes: Int = 32

    public static func generateSalt(byteCount: Int = defaultSaltBytes) throws -> Data {
        guard (minSaltBytes...maxSaltBytes).contains(byteCount) else {
            throw VaultCryptoError.invalidInput("Salt length must be in \(minSaltBytes)...\(maxSaltBytes) bytes")
        }
        var salt = Data(count: byteCount)
        let status = salt.withUnsafeMutableBytes { rawBuffer -> Int32 in
            guard let baseAddress = rawBuffer.baseAddress else {
                return errSecParam
            }
            return SecRandomCopyBytes(kSecRandomDefault, byteCount, baseAddress)
        }
        guard status == errSecSuccess else {
            throw VaultCryptoError.keyDerivationFailed(status)
        }
        return salt
    }

    public static func freshKdfParams(
        iterations: Int = defaultIterations,
        saltByteCount: Int = defaultSaltBytes
    ) throws -> KdfParams {
        guard (minIterations...maxIterations).contains(iterations) else {
            throw VaultCryptoError.invalidInput("PBKDF2 iterations must be in \(minIterations)...\(maxIterations)")
        }
        let salt = try generateSalt(byteCount: saltByteCount)
        return KdfParams(version: kdfVersion, iterations: iterations, salt: Base64Url.encode(salt))
    }

    public static func deriveKek(
        passphrase: String,
        salt: Data,
        iterations: Int = defaultIterations
    ) throws -> Data {
        // Use exact raw UTF-8 bytes without trimming or Unicode normalization.
        var passwordBytes = Data(passphrase.utf8)
        defer {
            if !passwordBytes.isEmpty {
                passwordBytes.resetBytes(in: 0..<passwordBytes.count)
            }
        }
        return try deriveKek(passphraseBytes: passwordBytes, salt: salt, iterations: iterations)
    }

    public static func deriveKek(
        password: String,
        salt: Data,
        iterations: Int = defaultIterations
    ) throws -> Data {
        try deriveKek(passphrase: password, salt: salt, iterations: iterations)
    }

    public static func deriveKek(
        passphrase: String,
        params: KdfParams
    ) throws -> Data {
        guard params.version == kdfVersion else {
            throw VaultCryptoError.invalidInput("Unsupported KDF version: \(params.version)")
        }
        guard (minIterations...maxIterations).contains(params.iterations) else {
            throw VaultCryptoError.invalidInput("PBKDF2 iterations must be in \(minIterations)...\(maxIterations)")
        }
        let salt = try Base64Url.decode(params.salt, minBytes: minSaltBytes, maxBytes: maxSaltBytes)
        return try deriveKek(passphrase: passphrase, salt: salt, iterations: params.iterations)
    }

    public static func deriveKek(
        password: String,
        params: KdfParams
    ) throws -> Data {
        try deriveKek(passphrase: password, params: params)
    }

    public static func deriveKek(
        passphraseBytes: Data,
        salt: Data,
        iterations: Int = defaultIterations
    ) throws -> Data {
        guard (1...maxPasswordUtf8Bytes).contains(passphraseBytes.count) else {
            throw VaultCryptoError.invalidInput("Passphrase UTF-8 byte length must be in 1...\(maxPasswordUtf8Bytes)")
        }
        guard (minSaltBytes...maxSaltBytes).contains(salt.count) else {
            throw VaultCryptoError.invalidInput("Salt byte length must be in \(minSaltBytes)...\(maxSaltBytes)")
        }
        guard (minIterations...maxIterations).contains(iterations) else {
            throw VaultCryptoError.invalidInput("PBKDF2 iterations must be in \(minIterations)...\(maxIterations)")
        }

        var derivedKey = Data(count: derivedKeyBytes)
        let status = passphraseBytes.withUnsafeBytes { passwordRawBuffer -> Int32 in
            let passwordPtr = passwordRawBuffer.bindMemory(to: CChar.self).baseAddress
            return salt.withUnsafeBytes { saltRawBuffer -> Int32 in
                let saltPtr = saltRawBuffer.bindMemory(to: UInt8.self).baseAddress
                return derivedKey.withUnsafeMutableBytes { derivedRawBuffer -> Int32 in
                    let derivedPtr = derivedRawBuffer.bindMemory(to: UInt8.self).baseAddress
                    return CCKeyDerivationPBKDF(
                        CCPBKDFAlgorithm(kCCPBKDF2),
                        passwordPtr,
                        passphraseBytes.count,
                        saltPtr,
                        salt.count,
                        CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256),
                        UInt32(iterations),
                        derivedPtr,
                        derivedKeyBytes
                    )
                }
            }
        }

        guard status == Int32(kCCSuccess) else {
            derivedKey.resetBytes(in: 0..<derivedKey.count)
            throw VaultCryptoError.keyDerivationFailed(status)
        }
        return derivedKey
    }
}
