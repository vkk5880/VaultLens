import { useId } from 'react';
import { UiButton, UiIcon } from './UiButton';
import { UiStatusPill } from './UiStatus';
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
                    y="18"
                    width="204"
                    height="96"
                    rx="12"
                    fill="var(--color-surface)"
                    stroke="var(--color-vault)"
                    strokeWidth="1.5"
                  />
                  <text
                    x="114"
                    y="58"
                    textAnchor="middle"
                    fill="var(--color-text)"
                    fontSize="13"
                    fontWeight="600"
                  >
                    On-Device Vault
                  </text>
                  <text
                    x="114"
                    y="78"
                    textAnchor="middle"
                    fill="var(--color-muted)"
                    fontSize="11"
                  >
                    IndexedDB + AES-GCM tier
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
                    y="18"
                    width="204"
                    height="96"
                    rx="12"
                    fill="var(--color-surface)"
                    stroke="var(--color-privacy)"
                    strokeWidth="1.5"
                  />
                  <text
                    x="360"
                    y="58"
                    textAnchor="middle"
                    fill="var(--color-text)"
                    fontSize="13"
                    fontWeight="600"
                  >
                    DuckDB / Decimal
                  </text>
                  <text
                    x="360"
                    y="78"
                    textAnchor="middle"
                    fill="var(--color-muted)"
                    fontSize="11"
                  >
                    Fixed-scale math &amp; lineage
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
                    y="18"
                    width="204"
                    height="96"
                    rx="12"
                    fill="var(--color-surface)"
                    stroke="var(--color-cloud)"
                    strokeWidth="1.5"
                  />
                  <text
                    x="606"
                    y="58"
                    textAnchor="middle"
                    fill="var(--color-text)"
                    fontSize="13"
                    fontWeight="600"
                  >
                    Explicit Consent Gate
                  </text>
                  <text
                    x="606"
                    y="78"
                    textAnchor="middle"
                    fill="var(--color-muted)"
                    fontSize="11"
                  >
                    Byte review before egress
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
      </div>
    </div>
  );
}
