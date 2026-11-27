# Security

VaultLens is under development; no production security certification has been granted.

## Reporting

Report suspected vulnerabilities privately to the repository maintainer through an owner-approved private channel. Do not include real passwords, keys, Vault contents, or private logs in public issues. The owner must confirm a monitored security contact before release.

## Security boundaries

Device Only starts enabled. Cloud requests require verified runtime capability and explicit reviewed authorization; Vault data must remain protected. Firestore uses restrictive rules and optional encrypted sync requires independent proof. Browser/OS compromise and prior dispatched bytes are outside application guarantees.

## Response

On suspected unauthorized egress, access, plaintext storage, corruption or failed App Check/migration: disable affected features, revoke approvals, preserve redacted evidence, and use compatible recovery or reviewed forward repair. Reopen affected verification gates before promotion.

See /docs/test-evidence/release-manifest.md and /docs/test-evidence/rollback.md. No automatic production deployment or unverified security claims.
