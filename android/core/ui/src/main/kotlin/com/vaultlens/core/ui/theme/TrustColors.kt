package com.vaultlens.core.ui.theme

import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

@Immutable
data class TrustColors(
    val isDark: Boolean,
    val canvasBackground: Color,
    val surfaceContainer: Color,
    val responseSurface: Color,
    val primaryInk: Color,
    val mutedMetadata: Color,
    val onDeviceTeal: Color,
    val onDeviceContainer: Color,
    val deviceOnlyAmber: Color,
    val deviceOnlyContainer: Color,
    val vaultIndigo: Color,
    val vaultContainer: Color,
    val approvedCloudSky: Color,
    val approvedCloudContainer: Color,
    val blockedCrimson: Color,
    val blockedContainer: Color,
    val surfaceContainerLow: Color = surfaceContainer,
    val surfaceContainerHigh: Color = responseSurface,
    val surfaceContainerHighest: Color = responseSurface,
    val outlineSubtle: Color = mutedMetadata.copy(alpha = 0.25f),
    val outlineStrong: Color = mutedMetadata.copy(alpha = 0.5f),
    val cipherGlassBar: Color = surfaceContainer.copy(alpha = 0.9f),
    val scrimModal: Color = canvasBackground.copy(alpha = 0.72f),
    val onDeviceBorder: Color = onDeviceTeal,
    val deviceOnlyBorder: Color = deviceOnlyAmber,
    val vaultBorder: Color = vaultIndigo,
    val approvedCloudBorder: Color = approvedCloudSky,
    val blockedBorder: Color = blockedCrimson,
) {
    val secondaryInk: Color get() = mutedMetadata
}

val DarkTrustColors = TrustColors(
    isDark = true,
    canvasBackground = Color(0xFF0F1216),
    surfaceContainerLow = Color(0xFF13171D),
    surfaceContainer = Color(0xFF171B21),
    responseSurface = Color(0xFF1F252E),
    surfaceContainerHigh = Color(0xFF1F252E),
    surfaceContainerHighest = Color(0xFF272F3A),
    primaryInk = Color(0xFFECEFF4),
    mutedMetadata = Color(0xFFA9B4C2),
    outlineSubtle = Color(0xFF2B3340),
    outlineStrong = Color(0xFF434E61),
    cipherGlassBar = Color(0xE6171B21),
    scrimModal = Color(0xCC07090C),
    onDeviceTeal = Color(0xFF2DD4BF),
    onDeviceContainer = Color(0xFF0B2E2B),
    onDeviceBorder = Color(0xFF14534D),
    deviceOnlyAmber = Color(0xFFFBBF24),
    deviceOnlyContainer = Color(0xFF332607),
    deviceOnlyBorder = Color(0xFF78350F),
    vaultIndigo = Color(0xFF818CF8),
    vaultContainer = Color(0xFF1E1B4B),
    vaultBorder = Color(0xFF3730A3),
    approvedCloudSky = Color(0xFF38BDF8),
    approvedCloudContainer = Color(0xFF0C2B3D),
    approvedCloudBorder = Color(0xFF0369A1),
    blockedCrimson = Color(0xFFFB7185),
    blockedContainer = Color(0xFF3D0C17),
    blockedBorder = Color(0xFF881337),
)

val LightTrustColors = TrustColors(
    isDark = false,
    canvasBackground = Color(0xFFFBF9F5),
    surfaceContainerLow = Color(0xFFF6F3EC),
    surfaceContainer = Color(0xFFF2EDE2),
    responseSurface = Color(0xFFFFFFFF),
    surfaceContainerHigh = Color(0xFFFFFFFF),
    surfaceContainerHighest = Color(0xFFEAE3D5),
    primaryInk = Color(0xFF171B20),
    mutedMetadata = Color(0xFF4B5563),
    outlineSubtle = Color(0xFFDDD6C7),
    outlineStrong = Color(0xFFABA292),
    cipherGlassBar = Color(0xE6FBF9F5),
    scrimModal = Color(0x73171B20),
    onDeviceTeal = Color(0xFF0D6B63),
    onDeviceContainer = Color(0xFFCCFBF1),
    onDeviceBorder = Color(0xFF5EEAD4),
    deviceOnlyAmber = Color(0xFF92400E),
    deviceOnlyContainer = Color(0xFFFEF3C7),
    deviceOnlyBorder = Color(0xFFF59E0B),
    vaultIndigo = Color(0xFF4338CA),
    vaultContainer = Color(0xFFE0E7FF),
    vaultBorder = Color(0xFF818CF8),
    approvedCloudSky = Color(0xFF0369A1),
    approvedCloudContainer = Color(0xFFE0F2FE),
    approvedCloudBorder = Color(0xFF38BDF8),
    blockedCrimson = Color(0xFFBE123C),
    blockedContainer = Color(0xFFFFE4E6),
    blockedBorder = Color(0xFFFDA4AF),
)

val LocalTrustColors = staticCompositionLocalOf { DarkTrustColors }

fun wcagContrastRatio(foreground: Color, background: Color): Double {
    fun linearize(channel: Float): Double {
        val c = channel.toDouble()
        return if (c <= 0.03928) c / 12.92 else ((c + 0.055) / 1.055).pow(2.4)
    }
    fun relativeLuminance(color: Color): Double =
        0.2126 * linearize(color.red) +
            0.7152 * linearize(color.green) +
            0.0722 * linearize(color.blue)

    val l1 = relativeLuminance(foreground)
    val l2 = relativeLuminance(background)
    val lighter = max(l1, l2)
    val darker = min(l1, l2)
    return (lighter + 0.05) / (darker + 0.05)
}
