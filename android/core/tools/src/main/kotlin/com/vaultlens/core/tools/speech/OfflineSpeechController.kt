package com.vaultlens.core.tools.speech

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.util.Locale
import java.util.concurrent.atomic.AtomicLong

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
    val isStrictOnDevice: Boolean = true,
)

interface RecognizerCapabilityPort {
    fun isOnDeviceRecognizerSupported(): Boolean
    fun hasRecordAudioPermission(): Boolean = true
    fun isUsingStrictOnDevice(): Boolean = true
    suspend fun startOfflineRecognition(
        onPartial: (String) -> Unit,
        onFinal: (String) -> Unit,
        onError: (String) -> Unit,
    )
    fun stop()
    fun cancel() = stop()
    fun destroy()
}

internal interface SpeechRecognizerHandle {
    fun setRecognitionListener(listener: RecognitionListener)
    fun startListening(intent: Intent)
    fun stopListening()
    fun cancel()
    fun destroy()
}

internal interface SpeechPlatformBridge {
    val sdkInt: Int
    fun isOnDeviceRecognitionAvailable(context: Context): Boolean
    fun isStandardRecognitionAvailable(context: Context): Boolean
    fun createOnDeviceRecognizer(context: Context): SpeechRecognizerHandle
    fun createStandardRecognizer(context: Context): SpeechRecognizerHandle
}

private class RealSpeechRecognizerHandle(
    private val delegate: SpeechRecognizer,
) : SpeechRecognizerHandle {
    override fun setRecognitionListener(listener: RecognitionListener) {
        delegate.setRecognitionListener(listener)
    }

    override fun startListening(intent: Intent) {
        delegate.startListening(intent)
    }

    override fun stopListening() {
        delegate.stopListening()
    }

    override fun cancel() {
        delegate.cancel()
    }

    override fun destroy() {
        delegate.destroy()
    }
}

internal object RealSpeechPlatformBridge : SpeechPlatformBridge {
    override val sdkInt: Int
        get() = Build.VERSION.SDK_INT

    override fun isOnDeviceRecognitionAvailable(context: Context): Boolean =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
            runCatching { SpeechRecognizer.isOnDeviceRecognitionAvailable(context) }.getOrDefault(false)

    override fun isStandardRecognitionAvailable(context: Context): Boolean =
        runCatching { SpeechRecognizer.isRecognitionAvailable(context) }.getOrDefault(false)

    override fun createOnDeviceRecognizer(context: Context): SpeechRecognizerHandle {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return RealSpeechRecognizerHandle(SpeechRecognizer.createOnDeviceSpeechRecognizer(context))
        }
        error("On-device SpeechRecognizer requires Android 12 (API 31) or higher.")
    }

    override fun createStandardRecognizer(context: Context): SpeechRecognizerHandle =
        RealSpeechRecognizerHandle(SpeechRecognizer.createSpeechRecognizer(context))
}

/**
 * Production Android [RecognizerCapabilityPort] enforcing `Dispatchers.Main.immediate` for all
 * [SpeechRecognizer] lifecycle calls (`create*`, `startListening`, `stopListening`, `cancel`, `destroy`).
 *
 * - Prefers strict Android 12+ (`API 31+`) on-device recognition via
 *   [SpeechRecognizer.createOnDeviceSpeechRecognizer] whenever available.
 * - When [allowStandardRecognizerWhenPermitted] is `false` (strict offline default) and on-device
 *   recognition is unavailable (e.g., API 26–30 or missing AICore speech pack), reports a clear,
 *   user-friendly offline unavailability message without falling back to cloud speech.
 * - When [allowStandardRecognizerWhenPermitted] is `true`, uses [SpeechRecognizer.createSpeechRecognizer]
 *   configured with [RecognizerIntent.EXTRA_PREFER_OFFLINE] = `true` and
 *   [RecognizerIntent.EXTRA_PARTIAL_RESULTS] = `true`.
 */
class AndroidSpeechRecognizerPort internal constructor(
    appContext: Context,
    private val allowStandardRecognizerWhenPermitted: Boolean,
    private val languageTag: String?,
    private val mainDispatcher: CoroutineDispatcher,
    private val platformBridge: SpeechPlatformBridge,
    private val strictOfflineOnlyProvider: () -> Boolean = { false },
) : RecognizerCapabilityPort {

    constructor(
        appContext: Context,
        allowStandardRecognizerWhenPermitted: Boolean = false,
        languageTag: String? = null,
        mainDispatcher: CoroutineDispatcher = Dispatchers.Main.immediate,
        strictOfflineOnlyProvider: () -> Boolean = { false },
    ) : this(
        appContext = appContext,
        allowStandardRecognizerWhenPermitted = allowStandardRecognizerWhenPermitted,
        languageTag = languageTag,
        mainDispatcher = mainDispatcher,
        platformBridge = RealSpeechPlatformBridge,
        strictOfflineOnlyProvider = strictOfflineOnlyProvider,
    )

    private val appContext: Context = appContext.applicationContext ?: appContext
    private val mainScope = CoroutineScope(SupervisorJob() + mainDispatcher)

    private val lifecycleLock = Any()
    private var activeRecognizer: SpeechRecognizerHandle? = null
    @Volatile
    private var sessionId: Long = 0L
    @Volatile
    private var sessionActive: Boolean = false
    @Volatile
    private var stopRequested: Boolean = false
    @Volatile
    private var stopOrDestroyGeneration: Long = 0L
    @Volatile
    private var destroyed: Boolean = false
    @Volatile
    private var currentSessionStrictOnDevice: Boolean = true
    @Volatile
    private var hasSessionMode: Boolean = false

    private fun canUseStandardFallback(): Boolean =
        allowStandardRecognizerWhenPermitted && !strictOfflineOnlyProvider()

    override fun hasRecordAudioPermission(): Boolean =
        ContextCompat.checkSelfPermission(
            appContext,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED

    override fun isOnDeviceRecognizerSupported(): Boolean {
        if (platformBridge.isOnDeviceRecognitionAvailable(appContext)) {
            return true
        }
        if (canUseStandardFallback()) {
            return platformBridge.isStandardRecognitionAvailable(appContext)
        }
        return false
    }

    override fun isUsingStrictOnDevice(): Boolean = synchronized(lifecycleLock) {
        if (hasSessionMode) {
            currentSessionStrictOnDevice
        } else {
            platformBridge.isOnDeviceRecognitionAvailable(appContext) || !canUseStandardFallback()
        }
    }

    internal fun unsupportedOfflineMessage(): String {
        val strictOnly = !canUseStandardFallback()
        return when {
            strictOnly && platformBridge.sdkInt < Build.VERSION_CODES.S ->
                "On-device voice dictation requires Android 12 or newer when strict offline mode is active."
            strictOnly ->
                "On-device speech recognition is not available on this phone. Download an offline voice pack in Android Settings."
            else ->
                "Voice dictation is unavailable on this device. Enable a speech recognition service in Android Settings."
        }
    }

    override suspend fun startOfflineRecognition(
        onPartial: (String) -> Unit,
        onFinal: (String) -> Unit,
        onError: (String) -> Unit,
    ) {
        val startGeneration = synchronized(lifecycleLock) {
            if (destroyed) return
            stopOrDestroyGeneration
        }

        withContext(mainDispatcher) {
            val cancelledBeforeCreate = synchronized(lifecycleLock) {
                destroyed || stopOrDestroyGeneration != startGeneration
            }
            if (cancelledBeforeCreate) {
                return@withContext
            }

            val currentSession = synchronized(lifecycleLock) {
                val next = ++sessionId
                sessionActive = false
                stopRequested = false
                hasSessionMode = false
                next
            }
            tearDownRecognizerOnMain()

            val useStrictOnDevice = platformBridge.isOnDeviceRecognitionAvailable(appContext)
            val useOfflinePreferredStandard = !useStrictOnDevice &&
                canUseStandardFallback() &&
                platformBridge.isStandardRecognitionAvailable(appContext)

            if (!useStrictOnDevice && !useOfflinePreferredStandard) {
                val cancelledBeforeError = synchronized(lifecycleLock) {
                    destroyed || stopOrDestroyGeneration != startGeneration || sessionId != currentSession
                }
                if (!cancelledBeforeError) {
                    onError(unsupportedOfflineMessage())
                }
                return@withContext
            }

            val canActivateSession = synchronized(lifecycleLock) {
                if (destroyed || stopOrDestroyGeneration != startGeneration || sessionId != currentSession) {
                    false
                } else {
                    sessionActive = true
                    currentSessionStrictOnDevice = useStrictOnDevice
                    hasSessionMode = true
                    true
                }
            }
            if (!canActivateSession) {
                return@withContext
            }
            var lastPartialTranscript = ""

            val recognizer = try {
                if (useStrictOnDevice) {
                    platformBridge.createOnDeviceRecognizer(appContext)
                } else {
                    platformBridge.createStandardRecognizer(appContext)
                }
            } catch (_: SecurityException) {
                synchronized(lifecycleLock) { sessionActive = false }
                try {
                    onError(mapSpeechErrorCode(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS))
                } finally {
                    synchronized(lifecycleLock) {
                        if (sessionId == currentSession) hasSessionMode = false
                    }
                }
                return@withContext
            } catch (_: Throwable) {
                synchronized(lifecycleLock) { sessionActive = false }
                try {
                    onError("Unable to start voice dictation on this device.")
                } finally {
                    synchronized(lifecycleLock) {
                        if (sessionId == currentSession) hasSessionMode = false
                    }
                }
                return@withContext
            }

            activeRecognizer = recognizer
            recognizer.setRecognitionListener(
                object : RecognitionListener {
                    override fun onReadyForSpeech(params: Bundle?) = Unit
                    override fun onBeginningOfSpeech() = Unit
                    override fun onRmsChanged(rmsdB: Float) = Unit
                    override fun onBufferReceived(buffer: ByteArray?) = Unit
                    override fun onEndOfSpeech() = Unit
                    override fun onEvent(eventType: Int, params: Bundle?) = Unit

                    override fun onPartialResults(partialResults: Bundle?) {
                        if (!isCurrentSession(currentSession)) return
                        val partial = extractBestTranscript(partialResults)
                        if (partial.isNotEmpty()) {
                            lastPartialTranscript = partial
                            onPartial(partial)
                        }
                    }

                    override fun onResults(results: Bundle?) {
                        if (!isCurrentSession(currentSession)) return
                        synchronized(lifecycleLock) { sessionActive = false }
                        val finalCandidate = extractBestTranscript(results).ifEmpty { lastPartialTranscript }
                        tearDownRecognizerOnMain()
                        try {
                            if (finalCandidate.isNotEmpty()) {
                                onFinal(finalCandidate)
                            } else {
                                onError(mapSpeechErrorCode(SpeechRecognizer.ERROR_NO_MATCH))
                            }
                        } finally {
                            synchronized(lifecycleLock) {
                                if (sessionId == currentSession) hasSessionMode = false
                            }
                        }
                    }

                    override fun onError(error: Int) {
                        if (!isCurrentSession(currentSession)) return
                        val wasStopRequested = synchronized(lifecycleLock) {
                            val requested = stopRequested
                            sessionActive = false
                            requested
                        }
                        tearDownRecognizerOnMain()

                        try {
                            // Preserve dictated speech if Android times out or reports no-match after emitting partials
                            if ((error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT || error == SpeechRecognizer.ERROR_NO_MATCH) &&
                                lastPartialTranscript.isNotEmpty()
                            ) {
                                onFinal(lastPartialTranscript)
                                return
                            }

                            // Preserve dictated speech if ERROR_CLIENT fires after explicit stopListening();
                            // otherwise report stop cleanly so controller does not stay stuck in LISTENING.
                            if (wasStopRequested && error == SpeechRecognizer.ERROR_CLIENT) {
                                if (lastPartialTranscript.isNotEmpty()) {
                                    onFinal(lastPartialTranscript)
                                } else {
                                    onError(mapSpeechErrorCode(error))
                                }
                                return
                            }

                            onError(mapSpeechErrorCode(error))
                        } finally {
                            synchronized(lifecycleLock) {
                                if (sessionId == currentSession) hasSessionMode = false
                            }
                        }
                    }
                }
            )

            val (cancelledBeforeListen, wasStopOnlyBeforeListen) = synchronized(lifecycleLock) {
                val cancelled = destroyed || stopOrDestroyGeneration != startGeneration || stopRequested || sessionId != currentSession
                val stopOnly = !destroyed && sessionId == currentSession && stopRequested
                cancelled to stopOnly
            }
            if (cancelledBeforeListen) {
                synchronized(lifecycleLock) { sessionActive = false }
                tearDownRecognizerOnMain()
                try {
                    if (wasStopOnlyBeforeListen) {
                        onError(mapSpeechErrorCode(SpeechRecognizer.ERROR_CLIENT))
                    }
                } finally {
                    synchronized(lifecycleLock) {
                        if (sessionId == currentSession) hasSessionMode = false
                    }
                }
                return@withContext
            }

            val intent = buildRecognizerIntent()
            try {
                recognizer.startListening(intent)
            } catch (_: SecurityException) {
                synchronized(lifecycleLock) { sessionActive = false }
                tearDownRecognizerOnMain()
                try {
                    onError(mapSpeechErrorCode(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS))
                } finally {
                    synchronized(lifecycleLock) {
                        if (sessionId == currentSession) hasSessionMode = false
                    }
                }
            } catch (_: Throwable) {
                synchronized(lifecycleLock) { sessionActive = false }
                tearDownRecognizerOnMain()
                try {
                    onError("Voice dictation could not start. Check microphone access and try again.")
                } finally {
                    synchronized(lifecycleLock) {
                        if (sessionId == currentSession) hasSessionMode = false
                    }
                }
            }
        }
    }

    override fun stop() {
        synchronized(lifecycleLock) {
            stopRequested = true
            stopOrDestroyGeneration++
        }
        mainScope.launch {
            if (sessionActive) {
                runCatching { activeRecognizer?.stopListening() }
            }
        }
    }

    override fun cancel() {
        synchronized(lifecycleLock) {
            stopRequested = false
            stopOrDestroyGeneration++
            sessionId++
            sessionActive = false
            hasSessionMode = false
        }
        mainScope.launch {
            tearDownRecognizerOnMain()
        }
    }

    override fun destroy() {
        synchronized(lifecycleLock) {
            destroyed = true
            stopRequested = false
            stopOrDestroyGeneration++
            sessionId++
            sessionActive = false
            hasSessionMode = false
        }
        mainScope.launch {
            tearDownRecognizerOnMain()
        }
    }

    private fun isCurrentSession(expectedSessionId: Long): Boolean =
        sessionActive && sessionId == expectedSessionId

    private fun tearDownRecognizerOnMain() {
        val recognizer = activeRecognizer ?: return
        activeRecognizer = null
        runCatching { recognizer.cancel() }
        runCatching { recognizer.destroy() }
    }

    internal fun buildRecognizerIntent(): Intent =
        Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
            val resolvedLocale = languageTag?.trim()?.takeIf { it.isNotEmpty() }
                ?: Locale.getDefault().toLanguageTag().takeIf { it.isNotBlank() }
            if (resolvedLocale != null) {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE, resolvedLocale)
            }
            if (appContext.packageName.isNotBlank()) {
                putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, appContext.packageName)
            }
        }

    companion object {
        internal fun extractBestTranscript(bundle: Bundle?): String {
            val matches = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) ?: return ""
            return matches.firstOrNull { it != null && it.isNotBlank() }?.trim().orEmpty()
        }

        internal fun mapSpeechErrorCode(errorCode: Int): String = when (errorCode) {
            SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS ->
                "Microphone permission required. Allow microphone access to dictate."
            SpeechRecognizer.ERROR_NO_MATCH,
            SpeechRecognizer.ERROR_SPEECH_TIMEOUT ->
                "No speech heard. Tap the microphone and try speaking again."
            SpeechRecognizer.ERROR_AUDIO ->
                "Microphone audio could not be recorded. Make sure no other app is using the microphone."
            SpeechRecognizer.ERROR_RECOGNIZER_BUSY ->
                "Voice dictation is busy. Wait a moment and try again."
            SpeechRecognizer.ERROR_NETWORK,
            SpeechRecognizer.ERROR_NETWORK_TIMEOUT ->
                "Offline voice pack required. Download an offline speech language pack in Android Settings."
            SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED ->
                "Selected dictation language is not supported for offline speech recognition."
            SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ->
                "Offline voice pack for your language is unavailable or still downloading."
            SpeechRecognizer.ERROR_SERVER,
            SpeechRecognizer.ERROR_SERVER_DISCONNECTED ->
                "Speech recognition service disconnected. Please try again."
            SpeechRecognizer.ERROR_TOO_MANY_REQUESTS ->
                "Too many voice dictation requests. Wait a moment and try again."
            SpeechRecognizer.ERROR_CANNOT_CHECK_SUPPORT,
            SpeechRecognizer.ERROR_CANNOT_LISTEN_TO_DOWNLOAD_EVENTS ->
                "On-device speech recognition is not supported on this device."
            SpeechRecognizer.ERROR_CLIENT ->
                "Voice dictation stopped."
            else ->
                "Voice dictation could not complete. Please try again."
        }
    }
}

/**
 * Gate-enforced offline speech dictation controller.
 * Never activates or falls back to network speech unless `speechGateEnabled == true`
 * and an eligible offline recognizer is verified on device.
 */
class OfflineSpeechController(
    private val port: RecognizerCapabilityPort,
    private val speechGateEnabled: Boolean = false,
) {
    private val _state = MutableStateFlow(SpeechTranscriptResult())
    val state: StateFlow<SpeechTranscriptResult> = _state.asStateFlow()

    private val startMutex = Mutex()
    private val stateLock = Any()
    private val dictationSeq = AtomicLong(0L)
    @Volatile
    private var released: Boolean = false

    fun canActivate(): Boolean = speechGateEnabled && port.isOnDeviceRecognizerSupported()

    fun hasRecordAudioPermission(): Boolean = port.hasRecordAudioPermission()

    suspend fun startDictation(): StateFlow<SpeechTranscriptResult> = startMutex.withLock {
        val seq = synchronized(stateLock) {
            if (released) {
                dictationSeq.incrementAndGet()
                null
            } else if (!speechGateEnabled) {
                dictationSeq.incrementAndGet()
                _state.value = SpeechTranscriptResult(
                    status = SpeechStatus.DISABLED_BY_FLAG,
                    errorMessage = "Voice dictation is turned off in settings.",
                    isStrictOnDevice = port.isUsingStrictOnDevice(),
                )
                null
            } else if (!port.isOnDeviceRecognizerSupported()) {
                dictationSeq.incrementAndGet()
                val friendlyMessage = (port as? AndroidSpeechRecognizerPort)?.unsupportedOfflineMessage()
                    ?: "On-device speech recognition is unavailable on this phone; network dictation is blocked for privacy."
                _state.value = SpeechTranscriptResult(
                    status = SpeechStatus.UNSUPPORTED_OFFLINE,
                    errorMessage = friendlyMessage,
                    isStrictOnDevice = port.isUsingStrictOnDevice(),
                )
                null
            } else {
                val nextSeq = dictationSeq.incrementAndGet()
                _state.value = SpeechTranscriptResult(
                    status = SpeechStatus.LISTENING,
                    isStrictOnDevice = port.isUsingStrictOnDevice(),
                )
                nextSeq
            }
        } ?: return@withLock state

        port.startOfflineRecognition(
            onPartial = { partial ->
                synchronized(stateLock) {
                    if (dictationSeq.get() == seq && _state.value.status == SpeechStatus.LISTENING) {
                        _state.value = _state.value.copy(
                            text = partial,
                            status = SpeechStatus.LISTENING,
                            errorMessage = null,
                            isStrictOnDevice = port.isUsingStrictOnDevice(),
                        )
                    }
                }
            },
            onFinal = { finalText ->
                synchronized(stateLock) {
                    if (dictationSeq.get() == seq && _state.value.status == SpeechStatus.LISTENING) {
                        _state.value = SpeechTranscriptResult(
                            text = finalText,
                            status = SpeechStatus.TRANSCRIBED,
                            isStrictOnDevice = port.isUsingStrictOnDevice(),
                        )
                    }
                }
            },
            onError = { err ->
                synchronized(stateLock) {
                    if (dictationSeq.get() == seq && _state.value.status == SpeechStatus.LISTENING) {
                        _state.value = SpeechTranscriptResult(
                            text = _state.value.text,
                            status = SpeechStatus.ERROR,
                            errorMessage = err,
                            isStrictOnDevice = port.isUsingStrictOnDevice(),
                        )
                    }
                }
            },
        )
        val (superseded, wasReleased) = synchronized(stateLock) {
            val isSuperseded = dictationSeq.get() != seq
            if (!isSuperseded && !released && _state.value.status == SpeechStatus.LISTENING) {
                _state.value = _state.value.copy(isStrictOnDevice = port.isUsingStrictOnDevice())
            }
            isSuperseded to released
        }
        if (wasReleased) {
            port.destroy()
        } else if (superseded) {
            port.cancel()
        }
        return@withLock state
    }

    fun stopDictation() {
        synchronized(stateLock) {
            port.stop()
        }
    }

    fun cancelDictation() {
        synchronized(stateLock) {
            dictationSeq.incrementAndGet()
            if (_state.value.status == SpeechStatus.LISTENING) {
                _state.value = _state.value.copy(status = SpeechStatus.CANCELLED)
            }
            port.cancel()
        }
    }

    fun reset() {
        synchronized(stateLock) {
            if (_state.value.status != SpeechStatus.LISTENING) {
                dictationSeq.incrementAndGet()
                _state.value = SpeechTranscriptResult()
            }
        }
    }

    fun release() {
        synchronized(stateLock) {
            released = true
            dictationSeq.incrementAndGet()
            port.destroy()
            _state.value = SpeechTranscriptResult()
        }
    }

    companion object {
        fun createAndroid(
            appContext: Context,
            speechGateEnabled: Boolean = false,
            allowStandardRecognizerWhenPermitted: Boolean = false,
            languageTag: String? = null,
            strictOfflineOnlyProvider: () -> Boolean = { false },
        ): OfflineSpeechController = OfflineSpeechController(
            port = AndroidSpeechRecognizerPort(
                appContext = appContext,
                allowStandardRecognizerWhenPermitted = allowStandardRecognizerWhenPermitted,
                languageTag = languageTag,
                strictOfflineOnlyProvider = strictOfflineOnlyProvider,
            ),
            speechGateEnabled = speechGateEnabled,
        )
    }
}
