package com.vaultlens.core.ui.shell

import android.view.Window
import android.view.WindowManager
import androidx.compose.material3.Text
import androidx.compose.material3.adaptive.navigationsuite.NavigationSuiteType
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.vaultlens.core.ui.theme.DarkTrustColors
import com.vaultlens.core.ui.theme.LightTrustColors
import com.vaultlens.core.ui.theme.LocalVaultMotion
import com.vaultlens.core.ui.theme.VaultLensTheme
import com.vaultlens.core.ui.theme.wcagContrastRatio
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class AdaptiveShellTest {

    @get:Rule
    val composeRule = createComposeRule()

    @Test
    fun `NavigationSuiteScaffold switches across 360dp, 720dp, and 1000dp breakpoints`() {
        assertEquals(NavigationSuiteType.NavigationBar, resolveNavigationSuiteType(360))
        assertEquals(NavigationSuiteType.NavigationRail, resolveNavigationSuiteType(720))
        assertEquals(NavigationSuiteType.NavigationDrawer, resolveNavigationSuiteType(1000))

        var widthDp by mutableStateOf(360)
        var selected by mutableStateOf(TopLevelDestination.CHATS)
        var observedSuite: NavigationSuiteType? = null

        composeRule.setContent {
            VaultLensTheme(darkTheme = true, reducedMotion = false) {
                VaultLensAdaptiveShell(
                    currentDestination = selected,
                    onSelectDestination = { selected = it },
                    trustSummary = TrustHeaderSummary(
                        isDeviceOnly = true,
                        isVaultUnlocked = false,
                        nanoReady = false,
                    ),
                    requireSecureWindow = false,
                    windowWidthDpOverride = widthDp,
                ) { suite ->
                    observedSuite = suite
                    Text("Pane:${selected.label}")
                }
            }
        }

        composeRule.waitForIdle()
        assertEquals(NavigationSuiteType.NavigationBar, observedSuite)
        composeRule.onNodeWithTag("nav_knowledge").assertIsDisplayed().performClick()
        assertEquals(TopLevelDestination.KNOWLEDGE, selected)
        composeRule.onNodeWithText("Pane:Knowledge").assertIsDisplayed()

        widthDp = 720
        composeRule.waitForIdle()
        assertEquals(NavigationSuiteType.NavigationRail, observedSuite)

        widthDp = 1000
        composeRule.waitForIdle()
        assertEquals(NavigationSuiteType.NavigationDrawer, observedSuite)
    }

    @Test
    fun `semantic trust colors meet WCAG AA contrast in light and dark themes`() {
        for (colors in listOf(DarkTrustColors, LightTrustColors)) {
            assertTrue(
                "Primary ink contrast >= 4.5",
                wcagContrastRatio(colors.primaryInk, colors.canvasBackground) >= 4.5,
            )
            assertTrue(
                "OnDevice teal contrast >= 4.5",
                wcagContrastRatio(colors.onDeviceTeal, colors.canvasBackground) >= 4.5,
            )
            assertTrue(
                "DeviceOnly amber contrast >= 4.5",
                wcagContrastRatio(colors.deviceOnlyAmber, colors.canvasBackground) >= 4.5,
            )
            assertTrue(
                "Vault indigo contrast >= 4.5",
                wcagContrastRatio(colors.vaultIndigo, colors.canvasBackground) >= 4.5,
            )
            assertTrue(
                "Approved cloud sky contrast >= 4.5",
                wcagContrastRatio(colors.approvedCloudSky, colors.canvasBackground) >= 4.5,
            )
            assertTrue(
                "Blocked crimson contrast >= 4.5",
                wcagContrastRatio(colors.blockedCrimson, colors.canvasBackground) >= 4.5,
            )
        }
    }

    @Test
    fun `FLAG_SECURE hook toggles synchronously and reducedMotion collapses spring animations`() {
        val activity = Robolectric.buildActivity(android.app.Activity::class.java).create().get()
        val window: Window = activity.window
        var secure by mutableStateOf(false)
        var reducedMotion by mutableStateOf(false)
        var isReducedObserved = false

        composeRule.setContent {
            VaultLensTheme(darkTheme = false, reducedMotion = reducedMotion) {
                isReducedObserved = LocalVaultMotion.current.reducedMotion
                VaultLensAdaptiveShell(
                    currentDestination = TopLevelDestination.VAULT,
                    onSelectDestination = {},
                    trustSummary = TrustHeaderSummary(true, isVaultUnlocked = secure, nanoReady = true),
                    requireSecureWindow = secure,
                    windowOverride = window,
                ) {
                    Text("Vault Body")
                }
            }
        }

        composeRule.waitForIdle()
        assertFalse((window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0)
        assertFalse(isReducedObserved)

        secure = true
        reducedMotion = true
        composeRule.waitForIdle()
        assertTrue((window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0)
        assertTrue(isReducedObserved)

        secure = false
        composeRule.waitForIdle()
        assertFalse((window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0)
    }
}
