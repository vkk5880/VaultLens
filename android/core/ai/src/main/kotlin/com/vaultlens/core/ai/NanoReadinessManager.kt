@file:OptIn(PublicPreviewAPI::class)

package com.vaultlens.core.ai

import com.google.firebase.ai.ondevice.DownloadStatus
import com.google.firebase.ai.ondevice.FirebaseAIOnDevice
import com.google.firebase.ai.ondevice.OnDeviceModelStatus
import com.google.firebase.ai.type.PublicPreviewAPI
import com.vaultlens.core.contracts.SafeErrorCode
import com.vaultlens.core.policy.EffectRequest
import com.vaultlens.core.policy.NetworkAdmissionBroker
import com.vaultlens.core.policy.PolicyDeniedException
import com.vaultlens.core.policy.ScopedEffect
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

sealed class NanoReadinessState {
    data object Unsupported : NanoReadinessState()
    data object Downloadable : NanoReadinessState()
    data class Downloading(val bytesDownloaded: Long, val totalBytes: Long?) : NanoReadinessState()
    data object Ready : NanoReadinessState()
    data class Error(val code: SafeErrorCode) : NanoReadinessState()
}

enum class RawOnDeviceAvailability {
    UNAVAILABLE,
    DOWNLOADABLE,
    DOWNLOADING,
    AVAILABLE,
}

sealed class RawModelDownloadEvent {
    data class Started(val totalBytes: Long) : RawModelDownloadEvent()
    data class Progress(val bytesDownloaded: Long) : RawModelDownloadEvent()
    data object Completed : RawModelDownloadEvent()
    data object Failed : RawModelDownloadEvent()
}

interface OnDeviceStatusPort {
    suspend fun checkAvailability(): RawOnDeviceAvailability
    fun downloadModel(): Flow<RawModelDownloadEvent>
}

object FirebaseOnDeviceStatusPort : OnDeviceStatusPort {
    @Suppress("DEPRECATION")
    override suspend fun checkAvailability(): RawOnDeviceAvailability =
        when (FirebaseAIOnDevice.checkStatus()) {
            OnDeviceModelStatus.AVAILABLE -> RawOnDeviceAvailability.AVAILABLE
            OnDeviceModelStatus.DOWNLOADABLE -> RawOnDeviceAvailability.DOWNLOADABLE
            OnDeviceModelStatus.DOWNLOADING -> RawOnDeviceAvailability.DOWNLOADING
            else -> RawOnDeviceAvailability.UNAVAILABLE
        }

    @Suppress("DEPRECATION")
    override fun downloadModel(): Flow<RawModelDownloadEvent> =
        FirebaseAIOnDevice.download().map { event ->
            when (event) {
                is DownloadStatus.DownloadStarted -> RawModelDownloadEvent.Started(event.bytesToDownload)
                is DownloadStatus.DownloadInProgress -> RawModelDownloadEvent.Progress(event.totalBytesDownloaded)
                is DownloadStatus.DownloadCompleted -> RawModelDownloadEvent.Completed
                is DownloadStatus.DownloadFailed -> RawModelDownloadEvent.Failed
                else -> RawModelDownloadEvent.Failed
            }
        }
}

class NanoReadinessManager(
    private val broker: NetworkAdmissionBroker,
    private val statusPort: OnDeviceStatusPort = FirebaseOnDeviceStatusPort,
) {
    private val _state = MutableStateFlow<NanoReadinessState>(NanoReadinessState.Unsupported)
    val state: StateFlow<NanoReadinessState> = _state.asStateFlow()
    private val downloadMutex = Mutex()

    suspend fun refreshStatus(): NanoReadinessState {
        val previous = _state.value
        val next = runCatching { statusPort.checkAvailability() }.fold(
            onSuccess = { avail ->
                when (avail) {
                    RawOnDeviceAvailability.AVAILABLE -> NanoReadinessState.Ready
                    RawOnDeviceAvailability.DOWNLOADABLE -> NanoReadinessState.Downloadable
                    RawOnDeviceAvailability.DOWNLOADING -> {
                        previous as? NanoReadinessState.Downloading ?: NanoReadinessState.Downloading(0L, null)
                    }
                    RawOnDeviceAvailability.UNAVAILABLE -> NanoReadinessState.Unsupported
                }
            },
            onFailure = { err ->
                if (err is CancellationException) throw err
                NanoReadinessState.Error(SafeErrorCode.CAPABILITY_UNAVAILABLE)
            },
        )
        _state.value = next
        return next
    }

    /**
     * Explicit user-triggered AICore model download gated strictly by NetworkAdmissionBroker.
     * DeviceOnly must be OFF (`ONLINE_ALLOWED`); once Ready, inference runs offline without broker permits.
     */
    suspend fun prepareOnDeviceModel(grant: EffectRequest): NanoReadinessState = downloadMutex.withLock {
        val effect = ScopedEffect.UserTransfer(channel = "aicore-model-download", payloadBytes = 0)
        broker.executeEffect(grant, effect) {
            var totalBytes: Long? = null
            try {
                statusPort.downloadModel().collect { event ->
                    when (event) {
                        is RawModelDownloadEvent.Started -> {
                            totalBytes = event.totalBytes
                            _state.value = NanoReadinessState.Downloading(0L, totalBytes)
                        }
                        is RawModelDownloadEvent.Progress -> {
                            _state.value = NanoReadinessState.Downloading(event.bytesDownloaded, totalBytes)
                        }
                        is RawModelDownloadEvent.Completed -> {
                            _state.value = NanoReadinessState.Ready
                        }
                        is RawModelDownloadEvent.Failed -> {
                            _state.value = NanoReadinessState.Error(SafeErrorCode.CAPABILITY_UNAVAILABLE)
                        }
                    }
                }
            } catch (ce: CancellationException) {
                withContext(NonCancellable) {
                    if (_state.value is NanoReadinessState.Downloading) {
                        val availability = runCatching { statusPort.checkAvailability() }.getOrNull()
                        _state.value = when (availability) {
                            RawOnDeviceAvailability.AVAILABLE -> NanoReadinessState.Ready
                            RawOnDeviceAvailability.UNAVAILABLE -> NanoReadinessState.Unsupported
                            else -> NanoReadinessState.Downloadable
                        }
                    }
                }
                throw ce
            } catch (pde: PolicyDeniedException) {
                throw PolicyDeniedException(pde.message ?: "POLICY_DENIED")
            } catch (_: Exception) {
                _state.value = NanoReadinessState.Error(SafeErrorCode.CAPABILITY_UNAVAILABLE)
            }
            _state.value
        }
    }
}
