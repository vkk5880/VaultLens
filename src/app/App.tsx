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
  if (typeof window === 'undefined') return false;
  return LANDING_SECTION_HASHES.has(window.location.hash);
}

export function App({
  release,
  transitionVerified,
  recoveryVerified,
}: AppProps) {
  const [showLanding, setShowLanding] = useState<boolean>(isInitialAboutRoute);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const scrollToHash = (hash: string) => {
      if (hash && hash !== ABOUT_HASH && LANDING_SECTION_HASHES.has(hash) && typeof document !== 'undefined') {
        const targetId = hash.slice(1);
        window.requestAnimationFrame(() => {
          document.getElementById(targetId)?.scrollIntoView({ block: 'start' });
        });
      }
    };
    scrollToHash(window.location.hash);
    const handleHashChange = () => {
      const hash = window.location.hash;
      if (LANDING_SECTION_HASHES.has(hash)) {
        setShowLanding(true);
        scrollToHash(hash);
      } else {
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
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      window.requestAnimationFrame(() => {
        const mainEl = document.getElementById('workspace-main');
        mainEl?.focus();
      });
    }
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
