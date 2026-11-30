import { expect, test, type Locator, type Page } from '@playwright/test';
import { recordRequests } from './helpers';

async function selectWorkspaceSection(
  page: Page,
  label: 'Chats' | 'Knowledge' | 'Notes' | 'Analytics' | 'Settings' | RegExp,
): Promise<void> {
  const complementary = page.getByRole('complementary', { name: 'Workspace navigation' });
  const button = complementary.getByRole('button', { name: label });
  await button.click();
  await expect(button).toHaveAttribute('aria-current', 'page');
}

function getChatHistoryNav(page: Page): Locator {
  return page.getByRole('navigation', { name: 'Chat history', exact: true });
}

function getChatComposerTextarea(page: Page): Locator {
  return page
    .locator('#workspace-chats')
    .locator('textarea.vl-composer__textarea, .vl-composer textarea, textarea')
    .first();
}

async function dismissGuidedSetupIfOpen(page: Page): Promise<boolean> {
  const skipSetupBtn = page.getByRole('button', { name: /Skip setup/i }).first();
  const visible = await skipSetupBtn.isVisible().catch(() => false);
  if (!visible) return false;
  await skipSetupBtn.click();
  await expect(page.getByRole('button', { name: /Skip setup/i })).toHaveCount(0);
  return true;
}

async function verifySequentialGuidedSetupWizard(page: Page): Promise<void> {
  const skipSetupBtn = page.getByRole('button', { name: /Skip setup/i }).first();
  await expect(skipSetupBtn).toBeVisible({ timeout: 5_000 });

  const skipStepBtn = page.getByRole('button', { name: /Skip step/i }).first();
  await expect(skipStepBtn).toBeVisible();
  await expect(skipStepBtn).toBeEnabled();

  const dialogWizard = page.getByRole('dialog').filter({ has: skipSetupBtn }).first();
  const regionWizard = page
    .locator('section, [role="region"]')
    .filter({ has: skipSetupBtn })
    .first();
  const wizardContainer = (await dialogWizard.isVisible().catch(() => false))
    ? dialogWizard
    : regionWizard;

  const stepOneSnapshot = (await wizardContainer.innerText()).trim();
  expect(stepOneSnapshot.length).toBeGreaterThan(0);

  // Skipping a single step advances sequentially to the next step rather than closing setup.
  await skipStepBtn.click();
  await expect(skipSetupBtn).toBeVisible();
  await expect
    .poll(async () => (await wizardContainer.innerText()).trim())
    .not.toBe(stepOneSnapshot);

  // Skipping setup exits the wizard cleanly.
  await skipSetupBtn.click();
  await expect(page.getByRole('button', { name: /Skip setup/i })).toHaveCount(0);
}

async function reopenGuidedSetupFromSettings(page: Page): Promise<void> {
  await selectWorkspaceSection(page, 'Settings');
  const settings = page.getByRole('region', { name: 'Privacy and appearance settings' });
  await expect(settings).toBeVisible();

  const triggerPattern =
    /Guided setup|Setup wizard|Re-?open.*setup|Run.*setup|Start.*setup|Launch.*setup|Setup guide|Onboarding/i;
  const directBtn = settings.getByRole('button', { name: triggerPattern }).first();

  if (await directBtn.isVisible().catch(() => false)) {
    await directBtn.click();
    return;
  }

  const candidateTabs = [
    'General',
    'Offline setup',
    'Privacy & security',
    'AI models',
    'About',
  ] as const;
  const tablist = settings.getByRole('tablist', { name: 'Settings categories' });

  for (const tabName of candidateTabs) {
    const tab = tablist.getByRole('tab', { name: tabName, exact: true });
    if (await tab.isVisible().catch(() => false)) {
      await tab.click();
      const tabBtn = settings.getByRole('button', { name: triggerPattern }).first();
      if (await tabBtn.isVisible().catch(() => false)) {
        await tabBtn.click();
        return;
      }
    }
  }

  // Assert visibility directly so Playwright reports a clear diagnostic if missing.
  await expect(settings.getByRole('button', { name: triggerPattern }).first()).toBeVisible();
}

async function applyPrivacySelectionInScope(
  scope: Locator,
  page: Page,
  egress: 'APPROVED_CLOUD' | 'NEVER',
): Promise<boolean> {
  const selectWithPolicyOption = scope
    .locator('select')
    .filter({ has: page.locator(`option[value="${egress}"]`) })
    .first();

  if (await selectWithPolicyOption.isVisible().catch(() => false)) {
    await selectWithPolicyOption.selectOption(egress);
    if (egress === 'APPROVED_CLOUD') {
      const confirmCheck = scope.locator('input[type="checkbox"]').first();
      if (await confirmCheck.isVisible().catch(() => false)) {
        const checked = await confirmCheck.isChecked().catch(() => false);
        if (!checked) await confirmCheck.check();
      }
    }
    return true;
  }

  const labelPattern =
    egress === 'APPROVED_CLOUD'
      ? /Allow Cloud AI|Approved cloud|Cloud AI/i
      : /Device only/i;

  const radioChoice = scope.getByRole('radio', { name: labelPattern }).first();
  if (await radioChoice.isVisible().catch(() => false)) {
    await radioChoice.click();
    return true;
  }

  const buttonChoice = scope.getByRole('button', { name: labelPattern }).first();
  if (await buttonChoice.isVisible().catch(() => false)) {
    await buttonChoice.click();
    return true;
  }

  const cloudCheckbox = scope
    .getByRole('checkbox', { name: /Allow Cloud AI|Approved cloud/i })
    .first();
  if (await cloudCheckbox.isVisible().catch(() => false)) {
    if (egress === 'APPROVED_CLOUD') {
      await cloudCheckbox.check();
    } else {
      await cloudCheckbox.uncheck();
    }
    return true;
  }

  return false;
}

async function captureBlankTitleNoteAndVerify(
  page: Page,
  options: {
    body: string;
    tags: string;
    egress: 'APPROVED_CLOUD' | 'NEVER';
    expectedTitlePattern: RegExp;
  },
): Promise<string> {
  await selectWorkspaceSection(page, 'Knowledge');
  const knowledge = page.getByRole('region', { name: 'Local knowledge' });
  const addKnowledgeRegion = knowledge.getByRole('region', { name: 'Add knowledge' });
  const captureForm = knowledge.getByRole('form', { name: 'Capture knowledge' });

  if (!(await captureForm.isVisible().catch(() => false))) {
    await addKnowledgeRegion.getByRole('button', { name: /Add knowledge/i }).click();
  }
  await expect(captureForm).toBeVisible();

  await captureForm.getByLabel('Record type').selectOption('note');

  // Leave Title intentionally blank to verify automatic content-based title generation.
  const titleInput = captureForm.getByLabel(/^Title/i);
  await titleInput.fill('');
  await expect(titleInput).toHaveValue('');

  await captureForm.getByLabel(/^Note\b|^Content\b/i).fill(options.body);
  await captureForm.getByLabel(/^Tags/i).fill(options.tags);

  await applyPrivacySelectionInScope(captureForm, page, options.egress);

  await captureForm.getByRole('button', { name: /^Save note/i }).click();

  const confirmDialog = page.getByRole('dialog', { name: /Confirm.*privacy|Confirm.*permission/i });
  if (await confirmDialog.isVisible().catch(() => false)) {
    await confirmDialog.getByRole('button', { name: /Confirm/i }).click();
  }

  await selectWorkspaceSection(page, 'Notes');
  const savedNotesList = knowledge.getByRole('list', { name: 'Saved notes' });
  await expect(savedNotesList).toBeVisible();

  const noteCardBtn = savedNotesList
    .getByRole('button', { name: options.expectedTitlePattern })
    .first();
  await expect(noteCardBtn).toBeVisible();
  await noteCardBtn.click();

  const editor = knowledge.getByRole('form', { name: 'Edit local record' });
  await expect(editor).toBeVisible();
  const generatedTitle = await editor.getByLabel('Title', { exact: true }).inputValue();
  expect(generatedTitle.trim().length).toBeGreaterThan(0);
  expect(generatedTitle).not.toMatch(/^Untitled(\s+note)?$/i);
  expect(generatedTitle).toMatch(options.expectedTitlePattern);

  // If capture form did not expose inline policy control, apply/verify via editor or Record privacy.
  const policyRegion = knowledge.getByRole('region', { name: 'Record privacy' });
  await expect(policyRegion).toBeVisible();
  const allowedTransfer = policyRegion.getByLabel('Allowed transfer');
  if ((await allowedTransfer.inputValue()) !== options.egress) {
    const updatedInEditor = await applyPrivacySelectionInScope(editor, page, options.egress);
    if (updatedInEditor) {
      const saveRevBtn = editor.getByRole('button', { name: 'Save revision' });
      if (await saveRevBtn.isEnabled().catch(() => false)) {
        await saveRevBtn.click();
      }
    } else {
      await allowedTransfer.selectOption(options.egress);
      if (options.egress === 'APPROVED_CLOUD') {
        await policyRegion.getByRole('checkbox').first().check();
      }
      await policyRegion.getByRole('button', { name: 'Apply reviewed permission' }).click();
      const policyDialog = page.getByRole('dialog', { name: 'Confirm record privacy change' });
      await expect(policyDialog).toBeVisible();
      await policyDialog.getByRole('button', { name: 'Confirm permission change' }).click();
      await expect(policyRegion.getByText('Privacy permission updated.')).toBeVisible();
    }
  }

  await expect(policyRegion.getByLabel('Allowed transfer')).toHaveValue(options.egress);
  return generatedTitle;
}

async function submitChatPrompt(page: Page, promptText: string): Promise<void> {
  const composer = getChatComposerTextarea(page);
  await expect(composer).toBeVisible();
  await expect(composer).toBeEnabled();
  await composer.fill(promptText);

  // Before submitting, typing into an ephemeral chat must NOT persist an empty/draft thread.
  const sendBtn = page
    .locator('#workspace-chats .vl-composer')
    .getByRole('button', { name: /^Send\b|Send privately/i })
    .first();

  if (await sendBtn.isEnabled().catch(() => false)) {
    await sendBtn.click();
  } else {
    await composer.press('Enter');
  }
}

test(
  'cold start lands on immediate ephemeral chat with zero external egress, topbar Google control, and sequential skippable setup wizard',
  async ({ page, context, baseURL }) => {
    test.setTimeout(60_000);
    if (!baseURL) throw new Error('Missing baseURL');
    const recorder = recordRequests(context, new URL(baseURL).origin);
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    try {
      await page.goto('/');
      const main = page.getByRole('main', { name: 'VaultLens workspace' });
      await expect(main).toBeVisible();
      await expect(page.getByText('Local storage ready.')).toBeVisible();

      // Zero external cold-boot network requests on mount.
      expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);

      // (d) First-Time Guided Setup Wizard renders sequential skippable steps on first launch.
      const launchWizardBtn = page
        .getByRole('button', { name: /Guided setup|Setup wizard|Start setup/i })
        .first();
      if (
        !(await page.getByRole('button', { name: /Skip setup/i }).first().isVisible().catch(() => false)) &&
        (await launchWizardBtn.isVisible().catch(() => false))
      ) {
        await launchWizardBtn.click();
      }
      await verifySequentialGuidedSetupWizard(page);

      // (a) Opening VaultLens lands on Chats with immediate composer and No saved chats. in sidebar.
      const nav = page.getByRole('navigation', { name: 'Workspace sections' });
      await expect(nav.getByRole('button', { name: 'Chats' })).toHaveAttribute(
        'aria-current',
        'page',
      );

      const chatHistory = getChatHistoryNav(page);
      await expect(chatHistory.getByText('No saved chats.')).toBeVisible();
      await expect(chatHistory.locator('.vl-chat-history__item')).toHaveCount(0);

      const composer = getChatComposerTextarea(page);
      await expect(composer).toBeVisible();
      await expect(composer).toBeEnabled();

      // Clicking New chat keeps No saved chats. without persisting an empty chat record.
      await page
        .getByRole('complementary', { name: 'Workspace navigation' })
        .getByRole('button', { name: 'New chat' })
        .click();
      await expect(composer).toBeVisible();
      await expect(chatHistory.getByText('No saved chats.')).toBeVisible();
      await expect(chatHistory.locator('.vl-chat-history__item')).toHaveCount(0);

      // (c) Topbar renders Sign in with Google / account control cleanly with zero external egress.
      const topbar = page.locator('header.vl-shell__topbar');
      await expect(topbar).toBeVisible();
      const googleSignInBtn = topbar.getByRole('button', { name: /Sign in with Google/i }).first();
      if (await googleSignInBtn.isVisible().catch(() => false)) {
        await expect(googleSignInBtn).toBeVisible();
        if (await googleSignInBtn.isDisabled()) {
          await expect(googleSignInBtn).toHaveAttribute(
            'title',
            /Waiting for Device Only verification|Google sign-in/i,
          );
        }
      } else {
        const accountControl = topbar
          .getByRole('button', { name: /Google|Account|Sign in|Profile/i })
          .first();
        await expect(accountControl).toBeVisible();
        await expect(accountControl).toBeEnabled();
        await accountControl.click();
        await expect(
          page.getByText(/Sign in with Google|Select Google account/i).first(),
        ).toBeVisible();
        await page.keyboard.press('Escape');
      }

      // (d) Guided Setup Wizard can be re-opened from Settings and stepped/skipped cleanly.
      await reopenGuidedSetupFromSettings(page);
      await verifySequentialGuidedSetupWizard(page);

      expect(pageErrors).toEqual([]);
      expect(recorder.overflowed).toBe(false);
      expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
    } finally {
      recorder.dispose();
    }
  },
);

test(
  'blank-title notes auto-name across Allow Cloud AI and Device only policies and ground lazy-saved auto-named ephemeral chat via RAG',
  async ({ page, context, baseURL }) => {
    test.setTimeout(60_000);
    if (!baseURL) throw new Error('Missing baseURL');
    const recorder = recordRequests(context, new URL(baseURL).origin);
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    const cloudEligibleNoteBody =
      'Solaris Observatory Calibration Schedule: align primary mirror hexapods every Tuesday at 04:00 UTC.';
    const privateDeviceOnlyNoteBody =
      'Nightfall Offline Vault Protocol: store hardware recovery shares inside physical safe Bravo-7.';

    try {
      await page.goto('/');
      await expect(page.getByRole('main', { name: 'VaultLens workspace' })).toBeVisible();
      await expect(page.getByText('Local storage ready.')).toBeVisible();
      await dismissGuidedSetupIfOpen(page);

      const chatHistory = getChatHistoryNav(page);
      await expect(chatHistory.getByText('No saved chats.')).toBeVisible();

      // (b.1) Save a non-private note (Allow Cloud AI / APPROVED_CLOUD) with a blank title.
      const cloudNoteTitle = await captureBlankTitleNoteAndVerify(page, {
        body: cloudEligibleNoteBody,
        tags: 'astronomy, schedule',
        egress: 'APPROVED_CLOUD',
        expectedTitlePattern: /Solaris Observatory/i,
      });

      // (b.2) Save a private note (Device only / NEVER) with a blank title.
      const privateNoteTitle = await captureBlankTitleNoteAndVerify(page, {
        body: privateDeviceOnlyNoteBody,
        tags: 'security, custody',
        egress: 'NEVER',
        expectedTitlePattern: /Nightfall Offline/i,
      });

      expect(cloudNoteTitle).not.toBe(privateNoteTitle);

      // (b.3) Return to Chats: ephemeral composer is ready and No saved chats. still holds prior to send.
      await selectWorkspaceSection(page, 'Chats');
      const composer = getChatComposerTextarea(page);
      await expect(composer).toBeVisible();
      await expect(chatHistory.getByText('No saved chats.')).toBeVisible();
      await expect(chatHistory.locator('.vl-chat-history__item')).toHaveCount(0);

      const firstQuestion =
        'When do we align the Solaris Observatory primary mirror hexapods?';
      await composer.fill(firstQuestion);
      // Typing a draft in the ephemeral composer must still NOT persist a chat before submission.
      await expect(chatHistory.getByText('No saved chats.')).toBeVisible();
      await expect(chatHistory.locator('.vl-chat-history__item')).toHaveCount(0);

      await submitChatPrompt(page, firstQuestion);

      const chatsWorkspace = page.locator('#workspace-chats');
      await expect(
        chatsWorkspace
          .getByRole('article', { name: 'User message' })
          .getByText(/Solaris Observatory primary mirror hexapods/),
      ).toBeVisible();

      const firstAssistantTurn = chatsWorkspace
        .getByRole('article', { name: 'Assistant response' })
        .first();
      await expect(firstAssistantTurn).toBeVisible({ timeout: 15_000 });
      await expect(firstAssistantTurn).toContainText(/Tuesday|04:00 UTC/i);
      await expect(firstAssistantTurn).toContainText(/Solaris Observatory/i);

      // Verify the chat was saved ONLY after prompt submission and auto-named from the question.
      await expect(chatHistory.getByText('No saved chats.')).toHaveCount(0);
      const savedChatItems = chatHistory.locator('.vl-chat-history__item');
      await expect(savedChatItems).toHaveCount(1);
      const firstChatTitle = (await savedChatItems.first().innerText()).trim();
      expect(firstChatTitle).not.toMatch(/^(New chat|Untitled chat)$/i);
      expect(firstChatTitle).toMatch(/Solaris|align|mirror|hexapods/i);

      // Clicking New chat resets to a fresh ephemeral composer without persisting a second empty chat.
      await page
        .getByRole('complementary', { name: 'Workspace navigation' })
        .getByRole('button', { name: 'New chat' })
        .click();
      await expect(composer).toBeVisible();
      await expect(composer).toHaveValue('');
      await expect(savedChatItems).toHaveCount(1);

      // Local on-device RAG also grounds across Device only (NEVER) notes with zero external egress.
      const secondQuestion =
        'Where are the Nightfall Offline hardware recovery shares stored?';
      await submitChatPrompt(page, secondQuestion);

      const latestAssistantTurn = chatsWorkspace
        .getByRole('article', { name: 'Assistant response' })
        .last();
      await expect(latestAssistantTurn).toBeVisible({ timeout: 15_000 });
      await expect(latestAssistantTurn).toContainText(/Bravo-7/i);
      await expect(savedChatItems).toHaveCount(2);

      expect(pageErrors).toEqual([]);
      expect(recorder.overflowed).toBe(false);
      expect(recorder.observations.filter(entry => entry.category === 'external')).toEqual([]);
    } finally {
      recorder.dispose();
    }
  },
);
