# VaultLens Chrome Extension (MV3)

A privacy-first, local-first hybrid AI workspace, active-tab webpage clipper, DuckDB-WASM CSV table analyzer, and AES-256-GCM encrypted password vault packaged as a Manifest V3 Chrome extension.

---

## 1. Architecture Overview

The extension lives strictly under `/extension/` and reuses **`~90%` of its domain logic, cryptography, IndexedDB persistence, analytics workers, and React 19 UI directly from `@web/*` (`../src/*`)** without duplicating core modules or modifying `/src/`, `/android/`, or `/package.json`.

### Core Surfaces & Runtime Modules

| Surface / Module | Entrypoint | Purpose |
| --- | --- | --- |
| **Background Service Worker** | [`src/background/service-worker.ts`](./src/background/service-worker.ts) (`dist/background.js`) | Event-driven MV3 worker registering context menus (`Save Selection`, `Ask VaultLens`, `Clip Page`, `Analyze Table`), keyboard shortcuts (`Alt+Shift+V`, `Alt+Shift+S`, `Alt+Shift+L`), `chrome.idle` / `chrome.alarms` auto-lock, and on-demand `activeTab` script injection. |
| **Side Panel Companion** | [`sidepanel.html`](./sidepanel.html) + [`src/sidepanel/SidePanelApp.tsx`](./src/sidepanel/SidePanelApp.tsx) | `360px`-responsive companion rendering `@web/components/WorkspaceFrame` and `@web/components/LocalKnowledge`, draining staged clips from `chrome.storage.session`, and grounding offline Local Chat on clipped notes. |
| **Quick-Action Popup** | [`popup.html`](./popup.html) + [`src/popup/PopupApp.tsx`](./src/popup/PopupApp.tsx) | `400px × 540px` toolbar popup for 1-click Selection, Article Markdown, and HTML Table clipping, Quick Ask handoff, `Device Only` / `Hybrid Ready` posture toggle, and cross-view `Lock Vault`. |
| **Full Workspace & Studio Tab** | [`workspace.html`](./workspace.html) + [`src/workspace/WorkspaceTabApp.tsx`](./src/workspace/WorkspaceTabApp.tsx) | Full-tab studio mounting `@web/app/App` (Chats, Knowledge, Vault, Notes, DuckDB CSV Analytics, Settings, `.vlbak` Backup & Restore, and `firebase/auth/web-extension` Sync), also registered as `options_page`. |
| **On-Demand Active-Tab Clipper** | [`src/content/page-clipper.ts`](./src/content/page-clipper.ts) (`dist/content-clipper.js`) | Self-contained IIFE script injected strictly on demand via `activeTab` + `chrome.scripting.executeScript`. Extracts clean article/selection Markdown (`article-extractor.ts`) and formula-safe HTML tables (`table-extractor.ts`) without mutating the host DOM or reading `<input type="password">`, `autocomplete="cc-*"`, hidden fields, or `<script>` content. |
| **Cross-Surface Sync & Vault Lock** | [`src/host/cross-view-sync.ts`](./src/host/cross-view-sync.ts) | Dual-channel (`BroadcastChannel('vaultlens-extension-bus')` + `chrome.runtime`) monotonic `lockEpoch`, `deviceOnly`, and `themePreference` coordinator ensuring instant zero-DOM Vault teardown across Popup, Side Panel, and Studio Tab. |
| **MV3 Auth & 3-Way Encrypted Sync** | [`src/host/extension-auth.ts`](./src/host/extension-auth.ts), [`src/host/extension-session-auth.ts`](./src/host/extension-session-auth.ts), [`src/host/firebase-host.ts`](./src/host/firebase-host.ts) | Cold-boots in `Device Only` (`0` network egress, `siteKey: ''` under MV3 CSP). On explicit user opt-in (`Hybrid Ready`), delegates Google sign-in across both extension chrome and `@web` `Account & sync` to `firebase/auth/web-extension` + `chrome.identity` (`getAuthToken` with `launchWebAuthFlow` OIDC fallback) for Web/Android/Extension 3-way encrypted Firestore sync. |
| **MV3 Strict Barrier & Hybrid Firebase AI Logic Studio** | [`src/host/extension-context-barrier.ts`](./src/host/extension-context-barrier.ts), [`src/host/firebase-ai-hybrid.ts`](./src/host/firebase-ai-hybrid.ts), [`src/ui/ExtensionHybridAiPanel.tsx`](./src/ui/ExtensionHybridAiPanel.tsx) | Verifies installed-extension `STRICT_READY` epoch readiness without a web Service Worker and exposes every `firebase/ai` (`GoogleAIBackend`) capability—Auto Hybrid (`InferenceMode.PREFER_ON_DEVICE` seamlessly routing Chrome Nano 4 `ON_DEVICE` with automatic `IN_CLOUD` fallback), `PREFER_IN_CLOUD`, `ONLY_ON_DEVICE`, `ONLY_IN_CLOUD`, Structured JSON (`Schema`), Function Calling (`FunctionCallingMode.AUTO`), Google Search Grounding, URL Context, Multimodal `inlineData`, `countTokens`, Server Prompt Templates (`getTemplateGenerativeModel`), and Gemini Live (`getLiveGenerativeModel` + `ResponseModality.AUDIO`). |

### MV3 Security & CSP Guarantees

- **Content Security Policy (`extension_pages`):** `"script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"` (allows packaged DuckDB-WASM and SQLite-WASM while blocking remote scripts, inline `<script>` tags, and `eval()`).
- **Least-Privilege Permissions:** Uses `activeTab` + `scripting` on explicit user gesture only; zero `<all_urls>`, zero `*://*/*` host permissions, and zero persistent `content_scripts`.
- **Bundle Compliance Guard:** [`scripts/verify-mv3-bundle.mjs`](./scripts/verify-mv3-bundle.mjs) audits every built HTML, JS, CSS, PNG, and `manifest.json` file before packaging `extension/dist-zip/vaultlens-extension-mv3.zip`.

---

## 2. Build, Audit & Verification Commands

Run all commands from the repository root (`./`):

```bash
# 1. Build MV3 dist/ bundle, run Chrome Web Store compliance audit, and package dist-zip/vaultlens-extension-mv3.zip
node extension/scripts/build-extension.mjs

# 2. Standalone MV3 bundle compliance audit
node extension/scripts/verify-mv3-bundle.mjs extension/dist

# 3. Extension TypeScript strict typecheck
npx tsc -p extension/tsconfig.json --noEmit

# 4. Extension Vitest unit, contract, parity & cross-view Vault teardown suite
npx vitest run --config extension/vitest.config.ts

# 5. Real-Chromium loaded-extension (--load-extension) Playwright E2E suite
VAULTLENS_CHROMIUM_PATH=/usr/bin/chromium \
  npx playwright test --config extension/playwright.extension.config.ts

# 6. Root Web non-regression verification
npm run lint && npm run typecheck && npm test
```

---

## 3. Load Unpacked in Chrome (`chrome://extensions`)

1. Build the production MV3 bundle from the repository root:
   ```bash
   node extension/scripts/build-extension.mjs
   ```
2. Open `chrome://extensions` in Google Chrome or Chromium.
3. Enable **Developer mode** using the toggle in the top-right corner.
4. Click **Load unpacked** and select `./extension/dist`.
5. Pin **VaultLens — Private Hybrid AI Workspace** to the toolbar:
   - Click the toolbar icon to open the **Quick-Action Popup** (`popup.html`).
   - Use **Open Side Panel** (or `Alt+Shift+V`) to open the **Side Panel** (`sidepanel.html`).
   - Use **Open Full Studio Tab** (or Extension Options) to open the **Full Studio Tab** (`workspace.html`).
   - Press `Alt+Shift+S` on any standard `http(s)` webpage to clip the current selection, or `Alt+Shift+L` to lock the Password Vault immediately across all open extension views.

---

## 4. Optional Chrome Web Store & Google OAuth Setup (`chrome.identity`)

The extension operates 100% offline in `Device Only` mode with zero OAuth configuration. To enable optional encrypted Google Sync (`Hybrid Ready`) for a published Chrome Web Store extension ID:

1. Ensure root `.env.local` contains your public Firebase web app configuration (`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_ENV`, and `VITE_VAULTLENS_*` verification flags). Note that `VITE_FIREBASE_APP_CHECK_SITE_KEY` and `VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN` are stripped automatically by `build-extension.mjs` for MV3 CSP compliance.
2. In Google Cloud Console (matching your Firebase project), create an **OAuth 2.0 Client ID**:
   - **Application type:** `Chrome Extension` (for `chrome.identity.getAuthToken`) using the stable Chrome Web Store Item ID, **or**
   - **Web Application** OAuth client ID with redirect URI `https://<EXTENSION_ID>.chromiumapp.org/` for the `chrome.identity.launchWebAuthFlow` OIDC fallback (`VITE_GOOGLE_OAUTH_WEB_CLIENT_ID`).
3. If distributing via the Chrome Web Store with `chrome.identity.getAuthToken`, add an `"oauth2"` block (`"client_id"` and `"scopes": ["openid", "email", "profile"]`) to `/extension/manifest.json` and pin the Store public `"key"` before running `node extension/scripts/build-extension.mjs`.
4. Rebuild and re-verify with `node extension/scripts/build-extension.mjs` before uploading `extension/dist-zip/vaultlens-extension-mv3.zip`.
