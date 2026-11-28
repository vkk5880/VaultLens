# Third-party notices

Status: verified local npm lockfile inventory recorded; owner `/LICENSE` selection, model terms review, and `npm audit` remediation remain OPEN / BLOCKED prior to public release.

Generated on Node `v24.22.3` and npm `11.19.1` against `/package.json` and `/package-lock.json` (`1,376` total lockfile package entries: `524` runtime/optional entries, `852` dev-only entries), audited via `node tests/integration/dependency-review.mjs` and `/docs/test-evidence/dependency-review.json`.

## License distribution across `/package-lock.json`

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
| Manually verified (`khroma@2.1.0` MIT, `valid-url@1.0.9` MIT; lockfile `license` omitted, verified in `/docs/test-evidence/dependency-review.json`) | 4 entries across 2 packages (`khroma`, `valid-url`) |

## Direct runtime dependencies

| Package | Version | License | Notes |
|---|---|---|---|
| `firebase` | `13.4.0` | `Apache-2.0` | App/Auth/Firestore/App Check/AI Logic SDK (`node >=24.12.0`); upstream `@grpc/grpc-js` high audit finding remains BLOCKED |
| `react`, `react-dom` | `19.1.1`, `19.1.1` | `MIT` | Core UI runtime |
| `zod` | `3.25.76` | `MIT` | Contract & schema validation; upstream `<4.6.6` high audit finding remains BLOCKED (major upgrade required) |
| `dexie` | `4.0.11` | `Apache-2.0` | Canonical IndexedDB owner (`/src/core/storage/db.ts`) |
| `minisearch` | `7.1.2` | `MIT` | Fallback lexical search |
| `@sqlite.org/sqlite-wasm` | `3.50.4-build1` | `Apache-2.0` | Derived FTS5/OPFS index worker |
| `@huggingface/transformers` | `3.8.1` | `Apache-2.0` | Gated P1 embeddings worker (cache-only offline); transitive `sharp` high audit findings remain BLOCKED (major upgrade required); candidate model `Xenova/all-MiniLM-L6-v2` (Apache-2.0) is separate from npm licensing |
| `pdfjs-dist` | `6.5.438` | `Apache-2.0` | Patched non-major update for bounded local PDF worker |
| `@duckdb/duckdb-wasm`, `apache-arrow` | `1.32.0`, `17.0.0` | `MIT`, `Apache-2.0` | Ephemeral local analytics worker |
| `fflate`, `saxes` | `0.8.3`, `6.0.0` | `MIT`, `ISC` | Gated P1 OOXML ZIP/XML bounded parsers |
| `tesseract.js` | `7.0.0` | `Apache-2.0` | Gated P1 local OCR |
| `@codemirror/state`, `@codemirror/view`, `@codemirror/lang-markdown` | `6.5.2`, `6.38.1`, `6.3.3` | `MIT` | Markdown editor modules |
| `streamdown`, `@streamdown/code`, `@streamdown/math`, `@streamdown/mermaid` | `2.5.0`, `1.1.1`, `1.0.2`, `1.0.2` | `Apache-2.0` | Streamdown / plugin packages |

## Direct dev dependencies

| Package | Version | License |
|---|---|---|
| `typescript`, `typescript-eslint`, `eslint` | `5.9.2`, `8.41.0`, `9.34.0` | `Apache-2.0`, `MIT`, `MIT` |
| `vite`, `@vitejs/plugin-react` | `7.3.8`, `5.0.2` | `MIT`, `MIT` |
| `vitest`, `jsdom`, `fake-indexeddb` | `3.2.7`, `26.1.0`, `6.0.0` | `MIT`, `MIT`, `Apache-2.0` |
| `@playwright/test` | `1.55.0` | `Apache-2.0` |
| `@firebase/rules-unit-testing`, `firebase-tools` | `6.0.0`, `15.37.0` | `Apache-2.0`, `MIT` |
| `@types/node`, `@types/react`, `@types/react-dom` | `24.10.0`, `19.1.12`, `19.1.9` | `MIT` |

## Reviewed install scripts (exact SHA-256 digests in `/docs/test-evidence/dependency-review.json`)

- `@firebase/util@1.15.3` (`Apache-2.0`), `esbuild@0.28.2` (`MIT`), `onnxruntime-node@1.21.0` (`MIT`, CUDA download skipped in offline/CPU CI via `ONNXRUNTIME_NODE_INSTALL_CUDA=skip`), `protobufjs@7.6.6` (`BSD-3-Clause`), `re2@1.27.2` (`BSD-3-Clause`), `sharp@0.34.5` (`Apache-2.0`), `tesseract.js@7.0.0` (`Apache-2.0`).

## Remaining blockers before public distribution

1. Owner-approved root `/LICENSE` file is still missing.
2. Preserve notice texts for distributed third-party assets (including `@duckdb/duckdb-wasm`, `@sqlite.org/sqlite-wasm`, `pdfjs-dist`, `lucide-react` ISC, `LGPL-3.0-or-later` transitive components if bundled) in the shipped build notice bundle.
3. Model weights (Chrome Gemini Nano, `Xenova/all-MiniLM-L6-v2`, Tesseract language packs) and Firebase/Gemini terms require separate review and are not granted by npm package licenses.
4. `npm audit --audit-level=high` remains `BLOCKED` (`2` critical / `10` high transitive or major-version findings).
