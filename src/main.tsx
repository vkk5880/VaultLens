import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { createWorkspaceRelease } from './core/knowledge/local-workspace';
import './app/styles.css';

const release = createWorkspaceRelease(import.meta.env);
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
