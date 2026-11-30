package com.vaultlens.core.ui.inspector

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.ui.artifact.displayLabel
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons

@Immutable
data class ExecutionTraceUi(
    val traceId: String,
    val policyEpoch: Long,
    val requestedMode: String,
    val effectiveSdkMode: String,
    val observedSource: ObservedInferenceSource,
    val routeReason: String,
    val redactionApplied: Boolean,
    val toolCallCount: Int,
    val firstTokenDurationMs: Long?,
    val totalDurationMs: Long?,
    val status: String,
)

private val UPPERCASE_ROUTE_TOKENS = setOf("fts", "fts5", "csv", "sdk", "ai", "url", "id", "ui")

private fun sanitizeTraceToken(raw: String, maxLen: Int = 64): String =
    raw.trim().replace('\n', ' ').replace('\r', ' ').take(maxLen)

fun formatRouteReasonLabel(rawReason: String): String {
    val clean = sanitizeTraceToken(rawReason, maxLen = 64)
    if (clean.isEmpty()) return "Unspecified Route"
    return when (clean.lowercase()) {
        "local-fts-deterministic", "local_fts_deterministic" -> "Local FTS5 + Exact CSV Math"
        "approved" -> "Approved Cloud"
        "user_approved_sanitized_prompt", "user-approved-sanitized-prompt" -> "Approved Sanitized Cloud"
        "local-ready", "local_ready" -> "Local Gemini Nano Ready"
        "offline_nano_ready", "offline-nano-ready" -> "Offline Gemini Nano Ready"
        "local-unavailable", "local_unavailable" -> "Local Model Unavailable"
        "cloud-locked-device-only", "cloud_locked_device_only" -> "Blocked by Device Only Shield"
        "independent-public-review", "independent_public_review" -> "Sanitize & Cloud Review"
        "private-input", "private_input" -> "Private Input Blocked"
        "cloud-unavailable", "cloud_unavailable" -> "Cloud Unavailable"
        "approval-required", "approval_required" -> "Cloud Approval Required"
        "cloud-suggestion", "cloud_suggestion" -> "Cloud Route Suggested"
        "route-unavailable", "route_unavailable" -> "Route Unavailable"
        "grounded-cloud-search", "grounded_cloud_search" -> "Grounded Cloud Search"
        "user-stopped", "user_stopped" -> "Stopped by User"
        "cancelled", "canceled" -> "Cancelled"
        "inference-timeout", "inference_timeout" -> "Inference Timed Out"
        "policy-denied", "policy_denied" -> "Blocked by Privacy Policy"
        "invalid-prompt", "invalid_prompt" -> "Invalid Prompt"
        "invalid-image", "invalid_image" -> "Invalid Image"
        else -> clean
            .split('-', '_', ' ')
            .filter { it.isNotBlank() }
            .joinToString(" ") { token ->
                val lower = token.lowercase()
                if (lower in UPPERCASE_ROUTE_TOKENS) {
                    lower.uppercase()
                } else {
                    lower.replaceFirstChar { it.uppercase() }
                }
            }
    }
}

fun formatTraceStatusLabel(rawStatus: String): String {
    val clean = sanitizeTraceToken(rawStatus, maxLen = 32)
    if (clean.isEmpty()) return "Unknown"
    return when (clean.uppercase()) {
        "COMPLETED" -> "Completed"
        "CANCELLED", "CANCELED" -> "Cancelled"
        "BLOCKED" -> "Blocked by Policy"
        "FAILED", "ERROR" -> "Failed"
        "STREAMING", "RUNNING", "IN_PROGRESS" -> "In Progress"
        else -> clean
            .split('-', '_', ' ')
            .filter { it.isNotBlank() }
            .joinToString(" ") { word ->
                word.lowercase().replaceFirstChar { it.uppercase() }
            }
    }
}

private fun formatModeLabel(rawMode: String): String {
    val clean = sanitizeTraceToken(rawMode, maxLen = 32)
    if (clean.isEmpty()) return "Unspecified"
    return when (clean.uppercase()) {
        "AUTO" -> "Auto"
        "PREFER_DEVICE" -> "Prefer On-Device"
        "ONLY_ON_DEVICE" -> "On-Device Only"
        "PREFER_ON_DEVICE" -> "Prefer On-Device"
        "SANITIZE_CLOUD", "SANITIZE_AND_CLOUD" -> "Sanitize & Cloud"
        "PREFER_CLOUD", "PREFER_IN_CLOUD" -> "Prefer Cloud"
        "CLOUD_ONLY", "ONLY_IN_CLOUD", "IN_CLOUD_ONLY" -> "Cloud Only"
        "NONE" -> "No SDK Dispatch"
        else -> clean
            .split('-', '_', ' ')
            .filter { it.isNotBlank() }
            .joinToString(" ") { word ->
                word.lowercase().replaceFirstChar { it.uppercase() }
            }
    }
}

/**
 * Redacted execution provenance inspector showing routing decisions, redaction posture,
 * local tool invocations, and first-token/total latency without storing raw prompts or PII.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ExecutionInspectorSheet(
    traces: List<ExecutionTraceUi>,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
    onClearTraces: (() -> Unit)? = null,
) {
    val trust = LocalTrustColors.current

    Card(
        modifier = modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(8.dp)
            .testTag("execution_inspector_sheet"),
        shape = MaterialTheme.shapes.medium,
        border = BorderStroke(1.dp, trust.outlineSubtle),
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    modifier = Modifier.weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = VaultIcons.Shield,
                        contentDescription = null,
                        tint = trust.onDeviceTeal,
                        modifier = Modifier.size(20.dp),
                    )
                    Column {
                        Text(
                            text = "Execution Inspector",
                            style = MaterialTheme.typography.titleMedium,
                            color = trust.primaryInk,
                        )
                        Text(
                            text = "Zero raw prompts or PII stored · Verified route provenance",
                            style = MaterialTheme.typography.labelSmall,
                            color = trust.mutedMetadata,
                        )
                    }
                }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (onClearTraces != null && traces.isNotEmpty()) {
                        OutlinedButton(
                            onClick = onClearTraces,
                            modifier = Modifier
                                .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                                .testTag("execution_inspector_clear_btn"),
                        ) { Text("Clear") }
                    }
                    TextButton(
                        onClick = onDismiss,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("execution_inspector_close_btn"),
                    ) {
                        Icon(
                            imageVector = VaultIcons.Close,
                            contentDescription = null,
                            modifier = Modifier.size(16.dp),
                        )
                        Text("Close", modifier = Modifier.padding(start = 4.dp))
                    }
                }
            }

            if (traces.isEmpty()) {
                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = trust.surfaceContainerLow,
                    border = BorderStroke(1.dp, trust.outlineSubtle),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        text = "No recorded execution traces yet. Ask a local or hybrid question to inspect routing provenance.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = trust.mutedMetadata,
                        modifier = Modifier.padding(14.dp),
                    )
                }
            } else {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f, fill = false)
                        .verticalScroll(rememberScrollState())
                        .testTag("execution_inspector_trace_list"),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    traces.forEach { trace ->
                        val badgeFg = when (trace.observedSource) {
                            ObservedInferenceSource.ON_DEVICE -> trust.onDeviceTeal
                            ObservedInferenceSource.IN_CLOUD -> trust.approvedCloudSky
                            ObservedInferenceSource.UNKNOWN -> trust.deviceOnlyAmber
                        }
                        val badgeBg = when (trace.observedSource) {
                            ObservedInferenceSource.ON_DEVICE -> trust.onDeviceContainer
                            ObservedInferenceSource.IN_CLOUD -> trust.approvedCloudContainer
                            ObservedInferenceSource.UNKNOWN -> trust.deviceOnlyContainer
                        }
                        val badgeBorder = when (trace.observedSource) {
                            ObservedInferenceSource.ON_DEVICE -> trust.onDeviceBorder
                            ObservedInferenceSource.IN_CLOUD -> trust.approvedCloudBorder
                            ObservedInferenceSource.UNKNOWN -> trust.deviceOnlyBorder
                        }

                        val safeRawStatus = sanitizeTraceToken(trace.status, maxLen = 32)
                        val normalizedStatus = safeRawStatus.uppercase()
                        val statusFg = when (normalizedStatus) {
                            "COMPLETED" -> trust.onDeviceTeal
                            "BLOCKED", "FAILED", "ERROR" -> trust.blockedCrimson
                            "CANCELLED", "CANCELED" -> trust.deviceOnlyAmber
                            else -> trust.mutedMetadata
                        }
                        val statusBg = when (normalizedStatus) {
                            "COMPLETED" -> trust.onDeviceContainer
                            "BLOCKED", "FAILED", "ERROR" -> trust.blockedContainer
                            "CANCELLED", "CANCELED" -> trust.deviceOnlyContainer
                            else -> trust.surfaceContainerLow
                        }
                        val statusBorder = when (normalizedStatus) {
                            "COMPLETED" -> trust.onDeviceBorder
                            "BLOCKED", "FAILED", "ERROR" -> trust.blockedBorder
                            "CANCELLED", "CANCELED" -> trust.deviceOnlyBorder
                            else -> trust.outlineSubtle
                        }

                        val friendlyStatus = formatTraceStatusLabel(safeRawStatus)
                        val statusDisplay = if (safeRawStatus.isNotEmpty() && !friendlyStatus.equals(safeRawStatus, ignoreCase = false)) {
                            "$friendlyStatus · $safeRawStatus"
                        } else {
                            friendlyStatus
                        }

                        val safeRawReason = sanitizeTraceToken(trace.routeReason, maxLen = 64)
                        val friendlyReason = formatRouteReasonLabel(safeRawReason)
                        val safeRequestedMode = sanitizeTraceToken(trace.requestedMode, maxLen = 32)
                        val safeEffectiveMode = sanitizeTraceToken(trace.effectiveSdkMode, maxLen = 32)
                        val friendlyRequestedMode = formatModeLabel(safeRequestedMode)
                        val friendlyEffectiveMode = formatModeLabel(safeEffectiveMode)

                        val privacyPostureLabel = if (trace.redactionApplied) {
                            "Sanitized payload"
                        } else {
                            "Direct / Local scope"
                        }
                        val toolsLabel = "${trace.toolCallCount} local tool${if (trace.toolCallCount == 1) "" else "s"}"
                        val timingLabel = if (trace.firstTokenDurationMs != null) {
                            "${trace.firstTokenDurationMs} ms first token · ${trace.totalDurationMs ?: 0} ms total"
                        } else {
                            "${trace.totalDurationMs ?: 0} ms total"
                        }

                        Card(
                            shape = MaterialTheme.shapes.small,
                            border = BorderStroke(1.dp, trust.outlineSubtle),
                            colors = CardDefaults.cardColors(containerColor = trust.responseSurface),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("execution_trace_card_${trace.traceId}"),
                        ) {
                            Column(
                                modifier = Modifier.padding(12.dp),
                                verticalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                FlowRow(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Surface(
                                        shape = MaterialTheme.shapes.extraSmall,
                                        color = badgeBg,
                                        border = BorderStroke(1.dp, badgeBorder),
                                    ) {
                                        Text(
                                            text = trace.observedSource.displayLabel(),
                                            style = MaterialTheme.typography.labelMedium,
                                            color = badgeFg,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                        )
                                    }
                                    Surface(
                                        shape = MaterialTheme.shapes.extraSmall,
                                        color = statusBg,
                                        border = BorderStroke(1.dp, statusBorder),
                                    ) {
                                        Text(
                                            text = statusDisplay,
                                            style = MaterialTheme.typography.labelSmall,
                                            color = statusFg,
                                            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                                        )
                                    }
                                }
                                Text(
                                    text = "$friendlyReason · $friendlyRequestedMode → $friendlyEffectiveMode",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = trust.primaryInk,
                                )
                                Text(
                                    text = "Policy epoch ${trace.policyEpoch} · $safeRequestedMode → $safeEffectiveMode ($safeRawReason)",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = trust.mutedMetadata,
                                )
                                FlowRow(
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalArrangement = Arrangement.spacedBy(4.dp),
                                ) {
                                    Text(
                                        text = "$privacyPostureLabel · $toolsLabel · $timingLabel",
                                        style = MaterialTheme.typography.labelMedium,
                                        color = trust.mutedMetadata,
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
