# VaultLens

**Privacy-first hybrid AI workspace for notes, documents, spreadsheets, and encrypted knowledge across Web, Android, iOS, and Chrome Extension.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)

VaultLens lets field teams, researchers, and privacy-conscious individuals capture notes, analyze PDFs and CSV spreadsheets, search personal knowledge bases, and run AI workflows **locally on-device first**—with an explicit, human-reviewed **Sanitize & Cloud** handoff whenever cloud reasoning is needed.

---

## Multi-Platform Monorepo

| Platform | Path | Stack & On-Device / Cloud Engines |
| --- | --- | --- |
| **Web PWA** | [`/`](./src) | React 19, TypeScript, Vite, Chrome Built-in **Gemini Nano** (`LanguageModel` Prompt API) + **Firebase AI Logic** (`GoogleAIBackend` + App Check), Dexie IndexedDB, SQLite-Wasm FTS5, DuckDB-Wasm CSV analytics, WebCrypto AES-256-GCM |
| **Chrome Extension** | [`extension/`](./extension) | Manifest V3 side-panel & context capture workspace, Chrome Built-in **Gemini Nano** + **Firebase AI Logic**, page/selection ingestion into private local RAG & AES-256-GCM Vault |
| **Android** | [`android/`](./android) | Native Kotlin & Jetpack Compose, Android AICore **Gemini Nano** on-device + **Firebase AI Logic** cloud models, local FTS/RAG pipeline, AES-256-GCM Vault & encrypted sync ([visual tour](./docs/android-demo.md)) |
| **iOS** | [`ios/`](./ios) | Native Swift & SwiftUI, Apple **`FoundationModels`** on-device inference + **Firebase AI Logic** cloud models, local RAG & citation engine, CryptoKit AES-256-GCM Vault & encrypted sync |

---

## Core Architecture & Privacy Model

### 1. Strict Local-First Default (`Device Only`)
- **Zero unapproved egress:** `Device Only` starts **ON** across platforms. Outbound cloud inference and sync calls are blocked at the policy layer until explicitly enabled by the user.
- **On-device intelligence:** Supported devices run summarization, structured field extraction, classification, and Q&A locally via Chrome Gemini Nano, Android AICore Gemini Nano, or Apple `FoundationModels`.

### 2. Transparent Hybrid Routing & Reviewed Cloud Handoff
When `Device Only` is turned off, users control every request through five explicit routing modes:
- **Auto** / **Prefer Device** / **Prefer Cloud** — Policy-aware routing between local and cloud models with real-time execution badges (`ON_DEVICE` vs `IN_CLOUD`).
- **Sanitize & Cloud** — Prepares a redacted, public-only prompt on the device, strips private identifiers, and presents an exact payload diff for human approval before anything leaves the device, then synthesizes the cloud answer with private context locally.
- **Cloud Only** — Sends explicitly approved requests to Firebase AI Logic protected by Firebase App Check.

### 3. Private Local RAG & Deterministic Spreadsheet Analytics
- **Citation-backed retrieval:** Full-text lexical search (SQLite-Wasm FTS5 / MiniSearch on Web; native local indexes on mobile/extension) and optional local embeddings retrieve exact source passages and offsets without uploading documents.
- **Zero-egress CSV analytics:** On Web, tabular CSV files are analyzed inside an isolated **DuckDB-Wasm** worker—models propose bounded calculations while DuckDB computes exact totals and charts locally.

### 4. Zero-Knowledge AES-256-GCM Vault & Encrypted Sync
- **Protected Vault:** Sensitive chats, notes, titles, and attachments are encrypted client-side with **AES-256-GCM** using keys derived from the user's Vault password. Locking the Vault immediately clears decrypted titles, previews, and editor buffers from memory.
- **Opt-in ciphertext sync:** Normal and Vault sync start **OFF** and are controlled independently. When enabled with Google Sign-In, records are encrypted on the client before reaching Cloud Firestore (enforced by [`firestore.rules`](./firestore.rules)); passwords and raw keys never leave the device.

---

## Quickstart (Web PWA)

### Prerequisites
- **Node.js `24.22.3` LTS** and **npm `11.19.1`** (pinned in [`.nvmrc`](./.nvmrc) and [`package.json`](./package.json))
- **Java 21+** (only required when running local Firebase Firestore/Auth emulator rule tests)
- **Desktop Chrome `>=139`** (optional, for physical on-device Gemini Nano Prompt API execution)

### 1. Install Dependencies
```bash
npm ci
```

### 2. Configure Environment (Optional for Cloud / Sync)
VaultLens runs offline out of the box with zero Firebase credentials. To enable Firebase AI Logic or encrypted Firestore sync locally:
```bash
cp .env.example .env.local
cp .firebaserc.example .firebaserc
```
Populate `.env.local` with your public Firebase Web App configuration (`VITE_FIREBASE_*`). Never place service-account private keys or production secrets in `.env.local`.

### 3. Start the Development Server
```bash
npm run dev
```
Open `http://localhost:3000` in your browser.

### Platform Subprojects
- **Chrome Extension (`extension/`):** `npm --prefix extension ci && npm --prefix extension run build` (load `extension/dist` as an unpacked Manifest V3 extension in `chrome://extensions`).
- **Android (`android/`):** Copy `android/app/google-services.json.example` (if using Firebase) and build with `./gradlew assembleDebug` inside `android/`.
- **iOS (`ios/`):** Copy `ios/VaultLens/GoogleService-Info.plist.example` (if using Firebase) and open the Swift package / Xcode project inside `ios/`.

---

## Verification & Testing

Run the Web verification suite from the repository root:

```bash
# Static analysis & typechecking
npm run lint
npm run typecheck

# Unit & integration suites (Vitest)
npm test
npm run test:integration

# Dependency license & install-script audit
node tests/integration/dependency-review.mjs

# Firestore security rules suite (requires Firebase Emulators + Java 21)
npm run test:rules

# Production PWA bundle & offline asset manifest build
npm run build

# End-to-end Chromium suite (Playwright)
npm run test:e2e -- --project=chromium
```

---

## Documentation

- [Web Demo & Walkthrough Guide](./docs/demo.md)
- [Android Demo & Visual Tour](./docs/android-demo.md)
- [Privacy Notice](./PRIVACY.md)
- [Security Policy](./SECURITY.md)
- [Third-Party Notices](./THIRD_PARTY_NOTICES.md)
- [Changelog](./CHANGELOG.md)

---

## License

Released under the [MIT License](./LICENSE). Copyright (c) 2026 vkk5880.
