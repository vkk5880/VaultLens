package com.vaultlens.core.ui.shell

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.view.Window
import android.view.WindowManager
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material3.Text
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteScaffold
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteType
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors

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

fun resolveNavigationSuiteType(widthDp: Int): NavigationSuiteType = when {
    widthDp < 600 -> NavigationSuiteType.NavigationBar
    widthDp < 840 -> NavigationSuiteType.NavigationRail
    else -> NavigationSuiteType.NavigationDrawer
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

@Composable
fun VaultLensAdaptiveShell(
    currentDestination: TopLevelDestination,
    onSelectDestination: (TopLevelDestination) -> Unit,
    trustSummary: TrustHeaderSummary,
    requireSecureWindow: Boolean,
    modifier: Modifier = Modifier,
    windowWidthDpOverride: Int? = null,
    windowOverride: Window? = null,
    content: @Composable (NavigationSuiteType) -> Unit,
) {
    LocalSecureWindowEffect(
        requireSecureWindow = requireSecureWindow,
        windowOverride = windowOverride,
    )

    val widthDp = windowWidthDpOverride ?: LocalConfiguration.current.screenWidthDp
    val suiteType = resolveNavigationSuiteType(widthDp)
    val trustColors = LocalTrustColors.current

    NavigationSuiteScaffold(
        modifier = modifier.testTag("adaptive_shell_${suiteType}"),
        layoutType = suiteType,
        containerColor = trustColors.canvasBackground,
        contentColor = trustColors.primaryInk,
        navigationSuiteItems = {
            TopLevelDestination.entries.forEach { dest ->
                val selected = dest == currentDestination
                item(
                    selected = selected,
                    onClick = { onSelectDestination(dest) },
                    modifier = Modifier
                        .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                        .testTag(dest.testTag),
                    icon = {
                        Text(
                            text = if (dest == TopLevelDestination.VAULT && trustSummary.isVaultUnlocked) "U" else dest.badgeGlyph,
                            modifier = Modifier.semantics {
                                contentDescription = "${dest.label} destination"
                            },
                        )
                    },
                    label = { Text(dest.label) },
                )
            }
        },
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .windowInsetsPadding(WindowInsets.safeDrawing)
                .imePadding()
                .padding(horizontal = 4.dp),
        ) {
            content(suiteType)
        }
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
