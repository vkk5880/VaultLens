# VaultLens for iOS & iPadOS (`ios` Branch)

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

## GitHub Actions Build & Gated Test Workflow

> [!IMPORTANT]
> **Temporary Normal-Directory Staging ([`ios/ci/ios-ci.yml`](ci/ios-ci.yml)):**
> Because the current GitHub fine-grained Personal Access Token did not yet include **`Workflows: Read and write`** permission (`refusing to allow a Personal Access Token to create or update workflow .github/workflows/ios-ci.yml without workflow scope`), the GitHub Actions workflow is temporarily stored in the normal directory [`ios/ci/ios-ci.yml`](ci/ios-ci.yml) (with full activation instructions in [`ios/ci/README.md`](ci/README.md)).
> Once **`Workflows: Read and write`** (and **`Actions: Read and write`**) is enabled on the token — and only after owner approval — copy `ios/ci/ios-ci.yml` to `.github/workflows/ios-ci.yml` to run the gated build/test pipeline.

CI targets `macos-26` (Xcode 26.6, Swift 6.2.3+) and uses **`workflow_dispatch` only** (never runs automatically on push/PR):

1. **Build Only (`mode=build_only`):** Generates `VaultLens.xcodeproj` via `xcodegen`, resolves SPM packages, and runs `xcodebuild build-for-testing -destination "generic/platform=iOS Simulator" CODE_SIGNING_ALLOWED=NO` (100% compilation check with **zero Simulator boot and zero test execution**).
2. **Build & Test (`mode=build_and_test` — requires explicit owner approval):** Boots a pinned iPhone Simulator, injects `APP_CHECK_DEBUG_TOKEN` from GitHub Secrets if configured, runs `xcodebuild test-without-building`, and uploads `.xcresult` artifacts.
