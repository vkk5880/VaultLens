package com.vaultlens.core.ui.theme

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.provider.Settings
import androidx.compose.animation.core.FiniteAnimationSpec
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.path
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.view.WindowCompat

@Immutable
enum class AppearanceMode {
    SYSTEM,
    DARK,
    LIGHT,
}

fun resolveDarkTheme(mode: AppearanceMode, systemInDarkTheme: Boolean): Boolean = when (mode) {
    AppearanceMode.SYSTEM -> systemInDarkTheme
    AppearanceMode.DARK -> true
    AppearanceMode.LIGHT -> false
}

fun readOsAnimatorDurationScale(context: Context): Float = try {
    Settings.Global.getFloat(
        context.contentResolver,
        Settings.Global.ANIMATOR_DURATION_SCALE,
        1f,
    )
} catch (_: Throwable) {
    1f
}

fun resolveReducedMotion(
    reducedMotionPreference: Boolean,
    animatorDurationScale: Float,
): Boolean = reducedMotionPreference || animatorDurationScale <= 0f

@Immutable
data class VaultMotionSpec(
    val reducedMotion: Boolean,
) {
    fun <T> spatialSpec(): FiniteAnimationSpec<T> =
        if (reducedMotion) snap() else spring(dampingRatio = 0.8f, stiffness = 380f)

    fun <T> statusSpec(): FiniteAnimationSpec<T> =
        if (reducedMotion) snap() else spring(dampingRatio = Spring.DampingRatioNoBouncy, stiffness = 600f)
}

val LocalReducedMotion = staticCompositionLocalOf { false }
val LocalVaultMotion = staticCompositionLocalOf { VaultMotionSpec(reducedMotion = false) }

val VaultTypography = Typography(
    displaySmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 32.sp,
        lineHeight = 38.sp,
        letterSpacing = (-0.5).sp,
    ),
    headlineMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 26.sp,
        lineHeight = 32.sp,
        letterSpacing = (-0.3).sp,
    ),
    headlineSmall = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 22.sp,
        lineHeight = 28.sp,
        letterSpacing = (-0.2).sp,
    ),
    titleLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 18.sp,
        lineHeight = 24.sp,
        letterSpacing = 0.sp,
    ),
    titleMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 16.sp,
        lineHeight = 22.sp,
        letterSpacing = 0.sp,
    ),
    bodyLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 16.sp,
        lineHeight = 24.sp,
        letterSpacing = 0.1.sp,
    ),
    bodyMedium = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.Normal,
        fontSize = 14.sp,
        lineHeight = 20.sp,
        letterSpacing = 0.15.sp,
    ),
    labelLarge = TextStyle(
        fontFamily = FontFamily.SansSerif,
        fontWeight = FontWeight.SemiBold,
        fontSize = 14.sp,
        lineHeight = 20.sp,
        letterSpacing = 0.1.sp,
    ),
    labelMedium = TextStyle(
        fontFamily = FontFamily.Monospace,
        fontWeight = FontWeight.Medium,
        fontSize = 12.sp,
        lineHeight = 16.sp,
        letterSpacing = 0.sp,
        fontFeatureSettings = "tnum",
    ),
    labelSmall = TextStyle(
        fontFamily = FontFamily.Monospace,
        fontWeight = FontWeight.Medium,
        fontSize = 11.sp,
        lineHeight = 14.sp,
        letterSpacing = 0.2.sp,
        fontFeatureSettings = "tnum",
    ),
)

val VaultShapes = Shapes(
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
    appearanceMode: AppearanceMode? = null,
    content: @Composable () -> Unit,
) {
    val useDark = if (appearanceMode != null) {
        resolveDarkTheme(appearanceMode, isSystemInDarkTheme())
    } else {
        darkTheme
    }
    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            runCatching {
                val activity = view.context.findActivity()
                if (activity != null) {
                    WindowCompat.getInsetsController(activity.window, view).apply {
                        isAppearanceLightStatusBars = !useDark
                        isAppearanceLightNavigationBars = !useDark
                    }
                }
            }
        }
    }
    val context = LocalContext.current
    val resolvedReducedMotion = resolveReducedMotion(
        reducedMotionPreference = reducedMotion,
        animatorDurationScale = readOsAnimatorDurationScale(context),
    )

    val trust = if (useDark) DarkTrustColors else LightTrustColors
    val colorScheme = if (useDark) {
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
            surfaceContainerLow = trust.surfaceContainerLow,
            surfaceContainer = trust.surfaceContainer,
            surfaceContainerHigh = trust.surfaceContainerHigh,
            surfaceContainerHighest = trust.surfaceContainerHighest,
            outline = trust.outlineStrong,
            outlineVariant = trust.outlineSubtle,
            scrim = trust.scrimModal,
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
            surfaceContainerLow = trust.surfaceContainerLow,
            surfaceContainer = trust.surfaceContainer,
            surfaceContainerHigh = trust.surfaceContainerHigh,
            surfaceContainerHighest = trust.surfaceContainerHighest,
            outline = trust.outlineStrong,
            outlineVariant = trust.outlineSubtle,
            scrim = trust.scrimModal,
            error = trust.blockedCrimson,
        )
    }

    CompositionLocalProvider(
        LocalTrustColors provides trust,
        LocalReducedMotion provides resolvedReducedMotion,
        LocalVaultMotion provides VaultMotionSpec(resolvedReducedMotion),
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = VaultTypography,
            shapes = VaultShapes,
            content = content,
        )
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

/**
 * Bundled local `ImageVector` icon catalog (`20.dp`/`24.dp` rounded strokes).
 * Zero external icon-library or remote-font dependencies.
 */
object VaultIcons {
    private val strokeInk = SolidColor(Color.Black)

    private inline fun strokeIcon(
        name: String,
        sizeDp: Float = 24f,
        strokeWidth: Float = 1.9f,
        crossinline draw: androidx.compose.ui.graphics.vector.PathBuilder.() -> Unit,
    ): ImageVector = ImageVector.Builder(
        name = name,
        defaultWidth = sizeDp.dp,
        defaultHeight = sizeDp.dp,
        viewportWidth = 24f,
        viewportHeight = 24f,
    ).apply {
        path(
            fill = null,
            fillAlpha = 1f,
            stroke = strokeInk,
            strokeAlpha = 1f,
            strokeLineWidth = strokeWidth,
            strokeLineCap = StrokeCap.Round,
            strokeLineJoin = StrokeJoin.Round,
            strokeLineMiter = 4f,
            pathFillType = PathFillType.NonZero,
            pathBuilder = draw,
        )
    }.build()

    val Chats: ImageVector by lazy {
        strokeIcon("Chats") {
            moveTo(4f, 6f)
            curveTo(4f, 4.9f, 4.9f, 4f, 6f, 4f)
            lineTo(18f, 4f)
            curveTo(19.1f, 4f, 20f, 4.9f, 20f, 6f)
            lineTo(20f, 15f)
            curveTo(20f, 16.1f, 19.1f, 17f, 18f, 17f)
            lineTo(9f, 17f)
            lineTo(5f, 20f)
            lineTo(5f, 17f)
            curveTo(4.4f, 17f, 4f, 16.6f, 4f, 16f)
            close()
            moveTo(8f, 9.5f)
            lineTo(16f, 9.5f)
            moveTo(8f, 12.5f)
            lineTo(13f, 12.5f)
        }
    }

    val Knowledge: ImageVector by lazy {
        strokeIcon("Knowledge") {
            moveTo(5f, 4f)
            lineTo(11f, 4f)
            curveTo(12f, 4f, 12f, 5f, 12f, 5f)
            lineTo(12f, 19f)
            curveTo(12f, 19f, 11f, 18f, 5f, 18f)
            close()
            moveTo(19f, 4f)
            lineTo(13f, 4f)
            curveTo(12f, 4f, 12f, 5f, 12f, 5f)
            lineTo(12f, 19f)
            curveTo(12f, 19f, 13f, 18f, 19f, 18f)
            close()
        }
    }

    val VaultLocked: ImageVector by lazy {
        strokeIcon("VaultLocked") {
            moveTo(7f, 11f)
            lineTo(17f, 11f)
            curveTo(18.1f, 11f, 19f, 11.9f, 19f, 13f)
            lineTo(19f, 19f)
            curveTo(19f, 20.1f, 18.1f, 21f, 17f, 21f)
            lineTo(7f, 21f)
            curveTo(5.9f, 21f, 5f, 20.1f, 5f, 19f)
            lineTo(5f, 13f)
            curveTo(5f, 11.9f, 5.9f, 11f, 7f, 11f)
            close()
            moveTo(8f, 11f)
            lineTo(8f, 7.5f)
            curveTo(8f, 5.3f, 9.8f, 3.5f, 12f, 3.5f)
            curveTo(14.2f, 3.5f, 16f, 5.3f, 16f, 7.5f)
            lineTo(16f, 11f)
            moveTo(12f, 15f)
            lineTo(12f, 17.5f)
        }
    }

    val VaultUnlocked: ImageVector by lazy {
        strokeIcon("VaultUnlocked") {
            moveTo(7f, 11f)
            lineTo(17f, 11f)
            curveTo(18.1f, 11f, 19f, 11.9f, 19f, 13f)
            lineTo(19f, 19f)
            curveTo(19f, 20.1f, 18.1f, 21f, 17f, 21f)
            lineTo(7f, 21f)
            curveTo(5.9f, 21f, 5f, 20.1f, 5f, 19f)
            lineTo(5f, 13f)
            curveTo(5f, 11.9f, 5.9f, 11f, 7f, 11f)
            close()
            moveTo(8f, 11f)
            lineTo(8f, 7.5f)
            curveTo(8f, 5.3f, 9.8f, 3.5f, 12f, 3.5f)
            curveTo(13.8f, 3.5f, 15.2f, 4.6f, 15.7f, 6.2f)
            moveTo(12f, 15f)
            lineTo(12f, 17.5f)
        }
    }

    val Settings: ImageVector by lazy {
        strokeIcon("Settings") {
            moveTo(12f, 8.5f)
            curveTo(13.9f, 8.5f, 15.5f, 10.1f, 15.5f, 12f)
            curveTo(15.5f, 13.9f, 13.9f, 15.5f, 12f, 15.5f)
            curveTo(10.1f, 15.5f, 8.5f, 13.9f, 8.5f, 12f)
            curveTo(8.5f, 10.1f, 10.1f, 8.5f, 12f, 8.5f)
            close()
            moveTo(12f, 3f)
            lineTo(12f, 5.5f)
            moveTo(12f, 18.5f)
            lineTo(12f, 21f)
            moveTo(3f, 12f)
            lineTo(5.5f, 12f)
            moveTo(18.5f, 12f)
            lineTo(21f, 12f)
            moveTo(5.6f, 5.6f)
            lineTo(7.4f, 7.4f)
            moveTo(16.6f, 16.6f)
            lineTo(18.4f, 18.4f)
            moveTo(18.4f, 5.6f)
            lineTo(16.6f, 7.4f)
            moveTo(7.4f, 16.6f)
            lineTo(5.6f, 18.4f)
        }
    }

    val Shield: ImageVector by lazy {
        strokeIcon("Shield", sizeDp = 20f) {
            moveTo(12f, 3f)
            lineTo(19f, 6f)
            lineTo(19f, 11.5f)
            curveTo(19f, 16f, 16f, 19.5f, 12f, 21f)
            curveTo(8f, 19.5f, 5f, 16f, 5f, 11.5f)
            lineTo(5f, 6f)
            close()
            moveTo(9.5f, 12f)
            lineTo(11.3f, 13.8f)
            lineTo(15f, 10f)
        }
    }

    val ShieldAlert: ImageVector by lazy {
        strokeIcon("ShieldAlert", sizeDp = 20f) {
            moveTo(12f, 3f)
            lineTo(19f, 6f)
            lineTo(19f, 11.5f)
            curveTo(19f, 16f, 16f, 19.5f, 12f, 21f)
            curveTo(8f, 19.5f, 5f, 16f, 5f, 11.5f)
            lineTo(5f, 6f)
            close()
            moveTo(12f, 8.5f)
            lineTo(12f, 13f)
            moveTo(12f, 16f)
            lineTo(12f, 16.5f)
        }
    }

    val Search: ImageVector by lazy {
        strokeIcon("Search", sizeDp = 20f) {
            moveTo(10.5f, 4.5f)
            curveTo(13.8f, 4.5f, 16.5f, 7.2f, 16.5f, 10.5f)
            curveTo(16.5f, 13.8f, 13.8f, 16.5f, 10.5f, 16.5f)
            curveTo(7.2f, 16.5f, 4.5f, 13.8f, 4.5f, 10.5f)
            curveTo(4.5f, 7.2f, 7.2f, 4.5f, 10.5f, 4.5f)
            close()
            moveTo(15f, 15f)
            lineTo(20f, 20f)
        }
    }

    val Close: ImageVector by lazy {
        strokeIcon("Close", sizeDp = 20f) {
            moveTo(6f, 6f)
            lineTo(18f, 18f)
            moveTo(18f, 6f)
            lineTo(6f, 18f)
        }
    }

    val Back: ImageVector by lazy {
        strokeIcon("Back", sizeDp = 20f) {
            moveTo(19f, 12f)
            lineTo(5f, 12f)
            moveTo(11f, 6f)
            lineTo(5f, 12f)
            lineTo(11f, 18f)
        }
    }

    val Check: ImageVector by lazy {
        strokeIcon("Check", sizeDp = 20f) {
            moveTo(5f, 12.5f)
            lineTo(9.5f, 17f)
            lineTo(19f, 7f)
        }
    }

    val Delete: ImageVector by lazy {
        strokeIcon("Delete", sizeDp = 20f) {
            moveTo(4f, 7f)
            lineTo(20f, 7f)
            moveTo(9f, 7f)
            lineTo(9f, 4.5f)
            lineTo(15f, 4.5f)
            lineTo(15f, 7f)
            moveTo(6.5f, 7f)
            lineTo(7.5f, 19.5f)
            lineTo(16.5f, 19.5f)
            lineTo(17.5f, 7f)
            moveTo(10f, 11f)
            lineTo(10f, 16f)
            moveTo(14f, 11f)
            lineTo(14f, 16f)
        }
    }

    val Eye: ImageVector by lazy {
        strokeIcon("Eye", sizeDp = 20f) {
            moveTo(2.5f, 12f)
            curveTo(5f, 7.5f, 8.3f, 5.5f, 12f, 5.5f)
            curveTo(15.7f, 5.5f, 19f, 7.5f, 21.5f, 12f)
            curveTo(19f, 16.5f, 15.7f, 18.5f, 12f, 18.5f)
            curveTo(8.3f, 18.5f, 5f, 16.5f, 2.5f, 12f)
            close()
            moveTo(12f, 9.5f)
            curveTo(13.4f, 9.5f, 14.5f, 10.6f, 14.5f, 12f)
            curveTo(14.5f, 13.4f, 13.4f, 14.5f, 12f, 14.5f)
            curveTo(10.6f, 14.5f, 9.5f, 13.4f, 9.5f, 12f)
            curveTo(9.5f, 10.6f, 10.6f, 9.5f, 12f, 9.5f)
            close()
        }
    }

    val EyeOff: ImageVector by lazy {
        strokeIcon("EyeOff", sizeDp = 20f) {
            moveTo(3f, 3f)
            lineTo(21f, 21f)
            moveTo(5f, 8.5f)
            curveTo(3.8f, 9.6f, 3f, 10.8f, 2.5f, 12f)
            curveTo(5f, 16.5f, 8.3f, 18.5f, 12f, 18.5f)
            curveTo(13.6f, 18.5f, 15.1f, 18.1f, 16.5f, 17.3f)
            moveTo(9.5f, 6f)
            curveTo(10.3f, 5.7f, 11.1f, 5.5f, 12f, 5.5f)
            curveTo(15.7f, 5.5f, 19f, 7.5f, 21.5f, 12f)
            curveTo(20.9f, 13.1f, 20.1f, 14.1f, 19.2f, 15f)
        }
    }

    val Document: ImageVector by lazy {
        strokeIcon("Document", sizeDp = 20f) {
            moveTo(6f, 3.5f)
            lineTo(14f, 3.5f)
            lineTo(18f, 7.5f)
            lineTo(18f, 20.5f)
            lineTo(6f, 20.5f)
            close()
            moveTo(14f, 3.5f)
            lineTo(14f, 7.5f)
            lineTo(18f, 7.5f)
            moveTo(9f, 12f)
            lineTo(15f, 12f)
            moveTo(9f, 15.5f)
            lineTo(14f, 15.5f)
        }
    }

    val Note: ImageVector by lazy {
        strokeIcon("Note", sizeDp = 20f) {
            moveTo(5f, 4.5f)
            lineTo(19f, 4.5f)
            lineTo(19f, 15.5f)
            lineTo(15f, 19.5f)
            lineTo(5f, 19.5f)
            close()
            moveTo(15f, 15.5f)
            lineTo(19f, 15.5f)
            moveTo(15f, 15.5f)
            lineTo(15f, 19.5f)
            moveTo(8.5f, 9f)
            lineTo(15.5f, 9f)
            moveTo(8.5f, 12.5f)
            lineTo(13f, 12.5f)
        }
    }

    val Dataset: ImageVector by lazy {
        strokeIcon("Dataset", sizeDp = 20f) {
            moveTo(4f, 5f)
            lineTo(20f, 5f)
            lineTo(20f, 19f)
            lineTo(4f, 19f)
            close()
            moveTo(4f, 9.5f)
            lineTo(20f, 9.5f)
            moveTo(4f, 14.5f)
            lineTo(20f, 14.5f)
            moveTo(10f, 9.5f)
            lineTo(10f, 19f)
            moveTo(15.5f, 9.5f)
            lineTo(15.5f, 19f)
        }
    }

    val Cloud: ImageVector by lazy {
        strokeIcon("Cloud", sizeDp = 20f) {
            moveTo(7f, 18f)
            lineTo(17.5f, 18f)
            curveTo(19.4f, 18f, 21f, 16.4f, 21f, 14.5f)
            curveTo(21f, 12.7f, 19.7f, 11.2f, 17.9f, 11f)
            curveTo(17.3f, 7.9f, 14.6f, 5.5f, 11.5f, 5.5f)
            curveTo(8.1f, 5.5f, 5.4f, 8.1f, 5.1f, 11.4f)
            curveTo(3.8f, 12f, 3f, 13.3f, 3f, 14.8f)
            curveTo(3f, 16.6f, 4.8f, 18f, 7f, 18f)
            close()
        }
    }

    val CloudOff: ImageVector by lazy {
        strokeIcon("CloudOff", sizeDp = 20f) {
            moveTo(4f, 4f)
            lineTo(20f, 20f)
            moveTo(7f, 18f)
            lineTo(16.5f, 18f)
            moveTo(5.1f, 11.4f)
            curveTo(3.8f, 12f, 3f, 13.3f, 3f, 14.8f)
            curveTo(3f, 16.6f, 4.8f, 18f, 7f, 18f)
            moveTo(9.5f, 5.9f)
            curveTo(10.1f, 5.6f, 10.8f, 5.5f, 11.5f, 5.5f)
            curveTo(14.6f, 5.5f, 17.3f, 7.9f, 17.9f, 11f)
            curveTo(19.7f, 11.2f, 21f, 12.7f, 21f, 14.5f)
            curveTo(21f, 15.4f, 20.6f, 16.2f, 20f, 16.8f)
        }
    }

    val Warning: ImageVector by lazy {
        strokeIcon("Warning", sizeDp = 20f) {
            moveTo(12f, 4f)
            lineTo(21f, 19.5f)
            lineTo(3f, 19.5f)
            close()
            moveTo(12f, 10f)
            lineTo(12f, 14f)
            moveTo(12f, 16.8f)
            lineTo(12f, 17.2f)
        }
    }

    val Info: ImageVector by lazy {
        strokeIcon("Info", sizeDp = 20f) {
            moveTo(12f, 3.5f)
            curveTo(16.7f, 3.5f, 20.5f, 7.3f, 20.5f, 12f)
            curveTo(20.5f, 16.7f, 16.7f, 20.5f, 12f, 20.5f)
            curveTo(7.3f, 20.5f, 3.5f, 16.7f, 3.5f, 12f)
            curveTo(3.5f, 7.3f, 7.3f, 3.5f, 12f, 3.5f)
            close()
            moveTo(12f, 11f)
            lineTo(12f, 16f)
            moveTo(12f, 8f)
            lineTo(12f, 8.5f)
        }
    }

    val Save: ImageVector by lazy {
        strokeIcon("Save", sizeDp = 20f) {
            moveTo(5f, 4f)
            lineTo(16f, 4f)
            lineTo(19.5f, 7.5f)
            lineTo(19.5f, 20f)
            lineTo(5f, 20f)
            close()
            moveTo(8f, 4f)
            lineTo(8f, 9f)
            lineTo(15f, 9f)
            lineTo(15f, 4f)
            moveTo(8f, 14f)
            lineTo(16f, 14f)
            lineTo(16f, 20f)
            lineTo(8f, 20f)
            close()
        }
    }

    val ChevronLeft: ImageVector by lazy {
        strokeIcon("ChevronLeft", sizeDp = 20f) {
            moveTo(15f, 6f)
            lineTo(9f, 12f)
            lineTo(15f, 18f)
        }
    }

    val ChevronRight: ImageVector by lazy {
        strokeIcon("ChevronRight", sizeDp = 20f) {
            moveTo(9f, 6f)
            lineTo(15f, 12f)
            lineTo(9f, 18f)
        }
    }

    val Edit: ImageVector by lazy {
        strokeIcon("Edit", sizeDp = 20f) {
            moveTo(4f, 16.5f)
            lineTo(15.5f, 5f)
            lineTo(19f, 8.5f)
            lineTo(7.5f, 20f)
            lineTo(4f, 20f)
            close()
        }
    }

    val Add: ImageVector by lazy {
        strokeIcon("Add", sizeDp = 20f) {
            moveTo(12f, 5f)
            lineTo(12f, 19f)
            moveTo(5f, 12f)
            lineTo(19f, 12f)
        }
    }

    val Refresh: ImageVector by lazy {
        strokeIcon("Refresh", sizeDp = 20f) {
            moveTo(19f, 8f)
            curveTo(17.7f, 5.6f, 15f, 4f, 12f, 4f)
            curveTo(7.6f, 4f, 4f, 7.6f, 4f, 12f)
            curveTo(4f, 16.4f, 7.6f, 20f, 12f, 20f)
            curveTo(15.7f, 20f, 18.8f, 17.5f, 19.7f, 14f)
            moveTo(19.5f, 4.5f)
            lineTo(19.5f, 8.5f)
            lineTo(15.5f, 8.5f)
        }
    }

    val Sparkle: ImageVector by lazy {
        strokeIcon("Sparkle", sizeDp = 20f) {
            moveTo(12f, 3f)
            lineTo(14.2f, 9.8f)
            lineTo(21f, 12f)
            lineTo(14.2f, 14.2f)
            lineTo(12f, 21f)
            lineTo(9.8f, 14.2f)
            lineTo(3f, 12f)
            lineTo(9.8f, 9.8f)
            close()
        }
    }
}
