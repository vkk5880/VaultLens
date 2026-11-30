# Security Policy

## Reporting a Vulnerability

If you discover a security or privacy vulnerability in VaultLens, please report it privately through **GitHub Security Advisories** ("Report a vulnerability" in the repository's **Security** tab) rather than opening a public issue.

When reporting:
- Provide minimal, synthetic reproduction steps and the affected platform (`web`, `extension`, `android`, or `ios`).
- **Never** include real Vault passwords, cryptographic keys, Firebase service-account credentials, App Check debug tokens, or sensitive personal data.

## Security Architecture & Boundaries

- **Strict Egress Gate (`Device Only`):** Outbound AI and sync requests are gated by explicit runtime policy checks. In `Device Only` mode, application-initiated cloud calls are blocked.
- **Client-Side Cryptography (AES-256-GCM):** Vault records and opt-in Firestore sync envelopes are encrypted on the client using WebCrypto (Web/Extension), Android Cryptography / Tink (Android), and Apple CryptoKit (iOS) with authenticated AES-256-GCM encryption.
- **Firebase App Check & Restrictive Firestore Rules:** Cloud AI Logic calls and Firestore access are designed to run with Firebase App Check enforcement and strict per-user ciphertext schema validation in [`firestore.rules`](./firestore.rules).
- **Isolated Local Workers:** Untrusted PDF parsing, FTS indexing, and CSV SQL analytics on Web execute inside dedicated Web Workers with bounded memory and payload schemas.
- **Out-of-Scope Threats:** Physical or OS-level device compromise, malicious browser extensions with host permissions, compromised user passwords, and data already approved and transmitted to external cloud providers fall outside client-side application guarantees.

## Incident Handling & Recovery

If you suspect unauthorized egress, credential exposure, or storage corruption in a self-hosted deployment:
1. Re-enable **Device Only** and lock the **Vault** immediately.
2. Rotate exposed Firebase API restrictions, App Check keys, or user credentials in the Firebase / Google Cloud Console.
3. Export an encrypted local backup before clearing site/app storage or performing schema recovery.
