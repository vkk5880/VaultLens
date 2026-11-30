import FirebaseAppCheck
import FirebaseCore
import Foundation

/// Identifies the App Check provider factory strategy selected for the current build configuration.
public enum AppCheckFactoryKind: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case debug = "DEBUG"
    case releaseAppAttestOrDeviceCheck = "RELEASE_APP_ATTEST_OR_DEVICE_CHECK"
}

/// Production Release App Check provider factory (`firebase-ios-sdk` `13.2.0`).
///
/// Prefers Apple `AppAttestProvider` on supported iOS 14.0+ hardware and falls back cleanly
/// to `DeviceCheckProvider` when `AppAttestProvider` is unavailable.
@objc(ReleaseAppCheckProviderFactory)
public final class ReleaseAppCheckProviderFactory: NSObject, AppCheckProviderFactory {
    public override init() {
        super.init()
    }

    public func createProvider(with app: FirebaseApp) -> AppCheckProvider? {
        if #available(iOS 14.0, *) {
            let attestProvider: AppCheckProvider? = AppAttestProvider(app: app)
            if let attestProvider {
                return attestProvider
            }
        }
        return DeviceCheckProvider(app: app)
    }
}

/// Installs the appropriate Firebase App Check provider factory strictly BEFORE `FirebaseApp.configure()`.
///
/// Security invariants:
/// - Never hardcodes a debug token literal in source code.
/// - In `#if DEBUG`, reads optional `ProcessInfo.processInfo.environment["AppCheckDebugToken"]` and,
///   when non-empty and non-placeholder, forwards it to `setenv("FIRAAppCheckDebugToken", token, 1)`
///   prior to installing `AppCheckDebugProviderFactory()`.
/// - In `#else` (Release), installs `ReleaseAppCheckProviderFactory()`.
public enum AppCheckBootstrap {
    public static let debugTokenEnvironmentKey = "AppCheckDebugToken"
    public static let firebaseDebugTokenEnvironmentKey = "FIRAAppCheckDebugToken"

    private static let lock = NSLock()
    private static var installedKind: AppCheckFactoryKind?

    /// Indicates whether the binary was compiled with the `DEBUG` flag.
    public static var isDebugBuildConfiguration: Bool {
        #if DEBUG
        return true
        #else
        return false
        #endif
    }

    /// Resolves the `AppCheckFactoryKind` for a given build configuration flag.
    public static func selectFactoryKind(isDebugBuild: Bool = isDebugBuildConfiguration) -> AppCheckFactoryKind {
        isDebugBuild ? .debug : .releaseAppAttestOrDeviceCheck
    }

    /// Extracts a non-empty, non-placeholder App Check debug token from an environment dictionary.
    /// Rejects blank strings, unexpanded Xcode build variables (`$(...)`), and template placeholders.
    public static func sanitizedDebugToken(from environment: [String: String]) -> String? {
        guard let raw = environment[debugTokenEnvironmentKey]?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty else {
            return nil
        }

        let upper = raw.uppercased()
        if raw.hasPrefix("$(") ||
            raw.hasPrefix("<") ||
            upper.contains("YOUR_DEBUG_TOKEN") ||
            upper.contains("PLACEHOLDER") ||
            upper.contains("REPLACE_ME") {
            return nil
        }
        return raw
    }

    /// Constructs the concrete `AppCheckProviderFactory` for `kind`.
    public static func makeProviderFactory(
        for kind: AppCheckFactoryKind,
        environment: [String: String] = ProcessInfo.processInfo.environment,
        propagateEnvironmentToken: Bool = false
    ) -> AppCheckProviderFactory {
        switch kind {
        case .debug:
            if propagateEnvironmentToken, let token = sanitizedDebugToken(from: environment) {
                setenv(firebaseDebugTokenEnvironmentKey, token, 1)
            }
            return AppCheckDebugProviderFactory()
        case .releaseAppAttestOrDeviceCheck:
            return ReleaseAppCheckProviderFactory()
        }
    }

    /// Returns the concrete Objective-C / Swift class name of the factory instantiated for `kind`
    /// so unit tests can assert factory selection without directly importing `FirebaseAppCheck`.
    public static func providerFactoryClassName(
        for kind: AppCheckFactoryKind,
        environment: [String: String] = [:]
    ) -> String {
        let factory = makeProviderFactory(
            for: kind,
            environment: environment,
            propagateEnvironmentToken: false
        )
        return String(describing: type(of: factory))
    }

    /// Returns the factory kind already installed in this process, if `installProviderFactoryBeforeConfigure` ran.
    public static var currentInstalledFactoryKind: AppCheckFactoryKind? {
        lock.lock()
        defer { lock.unlock() }
        return installedKind
    }

    /// Installs the build-appropriate `AppCheckProviderFactory` once before `FirebaseApp.configure()`.
    @discardableResult
    public static func installProviderFactoryBeforeConfigure(
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> AppCheckFactoryKind {
        lock.lock()
        defer { lock.unlock() }

        if let existing = installedKind {
            return existing
        }

        #if DEBUG
        if let token = sanitizedDebugToken(from: environment) {
            setenv(firebaseDebugTokenEnvironmentKey, token, 1)
        }
        AppCheck.setAppCheckProviderFactory(AppCheckDebugProviderFactory())
        installedKind = .debug
        return .debug
        #else
        AppCheck.setAppCheckProviderFactory(ReleaseAppCheckProviderFactory())
        installedKind = .releaseAppAttestOrDeviceCheck
        return .releaseAppAttestOrDeviceCheck
        #endif
    }
}
