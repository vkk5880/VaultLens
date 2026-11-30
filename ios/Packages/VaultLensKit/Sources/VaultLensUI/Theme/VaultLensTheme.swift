import SwiftUI
import VaultLensContracts

private struct TrustColorsEnvironmentKey: EnvironmentKey {
    static let defaultValue: TrustColors = .light
}

public extension EnvironmentValues {
    var trustColors: TrustColors {
        get { self[TrustColorsEnvironmentKey.self] }
        set { self[TrustColorsEnvironmentKey.self] = newValue }
    }
}

/// Root theme container wiring `AppThemePreference` and semantic `TrustColors` into the SwiftUI environment.
public struct VaultLensTheme<Content: View>: View {
    @Environment(\.colorScheme) private var systemColorScheme

    public let preference: AppThemePreference
    private let content: Content

    public init(
        preference: AppThemePreference = .system,
        @ViewBuilder content: () -> Content
    ) {
        self.preference = preference
        self.content = content()
    }

    private var resolvedScheme: ColorScheme {
        preference.preferredColorScheme ?? systemColorScheme
    }

    public var body: some View {
        let palette = TrustColors.palette(for: resolvedScheme)
        content
            .environment(\.trustColors, palette)
            .tint(palette.safetyGreen)
            .preferredColorScheme(preference.preferredColorScheme)
    }
}

/// Crisp semantic badge pill for privacy shields, observed provenance, and storage tier indicators.
public struct TrustBadgePill: View {
    @Environment(\.colorScheme) private var colorScheme

    public let label: String
    public let systemImage: String?
    public let tone: TrustBadgeTone
    public let isProminent: Bool

    public init(
        label: String,
        systemImage: String? = nil,
        tone: TrustBadgeTone = .neutral,
        isProminent: Bool = false
    ) {
        self.label = label
        self.systemImage = systemImage
        self.tone = tone
        self.isProminent = isProminent
    }

    public var body: some View {
        let trust = TrustColors.palette(for: colorScheme)
        let style = trust.style(for: tone)

        HStack(spacing: 5) {
            if let systemImage, !systemImage.isEmpty {
                Image(systemName: systemImage)
                    .font(.caption2.weight(.semibold))
            }
            Text(label)
                .font(.caption.weight(.semibold))
                .lineLimit(1)
        }
        .foregroundStyle(isProminent ? Color.white : style.foreground)
        .padding(.horizontal, 10)
        .padding(.vertical, 5)
        .background(
            Capsule(style: .continuous)
                .fill(isProminent ? style.foreground : style.background)
        )
        .overlay(
            Capsule(style: .continuous)
                .strokeBorder(style.border, lineWidth: 1)
        )
    }
}

/// Surface card view modifier providing consistent rounded geometry, elevation, and crisp borders.
public struct VaultSurfaceCardModifier: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme

    public let cornerRadius: CGFloat
    public let padding: CGFloat
    public let accentTone: TrustBadgeTone?

    public init(
        cornerRadius: CGFloat = 16,
        padding: CGFloat = 14,
        accentTone: TrustBadgeTone? = nil
    ) {
        self.cornerRadius = cornerRadius
        self.padding = padding
        self.accentTone = accentTone
    }

    public func body(content: Content) -> some View {
        let trust = TrustColors.palette(for: colorScheme)
        let borderColor: Color = {
            guard let accentTone else { return trust.outlineSubtle }
            return trust.style(for: accentTone).border
        }()

        content
            .padding(padding)
            .background(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .fill(trust.surfaceCard)
            )
            .overlay(
                RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                    .strokeBorder(borderColor, lineWidth: 1)
            )
            .shadow(
                color: Color.black.opacity(trust.isDark ? 0.24 : 0.05),
                radius: 8,
                x: 0,
                y: 3
            )
    }
}

/// Liquid Glass-ready translucent header bar modifier using `.ultraThinMaterial` and subtle hairline border.
public struct LiquidGlassHeaderModifier: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme

    public let cornerRadius: CGFloat

    public init(cornerRadius: CGFloat = 0) {
        self.cornerRadius = cornerRadius
    }

    public func body(content: Content) -> some View {
        let trust = TrustColors.palette(for: colorScheme)
        if cornerRadius > 0 {
            content
                .background(
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .fill(.ultraThinMaterial)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: cornerRadius, style: .continuous)
                        .strokeBorder(trust.outlineSubtle.opacity(0.65), lineWidth: 0.8)
                )
        } else {
            content
                .background(.ultraThinMaterial)
                .overlay(alignment: .bottom) {
                    Divider()
                        .overlay(trust.outlineSubtle)
                }
        }
    }
}

public extension View {
    func vaultSurfaceCard(
        cornerRadius: CGFloat = 16,
        padding: CGFloat = 14,
        accentTone: TrustBadgeTone? = nil
    ) -> some View {
        modifier(
            VaultSurfaceCardModifier(
                cornerRadius: cornerRadius,
                padding: padding,
                accentTone: accentTone
            )
        )
    }

    func liquidGlassHeader(cornerRadius: CGFloat = 0) -> some View {
        modifier(LiquidGlassHeaderModifier(cornerRadius: cornerRadius))
    }
}

public extension ObservedInferenceSource {
    var badgeTone: TrustBadgeTone {
        switch self {
        case .onDevice:
            return .safetyGreen
        case .inCloud:
            return .cloudBlue
        case .unknown:
            return .neutral
        }
    }

    var badgeLabel: String {
        switch self {
        case .onDevice:
            return "On-Device"
        case .inCloud:
            return "Firebase Cloud"
        case .unknown:
            return "Local"
        }
    }

    var badgeSystemImage: String {
        switch self {
        case .onDevice:
            return "checkmark.shield.fill"
        case .inCloud:
            return "cloud.fill"
        case .unknown:
            return "cpu"
        }
    }
}
