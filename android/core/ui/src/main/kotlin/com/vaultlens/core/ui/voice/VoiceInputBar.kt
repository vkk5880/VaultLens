package com.vaultlens.core.ui.voice

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.sizeIn
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.vaultlens.core.ui.theme.LocalTrustColors

/**
 * Offline speech dictation bar; disabled by default until A08.01 device verification enables `speechGateEnabled`.
 */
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
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Button(
                onClick = if (isListening) onStopDictation else onStartDictation,
                enabled = enabled,
                modifier = Modifier
                    .sizeIn(minWidth = 48.dp, minHeight = 48.dp)
                    .testTag("voice_mic_btn"),
            ) {
                Text(if (isListening) "Stop Mic" else "Offline Dictation")
            }

            Text(
                text = when {
                    !enabled -> disabledReason ?: "Offline dictation disabled on this build"
                    isListening -> "Listening offline..."
                    else -> "Ready (On-device only)"
                },
                style = MaterialTheme.typography.labelMedium,
                color = if (enabled) trust.onDeviceTeal else trust.mutedMetadata,
                modifier = Modifier
                    .weight(1f)
                    .padding(start = 10.dp)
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
