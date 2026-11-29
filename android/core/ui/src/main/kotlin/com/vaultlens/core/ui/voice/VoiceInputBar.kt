package com.vaultlens.core.ui.voice

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors

/**
 * Offline speech dictation bar; disabled until device speech verification enables `speechGateEnabled`.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun VoiceInputBar(
    speechGateEnabled: Boolean,
    offlineSupported: Boolean,
    isListening: Boolean,
    partialTranscript: String,
    disabledReason: String?,
    onStartDictation: () -> Unit,
    onStopDictation: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val trust = LocalTrustColors.current
    val enabled = speechGateEnabled && offlineSupported

    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(8.dp)
            .testTag("voice_input_bar"),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        FlowRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Button(
                onClick = if (isListening) onStopDictation else onStartDictation,
                enabled = enabled,
                colors = ButtonDefaults.buttonColors(
                    containerColor = if (isListening) trust.blockedCrimson else trust.onDeviceTeal,
                    contentColor = trust.canvasBackground,
                ),
                modifier = Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .testTag("voice_mic_btn"),
            ) {
                Text(if (isListening) "Stop Mic" else "Voice Dictation")
            }

            Text(
                text = when {
                    !enabled -> disabledReason ?: "Voice dictation unavailable on this device"
                    isListening -> "Listening on-device..."
                    else -> "Ready (On-device)"
                },
                style = MaterialTheme.typography.labelMedium,
                color = when {
                    !enabled -> trust.mutedMetadata
                    isListening -> trust.blockedCrimson
                    else -> trust.onDeviceTeal
                },
                modifier = Modifier
                    .align(Alignment.CenterVertically)
                    .testTag("voice_disabled_reason"),
            )
        }

        if (partialTranscript.isNotBlank()) {
            Text(
                text = partialTranscript,
                style = MaterialTheme.typography.bodyMedium,
                color = trust.primaryInk,
            )
        }
    }
}
