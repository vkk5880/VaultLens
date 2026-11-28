package com.vaultlens.core.tools.speech

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

enum class SpeechStatus {
    IDLE,
    DISABLED_BY_FLAG,
    UNSUPPORTED_OFFLINE,
    LISTENING,
    TRANSCRIBED,
    CANCELLED,
    ERROR,
}

data class SpeechTranscriptResult(
    val text: String = "",
    val status: SpeechStatus = SpeechStatus.IDLE,
    val errorMessage: String? = null,
)

interface RecognizerCapabilityPort {
    fun isOnDeviceRecognizerSupported(): Boolean
    suspend fun startOfflineRecognition(
        onPartial: (String) -> Unit,
        onFinal: (String) -> Unit,
        onError: (String) -> Unit,
    )
    fun stop()
    fun destroy()
}

/**
 * Gate-enforced offline speech dictation controller.
 * Never activates or falls back to network speech unless `speechGateEnabled == true`
 * and an on-device recognizer is verified on device.
 */
class OfflineSpeechController(
    private val port: RecognizerCapabilityPort,
    private val speechGateEnabled: Boolean = false,
) {
    private val _state = MutableStateFlow(SpeechTranscriptResult())
    val state: StateFlow<SpeechTranscriptResult> = _state.asStateFlow()

    fun canActivate(): Boolean = speechGateEnabled && port.isOnDeviceRecognizerSupported()

    suspend fun startDictation(): StateFlow<SpeechTranscriptResult> {
        if (!speechGateEnabled) {
            _state.value = SpeechTranscriptResult(
                status = SpeechStatus.DISABLED_BY_FLAG,
                errorMessage = "Offline speech dictation is disabled until device qualification passes.",
            )
            return state
        }
        if (!port.isOnDeviceRecognizerSupported()) {
            _state.value = SpeechTranscriptResult(
                status = SpeechStatus.UNSUPPORTED_OFFLINE,
                errorMessage = "No verified on-device speech recognizer available; refusing network fallback.",
            )
            return state
        }
        _state.value = SpeechTranscriptResult(status = SpeechStatus.LISTENING)
        port.startOfflineRecognition(
            onPartial = { partial ->
                _state.value = _state.value.copy(text = partial, status = SpeechStatus.LISTENING)
            },
            onFinal = { finalText ->
                _state.value = SpeechTranscriptResult(text = finalText, status = SpeechStatus.TRANSCRIBED)
            },
            onError = { err ->
                _state.value = SpeechTranscriptResult(status = SpeechStatus.ERROR, errorMessage = err)
            },
        )
        return state
    }

    fun stopDictation() {
        port.stop()
        if (_state.value.status == SpeechStatus.LISTENING) {
            _state.value = _state.value.copy(status = SpeechStatus.CANCELLED)
        }
    }

    fun release() {
        port.destroy()
    }
}
