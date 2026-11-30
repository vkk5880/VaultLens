package com.vaultlens.core.tools.speech

import android.content.Context
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import java.util.Locale

data class LocalTtsState(
    val isReady: Boolean = false,
    val speakingId: String? = null,
    val errorMessage: String? = null,
)

/**
 * Zero-dependency on-device speech controller backed by Android [TextToSpeech].
 *
 * Lazily binds the platform TTS engine only when speech is requested and wraps all
 * engine interactions in `runCatching` so unit tests, headless emulators, or devices
 * without a TTS engine installed never crash.
 */
class LocalTtsController(appContext: Context) {

    private val context: Context = appContext.applicationContext ?: appContext
    private val lock = Any()

    private val _state = MutableStateFlow(LocalTtsState())
    val state: StateFlow<LocalTtsState> = _state.asStateFlow()

    private var tts: TextToSpeech? = null
    private var initRequested: Boolean = false
    private var isEngineReady: Boolean = false
    private var isReleased: Boolean = false
    private var pendingUtterance: Pair<String, String>? = null

    fun toggleSpeak(utteranceId: String, rawMarkdownOrText: String) {
        if (_state.value.speakingId == utteranceId) {
            stop()
        } else {
            speak(utteranceId, rawMarkdownOrText)
        }
    }

    fun speak(utteranceId: String, rawMarkdownOrText: String) {
        val cleanId = utteranceId.trim()
        val cleanText = sanitizeMarkdownForSpeech(rawMarkdownOrText)
        if (cleanId.isEmpty() || cleanText.isEmpty()) {
            stop()
            return
        }

        var engineToSpeak: TextToSpeech? = null
        var needsInit = false

        synchronized(lock) {
            isReleased = false
            if (isEngineReady && tts != null) {
                pendingUtterance = null
                engineToSpeak = tts
            } else {
                pendingUtterance = cleanId to cleanText
                if (!initRequested) {
                    initRequested = true
                    needsInit = true
                }
            }
        }

        _state.update { it.copy(speakingId = cleanId, errorMessage = null) }

        if (needsInit) {
            initializeEngineSafely()
            return
        }

        val activeTts = engineToSpeak ?: return
        dispatchSpeak(activeTts, cleanId, cleanText)
    }

    fun stop() {
        val engine: TextToSpeech?
        synchronized(lock) {
            pendingUtterance = null
            engine = tts
        }
        runCatching { engine?.stop() }
        _state.update { it.copy(speakingId = null) }
    }

    fun release() {
        val engine: TextToSpeech?
        synchronized(lock) {
            isReleased = true
            pendingUtterance = null
            initRequested = false
            isEngineReady = false
            engine = tts
            tts = null
        }
        runCatching { engine?.stop() }
        runCatching { engine?.shutdown() }
        _state.value = LocalTtsState(isReady = false, speakingId = null, errorMessage = null)
    }

    private fun initializeEngineSafely() {
        val created = runCatching {
            var instanceRef: TextToSpeech? = null
            val instance = TextToSpeech(context) { status ->
                onEngineInitResult(status, instanceRef)
            }
            instanceRef = instance
            configureProgressListener(instance)
            synchronized(lock) {
                if (isReleased) {
                    runCatching { instance.shutdown() }
                    return@runCatching
                }
                if (tts == null) {
                    tts = instance
                }
                // Handle synchronous OnInitListener execution when instanceRef was still null
                if (isEngineReady) {
                    val queued = pendingUtterance
                    pendingUtterance = null
                    if (queued != null) {
                        dispatchSpeak(instance, queued.first, queued.second)
                    }
                }
            }
        }

        if (created.isFailure) {
            synchronized(lock) {
                initRequested = false
                isEngineReady = false
                pendingUtterance = null
                tts = null
            }
            _state.value = LocalTtsState(
                isReady = false,
                speakingId = null,
                errorMessage = "Text-to-speech unavailable on this device.",
            )
        }
    }

    private fun onEngineInitResult(status: Int, callbackInstance: TextToSpeech?) {
        if (status != TextToSpeech.SUCCESS) {
            val stale: TextToSpeech?
            synchronized(lock) {
                initRequested = false
                isEngineReady = false
                pendingUtterance = null
                stale = tts ?: callbackInstance
                tts = null
            }
            runCatching { stale?.shutdown() }
            _state.value = LocalTtsState(
                isReady = false,
                speakingId = null,
                errorMessage = "Text-to-speech unavailable on this device.",
            )
            return
        }

        var readyEngine: TextToSpeech? = null
        var queued: Pair<String, String>? = null
        synchronized(lock) {
            if (isReleased) return
            isEngineReady = true
            if (callbackInstance != null && tts == null) {
                tts = callbackInstance
            }
            readyEngine = tts
            if (readyEngine != null) {
                queued = pendingUtterance
                pendingUtterance = null
            }
        }

        readyEngine?.let { engine ->
            configureProgressListener(engine)
            applyDefaultLocaleSafely(engine)
        }
        _state.update { it.copy(isReady = true, errorMessage = null) }

        val activeEngine = readyEngine
        val toSpeak = queued
        if (activeEngine != null && toSpeak != null) {
            dispatchSpeak(activeEngine, toSpeak.first, toSpeak.second)
        }
    }

    private fun configureProgressListener(engine: TextToSpeech) {
        runCatching {
            engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {
                    if (utteranceId != null) {
                        _state.update { it.copy(speakingId = utteranceId, errorMessage = null) }
                    }
                }

                override fun onDone(utteranceId: String?) {
                    _state.update { current ->
                        if (utteranceId == null || current.speakingId == utteranceId) {
                            current.copy(speakingId = null)
                        } else {
                            current
                        }
                    }
                }

                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) {
                    handleUtteranceError(utteranceId)
                }

                override fun onError(utteranceId: String?, errorCode: Int) {
                    handleUtteranceError(utteranceId)
                }

                override fun onStop(utteranceId: String?, interrupted: Boolean) {
                    _state.update { current ->
                        if (utteranceId == null || current.speakingId == utteranceId) {
                            current.copy(speakingId = null)
                        } else {
                            current
                        }
                    }
                }
            })
        }
    }

    private fun handleUtteranceError(utteranceId: String?) {
        _state.update { current ->
            val nextSpeaking = if (utteranceId == null || current.speakingId == utteranceId) {
                null
            } else {
                current.speakingId
            }
            current.copy(
                speakingId = nextSpeaking,
                errorMessage = "Speech playback failed.",
            )
        }
    }

    private fun applyDefaultLocaleSafely(engine: TextToSpeech) {
        runCatching {
            val defaultLocale = Locale.getDefault()
            val availability = engine.isLanguageAvailable(defaultLocale)
            if (availability >= TextToSpeech.LANG_AVAILABLE) {
                engine.language = defaultLocale
            } else {
                engine.language = Locale.US
            }
        }
    }

    private fun dispatchSpeak(engine: TextToSpeech, utteranceId: String, cleanText: String) {
        applyDefaultLocaleSafely(engine)
        val result = runCatching {
            engine.speak(cleanText, TextToSpeech.QUEUE_FLUSH, null, utteranceId)
        }.getOrDefault(TextToSpeech.ERROR)

        if (result == TextToSpeech.ERROR) {
            _state.update { current ->
                current.copy(
                    speakingId = if (current.speakingId == utteranceId) null else current.speakingId,
                    errorMessage = "Speech playback failed.",
                )
            }
        }
    }

    companion object {
        const val SAFE_MAX_SPEECH_CHARS = 3900

        private val FENCED_CODE_OPEN_REGEX = Regex("(?m)^\\s*`{3,}[a-zA-Z0-9_+.-]*\\s*$")
        private val FENCED_CODE_INLINE_REGEX = Regex("`{3,}")
        private val INLINE_CODE_REGEX = Regex("`([^`]+)`")
        private val IMAGE_LINK_REGEX = Regex("!\\[([^\\]]*)]\\([^)]*\\)")
        private val MARKDOWN_LINK_REGEX = Regex("\\[([^\\]]+)]\\([^)]*\\)")
        private val HEADING_PREFIX_REGEX = Regex("(?m)^\\s*#{1,6}\\s+")
        private val BLOCKQUOTE_PREFIX_REGEX = Regex("(?m)^\\s*>+\\s?")
        private val HORIZONTAL_RULE_REGEX = Regex("(?m)^\\s*(?:[-*_]\\s*){3,}$")
        private val BULLET_PREFIX_REGEX = Regex("(?m)^\\s*[-*+]\\s+")
        private val BOLD_UNDERSCORE_REGEX = Regex("__(.+?)__")
        private val ITALIC_UNDERSCORE_REGEX = Regex("(?<!\\w)_([^_\\n]+)_(?!\\w)")
        private val STRIKETHROUGH_REGEX = Regex("~~(.+?)~~")
        private val MULTI_WHITESPACE_REGEX = Regex("[ \\t]{2,}")
        private val MULTI_NEWLINE_REGEX = Regex("\\n{3,}")

        fun sanitizeMarkdownForSpeech(rawMarkdownOrText: String): String {
            if (rawMarkdownOrText.isBlank()) return ""
            val maxAllowed = runCatching {
                minOf(SAFE_MAX_SPEECH_CHARS, TextToSpeech.getMaxSpeechInputLength())
            }.getOrDefault(SAFE_MAX_SPEECH_CHARS).coerceIn(1, SAFE_MAX_SPEECH_CHARS)

            val cleaned = rawMarkdownOrText
                .replace("\r\n", "\n")
                .replace('\r', '\n')
                .replace(FENCED_CODE_OPEN_REGEX, "")
                .replace(FENCED_CODE_INLINE_REGEX, " ")
                .replace(IMAGE_LINK_REGEX, "$1")
                .replace(MARKDOWN_LINK_REGEX, "$1")
                .replace(INLINE_CODE_REGEX, "$1")
                .replace(HORIZONTAL_RULE_REGEX, "")
                .replace(HEADING_PREFIX_REGEX, "")
                .replace(BLOCKQUOTE_PREFIX_REGEX, "")
                .replace(BULLET_PREFIX_REGEX, "")
                .replace("**", "")
                .replace(BOLD_UNDERSCORE_REGEX, "$1")
                .replace("*", "")
                .replace(ITALIC_UNDERSCORE_REGEX, "$1")
                .replace(STRIKETHROUGH_REGEX, "$1")
                .replace(MULTI_WHITESPACE_REGEX, " ")
                .replace(MULTI_NEWLINE_REGEX, "\n\n")
                .trim()

            return truncateCodePointSafe(cleaned, maxAllowed)
        }

        private fun truncateCodePointSafe(text: String, maxChars: Int): String {
            if (text.length <= maxChars) return text
            var end = maxChars
            if (end > 0 && Character.isHighSurrogate(text[end - 1])) {
                end--
            }
            return text.substring(0, end).trimEnd()
        }
    }
}
