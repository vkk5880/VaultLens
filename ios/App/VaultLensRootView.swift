import Observation
import SwiftUI
import VaultLensUI

/// Root SwiftUI container wrapping `VaultLensAdaptiveShell` inside `PrivacyScreenShield`,
/// applying user color-scheme preference, and forwarding Google Sign-In OAuth redirect URLs.
public struct VaultLensRootView: View {
    @Bindable public var viewModel: VaultLensWorkspaceViewModel

    public init(viewModel: VaultLensWorkspaceViewModel) {
        self.viewModel = viewModel
    }

    public var body: some View {
        PrivacyScreenShield(viewModel: viewModel) {
            VaultLensAdaptiveShell(viewModel: viewModel)
        }
        .preferredColorScheme(viewModel.themePreference.preferredColorScheme)
        .onOpenURL { url in
            _ = viewModel.handleOpenUrl(url)
        }
    }
}
