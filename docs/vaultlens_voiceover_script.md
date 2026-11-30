# VaultLens — Firebase Hybrid AI Hackathon (`#BuildHybridAI`) Demo Script & Storyboard

- **Unified Repository:** `/data/projects/fw` (Web PWA, Chrome MV3 Extension, Native Android, Native iOS & iPadOS)
- **Total Video Duration:** `2:51.26` (`171.26s` — strictly under the `3:00` / `180s` Devpost hard limit)
- **Resolution & Audio:** `1920×1080` Full HD (`30 fps`, H.264) + `48 kHz` Stereo AAC (`-16 LUFS` broadcast loudness) + burned-in English captions
- **Generated Deliverables (in `/data/projects/`):**
  - Full Narrated & Captioned Video: `/data/projects/vaultlens_hackathon_full_demo.mp4`
  - Standalone Master Voiceover Audio: `/data/projects/vaultlens_voiceover.mp3`
  - YouTube / Devpost Subtitle Track: `/data/projects/vaultlens_captions.srt`

---

## Exact Timed 9-Scene Script (`0:00` – `2:51`)

### Scene 1 (`0:00 – 0:19` · `19.00s`) — Problem Hook & 4-Platform Ecosystem Intro
- **On-Screen Visual:** VaultLens Hero Shield + 4-Platform Ecosystem Grid (Web PWA, Chrome MV3 Extension, Native Android, Native iOS & iPadOS) + Firebase AI Logic Hybrid SDK & App Check badges.
- **Voiceover:**
  > "Professionals manage sensitive notes, receipts, spreadsheets, and secrets daily—yet most AI tools force a painful choice: upload private files to the cloud, or get no AI at all. Meet VaultLens: a local-first Hybrid AI workspace across Web, Chrome Extension, Android, and iOS."

### Scene 2 (`0:19 – 0:36` · `16.99s`) — Hybrid AI & Private RAG Architecture
- **On-Screen Visual:** Live VaultLens architecture walkthrough (`Two AI engines. One workspace: Gemini Nano On-device <-> Gemini Cloud With approval`, `Private RAG Engine`, `Protected Vault`, `Private Analytics`, `AI Voice`).
- **Voiceover:**
  > "Built for the Firebase Hybrid AI Hackathon, VaultLens pairs on-device Gemini Nano and Apple Foundation Models with cloud Gemini through the Firebase AI Logic Hybrid SDK. Every app cold-boots in Device-Only mode with zero login wall and zero unapproved network traffic."

### Scene 3 (`0:36 – 0:56` · `20.20s`) — Platform 1A: Web PWA Cold Boot, 4-Mode Router & Local Analytics
- **On-Screen Visual:** Live React 19 Web PWA cold boot (`Device Only active`, `Vault locked`, 6-section workspace) opening the 4-mode Firebase AI Logic Routing Menu (`Auto (Prefer On-Device)`, `On-Device Only (Nano 4)`, `Prefer Cloud`, `Cloud Only`).
- **Voiceover:**
  > "First, our React 19 Web PWA on Firebase Hosting opens offline in IndexedDB with Device-Only active and the Vault locked. Firebase AI Logic's four-mode router prefers Gemini Nano 4 locally, while SQLite-Wasm powers cited RAG and DuckDB-Wasm computes exact BigInt CSV analytics offline."

### Scene 4 (`0:56 – 1:13` · `17.21s`) — Platform 1B: Web PWA Approved Cloud Execution, Artifacts & Dark Mode
- **On-Screen Visual:** Live Web PWA (`Online session permitted · Review required`) streaming a WebCrypto `AES-256-GCM` TypeScript artifact saved locally in IndexedDB, `Execution inspector` badge, and switching smoothly into Dark Mode with `Device Only active` restored.
- **Voiceover:**
  > "When cloud reasoning or code generation is needed, an approved session dispatches via Firebase AI Logic with reCAPTCHA Enterprise App Check. Rich Markdown and code artifacts save locally in IndexedDB, with dark mode, a live Execution Inspector, and one-click return to Device-Only."

### Scene 5 (`1:13 – 1:33` · `20.03s`) — Platform 2: Chrome Manifest V3 Extension Side Panel & Web Clipper
- **On-Screen Visual:** Live Chrome MV3 Extension Side Panel switching from `Device Only` (`Nano 4 On-Device`) to `Hybrid Ready` (`Auto Hybrid`), streaming a summary with live runtime provenance badge (`IN_CLOUD · PREFER_ON_DEVICE · 901 ms`) and `Save to Notes` beside the full Web Studio.
- **Voiceover:**
  > "Second, our Manifest V3 Chrome Extension works beside any webpage. Its on-demand clipper captures selections, articles, and HTML tables as formula-safe CSVs, while the Side Panel switches from Device-Only to Auto Hybrid—showing live runtime provenance, millisecond latency, and Save to Notes."

### Scene 6 (`1:33 – 1:53` · `19.47s`) — Platform 3A: Native Android Adaptive Studio, Charts & Multimodal AI
- **On-Screen Visual:** Live Native Kotlin & Jetpack Compose Material 3 Adaptive workspace showing interactive Canvas Bar Charts & Tables, `Allow Protected Docs (Local AI)`, `Thinking: Fast`, `Sent (1)` trace inspector, multimodal camera/file/mic/Live Voice composer, and live prompt dispatch.
- **Voiceover:**
  > "Third, our native Kotlin and Jetpack Compose Android app offers an adaptive Material 3 studio for phones, tablets, and foldables. Pairing Android AICore Gemini Nano with Gemini Cloud and Play Integrity App Check, it supports camera OCR, offline voice, exact BigDecimal charts, and Live audio."

### Scene 7 (`1:53 – 2:14` · `20.99s`) — Platform 3B: Android Sub-2ms Knowledge RAG, Biometric Vault & Sync Hub
- **On-Screen Visual:** Live Android `Knowledge Corpus` (`Instant Local AI Ready`, sub-2ms FTS5 search), `Sealed Vault` (`Sealed by default`, passphrase & Android KeyStore Biometric unlock), and `Settings & Privacy Controls` (`Device Only Shield`, `Execution Inspector`, `Local Backup`, `Encrypted Cloud Sync`).
- **Voiceover:**
  > "In Android's Knowledge Corpus, Room and SQLite FTS5 index local files in under two milliseconds with Cloud-Eligible or Local-Only policies. Secrets stay inside an AES-256-GCM Vault with KeyStore biometrics, RAM-only search, and automatic FLAG-SECURE screenshot protection, plus an Encrypted Sync Hub."

### Scene 8 (`2:14 – 2:38` · `24.23s`) — Platform 4: Native iOS & iPadOS App + 3-Pass `Sanitize & Cloud` & E2EE Sync
- **On-Screen Visual:** Part A — Native Swift 6.2 & SwiftUI iPhone/iPad workspace showcase (`VaultLensKit`, `FirebaseAILogic` + App Attest + Apple `FoundationModels`, Vision OCR, `Swift Charts`, Face ID `CryptoKit` Vault, `PrivacyScreenShield`). Part B — 3-Pass `Sanitize & Cloud` Redaction Gate (`CANARY-PRIVATE-FIELD-441` scrubbed locally before approval) + 4-Platform `PBKDF2-HMAC-SHA256` (`600k` iter) `AES-256-GCM` Firestore ciphertext sync.
- **Voiceover:**
  > "Fourth, our native Swift 6.2 and SwiftUI app for iOS and iPadOS combines Firebase AI Logic and App Attest with Apple Foundation Models, Vision OCR, Swift Charts, and Face ID Vault protection. Everywhere, our three-pass Sanitize-and-Cloud gate strips PII before cloud approval, while PBKDF2 and AES-256-GCM sync ciphertext via Firestore."

### Scene 9 (`2:38 – 2:51` · `13.13s`) — Unified 4-Platform Finale Card
- **On-Screen Visual:** Finale summary card displaying all 4 native surfaces in `/fw`, `0 B` unapproved cloud egress, real `ON_DEVICE` + `IN_CLOUD` provenance, `AES-256-GCM` Vault & E2EE sync, and MIT open-source badge.
- **Voiceover:**
  > "One privacy contract. Four native platforms. Verified on-device and cloud hybrid intelligence powered by Firebase AI Logic. VaultLens: private by design, powerful by choice. Thank you for watching."
