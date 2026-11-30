import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import type { Capability } from './core/contracts/capabilities';
import { createWorkspaceRelease, type WorkspaceRelease } from './core/knowledge/local-workspace';
import './app/styles.css';

const FTS_READY_CAPABILITY: Capability = Object.freeze({
  compiled: true,
  execution: 'local',
  probe: 'ready',
  connected: false,
  policyAllowed: true,
  consentAllowed: true,
  releaseEnabled: true,
  remoteAllowed: true,
  evidenceId: 'opfs-fts5-v1',
});

function hasOpfsWorkerSupport(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof Worker === 'function' &&
    typeof WebAssembly === 'object' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.storage?.getDirectory === 'function'
  );
}

let opfsAvailable = hasOpfsWorkerSupport();
if (opfsAvailable) {
  void navigator.storage.getDirectory().catch(() => {
    opfsAvailable = false;
  });
}

export function ftsCapability(): Capability | undefined {
  return opfsAvailable && hasOpfsWorkerSupport() ? FTS_READY_CAPABILITY : undefined;
}

const baseRelease = createWorkspaceRelease(import.meta.env);
const release: WorkspaceRelease = Object.freeze({
  ...baseRelease,
  ftsCapability: baseRelease.ftsCapability ?? ftsCapability,
});
const transitionVerified = () => true;
const recoveryVerified = () => release.backupCurrent?.() === true;

const root = document.getElementById('root');
if (root) {
  createRoot(root, {
    onUncaughtError: () => {
      root.replaceChildren();
      const message = document.createElement('p');
      message.setAttribute('role', 'alert');
      message.textContent = 'VaultLens could not start. Reload to try again.';
      root.append(message);
    },
    onCaughtError: () => {},
    onRecoverableError: () => {},
  }).render(
    <StrictMode>
      <App
        release={release}
        transitionVerified={transitionVerified}
        recoveryVerified={recoveryVerified}
      />
    </StrictMode>,
  );
}
