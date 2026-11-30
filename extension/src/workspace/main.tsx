import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import '@web/app/styles.css';
import { WorkspaceTabApp } from './WorkspaceTabApp';

export function mountWorkspaceTab(
  rootElement: HTMLElement | null = typeof document !== 'undefined'
    ? document.getElementById('root')
    : null,
): Root | null {
  if (!rootElement) {
    return null;
  }

  const reactRoot = createRoot(rootElement, {
    onUncaughtError: () => {
      rootElement.replaceChildren();
      const message = document.createElement('p');
      message.setAttribute('role', 'alert');
      message.textContent = 'VaultLens Studio could not start. Reload this tab to try again.';
      rootElement.append(message);
    },
    onCaughtError: () => {},
    onRecoverableError: () => {},
  });

  reactRoot.render(
    <StrictMode>
      <WorkspaceTabApp />
    </StrictMode>,
  );

  return reactRoot;
}

mountWorkspaceTab();
