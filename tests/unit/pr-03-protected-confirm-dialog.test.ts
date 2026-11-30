// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ProtectedCloudConfirmDialog,
  type ProtectedCloudConfirmDialogProps,
  type ProtectedSourceMatch,
} from '../../src/components/ProtectedCloudConfirmDialog';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CSS_PATH = resolve('src/components/protected-cloud-confirm.css');

const SAMPLE_MATCHES: readonly ProtectedSourceMatch[] = [
  {
    id: 'src-vault-1',
    title: 'Board Compensation Memo',
    tier: 'VAULT',
    originalExcerpt:
      'Contact jane.doe@acme-private.org or sk-proj-9876543210abcdefghij for Project Helios.',
    sanitizedExcerpt: 'Board compensation targets for Project Helios are Q4.',
    removedFindings: ['email', 'secret'],
  },
  {
    id: 'src-device-2',
    title: 'Clinical Notes Draft',
    tier: 'DEVICE_ONLY',
    originalExcerpt: 'Patient callback +1 (415) 555-0199 regarding winter schedule.',
    sanitizedExcerpt: 'Follow-up schedule covers winter milestone.',
    removedFindings: ['phone'],
  },
  {
    id: 'src-enc-3',
    title: 'Tax Strategy Workbook',
    tier: 'ENCRYPTED_SYNC',
    originalExcerpt: `${'-----BEGIN'} PRIVATE KEY----- MIIEvgIBADANBg... -----END PRIVATE KEY-----`,
    sanitizedExcerpt: 'Annual filing checklist uses standard deductions.',
    removedFindings: ['private-key'],
  },
  {
    id: 'src-prompt-4',
    title: 'Current Prompt Input',
    tier: 'PROMPT_SENSITIVE',
    originalExcerpt: 'Summarize notes for SSN 123-45-6789.',
    sanitizedExcerpt: 'Summarize key action items.',
    removedFindings: ['ssn', 'identifiers'],
  },
];

function makeProps(
  overrides: Partial<ProtectedCloudConfirmDialogProps> = {},
): ProtectedCloudConfirmDialogProps {
  return {
    open: true,
    originalPrompt: 'Summarize Project Helios Q4 plan for jane.doe@acme-private.org',
    initialSanitizedPrompt: [
      'Summarize key action items.',
      'Board compensation targets for Project Helios are Q4.',
      'Follow-up schedule covers winter milestone.',
      'Annual filing checklist uses standard deductions.',
    ].join('\n\n'),
    matches: SAMPLE_MATCHES,
    removedSummary: ['email', 'secret', 'phone', 'private-key', 'ssn'],
    usedOnDeviceAI: true,
    busy: false,
    canAnswerLocally: true,
    onConfirmSend: vi.fn(),
    onAnswerLocally: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
}

function renderDialog(props: ProtectedCloudConfirmDialogProps) {
  const host = document.createElement('div');
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.textContent = 'Trigger';
  host.appendChild(trigger);
  document.body.appendChild(host);
  trigger.focus();

  const root = createRoot(host);
  act(() => {
    root.render(createElement(ProtectedCloudConfirmDialog, props));
  });

  return {
    host,
    trigger,
    rerender: (nextProps: ProtectedCloudConfirmDialogProps) => {
      act(() => {
        root.render(createElement(ProtectedCloudConfirmDialog, nextProps));
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

function setInputValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  nextValue: string,
) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, nextValue);
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

function findButtonByText(container: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
    btn => btn.textContent?.includes(text),
  );
  if (!found) {
    throw new Error(`Button containing "${text}" not found`);
  }
  return found;
}

describe('PR-03 — ProtectedCloudConfirmDialog horizontal-split review & sanitization', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('renders nothing when closed and renders an accessible 2-column horizontal-split modal when open', () => {
    const closedView = renderDialog(makeProps({ open: false }));
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(closedView.host.inert).toBeFalsy();
    closedView.unmount();

    const openProps = makeProps({ usedOnDeviceAI: true });
    const view = renderDialog(openProps);

    try {
      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog!.getAttribute('aria-modal')).toBe('true');
      expect(dialog!.getAttribute('aria-label')).toBe(
        'Review sanitized protected content before sending to Cloud AI',
      );
      expect(view.host.getAttribute('aria-hidden')).toBe('true');
      expect(view.host.inert).toBe(true);

      const split = dialog!.querySelector('.vl-protected-confirm__split');
      expect(split).not.toBeNull();

      // Left pane checks
      const leftPane = dialog!.querySelector(
        '[aria-label="Protected local content · Stays on this device"]',
      );
      expect(leftPane).not.toBeNull();
      expect(leftPane!.textContent).toContain(
        'This question uses protected notes not marked for Cloud AI. Local AI removed sensitive details below — review before sending.',
      );
      expect(leftPane!.textContent).toContain('Vault Protected');
      expect(leftPane!.textContent).toContain('Device Only');
      expect(leftPane!.textContent).toContain('Encrypted Sync');
      expect(leftPane!.textContent).toContain('Sensitive Prompt');
      expect(leftPane!.textContent).toContain('jane.doe@acme-private.org');
      expect(leftPane!.textContent).toContain('private-key');

      // Right pane checks
      const rightPane = dialog!.querySelector(
        '[aria-label="Sanitized text to send to Cloud AI · Editable"]',
      );
      expect(rightPane).not.toBeNull();
      expect(rightPane!.textContent).toContain('Cleaned by Local AI');

      const textarea = dialog!.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Sanitized prompt for Cloud AI"]',
      );
      expect(textarea).not.toBeNull();
      expect(textarea!.value).toContain('Project Helios');
      expect(rightPane!.textContent).toContain('/ 2048 bytes');

      // Switch badge to fallback privacy filter when usedOnDeviceAI is false
      view.rerender(makeProps({ usedOnDeviceAI: false }));
      expect(rightPane!.textContent).toContain('Cleaned by Local Privacy Filter');

      // Verify CSS horizontal split contract (>= 720px 2-col grid, < 720px 1-col stack, max-width 980px)
      const css = readFileSync(CSS_PATH, 'utf8');
      expect(css).toContain('max-width: 980px');
      expect(css).toContain('@media (min-width: 720px)');
      expect(css).toContain('grid-template-columns: minmax(0, 1fr) minmax(0, 1fr)');
      expect(css).toContain('@media (max-width: 719px)');
    } finally {
      view.unmount();
    }
  });

  it('excludes and re-includes protected source excerpts locally and via onReSanitize', async () => {
    const view = renderDialog(makeProps());

    try {
      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
      const textarea = dialog.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Sanitized prompt for Cloud AI"]',
      )!;
      const vaultCheckbox = dialog.querySelector<HTMLInputElement>(
        'input[type="checkbox"][data-source-id="src-vault-1"]',
      )!;

      expect(vaultCheckbox.checked).toBe(true);
      expect(textarea.value).toContain(
        'Board compensation targets for Project Helios are Q4.',
      );

      // Uncheck source -> excerpt removed from right-pane sanitized draft
      act(() => {
        vaultCheckbox.click();
      });
      expect(vaultCheckbox.checked).toBe(false);
      expect(textarea.value).not.toContain(
        'Board compensation targets for Project Helios are Q4.',
      );
      expect(textarea.value).toContain('Follow-up schedule covers winter milestone.');

      // Re-check source -> excerpt restored
      act(() => {
        vaultCheckbox.click();
      });
      expect(vaultCheckbox.checked).toBe(true);
      expect(textarea.value).toContain(
        'Board compensation targets for Project Helios are Q4.',
      );
    } finally {
      view.unmount();
    }

    // Verify async onReSanitize callback receives excluded IDs and updates draft
    const onReSanitize = vi.fn(
      async (excludedIds: readonly string[], extraOmissions: readonly string[]) =>
        `Rewritten without [${excludedIds.join(',')}] omitting [${extraOmissions.join(',')}]`,
    );
    const asyncView = renderDialog(makeProps({ onReSanitize }));
    try {
      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
      const deviceCheckbox = dialog.querySelector<HTMLInputElement>(
        'input[type="checkbox"][data-source-id="src-device-2"]',
      )!;
      await act(async () => {
        deviceCheckbox.click();
      });
      expect(onReSanitize).toHaveBeenCalledWith(['src-device-2'], []);
      const textarea = dialog.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Sanitized prompt for Cloud AI"]',
      )!;
      expect(textarea.value).toBe('Rewritten without [src-device-2] omitting []');
    } finally {
      asyncView.unmount();
    }
  });

  it('strips custom words or phrases immediately, renders removable omission chips, and blocks re-typed omissions', () => {
    const view = renderDialog(makeProps());

    try {
      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
      const textarea = dialog.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Sanitized prompt for Cloud AI"]',
      )!;
      const phraseInput = Array.from(dialog.querySelectorAll('label'))
        .find(lbl => lbl.textContent?.includes('Remove custom word or phrase'))!
        .parentElement!.querySelector<HTMLInputElement>('input')!;
      const stripBtn = findButtonByText(dialog, 'Strip');

      expect(stripBtn.disabled).toBe(true);
      expect(textarea.value).toContain('Project Helios');

      act(() => {
        setInputValue(phraseInput, 'Project Helios');
      });
      expect(stripBtn.disabled).toBe(false);

      act(() => {
        stripBtn.click();
      });

      expect(phraseInput.value).toBe('');
      expect(textarea.value).not.toContain('Project Helios');
      expect(textarea.value).toContain('[REDACTED]');

      // Chip is rendered and removable
      const removeChipBtn = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label="Remove custom phrase Project Helios"]',
      );
      expect(removeChipBtn).not.toBeNull();

      // Removing the chip restores the base sanitized draft when no manual edits occurred
      act(() => {
        removeChipBtn!.click();
      });
      expect(
        dialog.querySelector('button[aria-label="Remove custom phrase Project Helios"]'),
      ).toBeNull();
      expect(textarea.value).toContain('Project Helios');

      // Re-add via Enter key in custom phrase input
      act(() => {
        setInputValue(phraseInput, 'Project Helios');
      });
      act(() => {
        phraseInput.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(textarea.value).not.toContain('Project Helios');
      expect(textarea.value).toContain('[REDACTED]');

      // If user manually types "Project Helios" back while omission is active, confirm is blocked
      const confirmBtn = findButtonByText(dialog, 'Confirm & send to Cloud AI');
      expect(confirmBtn.disabled).toBe(false);

      act(() => {
        setInputValue(textarea, 'What is the timeline for Project Helios in Q4?');
      });
      expect(confirmBtn.disabled).toBe(true);
      expect(dialog.textContent).toContain('Auto-remove sensitive items');

      // Clicking 1-click Auto-remove strips the omitted phrase again
      act(() => {
        findButtonByText(dialog, 'Auto-remove sensitive items').click();
      });
      expect(textarea.value).toBe('What is the timeline for [REDACTED] in Q4?');
      expect(confirmBtn.disabled).toBe(false);
    } finally {
      view.unmount();
    }
  });

  it('detects manual sensitive edits or >2048 UTF-8 bytes and cleans them in 1 click', () => {
    const view = renderDialog(makeProps());

    try {
      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
      const textarea = dialog.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Sanitized prompt for Cloud AI"]',
      )!;
      const confirmBtn = findButtonByText(dialog, 'Confirm & send to Cloud AI');

      // 1. Unredacted email + API key typed manually
      act(() => {
        setInputValue(
          textarea,
          'Send Q4 summary to exec@company.io using api_key=secret999token!',
        );
      });
      expect(confirmBtn.disabled).toBe(true);
      expect(dialog.textContent).toContain(
        'Unredacted sensitive details (email, secret, key, phone, URL parameters, or custom omitted phrase) detected in draft.',
      );

      act(() => {
        findButtonByText(dialog, 'Auto-remove sensitive items').click();
      });
      expect(textarea.value).not.toContain('exec@company.io');
      expect(textarea.value).not.toContain('secret999token');
      expect(textarea.value).toContain('[REDACTED_EMAIL]');
      expect(textarea.value).toContain('[REDACTED_SECRET]');
      expect(confirmBtn.disabled).toBe(false);

      // 2. Oversized UTF-8 draft (> 2048 bytes)
      const oversized = `Public question: ${'é'.repeat(1100)}`; // 2200+ UTF-8 bytes
      act(() => {
        setInputValue(textarea, oversized);
      });
      expect(confirmBtn.disabled).toBe(true);
      expect(dialog.textContent).toContain('exceeds 2048 UTF-8 bytes');

      act(() => {
        findButtonByText(dialog, 'Auto-remove sensitive items').click();
      });
      expect(new TextEncoder().encode(textarea.value).length).toBeLessThanOrEqual(2048);
      expect(confirmBtn.disabled).toBe(false);

      // 3. Empty draft disables Confirm & send
      act(() => {
        setInputValue(textarea, '   ');
      });
      expect(confirmBtn.disabled).toBe(true);
    } finally {
      view.unmount();
    }
  });

  it('supports Answer with Local AI instead, Cancel / Escape, and Confirm & send to Cloud AI', async () => {
    const onConfirmSend = vi.fn().mockResolvedValue(undefined);
    const onAnswerLocally = vi.fn();
    const onCancel = vi.fn();

    const view = renderDialog(
      makeProps({
        initialSanitizedPrompt: '  What are general Q4 planning milestones?  ',
        canAnswerLocally: true,
        onConfirmSend,
        onAnswerLocally,
        onCancel,
      }),
    );

    try {
      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;

      // Answer with Local AI instead
      const localBtn = findButtonByText(dialog, 'Answer with Local AI instead');
      act(() => {
        localBtn.click();
      });
      expect(onAnswerLocally).toHaveBeenCalledTimes(1);
      expect(onConfirmSend).not.toHaveBeenCalled();

      // Confirm & send to Cloud AI passes trimmed sanitized prompt
      const confirmBtn = findButtonByText(dialog, 'Confirm & send to Cloud AI');
      await act(async () => {
        confirmBtn.click();
      });
      expect(onConfirmSend).toHaveBeenCalledTimes(1);
      expect(onConfirmSend).toHaveBeenCalledWith(
        'What are general Q4 planning milestones?',
      );

      // Escape key triggers onCancel when not busy
      act(() => {
        dialog.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(onCancel).toHaveBeenCalledTimes(1);

      // Hide Answer with Local AI button when canAnswerLocally is false, and respect busy=true
      view.rerender(
        makeProps({
          canAnswerLocally: false,
          busy: true,
          onConfirmSend,
          onAnswerLocally,
          onCancel,
        }),
      );
      const localBtns = Array.from(dialog.querySelectorAll('button')).filter(btn =>
        btn.textContent?.includes('Answer with Local AI instead'),
      );
      expect(localBtns).toHaveLength(0);
      expect(findButtonByText(dialog, 'Confirm & send to Cloud AI').disabled).toBe(true);

      // Escape is ignored while busy=true
      act(() => {
        dialog.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(onCancel).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });
});
