package com.vaultlens.core.tools.speech

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors

private class FakeRecognizerPort(private val supported: Boolean) : RecognizerCapabilityPort {
    var startCalls = 0
    override fun isOnDeviceRecognizerSupported(): Boolean = supported
    override suspend fun startOfflineRecognition(
        onPartial: (String) -> Unit,
        onFinal: (String) -> Unit,
        onError: (String) -> Unit,
    ) {
        startCalls += 1
        onPartial("hello")
        onFinal("hello world")
    }
    override fun stop() {}
    override fun destroy() {}
}

private class RecordingRecognizerHandle(
    private val threadLog: MutableList<String>,
) : SpeechRecognizerHandle {
    var listener: RecognitionListener? = null
    var lastIntent: Intent? = null
    var stopped = false
    var cancelled = false
    var destroyed = false

    override fun setRecognitionListener(listener: RecognitionListener) {
        threadLog.add("setListener:${Thread.currentThread().name}")
        this.listener = listener
    }

    override fun startListening(intent: Intent) {
        threadLog.add("start:${Thread.currentThread().name}")
        lastIntent = intent
    }

    override fun stopListening() {
        threadLog.add("stop:${Thread.currentThread().name}")
        stopped = true
    }

    override fun cancel() {
        threadLog.add("cancel:${Thread.currentThread().name}")
        cancelled = true
    }

    override fun destroy() {
        threadLog.add("destroy:${Thread.currentThread().name}")
        destroyed = true
    }
}

private class FakeSpeechPlatformBridge(
    override val sdkInt: Int,
    private val onDeviceAvailable: Boolean,
    private val standardAvailable: Boolean,
    private val threadLog: MutableList<String>,
) : SpeechPlatformBridge {
    var createdOnDeviceCount = 0
    var createdStandardCount = 0
    var activeHandle: RecordingRecognizerHandle? = null

    override fun isOnDeviceRecognitionAvailable(context: Context): Boolean =
        sdkInt >= Build.VERSION_CODES.S && onDeviceAvailable

    override fun isStandardRecognitionAvailable(context: Context): Boolean = standardAvailable

    override fun createOnDeviceRecognizer(context: Context): SpeechRecognizerHandle {
        threadLog.add("createOnDevice:${Thread.currentThread().name}")
        createdOnDeviceCount++
        return RecordingRecognizerHandle(threadLog).also { activeHandle = it }
    }

    override fun createStandardRecognizer(context: Context): SpeechRecognizerHandle {
        threadLog.add("createStandard:${Thread.currentThread().name}")
        createdStandardCount++
        return RecordingRecognizerHandle(threadLog).also { activeHandle = it }
    }
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class OfflineSpeechControllerTest {

    @Test
    fun `default disabled flag refuses activation and never calls recognizer port`() = runTest {
        val port = FakeRecognizerPort(supported = true)
        val controller = OfflineSpeechController(port = port) // speechGateEnabled = false by default

        assertFalse(controller.canActivate())
        val state = controller.startDictation()
        assertEquals(SpeechStatus.DISABLED_BY_FLAG, state.value.status)
        assertEquals(0, port.startCalls)
    }

    @Test
    fun `unsupported offline hardware refuses activation even when flag is enabled`() = runTest {
        val port = FakeRecognizerPort(supported = false)
        val controller = OfflineSpeechController(port = port, speechGateEnabled = true)

        assertFalse(controller.canActivate())
        val state = controller.startDictation()
        assertEquals(SpeechStatus.UNSUPPORTED_OFFLINE, state.value.status)
        assertEquals(0, port.startCalls)
    }

    @Test
    fun `verified flag plus supported offline hardware transcribes cleanly`() = runTest {
        val port = FakeRecognizerPort(supported = true)
        val controller = OfflineSpeechController(port = port, speechGateEnabled = true)

        assertTrue(controller.canActivate())
        val state = controller.startDictation()
        assertEquals(SpeechStatus.TRANSCRIBED, state.value.status)
        assertEquals("hello world", state.value.text)
        assertEquals(1, port.startCalls)
    }

    @Test
    fun `AndroidSpeechRecognizerPort enforces main-thread lifecycle, streams partials to final, and cleans up`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        val dedicatedMainExecutor = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "TestMainUiThread")
        }
        val dedicatedMainDispatcher = dedicatedMainExecutor.asCoroutineDispatcher()
        val threadLog = CopyOnWriteArrayList<String>()

        try {
            val bridge = FakeSpeechPlatformBridge(
                sdkInt = Build.VERSION_CODES.UPSIDE_DOWN_CAKE,
                onDeviceAvailable = true,
                standardAvailable = true,
                threadLog = threadLog,
            )
            val port = AndroidSpeechRecognizerPort(
                appContext = ctx,
                allowStandardRecognizerWhenPermitted = false,
                languageTag = "en-US",
                mainDispatcher = dedicatedMainDispatcher,
                platformBridge = bridge,
            )
            val controller = OfflineSpeechController(port = port, speechGateEnabled = true)
            assertTrue(controller.canActivate())

            // Invoke startDictation from background Dispatchers.IO to prove main-thread confinement
            withContext(Dispatchers.IO) {
                controller.startDictation()
            }
            assertEquals(1, bridge.createdOnDeviceCount)
            assertEquals(0, bridge.createdStandardCount)

            val handle = bridge.activeHandle
            assertNotNull(handle)
            assertTrue(handle!!.lastIntent!!.getBooleanExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false))
            assertTrue(handle.lastIntent!!.getBooleanExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false))

            // Emit partial followed by final result on dedicated main thread
            withContext(dedicatedMainDispatcher) {
                val partialBundle = Bundle().apply {
                    putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("Review Q4"))
                }
                handle.listener!!.onPartialResults(partialBundle)
                assertEquals(SpeechStatus.LISTENING, controller.state.value.status)
                assertEquals("Review Q4", controller.state.value.text)

                val finalBundle = Bundle().apply {
                    putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("Review Q4 tax receipts"))
                }
                handle.listener!!.onResults(finalBundle)
            }

            assertEquals(SpeechStatus.TRANSCRIBED, controller.state.value.status)
            assertEquals("Review Q4 tax receipts", controller.state.value.text)
            assertTrue(handle.destroyed)

            // Every single SpeechRecognizer call ran strictly on TestMainUiThread
            assertTrue(threadLog.isNotEmpty())
            assertTrue(threadLog.all { it.endsWith(":TestMainUiThread") })
        } finally {
            dedicatedMainExecutor.shutdownNow()
        }
    }

    @Test
    fun `AndroidSpeechRecognizerPort handles API 26-30 strict refusal, offline-preferred fallback, and human error messages`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        val threadLog = CopyOnWriteArrayList<String>()

        // Strict offline mode on API 29 refuses standard recognizer with clear user-facing message
        val api29StrictBridge = FakeSpeechPlatformBridge(
            sdkInt = Build.VERSION_CODES.Q,
            onDeviceAvailable = false,
            standardAvailable = true,
            threadLog = threadLog,
        )
        val strictPort = AndroidSpeechRecognizerPort(
            appContext = ctx,
            allowStandardRecognizerWhenPermitted = false,
            languageTag = null,
            mainDispatcher = Dispatchers.Main.immediate,
            platformBridge = api29StrictBridge,
        )
        val strictController = OfflineSpeechController(port = strictPort, speechGateEnabled = true)
        assertFalse(strictController.canActivate())
        strictController.startDictation()
        assertEquals(SpeechStatus.UNSUPPORTED_OFFLINE, strictController.state.value.status)
        assertTrue(strictController.state.value.errorMessage!!.contains("Android 12"))

        // Permitted standard offline recognizer on API 29 configures EXTRA_PREFER_OFFLINE + EXTRA_PARTIAL_RESULTS
        val api29PermittedPort = AndroidSpeechRecognizerPort(
            appContext = ctx,
            allowStandardRecognizerWhenPermitted = true,
            languageTag = "en-US",
            mainDispatcher = Dispatchers.Main.immediate,
            platformBridge = api29StrictBridge,
        )
        val permittedController = OfflineSpeechController(port = api29PermittedPort, speechGateEnabled = true)
        assertTrue(permittedController.canActivate())
        permittedController.startDictation()
        assertEquals(1, api29StrictBridge.createdStandardCount)
        val handle = api29StrictBridge.activeHandle!!
        assertTrue(handle.lastIntent!!.getBooleanExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, false))
        assertTrue(handle.lastIntent!!.getBooleanExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, false))

        // Permission error maps to clean human-readable message
        handle.listener!!.onError(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS)
        assertEquals(SpeechStatus.ERROR, permittedController.state.value.status)
        assertTrue(permittedController.state.value.errorMessage!!.contains("Microphone permission required"))

        // Speech timeout with no partial speech maps to 'No speech heard'
        permittedController.startDictation()
        api29StrictBridge.activeHandle!!.listener!!.onError(SpeechRecognizer.ERROR_NO_MATCH)
        assertEquals(SpeechStatus.ERROR, permittedController.state.value.status)
        assertTrue(permittedController.state.value.errorMessage!!.contains("No speech heard"))

        // Speech timeout AFTER partial speech preserves what the user already spoke
        permittedController.startDictation()
        val partialHandle = api29StrictBridge.activeHandle!!
        partialHandle.listener!!.onPartialResults(
            Bundle().apply {
                putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("Save flight confirmation"))
            }
        )
        partialHandle.listener!!.onError(SpeechRecognizer.ERROR_SPEECH_TIMEOUT)
        assertEquals(SpeechStatus.TRANSCRIBED, permittedController.state.value.status)
        assertEquals("Save flight confirmation", permittedController.state.value.text)
        assertFalse(permittedController.state.value.isStrictOnDevice)
    }

    @Test
    fun `stopDictation captures trailing onResults and ERROR_CLIENT partial, while cancelDictation discards late onResults`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        val threadLog = CopyOnWriteArrayList<String>()
        val bridge = FakeSpeechPlatformBridge(
            sdkInt = Build.VERSION_CODES.UPSIDE_DOWN_CAKE,
            onDeviceAvailable = true,
            standardAvailable = true,
            threadLog = threadLog,
        )
        val port = AndroidSpeechRecognizerPort(
            appContext = ctx,
            allowStandardRecognizerWhenPermitted = false,
            languageTag = "en-US",
            mainDispatcher = Dispatchers.Main.immediate,
            platformBridge = bridge,
        )
        val controller = OfflineSpeechController(port = port, speechGateEnabled = true)

        // 1) stopDictation() calls stopListening() while staying LISTENING and captures trailing onResults
        controller.startDictation()
        val stopHandle = bridge.activeHandle!!
        stopHandle.listener!!.onPartialResults(
            Bundle().apply {
                putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("Draft memo"))
            }
        )
        controller.stopDictation()
        assertTrue(stopHandle.stopped)
        assertFalse(stopHandle.cancelled)
        assertEquals(SpeechStatus.LISTENING, controller.state.value.status)

        stopHandle.listener!!.onResults(
            Bundle().apply {
                putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("Draft memo for Friday"))
            }
        )
        assertEquals(SpeechStatus.TRANSCRIBED, controller.state.value.status)
        assertEquals("Draft memo for Friday", controller.state.value.text)
        assertTrue(controller.state.value.isStrictOnDevice)

        // 2) stopDictation() followed by ERROR_CLIENT preserves lastPartialTranscript into TRANSCRIBED
        controller.startDictation()
        val clientErrHandle = bridge.activeHandle!!
        clientErrHandle.listener!!.onPartialResults(
            Bundle().apply {
                putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("Keep partial tail"))
            }
        )
        controller.stopDictation()
        assertEquals(SpeechStatus.LISTENING, controller.state.value.status)
        clientErrHandle.listener!!.onError(SpeechRecognizer.ERROR_CLIENT)
        assertEquals(SpeechStatus.TRANSCRIBED, controller.state.value.status)
        assertEquals("Keep partial tail", controller.state.value.text)

        // 3) stopDictation() followed by ERROR_CLIENT with no speech cleanly exits LISTENING to ERROR
        controller.startDictation()
        val emptyStopHandle = bridge.activeHandle!!
        controller.stopDictation()
        emptyStopHandle.listener!!.onError(SpeechRecognizer.ERROR_CLIENT)
        assertEquals(SpeechStatus.ERROR, controller.state.value.status)

        // 4) cancelDictation() immediately transitions to CANCELLED, calls cancel(), and discards late onResults
        controller.startDictation()
        val cancelHandle = bridge.activeHandle!!
        cancelHandle.listener!!.onPartialResults(
            Bundle().apply {
                putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("Stale dictation"))
            }
        )
        controller.cancelDictation()
        assertTrue(cancelHandle.cancelled)
        assertEquals(SpeechStatus.CANCELLED, controller.state.value.status)

        cancelHandle.listener!!.onResults(
            Bundle().apply {
                putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("Late stale result"))
            }
        )
        assertEquals(SpeechStatus.CANCELLED, controller.state.value.status)
        assertEquals("Stale dictation", controller.state.value.text)
    }

    @Test
    fun `strictOfflineOnlyProvider blocks standard recognizer fallback and propagates isStrictOnDevice`() = runTest {
        val ctx = RuntimeEnvironment.getApplication()
        val threadLog = CopyOnWriteArrayList<String>()
        val bridge = FakeSpeechPlatformBridge(
            sdkInt = Build.VERSION_CODES.UPSIDE_DOWN_CAKE,
            onDeviceAvailable = false,
            standardAvailable = true,
            threadLog = threadLog,
        )

        var strictFlag = true
        val port = AndroidSpeechRecognizerPort(
            appContext = ctx,
            allowStandardRecognizerWhenPermitted = true,
            languageTag = "en-US",
            mainDispatcher = Dispatchers.Main.immediate,
            platformBridge = bridge,
            strictOfflineOnlyProvider = { strictFlag },
        )
        val controller = OfflineSpeechController(port = port, speechGateEnabled = true)

        // When strictOfflineOnlyProvider() == true, standard fallback is blocked
        assertFalse(port.isOnDeviceRecognizerSupported())
        assertFalse(controller.canActivate())
        assertTrue(port.isUsingStrictOnDevice())
        controller.startDictation()
        assertEquals(SpeechStatus.UNSUPPORTED_OFFLINE, controller.state.value.status)
        assertTrue(controller.state.value.isStrictOnDevice)
        assertEquals(0, bridge.createdStandardCount)

        // Even calling port.startOfflineRecognition directly refuses standard fallback when strict
        var directError = ""
        port.startOfflineRecognition(
            onPartial = {},
            onFinal = {},
            onError = { directError = it },
        )
        assertTrue(directError.contains("Download an offline voice pack"))
        assertEquals(0, bridge.createdStandardCount)

        // When strictOfflineOnlyProvider() == false, standard offline-preferred recognizer is allowed and isStrictOnDevice == false
        strictFlag = false
        assertTrue(port.isOnDeviceRecognizerSupported())
        assertFalse(port.isUsingStrictOnDevice())
        controller.startDictation()
        assertEquals(1, bridge.createdStandardCount)
        assertEquals(SpeechStatus.LISTENING, controller.state.value.status)
        assertFalse(controller.state.value.isStrictOnDevice)

        bridge.activeHandle!!.listener!!.onResults(
            Bundle().apply {
                putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("Offline preferred text"))
            }
        )
        assertEquals(SpeechStatus.TRANSCRIBED, controller.state.value.status)
        assertEquals("Offline preferred text", controller.state.value.text)
        assertFalse(controller.state.value.isStrictOnDevice)
    }
}
