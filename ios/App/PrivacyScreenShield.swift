import Foundation
import SwiftUI
import UIKit
import VaultLensUI

/// Non-interactive `UITextField` subclass whose internal secure canvas layer prevents screenshots
/// and screen recordings from capturing subviews when `isSecureTextEntry == true`, while never
/// becoming first responder or summoning the software keyboard.
private final class NonInteractiveSecureTextField: UITextField {
    override var canBecomeFirstResponder: Bool {
        false
    }

    override func becomeFirstResponder() -> Bool {
        false
    }
}

/// UIKit container view mounting a `UIHostingController` inside `UITextField`'s secure-text canvas
/// whenever `isCaptureProtected` is enabled (`isVaultUnlocked` or revealed secrets active).
private final class SecureCaptureContainerUIView<Content: View>: UIView {
    private let secureTextField = NonInteractiveSecureTextField()
    private let hostingController: UIHostingController<Content>

    init(rootView: Content, isCaptureProtected: Bool) {
        self.hostingController = UIHostingController(rootView: rootView)
        super.init(frame: .zero)

        backgroundColor = .clear
        autoresizesSubviews = true

        secureTextField.backgroundColor = .clear
        secureTextField.borderStyle = .none
        secureTextField.isUserInteractionEnabled = true
        secureTextField.isAccessibilityElement = false
        secureTextField.isSecureTextEntry = isCaptureProtected
        secureTextField.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(secureTextField)

        hostingController.view.backgroundColor = .clear
        hostingController.view.translatesAutoresizingMaskIntoConstraints = true
        hostingController.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]

        attachHostingViewToSecureCanvas()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func update(rootView: Content, isCaptureProtected: Bool) {
        hostingController.rootView = rootView
        if secureTextField.isSecureTextEntry != isCaptureProtected {
            secureTextField.isSecureTextEntry = isCaptureProtected
            attachHostingViewToSecureCanvas()
            setNeedsLayout()
        } else if hostingController.view.superview == nil {
            attachHostingViewToSecureCanvas()
            setNeedsLayout()
        }
    }

    private var resolvedSecureCanvasView: UIView? {
        secureTextField.layoutIfNeeded()
        if let canvas = secureTextField.subviews.first(where: {
            String(describing: type(of: $0)).localizedCaseInsensitiveContains("canvas")
        }) {
            return canvas
        }
        return secureTextField.subviews.first
    }

    private func attachHostingViewToSecureCanvas() {
        if let canvasView = resolvedSecureCanvasView {
            canvasView.isUserInteractionEnabled = true
            canvasView.autoresizesSubviews = true
            if hostingController.view.superview !== canvasView {
                hostingController.view.removeFromSuperview()
                canvasView.addSubview(hostingController.view)
            }
        } else if hostingController.view.superview !== self {
            hostingController.view.removeFromSuperview()
            addSubview(hostingController.view)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        secureTextField.frame = bounds
        secureTextField.layoutIfNeeded()
        if let canvasView = resolvedSecureCanvasView {
            canvasView.frame = secureTextField.bounds
            if hostingController.view.superview !== canvasView {
                hostingController.view.removeFromSuperview()
                canvasView.addSubview(hostingController.view)
            }
            hostingController.view.frame = canvasView.bounds
        } else {
            hostingController.view.frame = bounds
        }
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        guard !isHidden, alpha > 0.01, isUserInteractionEnabled, self.point(inside: point, with: event) else {
            return nil
        }
        let convertedPoint = convert(point, to: hostingController.view)
        return hostingController.view.hitTest(convertedPoint, with: event)
    }
}

/// `UIViewRepresentable` bridge hosting sensitive SwiftUI content inside a capture-shielded `UITextField` canvas.
public struct SecureCaptureCanvas<Content: View>: UIViewRepresentable {
    public let isCaptureProtected: Bool
    private let content: Content

    public init(
        isCaptureProtected: Bool,
        @ViewBuilder content: () -> Content
    ) {
        self.isCaptureProtected = isCaptureProtected
        self.content = content()
    }

    public func makeUIView(context: Context) -> UIView {
        SecureCaptureContainerUIView(
            rootView: content,
            isCaptureProtected: isCaptureProtected
        )
    }

    public func updateUIView(_ uiView: UIView, context: Context) {
        guard let container = uiView as? SecureCaptureContainerUIView<Content> else {
            return
        }
        container.update(rootView: content, isCaptureProtected: isCaptureProtected)
    }
}

/// Wraps sensitive Vault workspace views in:
/// 1. A `UIViewRepresentable` `UITextField` secure-canvas container (`isSecureTextEntry = true`) whenever
///    `isVaultUnlocked` (or `hasRevealedSecrets`) is active so screenshots and screen recordings cannot capture secrets.
/// 2. An immediate full-screen frosted blur privacy curtain whenever `@Environment(\.scenePhase)` enters
///    `.inactive` or `.background` (or `UIApplication.willResignActiveNotification` fires).
/// 3. Automatic invocation of `onLockVaultOnBackground` (`viewModel.lockVaultImmediatelyOnBackground()`)
///    immediately on `.background`.
public struct PrivacyScreenShield<Content: View>: View {
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme

    public let isVaultUnlocked: Bool
    public let hasRevealedSecrets: Bool
    public let onLockVaultOnBackground: () -> Void
    private let content: Content

    public init(
        isVaultUnlocked: Bool,
        hasRevealedSecrets: Bool = false,
        onLockVaultOnBackground: @escaping () -> Void,
        @ViewBuilder content: () -> Content
    ) {
        self.isVaultUnlocked = isVaultUnlocked
        self.hasRevealedSecrets = hasRevealedSecrets
        self.onLockVaultOnBackground = onLockVaultOnBackground
        self.content = content()
    }

    @MainActor
    public init(
        viewModel: VaultLensWorkspaceViewModel,
        @ViewBuilder content: () -> Content
    ) {
        self.init(
            isVaultUnlocked: viewModel.isVaultUnlocked,
            hasRevealedSecrets: !viewModel.revealedSecretIds.isEmpty,
            onLockVaultOnBackground: {
                viewModel.lockVaultImmediatelyOnBackground()
            },
            content: content
        )
    }

    /// Pure helper for deterministic unit-test verification of secure capture activation.
    public static func shouldEnableSecureCaptureCanvas(
        isVaultUnlocked: Bool,
        hasRevealedSecrets: Bool = false
    ) -> Bool {
        isVaultUnlocked || hasRevealedSecrets
    }

    /// Pure helper for deterministic unit-test verification of frosted blur activation on `.inactive` / `.background`.
    public static func shouldShowPrivacyOverlay(
        for phase: ScenePhase,
        isAppResigningActive: Bool = false
    ) -> Bool {
        phase == .inactive || phase == .background || isAppResigningActive
    }

    /// Pure helper for deterministic unit-test verification of Vault auto-lock on `.background`.
    public static func shouldLockVaultOnBackground(for phase: ScenePhase) -> Bool {
        phase == .background
    }

    private var isSecureCanvasActive: Bool {
        Self.shouldEnableSecureCaptureCanvas(
            isVaultUnlocked: isVaultUnlocked,
            hasRevealedSecrets: hasRevealedSecrets
        )
    }

    private var showFrostedPrivacyCurtain: Bool {
        Self.shouldShowPrivacyOverlay(for: scenePhase)
    }

    public var body: some View {
        ZStack {
            SecureCaptureCanvas(isCaptureProtected: isSecureCanvasActive) {
                content
            }
            .ignoresSafeArea()

            if showFrostedPrivacyCurtain {
                frostedPrivacyCurtain
                    .transition(.opacity)
                    .zIndex(999)
            }
        }
        .animation(.easeOut(duration: 0.12), value: showFrostedPrivacyCurtain)
        .onChange(of: scenePhase) { _, newPhase in
            if Self.shouldLockVaultOnBackground(for: newPhase) {
                onLockVaultOnBackground()
            }
        }
    }

    @ViewBuilder
    private var frostedPrivacyCurtain: some View {
        let trust = TrustColors.palette(for: colorScheme)

        ZStack {
            Rectangle()
                .fill(.ultraThinMaterial)
                .ignoresSafeArea()

            VStack(spacing: 14) {
                Image(systemName: "lock.shield.fill")
                    .font(.system(size: 44, weight: .semibold))
                    .foregroundStyle(trust.safetyGreen)

                Text("VaultLens Privacy Shield")
                    .font(.headline.weight(.bold))
                    .foregroundStyle(trust.primaryInk)

                Text("Workspace contents are obscured in the app switcher and Sealed Vault keys lock automatically in the background.")
                    .font(.caption)
                    .multilineTextAlignment(.center)
                    .foregroundStyle(trust.secondaryInk)
                    .frame(maxWidth: 280)
            }
            .padding(24)
            .background(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .fill(trust.surfaceCard.opacity(0.92))
            )
            .overlay(
                RoundedRectangle(cornerRadius: 20, style: .continuous)
                    .strokeBorder(trust.safetyGreenBorder, lineWidth: 1)
            )
            .padding(24)
        }
        .allowsHitTesting(true)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("VaultLens Privacy Shield active")
    }
}

/// SwiftUI `ViewModifier` applying `PrivacyScreenShield` to any view hierarchy.
public struct PrivacyScreenShieldModifier: ViewModifier {
    public let isVaultUnlocked: Bool
    public let hasRevealedSecrets: Bool
    public let onLockVaultOnBackground: () -> Void

    public init(
        isVaultUnlocked: Bool,
        hasRevealedSecrets: Bool = false,
        onLockVaultOnBackground: @escaping () -> Void
    ) {
        self.isVaultUnlocked = isVaultUnlocked
        self.hasRevealedSecrets = hasRevealedSecrets
        self.onLockVaultOnBackground = onLockVaultOnBackground
    }

    public func body(content: Content) -> some View {
        PrivacyScreenShield(
            isVaultUnlocked: isVaultUnlocked,
            hasRevealedSecrets: hasRevealedSecrets,
            onLockVaultOnBackground: onLockVaultOnBackground
        ) {
            content
        }
    }
}

public extension View {
    /// Wraps the receiver in `PrivacyScreenShield` for screenshot protection, app-switcher blur, and background Vault auto-lock.
    func privacyScreenShield(
        isVaultUnlocked: Bool,
        hasRevealedSecrets: Bool = false,
        onLockVaultOnBackground: @escaping () -> Void
    ) -> some View {
        modifier(
            PrivacyScreenShieldModifier(
                isVaultUnlocked: isVaultUnlocked,
                hasRevealedSecrets: hasRevealedSecrets,
                onLockVaultOnBackground: onLockVaultOnBackground
            )
        )
    }

    /// Convenience overload binding `PrivacyScreenShield` directly to `VaultLensWorkspaceViewModel`.
    @MainActor
    func privacyScreenShield(viewModel: VaultLensWorkspaceViewModel) -> some View {
        modifier(
            PrivacyScreenShieldModifier(
                isVaultUnlocked: viewModel.isVaultUnlocked,
                hasRevealedSecrets: !viewModel.revealedSecretIds.isEmpty,
                onLockVaultOnBackground: {
                    viewModel.lockVaultImmediatelyOnBackground()
                }
            )
        )
    }
}
