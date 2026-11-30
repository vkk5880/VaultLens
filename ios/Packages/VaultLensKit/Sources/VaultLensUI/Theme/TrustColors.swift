import Foundation
import SwiftUI
import UIKit

/// User-selectable color appearance mode for VaultLens.
public enum AppThemePreference: String, Codable, CaseIterable, Sendable, Equatable, Hashable, Identifiable {
    case system = "SYSTEM"
    case light = "LIGHT"
    case dark = "DARK"

    public var id: String { rawValue }

    /// Maps onto SwiftUI's `.preferredColorScheme(...)` modifier (`nil` follows iOS system appearance).
    public var preferredColorScheme: ColorScheme? {
        switch self {
        case .system:
            return nil
        case .light:
            return .light
        case .dark:
            return .dark
        }
    }

    public var title: String {
        switch self {
        case .system:
            return "System"
        case .light:
            return "Light"
        case .dark:
            return "Dark"
        }
    }

    public var systemImage: String {
        switch self {
        case .system:
            return "circle.lefthalf.filled"
        case .light:
            return "sun.max.fill"
        case .dark:
            return "moon.stars.fill"
        }
    }
}

/// Semantic trust posture categories rendered across shields, provenance pills, and consent sheets.
public enum TrustBadgeTone: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    /// Safety Green (`#15803D` light / `#4ADE80` dark) — `Device Only` Shield & On-Device execution.
    case safetyGreen = "SAFETY_GREEN"
    /// Cloud Blue (`#1D4ED8` light / `#60A5FA` dark) — Firebase Cloud Gemini & Grounded Google Search.
    case cloudBlue = "CLOUD_BLUE"
    /// Vault Gold/Amber (`#B45309` light / `#FBBF24` dark) — Unlocked Vault, E2EE & warnings.
    case vaultAmber = "VAULT_AMBER"
    /// Crimson (`#BE123C` light / `#FB7185` dark) — Policy-denied, redacted PII, or destructive alerts.
    case danger = "DANGER"
    /// Neutral ink/surface for metadata chips.
    case neutral = "NEUTRAL"
}

/// Semantic Trust Palette enforcing crisp visual distinction between On-Device (`Safety Green`),
/// Approved Cloud (`Cloud Blue`), and Sealed/Unlocked Vault (`Vault Gold/Amber`) states.
public struct TrustColors: Sendable, Equatable {
    public let isDark: Bool

    // Surfaces & Ink
    public let canvasBackground: Color
    public let surfaceCard: Color
    public let surfaceElevated: Color
    public let surfaceGrouped: Color
    public let primaryInk: Color
    public let secondaryInk: Color
    public let outlineSubtle: Color
    public let outlineStrong: Color

    // Safety Green (#15803D light / #4ADE80 dark) — Device Only & On-Device
    public let safetyGreen: Color
    public let safetyGreenContainer: Color
    public let safetyGreenBorder: Color

    // Cloud Blue (#1D4ED8 light / #60A5FA dark) — Firebase Cloud Gemini & Grounded Search
    public let cloudBlue: Color
    public let cloudBlueContainer: Color
    public let cloudBlueBorder: Color

    // Vault Gold/Amber (#B45309 light / #FBBF24 dark) — Unlocked Vault / E2EE
    public let vaultAmber: Color
    public let vaultAmberContainer: Color
    public let vaultAmberBorder: Color

    // Danger / Redaction Crimson (#BE123C light / #FB7185 dark)
    public let dangerRed: Color
    public let dangerContainer: Color
    public let dangerBorder: Color

    public init(
        isDark: Bool,
        canvasBackground: Color,
        surfaceCard: Color,
        surfaceElevated: Color,
        surfaceGrouped: Color,
        primaryInk: Color,
        secondaryInk: Color,
        outlineSubtle: Color,
        outlineStrong: Color,
        safetyGreen: Color,
        safetyGreenContainer: Color,
        safetyGreenBorder: Color,
        cloudBlue: Color,
        cloudBlueContainer: Color,
        cloudBlueBorder: Color,
        vaultAmber: Color,
        vaultAmberContainer: Color,
        vaultAmberBorder: Color,
        dangerRed: Color,
        dangerContainer: Color,
        dangerBorder: Color
    ) {
        self.isDark = isDark
        self.canvasBackground = canvasBackground
        self.surfaceCard = surfaceCard
        self.surfaceElevated = surfaceElevated
        self.surfaceGrouped = surfaceGrouped
        self.primaryInk = primaryInk
        self.secondaryInk = secondaryInk
        self.outlineSubtle = outlineSubtle
        self.outlineStrong = outlineStrong
        self.safetyGreen = safetyGreen
        self.safetyGreenContainer = safetyGreenContainer
        self.safetyGreenBorder = safetyGreenBorder
        self.cloudBlue = cloudBlue
        self.cloudBlueContainer = cloudBlueContainer
        self.cloudBlueBorder = cloudBlueBorder
        self.vaultAmber = vaultAmber
        self.vaultAmberContainer = vaultAmberContainer
        self.vaultAmberBorder = vaultAmberBorder
        self.dangerRed = dangerRed
        self.dangerContainer = dangerContainer
        self.dangerBorder = dangerBorder
    }

    /// Light semantic palette (`Safety Green #15803D`, `Cloud Blue #1D4ED8`, `Vault Amber #B45309`).
    public static let light = TrustColors(
        isDark: false,
        canvasBackground: Color(hex: 0xF8FAFC),
        surfaceCard: Color(hex: 0xFFFFFF),
        surfaceElevated: Color(hex: 0xF1F5F9),
        surfaceGrouped: Color(hex: 0xE2E8F0),
        primaryInk: Color(hex: 0x0F172A),
        secondaryInk: Color(hex: 0x475569),
        outlineSubtle: Color(hex: 0xCBD5E1, opacity: 0.75),
        outlineStrong: Color(hex: 0x94A3B8),
        safetyGreen: Color(hex: 0x15803D),
        safetyGreenContainer: Color(hex: 0xDCFCE7),
        safetyGreenBorder: Color(hex: 0x86EFAC),
        cloudBlue: Color(hex: 0x1D4ED8),
        cloudBlueContainer: Color(hex: 0xDBEAFE),
        cloudBlueBorder: Color(hex: 0x93C5FD),
        vaultAmber: Color(hex: 0xB45309),
        vaultAmberContainer: Color(hex: 0xFEF3C7),
        vaultAmberBorder: Color(hex: 0xFCD34D),
        dangerRed: Color(hex: 0xBE123C),
        dangerContainer: Color(hex: 0xFFE4E6),
        dangerBorder: Color(hex: 0xFDA4AF)
    )

    /// Dark semantic palette (`Safety Green #4ADE80`, `Cloud Blue #60A5FA`, `Vault Amber #FBBF24`).
    public static let dark = TrustColors(
        isDark: true,
        canvasBackground: Color(hex: 0x0B0F17),
        surfaceCard: Color(hex: 0x131924),
        surfaceElevated: Color(hex: 0x1B2332),
        surfaceGrouped: Color(hex: 0x243044),
        primaryInk: Color(hex: 0xF1F5F9),
        secondaryInk: Color(hex: 0x94A3B8),
        outlineSubtle: Color(hex: 0x334155, opacity: 0.75),
        outlineStrong: Color(hex: 0x475569),
        safetyGreen: Color(hex: 0x4ADE80),
        safetyGreenContainer: Color(hex: 0x052E16),
        safetyGreenBorder: Color(hex: 0x166534),
        cloudBlue: Color(hex: 0x60A5FA),
        cloudBlueContainer: Color(hex: 0x172554),
        cloudBlueBorder: Color(hex: 0x1E40AF),
        vaultAmber: Color(hex: 0xFBBF24),
        vaultAmberContainer: Color(hex: 0x451A03),
        vaultAmberBorder: Color(hex: 0x92400E),
        dangerRed: Color(hex: 0xFB7185),
        dangerContainer: Color(hex: 0x4C0519),
        dangerBorder: Color(hex: 0x9F1239)
    )

    public static func palette(for colorScheme: ColorScheme) -> TrustColors {
        colorScheme == .dark ? .dark : .light
    }

    public func style(for tone: TrustBadgeTone) -> (foreground: Color, background: Color, border: Color) {
        switch tone {
        case .safetyGreen:
            return (safetyGreen, safetyGreenContainer, safetyGreenBorder)
        case .cloudBlue:
            return (cloudBlue, cloudBlueContainer, cloudBlueBorder)
        case .vaultAmber:
            return (vaultAmber, vaultAmberContainer, vaultAmberBorder)
        case .danger:
            return (dangerRed, dangerContainer, dangerBorder)
        case .neutral:
            return (secondaryInk, surfaceElevated, outlineSubtle)
        }
    }

    /// Dynamic trait-aware `Color` accessors that automatically adapt between Light and Dark mode.
    public enum Adaptive {
        public static let safetyGreen = Color.adaptive(lightHex: 0x15803D, darkHex: 0x4ADE80)
        public static let safetyGreenContainer = Color.adaptive(lightHex: 0xDCFCE7, darkHex: 0x052E16)
        public static let safetyGreenBorder = Color.adaptive(lightHex: 0x86EFAC, darkHex: 0x166534)

        public static let cloudBlue = Color.adaptive(lightHex: 0x1D4ED8, darkHex: 0x60A5FA)
        public static let cloudBlueContainer = Color.adaptive(lightHex: 0xDBEAFE, darkHex: 0x172554)
        public static let cloudBlueBorder = Color.adaptive(lightHex: 0x93C5FD, darkHex: 0x1E40AF)

        public static let vaultAmber = Color.adaptive(lightHex: 0xB45309, darkHex: 0xFBBF24)
        public static let vaultAmberContainer = Color.adaptive(lightHex: 0xFEF3C7, darkHex: 0x451A03)
        public static let vaultAmberBorder = Color.adaptive(lightHex: 0xFCD34D, darkHex: 0x92400E)

        public static let dangerRed = Color.adaptive(lightHex: 0xBE123C, darkHex: 0xFB7185)
        public static let dangerContainer = Color.adaptive(lightHex: 0xFFE4E6, darkHex: 0x4C0519)
        public static let dangerBorder = Color.adaptive(lightHex: 0xFDA4AF, darkHex: 0x9F1239)

        public static let canvasBackground = Color.adaptive(lightHex: 0xF8FAFC, darkHex: 0x0B0F17)
        public static let surfaceCard = Color.adaptive(lightHex: 0xFFFFFF, darkHex: 0x131924)
        public static let surfaceElevated = Color.adaptive(lightHex: 0xF1F5F9, darkHex: 0x1B2332)
        public static let primaryInk = Color.adaptive(lightHex: 0x0F172A, darkHex: 0xF1F5F9)
        public static let secondaryInk = Color.adaptive(lightHex: 0x475569, darkHex: 0x94A3B8)
        public static let outlineSubtle = Color.adaptive(lightHex: 0xCBD5E1, darkHex: 0x334155)
    }

    /// Computes WCAG 2.1 contrast ratio (`1.0 ... 21.0`) between two 24-bit sRGB hex colors.
    public static func wcagContrastRatio(foregroundHex: UInt32, backgroundHex: UInt32) -> Double {
        let l1 = relativeLuminance(hex: foregroundHex)
        let l2 = relativeLuminance(hex: backgroundHex)
        let lighter = max(l1, l2)
        let darker = min(l1, l2)
        return (lighter + 0.05) / (darker + 0.05)
    }

    private static func relativeLuminance(hex: UInt32) -> Double {
        func linearize(_ byte: UInt32) -> Double {
            let srgb = Double(byte & 0xFF) / 255.0
            return srgb <= 0.03928 ? (srgb / 12.92) : pow((srgb + 0.055) / 1.055, 2.4)
        }
        let r = linearize((hex >> 16) & 0xFF)
        let g = linearize((hex >> 8) & 0xFF)
        let b = linearize(hex & 0xFF)
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
}

public extension Color {
    init(hex: UInt32, opacity: Double = 1.0) {
        let red = Double((hex >> 16) & 0xFF) / 255.0
        let green = Double((hex >> 8) & 0xFF) / 255.0
        let blue = Double(hex & 0xFF) / 255.0
        self.init(.sRGB, red: red, green: green, blue: blue, opacity: opacity)
    }

    static func adaptive(lightHex: UInt32, darkHex: UInt32, alpha: CGFloat = 1.0) -> Color {
        Color(uiColor: UIColor { traits in
            let hex = (traits.userInterfaceStyle == .dark) ? darkHex : lightHex
            let r = CGFloat((hex >> 16) & 0xFF) / 255.0
            let g = CGFloat((hex >> 8) & 0xFF) / 255.0
            let b = CGFloat(hex & 0xFF) / 255.0
            return UIColor(red: r, green: g, blue: b, alpha: alpha)
        })
    }
}
