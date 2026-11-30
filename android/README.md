# VaultLens Android

Privacy-first hybrid local+cloud personal knowledge and encrypted vault companion app for Android (`minSdk 26`, `compileSdk 36`, `targetSdk 36`).

## Architecture & Module Map

- `:app` — Application bootstrap (`VaultLensApplication`), Variant App Check selector (`debug` vs `PlayIntegrity`), Firebase initialization guard (`FirebaseConfigValidator`), end-to-end differential & fault tests.
- `:core:contracts` — Pure JVM Kotlin models, canonical serialization (`OperationContext`, `ExecutionOutcome`, `RecordMetadata`, `StorageTier`).
- `:core:crypto` — `AES-256-GCM` & `PBKDF2-HMAC-SHA256` (`600,000` iterations) key envelopes, byte-for-byte WebCrypto parity, `VaultSession` timed auto-lock & memory zeroization, bounded `2^24` key invocation budget.
- `:core:storage` — Canonical Room database, separate `normal_fts` / `normal_cloud_fts` FTS5 virtual tables, volatile `VaultRamSearchIndex`, crash-recoverable staged `TierTransitionEngine` (`FENCED -> STAGED -> COMMITTED -> CLEANED`).
- `:core:policy` — Default-ON `DeviceOnlyStore` (`STRICT_READY`), monotonic `PolicyEpochStore`, `NetworkAdmissionBroker` (`ScopedEffect` minting & epoch fencing), `SafeContentPolicy`.
- `:core:tools` — Bounded PDF (`pdfbox-android`) / text ingestor, exact `BigDecimal` CSV deterministic analytics, `BoundedToolRegistry`, gate-enforced `OfflineSpeechController`.
- `:core:ai` — `NanoReadinessManager`, `HybridInferenceAdapter`, pure `RoutePolicyEngine`, `RedactionReviewSession` + `PublicQuestionGuard`, `HybridChatOrchestrator`, gate-enforced `GroundedCloudAdapter` & `LiveVoiceSessionController`.
- `:core:sync` — Google Credential identity scope binding, `SyncWireCodec` & `SyncCrypto` (WebCrypto parity), `DurableSyncOutbox`, `FirestoreSyncStore` (`MemoryCacheSettings`, `Source.SERVER` receipt reconciliation), `SyncEngine`.
- `:core:ui` — Material 3 Expressive adaptive shell (`VaultLensAdaptiveShell`), high-contrast semantic trust palette (`TrustColors`), `FLAG_SECURE` window lifecycle coordinator, inert `SafeMarkdownBlock`, Canvas `DeterministicChartCard`.

## Reproducible Local Build & Verification

Prerequisites:
- JDK 21 (`JAVA_HOME`)
- Android SDK (`platforms;android-36`, `build-tools;36.0.0`, `platform-tools`) at `ANDROID_HOME`
- Gradle 8.13 wrapper (`android/gradlew`)

Run unit tests, Android Lint, and APK builds (cold offline builds succeed without `google-services.json`):

```bash
cd android
./gradlew testDebugUnitTest lintDebug assembleDebug --no-daemon
./gradlew lintRelease assembleRelease --no-daemon
```

## Firebase & App Check Configuration (Bring Your Own Dev Project)

Zero live Firebase project credentials, `google-services.json`, or App Check debug tokens are committed to Git. For quick local builds with synthetic demo placeholders, copy the example config from `android/`:

```bash
cp app/google-services.json.example app/google-services.json
```

To connect your own Firebase development project:

1. Authenticate Firebase CLI and provision your dev project:
   ```bash
   firebase login
   firebase init ailogic
   ```
2. Download your Android app's `google-services.json` (package `com.vaultlens.android`, SHA-1/SHA-256 registered in Firebase Console) into `android/app/google-services.json` (gitignored).
3. Debug builds use `DebugAppCheckProviderFactory` (provide optional `APP_CHECK_DEBUG_TOKEN` in gitignored `android/local.properties`, never in `release`).
4. Release builds force `PlayIntegrityAppCheckProviderFactory` and clear `firebaseAppCheckDebugSecret` (`""`).

## Hardware & Feature Gate Disclosures

- **Gemini Nano / AICore Offline (`ONLY_ON_DEVICE`)**: Verified on supported Pixel/AICore devices via `PhysicalHybridAcceptanceTest` / `HybridCapabilityProbeTest`. Unsupported devices and emulators gracefully fall back to deterministic local FTS5 search (`Device Only`) or explicit user-approved Cloud Hybrid mode — never mock-fabricated as `ON_DEVICE`.
- **Disabled-by-Default P1 Features**:
  - Multi-device Firestore ciphertext sync (`SyncEngine.syncReleaseEnabled = false`) stays off by default until Firebase configuration and cross-device security rules verification are enabled on target devices.
  - Offline Speech Dictation (`OfflineSpeechController.speechGateEnabled = false`), Cloud Search Grounding (`GroundedCloudAdapter.groundingGateEnabled = false`), and Live Voice (`LiveVoiceSessionController.liveGateEnabled = false`) remain disabled pending device/origin qualification.
