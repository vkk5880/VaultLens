<p align="center">
  <img src="public/icons/vaultlens.svg" alt="VaultLens Logo" width="84" height="84" />
</p>

<h1 align="center">VaultLens</h1>

<p align="center">
  <strong>Privacy-First Hybrid On-Device &amp; Sanitized Cloud AI Workspace</strong><br />
  Web PWA &bull; Chrome Extension (MV3) &bull; Android (Kotlin / Jetpack Compose) &bull; iOS (Swift 6 / SwiftUI)
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-10b981.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/Privacy-Zero--Knowledge%20AES--256--GCM-0f766e" alt="Zero-Knowledge Encryption" />
  <img src="https://img.shields.io/badge/AI-Gemini%20Nano%20%2B%20Firebase%20AI%20Logic-2563eb" alt="Hybrid AI" />
</p>

---

## Overview

**VaultLens** is a local-first knowledge base, encrypted vault, and hybrid AI assistant built across four native and web surfaces:

- **Device-Only by Default:** Runs local RAG retrieval, FTS5 search, deterministic CSV/DuckDB analytics, and on-device inference (Chrome Prompt API / Android AICore **Gemini Nano**, Apple **FoundationModels**) with zero network egress.
- **Explicit Sanitize & Cloud Consent:** Before any prompt or document excerpt reaches **Firebase AI Logic** (Gemini cloud models), deterministic secret/PII redaction runs locally and presents an exact outbound payload preview for approval.
- **Password-Protected AES-256-GCM Vault:** Sensitive notes and attachments are encrypted at rest with Argon2id / PBKDF2 key derivation and remain excluded from cloud context unless explicitly sanitized and confirmed.
- **Zero-Knowledge Cross-Device Sync:** Optional end-to-end encrypted Firestore sync (`ciphertext` + AEAD envelope metadata only) keeps Web, Chrome Extension, Android, and iOS workspaces in sync without exposing plaintext to the server.

---

## Demo Gallery & Visual Walkthrough

> **Full Video Walkthrough:** Watch the 2-minute end-to-end demo video in [`docs/media/android/vaultlens_android_demo.mp4`](docs/media/android/vaultlens_android_demo.mp4) (also see [`docs/demo.md`](docs/demo.md) and [`docs/android-demo.md`](docs/android-demo.md)).

<table>
  <tr>
    <td align="center" width="33%">
      <a href="docs/media/android/01_landing_hero.png">
        <img src="docs/media/android/01_landing_hero.png" alt="VaultLens Landing & Privacy Hero" width="100%" />
      </a>
      <br />
      <sub><strong>1. Privacy-First Landing</strong><br />Local-first onboarding &amp; trust posture</sub>
    </td>
    <td align="center" width="33%">
      <a href="docs/media/android/02_landing_rag_engine.png">
        <img src="docs/media/android/02_landing_rag_engine.png" alt="Private Local RAG Engine" width="100%" />
      </a>
      <br />
      <sub><strong>2. Private RAG Engine</strong><br />Sub-2ms local FTS5 indexing &amp; retrieval</sub>
    </td>
    <td align="center" width="33%">
      <a href="docs/media/android/03_landing_ecosystem.png">
        <img src="docs/media/android/03_landing_ecosystem.png" alt="4-Platform Ecosystem" width="100%" />
      </a>
      <br />
      <sub><strong>3. 4-Platform Ecosystem</strong><br />Web, Extension, Android &amp; iOS parity</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="33%">
      <a href="docs/media/android/04_chat_model_output.png">
        <img src="docs/media/android/04_chat_model_output.png" alt="Hybrid AI Chat & Grounded Citations" width="100%" />
      </a>
      <br />
      <sub><strong>4. Hybrid AI Chat</strong><br />Grounded answers, charts &amp; payload inspector</sub>
    </td>
    <td align="center" width="33%">
      <a href="docs/media/android/05_knowledge.png">
        <img src="docs/media/android/05_knowledge.png" alt="Local Knowledge Browser" width="100%" />
      </a>
      <br />
      <sub><strong>5. Knowledge Workspace</strong><br />Notes, PDFs, Office docs &amp; CSV datasets</sub>
    </td>
    <td align="center" width="33%">
      <a href="docs/media/android/06_vault.png">
        <img src="docs/media/android/06_vault.png" alt="AES-256-GCM Encrypted Vault" width="100%" />
      </a>
      <br />
      <sub><strong>6. Protected Vault</strong><br />AES-256-GCM hardware/passphrase isolation</sub>
    </td>
  </tr>
</table>

---

## How to Run & Test Each Platform

VaultLens works **100% offline out of the box** in `Device Only` mode without any cloud credentials. Cloud Gemini routing and E2EE sync are optional and enabled only when Firebase config templates are populated.

### 1. Web App (PWA — Root `/`)

**Prerequisites:** Node.js `>= 22` (`.nvmrc` specifies Node 24) and npm.

```bash
# 1. Install dependencies
npm ci

# 2. (Optional) Configure Firebase for Cloud AI & E2EE Sync
cp .env.example .env.local
# Leave .env.local blank to run strictly in offline Device-Only mode,
# or fill VITE_FIREBASE_* values from your Firebase Web App settings.

# 3. Start local dev server (http://localhost:5173)
npm run dev
```

**Automated Web Tests:**

```bash
# Lint & TypeScript strict typecheck
npm run lint
npm run typecheck

# Unit test suite (Vitest — 200+ test files across crypto, RAG, policy, UI & AI routing)
npx vitest run

# Cross-module & storage recovery integration suite
npm run test:integration

# Production PWA build & preview
npm run build && npm run preview

# Firestore zero-trust security rules test (requires Firebase Emulator CLI + Java)
npm run test:rules

# Playwright end-to-end browser suite
npm run test:e2e
```

**Manual Web Smoke Test:**
1. Open `http://localhost:5173` and complete or skip the setup wizard in **Device Only** mode.
2. Create a Markdown note and import a CSV file in **Knowledge**, then ask a question in **Chat** — verify grounded citations and zero outbound AI network requests in DevTools.
3. Move a sensitive note into **Vault**, lock/unlock with your passphrase, and test **Sanitize & Cloud** mode to inspect the redacted outbound preview dialog before any cloud send.

---

### 2. Chrome Extension (Manifest V3 — `extension/`)

The Chrome MV3 Extension provides a toolbar **Popup**, active-tab **Markdown & Table-to-CSV Clipper**, companion **Side Panel**, and full **Workspace Tab**.

```bash
# 1. Build deterministic MV3 extension bundle -> extension/dist & extension/dist-zip
node extension/scripts/build-extension.mjs

# 2. Run MV3 bundle security & Chrome Web Store policy guard
node extension/scripts/verify-mv3-bundle.mjs
```

**Load Unpacked in Chrome / Chromium:**
1. Open `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and select the generated `extension/dist` folder.
3. Pin **VaultLens** in the toolbar to test the **Popup**, **Side Panel**, and webpage selection/table clipping (`Alt+Shift+V` / context menu).

**Automated Extension Tests:**

```bash
# Strict TypeScript check for extension targets
npx tsc -p extension/tsconfig.json --noEmit

# Extension unit & MV3 release-gate suite (21 test files / 106 tests)
npx vitest run --config extension/vitest.config.ts

# Playwright Chromium MV3 extension E2E lifecycle tests
npx playwright test --config extension/playwright.extension.config.ts
```

*(See [`extension/README.md`](extension/README.md) for full MV3 architecture details.)*

---

### 3. Android App (Kotlin & Jetpack Compose — `android/`)

**Prerequisites:** JDK 17+ and Android SDK (`compileSdk 35`, `minSdk 26`). Works without `google-services.json` in `Device Only` mode.

```bash
cd android

# 1. (Optional) Copy example Firebase config — or replace with your own Firebase Android config
cp app/google-services.json.example app/google-services.json

# 2. Run JVM unit tests across all modules (:app, :core:ai, :core:crypto, :core:policy, :core:storage, :core:sync, :core:tools, :core:ui)
./gradlew testDebugUnitTest

# 3. Assemble Debug APK (outputs to android/app/build/outputs/apk/debug/app-debug.apk)
./gradlew :app:assembleDebug

# 4. Run instrumentation & Compose UI tests on a connected device or emulator
./gradlew connectedDebugAndroidTest
```

**Manual Android Smoke Test:**
1. Install `android/app/build/outputs/apk/debug/app-debug.apk` on an Android emulator or physical device (Pixel / AICore devices unlock on-device Gemini Nano).
2. Walk through the Landing showcase -> Knowledge ingestion (camera OCR, PDF, CSV) -> Vault unlock -> Hybrid Chat & Execution Inspector.

*(See [`android/README.md`](android/README.md) and [`docs/android-demo.md`](docs/android-demo.md) for detailed Android instructions.)*

---

### 4. iOS App (Swift 6 & SwiftUI — `ios/`)

**Prerequisites:** macOS with Xcode 16+ (or Xcode 26+ for Apple `FoundationModels` on-device AI) and [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`).

```bash
# 1. Run pure Swift Package unit tests (Crypto, Policy, Storage FTS5, Hybrid AI, UI ViewModels)
swift test --package-path ios/Packages/VaultLensKit

# 2. Copy template Firebase plist (or supply your own Firebase iOS plist) & generate Xcode project
cp ios/Config/GoogleService-Info.plist.example ios/Config/GoogleService-Info.plist
cd ios && xcodegen generate

# 3. Build & test on iOS Simulator via xcodebuild
xcodebuild -project VaultLens.xcodeproj \
  -scheme VaultLens \
  -destination 'platform=iOS Simulator,name=iPhone 16' \
  CODE_SIGNING_ALLOWED=NO \
  build test
```

**Manual iOS Smoke Test:**
1. Open `ios/VaultLens.xcodeproj` in Xcode and run the `VaultLens` scheme on an iPhone or iPad simulator/device.
2. Create notes, attach PDFs/CSVs, test Swift Charts deterministic visualizations, lock/unlock the Keychain + AES-256-GCM Vault, and inspect redacted payloads in Hybrid Chat.

*(See [`ios/README.md`](ios/README.md) for full Swift module breakdown.)*

---

## Repository Structure

```text
.
├── src/                    # Web PWA application (React 19, TypeScript, Web Workers, Service Worker)
├── public/                 # Static PWA assets, icons, and web manifest
├── tests/                  # Web unit, integration, Firestore rules, capability & Playwright E2E tests
├── extension/              # Chrome Manifest V3 Extension (Popup, Side Panel, Content Clipper, Workspace)
├── android/                # Native Android multi-module app (Kotlin, Jetpack Compose, Room/SQLite FTS5, AICore)
├── ios/                    # Native iOS app & VaultLensKit Swift Package (Swift 6, SwiftUI, SQLite3 FTS5)
├── docs/                   # Demo guides (demo.md, android-demo.md) and walkthrough media
├── firestore.rules         # Zero-trust Firestore E2EE security rules
├── remoteconfig.template.json # Firebase Remote Config model & policy template
└── LICENSE                 # MIT License
```

---

## Security, Privacy & License

- **Privacy Architecture:** [`PRIVACY.md`](PRIVACY.md)
- **Security Policy & Vulnerability Reporting:** [`SECURITY.md`](SECURITY.md)
- **Third-Party Notices:** [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md)
- **License:** Released under the [MIT License](LICENSE).
