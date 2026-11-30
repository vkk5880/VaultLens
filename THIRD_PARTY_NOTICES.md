# Third-Party Notices

VaultLens is released under the [MIT License](./LICENSE). This document summarizes third-party open-source dependencies used by the Web PWA workspace (`/package.json` and `/package-lock.json`), verified via `node tests/integration/dependency-review.mjs`.

Generated on Node `v24.22.3` and npm `11.19.1` against `/package.json` and `/package-lock.json` (`1,376` total lockfile package entries: `524` runtime/optional entries, `852` dev-only entries).

## License Distribution Across `/package-lock.json`

| License / SPDX Expression | Lockfile Entries |
|---|---:|
| `MIT` | 995 |
| `Apache-2.0` | 191 |
| `ISC` | 104 |
| `BSD-3-Clause` | 33 |
| `BSD-2-Clause` | 14 |
| `LGPL-3.0-or-later` | 10 |
| `BlueOak-1.0.0` | 9 |
| `Apache-2.0 AND LGPL-3.0-or-later` | 3 |
| `(MIT OR CC0-1.0)` | 2 |
| `Apache-2.0 AND LGPL-3.0-or-later AND MIT` | 1 |
| `MIT-0`, `Python-2.0`, `CC-BY-4.0`, `CC0-1.0`, `Unlicense`, `0BSD`, `BSD`, `public domain`, `(MPL-2.0 OR Apache-2.0)`, `(BSD-2-Clause OR MIT OR Apache-2.0)` | 10 |
| Manually verified (`khroma@2.1.0` MIT, `valid-url@1.0.9` MIT; verified in `tests/integration/dependency-review.mjs`) | 4 entries across 2 packages (`khroma`, `valid-url`) |

## Direct Runtime Dependencies (Web)

| Package | Version | License | Role |
|---|---|---|---|
| `firebase` | `13.4.0` | `Apache-2.0` | App, Auth, Firestore, App Check, Remote Config, and AI Logic SDK (`node >=24.12.0`) |
| `react`, `react-dom` | `19.1.1`, `19.1.1` | `MIT` | Core UI runtime |
| `zod` | `3.25.76` | `MIT` | Runtime contract & schema validation |
| `dexie` | `4.0.11` | `Apache-2.0` | Canonical IndexedDB storage wrapper |
| `minisearch` | `7.1.2` | `MIT` | Fallback lexical search engine |
| `@sqlite.org/sqlite-wasm` | `3.50.4-build1` | `Apache-2.0` | Derived FTS5/OPFS index worker |
| `@huggingface/transformers` | `3.8.1` | `Apache-2.0` | Optional local embeddings worker |
| `pdfjs-dist` | `6.5.438` | `Apache-2.0` | Bounded local PDF extraction worker |
| `@duckdb/duckdb-wasm`, `apache-arrow` | `1.32.0`, `17.0.0` | `MIT`, `Apache-2.0` | Ephemeral local CSV/SQL analytics worker |
| `fflate`, `saxes` | `0.8.3`, `6.0.0` | `MIT`, `ISC` | Bounded OOXML ZIP/XML parsers |
| `tesseract.js` | `7.0.0` | `Apache-2.0` | Local optical character recognition (OCR) |
| `@codemirror/state`, `@codemirror/view`, `@codemirror/lang-markdown` | `6.5.2`, `6.38.1`, `6.3.3` | `MIT` | Markdown editor modules |
| `streamdown`, `@streamdown/code`, `@streamdown/math`, `@streamdown/mermaid` | `2.5.0`, `1.1.1`, `1.0.2`, `1.0.2` | `Apache-2.0` | Streaming Markdown, code, math, and diagram rendering |

## Direct Development Dependencies (Web)

| Package | Version | License |
|---|---|---|
| `typescript`, `typescript-eslint`, `eslint` | `5.9.2`, `8.41.0`, `9.34.0` | `Apache-2.0`, `MIT`, `MIT` |
| `vite`, `@vitejs/plugin-react` | `7.3.8`, `5.0.2` | `MIT`, `MIT` |
| `vitest`, `jsdom`, `fake-indexeddb` | `3.2.7`, `26.1.0`, `6.0.0` | `MIT`, `MIT`, `Apache-2.0` |
| `@playwright/test` | `1.55.0` | `Apache-2.0` |
| `@firebase/rules-unit-testing`, `firebase-tools` | `6.0.0`, `15.37.0` | `Apache-2.0`, `MIT` |
| `@types/node`, `@types/react`, `@types/react-dom` | `24.10.0`, `19.1.12`, `19.1.9` | `MIT` |

## Reviewed Lifecycle / Install Scripts

Audited by SHA-256 digest in `tests/integration/dependency-review.mjs`:
- `@firebase/util@1.15.3` (`Apache-2.0`), `esbuild@0.28.2` (`MIT`), `onnxruntime-node@1.21.0` (`MIT`), `protobufjs@7.6.6` (`BSD-3-Clause`), `re2@1.27.2` (`BSD-3-Clause`), `sharp@0.34.5` (`Apache-2.0`), `tesseract.js@7.0.0` (`Apache-2.0`).

## Platform SDKs & Model Weights Notice

- **Platform Subprojects:** Chrome Extension (`extension/`), Android (`android/`), and iOS (`ios/`) declare their respective npm, Gradle/Maven, and Swift Package Manager dependencies in their platform manifests (including Firebase SDKs under `Apache-2.0` and Google Tink / AndroidX under `Apache-2.0`).
- **Model Weights & Cloud Provider Terms:** On-device model weights (Chrome Gemini Nano, Android AICore Gemini Nano, Apple `FoundationModels`, `Xenova/all-MiniLM-L6-v2`, Tesseract language data) and Firebase / Gemini API services are governed by their respective provider licenses and terms of service, separate from this repository's MIT source license.
