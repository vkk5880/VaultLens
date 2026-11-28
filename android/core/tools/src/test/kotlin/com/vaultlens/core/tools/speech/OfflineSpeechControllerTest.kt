package com.vaultlens.core.tools.speech

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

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
}
