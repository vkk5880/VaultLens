package com.vaultlens.core.ui.inspector

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultlens.core.contracts.ObservedInferenceSource
import com.vaultlens.core.ui.theme.LocalTrustColors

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

/**
 * Redacted execution provenance inspector showing routing decisions without raw prompts or PII.
 */
@Composable
fun ExecutionInspectorSheet(
    traces: List<ExecutionTraceUi>,
    onDismiss: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current

    Card(
        modifier = modifier
            .fillMaxWidth()
            .padding(8.dp)
            .testTag("execution_inspector_sheet"),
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
                Text("Execution Inspector", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                TextButton(
                    onClick = onDismiss,
                    modifier = Modifier.sizeIn(minWidth = 48.dp, minHeight = 48.dp),
                ) { Text("Close") }
            }

            if (traces.isEmpty()) {
                Text("No recorded execution traces yet.", style = MaterialTheme.typography.bodyMedium, color = trust.mutedMetadata)
            } else {
                traces.forEach { trace ->
                    val badgeColor = when (trace.observedSource) {
                        ObservedInferenceSource.ON_DEVICE -> trust.onDeviceTeal
                        ObservedInferenceSource.IN_CLOUD -> trust.approvedCloudSky
                        ObservedInferenceSource.UNKNOWN -> trust.blockedCrimson
                    }
                    Card(
                        colors = CardDefaults.cardColors(containerColor = trust.responseSurface),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(
                            modifier = Modifier.padding(10.dp),
                            verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                                Text(trace.observedSource.name, style = MaterialTheme.typography.labelMedium, color = badgeColor)
                                Text("epoch ${trace.policyEpoch} · ${trace.status}", style = MaterialTheme.typography.labelMedium, color = trust.mutedMetadata)
                            }
                            Text(
                                text = "${trace.requestedMode} -> ${trace.effectiveSdkMode} (${trace.routeReason})",
                                style = MaterialTheme.typography.bodyMedium,
                                color = trust.primaryInk,
                            )
                            Text(
                                text = "redacted=${trace.redactionApplied} · tools=${trace.toolCallCount} · total=${trace.totalDurationMs ?: 0} ms",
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
