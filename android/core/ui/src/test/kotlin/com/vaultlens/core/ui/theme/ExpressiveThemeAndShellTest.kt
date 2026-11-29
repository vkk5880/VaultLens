package com.vaultlens.core.ui.theme

import android.provider.Settings
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteType
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertWidthIsAtLeast
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.shell.AdaptiveShellPosture
import com.vaultlens.core.ui.shell.LocalAdaptiveShellPosture
import com.vaultlens.core.ui.shell.TopLevelDestination
import com.vaultlens.core.ui.shell.TrustHeaderSummary
import com.vaultlens.core.ui.shell.VaultLensAdaptiveShell
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class ExpressiveThemeAndShellTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `5-step surface hierarchy and semantic border triplets satisfy WCAG AA contrast in Dark and Light`() {
        for (colors in listOf(DarkTrustColors, LightTrustColors)) {
            val containerSteps = listOf(
                colors.canvasBackground,
                colors.surfaceContainerLow,
                colors.surfaceContainer,
                colors.surfaceContainerHigh,
                colors.responseSurface,
                colors.surfaceContainerHighest,
            )
            assertEquals(colors.responseSurface, colors.surfaceContainerHigh)
            assertTrue(colors.outlineSubtle.alpha == 1f)
            assertTrue(colors.outlineStrong.alpha == 1f)
            assertTrue(colors.cipherGlassBar.alpha > 0.8f)
            assertTrue(colors.scrimModal.alpha > 0.4f)

            for (surface in containerSteps) {
                assertTrue(
                    "primaryInk contrast >= 4.5 on $surface",
                    wcagContrastRatio(colors.primaryInk, surface) >= 4.5,
                )
                assertTrue(
                    "mutedMetadata contrast >= 4.5 on $surface",
                    wcagContrastRatio(colors.mutedMetadata, surface) >= 4.5,
                )
            }

            val semanticTriplets = listOf(
                Triple(colors.onDeviceTeal, colors.onDeviceContainer, colors.onDeviceBorder),
                Triple(colors.deviceOnlyAmber, colors.deviceOnlyContainer, colors.deviceOnlyBorder),
                Triple(colors.vaultIndigo, colors.vaultContainer, colors.vaultBorder),
                Triple(colors.approvedCloudSky, colors.approvedCloudContainer, colors.approvedCloudBorder),
                Triple(colors.blockedCrimson, colors.blockedContainer, colors.blockedBorder),
            )
            for ((fg, container, border) in semanticTriplets) {
                assertTrue("border alpha == 1", border.alpha == 1f)
                assertTrue(
                    "Semantic foreground contrast >= 4.5 on canvasBackground",
                    wcagContrastRatio(fg, colors.canvasBackground) >= 4.5,
                )
                assertTrue(
                    "Semantic foreground contrast >= 4.5 on semantic container",
                    wcagContrastRatio(fg, container) >= 4.5,
                )
            }
        }
    }

    @Test
    fun `AppearanceMode resolves SYSTEM DARK LIGHT and ANIMATOR_DURATION_SCALE 0 forces reducedMotion`() {
        assertTrue(resolveDarkTheme(AppearanceMode.SYSTEM, systemInDarkTheme = true))
        assertFalse(resolveDarkTheme(AppearanceMode.SYSTEM, systemInDarkTheme = false))
        assertTrue(resolveDarkTheme(AppearanceMode.DARK, systemInDarkTheme = false))
        assertFalse(resolveDarkTheme(AppearanceMode.LIGHT, systemInDarkTheme = true))

        val context = RuntimeEnvironment.getApplication()
        Settings.Global.putFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 0f)

        var observedReducedMotion = false
        var observedMotionSpecReduced = false
        var observedIsDark = true

        composeRule.setContent {
            VaultLensTheme(
                appearanceMode = AppearanceMode.LIGHT,
                reducedMotion = false,
            ) {
                observedReducedMotion = LocalReducedMotion.current
                observedMotionSpecReduced = LocalVaultMotion.current.reducedMotion
                observedIsDark = LocalTrustColors.current.isDark
                Text("ThemeCheck")
            }
        }

        composeRule.waitForIdle()
        assertTrue(observedReducedMotion)
        assertTrue(observedMotionSpecReduced)
        assertFalse(observedIsDark)

        Settings.Global.putFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f)
    }

    @Test
    fun `VaultTypography configures tnum monospace on labelMedium and all expressive roles`() {
        var labelMediumStyle = VaultTypography.labelMedium
        var displaySmallStyle = VaultTypography.displaySmall
        var headlineMediumStyle = VaultTypography.headlineMedium
        var labelLargeStyle = VaultTypography.labelLarge

        composeRule.setContent {
            VaultLensTheme {
                labelMediumStyle = MaterialTheme.typography.labelMedium
                displaySmallStyle = MaterialTheme.typography.displaySmall
                headlineMediumStyle = MaterialTheme.typography.headlineMedium
                labelLargeStyle = MaterialTheme.typography.labelLarge
                Text("TypographyCheck")
            }
        }

        composeRule.waitForIdle()
        assertEquals(FontFamily.Monospace, labelMediumStyle.fontFamily)
        assertEquals("tnum", labelMediumStyle.fontFeatureSettings)
        assertEquals(32f, displaySmallStyle.fontSize.value)
        assertEquals(26f, headlineMediumStyle.fontSize.value)
        assertEquals(14f, labelLargeStyle.fontSize.value)
        assertNotNull(VaultIcons.Chats)
        assertNotNull(VaultIcons.Knowledge)
        assertNotNull(VaultIcons.VaultLocked)
        assertNotNull(VaultIcons.VaultUnlocked)
        assertNotNull(VaultIcons.Settings)
    }

    @Test
    fun `VaultLensAdaptiveShell renders vector icons with 48dp touch targets across breakpoints without single letter glyphs`() {
        var widthDp by mutableStateOf(360)
        var observedPosture: AdaptiveShellPosture? = null

        composeRule.setContent {
            val expectedSuite = when {
                widthDp < 600 -> NavigationSuiteType.NavigationBar
                widthDp < 840 -> NavigationSuiteType.NavigationRail
                else -> NavigationSuiteType.NavigationDrawer
            }
            VaultLensTheme(darkTheme = true) {
                VaultLensAdaptiveShell(
                    currentDestination = TopLevelDestination.VAULT,
                    onSelectDestination = {},
                    trustSummary = TrustHeaderSummary(
                        isDeviceOnly = true,
                        isVaultUnlocked = true,
                        nanoReady = true,
                    ),
                    requireSecureWindow = true,
                    windowWidthDpOverride = widthDp,
                    postureOverride = AdaptiveShellPosture(
                        widthDp = widthDp,
                        suiteType = expectedSuite,
                        hingeGutterDp = if (widthDp == 720) 24.dp else 0.dp,
                        isTabletop = false,
                        hasVerticalHinge = widthDp == 720,
                    ),
                ) {
                    observedPosture = LocalAdaptiveShellPosture.current
                    Box(modifier = Modifier.fillMaxSize().testTag("shell_content_$widthDp")) {
                        Text("Content-$widthDp")
                    }
                }
            }
        }

        for (targetWidth in listOf(360, 720, 1000)) {
            widthDp = targetWidth
            composeRule.waitForIdle()
            val expectedSuite = when {
                targetWidth < 600 -> NavigationSuiteType.NavigationBar
                targetWidth < 840 -> NavigationSuiteType.NavigationRail
                else -> NavigationSuiteType.NavigationDrawer
            }
            assertEquals(expectedSuite, observedPosture?.suiteType)
            if (targetWidth == 720) {
                assertEquals(24.dp, observedPosture?.hingeGutterDp)
            }

            for (dest in TopLevelDestination.entries) {
                composeRule.onNodeWithTag(dest.testTag)
                    .assertIsDisplayed()
                    .assertWidthIsAtLeast(48.dp)
                    .assertHeightIsAtLeast(48.dp)
            }

            composeRule.onNodeWithContentDescription("Vault unlocked", substring = true)
                .assertIsDisplayed()
            composeRule.onNodeWithText("C").assertDoesNotExist()
            composeRule.onNodeWithText("K").assertDoesNotExist()
            composeRule.onNodeWithText("V").assertDoesNotExist()
            composeRule.onNodeWithText("S").assertDoesNotExist()
            composeRule.onNodeWithText("U").assertDoesNotExist()
        }
    }
}
