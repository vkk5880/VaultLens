import { useId } from 'react';
import { UiButton, UiIcon } from './UiButton';
import type { UiIconName } from './UiButton';
import { UiStatusPill } from './UiStatus';
import type { UiStatusTone } from './UiStatus';
import './landing.css';

export interface LandingPageProps {
  onLaunch: () => void;
  repositoryUrl?: string | undefined;
}

const SECTION_LINKS = [
  { label: 'Features', href: '#features' },
  { label: 'Privacy', href: '#privacy' },
  { label: 'Architecture', href: '#architecture' },
  { label: 'FAQ', href: '#faq' },
] as const;

const TRUST_HIGHLIGHTS = [
  { metric: '0 B', label: 'Unsolicited cloud egress' },
  { metric: 'AES-GCM', label: 'Independent Vault key' },
  { metric: 'BigInt', label: 'Exact fixed-scale math' },
  { metric: '100%', label: 'On-device IndexedDB storage' },
] as const;

interface BentoFeatureItem {
  title: string;
  icon: UiIconName;
  badgeLabel: string;
  badgeTone: UiStatusTone;
  description: string;
  actionLabel: string;
}

const BENTO_FEATURES: readonly BentoFeatureItem[] = [
  {
    title: 'Device-Only Default & Privacy HUD',
    icon: 'shield',
    badgeLabel: 'Fail-closed default',
    badgeTone: 'privacy',
    description:
      'Starts in Device Only mode on launch. Two independent Global Privacy HUD indicators report verified egress status and Vault lock state without styling pending checks as verified.',
    actionLabel: 'Open privacy workspace',
  },
  {
    title: 'On-Device Gemini Nano + Reviewed Cloud Consent',
    icon: 'chat',
    badgeLabel: 'Prompt API / per-request gate',
    badgeTone: 'warning',
    description:
      'Runs locally when desktop Chrome Prompt API is ready, and requires standalone redaction review, exact serialized UTF-8 byte inspection, and separate approval before any cloud send.',
    actionLabel: 'Start private chat',
  },
  {
    title: 'Deterministic CSV/Workbook Decimal Analytics',
    icon: 'chart',
    badgeLabel: 'Exact BigInt math',
    badgeTone: 'privacy',
    description:
      'Executes Count, Sum, Average, Min, and Max queries locally through DuckDB-Wasm and fixed-scale BigInt decimals with formula-neutral CSV export and gated workbook import.',
    actionLabel: 'Analyze local datasets',
  },
  {
    title: 'Independent AES-GCM Encrypted Vault',
    icon: 'lock',
    badgeLabel: 'Separate PBKDF2 key',
    badgeTone: 'vault',
    description:
      'Protects sensitive notes, chats, secrets, and encrypted attachments under an independent password lifecycle—exposing zero protected counts, titles, or snippets while locked.',
    actionLabel: 'Explore encrypted Vault',
  },
  {
    title: 'Markdown Notes, PDF & Citation Lineage',
    icon: 'note',
    badgeLabel: 'Revision-pinned citations',
    badgeTone: 'neutral',
    description:
      'Pairs a distraction-free Markdown editor and bounded local PDF/document ingestion (up to 100 pages) with source-revision citations that resolve verbatim excerpts locally.',
    actionLabel: 'Capture local notes',
  },
  {
    title: 'Offline-First Static Shell & Encrypted .vlbak Recovery',
    icon: 'refresh',
    badgeLabel: 'Warm offline & .vlbak',
    badgeTone: 'privacy',
    description:
      'Caches static application assets for warm offline reloads while supporting password-encrypted .vlbak backup archives and verified local snapshot restoration.',
    actionLabel: 'Open workspace setup',
  },
];

interface CapabilityMatrixRow {
  capability: string;
  badgeLabel: string;
  badgeTone: UiStatusTone;
  badgeIcon: UiIconName;
  prerequisite: string;
}

const CAPABILITY_MATRIX: readonly CapabilityMatrixRow[] = [
  {
    capability: 'Local Knowledge CRUD, Search, Vault & CSV Analytics',
    badgeLabel: 'Core local · Active by default',
    badgeTone: 'privacy',
    badgeIcon: 'shield',
    prerequisite:
      'Runs in modern browsers with IndexedDB and WebAssembly. Requires no AI model, cloud release, or account.',
  },
  {
    capability: 'On-Device Gemini Nano Inference',
    badgeLabel: 'Hardware & browser prerequisite',
    badgeTone: 'warning',
    badgeIcon: 'info',
    prerequisite:
      'Requires supported desktop Chrome with the built-in Prompt API enabled and completed local Gemini Nano model download.',
  },
  {
    capability: 'Reviewed Cloud Inference, Public Media & Aggregate Commentary',
    badgeLabel: 'Online release & consent gated',
    badgeTone: 'cloud',
    badgeIcon: 'cloud',
    prerequisite:
      'Disabled by default under Device Only. Requires verified online release configuration, explicit session opt-in, and per-request byte approval; public media and aggregate commentary require separate release gates.',
  },
  {
    capability: 'Optional Encrypted Tier Sync',
    badgeLabel: 'Separate release & tier opt-in',
    badgeTone: 'vault',
    badgeIcon: 'lock',
    prerequisite:
      'Disabled by default. Optional encrypted sync requires a verified sync release gate, explicit account sign-in, and independent Normal and Vault ciphertext opt-in.',
  },
  {
    capability: 'Optional Office Workbooks (.docx, .xlsx) & Video',
    badgeLabel: 'Separate parser capability gate',
    badgeTone: 'warning',
    badgeIcon: 'table',
    prerequisite:
      'Requires separate office or video capability release gates; .xlsx workbooks enforce explicit worksheet, 1900/1904 date-system, and saved-formula value confirmation.',
  },
  {
    capability: 'Local Speech Dictation/Readout & Gemini Live Audio',
    badgeLabel: 'Separate speech & live gates',
    badgeTone: 'warning',
    badgeIcon: 'mic',
    prerequisite:
      'Disabled unless local speech prerequisites are met: verified Device Only state, a locked Vault, and a local OS voice (never falling back to cloud speech); Gemini Live requires a separate live-audio release gate and explicit cloud audio consent.',
  },
];

interface FaqItem {
  question: string;
  answer: string;
}

const FAQ_ITEMS: readonly FaqItem[] = [
  {
    question: 'Does VaultLens send prompts, notes, or files to the cloud by default?',
    answer:
      'No. Device Only starts active on every launch. Outbound cloud dispatch stays blocked unless an online release gate is verified, an online session is explicitly permitted, and you review and approve the exact serialized UTF-8 payload for that specific request.',
  },
  {
    question: 'Can I use VaultLens offline or on browsers without Gemini Nano?',
    answer:
      'Yes. Capturing knowledge, editing Markdown notes, locking secrets in the AES-GCM Vault, searching local records, and calculating exact CSV decimal aggregates all run locally without any AI model or network connection.',
  },
  {
    question: 'How is the Encrypted Vault isolated from Normal workspace records?',
    answer:
      'The Vault uses an independent password-derived encryption key and separate lock state. While locked or unconfigured, zero protected record counts, titles, tags, or previews exist in the DOM, and forgotten Vault passwords cannot be bypassed without valid recovery material.',
  },
  {
    question: 'What happens to .vlbak backups and synced copies when I delete a local record?',
    answer:
      'Deleting a local revision removes it from local storage (and queues remote cleanup only when encrypted sync is active for that tier), but never alters previously exported .vlbak archive files stored on disk.',
  },
];

function sanitizeRepositoryUrl(candidate: string | undefined): string | null {
  if (!candidate) return null;
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('https://')) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

function BrandShieldLensMark() {
  return (
    <span className="vl-landing__brand-mark" aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        width={20}
        height={20}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
      >
        <path d="M12 2.75l7.25 3.1v5.15c0 4.65-3.1 8.45-7.25 10.25-4.15-1.8-7.25-5.6-7.25-10.25V5.85L12 2.75z" />
        <circle cx="11.5" cy="11.5" r="2.75" />
        <path d="M13.6 13.6l2.15 2.15" />
      </svg>
    </span>
  );
}

export function LandingPage({ onLaunch, repositoryUrl }: LandingPageProps) {
  const diagramTitleId = useId();
  const diagramDescId = useId();
  const safeRepoUrl = sanitizeRepositoryUrl(repositoryUrl);

  return (
    <div className="vl-landing">
      <header className="vl-landing__header">
        <div className="vl-landing__header-inner">
          <div className="vl-landing__brand">
            <BrandShieldLensMark />
            <span>VaultLens</span>
          </div>

          <nav aria-label="Product sections" className="vl-nav vl-landing__nav">
            {SECTION_LINKS.map(link => (
              <a
                key={link.href}
                href={link.href}
                className="vl-landing__nav-link"
              >
                {link.label}
              </a>
            ))}
          </nav>

          <UiButton
            variant="primary"
            icon="shield"
            onClick={() => onLaunch()}
          >
            Launch workspace
          </UiButton>
        </div>
      </header>

      <div className="vl-landing__content">
        <section
          aria-labelledby="vl-landing-hero-heading"
          className="vl-landing__hero"
        >
          <div className="vl-landing__hero-copy">
            <UiStatusPill
              tone="privacy"
              icon="shield"
              label="Device Only by default"
            />

            <h1
              id="vl-landing-hero-heading"
              className="vl-heading-welcome vl-landing__hero-title"
            >
              Your knowledge. Your AI. Your control.
            </h1>

            <p className="vl-landing__hero-lead">
              Capture notes, documents, and spreadsheets locally on your device.
              Run deterministic fixed-scale decimal analytics, protect sensitive
              records inside an independent AES-GCM Vault, and inspect every
              outbound byte before any optional cloud request leaves your browser.
            </p>

            <div className="vl-landing__actions">
              <UiButton
                variant="primary"
                icon="shield"
                onClick={() => onLaunch()}
              >
                Launch workspace
              </UiButton>

              {safeRepoUrl ? (
                <a
                  href={safeRepoUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  referrerPolicy="no-referrer"
                  className="vl-btn vl-btn--outline vl-landing__secondary-link"
                >
                  <UiIcon name="document" size={18} />
                  <span>Repository &amp; documentation</span>
                </a>
              ) : (
                <a
                  href="#architecture"
                  className="vl-btn vl-btn--outline vl-landing__secondary-link"
                >
                  <UiIcon name="document" size={18} />
                  <span>Architecture &amp; documentation</span>
                </a>
              )}
            </div>

            <dl
              aria-label="Local-first trust summary"
              className="vl-landing__highlights"
            >
              {TRUST_HIGHLIGHTS.map(item => (
                <div key={item.label} className="vl-landing__highlight">
                  <dd className="vl-landing__highlight-metric vl-tabular">
                    {item.metric}
                  </dd>
                  <dt className="vl-landing__highlight-label">{item.label}</dt>
                </div>
              ))}
            </dl>
          </div>

          <section
            id="architecture"
            aria-labelledby="vl-landing-architecture-heading"
            className="vl-card vl-landing__architecture"
          >
            <div className="vl-landing__architecture-header">
              <h2
                id="vl-landing-architecture-heading"
                className="vl-heading-section"
              >
                Local-first trust architecture
              </h2>
              <p className="vl-text-meta">
                Fail-closed storage, deterministic query math, and explicit per-request outbound consent
              </p>
            </div>

            <figure className="vl-landing__diagram-figure">
              <div className="vl-landing__diagram-svg-wrap">
                <svg
                  className="vl-landing__diagram-svg"
                  viewBox="0 0 720 132"
                  role="img"
                  aria-labelledby={`${diagramTitleId} ${diagramDescId}`}
                >
                  <title id={diagramTitleId}>
                    VaultLens local-first architecture flow
                  </title>
                  <desc id={diagramDescId}>
                    Bidirectional boundary between On-Device Vault and Knowledge,
                    Deterministic DuckDB and Decimal Engine, and Explicit Consent Gate.
                  </desc>

                  <rect
                    x="12"
                    y="16"
                    width="204"
                    height="100"
                    rx="12"
                    fill="var(--color-vault-surface)"
                    stroke="var(--color-vault)"
                    strokeWidth="1.5"
                  />
                  <text
                    x="114"
                    y="54"
                    textAnchor="middle"
                    fill="var(--color-text)"
                    fontSize="13.5"
                    fontWeight="650"
                  >
                    On-Device Vault
                  </text>
                  <text
                    x="114"
                    y="75"
                    textAnchor="middle"
                    fill="var(--color-vault-text)"
                    fontSize="11.5"
                    fontWeight="500"
                  >
                    IndexedDB + AES-GCM tier
                  </text>
                  <text
                    x="114"
                    y="95"
                    textAnchor="middle"
                    fill="var(--color-muted)"
                    fontSize="10.5"
                  >
                    Zero DOM metadata when sealed
                  </text>

                  <path
                    d="M224 66H250M231 59L224 66L231 73M243 59L250 66L243 73"
                    fill="none"
                    stroke="var(--color-primary)"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />

                  <rect
                    x="258"
                    y="16"
                    width="204"
                    height="100"
                    rx="12"
                    fill="var(--color-privacy-surface)"
                    stroke="var(--color-privacy)"
                    strokeWidth="1.5"
                  />
                  <text
                    x="360"
                    y="54"
                    textAnchor="middle"
                    fill="var(--color-text)"
                    fontSize="13.5"
                    fontWeight="650"
                  >
                    DuckDB / Decimal
                  </text>
                  <text
                    x="360"
                    y="75"
                    textAnchor="middle"
                    fill="var(--color-privacy-text)"
                    fontSize="11.5"
                    fontWeight="500"
                  >
                    Fixed-scale math &amp; lineage
                  </text>
                  <text
                    x="360"
                    y="95"
                    textAnchor="middle"
                    fill="var(--color-muted)"
                    fontSize="10.5"
                  >
                    Deterministic BigInt precision
                  </text>

                  <path
                    d="M470 66H496M477 59L470 66L477 73M489 59L496 66L489 73"
                    fill="none"
                    stroke="var(--color-cloud)"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />

                  <rect
                    x="504"
                    y="16"
                    width="204"
                    height="100"
                    rx="12"
                    fill="var(--color-cloud-surface)"
                    stroke="var(--color-cloud)"
                    strokeWidth="1.5"
                  />
                  <text
                    x="606"
                    y="54"
                    textAnchor="middle"
                    fill="var(--color-text)"
                    fontSize="13.5"
                    fontWeight="650"
                  >
                    Explicit Consent Gate
                  </text>
                  <text
                    x="606"
                    y="75"
                    textAnchor="middle"
                    fill="var(--color-cloud-text)"
                    fontSize="11.5"
                    fontWeight="500"
                  >
                    Byte review before egress
                  </text>
                  <text
                    x="606"
                    y="95"
                    textAnchor="middle"
                    fill="var(--color-muted)"
                    fontSize="10.5"
                  >
                    Blocked while Device Only active
                  </text>
                </svg>
              </div>

              <ul className="vl-landing__pillars">
                <li className="vl-landing__pillar">
                  <UiStatusPill
                    tone="vault"
                    icon="lock"
                    label="Local storage & Vault"
                  />
                  <h3 className="vl-heading-card">
                    On-Device Vault &amp; Knowledge
                  </h3>
                  <p className="vl-landing__pillar-desc">
                    Normal workspace records stay in local IndexedDB while sensitive
                    items live in an independent password-derived AES-GCM Vault with
                    zero metadata exposed when locked.
                  </p>
                </li>

                <li className="vl-landing__pillar">
                  <UiStatusPill
                    tone="privacy"
                    icon="table"
                    label="Exact local compute"
                  />
                  <h3 className="vl-heading-card">
                    Deterministic DuckDB/Decimal Engine
                  </h3>
                  <p className="vl-landing__pillar-desc">
                    Typed CSV and workbook datasets execute locally through DuckDB-Wasm
                    and fixed-scale BigInt decimal arithmetic with verbatim source
                    revision lineage.
                  </p>
                </li>

                <li className="vl-landing__pillar">
                  <UiStatusPill
                    tone="cloud"
                    icon="eye"
                    label="Reviewed egress only"
                  />
                  <h3 className="vl-heading-card">Explicit Consent Gate</h3>
                  <p className="vl-landing__pillar-desc">
                    Device Only starts active by default. Optional cloud sessions
                    still require standalone redaction inspection, exact UTF-8
                    payload review, and separate send confirmation.
                  </p>
                </li>
              </ul>
            </figure>
          </section>
        </section>

        <section
          id="features"
          aria-labelledby="vl-landing-features-heading"
          className="vl-landing__section"
        >
          <div className="vl-landing__section-header">
            <h2
              id="vl-landing-features-heading"
              className="vl-heading-section"
            >
              Core workspace capabilities
            </h2>
            <p className="vl-landing__section-lead">
              Six calm, cohesive surfaces designed for local capture, exact
              numeric computation, encrypted secret isolation, and verifiable
              citations.
            </p>
          </div>

          <div className="vl-landing__bento-grid">
            {BENTO_FEATURES.map(feature => (
              <article
                key={feature.title}
                className="vl-card vl-landing__bento-card"
              >
                <div className="vl-landing__bento-top">
                  <span className="vl-landing__bento-icon" aria-hidden="true">
                    <UiIcon name={feature.icon} size={20} />
                  </span>
                  <UiStatusPill
                    tone={feature.badgeTone}
                    label={feature.badgeLabel}
                  />
                </div>
                <h3 className="vl-heading-card">{feature.title}</h3>
                <p className="vl-landing__bento-copy">{feature.description}</p>
                <div className="vl-landing__bento-footer">
                  <UiButton
                    variant="ghost"
                    icon="chevron"
                    iconDirection="right"
                    iconPosition="end"
                    iconSize={16}
                    className="vl-landing__bento-cta"
                    onClick={() => onLaunch()}
                  >
                    {feature.actionLabel}
                  </UiButton>
                </div>
              </article>
            ))}
          </div>
        </section>

        <section
          id="privacy"
          aria-labelledby="vl-landing-privacy-heading"
          className="vl-landing__section"
        >
          <div className="vl-landing__section-header">
            <h2
              id="vl-landing-privacy-heading"
              className="vl-heading-section"
            >
              Privacy guarantees &amp; capability prerequisites
            </h2>
            <p className="vl-landing__section-lead">
              Optional and hardware-dependent capabilities remain disabled by
              default until their browser prerequisites, release verification
              gates, and explicit user consents are satisfied.
            </p>
          </div>

          <div className="vl-card vl-landing__matrix-card">
            <div className="vl-landing__matrix-wrap">
              <table className="vl-landing__matrix-table">
                <thead>
                  <tr>
                    <th scope="col">Capability</th>
                    <th scope="col">Gate &amp; default status</th>
                    <th scope="col">Browser, hardware &amp; consent requirement</th>
                  </tr>
                </thead>
                <tbody>
                  {CAPABILITY_MATRIX.map(row => (
                    <tr key={row.capability} data-capability-row="true">
                      <td className="vl-landing__matrix-capability">
                        {row.capability}
                      </td>
                      <td>
                        <UiStatusPill
                          tone={row.badgeTone}
                          icon={row.badgeIcon}
                          label={row.badgeLabel}
                        />
                      </td>
                      <td className="vl-landing__matrix-detail">
                        {row.prerequisite}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section
          id="faq"
          aria-labelledby="vl-landing-faq-heading"
          className="vl-landing__section"
        >
          <div className="vl-landing__section-header">
            <h2 id="vl-landing-faq-heading" className="vl-heading-section">
              Frequently asked questions
            </h2>
            <p className="vl-landing__section-lead">
              Direct answers on local-first defaults, offline behavior, Vault
              isolation, and backup recovery.
            </p>
          </div>

          <div className="vl-landing__faq-list">
            {FAQ_ITEMS.map(item => (
              <details
                key={item.question}
                className="vl-card vl-landing__faq-item"
              >
                <summary className="vl-landing__faq-summary">
                  <h3 className="vl-heading-card">{item.question}</h3>
                  <span className="vl-landing__faq-chevron" aria-hidden="true">
                    <UiIcon name="chevron" direction="down" size={18} />
                  </span>
                </summary>
                <p className="vl-landing__faq-answer">{item.answer}</p>
              </details>
            ))}
          </div>
        </section>

        <section
          aria-labelledby="vl-landing-cta-heading"
          className="vl-card vl-landing__cta-banner"
        >
          <div className="vl-landing__cta-copy">
            <UiStatusPill
              tone="privacy"
              icon="shield"
              label="No account required · Local IndexedDB"
            />
            <h2 id="vl-landing-cta-heading" className="vl-heading-section">
              Ready to work privately on your device?
            </h2>
            <p className="vl-landing__section-lead">
              Open your local VaultLens workspace immediately. Capture notes,
              inspect spreadsheets with exact decimal precision, or seal
              sensitive items inside your encrypted Vault.
            </p>
          </div>
          <div className="vl-landing__actions">
            <UiButton
              variant="primary"
              icon="shield"
              onClick={() => onLaunch()}
            >
              Launch workspace
            </UiButton>
            <a
              href="#privacy"
              className="vl-btn vl-btn--outline vl-landing__secondary-link"
            >
              <UiIcon name="lock" size={18} />
              <span>Review privacy guarantees</span>
            </a>
          </div>
        </section>
      </div>

      <footer className="vl-landing__footer">
        <div className="vl-landing__footer-inner">
          <div className="vl-landing__footer-copy">
            <div className="vl-landing__brand">
              <BrandShieldLensMark />
              <span>VaultLens</span>
            </div>
            <p className="vl-text-meta">
              Local-first knowledge workspace and deterministic data studio —
              Device Only by default, zero telemetry or automatic cloud egress.
            </p>
          </div>

          <UiButton
            variant="primary"
            icon="shield"
            onClick={() => onLaunch()}
          >
            Launch workspace
          </UiButton>
        </div>
      </footer>
    </div>
  );
}
