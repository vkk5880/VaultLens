import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '@web/app/styles.css';
import { createExtensionWorkspaceRelease } from '../host/extension-release';
import { SidePanelApp } from './SidePanelApp';

export function mountSidePanelRoot(
  container: HTMLElement | null = typeof document !== 'undefined'
    ? document.getElementById('root')
    : null,
): Root | null {
  if (!container) return null;

  const releaseBundle = createExtensionWorkspaceRelease(import.meta.env);
  const reactRoot = createRoot(container, {
    onUncaughtError: () => {
      container.replaceChildren();
      const message = document.createElement('p');
      message.setAttribute('role', 'alert');
      message.textContent = 'VaultLens Side Panel could not start. Reload to try again.';
      container.append(message);
    },
    onCaughtError: () => {},
    onRecoverableError: () => {},
  });

  reactRoot.render(
    <StrictMode>
      <SidePanelApp releaseBundle={releaseBundle} />
    </StrictMode>,
  );

  return reactRoot;
}

mountSidePanelRoot();
