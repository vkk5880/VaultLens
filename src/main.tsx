import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import './app/styles.css';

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
  }).render(<StrictMode><App /></StrictMode>);
}
