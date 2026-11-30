import {
  chromium,
  expect,
  test as base,
  type BrowserContext,
  type Page,
  type Worker,
} from '@playwright/test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
export const EXTENSION_DIST_DIR = resolve(currentDir, '../../dist');
const FALLBACK_SYSTEM_CHROMIUM = '/usr/bin/chromium';

function resolveChromiumExecutablePath(): string | undefined {
  const fromEnv = process.env.VAULTLENS_CHROMIUM_PATH?.trim();
  if (fromEnv && fromEnv.length > 0) {
    return fromEnv;
  }
  const bundled = chromium.executablePath();
  if (bundled && existsSync(bundled)) {
    return bundled;
  }
  if (existsSync(FALLBACK_SYSTEM_CHROMIUM)) {
    return FALLBACK_SYSTEM_CHROMIUM;
  }
  return undefined;
}

interface CdpTargetSummary {
  readonly targetId: string;
  readonly type: string;
  readonly url: string;
}

export interface ExtensionFixtures {
  readonly context: BrowserContext;
  readonly extensionId: string;
  readonly serviceWorker: Worker;
  readonly openPopupPage: () => Promise<Page>;
  readonly openSidePanelPage: () => Promise<Page>;
  readonly openWorkspacePage: (queryOrHash?: string) => Promise<Page>;
  readonly triggerExtensionActionOnTab: (targetPage: Page) => Promise<Page>;
}

export const test = base.extend<ExtensionFixtures>({
  context: async ({}, use) => {
    if (!existsSync(resolve(EXTENSION_DIST_DIR, 'manifest.json'))) {
      throw new Error(
        `Built MV3 bundle missing at ${EXTENSION_DIST_DIR}. Run "node extension/scripts/build-extension.mjs" first.`,
      );
    }

    const userDataDir = mkdtempSync(resolve(tmpdir(), 'vaultlens-mv3-e2e-'));
    const executablePath = resolveChromiumExecutablePath();

    const context = await chromium.launchPersistentContext(userDataDir, {
      ...(executablePath ? { executablePath } : {}),
      headless: false,
      acceptDownloads: true,
      args: [
        '--headless=new',
        '--enable-unsafe-extension-debugging',
        `--disable-extensions-except=${EXTENSION_DIST_DIR}`,
        `--load-extension=${EXTENSION_DIST_DIR}`,
        '--no-first-run',
        '--no-default-browser-check',
      ],
    });

    try {
      await use(context);
    } finally {
      await context.close().catch(() => undefined);
      rmSync(userDataDir, { recursive: true, force: true });
    }
  },

  serviceWorker: async ({ context }, use) => {
    let [sw] = context.serviceWorkers();
    if (!sw) {
      sw = await context.waitForEvent('serviceworker', { timeout: 20_000 });
    }
    await expect.poll(() => sw.url()).toMatch(/^chrome-extension:\/\/[a-p]{32}\/background\.js$/);
    await expect
      .poll(
        () =>
          sw.evaluate(
            () =>
              typeof (
                globalThis as {
                  chrome?: { runtime?: { getManifest?: unknown } };
                }
              ).chrome?.runtime?.getManifest === 'function',
          ),
        { timeout: 15_000 },
      )
      .toBe(true);
    await use(sw);
  },

  extensionId: async ({ serviceWorker }, use) => {
    const parsed = new URL(serviceWorker.url());
    await use(parsed.hostname);
  },

  openPopupPage: async ({ context, extensionId }, use) => {
    const openPopup = async (): Promise<Page> => {
      const page = await context.newPage();
      await page.setViewportSize({ width: 400, height: 540 });
      await page.goto(`chrome-extension://${extensionId}/popup.html`);
      await page.getByTestId('popup-app-shell').waitFor({ state: 'visible' });
      return page;
    };
    await use(openPopup);
  },

  openSidePanelPage: async ({ context, extensionId }, use) => {
    const openSidePanel = async (): Promise<Page> => {
      const page = await context.newPage();
      await page.setViewportSize({ width: 360, height: 720 });
      await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
      await page.locator('[data-ext-surface="sidepanel"]').waitFor({ state: 'visible' });
      return page;
    };
    await use(openSidePanel);
  },

  openWorkspacePage: async ({ context, extensionId }, use) => {
    const openWorkspace = async (queryOrHash = ''): Promise<Page> => {
      const suffix =
        queryOrHash.length === 0 || queryOrHash.startsWith('?') || queryOrHash.startsWith('#')
          ? queryOrHash
          : `?${queryOrHash}`;
      const page = await context.newPage();
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(`chrome-extension://${extensionId}/workspace.html${suffix}`);
      await page.locator('[data-ext-surface="workspace"]').waitFor({ state: 'visible' });
      return page;
    };
    await use(openWorkspace);
  },

  triggerExtensionActionOnTab: async ({ context, extensionId, openPopupPage }, use) => {
    const triggerAction = async (targetPage: Page): Promise<Page> => {
      await targetPage.bringToFront();
      const targetUrl = targetPage.url();
      const browser = context.browser();
      if (!browser) {
        throw new Error('Browser handle unavailable for CDP Extensions.triggerAction');
      }

      const popupUrlPrefix = `chrome-extension://${extensionId}/popup.html`;
      const existingPages = new Set(context.pages());

      const browserCdp = await browser.newBrowserCDPSession();
      try {
        const { targetInfos } = (await browserCdp.send('Target.getTargets', {
          filter: [{}],
        })) as { targetInfos: CdpTargetSummary[] };

        const tabTarget = targetInfos.find(
          info => info.type === 'tab' && info.url === targetUrl,
        );
        if (!tabTarget) {
          throw new Error(`Unable to locate Chromium tab target for URL ${targetUrl}`);
        }

        const nativePopupPromise = context
          .waitForEvent('page', {
            predicate: p => !existingPages.has(p),
            timeout: 1_500,
          })
          .catch(() => null);

        const sendRawCdp = browserCdp.send.bind(browserCdp) as (
          method: string,
          params?: Record<string, unknown>,
        ) => Promise<unknown>;
        await sendRawCdp('Extensions.triggerAction', {
          id: extensionId,
          targetId: tabTarget.targetId,
        });

        const nativePopup = await nativePopupPromise;
        if (nativePopup) {
          await nativePopup.waitForURL(u => u.toString().startsWith(popupUrlPrefix), {
            timeout: 5_000,
          });
          await nativePopup.getByTestId('popup-app-shell').waitFor({ state: 'visible' });
          return nativePopup;
        }

        return openPopupPage();
      } finally {
        await browserCdp.detach().catch(() => undefined);
      }
    };

    await use(triggerAction);
  },
});

export { expect };
