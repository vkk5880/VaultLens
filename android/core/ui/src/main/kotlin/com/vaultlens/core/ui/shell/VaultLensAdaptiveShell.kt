package com.vaultlens.core.ui.shell

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.Window
import android.view.WindowManager
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.exclude
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Badge
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.adaptive.ExperimentalMaterial3AdaptiveApi
import androidx.compose.material3.adaptive.Posture
import androidx.compose.material3.adaptive.currentWindowAdaptiveInfo
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteDefaults
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffold
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteType
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons

@Immutable
enum class TopLevelDestination(
    val label: String,
    val badgeGlyph: String,
    val testTag: String,
) {
    CHATS("Chats", "C", "nav_chats"),
    KNOWLEDGE("Knowledge", "K", "nav_knowledge"),
    VAULT("Vault", "V", "nav_vault"),
    SETTINGS("Settings", "S", "nav_settings"),
}

@Immutable
data class TrustHeaderSummary(
    val isDeviceOnly: Boolean,
    val isVaultUnlocked: Boolean,
    val nanoReady: Boolean,
)

@Immutable
data class AdaptiveShellPosture(
    val widthDp: Int,
    val suiteType: NavigationSuiteType,
    val hingeGutterDp: Dp = 0.dp,
    val isTabletop: Boolean = false,
    val hasVerticalHinge: Boolean = false,
)

val LocalAdaptiveShellPosture = staticCompositionLocalOf {
    AdaptiveShellPosture(
        widthDp = 360,
        suiteType = NavigationSuiteType.NavigationBar,
    )
}

fun resolveNavigationSuiteType(widthDp: Int): NavigationSuiteType = when {
    widthDp < 600 -> NavigationSuiteType.NavigationBar
    widthDp < 840 -> NavigationSuiteType.NavigationRail
    else -> NavigationSuiteType.NavigationDrawer
}

fun resolveAdaptiveShellPosture(
    widthDp: Int,
    windowPosture: Posture,
    density: Density,
): AdaptiveShellPosture {
    val suiteType = resolveNavigationSuiteType(widthDp)
    val verticalHinge = windowPosture.hingeList.firstOrNull { it.isVertical && it.isSeparating }
        ?: windowPosture.hingeList.firstOrNull { it.isVertical }
    val hingeGutterDp = if (verticalHinge != null) {
        with(density) { verticalHinge.bounds.width.toDp() }.coerceAtLeast(24.dp)
    } else {
        0.dp
    }
    return AdaptiveShellPosture(
        widthDp = widthDp,
        suiteType = suiteType,
        hingeGutterDp = hingeGutterDp,
        isTabletop = windowPosture.isTabletop,
        hasVerticalHinge = verticalHinge != null,
    )
}

private fun destinationIcon(
    destination: TopLevelDestination,
    isVaultUnlocked: Boolean,
): ImageVector = when (destination) {
    TopLevelDestination.CHATS -> VaultIcons.Chats
    TopLevelDestination.KNOWLEDGE -> VaultIcons.Knowledge
    TopLevelDestination.VAULT -> if (isVaultUnlocked) VaultIcons.VaultUnlocked else VaultIcons.VaultLocked
    TopLevelDestination.SETTINGS -> VaultIcons.Settings
}

/**
 * Synchronously activates or clears `FLAG_SECURE` whenever Vault is unlocked
 * or a `secret` record is revealed.
 */
@Composable
fun LocalSecureWindowEffect(
    requireSecureWindow: Boolean,
    windowOverride: Window? = null,
) {
    val context = LocalContext.current
    val targetWindow = windowOverride ?: context.findActivity()?.window

    DisposableEffect(targetWindow, requireSecureWindow) {
        if (targetWindow != null) {
            if (requireSecureWindow) {
                targetWindow.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
            } else {
                targetWindow.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
            }
        }
        onDispose {
            targetWindow?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
        }
    }
}

@OptIn(ExperimentalMaterial3AdaptiveApi::class)
@Composable
fun VaultLensAdaptiveShell(
    currentDestination: TopLevelDestination,
    onSelectDestination: (TopLevelDestination) -> Unit,
    trustSummary: TrustHeaderSummary,
    requireSecureWindow: Boolean,
    modifier: Modifier = Modifier,
    windowWidthDpOverride: Int? = null,
    windowOverride: Window? = null,
    postureOverride: AdaptiveShellPosture? = null,
    content: @Composable (NavigationSuiteType) -> Unit,
) {
    LocalSecureWindowEffect(
        requireSecureWindow = requireSecureWindow,
        windowOverride = windowOverride,
    )

    val widthDp = windowWidthDpOverride ?: LocalConfiguration.current.screenWidthDp
    val density = LocalDensity.current
    val adaptiveInfo = currentWindowAdaptiveInfo()
    val resolvedPosture = postureOverride ?: resolveAdaptiveShellPosture(
        widthDp = widthDp,
        windowPosture = adaptiveInfo.windowPosture,
        density = density,
    )
    val suiteType = resolvedPosture.suiteType
    val trustColors = LocalTrustColors.current

    val suiteColors = NavigationSuiteDefaults.colors(
        navigationBarContainerColor = trustColors.surfaceContainerLow,
        navigationBarContentColor = trustColors.primaryInk,
        navigationRailContainerColor = trustColors.surfaceContainerLow,
        navigationRailContentColor = trustColors.primaryInk,
        navigationDrawerContainerColor = trustColors.surfaceContainerLow,
        navigationDrawerContentColor = trustColors.primaryInk,
    )

    NavigationSuiteScaffold(
        modifier = modifier.testTag("adaptive_shell_${suiteType}"),
        layoutType = suiteType,
        navigationSuiteColors = suiteColors,
        containerColor = trustColors.canvasBackground,
        contentColor = trustColors.primaryInk,
        navigationSuiteItems = {
            TopLevelDestination.entries.forEach { dest ->
                val selected = dest == currentDestination
                val showUnlockedBadge = dest == TopLevelDestination.VAULT && trustSummary.isVaultUnlocked
                item(
                    selected = selected,
                    onClick = { onSelectDestination(dest) },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag(dest.testTag)
                        .semantics {
                            if (showUnlockedBadge) {
                                stateDescription = "Vault unlocked"
                                contentDescription = "${dest.label} destination, Vault unlocked"
                            }
                        },
                    icon = {
                        val iconVector = destinationIcon(dest, trustSummary.isVaultUnlocked)
                        val iconTint = when {
                            showUnlockedBadge -> trustColors.vaultIndigo
                            selected -> trustColors.onDeviceTeal
                            else -> trustColors.mutedMetadata
                        }
                        Icon(
                            imageVector = iconVector,
                            contentDescription = if (showUnlockedBadge) {
                                "${dest.label} destination (Vault unlocked)"
                            } else {
                                "${dest.label} destination"
                            },
                            tint = iconTint,
                            modifier = Modifier.size(24.dp),
                        )
                    },
                    badge = if (showUnlockedBadge) {
                        {
                            Badge(
                                containerColor = trustColors.onDeviceTeal,
                                modifier = Modifier
                                    .size(8.dp)
                                    .testTag("vault_unlocked_badge"),
                            )
                        }
                    } else {
                        null
                    },
                    label = { Text(dest.label) },
                )
            }
        },
    ) {
        CompositionLocalProvider(LocalAdaptiveShellPosture provides resolvedPosture) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .windowInsetsPadding(WindowInsets.safeDrawing.exclude(WindowInsets.ime))
                    .padding(horizontal = 4.dp),
            ) {
                content(suiteType)
            }
        }
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
