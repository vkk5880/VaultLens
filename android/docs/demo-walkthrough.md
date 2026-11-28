# VaultLens Multi-Platform Judge Demo Script (`<= 180s`)

## `0:00 – 0:25` — Offline Field Capture (`Device Only` ON, Android)
- Launch VaultLens on Android with **Device Only Shield** active (`STRICT_READY`).
- Capture a receipt image (`JPEG` bounded `<= 4096px`), import a local expense `CSV`, and create a Markdown note tagged `NEVER` egress.
- Highlight the persistent amber **Device Only Shield** trust pill (`zero cloud egress`).

## `0:25 – 0:55` — Airplane-Mode On-Device Gemini Nano & Exact CSV Math
- Enable **Airplane Mode** cleanly to prove offline autonomy.
- Run local receipt extraction and query via **Auto / Nano**: highlight observed provenance badge `ON_DEVICE` (`ExecutionTrace`).
- Run `compute_csv_metrics` deterministic analytics tool: display `BigDecimal` totals and Canvas bar chart (`DeterministicChartCard`) with accessible text summary.

## `0:55 – 1:25` — Reviewed Sanitize & Cloud Hybrid Synthesis
- Disable Device Only Shield and tap **Sanitize & Cloud**.
- Pass 1 runs `ONLY_ON_DEVICE` rewrite (`RedactionReviewSession`); show side-by-side **Review Sanitized Cloud Prompt** diff (`SanitizeConsentSheet`), attempt typing omitted secret -> live crimson rejection (`PublicQuestionGuard`), then approve clean public prompt -> `IN_CLOUD` / `ON_DEVICE` local rehydration.

## `1:25 – 1:55` — Sealed Vault (`FLAG_SECURE`), Staged Purge & Policy Denial
- Select `Move to Vault` on a sensitive `Normal` note (`TierTransitionEngine`: `FENCED -> STAGED -> COMMITTED -> CLEANED`).
- Open **Sealed Vault**: show `FLAG_SECURE Active` screenshot block in Recents and tap **Lock Now** -> immediate memory zeroization & locked overlay.
- Tap locked **Cloud Only** composer chip while `Device Only` is re-enabled -> show explicit policy lock explanation and zero network egress.

## `1:55 – 2:35` — Optional P1 Encrypted Cross-Device Web ↔ Android Sync (Only After `A09.03` Sign-Off)
- If `A09.03` hardware/Firestore integration gate is signed off (`syncReleaseEnabled = true`): open **Encrypted Sync Hub**, import Normal recovery envelope out-of-band, sync a note from Web to Android, inspect Firestore Console showing base64url ciphertext + digests only (zero plaintext). Otherwise explicitly note P1 sync stays gated OFF.

## `2:35 – 2:55` — Execution Inspector, App Check & OSS Recap
- Open **Execution Inspector** showing scrubbed trace audit (`policyEpoch`, `requestedMode -> effectiveSdkMode`, `observedSource`, `redacted=true`).
- Recap `PlayIntegrityAppCheckProviderFactory` in `release`, zero embedded secrets, and MIT/Apache-2.0 open-source layout in `android/README.md`.
