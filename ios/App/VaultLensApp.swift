import SwiftUI
import VaultLensUI

/// Main iOS & iPadOS application entry point for VaultLens.
///
/// Enforces the mandatory 3-step initialization sequence inside `init()` so Firebase singletons
/// are never touched before App Check and `FirebaseApp.configure()` complete:
/// 1. `AppCheckBootstrap.installProviderFactoryBeforeConfigure()`
/// 2. `FirebaseBootstrap.configureIfPossible()`
/// 3. `@State private var viewModel` initialized strictly AFTER `FirebaseApp.configure()`
@main
public struct VaultLensApp: App {
    @State private var viewModel: VaultLensWorkspaceViewModel

    public init() {
        // 1. Install App Check provider factory BEFORE FirebaseApp.configure()
        _ = AppCheckBootstrap.installProviderFactoryBeforeConfigure()

        // 2. Configure FirebaseApp once when GoogleService-Info.plist is bundled and valid
        _ = FirebaseBootstrap.configureIfPossible()

        // 3. Initialize @Observable workspace view-model AFTER FirebaseApp.configure()
        let container = VaultLensAppContainer.makeLive()
        _viewModel = State(initialValue: VaultLensWorkspaceViewModel(container: container))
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
