package com.vaultlens.core.ui.consent

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors

enum class NanoUiStatus {
    UNSUPPORTED,
    FEATURE_MISSING,
    DOWNLOADABLE,
    DOWNLOADING,
    READY,
    BUSY_RETRYABLE,
}

@Immutable
data class NanoSetupUiState(
    val status: NanoUiStatus,
    val downloadedBytes: Long = 0L,
    val totalBytes: Long = 0L,
    val detailMessage: String = "",
)

/**
 * Calm hardware readiness and model-download status card for Gemini Nano / AICore.
 */
@Composable
fun NanoSetupCard(
    state: NanoSetupUiState,
    onDownload: () -> Unit,
    onRetry: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    val accent = when (state.status) {
        NanoUiStatus.READY -> trust.onDeviceTeal
        NanoUiStatus.DOWNLOADING, NanoUiStatus.DOWNLOADABLE -> trust.approvedCloudSky
        NanoUiStatus.BUSY_RETRYABLE -> trust.deviceOnlyAmber
        NanoUiStatus.UNSUPPORTED, NanoUiStatus.FEATURE_MISSING -> trust.mutedMetadata
    }

    Card(
        modifier = modifier
            .fillMaxWidth()
            .padding(8.dp)
            .testTag("nano_setup_card"),
        colors = CardDefaults.cardColors(containerColor = trust.surfaceContainer),
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("On-Device Gemini Nano", style = MaterialTheme.typography.titleMedium, color = trust.primaryInk)
                Text(state.status.name, style = MaterialTheme.typography.labelMedium, color = accent)
            }

            if (state.detailMessage.isNotBlank()) {
                Text(state.detailMessage, style = MaterialTheme.typography.bodyMedium, color = trust.mutedMetadata)
            }

            when (state.status) {
                NanoUiStatus.DOWNLOADABLE -> {
                    Button(
                        onClick = onDownload,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("nano_download_btn"),
                    ) {
                        Text("Download Offline Model")
                    }
                }
                NanoUiStatus.DOWNLOADING -> {
                    val progress = if (state.totalBytes > 0L) {
                        (state.downloadedBytes.toFloat() / state.totalBytes.toFloat()).coerceIn(0f, 1f)
                    } else {
                        0f
                    }
                    LinearProgressIndicator(
                        progress = { progress },
                        modifier = Modifier.fillMaxWidth(),
                    )
                    Text(
                        text = "${(progress * 100).toInt()}% downloaded",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                    )
                }
                NanoUiStatus.BUSY_RETRYABLE -> {
                    OutlinedButton(
                        onClick = onRetry,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("nano_retry_btn"),
                    ) {
                        Text("Retry Check")
                    }
                }
                NanoUiStatus.READY -> {
                    Text(
                        text = "Ready for offline Device-Only inference.",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.onDeviceTeal,
                    )
                }
                NanoUiStatus.UNSUPPORTED, NanoUiStatus.FEATURE_MISSING -> {
                    Text(
                        text = "Local AICore Nano unavailable here. Deterministic search and approved Cloud Hybrid remain available.",
                        style = MaterialTheme.typography.labelMedium,
                        color = trust.mutedMetadata,
                    )
                }
            }
        }
    }
}
