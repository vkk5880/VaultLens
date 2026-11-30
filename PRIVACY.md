# Privacy Notice

VaultLens is engineered as a **local-first, user-controlled workspace**. When self-hosting or deploying your own Firebase project, review your deployment settings and cloud provider terms alongside this notice.

## Core Privacy Principles

- **Local-first by default (`Device Only`):** VaultLens starts in `Device Only` mode. Application-initiated cloud inference and cloud sync remain paused unless you explicitly enable them.
- **On-device storage & AES-256-GCM Vault:**
  - **Normal workspace:** Notes, chats, and attachments are stored locally on your device (IndexedDB/OPFS on Web and Chrome Extension; app-private storage on Android and iOS).
  - **Protected Vault:** Vault records, titles, and local Vault attachments are encrypted client-side with **AES-256-GCM** using keys derived from your Vault password. Locking the Vault clears decrypted titles, previews, and active buffers from the UI.
- **Explicit cloud review (`Sanitize & Cloud` & Cloud modes):**
  - When `Device Only` is turned off, cloud requests use Firebase AI Logic configured for your project.
  - `Sanitize & Cloud` prepares a public-safe prompt locally and lets you inspect the exact text, context, and options before transmission. Once bytes are transmitted to a cloud provider, they are subject to your configured Google Cloud / Firebase terms and cannot be recalled by the client.
- **Zero-knowledge opt-in sync:**
  - Cloud sync for Normal and Vault workspaces starts **OFF** and requires explicit Google Sign-In plus independent opt-in.
  - Synced payloads are encrypted client-side before upload to Cloud Firestore; Vault passwords and raw encryption keys are never uploaded.
- **Platform & browser traffic:**
  - Operating-system or browser-managed model downloads (such as Chrome downloading Gemini Nano weights, Android AICore updates, or Apple `FoundationModels` assets) are governed by the respective platform vendor rather than application-level telemetry.
  - Application prompt/response body logging in telemetry is kept disabled.
- **Data portability & deletion:**
  - You can export encrypted backups and delete local records or synced remote ciphertext documents from **Settings**. Removing local browser or app data clears local storage, subject to standard OS/browser filesystem behavior.
