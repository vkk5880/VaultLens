import AVFoundation
import Foundation
import Speech
import VaultLensContracts
import VaultLensPolicy

public enum SpeechDictationStatus: String, Codable, CaseIterable, Sendable, Equatable, Hashable {
    case idle = "IDLE"
    case authorizing = "AUTHORIZING"
    case listening = "LISTENING"
    case transcribed = "TRANSCRIBED"
    case unsupportedOffline = "UNSUPPORTED_OFFLINE"
    case permissionDenied = "PERMISSION_DENIED"
    case cancelled = "CANCELLED"
    case error = "ERROR"
}

public struct SpeechTranscriptUpdate: Codable, Sendable, Equatable, Hashable {
    public let transcript: String
    public let isFinal: Bool
    public let isStrictOnDevice: Bool
    public let status: SpeechDictationStatus
    public let errorMessage: String?

    public init(
        transcript: String,
        isFinal: Bool,
        isStrictOnDevice: Bool,
        status: SpeechDictationStatus,
        errorMessage: String? = nil
    ) {
        self.transcript = transcript
        self.isFinal = isFinal
        self.isStrictOnDevice = isStrictOnDevice
        self.status = status
        self.errorMessage = errorMessage
    }
}

/// Privacy-governed native `Speech` + `AVAudioEngine` dictation controller.
/// - Prefers `requiresOnDeviceRecognition = true` whenever `recognizer.supportsOnDeviceRecognition` is `true`.
/// - Strictly requires on-device speech recognition when `isDeviceOnly == true` (or `DeviceOnlyState.effectiveDeviceOnly`)
///   so zero audio ever leaves the device.
/// - Streams partial and final transcripts on `@MainActor` and tears down `AVAudioEngine` cleanly.
@MainActor
public final class OfflineSpeechController {
    public let locale: Locale
    public let deviceOnlyState: DeviceOnlyState?

    public private(set) var status: SpeechDictationStatus = .idle
    public private(set) var currentTranscript: String = ""
    public private(set) var isUsingOnDeviceRecognition: Bool = true
    public private(set) var lastErrorMessage: String?

    public var isListening: Bool {
        status == .listening
    }

    private var audioEngine: AVAudioEngine?
    private var recognitionRequest: SFSpeechAudioBufferRecognitionRequest?
    private var recognitionTask: SFSpeechRecognitionTask?
    private var tapInstalled: Bool = false
    private var stopRequested: Bool = false
    private var sessionGeneration: UInt64 = 0
    private var activeTranscriptHandler: (@MainActor (String, Bool) -> Void)?
    private var activeUpdateHandler: (@MainActor (SpeechTranscriptUpdate) -> Void)?
    private var activeErrorHandler: (@MainActor (String) -> Void)?

    public init(
        locale: Locale = .autoupdatingCurrent,
        deviceOnlyState: DeviceOnlyState? = nil
    ) {
        self.locale = locale
        self.deviceOnlyState = deviceOnlyState
    }

    // MARK: - Capability & Authorization Checks

    public func supportsOnDeviceRecognition() -> Bool {
        guard let recognizer = SFSpeechRecognizer(locale: locale) else {
            return false
        }
        return recognizer.supportsOnDeviceRecognition
    }

    public func isRecognizerAvailable(isDeviceOnly: Bool? = nil) -> Bool {
        let strictOffline = resolveDeviceOnly(explicit: isDeviceOnly)
        guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable else {
            return false
        }
        if strictOffline {
            return recognizer.supportsOnDeviceRecognition
        }
        return true
    }

    public func hasAuthorizedPermissions() -> Bool {
        let speechStatus = SFSpeechRecognizer.authorizationStatus()
        let micGranted = (AVAudioApplication.shared.recordPermission == .granted)
        return speechStatus == .authorized && micGranted
    }

    /// Checks and requests both Speech Recognition and Microphone permissions when undetermined.
    public func requestPermissions() async -> Bool {
        let speechStatus: SFSpeechRecognizerAuthorizationStatus
        let initialSpeechStatus = SFSpeechRecognizer.authorizationStatus()
        if initialSpeechStatus == .notDetermined {
            speechStatus = await Self.requestSpeechAuthorization()
        } else {
            speechStatus = initialSpeechStatus
        }
        guard speechStatus == .authorized else {
            return false
        }

        let micPermission = AVAudioApplication.shared.recordPermission
        let micGranted: Bool
        switch micPermission {
        case .granted:
            micGranted = true
        case .denied:
            micGranted = false
        case .undetermined:
            micGranted = await AVAudioApplication.requestRecordPermission()
        @unknown default:
            micGranted = false
        }
        return micGranted
    }

    // MARK: - Dictation Lifecycle

    /// Starts streaming voice dictation, invoking `onTranscript(text, isFinal)` on `@MainActor`.
    /// When `isDeviceOnly` (or `deviceOnlyState.effectiveDeviceOnly`) is `true`, strictly enforces
    /// `requiresOnDeviceRecognition = true` and refuses network speech fallback.
    public func startDictation(
        isDeviceOnly: Bool? = nil,
        onTranscript: @escaping @MainActor (_ text: String, _ isFinal: Bool) -> Void,
        onError: (@MainActor (_ message: String) -> Void)? = nil
    ) async throws {
        try await startInternal(
            isDeviceOnly: isDeviceOnly,
            onTranscript: onTranscript,
            onUpdate: nil,
            onError: onError
        )
    }

    /// Starts streaming structured `SpeechTranscriptUpdate` events on `@MainActor`.
    public func startListening(
        isDeviceOnly: Bool? = nil,
        onUpdate: @escaping @MainActor (SpeechTranscriptUpdate) -> Void
    ) async {
        do {
            try await startInternal(
                isDeviceOnly: isDeviceOnly,
                onTranscript: nil,
                onUpdate: onUpdate,
                onError: { [weak self] message in
                    guard let self else { return }
                    onUpdate(SpeechTranscriptUpdate(
                        transcript: self.currentTranscript,
                        isFinal: false,
                        isStrictOnDevice: self.isUsingOnDeviceRecognition,
                        status: self.status,
                        errorMessage: message
                    ))
                }
            )
        } catch {
            let message = (error as? LocalizedError)?.errorDescription ?? "Voice dictation could not start."
            onUpdate(SpeechTranscriptUpdate(
                transcript: currentTranscript,
                isFinal: false,
                isStrictOnDevice: isUsingOnDeviceRecognition,
                status: status,
                errorMessage: message
            ))
        }
    }

    /// Stops `AVAudioEngine` cleanly and signals end-of-audio so `SFSpeechRecognizer` can finalize any partial transcript.
    public func stopDictation() {
        guard status == .listening else {
            tearDownAudioAndTask(cancelTask: true)
            return
        }
        stopRequested = true
        stopAudioEngineOnly()
        recognitionRequest?.endAudio()
    }

    public func stopListening() {
        stopDictation()
    }

    /// Immediately cancels active recognition and discards the current audio stream.
    public func cancelDictation() {
        sessionGeneration &+= 1
        stopRequested = false
        tearDownAudioAndTask(cancelTask: true)
        if status == .listening || status == .authorizing {
            status = .cancelled
        }
        clearCallbacks()
    }

    public func reset() {
        cancelDictation()
        currentTranscript = ""
        lastErrorMessage = nil
        status = .idle
    }

    // MARK: - Internal Implementation

    private func resolveDeviceOnly(explicit: Bool?) -> Bool {
        if let explicit {
            return explicit
        }
        return deviceOnlyState?.effectiveDeviceOnly ?? true
    }

    private func startInternal(
        isDeviceOnly: Bool?,
        onTranscript: (@MainActor (String, Bool) -> Void)?,
        onUpdate: (@MainActor (SpeechTranscriptUpdate) -> Void)?,
        onError: (@MainActor (String) -> Void)?
    ) async throws {
        // Clean up any previous session first
        sessionGeneration &+= 1
        let expectedGeneration = sessionGeneration
        stopRequested = false
        tearDownAudioAndTask(cancelTask: true)
        clearCallbacks()

        let strictOffline = resolveDeviceOnly(explicit: isDeviceOnly)
        status = .authorizing
        currentTranscript = ""
        lastErrorMessage = nil

        let authorized = await requestPermissions()
        guard sessionGeneration == expectedGeneration else {
            throw VaultToolsError.staleOperation("Speech dictation session was superseded during permission check")
        }
        guard authorized else {
            let message = "Speech recognition and microphone permissions are required for voice dictation."
            status = .permissionDenied
            lastErrorMessage = message
            onError?(message)
            throw VaultToolsError.policyDenied(message)
        }

        guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable else {
            let message = "Speech recognition is currently unavailable for \(locale.identifier)."
            status = .capabilityUnavailableStatus(strictOffline: strictOffline)
            lastErrorMessage = message
            onError?(message)
            throw VaultToolsError.capabilityUnavailable(message)
        }

        let supportsOnDevice = recognizer.supportsOnDeviceRecognition
        if strictOffline && !supportsOnDevice {
            let message = "On-device speech recognition is unavailable on this device; network dictation is blocked while Device-Only Shield is active."
            isUsingOnDeviceRecognition = true
            status = .unsupportedOffline
            lastErrorMessage = message
            onError?(message)
            throw VaultToolsError.policyDenied(message)
        }

        // Prefer on-device recognition whenever supported, and strictly require it in Device-Only mode.
        let useOnDevice = supportsOnDevice || strictOffline
        isUsingOnDeviceRecognition = useOnDevice

        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = useOnDevice

        let audioSession = AVAudioSession.sharedInstance()
        do {
            try audioSession.setCategory(.record, mode: .measurement, options: [.duckOthers])
            try audioSession.setActive(true, options: .notifyOthersOnDeactivation)
        } catch {
            let message = "Unable to activate microphone audio session."
            status = .error
            lastErrorMessage = message
            onError?(message)
            throw VaultToolsError.capabilityUnavailable(message)
        }

        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let recordingFormat = inputNode.outputFormat(forBus: 0)
        guard recordingFormat.channelCount > 0 && recordingFormat.sampleRate > 0 else {
            try? audioSession.setActive(false, options: .notifyOthersOnDeactivation)
            let message = "No active microphone input format is available on this device."
            status = .capabilityUnavailableStatus(strictOffline: strictOffline)
            lastErrorMessage = message
            onError?(message)
            throw VaultToolsError.capabilityUnavailable(message)
        }

        self.audioEngine = engine
        self.recognitionRequest = request
        self.activeTranscriptHandler = onTranscript
        self.activeUpdateHandler = onUpdate
        self.activeErrorHandler = onError

        Self.installAudioTap(on: inputNode, format: recordingFormat, request: request)
        self.tapInstalled = true

        engine.prepare()
        do {
            try engine.start()
        } catch {
            tearDownAudioAndTask(cancelTask: true)
            clearCallbacks()
            let message = "Microphone audio engine could not start."
            status = .error
            lastErrorMessage = message
            onError?(message)
            throw VaultToolsError.capabilityUnavailable(message)
        }

        status = .listening
        onUpdate?(SpeechTranscriptUpdate(
            transcript: "",
            isFinal: false,
            isStrictOnDevice: useOnDevice,
            status: .listening
        ))

        let task = Self.startRecognitionTask(recognizer: recognizer, request: request) { [weak self] transcript, isFinal, hasError, errorDescription in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.handleRecognitionEvent(
                    expectedGeneration: expectedGeneration,
                    transcript: transcript,
                    isFinal: isFinal,
                    hasError: hasError,
                    errorDescription: errorDescription
                )
            }
        }
        self.recognitionTask = task
    }

    private func handleRecognitionEvent(
        expectedGeneration: UInt64,
        transcript: String?,
        isFinal: Bool,
        hasError: Bool,
        errorDescription: String?
    ) {
        guard sessionGeneration == expectedGeneration else { return }

        if let transcript {
            let trimmed = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmed.isEmpty {
                currentTranscript = trimmed
                if !isFinal {
                    activeTranscriptHandler?(trimmed, false)
                    activeUpdateHandler?(SpeechTranscriptUpdate(
                        transcript: trimmed,
                        isFinal: false,
                        isStrictOnDevice: isUsingOnDeviceRecognition,
                        status: .listening
                    ))
                }
            }
        }

        if isFinal {
            let finalCandidate = currentTranscript
            tearDownAudioAndTask(cancelTask: false)
            status = .transcribed
            activeTranscriptHandler?(finalCandidate, true)
            activeUpdateHandler?(SpeechTranscriptUpdate(
                transcript: finalCandidate,
                isFinal: true,
                isStrictOnDevice: isUsingOnDeviceRecognition,
                status: .transcribed
            ))
            clearCallbacks()
            return
        }

        if hasError {
            let wasStopping = stopRequested
            let fallbackFinal = currentTranscript
            tearDownAudioAndTask(cancelTask: true)

            // If user tapped Stop after speaking partial words, preserve and finalize the captured transcript.
            if wasStopping && !fallbackFinal.isEmpty {
                status = .transcribed
                activeTranscriptHandler?(fallbackFinal, true)
                activeUpdateHandler?(SpeechTranscriptUpdate(
                    transcript: fallbackFinal,
                    isFinal: true,
                    isStrictOnDevice: isUsingOnDeviceRecognition,
                    status: .transcribed
                ))
                clearCallbacks()
                return
            }

            let resolvedMessage = errorDescription ?? "Voice dictation ended before speech was recognized."
            status = wasStopping ? .cancelled : .error
            lastErrorMessage = wasStopping ? nil : resolvedMessage
            if !wasStopping {
                activeErrorHandler?(resolvedMessage)
            } else {
                activeUpdateHandler?(SpeechTranscriptUpdate(
                    transcript: fallbackFinal,
                    isFinal: false,
                    isStrictOnDevice: isUsingOnDeviceRecognition,
                    status: .cancelled
                ))
            }
            clearCallbacks()
        }
    }

    private func stopAudioEngineOnly() {
        if let engine = audioEngine {
            if engine.isRunning {
                engine.stop()
            }
            if tapInstalled {
                engine.inputNode.removeTap(onBus: 0)
                tapInstalled = false
            }
        }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    private func tearDownAudioAndTask(cancelTask: Bool) {
        stopAudioEngineOnly()
        recognitionRequest?.endAudio()
        recognitionRequest = nil
        if cancelTask {
            recognitionTask?.cancel()
        }
        recognitionTask = nil
        audioEngine = nil
    }

    private func clearCallbacks() {
        activeTranscriptHandler = nil
        activeUpdateHandler = nil
        activeErrorHandler = nil
    }

    // MARK: - Nonisolated Audio & Speech Thread Bridges

    nonisolated private static func requestSpeechAuthorization() async -> SFSpeechRecognizerAuthorizationStatus {
        await withCheckedContinuation { continuation in
            SFSpeechRecognizer.requestAuthorization { status in
                continuation.resume(returning: status)
            }
        }
    }

    nonisolated private static func installAudioTap(
        on inputNode: AVAudioInputNode,
        format: AVAudioFormat,
        request: SFSpeechAudioBufferRecognitionRequest
    ) {
        inputNode.installTap(onBus: 0, bufferSize: 1_024, format: format) { buffer, _ in
            request.append(buffer)
        }
    }

    nonisolated private static func startRecognitionTask(
        recognizer: SFSpeechRecognizer,
        request: SFSpeechAudioBufferRecognitionRequest,
        onEvent: @escaping @Sendable (
            _ transcript: String?,
            _ isFinal: Bool,
            _ hasError: Bool,
            _ errorDescription: String?
        ) -> Void
    ) -> SFSpeechRecognitionTask {
        recognizer.recognitionTask(with: request) { result, error in
            let transcript = result?.bestTranscription.formattedString
            let isFinal = result?.isFinal ?? false
            let hasError = (error != nil)
            let errorDescription = error?.localizedDescription
            onEvent(transcript, isFinal, hasError, errorDescription)
        }
    }
}

private extension SpeechDictationStatus {
    static func capabilityUnavailableStatus(strictOffline: Bool) -> SpeechDictationStatus {
        strictOffline ? .unsupportedOffline : .error
    }
}
