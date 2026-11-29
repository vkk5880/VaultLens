import { useCallback, useEffect, useState } from 'react';
import type { WorkspaceRelease } from '../core/knowledge/local-workspace';
import { LandingPage } from '../components/LandingPage';
import { LocalKnowledge } from '../components/LocalKnowledge';
import { WorkspaceFrame } from '../components/WorkspaceFrame';

export interface AppProps {
  release?: WorkspaceRelease | undefined;
  transitionVerified?: (() => boolean) | undefined;
  recoveryVerified?: (() => boolean) | undefined;
}

const ABOUT_HASH = '#about';
const LANDING_SECTION_HASHES = new Set([
  ABOUT_HASH,
  '#features',
  '#privacy',
  '#architecture',
  '#faq',
]);

function isInitialAboutRoute(): boolean {
  return typeof window !== 'undefined' && window.location.hash === ABOUT_HASH;
}

export function App({
  release,
  transitionVerified,
  recoveryVerified,
}: AppProps) {
  const [showLanding, setShowLanding] = useState<boolean>(isInitialAboutRoute);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleHashChange = () => {
      const hash = window.location.hash;
      if (hash === ABOUT_HASH) {
        setShowLanding(true);
      } else if (!hash || hash === '#' || !LANDING_SECTION_HASHES.has(hash)) {
        setShowLanding(false);
      }
    };
    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const handleLaunch = useCallback(() => {
    if (typeof window !== 'undefined' && window.location.hash) {
      const cleanUrl = `${window.location.pathname}${window.location.search}`;
      window.history.replaceState(null, '', cleanUrl);
    }
    setShowLanding(false);
  }, []);

  if (showLanding) {
    return (
      <>
        <a className="skip-link" href="#about-main">
          Skip to product overview
        </a>
        <main id="about-main" tabIndex={-1} aria-label="VaultLens product overview">
          <LandingPage onLaunch={handleLaunch} />
        </main>
      </>
    );
  }

  return (
    <>
      <a className="skip-link" href="#workspace-main">
        Skip to workspace content
      </a>
      <WorkspaceFrame>
        <LocalKnowledge
          {...(release ? { release } : {})}
          {...(transitionVerified ? { transitionVerified } : {})}
          {...(recoveryVerified ? { recoveryVerified } : {})}
        />
      </WorkspaceFrame>
    </>
  );
}
