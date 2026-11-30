import Foundation
import SwiftUI
import XCTest
@testable import VaultLensApp

final class VaultLensAppBootstrapTests: XCTestCase {
    private static let expectedBundleId = "com.vaultlens.ios"
    private static let expectedGoogleAppId = "1:102030405060:ios:a1b2c3d4e5f60102030405"
    private static let expectedProjectId = "demo-vaultlens"
    private static let expectedReversedClientId =
        "com.googleusercontent.apps.102030405060-demoiosclient1020304050607080901"

    // MARK: - 1. Bundled & Parsed GoogleService-Info.plist Validation Invariants

    func testBundledGoogleServiceInfoPlistAndInfoPlistUrlSchemeInvariants() throws {
        let configDir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Config")
        let localPlistURL = configDir.appendingPathComponent("GoogleService-Info.plist")
        let examplePlistURL = configDir.appendingPathComponent("GoogleService-Info.plist.example")
        let bundledURL = Bundle.main.url(forResource: "GoogleService-Info", withExtension: "plist")
            ?? (FileManager.default.fileExists(atPath: localPlistURL.path) ? localPlistURL : examplePlistURL)

        let result = FirebaseConfigValidator.validate(
            plistURL: bundledURL,
            expectedBundleId: Self.expectedBundleId
        )

        XCTAssertTrue(result.isValid, "Expected valid GoogleService-Info.plist, got: \(result.failureReasons)")
        let config = try XCTUnwrap(result.config)
        XCTAssertEqual(config.bundleId, Self.expectedBundleId)
        XCTAssertEqual(config.googleAppId, Self.expectedGoogleAppId)
        XCTAssertEqual(config.projectId, Self.expectedProjectId)
        XCTAssertEqual(config.reversedClientId, Self.expectedReversedClientId)
        XCTAssertTrue(config.apiKey.hasPrefix("AIza"))
        XCTAssertGreaterThanOrEqual(config.apiKey.count, 30)

        // When hosted inside VaultLensApp.app, verify Info.plist privacy strings & Google Sign-In URL scheme
        if Bundle.main.bundleIdentifier == Self.expectedBundleId {
            let bundledValidation = FirebaseConfigValidator.validateBundledConfig(
                in: .main,
                expectedBundleId: Self.expectedBundleId
            )
            XCTAssertTrue(bundledValidation.isValid)

            let urlTypes = Bundle.main.object(forInfoDictionaryKey: "CFBundleURLTypes") as? [[String: Any]]
            let allSchemes = (urlTypes ?? []).flatMap { ($0["CFBundleURLSchemes"] as? [String]) ?? [] }
            XCTAssertTrue(
                allSchemes.contains(Self.expectedReversedClientId),
                "App Info.plist CFBundleURLSchemes must include REVERSED_CLIENT_ID for Google Sign-In"
            )

            let requiredUsageKeys = [
                "NSFaceIDUsageDescription",
                "NSMicrophoneUsageDescription",
                "NSSpeechRecognitionUsageDescription",
                "NSPhotoLibraryUsageDescription",
            ]
            for usageKey in requiredUsageKeys {
                let value = (Bundle.main.object(forInfoDictionaryKey: usageKey) as? String)?
                    .trimmingCharacters(in: .whitespacesAndNewlines)
                XCTAssertNotNil(value, "Missing required privacy usage description key \(usageKey)")
                XCTAssertFalse(value?.isEmpty ?? true, "Empty privacy usage description key \(usageKey)")
            }
        }
    }

    func testFirebaseConfigValidatorRejectsPlaceholderMissingAndMalformedCredentials() throws {
        // 1. Valid synthetic dictionary passes
        let validDict: [String: Any] = [
            "GOOGLE_APP_ID": Self.expectedGoogleAppId,
            "API_KEY": "AIzaSyDemoIosKey10203040506070809010203",
            "PROJECT_ID": Self.expectedProjectId,
            "BUNDLE_ID": Self.expectedBundleId,
            "REVERSED_CLIENT_ID": Self.expectedReversedClientId,
        ]
        let validXmlData = try PropertyListSerialization.data(
            fromPropertyList: validDict,
            format: .xml,
            options: 0
        )
        XCTAssertTrue(
            FirebaseConfigValidator.validate(
                plistData: validXmlData,
                expectedBundleId: Self.expectedBundleId
            ).isValid
        )

        // 2. Placeholder tokens fail closed
        let placeholderDict: [String: Any] = [
            "GOOGLE_APP_ID": "1:000000000000:ios:abcdef",
            "API_KEY": "YOUR_API_KEY_HERE",
            "PROJECT_ID": "<PROJECT_ID>",
            "BUNDLE_ID": "$(PRODUCT_BUNDLE_IDENTIFIER)",
        ]
        let placeholderResult = FirebaseConfigValidator.validate(dictionary: placeholderDict)
        XCTAssertFalse(placeholderResult.isValid)
        XCTAssertGreaterThanOrEqual(placeholderResult.failureReasons.count, 4)

        // 3. Non-iOS GOOGLE_APP_ID or mismatched BUNDLE_ID fails closed
        var wrongPlatformDict = validDict
        wrongPlatformDict["GOOGLE_APP_ID"] = "1:102030405060:android:a1b2c3d4e5f60102030405"
        XCTAssertFalse(FirebaseConfigValidator.validate(dictionary: wrongPlatformDict).isValid)

        let mismatchedBundleResult = FirebaseConfigValidator.validate(
            dictionary: validDict,
            expectedBundleId: "com.example.otherapp"
        )
        XCTAssertFalse(mismatchedBundleResult.isValid)

        // 4. Empty or corrupt plist bytes fail closed without crashing
        XCTAssertFalse(FirebaseConfigValidator.validate(plistData: Data()).isValid)
        XCTAssertFalse(FirebaseConfigValidator.validate(plistData: Data("not-valid-xml".utf8)).isValid)
    }

    // MARK: - 2. AppCheckBootstrap Factory Selection & Debug Token Environment Handling

    func testAppCheckBootstrapFactorySelectionAndEnvironmentDebugTokenSanitization() {
        XCTAssertEqual(AppCheckBootstrap.selectFactoryKind(isDebugBuild: true), .debug)
        XCTAssertEqual(
            AppCheckBootstrap.selectFactoryKind(isDebugBuild: false),
            .releaseAppAttestOrDeviceCheck
        )

        let debugFactoryName = AppCheckBootstrap.providerFactoryClassName(for: .debug)
        XCTAssertTrue(
            debugFactoryName.localizedCaseInsensitiveContains("DebugProviderFactory"),
            "Expected AppCheckDebugProviderFactory in debug mode, got \(debugFactoryName)"
        )

        let releaseFactoryName = AppCheckBootstrap.providerFactoryClassName(for: .releaseAppAttestOrDeviceCheck)
        XCTAssertEqual(releaseFactoryName, "ReleaseAppCheckProviderFactory")

        // Verify unexpanded Xcode scheme variables and placeholders are rejected
        XCTAssertNil(AppCheckBootstrap.sanitizedDebugToken(from: [:]))
        XCTAssertNil(AppCheckBootstrap.sanitizedDebugToken(from: ["AppCheckDebugToken": "   "]))
        XCTAssertNil(AppCheckBootstrap.sanitizedDebugToken(from: ["AppCheckDebugToken": "$(APP_CHECK_DEBUG_TOKEN)"]))
        XCTAssertNil(AppCheckBootstrap.sanitizedDebugToken(from: ["AppCheckDebugToken": "<YOUR_DEBUG_TOKEN>"]))
        XCTAssertNil(AppCheckBootstrap.sanitizedDebugToken(from: ["AppCheckDebugToken": "YOUR_DEBUG_TOKEN"]))

        // Verify valid UUID debug token is preserved cleanly
        let sampleToken = "8f4b2c10-6e91-4d3a-9c12-77ab34cd56ef"
        XCTAssertEqual(
            AppCheckBootstrap.sanitizedDebugToken(from: ["AppCheckDebugToken": "  \(sampleToken)\n"]),
            sampleToken
        )

        // Verify idempotent installation matches build configuration
        let installed = AppCheckBootstrap.installProviderFactoryBeforeConfigure()
        XCTAssertEqual(installed, AppCheckBootstrap.selectFactoryKind())
        XCTAssertEqual(AppCheckBootstrap.currentInstalledFactoryKind, installed)
    }

    // MARK: - 3. PrivacyScreenShield Lifecycle & Capture Predicates

    func testPrivacyScreenShieldPredicatesForVaultCaptureAndScenePhaseTransitions() {
        XCTAssertFalse(
            PrivacyScreenShield<EmptyView>.shouldEnableSecureCaptureCanvas(
                isVaultUnlocked: false,
                hasRevealedSecrets: false
            )
        )
        XCTAssertTrue(
            PrivacyScreenShield<EmptyView>.shouldEnableSecureCaptureCanvas(
                isVaultUnlocked: true,
                hasRevealedSecrets: false
            )
        )
        XCTAssertTrue(
            PrivacyScreenShield<EmptyView>.shouldEnableSecureCaptureCanvas(
                isVaultUnlocked: false,
                hasRevealedSecrets: true
            )
        )

        XCTAssertFalse(
            PrivacyScreenShield<EmptyView>.shouldShowPrivacyOverlay(
                for: .active,
                isAppResigningActive: false
            )
        )
        XCTAssertTrue(
            PrivacyScreenShield<EmptyView>.shouldShowPrivacyOverlay(
                for: .inactive,
                isAppResigningActive: false
            )
        )
        XCTAssertTrue(
            PrivacyScreenShield<EmptyView>.shouldShowPrivacyOverlay(
                for: .background,
                isAppResigningActive: false
            )
        )
        XCTAssertTrue(
            PrivacyScreenShield<EmptyView>.shouldShowPrivacyOverlay(
                for: .active,
                isAppResigningActive: true
            )
        )

        XCTAssertFalse(PrivacyScreenShield<EmptyView>.shouldLockVaultOnBackground(for: .active))
        XCTAssertFalse(PrivacyScreenShield<EmptyView>.shouldLockVaultOnBackground(for: .inactive))
        XCTAssertTrue(PrivacyScreenShield<EmptyView>.shouldLockVaultOnBackground(for: .background))
    }
}
