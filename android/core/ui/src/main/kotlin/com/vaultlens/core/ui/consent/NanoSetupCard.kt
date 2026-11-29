package com.vaultlens.core.ui.consent

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors
import com.vaultlens.core.ui.theme.VaultIcons
import java.util.Locale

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
    val isDeviceOnly: Boolean = false,
)

private fun formatMegabytes(bytes: Long): String =
    String.format(Locale.US, "%.1f", bytes.coerceAtLeast(0L) / 1_000_000.0)

/**
 * Honest hardware readiness and model-download status card for Gemini Nano / AICore.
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
        shape = MaterialTheme.shapes.medium,
        border = BorderStroke(1.dp, trust.outlineSubtle),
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
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        imageVector = VaultIcons.Sparkle,
                        contentDescription = null,
                        tint = accent,
                        modifier = Modifier.size(18.dp),
                    )
                    Text(
                        text = "On-Device Gemini Nano",
                        style = MaterialTheme.typography.titleMedium,
                        color = trust.primaryInk,
                    )
                }
                Text(state.status.name, style = MaterialTheme.typography.labelMedium, color = accent)
            }

            if (state.detailMessage.isNotBlank()) {
                Text(state.detailMessage, style = MaterialTheme.typography.bodyMedium, color = trust.mutedMetadata)
            }

            when (state.status) {
                NanoUiStatus.DOWNLOADABLE -> {
                    if (state.isDeviceOnly) {
                        Surface(
                            shape = MaterialTheme.shapes.small,
                            color = trust.deviceOnlyContainer,
                            border = BorderStroke(1.dp, trust.deviceOnlyBorder),
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("nano_device_only_guidance"),
                        ) {
                            Row(
                                modifier = Modifier.padding(10.dp),
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(
                                    imageVector = VaultIcons.Shield,
                                    contentDescription = null,
                                    tint = trust.deviceOnlyAmber,
                                    modifier = Modifier.size(18.dp),
                                )
                                Text(
                                    text = "Turn off Device Only briefly to download the offline model",
                                    style = MaterialTheme.typography.bodyMedium,
                                    color = trust.deviceOnlyAmber,
                                )
                            }
                        }
                    }
                    Button(
                        onClick = onDownload,
                        enabled = !state.isDeviceOnly,
                        modifier = Modifier
                            .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                            .testTag("nano_download_btn"),
                    ) {
                        Text("Download Offline Model")
                    }
                }
                NanoUiStatus.DOWNLOADING -> {
                    if (state.totalBytes <= 0L) {
                        LinearProgressIndicator(
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("nano_indeterminate_progress"),
                        )
                        Text(
                            text = if (state.downloadedBytes > 0L) {
                                "Downloading offline model (${formatMegabytes(state.downloadedBytes)} MB received)..."
                            } else {
                                "Preparing offline model download..."
                            },
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.mutedMetadata,
                            modifier = Modifier.testTag("nano_progress_text"),
                        )
                    } else {
                        val progress = (state.downloadedBytes.toFloat() / state.totalBytes.toFloat()).coerceIn(0f, 1f)
                        val percent = (progress * 100).toInt()
                        LinearProgressIndicator(
                            progress = { progress },
                            modifier = Modifier
                                .fillMaxWidth()
                                .testTag("nano_determinate_progress"),
                        )
                        Text(
                            text = "$percent% · ${formatMegabytes(state.downloadedBytes)} / ${formatMegabytes(state.totalBytes)} MB",
                            style = MaterialTheme.typography.labelMedium,
                            color = trust.mutedMetadata,
                            modifier = Modifier.testTag("nano_progress_text"),
                        )
                    }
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
