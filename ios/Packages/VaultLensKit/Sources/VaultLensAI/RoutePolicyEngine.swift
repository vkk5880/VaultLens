import Foundation
import VaultLensContracts
import VaultLensPolicy

/// Resolved inference destination enforced prior to retrieval scope selection or network admission.
public enum ResolvedInferenceRoute: Codable, Sendable, Equatable, Hashable {
    case onDeviceLocal
    case firebaseCloud(modelName: String)
    case groundedGoogleSearch(modelName: String)
    case blocked(code: SafeErrorCode, reason: String)

    public var isCloudRoute: Bool {
        switch self {
        case .firebaseCloud, .groundedGoogleSearch:
            return true
        case .onDeviceLocal, .blocked:
            return false
        }
    }

    public var isBlocked: Bool {
        if case .blocked = self { return true }
        return false
    }

    public var resolvedModelName: String? {
        switch self {
        case .onDeviceLocal:
            return "apple-on-device"
        case .firebaseCloud(let modelName), .groundedGoogleSearch(let modelName):
            return modelName
        case .blocked:
            return nil
        }
    }

    public var observedSource: ObservedInferenceSource {
        switch self {
        case .onDeviceLocal:
            return .onDevice
        case .firebaseCloud, .groundedGoogleSearch:
            return .inCloud
        case .blocked:
            return .unknown
        }
    }
}

public struct RouteResolutionDetail: Codable, Sendable, Equatable, Hashable {
    public let route: ResolvedInferenceRoute
    public let fallbackReason: String?

    public init(route: ResolvedInferenceRoute, fallbackReason: String? = nil) {
        self.route = route
        self.fallbackReason = fallbackReason
    }
}

/// High-level UI mode selector that maps cleanly onto `RequestedSdkMode` + grounded search intent.
public enum ComposerInferenceMode: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case onlyOnDevice = "ONLY_ON_DEVICE"
    case preferOnDevice = "PREFER_ON_DEVICE"
    case preferInCloud = "PREFER_IN_CLOUD"
    case onlyInCloud = "ONLY_IN_CLOUD"
    case groundedCloud = "GROUNDED_CLOUD"

    public var sdkMode: RequestedSdkMode {
        switch self {
        case .onlyOnDevice:
            return .onlyOnDevice
        case .preferOnDevice:
            return .preferOnDevice
        case .preferInCloud:
            return .preferInCloud
        case .onlyInCloud, .groundedCloud:
            return .onlyInCloud
        }
    }

    public var prefersGroundedSearch: Bool {
        self == .groundedCloud
    }
}

/// Pure, side-effect-free route policy engine.
/// Strictly blocks or confines cloud modes whenever `DeviceOnlyState.effectiveDeviceOnly` is active
/// or unlocked Vault / secret evidence is in scope.
public enum RoutePolicyEngine {
    public static func resolve(
        requestedMode: RequestedSdkMode,
        isDeviceOnly: Bool,
        vaultUnlocked: Bool = false,
        hasVaultEvidence: Bool = false,
        remoteSnapshot: CloudRoutingSnapshot = .defaultSnapshot,
        onDeviceStatus: OnDeviceAiStatus = .localDeterministicFallback,
        targetModelOverride: String? = nil,
        classification: LocalPromptClassification? = nil,
        groundedSearchRequested: Bool = false,
        hasAttachedImage: Bool = false,
        allowApprovedRedactedCloudSend: Bool = false
    ) -> ResolvedInferenceRoute {
        resolveDetailed(
            requestedMode: requestedMode,
            isDeviceOnly: isDeviceOnly,
            vaultUnlocked: vaultUnlocked,
            hasVaultEvidence: hasVaultEvidence,
            remoteSnapshot: remoteSnapshot,
            onDeviceStatus: onDeviceStatus,
            targetModelOverride: targetModelOverride,
            classification: classification,
            groundedSearchRequested: groundedSearchRequested,
            hasAttachedImage: hasAttachedImage,
            allowApprovedRedactedCloudSend: allowApprovedRedactedCloudSend
        ).route
    }

    public static func resolve(
        composerMode: ComposerInferenceMode,
        isDeviceOnly: Bool,
        vaultUnlocked: Bool = false,
        hasVaultEvidence: Bool = false,
        remoteSnapshot: CloudRoutingSnapshot = .defaultSnapshot,
        onDeviceStatus: OnDeviceAiStatus = .localDeterministicFallback,
        targetModelOverride: String? = nil,
        classification: LocalPromptClassification? = nil,
        hasAttachedImage: Bool = false,
        allowApprovedRedactedCloudSend: Bool = false
    ) -> ResolvedInferenceRoute {
        resolve(
            requestedMode: composerMode.sdkMode,
            isDeviceOnly: isDeviceOnly,
            vaultUnlocked: vaultUnlocked,
            hasVaultEvidence: hasVaultEvidence,
            remoteSnapshot: remoteSnapshot,
            onDeviceStatus: onDeviceStatus,
            targetModelOverride: targetModelOverride,
            classification: classification,
            groundedSearchRequested: composerMode.prefersGroundedSearch,
            hasAttachedImage: hasAttachedImage,
            allowApprovedRedactedCloudSend: allowApprovedRedactedCloudSend
        )
    }

    public static func resolveDetailed(
        requestedMode: RequestedSdkMode,
        isDeviceOnly: Bool,
        vaultUnlocked: Bool = false,
        hasVaultEvidence: Bool = false,
        remoteSnapshot: CloudRoutingSnapshot = .defaultSnapshot,
        onDeviceStatus: OnDeviceAiStatus = .localDeterministicFallback,
        targetModelOverride: String? = nil,
        classification: LocalPromptClassification? = nil,
        groundedSearchRequested: Bool = false,
        hasAttachedImage: Bool = false,
        allowApprovedRedactedCloudSend: Bool = false
    ) -> RouteResolutionDetail {
        let effectiveDeviceOnly = isDeviceOnly || remoteSnapshot.emergencyLocalOnly
        let hasSecretSensitivity = classification?.sensitivity == .secretRestricted
        let vaultRestricted = vaultUnlocked || hasVaultEvidence || classification?.intent == .vaultSynthesis
        let bypassVaultForApprovedRedacted = allowApprovedRedactedCloudSend
            && !effectiveDeviceOnly
            && remoteSnapshot.cloudEnabled

        // 1. Explicit on-device mode always executes locally (Apple Intelligence or deterministic local synthesis).
        if requestedMode == .onlyOnDevice && !groundedSearchRequested {
            let fallback = onDeviceStatus == .available ? nil : "on_device_deterministic_synthesis"
            return RouteResolutionDetail(route: .onDeviceLocal, fallbackReason: fallback)
        }

        // 2. Enforce Device-Only Shield, Remote Emergency Kill-Switch, Vault Isolation, and Secret Restriction,
        //    except when the user explicitly confirmed a locally redacted cloud payload (zero Vault records attached)
        //    while Device-Only is inactive and Cloud AI is enabled.
        if effectiveDeviceOnly || (!bypassVaultForApprovedRedacted && (vaultRestricted || hasSecretSensitivity)) {
            let blockReason: String
            if remoteSnapshot.emergencyLocalOnly {
                blockReason = "Emergency Local-Only kill-switch is active; cloud inference is disabled."
            } else if isDeviceOnly {
                blockReason = "Cloud inference is blocked while Device-Only Shield is active."
            } else if vaultRestricted {
                blockReason = "Cloud inference is blocked while Vault is unlocked or Vault records are referenced."
            } else {
                blockReason = "Prompts referencing secrets or credentials cannot be sent to cloud models."
            }

            if groundedSearchRequested || requestedMode == .onlyInCloud {
                return RouteResolutionDetail(
                    route: .blocked(code: .policyDenied, reason: blockReason),
                    fallbackReason: nil
                )
            }

            // preferOnDevice / preferInCloud restrict safely to .onDeviceLocal with zero network egress.
            let fallbackReason: String?
            if requestedMode == .preferInCloud {
                fallbackReason = remoteSnapshot.emergencyLocalOnly
                    ? "emergency_local_only_enforced"
                    : (isDeviceOnly ? "device_only_shield_active" : "vault_scope_isolated_locally")
            } else {
                fallbackReason = onDeviceStatus == .available ? nil : "on_device_deterministic_synthesis"
            }
            return RouteResolutionDetail(route: .onDeviceLocal, fallbackReason: fallbackReason)
        }

        // 3. Online posture: check Remote Config `cloudEnabled`.
        if !remoteSnapshot.cloudEnabled {
            if groundedSearchRequested || requestedMode == .onlyInCloud {
                return RouteResolutionDetail(
                    route: .blocked(
                        code: .capabilityUnavailable,
                        reason: "Cloud AI is currently disabled by remote configuration."
                    )
                )
            }
            return RouteResolutionDetail(
                route: .onDeviceLocal,
                fallbackReason: "cloud_disabled_remote_config"
            )
        }

        // 4. Select validated allowlisted Gemini 3/4 model.
        let resolvedModel = selectCloudModel(
            remoteSnapshot: remoteSnapshot,
            targetModelOverride: targetModelOverride,
            classification: classification
        )

        let wantsGroundedWeb = groundedSearchRequested || (classification?.needsGroundedWebSearch == true)

        switch requestedMode {
        case .onlyOnDevice:
            // Reachable only when groundedSearchRequested == true
            return RouteResolutionDetail(
                route: .blocked(
                    code: .policyDenied,
                    reason: "Grounded web search cannot run in ONLY_ON_DEVICE mode."
                )
            )

        case .preferOnDevice:
            if groundedSearchRequested {
                guard remoteSnapshot.searchEnabled else {
                    return RouteResolutionDetail(
                        route: .blocked(
                            code: .capabilityUnavailable,
                            reason: "Grounded Google Search is disabled by remote configuration."
                        )
                    )
                }
                return RouteResolutionDetail(route: .groundedGoogleSearch(modelName: resolvedModel))
            }
            if bypassVaultForApprovedRedacted {
                return RouteResolutionDetail(
                    route: .firebaseCloud(modelName: resolvedModel),
                    fallbackReason: vaultRestricted ? "approved_redacted_cloud_send" : nil
                )
            }
            if hasAttachedImage && remoteSnapshot.cloudEnabled {
                return RouteResolutionDetail(
                    route: .firebaseCloud(modelName: resolvedModel),
                    fallbackReason: "multimodal_image_cloud_route"
                )
            }
            if wantsGroundedWeb && remoteSnapshot.searchEnabled {
                return RouteResolutionDetail(
                    route: .groundedGoogleSearch(modelName: resolvedModel),
                    fallbackReason: "live_web_grounding_selected"
                )
            }
            if onDeviceStatus == .available {
                return RouteResolutionDetail(route: .onDeviceLocal)
            }
            return RouteResolutionDetail(
                route: .firebaseCloud(modelName: resolvedModel),
                fallbackReason: "on_device_model_unavailable_cloud_fallback"
            )

        case .preferInCloud:
            if groundedSearchRequested {
                guard remoteSnapshot.searchEnabled else {
                    return RouteResolutionDetail(
                        route: .blocked(
                            code: .capabilityUnavailable,
                            reason: "Grounded Google Search is disabled by remote configuration."
                        )
                    )
                }
                return RouteResolutionDetail(route: .groundedGoogleSearch(modelName: resolvedModel))
            }
            if !bypassVaultForApprovedRedacted && wantsGroundedWeb && remoteSnapshot.searchEnabled {
                return RouteResolutionDetail(route: .groundedGoogleSearch(modelName: resolvedModel))
            }
            return RouteResolutionDetail(
                route: .firebaseCloud(modelName: resolvedModel),
                fallbackReason: (bypassVaultForApprovedRedacted && vaultRestricted) ? "approved_redacted_cloud_send" : nil
            )

        case .onlyInCloud:
            if groundedSearchRequested {
                guard remoteSnapshot.searchEnabled else {
                    return RouteResolutionDetail(
                        route: .blocked(
                            code: .capabilityUnavailable,
                            reason: "Grounded Google Search is disabled by remote configuration."
                        )
                    )
                }
                return RouteResolutionDetail(route: .groundedGoogleSearch(modelName: resolvedModel))
            }
            if !bypassVaultForApprovedRedacted && wantsGroundedWeb && remoteSnapshot.searchEnabled {
                return RouteResolutionDetail(route: .groundedGoogleSearch(modelName: resolvedModel))
            }
            return RouteResolutionDetail(
                route: .firebaseCloud(modelName: resolvedModel),
                fallbackReason: (bypassVaultForApprovedRedacted && vaultRestricted) ? "approved_redacted_cloud_send" : nil
            )
        }
    }

    public static func selectCloudModel(
        remoteSnapshot: CloudRoutingSnapshot,
        targetModelOverride: String?,
        classification: LocalPromptClassification? = nil
    ) -> String {
        if let override = targetModelOverride?.trimmingCharacters(in: .whitespacesAndNewlines),
           !override.isEmpty {
            return CloudModelAllowlist.resolve(override, fallback: remoteSnapshot.fallbackCloudModel)
        }
        return CloudModelAllowlist.resolve(
            remoteSnapshot.defaultCloudModel,
            fallback: remoteSnapshot.fallbackCloudModel
        )
    }
}
