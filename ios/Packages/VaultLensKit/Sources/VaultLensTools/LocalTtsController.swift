import AVFoundation
import Foundation
import Observation

/// Privacy-governed offline read-aloud text-to-speech controller backed by native `AVSpeechSynthesizer`.
/// Synthesizes cleaned assistant responses strictly on-device with zero network egress.
@MainActor
@Observable
public final class LocalTtsController: NSObject {
    public private(set) var isSpeaking: Bool = false
    public private(set) var activeTurnId: String? = nil

    @ObservationIgnored
    private let synthesizer: AVSpeechSynthesizer = AVSpeechSynthesizer()

    @ObservationIgnored
    private var activeUtteranceID: ObjectIdentifier? = nil

    public override init() {
        super.init()
        synthesizer.delegate = self
    }

    // MARK: - Playback Controls

    /// Stops any active utterance, strips Markdown/rich-block syntax from `markdown`, selects a local voice,
    /// and speaks the cleaned text on-device via `AVSpeechSynthesizer`.
    public func speak(turnId: String, markdown: String) {
        if synthesizer.isSpeaking || synthesizer.isPaused || isSpeaking {
            synthesizer.stopSpeaking(at: .immediate)
        }
        activeUtteranceID = nil
        isSpeaking = false
        activeTurnId = nil

        let cleanedText = Self.stripMarkdownForSpeech(markdown)
        guard !cleanedText.isEmpty else {
            deactivateAudioSessionIfIdle()
            return
        }

        configurePlaybackAudioSession()

        let utterance = AVSpeechUtterance(string: cleanedText)
        utterance.voice = Self.resolveLocalVoice()
        utterance.rate = AVSpeechUtteranceDefaultSpeechRate

        let utteranceID = ObjectIdentifier(utterance)
        activeUtteranceID = utteranceID
        activeTurnId = turnId
        isSpeaking = true
        synthesizer.speak(utterance)
    }

    /// Toggles read-aloud playback for a given assistant turn: stops immediately if `turnId` is already speaking,
    /// otherwise begins speaking `markdown` for `turnId`.
    public func toggleSpeak(turnId: String, markdown: String) {
        if isSpeaking && activeTurnId == turnId {
            stop()
        } else {
            speak(turnId: turnId, markdown: markdown)
        }
    }

    /// Immediately stops any in-progress speech synthesis and resets active turn state.
    public func stop() {
        activeUtteranceID = nil
        synthesizer.stopSpeaking(at: .immediate)
        isSpeaking = false
        activeTurnId = nil
        deactivateAudioSessionIfIdle()
    }

    // MARK: - Markdown Speech Sanitization

    /// Cleans assistant Markdown and structured `vaultlens-rich-v1` blocks into natural plain text for TTS,
    /// truncating safely at `maxChars` extended grapheme cluster (`Character`) boundary.
    nonisolated public static func stripMarkdownForSpeech(_ markdown: String, maxChars: Int = 3900) -> String {
        guard maxChars > 0, !markdown.isEmpty else {
            return ""
        }

        var text = markdown
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")

        // 1. Remove fenced `vaultlens-rich-v1` structured UI payloads (closed or unclosed).
        text = replaceRegex(
            in: text,
            pattern: "(?:```|~~~)\\s*vaultlens-rich-v1\\b[\\s\\S]*?(?:```|~~~|\\z)",
            options: [.caseInsensitive],
            with: " "
        )

        // 2. Remove remaining fenced code blocks so raw code syntax is not read character-by-character.
        text = replaceRegex(
            in: text,
            pattern: "(?:```|~~~)[^\\n`~]*\\n?[\\s\\S]*?(?:```|~~~|\\z)",
            with: " "
        )

        // 3. Strip HTML comments.
        text = replaceRegex(
            in: text,
            pattern: "<!--[\\s\\S]*?(?:-->|\\z)",
            with: " "
        )

        // 4. Convert Markdown images `![alt](url)` -> `alt` and inline links `[label](url)` -> `label`.
        text = replaceRegex(
            in: text,
            pattern: "!\\[([^\\]]*)\\]\\((?:[^()]+|\\([^()]*\\))*\\)",
            with: "$1"
        )
        text = replaceRegex(
            in: text,
            pattern: "\\[([^\\]]+)\\]\\((?:[^()]+|\\([^()]*\\))*\\)",
            with: "$1"
        )

        // 5. Remove reference-link definitions and unwrap reference links `[label][ref]` -> `label`.
        text = replaceRegex(
            in: text,
            pattern: "^\\s*\\[[^\\]]+\\]:\\s*\\S+.*$",
            options: [.anchorsMatchLines],
            with: " "
        )
        text = replaceRegex(
            in: text,
            pattern: "\\[([^\\]]+)\\]\\[[^\\]]*\\]",
            with: "$1"
        )

        // 6. Strip bracketed autolinks (`<https://...>` / `<mailto:...>`).
        text = replaceRegex(
            in: text,
            pattern: "<(?:https?|mailto):[^>\\s]+>",
            options: [.caseInsensitive],
            with: " "
        )

        // 7. Strip inline HTML formatting tags cleanly without inserting spaces before punctuation,
        //    then strip block/remaining HTML tags with a space separator.
        text = replaceRegex(
            in: text,
            pattern: "</?(?:b|strong|i|em|u|s|del|ins|mark|small|sub|sup|span|code|kbd|samp|var|a)(?:\\s+[^<>]*?)?>",
            options: [.caseInsensitive],
            with: ""
        )
        text = replaceRegex(
            in: text,
            pattern: "</?[A-Za-z][A-Za-z0-9:-]*(?:\\s+[^<>]*?)?>",
            with: " "
        )

        // 8. Unwrap inline code spans (`label` -> label).
        text = replaceRegex(
            in: text,
            pattern: "`+([^`]+)`+",
            with: "$1"
        )

        // 9. Strip block-level Markdown markers (rules, table dividers, headings, blockquotes, list markers, pipes).
        text = replaceRegex(
            in: text,
            pattern: "^\\s*(?:[-*_]\\s*){3,}$",
            options: [.anchorsMatchLines],
            with: " "
        )
        text = replaceRegex(
            in: text,
            pattern: "^\\s*\\|?(?:\\s*:?-{2,}:?\\s*\\|)+\\s*:?-{2,}:?\\s*\\|?\\s*$",
            options: [.anchorsMatchLines],
            with: " "
        )
        text = replaceRegex(
            in: text,
            pattern: "^\\s*#{1,6}(?:\\s+|$)",
            options: [.anchorsMatchLines],
            with: ""
        )
        text = replaceRegex(
            in: text,
            pattern: "^\\s*(?:>\\s*)+",
            options: [.anchorsMatchLines],
            with: ""
        )
        text = replaceRegex(
            in: text,
            pattern: "^\\s*[-*+]\\s+\\[[ xX]\\]\\s+",
            options: [.anchorsMatchLines],
            with: ""
        )
        text = replaceRegex(
            in: text,
            pattern: "^\\s*[-*+]\\s+",
            options: [.anchorsMatchLines],
            with: ""
        )
        text = text.replacingOccurrences(of: "|", with: " ")

        // 10. Unwrap paired inline emphasis/strikethrough markers (two passes handle nested combinations).
        for _ in 0..<2 {
            text = replaceRegex(in: text, pattern: "\\*\\*\\*([^*]+)\\*\\*\\*", with: "$1")
            text = replaceRegex(in: text, pattern: "___([^_]+)___", with: "$1")
            text = replaceRegex(in: text, pattern: "\\*\\*([^*]+)\\*\\*", with: "$1")
            text = replaceRegex(in: text, pattern: "__([^_]+)__", with: "$1")
            text = replaceRegex(in: text, pattern: "~~([^~]+)~~", with: "$1")
            text = replaceRegex(in: text, pattern: "\\*([^*]+)\\*", with: "$1")
            text = replaceRegex(in: text, pattern: "~([^~]+)~", with: "$1")
            text = replaceRegex(
                in: text,
                pattern: "(?<![\\p{L}\\p{N}])_([^_]+)_(?![\\p{L}\\p{N}])",
                with: "$1"
            )
        }

        // Strip any remaining stray formatting markers (`*`, `~`, backticks, and boundary underscores).
        text = replaceRegex(in: text, pattern: "[*~`]+", with: "")
        text = replaceRegex(
            in: text,
            pattern: "(?<![\\p{L}\\p{N}])_+|_+(?![\\p{L}\\p{N}])",
            with: ""
        )

        // 11. Decode common HTML character entities.
        text = text
            .replacingOccurrences(of: "&nbsp;", with: " ")
            .replacingOccurrences(of: "&amp;", with: "&")
            .replacingOccurrences(of: "&lt;", with: "<")
            .replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&quot;", with: "\"")
            .replacingOccurrences(of: "&#39;", with: "'")

        // 12. Collapse excess whitespace and trim.
        let cleaned = replaceRegex(in: text, pattern: "\\s+", with: " ")
            .trimmingCharacters(in: .whitespacesAndNewlines)

        guard !cleaned.isEmpty else {
            return ""
        }

        if cleaned.count <= maxChars {
            return cleaned
        }

        return String(cleaned.prefix(maxChars))
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: - Internal Helpers

    private func handleUtteranceEnded(_ utteranceID: ObjectIdentifier) {
        guard activeUtteranceID == utteranceID else {
            return
        }
        activeUtteranceID = nil
        isSpeaking = false
        activeTurnId = nil
        deactivateAudioSessionIfIdle()
    }

    private func configurePlaybackAudioSession() {
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
        try? session.setActive(true)
    }

    private func deactivateAudioSessionIfIdle() {
        guard !isSpeaking else { return }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    nonisolated private static func resolveLocalVoice(
        locale: Locale = .autoupdatingCurrent
    ) -> AVSpeechSynthesisVoice? {
        let rawIdentifier = locale.identifier
        if let voice = AVSpeechSynthesisVoice(language: rawIdentifier) {
            return voice
        }

        let bcp47Identifier = rawIdentifier.replacingOccurrences(of: "_", with: "-")
        if bcp47Identifier != rawIdentifier,
           let voice = AVSpeechSynthesisVoice(language: bcp47Identifier) {
            return voice
        }

        if let languageCode = locale.language.languageCode?.identifier,
           let voice = AVSpeechSynthesisVoice(language: languageCode) {
            return voice
        }

        if let voice = AVSpeechSynthesisVoice(language: AVSpeechSynthesisVoice.currentLanguageCode()) {
            return voice
        }

        return AVSpeechSynthesisVoice(language: "en-US")
            ?? AVSpeechSynthesisVoice.speechVoices().first
    }

    nonisolated private static func replaceRegex(
        in input: String,
        pattern: String,
        options: NSRegularExpression.Options = [],
        with template: String
    ) -> String {
        guard let regex = try? NSRegularExpression(pattern: pattern, options: options) else {
            return input
        }
        let range = NSRange(input.startIndex..<input.endIndex, in: input)
        return regex.stringByReplacingMatches(in: input, options: [], range: range, withTemplate: template)
    }
}

// MARK: - AVSpeechSynthesizerDelegate

extension LocalTtsController: AVSpeechSynthesizerDelegate {
    nonisolated public func speechSynthesizer(
        _ synthesizer: AVSpeechSynthesizer,
        didFinish utterance: AVSpeechUtterance
    ) {
        let utteranceID = ObjectIdentifier(utterance)
        Task { @MainActor [weak self] in
            self?.handleUtteranceEnded(utteranceID)
        }
    }

    nonisolated public func speechSynthesizer(
        _ synthesizer: AVSpeechSynthesizer,
        didCancel utterance: AVSpeechUtterance
    ) {
        let utteranceID = ObjectIdentifier(utterance)
        Task { @MainActor [weak self] in
            self?.handleUtteranceEnded(utteranceID)
        }
    }
}
