# VaultLens — Web Demo & Walkthrough Guide

This guide walks through VaultLens's local-first knowledge capture, zero-egress CSV analytics, reviewed **Sanitize & Cloud** handoff, and **AES-256-GCM Vault** in under three minutes using synthetic sample data.

---

## 1. Prerequisites & Setup

1. **Launch VaultLens:** Start locally (`npm run dev`) or open your deployed HTTPS Firebase Hosting instance. No sign-in or credit card is required for local workflows.
2. **Recommended Browser for On-Device Gemini Nano (`ON_DEVICE`):**
   - Desktop Chrome `>=139` (Windows 10/11, macOS 13+, Linux, or Chromebook Plus) with `>=22 GB` free disk and `>4 GB` VRAM (or `>=16 GB` RAM + `>=4` CPU cores).
   - Built-in AI model enabled and warmed in Chrome (`chrome://flags/#optimization-guide-on-device-model` and `#prompt-api-for-gemini-nano`).
   - **Other Browsers:** Local note capture, lexical search, safe Markdown editing, AES-256-GCM Vault encryption, PDF/image import, and DuckDB-Wasm CSV analytics work without Gemini Nano; Device Status reports `unavailable` with zero silent cloud fallback.
3. **Synthetic Demo Fixtures:** Use the copy-pasteable synthetic fixtures below when testing or demonstrating cloud handoff.

### Synthetic Demo Pack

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

## 2. Three-Minute Walkthrough (`<= 3:00`)

| Window | Segment | Steps & Expected Behavior |
|---|---|---|
| `0:00–0:20` | **Cold Boot & Strict Default** | Open VaultLens in a clean browser profile. Confirm `Device Only: on` by default, no login wall, and zero external requests in the DevTools Network tab. Save synthetic Note 1 and Note 2 locally. |
| `0:20–0:55` | **Reload, Retrieval & Citations** | Reload the page (`Ctrl/Cmd+R`) to confirm durable IndexedDB persistence. Search `Summit Field Supply`, open the matching source revision in the Source Viewer, and edit/save a Markdown note in CodeMirror. |
| `0:55–1:25` | **Offline Nano & Deterministic CSV Analytics** | Import `expenses-demo.csv`, inspect the typed schema preview, run a local aggregation inside the isolated DuckDB-Wasm worker (`meals` = `$110.00`, grand total = `$436.50`), view the deterministic SVG chart, and export formula-neutral CSV offline. |
| `1:25–2:05` | **Reviewed Cloud Handoff (`Sanitize & Cloud`)** | Toggle `Device Only` OFF (with Firebase configured). Inspect the 5 routing modes (`Auto`, `Prefer Device`, `Sanitize & Cloud`, `Prefer Cloud`, `Cloud Only`). Run `Sanitize & Cloud` on the per-diem question: verify the payload review modal confirms `CANARY-PRIVATE-FIELD-441` is excluded before approval, approve send, observe the `IN_CLOUD` response via Firebase AI Logic + App Check, and review local synthesis. |
| `2:05–2:35` | **AES-256-GCM Vault & Privacy Controls** | Create/unlock the password-protected Vault, move a private chat into the Vault, and click **Lock Vault**—confirming titles, previews, and editor contents immediately clear from the workspace. |
| `2:35–2:55` | **Execution Inspector** | Open the Execution Inspector to verify the observed execution source (`ON_DEVICE` / `IN_CLOUD`), latency, and active privacy policy gates. |

---

## 3. Resetting Demo Data

1. In **Settings → Storage & maintenance**, delete the synthetic demo records, or clear site data for the local/demo origin via browser DevTools (**Application → Storage → Clear site data**).
2. Export an encrypted backup first if you have non-demo local notes you want to keep.
