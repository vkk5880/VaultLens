// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  UiPasswordInput,
  UiSearchInput,
  UiSelect,
  UiTextInput,
  UiTextarea,
} from '../../src/components/UiField';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    rerender: (next: ReturnType<typeof createElement>) => {
      act(() => {
        root.render(next);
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

describe('UI-02.02 text fields, selects and validation', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('renders visible labels, aria-describedby helper/error associations, and aria-invalid="true" on error', () => {
    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(UiTextInput, {
          label: 'Record title',
          value: 'Q3 Budget',
          helperText: 'Visible in local search.',
          onChange: () => {},
        }),
        createElement(UiTextInput, {
          label: 'Currency code',
          value: '123',
          helperText: 'Use 3-letter ISO code.',
          error: 'Enter a valid 3-letter ISO currency code.',
          onChange: () => {},
        }),
      ),
    );

    try {
      const inputs = Array.from(view.host.querySelectorAll('input'));
      const labels = Array.from(view.host.querySelectorAll('label'));
      expect(inputs).toHaveLength(2);
      expect(labels).toHaveLength(2);

      const validInput = inputs[0]!;
      expect(labels[0]?.getAttribute('for')).toBe(validInput.id);
      expect(labels[0]?.textContent).toBe('Record title');
      expect(validInput.getAttribute('aria-invalid')).toBeNull();
      const validDescribedBy = validInput.getAttribute('aria-describedby')!;
      expect(validDescribedBy).toBeTruthy();
      expect(document.getElementById(validDescribedBy)?.textContent).toBe(
        'Visible in local search.',
      );

      const invalidInput = inputs[1]!;
      expect(labels[1]?.getAttribute('for')).toBe(invalidInput.id);
      expect(invalidInput.getAttribute('aria-invalid')).toBe('true');
      const invalidDescribedBy = (invalidInput.getAttribute('aria-describedby') ?? '').split(/\s+/);
      expect(invalidDescribedBy.length).toBeGreaterThanOrEqual(2);
      const describedTexts = invalidDescribedBy.map(
        id => document.getElementById(id)?.textContent ?? '',
      );
      expect(describedTexts.some(t => t.includes('Enter a valid 3-letter ISO currency code.'))).toBe(true);
      expect(describedTexts.some(t => t.includes('Use 3-letter ISO code.'))).toBe(true);
    } finally {
      view.unmount();
    }
  });

  it('starts password masked, reveals only on toggle click, resets to masked when cleared or disabled, and never echoes secret text', () => {
    function ControlledPassword({ disabled = false }: { disabled?: boolean }) {
      const [secret, setSecret] = useState('correct-horse-battery');
      return createElement(
        'div',
        null,
        createElement(UiPasswordInput, {
          label: 'Vault passphrase',
          value: secret,
          disabled,
          helperText: 'Passphrase stays in memory only.',
          onChange: e => setSecret(e.target.value),
        }),
        createElement(
          'button',
          { type: 'button', 'data-testid': 'clear-secret', onClick: () => setSecret('') },
          'Clear',
        ),
      );
    }

    const view = renderIntoBody(createElement(ControlledPassword));

    try {
      const input = view.host.querySelector('input')!;
      const toggle = view.host.querySelector('button[aria-pressed]') as HTMLButtonElement;
      expect(input.type).toBe('password');
      expect(toggle.getAttribute('aria-pressed')).toBe('false');
      expect(toggle.getAttribute('aria-label')).toBe('Show password');
      expect(view.host.querySelector('[role="status"]')).toBeNull();

      act(() => {
        toggle.click();
      });
      expect(input.type).toBe('text');
      expect(toggle.getAttribute('aria-pressed')).toBe('true');
      expect(toggle.getAttribute('aria-label')).toBe('Hide password');

      // Clearing the value immediately masks the field again
      const clearBtn = view.host.querySelector('[data-testid="clear-secret"]') as HTMLButtonElement;
      act(() => {
        clearBtn.click();
      });
      expect(input.value).toBe('');
      expect(input.type).toBe('password');
      expect(toggle.getAttribute('aria-pressed')).toBe('false');

      // Re-typing stays masked until explicitly toggled; disabling resets to masked
      act(() => {
        view.rerender(createElement(ControlledPassword, { disabled: false }));
      });
      act(() => {
        toggle.click();
      });
      act(() => {
        view.rerender(createElement(ControlledPassword, { disabled: true }));
      });
      expect(input.type).toBe('password');
      expect(toggle.getAttribute('aria-pressed')).toBe('false');
    } finally {
      view.unmount();
    }
  });

  it('renders search input with clear button when non-empty that resets value and restores focus', () => {
    function SearchHarness() {
      const [query, setQuery] = useState('vault');
      return createElement(UiSearchInput, {
        label: 'Search knowledge',
        value: query,
        shortcut: '/',
        onChange: e => setQuery(e.target.value),
        onClear: () => setQuery(''),
      });
    }

    const view = renderIntoBody(createElement(SearchHarness));

    try {
      const input = view.host.querySelector('input[type="search"]') as HTMLInputElement;
      const clearBtn = view.host.querySelector('button[aria-label="Clear search"]') as HTMLButtonElement;
      expect(input).not.toBeNull();
      expect(input.value).toBe('vault');
      expect(clearBtn).not.toBeNull();

      act(() => {
        clearBtn.click();
      });

      expect(input.value).toBe('');
      expect(document.activeElement).toBe(input);
      expect(view.host.querySelector('button[aria-label="Clear search"]')).toBeNull();
      expect(view.host.querySelector('.vl-field__shortcut')?.textContent).toBe('/');
    } finally {
      view.unmount();
    }
  });

  it('preserves native <select> and <textarea> semantics with change propagation and auto-grow bounds', () => {
    const onSelectChange = vi.fn();
    const onTextareaChange = vi.fn();

    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(UiSelect, {
          label: 'Routing mode',
          value: 'auto',
          options: [
            { value: 'auto', label: 'Auto — local first' },
            { value: 'prefer-device', label: 'Prefer device' },
          ],
          onChange: e => onSelectChange(e.target.value),
        }),
        createElement(UiTextarea, {
          label: 'Prompt',
          value: 'Line 1\nLine 2',
          minRows: 2,
          maxHeight: 200,
          onChange: e => onTextareaChange(e.target.value),
        }),
      ),
    );

    try {
      const select = view.host.querySelector('select')!;
      const textarea = view.host.querySelector('textarea')!;
      expect(select).not.toBeNull();
      expect(select.value).toBe('auto');
      expect(textarea).not.toBeNull();
      expect(textarea.rows).toBe(2);
      expect(textarea.style.maxHeight).toBe('200px');

      act(() => {
        select.value = 'prefer-device';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(onSelectChange).toHaveBeenCalledWith('prefer-device');

      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        setter?.call(textarea, 'Updated prompt');
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(onTextareaChange).toHaveBeenCalledWith('Updated prompt');
    } finally {
      view.unmount();
    }
  });

  it('guards empty password toggle from pre-revealing next keystroke and propagates uncontrolled UiSearchInput clear onChange', () => {
    const onSearchChange = vi.fn();
    function PwHarness({ value }: { value: string }) {
      return createElement(
        'div',
        null,
        createElement(UiPasswordInput, { label: 'Vault passphrase', value, onChange: () => {} }),
        createElement(UiSearchInput, { label: 'Quick find', defaultValue: 'alpha', onChange: e => onSearchChange(e.target.value) }),
      );
    }
    const view = renderIntoBody(createElement(PwHarness, { value: '' }));
    try {
      const toggle = view.host.querySelector('button[aria-label="Show password"]') as HTMLButtonElement;
      expect(toggle.disabled).toBe(true);
      act(() => {
        toggle.click();
      });
      view.rerender(createElement(PwHarness, { value: 's' }));
      const pwInput = view.host.querySelector('input') as HTMLInputElement;
      expect(pwInput.type).toBe('password');

      const clearBtn = view.host.querySelector('button[aria-label="Clear search"]') as HTMLButtonElement;
      act(() => {
        clearBtn.click();
      });
      expect(onSearchChange).toHaveBeenCalledWith('');
    } finally {
      view.unmount();
    }
  });
});
