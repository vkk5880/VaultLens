// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeCapture } from '../../src/components/KnowledgeCapture';
import type { CaptureInput } from '../../src/core/knowledge/capture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
}

function getFieldByLabel<T extends HTMLElement>(host: HTMLElement, labelText: string): T {
  const labels = Array.from(host.querySelectorAll('label'));
  const match = labels.find(l => l.textContent?.trim() === labelText);
  if (!match) {
    throw new Error(`Label not found: ${labelText}`);
  }
  const forId = match.getAttribute('for');
  const control = forId
    ? (document.getElementById(forId) as T | null)
    : match.querySelector<T>('input,textarea,select');
  if (!control) {
    throw new Error(`Control not found for label: ${labelText}`);
  }
  return control;
}

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

describe('UI-07.03 capture form', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('submits exact typed CaptureInput across manual kinds (note, fact, receipt, event) and excludes secret', async () => {
    const captured: CaptureInput[] = [];
    const onCapture = vi.fn(async (input: CaptureInput) => {
      captured.push(input);
    });

    const view = renderIntoBody(createElement(KnowledgeCapture, { onCapture }));

    try {
      const kindSelect = getFieldByLabel<HTMLSelectElement>(view.host, 'Record type');
      const kindValues = Array.from(kindSelect.querySelectorAll('option')).map(o => o.value);
      expect(kindValues).toEqual([
        'note',
        'fact',
        'contact',
        'event',
        'task',
        'receipt',
        'project',
        'document',
      ]);
      expect(kindValues).not.toContain('secret');

      // 1. Note
      act(() => {
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Title'), 'Architecture Note');
        setInputValue(getFieldByLabel<HTMLTextAreaElement>(view.host, 'Note'), 'Local-first design');
        setInputValue(
          getFieldByLabel<HTMLInputElement>(view.host, 'Tags (comma separated)'),
          'design, local',
        );
      });
      await act(async () => {
        view.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      expect(captured[0]).toEqual({
        kind: 'note',
        title: 'Architecture Note',
        tags: ['design', 'local'],
        fields: { text: 'Local-first design' },
      });

      // 2. Fact
      act(() => {
        setInputValue(getFieldByLabel<HTMLSelectElement>(view.host, 'Record type'), 'fact');
      });
      act(() => {
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Title'), 'Vendor SLA');
        setInputValue(getFieldByLabel<HTMLTextAreaElement>(view.host, 'Content'), 'Contract term');
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Subject'), 'Acme');
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Predicate'), 'slaHours');
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Value'), '4');
      });
      await act(async () => {
        view.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      expect(captured[1]).toEqual({
        kind: 'fact',
        title: 'Vendor SLA',
        tags: [],
        fields: { text: 'Contract term', subject: 'Acme', predicate: 'slaHours', value: '4' },
      });

      // 3. Receipt
      act(() => {
        setInputValue(getFieldByLabel<HTMLSelectElement>(view.host, 'Record type'), 'receipt');
      });
      act(() => {
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Title'), 'Hardware Purchase');
        setInputValue(getFieldByLabel<HTMLTextAreaElement>(view.host, 'Content'), 'SSD drive');
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Vendor'), 'MicroShop');
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Total in minor currency units'), '12999');
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'ISO currency code'), 'usd');
      });
      await act(async () => {
        view.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      expect(captured[2]).toEqual({
        kind: 'receipt',
        title: 'Hardware Purchase',
        tags: [],
        fields: {
          text: 'SSD drive',
          vendor: 'MicroShop',
          total: { minor: 12999, currency: 'USD' },
        },
      });

      // 4. Event (binds resolved IANA timezone without coercing to midnight UTC)
      const expectedZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      act(() => {
        setInputValue(getFieldByLabel<HTMLSelectElement>(view.host, 'Record type'), 'event');
      });
      expect(view.host.textContent).toContain(expectedZone);
      act(() => {
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Title'), 'Quarterly Review');
        setInputValue(getFieldByLabel<HTMLTextAreaElement>(view.host, 'Content'), 'Board sync');
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Event date'), '2026-12-15');
      });
      await act(async () => {
        view.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });
      expect(captured[3]).toEqual({
        kind: 'event',
        title: 'Quarterly Review',
        tags: [],
        fields: {
          text: 'Board sync',
          date: { date: '2026-12-15', zone: expectedZone },
        },
      });
    } finally {
      view.unmount();
    }
  });

  it('shows inline validation errors on invalid receipt minor units or currency and retains draft fields', async () => {
    const onCapture = vi.fn(async () => {});
    const view = renderIntoBody(createElement(KnowledgeCapture, { onCapture }));

    try {
      act(() => {
        setInputValue(getFieldByLabel<HTMLSelectElement>(view.host, 'Record type'), 'receipt');
      });
      act(() => {
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Title'), 'Bad Receipt');
        setInputValue(getFieldByLabel<HTMLTextAreaElement>(view.host, 'Content'), 'Office supplies');
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Vendor'), 'PaperCo');
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Total in minor currency units'), '12.34');
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'ISO currency code'), 'US');
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Tags (comma separated)'), 'ops');
      });

      await act(async () => {
        view.host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });

      expect(onCapture).not.toHaveBeenCalled();
      const minorInput = getFieldByLabel<HTMLInputElement>(view.host, 'Total in minor currency units');
      const currencyInput = getFieldByLabel<HTMLInputElement>(view.host, 'ISO currency code');
      expect(minorInput.getAttribute('aria-invalid')).toBe('true');
      expect(currencyInput.getAttribute('aria-invalid')).toBe('true');
      expect(getFieldByLabel<HTMLInputElement>(view.host, 'Title').value).toBe('Bad Receipt');
      expect(getFieldByLabel<HTMLTextAreaElement>(view.host, 'Content').value).toBe('Office supplies');
      expect(getFieldByLabel<HTMLInputElement>(view.host, 'Vendor').value).toBe('PaperCo');
      expect(minorInput.value).toBe('12.34');
      expect(currencyInput.value).toBe('US');
      expect(getFieldByLabel<HTMLInputElement>(view.host, 'Tags (comma separated)').value).toBe('ops');
    } finally {
      view.unmount();
    }
  });

  it('closes and clears draft without writing on Cancel, and reopens via Add knowledge', () => {
    const onCapture = vi.fn(async () => {});
    const view = renderIntoBody(createElement(KnowledgeCapture, { onCapture }));

    try {
      act(() => {
        setInputValue(getFieldByLabel<HTMLInputElement>(view.host, 'Title'), 'Temp Draft');
        setInputValue(getFieldByLabel<HTMLTextAreaElement>(view.host, 'Note'), 'Unsaved body');
      });

      const cancelBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Cancel',
      );
      expect(cancelBtn).not.toBeUndefined();
      act(() => {
        cancelBtn!.click();
      });

      expect(onCapture).not.toHaveBeenCalled();
      expect(view.host.querySelector('form[aria-label="Capture knowledge"]')).toBeNull();

      const addBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Add knowledge'),
      );
      expect(addBtn).not.toBeUndefined();
      act(() => {
        addBtn!.click();
      });

      expect(view.host.querySelector('form[aria-label="Capture knowledge"]')).not.toBeNull();
      expect(getFieldByLabel<HTMLInputElement>(view.host, 'Title').value).toBe('');
      expect(getFieldByLabel<HTMLTextAreaElement>(view.host, 'Note').value).toBe('');
    } finally {
      view.unmount();
    }
  });
});
