import { expect, test, type Locator, type Page } from '@playwright/test';
import { recordRequests } from './helpers';

interface ViewportSpec {
  readonly name: string;
  readonly width: number;
  readonly height: number;
  readonly mobile: boolean;
}

const VIEWPORTS: readonly ViewportSpec[] = [
  { name: 'mobile-320', width: 320, height: 640, mobile: true },
  { name: 'mobile-360', width: 360, height: 800, mobile: true },
  { name: 'tablet-768', width: 768, height: 1024, mobile: false },
  { name: 'desktop-1024', width: 1024, height: 768, mobile: false },
  { name: 'wide-1440', width: 1440, height: 900, mobile: false },
];

type ThemeMode = 'light' | 'dark';
const THEMES: readonly ThemeMode[] = ['light', 'dark'];

const THEME_TOKENS: Readonly<
  Record<
    ThemeMode,
    {
      readonly canvas: string;
      readonly surface: string;
      readonly text: string;
      readonly primary: string;
      readonly canvasRgb: string;
    }
  >
> = {
  light: {
    canvas: '#F7F8FC',
    surface: '#FFFFFF',
    text: '#172033',
    primary: '#6154E8',
    canvasRgb: 'rgb(247, 248, 252)',
  },
  dark: {
    canvas: '#0C0F17',
    surface: '#171C29',
    text: '#F1F3F9',
    primary: '#A79AFF',
    canvasRgb: 'rgb(12, 15, 23)',
  },
};

type NavSectionLabel =
  | 'Chats'
  | 'Knowledge'
  | 'Vault (locked)'
  | 'Vault (unlocked)'
  | 'Notes'
  | 'Analytics'
  | 'Settings';

const SETTINGS_TAB_LABELS = [
  'General',
  'Privacy & security',
  'AI models',
  'Offline setup',
  'Storage & maintenance',
  'Account & sync',
  'Backup & restore',
  'Privacy activity',
  'About',
] as const;

const SYNTHETIC_CHAT_TITLE = 'Synthetic Responsive Chat';
const SYNTHETIC_USER_PROMPT =
  'Summarize the synthetic Q1 ledger totals and include a compact table and verification snippet.';
const SYNTHETIC_ASSISTANT_MARKDOWN = [
  '## Quarterly Ledger Summary',
  '',
  'All values below are synthetic test fixtures stored locally on this device.',
  '',
  '| Category | Amount (USD) | Notes |',
  '| --- | --- | --- |',
  '| Operations | 87.50 | Local infra |',
  '| Supplies | 12.50 | Office fixtures |',
  '',
  '```ts',
  'const operationsMinor = 8750n;',
  'const suppliesMinor = 1250n;',
  'const totalMinor = operationsMinor + suppliesMinor;',
  '```',
].join('\n');

const SYNTHETIC_NOTE_TITLE = 'Synthetic Field Note';
const SYNTHETIC_NOTE_BODY = [
  '# Field Inspection Note',
  '',
  'Synthetic local note for responsive browser and editor verification.',
].join('\n');

async function waitForWorkspaceReady(page: Page): Promise<void> {
  await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: 'Local storage ready.' }).first(),
  ).toBeVisible({ timeout: 15_000 });
}

async function setViewportAndTheme(
  page: Page,
  viewport: { width: number; height: number },
  theme: ThemeMode,
): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.setViewportSize({ width: viewport.width, height: viewport.height });
}

async function navigateSection(
  page: Page,
  sectionName: NavSectionLabel,
  viewportWidth: number,
): Promise<void> {
  const actualWidth = page.viewportSize()?.width ?? viewportWidth;
  if (actualWidth < 768) {
    const toggle = page.getByRole('button', { name: 'Open navigation menu' });
    await toggle.click();
    const drawer = page.getByRole('dialog', { name: 'VaultLens' });
    await expect(drawer).toBeVisible();
    await drawer.getByRole('button', { name: sectionName, exact: true }).click();
    await expect(drawer).toHaveCount(0);
    return;
  }

  const sidebar = page.getByRole('complementary', { name: 'Workspace navigation' });
  await sidebar.getByRole('button', { name: sectionName, exact: true }).click();
}

async function openChatFromSidebar(
  page: Page,
  chatTitle: string,
  viewportWidth: number,
): Promise<void> {
  const actualWidth = page.viewportSize()?.width ?? viewportWidth;
  if (actualWidth < 768) {
    await page.getByRole('button', { name: 'Open navigation menu' }).click();
    const drawer = page.getByRole('dialog', { name: 'VaultLens' });
    await expect(drawer).toBeVisible();
    await drawer
      .getByRole('navigation', { name: 'Chat history' })
      .getByRole('button', { name: chatTitle })
      .click();
    await expect(drawer).toHaveCount(0);
    return;
  }

  const sidebar = page.getByRole('complementary', { name: 'Workspace navigation' });
  await sidebar
    .getByRole('navigation', { name: 'Chat history' })
    .getByRole('button', { name: chatTitle })
    .click();
}

async function assertNoRootOverflow(page: Page, label: string): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(metrics.scrollWidth, `${label}: root scrollWidth <= innerWidth`).toBeLessThanOrEqual(
    metrics.innerWidth,
  );
}

async function assertThemeTokens(
  page: Page,
  theme: ThemeMode,
  label: string,
): Promise<void> {
  const actual = await page.evaluate(() => {
    const rootStyle = getComputedStyle(document.documentElement);
    const bodyStyle = getComputedStyle(document.body);
    return {
      canvas: rootStyle.getPropertyValue('--color-canvas').trim().toUpperCase(),
      surface: rootStyle.getPropertyValue('--color-surface').trim().toUpperCase(),
      text: rootStyle.getPropertyValue('--color-text').trim().toUpperCase(),
      primary: rootStyle.getPropertyValue('--color-primary').trim().toUpperCase(),
      bodyBg: bodyStyle.backgroundColor,
    };
  });
  const expected = THEME_TOKENS[theme];
  expect(actual.canvas, `${label}: --color-canvas`).toBe(expected.canvas);
  expect(actual.surface, `${label}: --color-surface`).toBe(expected.surface);
  expect(actual.text, `${label}: --color-text`).toBe(expected.text);
  expect(actual.primary, `${label}: --color-primary`).toBe(expected.primary);
  expect(actual.bodyBg, `${label}: body backgroundColor`).toBe(expected.canvasRgb);
}

async function assertShellGeometry(
  page: Page,
  viewport: ViewportSpec,
  label: string,
): Promise<void> {
  await page.evaluate(() => {
    const scroller = document.querySelector('.vl-shell__scroll');
    if (scroller) scroller.scrollTop = 0;
    window.scrollTo(0, 0);
  });

  const topbar = page.locator('header.vl-shell__topbar');
  const main = page.locator('#workspace-main');
  await expect(topbar).toBeVisible();
  await expect(main).toBeVisible();

  const topbarBox = await topbar.boundingBox();
  const mainBox = await main.boundingBox();
  expect(topbarBox, `${label}: topbar boundingBox`).not.toBeNull();
  expect(mainBox, `${label}: main boundingBox`).not.toBeNull();

  if (!topbarBox || !mainBox) return;

  expect(topbarBox.x, `${label}: topbar left >= 0`).toBeGreaterThanOrEqual(-0.5);
  expect(
    topbarBox.x + topbarBox.width,
    `${label}: topbar right <= viewport`,
  ).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(mainBox.x, `${label}: main left >= 0`).toBeGreaterThanOrEqual(-0.5);
  expect(
    mainBox.x + mainBox.width,
    `${label}: main right <= viewport`,
  ).toBeLessThanOrEqual(viewport.width + 0.5);
  expect(
    topbarBox.y + topbarBox.height,
    `${label}: topbar does not overlap main`,
  ).toBeLessThanOrEqual(mainBox.y + 1);

  if (viewport.mobile) {
    await expect(page.getByRole('button', { name: 'Open navigation menu' })).toBeVisible();
    return;
  }

  const sidebar = page.getByRole('complementary', { name: 'Workspace navigation' });
  await expect(sidebar).toBeVisible();
  const sidebarBox = await sidebar.boundingBox();
  expect(sidebarBox, `${label}: sidebar boundingBox`).not.toBeNull();
  if (!sidebarBox) return;

  expect(
    sidebarBox.x + sidebarBox.width,
    `${label}: sidebar does not overlap topbar`,
  ).toBeLessThanOrEqual(topbarBox.x + 1);
  expect(
    sidebarBox.x + sidebarBox.width,
    `${label}: sidebar does not overlap main`,
  ).toBeLessThanOrEqual(mainBox.x + 1);

  if (viewport.width === 768) {
    expect(sidebarBox.width, `${label}: tablet icon rail width`).toBeLessThanOrEqual(65);
  } else {
    expect(sidebarBox.width, `${label}: desktop sidebar width`).toBeGreaterThanOrEqual(260);
  }
}

async function assertMobileTouchTargets(page: Page, label: string): Promise<void> {
  const violations = await page.evaluate(() => {
    const roots = [
      document.querySelector('header.vl-shell__topbar'),
      document.querySelector('#workspace-main'),
      ...Array.from(document.querySelectorAll('[role="dialog"]')),
    ].filter((el): el is Element => el !== null);

    const issues: string[] = [];
    const selector =
      'button, select, input:not([type="checkbox"]):not([type="radio"]), [role="tab"], summary';

    for (const root of roots) {
      for (const node of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const rect = node.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        if (rect.height < 43.5) {
          const name =
            node.getAttribute('aria-label') ||
            node.textContent?.trim().slice(0, 40) ||
            node.tagName.toLowerCase();
          issues.push(`${name}: height=${rect.height.toFixed(1)}px`);
        }
      }
    }
    return issues;
  });

  expect(violations, `${label}: mobile touch target heights >= 44px`).toEqual([]);
}

async function assertFocusNotObscured(
  target: Locator,
  label: string,
  options: { insideComposer?: boolean } = {},
): Promise<void> {
  await target.scrollIntoViewIfNeeded();
  await target.focus();
  await expect(target).toBeFocused();

  const check = await target.evaluate(
    (el, opts) => {
      const rect = el.getBoundingClientRect();
      const topbar = document.querySelector('header.vl-shell__topbar')?.getBoundingClientRect();
      const composer = document.querySelector('.vl-composer-dock')?.getBoundingClientRect();
      const cx = Math.min(window.innerWidth - 1, Math.max(0, rect.left + rect.width / 2));
      const cy = Math.min(window.innerHeight - 1, Math.max(0, rect.top + rect.height / 2));
      const hit = document.elementFromPoint(cx, cy);
      return {
        rect: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        topbarBottom: topbar ? topbar.bottom : 0,
        composerTop: composer ? composer.top : null,
        composerBottom: composer ? composer.bottom : null,
        hitInsideTarget: hit !== null && (hit === el || el.contains(hit) || hit.contains(el)),
        insideComposer: Boolean(opts.insideComposer),
      };
    },
    { insideComposer: Boolean(options.insideComposer) },
  );

  expect(check.rect.top, `${label}: focused element top >= topbar bottom`).toBeGreaterThanOrEqual(
    check.topbarBottom - 1,
  );
  expect(check.rect.bottom, `${label}: focused element bottom <= viewport`).toBeLessThanOrEqual(
    check.viewport.height + 1,
  );
  expect(check.hitInsideTarget, `${label}: elementFromPoint hits focused control`).toBe(true);

  if (!check.insideComposer && check.composerTop !== null && check.composerBottom !== null) {
    const aboveComposer = check.rect.bottom <= check.composerTop + 1;
    const belowComposer = check.rect.top >= check.composerBottom - 1;
    expect(
      aboveComposer || belowComposer,
      `${label}: focused control outside composer is not obscured by sticky composer`,
    ).toBe(true);
  }
}

async function seedSyntheticNormalRecords(
  page: Page,
  records: ReadonlyArray<{
    id: string;
    kind: 'chat' | 'note';
    title: string;
    tags: readonly string[];
    fields: Record<string, unknown>;
    updatedAt: string;
  }>,
): Promise<void> {
  await page.evaluate(async entries => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('vaultlens-knowledge');
      req.onerror = () => reject(req.error);
      req.onsuccess = () => resolve(req.result);
    });

    try {
      const tx = db.transaction(['settings', 'normalRecords', 'revisions'], 'readwrite');
      const settingsStore = tx.objectStore('settings');
      const normalStore = tx.objectStore('normalRecords');
      const revisionsStore = tx.objectStore('revisions');

      const profileRow = await new Promise<{ key: string; value: unknown } | undefined>(
        (resolve, reject) => {
          const getReq = settingsStore.get('origin:localProfile');
          getReq.onerror = () => reject(getReq.error);
          getReq.onsuccess = () => resolve(getReq.result as { key: string; value: unknown } | undefined);
        },
      );
      const epochRow = await new Promise<{ key: string; value: unknown } | undefined>(
        (resolve, reject) => {
          const getReq = settingsStore.get('origin:policyEpoch');
          getReq.onerror = () => reject(getReq.error);
          getReq.onsuccess = () => resolve(getReq.result as { key: string; value: unknown } | undefined);
        },
      );

      if (!profileRow || typeof profileRow.value !== 'string') {
        throw new Error('Missing origin:localProfile');
      }
      const profileId = profileRow.value;
      const policyEpoch = typeof epochRow?.value === 'number' ? epochRow.value : 0;

      for (const entry of entries) {
        const value = {
          metadata: {
            schemaVersion: 1,
            id: entry.id,
            profileId,
            revision: 1,
            kind: entry.kind,
            policy: {
              storage: 'NORMAL',
              egress: 'NEVER',
              sync: 'NEVER',
              version: 1,
            },
            createdAt: entry.updatedAt,
            updatedAt: entry.updatedAt,
            state: 'active',
            lineage: [],
            origin: 'captured',
          },
          payload: {
            title: entry.title,
            tags: [...entry.tags],
            capturedAt: entry.updatedAt,
            mime: null,
            hash: null,
            fields: entry.fields,
          },
        };
        normalStore.put({ profileId, id: entry.id, value, policyEpoch });
        revisionsStore.put({ profileId, id: entry.id, revision: 1, value });
      }

      settingsStore.delete(`profile:${profileId}:canonicalBytes`);

      await new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }, records);
}

test.describe('UI-16.02 responsive visual & geometry regression suite', () => {
  test('Welcome zero-state, Global Privacy HUD, and Landing Page pass geometry and Light/Dark tokens across 320-1440px', async ({
    page,
    context,
    baseURL,
  }) => {
    if (!baseURL) throw new Error('Missing baseURL');
    const recorder = recordRequests(context, new URL(baseURL).origin);
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    try {
      await page.goto('/');
      await waitForWorkspaceReady(page);

      const hud = page.getByRole('region', { name: 'Global privacy HUD' });
      await expect(hud.getByText('Verifying privacy…')).toBeVisible();
      await expect(hud.getByRole('button', { name: 'Vault locked' })).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Your knowledge. Your control.' }),
      ).toBeVisible();

      for (const viewport of VIEWPORTS) {
        for (const theme of THEMES) {
          const label = `Welcome ${viewport.name} ${theme}`;
          await setViewportAndTheme(page, viewport, theme);
          await assertThemeTokens(page, theme, label);
          await assertNoRootOverflow(page, label);
          await assertShellGeometry(page, viewport, label);
          await expect(hud.getByText('Verifying privacy…')).toBeVisible();
          await expect(hud.getByRole('button', { name: 'Vault locked' })).toBeVisible();
          if (viewport.mobile) {
            await assertMobileTouchTargets(page, label);
          }
        }
      }

      // Verify static product overview (#about / LandingPage) across representative breakpoints & themes
      await page.goto('/#about');
      await expect(page.getByRole('main', { name: 'VaultLens product overview' })).toBeVisible();
      await expect(
        page.getByRole('heading', { name: 'Your knowledge. Your AI. Your control.' }),
      ).toBeVisible();

      for (const viewport of VIEWPORTS) {
        for (const theme of THEMES) {
          const label = `Landing ${viewport.name} ${theme}`;
          await setViewportAndTheme(page, viewport, theme);
          await assertThemeTokens(page, theme, label);
          await assertNoRootOverflow(page, label);
          const headerBox = await page.locator('header.vl-landing__header').boundingBox();
          const heroBox = await page.locator('#vl-landing-hero-heading').boundingBox();
          expect(headerBox, `${label}: landing header box`).not.toBeNull();
          expect(heroBox, `${label}: landing hero heading box`).not.toBeNull();
          if (headerBox && heroBox) {
            expect(headerBox.x + headerBox.width).toBeLessThanOrEqual(viewport.width + 0.5);
            expect(headerBox.y + headerBox.height).toBeLessThanOrEqual(heroBox.y + 2);
          }
        }
      }

      expect(pageErrors).toEqual([]);
      expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
    } finally {
      recorder.dispose();
    }
  });

  test('Chat transcript, sticky composer, Execution inspector drawer, and focus-not-obscured pass across 320-1440px in Light/Dark', async ({
    page,
    context,
    baseURL,
  }) => {
    if (!baseURL) throw new Error('Missing baseURL');
    const recorder = recordRequests(context, new URL(baseURL).origin);
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    try {
      await page.goto('/');
      await waitForWorkspaceReady(page);

      const userTurnId = crypto.randomUUID();
      const assistantTurnId = crypto.randomUUID();
      const branchId = crypto.randomUUID();
      await seedSyntheticNormalRecords(page, [
        {
          id: crypto.randomUUID(),
          kind: 'chat',
          title: SYNTHETIC_CHAT_TITLE,
          tags: ['synthetic', 'visual'],
          updatedAt: '2026-01-15T10:00:00.000Z',
          fields: {
            text: `${SYNTHETIC_USER_PROMPT}\n${SYNTHETIC_ASSISTANT_MARKDOWN}`,
            turns: [
              {
                id: userTurnId,
                parentId: null,
                branchId,
                role: 'user',
                text: SYNTHETIC_USER_PROMPT,
                status: 'complete',
                evidence: [],
              },
              {
                id: assistantTurnId,
                parentId: userTurnId,
                branchId,
                role: 'assistant',
                text: SYNTHETIC_ASSISTANT_MARKDOWN,
                status: 'complete',
                evidence: [],
              },
            ],
          },
        },
      ]);

      await page.reload();
      await waitForWorkspaceReady(page);

      await openChatFromSidebar(page, SYNTHETIC_CHAT_TITLE, 1280);
      const chat = page.getByRole('region', { name: 'Local chat history' });
      await expect(chat).toBeVisible();
      await expect(chat.getByRole('article', { name: 'User message' })).toBeVisible();

      const assistantTurn = chat.getByRole('article', { name: 'Assistant response' });
      await expect(assistantTurn).toBeVisible();
      const markdownPreview = assistantTurn.getByLabel('Markdown preview');
      await expect(markdownPreview).toBeVisible();
      await expect(markdownPreview.getByText('Quarterly Ledger Summary')).toBeVisible();
      await expect(markdownPreview.locator('table')).toBeVisible();
      await expect(markdownPreview.locator('pre code')).toBeVisible();

      for (const viewport of VIEWPORTS) {
        for (const theme of THEMES) {
          const label = `Chat ${viewport.name} ${theme}`;
          await setViewportAndTheme(page, viewport, theme);
          await assertThemeTokens(page, theme, label);
          await assertNoRootOverflow(page, label);
          await assertShellGeometry(page, viewport, label);

          const composerDock = chat.locator('.vl-composer-dock');
          await composerDock.evaluate(el => el.scrollIntoView({ block: 'start' }));
          const topbarBox = await page.locator('header.vl-shell__topbar').boundingBox();
          const composerBox = await composerDock.boundingBox();
          expect(topbarBox).not.toBeNull();
          expect(composerBox).not.toBeNull();
          if (topbarBox && composerBox) {
            expect(composerBox.x).toBeGreaterThanOrEqual(-0.5);
            expect(composerBox.x + composerBox.width).toBeLessThanOrEqual(viewport.width + 0.5);
            expect(composerBox.y, `${label}: composer below topbar`).toBeGreaterThanOrEqual(
              topbarBox.y + topbarBox.height - 1,
            );
          }

          await assertFocusNotObscured(chat.getByLabel('Draft'), `${label} Draft`, {
            insideComposer: true,
          });
          await assertFocusNotObscured(
            chat.getByRole('button', { name: 'More actions' }),
            `${label} More actions`,
            { insideComposer: true },
          );
          await assertFocusNotObscured(
            assistantTurn.getByRole('button', { name: 'Copy response' }),
            `${label} Copy response`,
          );

          if (viewport.mobile) {
            await assertMobileTouchTargets(page, label);
          }
        }
      }

      // Execution inspector right studio drawer across representative breakpoints (1440 docked, 1024 overlay, 360 full-screen)
      for (const viewport of [
        { name: 'wide-1440', width: 1440, height: 900, mobile: false },
        { name: 'desktop-1024', width: 1024, height: 768, mobile: false },
        { name: 'mobile-360', width: 360, height: 800, mobile: true },
      ] as const) {
        await setViewportAndTheme(page, viewport, 'light');
        const inspectorBtn = page
          .locator('header.vl-shell__topbar')
          .getByRole('button', { name: 'Execution inspector' });
        await inspectorBtn.click();
        const studio = page.getByRole('complementary', { name: 'Execution inspector' });
        await expect(studio).toBeVisible();
        await assertNoRootOverflow(page, `Inspector ${viewport.name}`);
        const studioBox = await studio.boundingBox();
        expect(studioBox).not.toBeNull();
        if (studioBox) {
          expect(studioBox.x + studioBox.width).toBeLessThanOrEqual(viewport.width + 0.5);
        }
        await studio.getByRole('button', { name: 'Close execution inspector' }).click();
        await expect(studio).toHaveCount(0);
      }

      expect(pageErrors).toEqual([]);
      expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
    } finally {
      recorder.dispose();
    }
  });

  test('Knowledge browser, record detail editor, and Sealed Vault gate uphold reflow and zero protected DOM invariants', async ({
    page,
    context,
    baseURL,
  }) => {
    if (!baseURL) throw new Error('Missing baseURL');
    const recorder = recordRequests(context, new URL(baseURL).origin);
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    try {
      await page.goto('/');
      await waitForWorkspaceReady(page);

      await seedSyntheticNormalRecords(page, [
        {
          id: crypto.randomUUID(),
          kind: 'note',
          title: SYNTHETIC_NOTE_TITLE,
          tags: ['synthetic', 'field'],
          updatedAt: '2026-01-16T09:00:00.000Z',
          fields: { text: SYNTHETIC_NOTE_BODY },
        },
      ]);

      await page.reload();
      await waitForWorkspaceReady(page);

      // Open Knowledge browser, open synthetic record detail editor & Markdown preview
      await navigateSection(page, 'Knowledge', 1280);
      const knowledgeWorkspace = page.getByRole('region', { name: 'Knowledge workspace' });
      await expect(knowledgeWorkspace).toBeVisible();
      await expect(
        knowledgeWorkspace.getByRole('form', { name: 'Search and filter local knowledge' }),
      ).toBeVisible();

      const recordList = knowledgeWorkspace.getByRole('list', { name: 'Knowledge records' });
      await expect(recordList).toBeVisible();
      await recordList.getByRole('button', { name: new RegExp(SYNTHETIC_NOTE_TITLE) }).click();

      const editorForm = page.getByRole('form', { name: 'Edit local record' });
      await expect(editorForm).toBeVisible();
      await editorForm.getByRole('button', { name: 'Preview Markdown', exact: true }).click();
      await expect(editorForm.getByLabel('Markdown preview')).toBeVisible();

      for (const viewport of VIEWPORTS) {
        for (const theme of THEMES) {
          const label = `Knowledge ${viewport.name} ${theme}`;
          await setViewportAndTheme(page, viewport, theme);
          await assertThemeTokens(page, theme, label);
          await assertNoRootOverflow(page, label);
          await assertShellGeometry(page, viewport, label);
          if (viewport.mobile) {
            await assertMobileTouchTargets(page, label);
          }
        }
      }

      // Navigate to Sealed Vault gate and verify zero protected DOM across viewports & themes
      await navigateSection(page, 'Vault (locked)', 360);
      const vaultSection = page.getByRole('region', { name: 'Vault', exact: true });
      await expect(vaultSection).toBeVisible();
      await expect(vaultSection.getByRole('button', { name: 'Create Vault' })).toBeVisible();

      for (const viewport of VIEWPORTS) {
        for (const theme of THEMES) {
          const label = `VaultSealed ${viewport.name} ${theme}`;
          await setViewportAndTheme(page, viewport, theme);
          await assertThemeTokens(page, theme, label);
          await assertNoRootOverflow(page, label);
          await assertShellGeometry(page, viewport, label);

          await expect(vaultSection.locator('ul.vl-vault-list')).toHaveCount(0);
          await expect(vaultSection.locator('.vl-vault-preview-pre')).toHaveCount(0);
          await expect(vaultSection.locator('.vl-vault-chat-transcript')).toHaveCount(0);
          await expect(vaultSection.getByLabel('Password', { exact: true })).toHaveValue('');
          if (viewport.mobile) {
            await assertMobileTouchTargets(page, label);
          }
        }
      }

      // Configure Vault with a synthetic canary record, lock it, and confirm zero canary DOM leak
      const canaryPassphrase = 'Synthetic-Visual-Passphrase-2026!';
      const canaryTitle = 'VAULT-VISUAL-CANARY-TITLE';
      const canaryBody = 'VAULT-VISUAL-CANARY-SECRET-PAYLOAD';
      await vaultSection.getByLabel('Password', { exact: true }).fill(canaryPassphrase);
      await vaultSection.getByLabel('Confirm password', { exact: true }).fill(canaryPassphrase);
      await vaultSection.getByRole('button', { name: 'Create Vault' }).click();
      await expect(vaultSection.getByRole('button', { name: 'Lock Vault' })).toBeVisible({
        timeout: 30_000,
      });

      await vaultSection.getByLabel('Title', { exact: true }).fill(canaryTitle);
      await vaultSection.getByLabel('Content', { exact: true }).fill(canaryBody);
      await vaultSection.getByRole('button', { name: 'Save encrypted record' }).click();
      await expect(vaultSection.getByRole('button', { name: `${canaryTitle} (note)` })).toBeVisible();

      await vaultSection.getByRole('button', { name: 'Lock Vault' }).click();
      await expect(vaultSection.getByRole('button', { name: 'Unlock', exact: true })).toBeVisible();

      const bodyHtml = await page.evaluate(() => document.body.innerHTML);
      expect(bodyHtml).not.toContain(canaryTitle);
      expect(bodyHtml).not.toContain(canaryBody);
      expect(bodyHtml).not.toMatch(/\b\d+\s+(?:protected|vault|secret)\s+records?\b/i);
      await expect(vaultSection.locator('ul.vl-vault-list')).toHaveCount(0);
      await expect(vaultSection.getByLabel('Password', { exact: true })).toHaveValue('');

      expect(pageErrors).toEqual([]);
      expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
    } finally {
      recorder.dispose();
    }
  });

  test('Analytics studio (SVG chart + exact table) and 9-section Settings pass geometry and Light/Dark theme checks across 320-1440px', async ({
    page,
    context,
    baseURL,
  }) => {
    if (!baseURL) throw new Error('Missing baseURL');
    const recorder = recordRequests(context, new URL(baseURL).origin);
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    try {
      await page.goto('/');
      await waitForWorkspaceReady(page);

      // Import synthetic CSV in Knowledge so Analytics studio renders deterministic SVG chart + exact table
      await navigateSection(page, 'Knowledge', 1280);
      const knowledge = page.getByRole('region', { name: 'Knowledge workspace' });
      const captureForm = knowledge.getByRole('form', { name: 'Capture knowledge' });
      await captureForm.getByLabel('Record type').selectOption('document');
      await captureForm.getByLabel('Title', { exact: true }).fill('Q1 Synthetic Ledger');
      await captureForm.getByLabel('Content', { exact: true }).fill('Synthetic CSV dataset');
      await captureForm.getByRole('button', { name: 'Save document' }).click();

      await knowledge
        .getByRole('list', { name: 'Knowledge records' })
        .getByRole('button', { name: /Q1 Synthetic Ledger/ })
        .click();

      const attachments = knowledge.getByRole('region', { name: 'Document attachments' });
      await expect(attachments).toBeVisible();
      await attachments.getByLabel('Select local file').setInputFiles({
        name: 'synthetic-ledger.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from('category,amount\nOps,87.50\nSupplies,12.50\nInfra,45.00\n', 'utf8'),
      });
      page.once('dialog', dialog => void dialog.accept());
      await attachments.getByRole('button', { name: 'Attach original' }).click();

      const csvPanel = attachments.getByRole('region', { name: 'CSV import and analysis' });
      await expect(csvPanel).toBeVisible();
      await csvPanel.getByRole('button', { name: 'Inspect CSV' }).click();

      const amountFieldset = csvPanel.locator('fieldset.vl-analytics-col-card', { hasText: 'amount' });
      await expect(amountFieldset).toBeVisible();
      await amountFieldset.getByLabel('Type').selectOption('decimal');
      await amountFieldset.getByLabel('Decimal scale').fill('2');
      await amountFieldset.getByLabel('Currency (optional ISO code)').fill('USD');
      await csvPanel.getByRole('button', { name: 'Validate typed rows' }).click();
      await expect(csvPanel.getByText('3 accepted; 0 rejected.')).toBeVisible();
      await csvPanel.getByRole('button', { name: 'Confirm immutable dataset' }).click();

      // Switch to Analytics workspace and run deterministic local calculation
      await navigateSection(page, 'Analytics', 1280);
      const analyticsWorkspace = page.getByRole('region', { name: 'Analytics workspace' });
      await expect(analyticsWorkspace).toBeVisible();
      await analyticsWorkspace
        .getByRole('list', { name: 'Analytics datasets' })
        .getByRole('button', { name: /Q1 Synthetic Ledger/ })
        .click();

      const analysis = analyticsWorkspace.getByRole('region', { name: 'Local CSV analysis' });
      await expect(analysis).toBeVisible({ timeout: 15_000 });
      await analysis.getByLabel('Operation').selectOption('sum');
      await analysis.getByLabel('Column').selectOption('c2');
      await analysis.getByLabel('Group by').selectOption('c1');
      await analysis.getByRole('button', { name: 'Calculate locally' }).click();

      const results = analysis.getByRole('region', { name: 'Analytics results' });
      await expect(results).toBeVisible({ timeout: 20_000 });
      await expect(results.getByRole('img', { name: /bar chart/i })).toBeVisible();
      await expect(results.locator('table.vl-analytics-table')).toBeVisible();

      for (const viewport of VIEWPORTS) {
        for (const theme of THEMES) {
          const label = `Analytics ${viewport.name} ${theme}`;
          await setViewportAndTheme(page, viewport, theme);
          await assertThemeTokens(page, theme, label);
          await assertNoRootOverflow(page, label);
          await assertShellGeometry(page, viewport, label);
          await expect(results.getByRole('img', { name: /bar chart/i })).toBeVisible();
          await expect(results.locator('table.vl-analytics-table')).toBeVisible();
          if (viewport.mobile) {
            await assertMobileTouchTargets(page, label);
          }
        }
      }

      // Navigate to 9-section Settings and verify all 9 categories + Light/Dark Appearance control
      await navigateSection(page, 'Settings', 360);
      const settings = page.getByRole('region', { name: 'Privacy and appearance settings' });
      await expect(settings).toBeVisible();

      const categoryTabs = settings.getByRole('tablist', { name: 'Settings categories' });
      for (const tabLabel of SETTINGS_TAB_LABELS) {
        const tab = categoryTabs.getByRole('tab', { name: tabLabel, exact: true });
        await expect(tab).toBeVisible();
        await tab.click();
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await expect(settings.getByRole('tabpanel', { name: tabLabel })).toBeVisible();
      }

      // Return to General and verify Settings geometry across all 5 viewports & Light/Dark media
      await categoryTabs.getByRole('tab', { name: 'General', exact: true }).click();
      for (const viewport of VIEWPORTS) {
        for (const theme of THEMES) {
          const label = `Settings ${viewport.name} ${theme}`;
          await setViewportAndTheme(page, viewport, theme);
          await assertThemeTokens(page, theme, label);
          await assertNoRootOverflow(page, label);
          await assertShellGeometry(page, viewport, label);
          if (viewport.mobile) {
            await assertMobileTouchTargets(page, label);
          }
        }
      }

      // Explicitly test Settings Appearance <select> Light/Dark/System token switching
      const appearanceSelect = settings.getByLabel('Appearance');
      await appearanceSelect.selectOption('dark');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
      await assertThemeTokens(page, 'dark', 'Settings Appearance dark');

      await appearanceSelect.selectOption('light');
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
      await assertThemeTokens(page, 'light', 'Settings Appearance light');

      await appearanceSelect.selectOption('system');

      expect(pageErrors).toEqual([]);
      expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
    } finally {
      recorder.dispose();
    }
  });

  test('Simulated 200% zoom reflow keeps zero root horizontal overflow and unobscured focus across core views', async ({
    browser,
    baseURL,
  }) => {
    if (!baseURL) throw new Error('Missing baseURL');

    // 200% browser zoom of 1440x900 desktop viewport => 720x450 CSS px at deviceScaleFactor 2
    const context = await browser.newContext({
      baseURL,
      viewport: { width: 720, height: 450 },
      deviceScaleFactor: 2,
      colorScheme: 'light',
    });
    const recorder = recordRequests(context, new URL(baseURL).origin);
    const page = await context.newPage();
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    try {
      await page.goto('/');
      await waitForWorkspaceReady(page);

      const userTurnId = crypto.randomUUID();
      const assistantTurnId = crypto.randomUUID();
      const branchId = crypto.randomUUID();
      await seedSyntheticNormalRecords(page, [
        {
          id: crypto.randomUUID(),
          kind: 'chat',
          title: SYNTHETIC_CHAT_TITLE,
          tags: ['zoom'],
          updatedAt: '2026-01-17T08:00:00.000Z',
          fields: {
            text: `${SYNTHETIC_USER_PROMPT}\n${SYNTHETIC_ASSISTANT_MARKDOWN}`,
            turns: [
              {
                id: userTurnId,
                parentId: null,
                branchId,
                role: 'user',
                text: SYNTHETIC_USER_PROMPT,
                status: 'complete',
                evidence: [],
              },
              {
                id: assistantTurnId,
                parentId: userTurnId,
                branchId,
                role: 'assistant',
                text: SYNTHETIC_ASSISTANT_MARKDOWN,
                status: 'complete',
                evidence: [],
              },
            ],
          },
        },
        {
          id: crypto.randomUUID(),
          kind: 'note',
          title: SYNTHETIC_NOTE_TITLE,
          tags: ['zoom'],
          updatedAt: '2026-01-17T08:01:00.000Z',
          fields: { text: SYNTHETIC_NOTE_BODY },
        },
      ]);

      await page.reload();
      await waitForWorkspaceReady(page);

      for (const theme of THEMES) {
        await page.emulateMedia({ colorScheme: theme });

        // 1. Welcome zero-state at 200% browser zoom (720x450)
        await navigateSection(page, 'Chats', 720);
        await assertThemeTokens(page, theme, `Zoom200 Welcome ${theme}`);
        await assertNoRootOverflow(page, `Zoom200 Welcome ${theme}`);

        // 2. Chat transcript + composer + focus-not-obscured at 200% zoom
        await openChatFromSidebar(page, SYNTHETIC_CHAT_TITLE, 720);
        const chat = page.getByRole('region', { name: 'Local chat history' });
        await expect(chat).toBeVisible();
        await assertNoRootOverflow(page, `Zoom200 Chat ${theme}`);
        await assertFocusNotObscured(chat.getByLabel('Draft'), `Zoom200 Chat Draft ${theme}`, {
          insideComposer: true,
        });
        await assertFocusNotObscured(
          chat.getByRole('button', { name: 'Copy response' }),
          `Zoom200 Chat Copy ${theme}`,
        );

        // 3. Knowledge browser & detail editor at 200% zoom
        await navigateSection(page, 'Knowledge', 720);
        await expect(page.getByRole('region', { name: 'Knowledge workspace' })).toBeVisible();
        await assertNoRootOverflow(page, `Zoom200 Knowledge ${theme}`);

        // 4. Sealed Vault gate at 200% zoom
        await navigateSection(page, 'Vault (locked)', 720);
        await expect(page.getByRole('region', { name: 'Vault', exact: true })).toBeVisible();
        await assertNoRootOverflow(page, `Zoom200 Vault ${theme}`);

        // 5. Settings at 200% zoom
        await navigateSection(page, 'Settings', 720);
        await expect(
          page.getByRole('region', { name: 'Privacy and appearance settings' }),
        ).toBeVisible();
        await assertNoRootOverflow(page, `Zoom200 Settings ${theme}`);
      }

      // Also verify 200% text-scale resize (html { font-size: 200% }) on 1440x900 desktop
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.evaluate(() => {
        document.documentElement.style.setProperty('font-size', '200%', 'important');
      });
      await assertNoRootOverflow(page, 'TextZoom200 Settings 1440');
      await navigateSection(page, 'Chats', 1440);
      await assertNoRootOverflow(page, 'TextZoom200 Welcome 1440');

      expect(pageErrors).toEqual([]);
      expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
    } finally {
      recorder.dispose();
      await context.close();
    }
  });
});
