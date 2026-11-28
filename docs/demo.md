# VaultLens — Demo & Judge Walkthrough Guide (`10.03` / `10.04`)

**Target Release Profile:** `REDUCED_DEMO` (Core P0 Privacy-First Hybrid AI Workspace; `F09` Search Grounding / URL Context explicitly disabled/blocked per `D11-03`; optional `P1`/`P2` features disabled end-to-end).

---

## 1. Prerequisites & Judge Setup (Free Access, No Login Required)

1. **Hosted App:** Open the verified HTTPS URL on `demo-vaultlens` (see `/docs/test-evidence/deployment.md`). No sign-in, credit card, or debug token is required.
2. **Recommended Browser for On-Device Gemini Nano 4 (`ON_DEVICE`):**
   - Desktop Chrome `>=139` (Windows 10/11, macOS 13+, Linux, or Chromebook Plus) with `>=22 GB` free disk and `>4 GB` VRAM (or `>=16 GB` RAM + `>=4` CPU cores).
   - Built-in AI model warmed via explicit user gesture inside Chrome (`chrome://flags/#optimization-guide-on-device-model` and `#prompt-api-for-gemini-nano`).
   - **Unsupported / Mobile Browsers:** All local knowledge capture, lexical search, safe Markdown editing, Vault AES-256-GCM encryption, PDF/image import, and DuckDB-Wasm CSV analytics work without Gemini Nano; Device Status honestly reports `unavailable` with zero silent cloud fallback.
3. **Synthetic Demo Fixtures Only:** Never enter real personal, medical, or confidential data during the Spark-tier demo. Use only the synthetic fixtures below.

### Synthetic Demo Pack (Copy-Pasteable)

- **Note 1 (`NEVER` / Device Only):**
  - Title: `Site Inspection Receipt 2026-11-20`
  - Body: `Vendor: Summit Field Supply. Date: 2026-11-20. Total: $184.50. Private tag: CANARY-PRIVATE-FIELD-441.`
- **Note 2 (`PUBLIC` / Cloud-Eligible Excerpt):**
  - Title: `Public Per-Diem Guidelines`
  - Body: `Standard daily field meal cap is $65.00 USD with itemized receipt required for reimbursement.`
- **Expense CSV (`expenses-demo.csv`):**
  ```csv
  date,category,amount_usd,site
  2026-11-18,meals,48.25,north
  2026-11-19,lodging,142.00,north
  2026-11-20,meals,61.75,south
  2026-11-20,supplies,184.50,south
  ```

---

## 2. Timed Walkthrough Script (Target `2:55` / Hard Cap `<=3:00`)

| Window | Segment | Exact Steps & What Judges Observe |
|---|---|---|
| `0:00–0:20` | **Cold Boot & Strict Default** | Open VaultLens in a clean Chrome profile. Show `Device Only: on` by default, zero login wall, and zero outbound requests in DevTools Network tab. Capture synthetic Note 1 and Note 2 locally. |
| `0:20–0:55` | **Reload, Retrieval & Exact Citations** | Reload the page (`Ctrl/Cmd+R`) to prove durable IndexedDB persistence. Search `Summit Field Supply` without manually attaching files; open the exact matching revision in the Source Viewer and edit/save a completed Markdown note in CodeMirror. |
| `0:55–1:25` | **Offline Nano & Deterministic CSV Analytics** | Confirm warmed offline readiness (`DeviceStatus: ready`). Import `expenses-demo.csv`, confirm typed schema preview, run a local query/totals aggregation in the isolated DuckDB-Wasm worker (`meals` = `$110.00`, grand total = `$436.50`), view the deterministic SVG chart, and export formula-neutral CSV with zero network calls. |
| `1:25–2:05` | **Reviewed Public Cloud Handoff (`Sanitize & Cloud`)** | Toggle `Device Only` OFF. Show the 5 routing controls (`Auto`, `Prefer Device`, `Sanitize & Cloud`, `Prefer Cloud`, `Cloud Only`). Run `Sanitize & Cloud` using the public per-diem question: show the exact payload review gate before send (confirming `CANARY-PRIVATE-FIELD-441` is absent), approve send, show `IN_CLOUD` (`GoogleAIBackend` + `gemini-3.5-flash-lite`) response via App Check, and local `ON_DEVICE` synthesis. Label clearly as ordinary public generation (not live web search). |
| `2:05–2:35` | **Vault Encryption & Privacy Controls** | Create/unlock the password-protected AES-256-GCM Vault, move a private chat into the Vault, and click **Lock Vault** — showing titles, previews, and editor contents immediately disappear from the workspace. Show that disabled P1 features (Sync, Gemini Live, F09 Search Grounding) are visibly gated OFF. |
| `2:35–2:55` | **Execution Inspector & Value Summary** | Open the Execution Inspector to show real observed engine source (`ON_DEVICE` / `IN_CLOUD` / `UNKNOWN`), latency, App Check / Firebase services used, and honest `REDUCED_DEMO` scope. |

---

## 3. Safe Reset Instructions (Synthetic Namespace Only)

1. In **Settings → Storage**, select and remove the synthetic demo notes/chats or use Chrome DevTools **Application → Storage → Clear site data** for the exact VaultLens origin only.
2. Never run reset against non-synthetic user data.

---

## 4. Explicit Limitations & Disclosures

- **`F09` (Google Search Grounding & URL Context):** Disabled (`flags.f09 = "blocked"`) in this `REDUCED_DEMO` candidate pending `D11-03` legal/entitlement review (30-day server-side retention and mandatory unmodified widget rules).
- **Optional `P1`/`P2` Features:** Cross-device encrypted Firestore sync (`firestore.rules` is baseline deny-all), portable encrypted backup export, Gemini Live voice, local speech/translation, Office/OCR, offline vector embeddings, and AI prompt/response monitoring are disabled end-to-end.
- **Prototype Scope (`G08`):** Labeled hackathon prototype (`REDUCED_DEMO`), not a production-certified service; cloud prompts must remain synthetic/public on the Spark no-cost tier.
