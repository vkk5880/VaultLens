# Changelog

All notable changes to **VaultLens** are documented in this file.

## [0.1.0] - 2026-11-30

### Added
- **Multi-platform VaultLens ecosystem:** Unified monorepo containing the Web PWA (`/`), Chrome Manifest V3 Extension (`extension/`), native Android app (`android/`), and native iOS app (`ios/`).
- **Privacy-first hybrid AI routing:** Strict `Device Only` default with `Auto`, `Prefer Device`, `Sanitize & Cloud`, `Prefer Cloud`, and `Cloud Only` modes combining on-device inference (Chrome Gemini Nano, Android AICore Gemini Nano, Apple `FoundationModels`) with Firebase AI Logic (`GoogleAIBackend` + App Check) and Gemini Live voice support.
- **Reviewed cloud handoff (`Sanitize & Cloud`):** Client-side redaction, explicit payload inspection prior to network transmission, and local synthesis with private notes.
- **Private local RAG & workspace tools:** Durable IndexedDB storage, SQLite-Wasm FTS5 & MiniSearch lexical retrieval with exact source citations, Markdown CodeMirror editor, PDF/attachment ingestion, and zero-egress CSV analytics via DuckDB-Wasm.
- **Zero-knowledge Vault & opt-in encrypted sync:** Client-side AES-256-GCM encryption for Vault chats, notes, and attachments, automatic inactivity lock, encrypted backup export/restore, and independent opt-in ciphertext sync backed by restrictive Firestore security rules.
- **Deterministic verification suite:** Unit, integration, Firestore emulator rules, Playwright E2E, offline service-worker manifest verification, and lockfile license/script auditing.
