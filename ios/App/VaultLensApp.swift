import Foundation
import SwiftUI
import VaultLensPolicy
import VaultLensUI

/// Main iOS & iPadOS application entry point for VaultLens.
///
/// Enforces the mandatory initialization sequence inside `init()` so Firebase singletons
/// are never touched before App Check and `FirebaseApp.configure()` complete:
/// 1. `AppCheckBootstrap.installProviderFactoryBeforeConfigure()`
/// 2. `FirebaseBootstrap.configureIfPossible()`
/// 3. On a brand-new real-device install (when `DeviceOnlyState.deviceOnlyKey` is unset and
///    outside XCTest), seed `DeviceOnlyState.deviceOnlyKey = false` so new devices default
///    automatically to **Auto** (`isDeviceOnly = false`, `selectedModeId = .preferOnDeviceId`).
/// 4. `@State private var viewModel` initialized strictly AFTER `FirebaseApp.configure()`.
@main
public struct VaultLensApp: App {
    @State private var viewModel: VaultLensWorkspaceViewModel

    public init() {
        // 1. Install App Check provider factory BEFORE FirebaseApp.configure()
        _ = AppCheckBootstrap.installProviderFactoryBeforeConfigure()

        // 2. Configure FirebaseApp once when GoogleService-Info.plist is bundled and valid
        _ = FirebaseBootstrap.configureIfPossible()

        // 3. Seed Auto default (isDeviceOnly = false) on brand-new real-device installs
        //    BEFORE VaultLensAppContainer.makeLive(), preserving cold-boot unit test defaults.
        Self.applyNewDeviceAutoDefaultIfNeeded()

        // 4. Initialize @Observable workspace view-model AFTER FirebaseApp.configure()
        let container = VaultLensAppContainer.makeLive()
        _viewModel = State(initialValue: VaultLensWorkspaceViewModel(container: container))
    }

    public static func applyNewDeviceAutoDefaultIfNeeded(
        userDefaults: UserDefaults = .standard,
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) {
        if userDefaults.object(forKey: DeviceOnlyState.deviceOnlyKey) == nil &&
            environment["XCTestConfigurationFilePath"] == nil {
            userDefaults.set(false, forKey: DeviceOnlyState.deviceOnlyKey)
        }
    }

    public var body: some Scene {
        WindowGroup {
            VaultLensRootView(viewModel: viewModel)
                .preferredColorScheme(viewModel.themePreference.preferredColorScheme)
                .onOpenURL { url in
                    _ = viewModel.handleOpenUrl(url)
                }
        }
    }
}
