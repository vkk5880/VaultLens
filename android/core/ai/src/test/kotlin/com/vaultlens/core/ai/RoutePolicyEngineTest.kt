package com.vaultlens.core.ai

import com.vaultlens.core.contracts.RequestedSdkMode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RoutePolicyEngineTest {

    @Test
    fun `invalid Remote Config model IDs fall back to allowlisted default and emergencyLocalOnly overrides CLOUD_ONLY`() {
        val badConfig = RemoteRoutingConfig.fromRawSnapshot(
            emergencyLocalOnly = false,
            rawModelId = "gemini-1.5-pro",
            rawConfidenceThreshold = 150,
            rawMaxPromptChars = 99_999,
        )
        assertEquals(RemoteRoutingConfig.DEFAULT_CLOUD_MODEL, badConfig.cloudModelId)
        assertEquals(100, badConfig.confidenceThreshold)
        assertEquals(4000, badConfig.maxPromptChars)

        val emergencyDecision = RoutePolicyEngine.decideRoute(
            RouteInput(
                mode = ComposerMode.CLOUD_ONLY,
                kind = RequestKind.GENERAL_QA,
                strictDeviceOnly = false,
                chatLocalOnly = false,
                vaultActive = false,
                publicEligible = true,
                exactApproval = true,
                fallbackVerified = true,
                nanoReady = true,
                cloudReady = true,
                config = RemoteRoutingConfig(emergencyLocalOnly = true),
            )
        )
        assertEquals(RequestedSdkMode.ONLY_ON_DEVICE, emergencyDecision.effectiveSdkMode)
        assertEquals(RouteNextAction.GENERATE, emergencyDecision.nextAction)
    }

    @Test
    fun `exhaustive permutation table enforces DeviceOnly, Vault, private-input, and PREFER bounds`() {
        val defaultCfg = RemoteRoutingConfig()
        for (mode in ComposerMode.entries) {
            for (strict in listOf(false, true)) {
                for (vault in listOf(false, true)) {
                    for (publicEligible in listOf(false, true)) {
                        for (exactApproval in listOf(false, true)) {
                            for (nanoReady in listOf(false, true)) {
                                for (cloudReady in listOf(false, true)) {
                                    val decision = RoutePolicyEngine.decideRoute(
                                        RouteInput(
                                            mode = mode,
                                            kind = RequestKind.GENERAL_QA,
                                            strictDeviceOnly = strict,
                                            chatLocalOnly = false,
                                            vaultActive = vault,
                                            publicEligible = publicEligible,
                                            exactApproval = exactApproval,
                                            fallbackVerified = true,
                                            nanoReady = nanoReady,
                                            cloudReady = cloudReady,
                                            config = defaultCfg,
                                        )
                                    )
                                    if (strict || vault) {
                                        assertNotEquals(RequestedSdkMode.ONLY_IN_CLOUD, decision.effectiveSdkMode)
                                        assertNotEquals(RequestedSdkMode.PREFER_IN_CLOUD, decision.effectiveSdkMode)
                                        assertNotEquals(RequestedSdkMode.PREFER_ON_DEVICE, decision.effectiveSdkMode)
                                    }
                                    if (!publicEligible) {
                                        assertNotEquals(RequestedSdkMode.ONLY_IN_CLOUD, decision.effectiveSdkMode)
                                        assertNotEquals(RequestedSdkMode.PREFER_IN_CLOUD, decision.effectiveSdkMode)
                                        assertNotEquals(RequestedSdkMode.PREFER_ON_DEVICE, decision.effectiveSdkMode)
                                    }
                                    if (decision.effectiveSdkMode in setOf(
                                            RequestedSdkMode.ONLY_IN_CLOUD,
                                            RequestedSdkMode.PREFER_IN_CLOUD,
                                            RequestedSdkMode.PREFER_ON_DEVICE,
                                        )
                                    ) {
                                        assertTrue(exactApproval)
                                        assertTrue(publicEligible)
                                    }
                                    if (mode == ComposerMode.SANITIZE_CLOUD && !strict && !vault) {
                                        assertNull(decision.effectiveSdkMode)
                                        assertEquals(RouteNextAction.REWRITE_SANITIZE, decision.nextAction)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    @Test
    fun `LocalRequestClassifier detects analytics, current info, and secret hints`() {
        val csv = LocalRequestClassifier.classify("Calculate sum and average from dataset", hasCsvAttachment = true)
        assertEquals(RequestKind.ANALYTICS, csv.intent)
        assertTrue(csv.needsTool)

        val secret = LocalRequestClassifier.classify("Store my api key for service")
        assertEquals(SensitivityLevel.SECRET, secret.sensitivity)
    }
}
