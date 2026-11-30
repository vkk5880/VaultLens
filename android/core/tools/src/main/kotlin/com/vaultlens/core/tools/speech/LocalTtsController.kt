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

    private val _speechRateFlow = MutableStateFlow(1.0f)
    val speechRateFlow: StateFlow<Float> = _speechRateFlow.asStateFlow()

    private var tts: TextToSpeech? = null
    private var initRequested: Boolean = false
    private var isEngineReady: Boolean = false
    private var isReleased: Boolean = false
    private var pendingUtterance: Pair<String, String>? = null
    private var activeUtteranceId: String? = null
    private var activeFinalChunkId: String? = null
    private var activeChunkIds: Set<String> = emptySet()

    fun cycleSpeechRate(): Float {
        val next = when (_speechRateFlow.value) {
            1.0f -> 1.25f
            1.25f -> 1.5f
            else -> 1.0f
        }
        _speechRateFlow.value = next
        val engine = synchronized(lock) { tts }
        runCatching { engine?.setSpeechRate(next) }
        return next
    }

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
            activeUtteranceId = null
            activeFinalChunkId = null
            activeChunkIds = emptySet()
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
            activeUtteranceId = null
            activeFinalChunkId = null
            activeChunkIds = emptySet()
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
            runCatching { engine.setSpeechRate(_speechRateFlow.value) }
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
                        val logicalId = synchronized(lock) {
                            if (utteranceId in activeChunkIds) activeUtteranceId ?: utteranceId else utteranceId
                        }
                        _state.update { it.copy(speakingId = logicalId, errorMessage = null) }
                    }
                }

                override fun onDone(utteranceId: String?) {
                    val shouldClear = synchronized(lock) {
                        val clear = utteranceId == null ||
                            utteranceId == activeFinalChunkId ||
                            (activeFinalChunkId == null && utteranceId == _state.value.speakingId)
                        if (clear) {
                            activeUtteranceId = null
                            activeFinalChunkId = null
                            activeChunkIds = emptySet()
                        }
                        clear
                    }
                    if (shouldClear) {
                        _state.update { it.copy(speakingId = null) }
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
                    val shouldClear = synchronized(lock) {
                        val belongsToActive = utteranceId == null ||
                            utteranceId in activeChunkIds ||
                            utteranceId == activeUtteranceId ||
                            utteranceId == _state.value.speakingId
                        if (belongsToActive) {
                            activeUtteranceId = null
                            activeFinalChunkId = null
                            activeChunkIds = emptySet()
                        }
                        belongsToActive
                    }
                    if (shouldClear) {
                        _state.update { it.copy(speakingId = null) }
                    }
                }
            })
        }
    }

    private fun handleUtteranceError(utteranceId: String?) {
        val shouldClear = synchronized(lock) {
            val belongsToActive = utteranceId == null ||
                utteranceId in activeChunkIds ||
                utteranceId == activeUtteranceId ||
                utteranceId == _state.value.speakingId
            if (belongsToActive) {
                activeUtteranceId = null
                activeFinalChunkId = null
                activeChunkIds = emptySet()
            }
            belongsToActive
        }
        _state.update { current ->
            current.copy(
                speakingId = if (shouldClear) null else current.speakingId,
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
        val chunks = splitTextForSpeech(cleanText)
        if (chunks.isEmpty()) {
            _state.update { current ->
                if (current.speakingId == utteranceId) current.copy(speakingId = null) else current
            }
            return
        }
        val chunkIds = if (chunks.size == 1) {
            listOf(utteranceId)
        } else {
            chunks.indices.map { idx -> "$utteranceId#chunk$idx" }
        }
        synchronized(lock) {
            activeUtteranceId = utteranceId
            activeFinalChunkId = chunkIds.last()
            activeChunkIds = chunkIds.toSet()
        }

        applyDefaultLocaleSafely(engine)
        runCatching { engine.setSpeechRate(_speechRateFlow.value) }

        for ((index, chunk) in chunks.withIndex()) {
            val queueMode = if (index == 0) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            val result = runCatching {
                engine.speak(chunk, queueMode, null, chunkIds[index])
            }.getOrDefault(TextToSpeech.ERROR)

            if (result == TextToSpeech.ERROR) {
                synchronized(lock) {
                    if (activeUtteranceId == utteranceId) {
                        activeUtteranceId = null
                        activeFinalChunkId = null
                        activeChunkIds = emptySet()
                    }
                }
                _state.update { current ->
                    current.copy(
                        speakingId = if (current.speakingId == utteranceId) null else current.speakingId,
                        errorMessage = "Speech playback failed.",
                    )
                }
                return
            }
        }
    }

    companion object {
        const val SAFE_MAX_SPEECH_CHARS = 3900
        const val MAX_CHUNK_SPEECH_CHARS = 3500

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
            return rawMarkdownOrText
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
        }

        fun splitTextForSpeech(
            cleanText: String,
            maxChunkChars: Int = MAX_CHUNK_SPEECH_CHARS,
        ): List<String> {
            val trimmed = cleanText.trim()
            if (trimmed.isEmpty()) return emptyList()
            val effectiveMax = runCatching {
                minOf(maxChunkChars, TextToSpeech.getMaxSpeechInputLength())
            }.getOrDefault(maxChunkChars).coerceIn(1, maxChunkChars)
            if (trimmed.length <= effectiveMax) return listOf(trimmed)

            val chunks = mutableListOf<String>()
            var offset = 0
            while (offset < trimmed.length) {
                while (offset < trimmed.length && trimmed[offset].isWhitespace()) {
                    offset++
                }
                if (offset >= trimmed.length) break
                val targetEnd = minOf(trimmed.length, offset + effectiveMax)
                val splitEnd = if (targetEnd < trimmed.length) {
                    findSpeechSplitEnd(trimmed, offset, targetEnd)
                } else {
                    targetEnd
                }
                val chunk = trimmed.substring(offset, splitEnd).trim()
                if (chunk.isNotEmpty()) {
                    chunks.add(chunk)
                }
                offset = splitEnd.coerceAtLeast(offset + 1)
            }
            return chunks
        }

        private fun findSpeechSplitEnd(text: String, start: Int, targetEnd: Int): Int {
            val minEnd = start + ((targetEnd - start) / 2).coerceAtLeast(1)
            val paraBreak = text.lastIndexOf("\n\n", targetEnd - 1)
            if (paraBreak >= minEnd) return paraBreak + 1

            val lineBreak = text.lastIndexOf('\n', targetEnd - 1)
            if (lineBreak >= minEnd) return lineBreak + 1

            for (i in (targetEnd - 1) downTo minEnd) {
                val ch = text[i]
                if ((ch == '.' || ch == '!' || ch == '?') &&
                    (i + 1 < text.length && text[i + 1].isWhitespace())
                ) {
                    return i + 1
                }
            }
            for (i in (targetEnd - 1) downTo minEnd) {
                if (text[i].isWhitespace()) return i + 1
            }

            var safeEnd = targetEnd
            if (safeEnd > start + 1 && Character.isHighSurrogate(text[safeEnd - 1])) {
                safeEnd--
            }
            return safeEnd
        }
    }
}
