package com.vaultlens.core.ui.theme

import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Immutable
data class VaultMotionSpec(
    val reducedMotion: Boolean,
) {
    fun <T> spatialSpec(): FiniteAnimationSpec<T> =
        if (reducedMotion) snap() else spring(dampingRatio = 0.8f, stiffness = 380f)

    fun <T> statusSpec(): FiniteAnimationSpec<T> =
        if (reducedMotion) snap() else spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = Spring.StiffnessMedium)
}

val LocalReducedMotion = staticCompositionLocalOf { false }
val LocalVaultMotion = staticCompositionLocalOf { VaultMotionSpec(reducedMotion = false) }

private val VaultTypography = Typography(
    headlineSmall = TextStyle(
        fontWeight = FontWeight.SemiBold,
        fontSize = 22.sp,
        lineHeight = 28.sp,
        letterSpacing = (-0.2).sp,
    ),
    titleMedium = TextStyle(
        fontWeight = FontWeight.Medium,
        fontSize = 16.sp,
        lineHeight = 22.sp,
    ),
    bodyLarge = TextStyle(
        fontWeight = FontWeight.Normal,
        fontSize = 16.sp,
        lineHeight = 24.sp,
    ),
    labelMedium = TextStyle(
        fontFamily = FontFamily.Monospace,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp,
        fontFeatureSettings = "tnum",
    ),
)

private val VaultShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp),
    small = RoundedCornerShape(12.dp),
    medium = RoundedCornerShape(18.dp),
    large = RoundedCornerShape(24.dp),
    extraLarge = RoundedCornerShape(28.dp),
)

@Composable
fun VaultLensTheme(
    darkTheme: Boolean = true,
    reducedMotion: Boolean = false,
    content: @Composable () -> Unit,
) {
    val trust = if (darkTheme) DarkTrustColors else LightTrustColors
    val colorScheme = if (darkTheme) {
        darkColorScheme(
            primary = trust.onDeviceTeal,
            onPrimary = trust.canvasBackground,
            secondary = trust.vaultIndigo,
            tertiary = trust.approvedCloudSky,
            background = trust.canvasBackground,
            onBackground = trust.primaryInk,
            surface = trust.surfaceContainer,
            onSurface = trust.primaryInk,
            surfaceVariant = trust.responseSurface,
            onSurfaceVariant = trust.mutedMetadata,
            error = trust.blockedCrimson,
        )
    } else {
        lightColorScheme(
            primary = trust.onDeviceTeal,
            onPrimary = trust.responseSurface,
            secondary = trust.vaultIndigo,
            tertiary = trust.approvedCloudSky,
            background = trust.canvasBackground,
            onBackground = trust.primaryInk,
            surface = trust.surfaceContainer,
            onSurface = trust.primaryInk,
            surfaceVariant = trust.responseSurface,
            onSurfaceVariant = trust.mutedMetadata,
            error = trust.blockedCrimson,
        )
    }

    CompositionLocalProvider(
        LocalTrustColors provides trust,
        LocalReducedMotion provides reducedMotion,
        LocalVaultMotion provides VaultMotionSpec(reducedMotion),
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = VaultTypography,
            shapes = VaultShapes,
            content = content,
        )
    }
}
