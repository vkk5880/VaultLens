import FirebaseCore
import Foundation

/// Validated, non-placeholder Firebase iOS configuration parsed from `GoogleService-Info.plist`.
public struct ValidatedFirebaseConfig: Sendable, Equatable, Hashable {
    public let googleAppId: String
    public let apiKey: String
    public let projectId: String
    public let bundleId: String
    public let clientId: String?
    public let reversedClientId: String?
    public let gcmSenderId: String?

    public init(
        googleAppId: String,
        apiKey: String,
        projectId: String,
        bundleId: String,
        clientId: String? = nil,
        reversedClientId: String? = nil,
        gcmSenderId: String? = nil
    ) {
        self.googleAppId = googleAppId
        self.apiKey = apiKey
        self.projectId = projectId
        self.bundleId = bundleId
        self.clientId = clientId
        self.reversedClientId = reversedClientId
        self.gcmSenderId = gcmSenderId
    }
}

/// Outcome of validating a `GoogleService-Info.plist` payload via `FirebaseConfigValidator`.
public enum FirebaseConfigValidationResult: Sendable, Equatable {
    case valid(ValidatedFirebaseConfig)
    case invalid(reasons: [String])

    public var isValid: Bool {
        if case .valid = self {
            return true
        }
        return false
    }

    public var config: ValidatedFirebaseConfig? {
        if case .valid(let validated) = self {
            return validated
        }
        return nil
    }

    public var failureReasons: [String] {
        if case .invalid(let reasons) = self {
            return reasons
        }
        return []
    }
}

/// Validates `GoogleService-Info.plist` keys (`GOOGLE_APP_ID`, `API_KEY`, `PROJECT_ID`, `BUNDLE_ID`)
/// to ensure real, non-placeholder Firebase credentials are present before calling `FirebaseApp.configure()`.
public enum FirebaseConfigValidator {
    public static let expectedAppBundleId = "com.vaultlens.ios"

    public enum Keys {
        public static let googleAppId = "GOOGLE_APP_ID"
        public static let apiKey = "API_KEY"
        public static let projectId = "PROJECT_ID"
        public static let bundleId = "BUNDLE_ID"
        public static let clientId = "CLIENT_ID"
        public static let reversedClientId = "REVERSED_CLIENT_ID"
        public static let gcmSenderId = "GCM_SENDER_ID"
    }

    private static let placeholderTokens: [String] = [
        "YOUR_",
        "REPLACE_",
        "PLACEHOLDER",
        "TODO",
        "EXAMPLE",
        "DUMMY",
        "CHANGEME",
        "000000000000",
        "1234567890",
    ]

    /// Validates a parsed `GoogleService-Info.plist` dictionary.
    public static func validate(
        dictionary: [String: Any],
        expectedBundleId: String? = nil
    ) -> FirebaseConfigValidationResult {
        var reasons: [String] = []

        let googleAppId = nonPlaceholderString(for: Keys.googleAppId, in: dictionary, reasons: &reasons)
        let apiKey = nonPlaceholderString(for: Keys.apiKey, in: dictionary, reasons: &reasons)
        let projectId = nonPlaceholderString(for: Keys.projectId, in: dictionary, reasons: &reasons)
        let bundleId = nonPlaceholderString(for: Keys.bundleId, in: dictionary, reasons: &reasons)

        if let googleAppId {
            let parts = googleAppId.split(separator: ":")
            if parts.count < 4 || !googleAppId.contains(":ios:") {
                reasons.append("GOOGLE_APP_ID must match Firebase iOS app ID format '<version>:<project_number>:ios:<app_hash>'.")
            }
        }

        if let apiKey {
            if !apiKey.hasPrefix("AIza") || apiKey.count < 30 {
                reasons.append("API_KEY must be a valid Firebase Web/iOS API key starting with 'AIza'.")
            }
        }

        if let projectId {
            if projectId.count < 4 || projectId.contains(" ") {
                reasons.append("PROJECT_ID must be a valid non-empty Firebase project slug.")
            }
        }

        if let bundleId {
            if !bundleId.contains(".") || bundleId.contains(" ") {
                reasons.append("BUNDLE_ID must be a valid reverse-DNS iOS bundle identifier.")
            }
            if let expectedBundleId, !expectedBundleId.isEmpty, bundleId != expectedBundleId {
                reasons.append("BUNDLE_ID '\(bundleId)' does not match expected '\(expectedBundleId)'.")
            }
        }

        guard reasons.isEmpty,
              let validAppId = googleAppId,
              let validApiKey = apiKey,
              let validProjectId = projectId,
              let validBundleId = bundleId else {
            return .invalid(reasons: reasons)
        }

        let clientId = optionalCleanString(dictionary[Keys.clientId])
        let reversedClientId = optionalCleanString(dictionary[Keys.reversedClientId])
        let gcmSenderId = optionalCleanString(dictionary[Keys.gcmSenderId])

        return .valid(
            ValidatedFirebaseConfig(
                googleAppId: validAppId,
                apiKey: validApiKey,
                projectId: validProjectId,
                bundleId: validBundleId,
                clientId: clientId,
                reversedClientId: reversedClientId,
                gcmSenderId: gcmSenderId
            )
        )
    }

    /// Validates raw XML/binary property-list data for `GoogleService-Info.plist`.
    public static func validate(
        plistData: Data,
        expectedBundleId: String? = nil
    ) -> FirebaseConfigValidationResult {
        guard !plistData.isEmpty else {
            return .invalid(reasons: ["GoogleService-Info.plist data is empty."])
        }

        do {
            let rawObject = try PropertyListSerialization.propertyList(
                from: plistData,
                options: [],
                format: nil
            )
            guard let dict = rawObject as? [String: Any] else {
                return .invalid(reasons: ["GoogleService-Info.plist root object must be a dictionary."])
            }
            return validate(dictionary: dict, expectedBundleId: expectedBundleId)
        } catch {
            return .invalid(reasons: ["Failed to parse GoogleService-Info.plist XML/binary plist."])
        }
    }

    /// Validates `GoogleService-Info.plist` at a file URL.
    public static func validate(
        plistURL: URL,
        expectedBundleId: String? = nil
    ) -> FirebaseConfigValidationResult {
        guard let data = try? Data(contentsOf: plistURL) else {
            return .invalid(reasons: ["Unable to read GoogleService-Info.plist at path '\(plistURL.lastPathComponent)'."])
        }
        return validate(plistData: data, expectedBundleId: expectedBundleId)
    }

    /// Locates and validates `GoogleService-Info.plist` inside the given `Bundle`.
    public static func validateBundledConfig(
        in bundle: Bundle = .main,
        resourceName: String = "GoogleService-Info",
        expectedBundleId: String? = expectedAppBundleId
    ) -> FirebaseConfigValidationResult {
        guard let path = bundle.path(forResource: resourceName, ofType: "plist") else {
            return .invalid(reasons: ["\(resourceName).plist not found in bundle."])
        }
        return validate(plistURL: URL(fileURLWithPath: path), expectedBundleId: expectedBundleId)
    }

    // MARK: - Private Validation Helpers

    private static func nonPlaceholderString(
        for key: String,
        in dictionary: [String: Any],
        reasons: inout [String]
    ) -> String? {
        guard let rawValue = dictionary[key] as? String else {
            reasons.append("Missing required string key '\(key)'.")
            return nil
        }

        let trimmed = rawValue.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            reasons.append("Required key '\(key)' must not be empty.")
            return nil
        }

        if isPlaceholderValue(trimmed) {
            reasons.append("Required key '\(key)' contains a placeholder value.")
            return nil
        }

        return trimmed
    }

    private static func optionalCleanString(_ raw: Any?) -> String? {
        guard let str = raw as? String else { return nil }
        let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !isPlaceholderValue(trimmed) else { return nil }
        return trimmed
    }

    public static func isPlaceholderValue(_ candidate: String) -> Bool {
        let trimmed = candidate.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return true }
        if trimmed.hasPrefix("$(") || (trimmed.hasPrefix("<") && trimmed.hasSuffix(">")) {
            return true
        }
        let upper = trimmed.uppercased()
        for token in placeholderTokens where upper.contains(token) {
            return true
        }
        return false
    }
}

/// Safely configures `FirebaseApp` only after `AppCheckBootstrap` is installed and `GoogleService-Info.plist` passes validation.
public enum FirebaseBootstrap {
    private static let lock = NSLock()

    public static var isConfigured: Bool {
        FirebaseApp.app() != nil
    }

    /// Configures the default `FirebaseApp` if not already configured and `GoogleService-Info.plist` is present and valid.
    @discardableResult
    public static func configureIfPossible(bundle: Bundle = .main) -> Bool {
        lock.lock()
        defer { lock.unlock() }

        if FirebaseApp.app() != nil {
            return true
        }

        guard let plistPath = bundle.path(forResource: "GoogleService-Info", ofType: "plist") else {
            return false
        }

        let validation = FirebaseConfigValidator.validate(
            plistURL: URL(fileURLWithPath: plistPath),
            expectedBundleId: nil
        )
        guard validation.isValid else {
            return false
        }

        // Guarantee App Check provider factory is always registered prior to FirebaseApp.configure().
        if AppCheckBootstrap.currentInstalledFactoryKind == nil {
            _ = AppCheckBootstrap.installProviderFactoryBeforeConfigure()
        }

        FirebaseApp.configure()
        return FirebaseApp.app() != nil
    }
}
