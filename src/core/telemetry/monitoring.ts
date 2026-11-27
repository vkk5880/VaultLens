/** Firebase AI monitoring is project-level; no client SDK or implicit upload.
 * Until separate consent, exclusions and retention are verified it stays disabled.
 */
export const MONITORING_POLICY=Object.freeze({
 enabled:false, uploadLocalMetrics:false, reason:'PROJECT_LOGGING_AND_CONSENT_UNVERIFIED',
} as const);
