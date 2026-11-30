import Foundation
import VaultLensContracts

public enum VaultCryptoError: Error, LocalizedError, Equatable, Sendable {
    case invalidBase64Url(String)
    case invalidInput(String)
    case policyDenied(String)
    case quotaExceeded(String)
    case staleOperation(String)
    case vaultLocked
    case authenticationFailed
    case biometricUnavailable(String)
    case keychainError(Int32)
    case keyDerivationFailed(Int32)

    public var safeErrorCode: SafeErrorCode {
        switch self {
        case .invalidBase64Url, .invalidInput:
            return .invalidInput
        case .policyDenied, .vaultLocked, .authenticationFailed:
            return .policyDenied
        case .quotaExceeded:
            return .quota
        case .staleOperation:
            return .staleOperation
        case .biometricUnavailable:
            return .capabilityUnavailable
        case .keychainError:
            return .storageUnavailable
        case .keyDerivationFailed:
            return .internalError
        }
    }

    public var safeError: SafeError {
        SafeError.of(safeErrorCode)
    }

    public var errorDescription: String? {
        switch self {
        case .invalidBase64Url(let message):
            return message
        case .invalidInput(let message):
            return message
        case .policyDenied(let message):
            return message
        case .quotaExceeded(let message):
            return message
        case .staleOperation(let message):
            return message
        case .vaultLocked:
            return "Vault session is locked"
        case .authenticationFailed:
            return "Authenticated decryption or canary verification failed"
        case .biometricUnavailable(let message):
            return message
        case .keychainError(let status):
            return "Keychain operation failed with status \(status)"
        case .keyDerivationFailed(let status):
            return "PBKDF2 key derivation failed with status \(status)"
        }
    }
}

public enum Base64Url {
    public static func encode(_ data: Data) -> String {
        if data.isEmpty {
            return ""
        }
        return data.base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    public static func decode(_ string: String) throws -> Data {
        if string.isEmpty {
            return Data()
        }

        let utf8 = Array(string.utf8)
        guard utf8.count % 4 != 1 else {
            throw VaultCryptoError.invalidBase64Url("Invalid unpadded Base64URL length: \(utf8.count)")
        }

        for byte in utf8 {
            let isUpper = byte >= 0x41 && byte <= 0x5A
            let isLower = byte >= 0x61 && byte <= 0x7A
            let isDigit = byte >= 0x30 && byte <= 0x39
            let isHyphen = byte == 0x2D
            let isUnderscore = byte == 0x5F
            if !(isUpper || isLower || isDigit || isHyphen || isUnderscore) {
                throw VaultCryptoError.invalidBase64Url("Invalid character in Base64URL input")
            }
        }

        var standard = string
            .replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
        let remainder = standard.utf8.count % 4
        if remainder != 0 {
            standard.append(String(repeating: "=", count: 4 - remainder))
        }

        guard let decoded = Data(base64Encoded: standard, options: []) else {
            throw VaultCryptoError.invalidBase64Url("Malformed Base64URL payload")
        }

        // Reject non-canonical trailing bits to match Web & Android strict Base64URL validation.
        guard encode(decoded) == string else {
            throw VaultCryptoError.invalidBase64Url("Non-canonical Base64URL trailing bits")
        }

        return decoded
    }

    public static func decode(_ string: String, minBytes: Int, maxBytes: Int) throws -> Data {
        guard minBytes >= 0, maxBytes >= minBytes else {
            throw VaultCryptoError.invalidInput("Invalid Base64URL byte bounds")
        }
        let maxEncodedLength = ((maxBytes * 4) + 2) / 3
        guard string.utf8.count <= maxEncodedLength else {
            throw VaultCryptoError.invalidBase64Url("Base64URL input exceeds maximum encoded length")
        }
        let decoded = try decode(string)
        guard (minBytes...maxBytes).contains(decoded.count) else {
            throw VaultCryptoError.invalidBase64Url("Decoded Base64URL byte count out of bounds")
        }
        return decoded
    }
}
