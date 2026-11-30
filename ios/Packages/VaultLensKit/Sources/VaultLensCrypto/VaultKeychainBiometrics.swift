import Foundation
import LocalAuthentication
import Security
import VaultLensContracts

public enum VaultBiometryKind: String, Codable, Sendable, Equatable, Hashable {
    case none = "NONE"
    case faceID = "FACE_ID"
    case touchID = "TOUCH_ID"
    case opticID = "OPTIC_ID"
}

public final class VaultKeychainBiometrics: @unchecked Sendable {
    public static let defaultService = "com.vaultlens.ios.vault.biometrics"

    public let service: String

    public init(service: String = VaultKeychainBiometrics.defaultService) {
        self.service = service
    }

    public var isBiometricAvailable: Bool {
        #if targetEnvironment(simulator)
        return false
        #else
        let context = LAContext()
        var authError: NSError?
        let available = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &authError)
        return available && authError == nil
        #endif
    }

    public var biometryKind: VaultBiometryKind {
        #if targetEnvironment(simulator)
        return .none
        #else
        let context = LAContext()
        var authError: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &authError),
              authError == nil else {
            return .none
        }
        switch context.biometryType {
        case .faceID:
            return .faceID
        case .touchID:
            return .touchID
        case .opticID:
            return .opticID
        case .none:
            return .none
        @unknown default:
            return .none
        }
        #endif
    }

    public func hasEnrolledDek(keyId: String, namespace: String) -> Bool {
        guard isBiometricAvailable else {
            return false
        }
        guard let account = try? accountIdentifier(keyId: keyId, namespace: namespace) else {
            return false
        }

        let context = LAContext()
        context.interactionNotAllowed = true
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
            kSecUseAuthenticationContext as String: context,
            kSecReturnAttributes as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        let status = SecItemCopyMatching(query as CFDictionary, nil)
        return status == errSecSuccess || status == errSecInteractionNotAllowed
    }

    public func saveDek(_ dek: Data, keyId: String, namespace: String) throws {
        guard dek.count == VaultCipher.keyByteCount else {
            throw VaultCryptoError.invalidInput("Biometric DEK must be exactly \(VaultCipher.keyByteCount) bytes")
        }
        let account = try accountIdentifier(keyId: keyId, namespace: namespace)
        guard isBiometricAvailable else {
            throw VaultCryptoError.biometricUnavailable("Biometric authentication is unavailable on this device or simulator")
        }

        var accessControlError: Unmanaged<CFError>?
        guard let accessControl = SecAccessControlCreateWithFlags(
            kCFAllocatorDefault,
            kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
            .biometryCurrentSet,
            &accessControlError
        ) else {
            accessControlError?.release()
            throw VaultCryptoError.biometricUnavailable("Unable to construct Keychain biometric access control")
        }

        let deleteQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
        ]
        _ = SecItemDelete(deleteQuery as CFDictionary)

        let context = LAContext()
        let addQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
            kSecAttrAccessControl as String: accessControl,
            kSecUseAuthenticationContext as String: context,
            kSecValueData as String: dek,
        ]

        let status = SecItemAdd(addQuery as CFDictionary, nil)
        guard status == errSecSuccess else {
            throw VaultCryptoError.keychainError(status)
        }
    }

    public func loadDek(
        keyId: String,
        namespace: String,
        localizedReason: String = "Unlock Sealed Vault"
    ) async throws -> Data {
        let account = try accountIdentifier(keyId: keyId, namespace: namespace)
        guard isBiometricAvailable else {
            throw VaultCryptoError.biometricUnavailable("Biometric authentication is unavailable on this device or simulator")
        }

        let context = LAContext()
        context.localizedFallbackTitle = ""

        do {
            let authenticated = try await context.evaluatePolicy(
                .deviceOwnerAuthenticationWithBiometrics,
                localizedReason: localizedReason
            )
            guard authenticated else {
                throw VaultCryptoError.authenticationFailed
            }
        } catch let cryptoError as VaultCryptoError {
            throw cryptoError
        } catch {
            throw VaultCryptoError.authenticationFailed
        }

        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
            kSecUseAuthenticationContext as String: context,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]

        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess, let dekData = item as? Data else {
            if status == errSecUserCanceled || status == errSecAuthFailed {
                throw VaultCryptoError.authenticationFailed
            }
            throw VaultCryptoError.keychainError(status)
        }
        guard dekData.count == VaultCipher.keyByteCount else {
            throw VaultCryptoError.authenticationFailed
        }
        return dekData
    }

    public func deleteDek(keyId: String, namespace: String) throws {
        let account = try accountIdentifier(keyId: keyId, namespace: namespace)
        #if targetEnvironment(simulator)
        _ = account
        return
        #else
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecAttrSynchronizable as String: false,
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw VaultCryptoError.keychainError(status)
        }
        #endif
    }

    public func deleteAll() throws {
        #if targetEnvironment(simulator)
        return
        #else
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrSynchronizable as String: false,
        ]
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else {
            throw VaultCryptoError.keychainError(status)
        }
        #endif
    }

    private func accountIdentifier(keyId: String, namespace: String) throws -> String {
        do {
            let canonicalNamespace = try requireCanonicalUuid(namespace, fieldName: "namespace")
            let canonicalKeyId = try requireCanonicalUuid(keyId, fieldName: "keyId")
            return "dek.\(canonicalNamespace).\(canonicalKeyId)"
        } catch {
            throw VaultCryptoError.invalidInput("Invalid UUID for biometric Keychain entry")
        }
    }
}
