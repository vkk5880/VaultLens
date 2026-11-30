# VaultLens for iOS & iPadOS

Privacy-first **Hybrid AI Knowledge Vault** built natively for iOS & iPadOS with **SwiftUI (`@Observable`)**, **Firebase AI Logic (`firebase-ios-sdk` 13.2.0)**, **Apple `Swift Charts`**, **Apple `CryptoKit`**, **`SQLite3` FTS5**, **`PDFKit` + `Vision` OCR**, **`SFSpeechRecognizer`**, and **3-way byte-compatible E2EE Sync** with VaultLens Web & Android.

---

## Architecture (`ios/`)

All domain, cryptographic, storage, policy, AI, sync, and UI code lives in the modular Swift Package [`Packages/VaultLensKit/Package.swift`](Packages/VaultLensKit/Package.swift), with the thin iOS app shell generated deterministically via [`project.yml`](project.yml) (`XcodeGen`) so zero fragile `.pbxproj` UUID diffs exist in Git:

| Target | Responsibility |
|---|---|
| `VaultLensContracts` | Pure `Codable` + `Sendable` domain models, `RecordPolicy`, `OperationContext`, `SafeErrorCode`, and validated `RichResponseProposal` (`vaultlens-rich-v1`) |
| `VaultLensCrypto` | Web/Android byte-compatible `PBKDF2-HMAC-SHA256` (`600,000` iterations), `CryptoKit` `AES.GCM` envelopes & AAD arrays, `VaultSession` (`lockEpoch`), Keychain Face ID wrapper, and `.vaultlens.json` encrypted archive codec |
| `VaultLensPolicy` | Cold-boot `DeviceOnlyState` (`ON` by default, `0` egress), `NetworkAdmissionBroker`, `PolicyEvaluator`, `SafeContentPolicy`, `PublicQuestionGuard`, and 3-pass PII `RedactionEngine` |
| `VaultLensStorage` | Actor-isolated `SQLite3` canonical store, punctuation-safe FTS5 search index, persistent `chat_threads`/`chat_turns`, content-addressed `AttachmentBlobStore`, 4-stage `TierTransitionEngine`, and RAM-only `VaultRamSearchIndex` |
| `VaultLensTools` | Formula-safe `CsvDatasetParser`, exact `Foundation.Decimal` `DeterministicAnalyticsEngine`, `PDFKit` + `Vision` OCR `DocumentIngestor`, `SFSpeechRecognizer` `OfflineSpeechController`, and `BoundedToolRegistry` |
| `VaultLensAI` | `FirebaseAILogic` (`useLimitedUseAppCheckTokens: true`, Gemini 4 / 3.x allowlist, live `AsyncThrowingStream` streaming, multimodal `UIImage` vision, Google Search grounding), Apple `FoundationModels` on-device session (iOS 26+), `FirebaseRemoteConfig`, and `HybridChatOrchestrator` |
| `VaultLensSync` | `GoogleSignIn` + `FirebaseAuth`, `FirebaseFirestore` with `MemoryCacheSettings()` (zero offline disk queue) & atomic `runTransaction` companion `/operations/{opId}` receipts, deterministic `SyncWireCodec`, `NormalKeyStore`, and QR/JSON `RecoveryTransferCodec` |
| `VaultLensUI` | Expressive SwiftUI workspace (`VaultLensWorkspaceViewModel`, Safety-Green `Device Only Shield` header, `"Sent"` payload inspector, `Swift Charts` interactive scrubbers, native `Canvas` Mermaid diagrams, `ResponseDataTable`, `SheetResultExplorer`, `ArtifactWorkspace`, `KnowledgeBrowserScreen`, `MarkdownNoteEditorScreen`, `VaultScreen`, `SyncHubScreen`, `SettingsScreen`) |
| `VaultLensApp` | Safe initialization order (`AppCheck` provider factory -> `FirebaseApp.configure()` -> `@State` workspace container), `PrivacyScreenShield` capture protection, and instant `.inactive`/`.background` Vault auto-lock |

---

## Local Build & Firebase Configuration (`XcodeGen`)

Zero live Firebase credentials or debug tokens are committed to Git (`ios/Config/GoogleService-Info.plist` is gitignored).

1. From the repository root, copy the synthetic example configuration (or place your own Firebase iOS app's `GoogleService-Info.plist` for `com.vaultlens.ios` at `ios/Config/GoogleService-Info.plist`):
   ```bash
   cp ios/Config/GoogleService-Info.plist.example ios/Config/GoogleService-Info.plist
   ```
   *(If connecting your own Firebase project for Google Sign-In, also update the `REVERSED_CLIENT_ID` URL scheme in `ios/App/Info.plist`.)*
2. Generate `VaultLens.xcodeproj` using [`XcodeGen`](https://github.com/yonaskolb/XcodeGen) and build for Simulator:
   ```bash
   cd ios
   xcodegen generate --spec project.yml
   xcodebuild build-for-testing \
     -project VaultLens.xcodeproj \
     -scheme VaultLensApp \
     -destination "generic/platform=iOS Simulator" \
     CODE_SIGNING_ALLOWED=NO \
     CODE_SIGNING_REQUIRED=NO
   ```

---

## GitHub Actions Build & Gated Test Workflow (`.github/workflows/ios-ci.yml`)

CI targets `macos-26` (Xcode 26.2+, Swift 6.2.3+) via [`.github/workflows/ios-ci.yml`](../.github/workflows/ios-ci.yml) on pushes to `main` (`ios/**`, `.github/workflows/ios-ci.yml`), pull requests (`ios/**`), and manual `workflow_dispatch`:

1. **Build Verification (`build_only` — default on push/PR and `workflow_dispatch`):** Provisions `ios/Config/GoogleService-Info.plist` from `ios/Config/GoogleService-Info.plist.example` when absent, generates `VaultLens.xcodeproj` via `xcodegen`, resolves SPM packages, and runs `xcodebuild build-for-testing -destination "generic/platform=iOS Simulator" CODE_SIGNING_ALLOWED=NO` (full compilation check with zero Simulator boot).
2. **Full Simulator Test Suite (`workflow_dispatch` with `mode=build_and_test`):** Boots an iPhone Simulator, injects `APP_CHECK_DEBUG_TOKEN` from GitHub Secrets if configured, runs `xcodebuild test-without-building` across `VaultLensAppTests` and `VaultLensKit`, and uploads `.xcresult` bundles.
