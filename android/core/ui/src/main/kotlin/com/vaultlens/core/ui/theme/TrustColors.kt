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
)

val DarkTrustColors = TrustColors(
    isDark = true,
    canvasBackground = Color(0xFF0F1216),
    surfaceContainer = Color(0xFF171B21),
    responseSurface = Color(0xFF1F252E),
    primaryInk = Color(0xFFECEFF4),
    mutedMetadata = Color(0xFFA9B4C2),
    onDeviceTeal = Color(0xFF2DD4BF),
    onDeviceContainer = Color(0xFF0B2E2B),
    deviceOnlyAmber = Color(0xFFFBBF24),
    deviceOnlyContainer = Color(0xFF332607),
    vaultIndigo = Color(0xFF818CF8),
    vaultContainer = Color(0xFF1E1B4B),
    approvedCloudSky = Color(0xFF38BDF8),
    approvedCloudContainer = Color(0xFF0C2B3D),
    blockedCrimson = Color(0xFFFB7185),
    blockedContainer = Color(0xFF3D0C17),
)

val LightTrustColors = TrustColors(
    isDark = false,
    canvasBackground = Color(0xFFFBF9F5),
    surfaceContainer = Color(0xFFF2EDE2),
    responseSurface = Color(0xFFFFFFFF),
    primaryInk = Color(0xFF171B20),
    mutedMetadata = Color(0xFF4B5563),
    onDeviceTeal = Color(0xFF0F766E),
    onDeviceContainer = Color(0xFFCCFBF1),
    deviceOnlyAmber = Color(0xFFB45309),
    deviceOnlyContainer = Color(0xFFFEF3C7),
    vaultIndigo = Color(0xFF4338CA),
    vaultContainer = Color(0xFFE0E7FF),
    approvedCloudSky = Color(0xFF0369A1),
    approvedCloudContainer = Color(0xFFE0F2FE),
    blockedCrimson = Color(0xFFBE123C),
    blockedContainer = Color(0xFFFFE4E6),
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
