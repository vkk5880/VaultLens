# VaultLens

VaultLens is a planned privacy-first AI workspace for field workers and anyone who needs to make sense of notes, receipts, documents, and spreadsheets on a laptop. It starts on desktop Chrome. You can ask questions, save the answers as editable notes, and decide when VaultLens can use a cloud model.

**Project status** · Core `P0` implementation, lockfile, deterministic CI (`lint`, `typecheck`, `unit`, `integration`, `rules`, `build`, Chromium E2E), Firestore deny-all deployment, and isolated Firebase Hosting HTTPS preview smoke tests are verified (`REDUCED_DEMO` candidate profile). Physical desktop Chrome Gemini Nano 4 (`ON_DEVICE`) hardware probes, open-source `/LICENSE` selection (while repository remains private), live channel promotion, demo video, and Devpost receipt remain open gates in [/docs/test-evidence/gates.md](/docs/test-evidence/gates.md). `F09` (Search Grounding / URL Context) and optional `P1`/`P2` features remain intentionally disabled end-to-end.

## A typical session

A field worker opens VaultLens without signing in, adds a receipt photo, and asks for the date, vendor, and total. With the device model set up, Gemini Nano 4 extracts the fields offline. The worker saves the response as Markdown and moves the chat into the password-protected Vault.

Later, the worker wants to compare the receipt with a public reimbursement policy. They turn off Device Only, provide a public excerpt, and choose **Sanitize & Cloud**. VaultLens prepares a public question on the laptop and shows exactly what would be sent. After approval, cloud Gemini answers the public question. Nano uses the cloud response and private receipt details to assemble the final answer on the laptop.

## Privacy controls

| Control | What it does |
| --- | --- |
| **Device Only** | Controls cloud access for the entire app. It starts on, keeps inference on the device, and pauses cloud calls and sync across tabs. Model and language-pack downloads are part of online setup. |
| **Lock Vault** | Closes the password-protected area and hides its chats, titles, and previews. The Vault also locks after inactivity. |
| **Cloud review** | Shows the text, selected context, and attachments in a proposed cloud request. The first release uses approved public or synthetic content and reviewed rewrites that contain only public facts. |

When Device Only is off, **Auto** chooses a suitable route and can suggest cloud help. **Prefer Device** and **Prefer Cloud** set the order for eligible requests. **Sanitize & Cloud** prepares a public question locally for review. **Cloud Only** uses the cloud for an approved request. Each response shows its actual engine, and a request saved offline returns as a draft for fresh review.

## Chats and storage

| Chat type | On this device | With optional sync |
| --- | --- | --- |
| **Normal chat** | Saved in the browser and opens without a password. | Encrypted before upload. Opens on another device after Google sign-in and Normal sync opt-in. |
| **Vault chat** | Encrypted before saving, including titles and local attachments. Opens with the Vault password. | Synced chat and note content stays encrypted and opens only when you enter the Vault password on the other device. |

Both sync settings start off and can be enabled independently. The first sync milestone covers chats and notes. Attachments are stored on the device.

## Planned features

| Area | What you’ll be able to do |
| --- | --- |
| **Hybrid chat** | Stream replies, classify notes into categories, extract structured fields, analyze JPEG or PNG images on device, and see which engine answered. |
| **Markdown workspace** | Edit and save finished answers, summarize notes, extract actions, mask identifiers, and render tables, code, math, and diagrams. |
| **Offline document tools** | Read text from supported PDFs, search saved notes and PDF excerpts with source links, and keep recent conversation context locally. |
| **Private spreadsheet analysis** | Ask a question about a CSV. Nano proposes the calculation, DuckDB computes the totals in the browser, and VaultLens displays the exact results in a table or chart. |
| **Local speech and translation** | Dictate a note, read text aloud, and translate selected text where the browser has the required local voices or language packs. |
| **Cloud analysis** | Analyze reviewed public or synthetic PDFs, audio, and video. Public Search grounding and URL reading depend on the deployed project's verified access. |
| **Encrypted sync** | Restore Normal and Vault chats on another device through independent opt-in settings, with conflict handling and controls to pause sync or remove remote copies. |

## What we’re building first

The hackathon build centers on real on-device and cloud responses through Firebase AI Logic, visible privacy controls, the reviewed cloud handoff, and local Normal and Vault chats. Offline CSV analysis is the first additional demo workflow. The full plan adds richer offline tools, broader media support, and cross-device sync once their verification gates pass.

The web app uses React and TypeScript. Gemini Nano 4 handles supported on-device tasks on eligible Chrome installations, and cloud Gemini handles approved online tasks. IndexedDB stores local data. Firebase provides AI Logic, App Check, Remote Config, optional Google sign-in, Firestore sync, and Hosting.

See the [execution index](/plans/00_EXECUTION_INDEX.md) for architecture, task order, and release checks. The [continuation backlog](/later-used.md) covers ideas such as passkey unlock, semantic search, and additional platforms.

## Local setup & judge verification

- Use `Node 24.22.3` LTS and `npm 11.19.1` as pinned in [/.nvmrc](/.nvmrc) and [/package.json](/package.json) (`firebase@13.4.0` requires `Node >= 24.12.0`).
- Install locked dependencies cleanly with `npm ci` (all `1,376` packages and install scripts are audited via `node tests/integration/dependency-review.mjs`).
- Copy `.env.example` to `.env.local` using public Firebase web identifiers (`demo-vaultlens` for authorized preview/testing) — never server credentials, Gemini API secrets, or App Check debug tokens.
- Start the local workspace with `npm run dev` (`Device Only` starts ON with zero outbound requests).
- Run the full local verification suite: `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:integration`, `npm run test:rules`, `npm run build`, and `npm run test:e2e -- --project=chromium`.
- For physical Chrome `>=139` Gemini Nano 4 (`ON_DEVICE`) + cloud (`gemini-3.5-flash-lite` via `GoogleAIBackend` + reCAPTCHA Enterprise App Check) capability probes, follow [/docs/test-evidence/capabilities.md](/docs/test-evidence/capabilities.md). For the `<3 min` judge walkthrough and synthetic demo pack, see [/docs/demo.md](/docs/demo.md).
- Confirm open-source `/LICENSE` approval and third-party notices before making the repository public or promoting to the `live` Hosting channel. See [/docs/test-evidence/hosting.md](/docs/test-evidence/hosting.md) and [/docs/test-evidence/submission.md](/docs/test-evidence/submission.md).
