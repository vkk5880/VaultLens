package com.vaultlens.core.ai

import com.vaultlens.core.contracts.RequestedSdkMode

enum class ComposerMode {
    AUTO,
    PREFER_DEVICE,
    SANITIZE_CLOUD,
    PREFER_CLOUD,
    CLOUD_ONLY,
}

enum class RouteNextAction {
    GENERATE,
    REVIEW_APPROVAL,
    REWRITE_SANITIZE,
    LOCAL_ALTERNATIVE,
    BLOCKED,
}

data class RouteInput(
    val mode: ComposerMode,
    val kind: RequestKind,
    val strictDeviceOnly: Boolean,
    val chatLocalOnly: Boolean,
    val vaultActive: Boolean,
    val publicEligible: Boolean,
    val exactApproval: Boolean,
    val fallbackVerified: Boolean,
    val nanoReady: Boolean,
    val cloudReady: Boolean,
    val config: RemoteRoutingConfig,
)

data class RouteDecision(
    val requestedMode: ComposerMode,
    val effectiveSdkMode: RequestedSdkMode?,
    val nextAction: RouteNextAction,
    val reason: String,
    val approvalRequired: Boolean,
)

/**
 * Pure side-effect-free route decision engine matching Web `/src/core/ai/route-policy.ts`.
 * Evaluating a route NEVER triggers network calls, Remote Config fetches, or model downloads.
 */
object RoutePolicyEngine {
    fun decideRoute(input: RouteInput): RouteDecision {
        val localAvailable = input.nanoReady
        val cloudAvailable = input.config.cloudEnabled &&
            input.cloudReady &&
            (input.kind != RequestKind.CURRENT_INFO || input.config.searchGroundingEnabled) &&
            (input.kind != RequestKind.URL_INSPECTION || input.config.urlContextEnabled)
        val dualCapable = input.kind != RequestKind.VAULT_SYNTHESIS &&
            input.kind != RequestKind.CURRENT_INFO &&
            input.kind != RequestKind.URL_INSPECTION

        fun onlyLocal(): RouteDecision =
            if (localAvailable) {
                RouteDecision(input.mode, RequestedSdkMode.ONLY_ON_DEVICE, RouteNextAction.GENERATE, "local-ready", false)
            } else {
                RouteDecision(input.mode, null, RouteNextAction.LOCAL_ALTERNATIVE, "local-unavailable", false)
            }

        if (input.strictDeviceOnly || input.chatLocalOnly || input.vaultActive || input.config.emergencyLocalOnly) {
            if (input.strictDeviceOnly && input.mode == ComposerMode.CLOUD_ONLY) {
                return RouteDecision(input.mode, null, RouteNextAction.BLOCKED, "cloud-locked-device-only", false)
            }
            return onlyLocal()
        }

        if (input.mode == ComposerMode.SANITIZE_CLOUD) {
            return RouteDecision(input.mode, null, RouteNextAction.REWRITE_SANITIZE, "independent-public-review", true)
        }

        if (!input.publicEligible) {
            return if (input.mode == ComposerMode.CLOUD_ONLY) {
                RouteDecision(input.mode, null, RouteNextAction.BLOCKED, "private-input", false)
            } else {
                onlyLocal()
            }
        }

        fun online(effective: RequestedSdkMode, unapprovedReason: String = "approval-required"): RouteDecision =
            if (!cloudAvailable) {
                RouteDecision(input.mode, null, RouteNextAction.BLOCKED, "cloud-unavailable", false)
            } else if (input.exactApproval) {
                RouteDecision(input.mode, effective, RouteNextAction.GENERATE, "approved", true)
            } else {
                RouteDecision(input.mode, null, RouteNextAction.REVIEW_APPROVAL, unapprovedReason, true)
            }

        return when (input.mode) {
            ComposerMode.CLOUD_ONLY -> online(RequestedSdkMode.ONLY_IN_CLOUD)
            ComposerMode.AUTO -> when {
                localAvailable -> onlyLocal()
                cloudAvailable -> online(RequestedSdkMode.ONLY_IN_CLOUD, unapprovedReason = "cloud-suggestion")
                else -> onlyLocal()
            }
            ComposerMode.PREFER_DEVICE -> {
                if (localAvailable && (!cloudAvailable || !dualCapable || !input.exactApproval || !input.fallbackVerified)) {
                    onlyLocal()
                } else if (localAvailable && cloudAvailable && dualCapable && input.exactApproval && input.fallbackVerified) {
                    online(RequestedSdkMode.PREFER_ON_DEVICE)
                } else if (cloudAvailable) {
                    online(RequestedSdkMode.ONLY_IN_CLOUD)
                } else {
                    onlyLocal()
                }
            }
            ComposerMode.PREFER_CLOUD -> {
                if (localAvailable && cloudAvailable && dualCapable && input.exactApproval && input.fallbackVerified) {
                    online(RequestedSdkMode.PREFER_IN_CLOUD)
                } else if (cloudAvailable) {
                    online(RequestedSdkMode.ONLY_IN_CLOUD)
                } else if (localAvailable) {
                    onlyLocal()
                } else {
                    RouteDecision(input.mode, null, RouteNextAction.BLOCKED, "route-unavailable", false)
                }
            }
            ComposerMode.SANITIZE_CLOUD -> error("Unreachable")
        }
    }
}
