import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MutableRefObject,
} from 'react';
import { EditorState, Compartment, type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { markdown } from '@codemirror/lang-markdown';
import { SafeMarkdown } from './SafeMarkdown';
import { UiButton } from './UiButton';
import './editor.css';

export const MARKDOWN_EDITOR_LIMIT = 131072;

export type MarkdownFormatAction =
  | 'heading'
  | 'bold'
  | 'italic'
  | 'inline-code'
  | 'code-block'
  | 'bullet-list'
  | 'numbered-list';

export interface MarkdownFormatResult {
  value: string;
  selectionStart: number;
  selectionEnd: number;
}

export interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean | undefined;
  styleNonce?: string | null | undefined;
  sessionKey?: string | number | undefined;
  label?: string | undefined;
}

const TOOLBAR_ITEMS: ReadonlyArray<{
  readonly action: MarkdownFormatAction;
  readonly label: string;
  readonly shortcut?: string | undefined;
}> = [
  { action: 'heading', label: 'Heading' },
  { action: 'bold', label: 'Bold', shortcut: 'Ctrl/Cmd+B' },
  { action: 'italic', label: 'Italic', shortcut: 'Ctrl/Cmd+I' },
  { action: 'inline-code', label: 'Inline code', shortcut: 'Ctrl/Cmd+E' },
  { action: 'code-block', label: 'Code block' },
  { action: 'bullet-list', label: 'Bullet list' },
  { action: 'numbered-list', label: 'Numbered list' },
];

const NONCE_PATTERN = /^[A-Za-z0-9+/=_-]{8,128}$/;

function resolveCodeMirrorConfig(styleNonce: string | null | undefined): {
  mountCodeMirror: boolean;
  cspNonce: string | null;
} {
  // Explicit null requests the accessible <textarea> fallback.
  if (styleNonce === null) {
    return { mountCodeMirror: false, cspNonce: null };
  }
  if (typeof styleNonce === 'string') {
    const trimmed = styleNonce.trim();
    return trimmed
      ? { mountCodeMirror: true, cspNonce: trimmed }
      : { mountCodeMirror: false, cspNonce: null };
  }
  // When styleNonce is omitted (undefined), prefer a valid <meta name="csp-nonce"> if present.
  if (typeof document !== 'undefined') {
    const meta = document.querySelector('meta[name="csp-nonce"]');
    const content = meta?.getAttribute('content')?.trim();
    if (content && NONCE_PATTERN.test(content)) {
      return { mountCodeMirror: true, cspNonce: content };
    }
  }
  // In real browsers without a CSP nonce meta tag, mount CodeMirror directly without cspNonce.
  const isJsdom =
    typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent);
  if (!isJsdom && typeof window !== 'undefined') {
    return { mountCodeMirror: true, cspNonce: null };
  }
  return { mountCodeMirror: false, cspNonce: null };
}

export function applyMarkdownFormat(
  doc: string,
  from: number,
  to: number,
  action: MarkdownFormatAction,
): MarkdownFormatResult | null {
  const start = Math.max(0, Math.min(from, to, doc.length));
  const end = Math.max(start, Math.min(Math.max(from, to), doc.length));
  const selected = doc.slice(start, end);
  const before = doc.slice(0, start);
  const after = doc.slice(end);

  let nextValue: string;
  let selectionStart: number;
  let selectionEnd: number;

  switch (action) {
    case 'bold': {
      const inner = selected || 'bold';
      const replacement = `**${inner}**`;
      nextValue = before + replacement + after;
      selectionStart = start + 2;
      selectionEnd = selectionStart + inner.length;
      break;
    }
    case 'italic': {
      const inner = selected || 'italic';
      const replacement = `*${inner}*`;
      nextValue = before + replacement + after;
      selectionStart = start + 1;
      selectionEnd = selectionStart + inner.length;
      break;
    }
    case 'inline-code': {
      const inner = selected || 'code';
      const replacement = `\`${inner}\``;
      nextValue = before + replacement + after;
      selectionStart = start + 1;
      selectionEnd = selectionStart + inner.length;
      break;
    }
    case 'code-block': {
      const inner = selected || 'code';
      const lead = start > 0 && doc[start - 1] !== '\n' ? '\n' : '';
      const trail = end < doc.length && doc[end] !== '\n' ? '\n' : '';
      const openFence = `${lead}\`\`\`\n`;
      const closeFence = `\n\`\`\`${trail}`;
      nextValue = before + openFence + inner + closeFence + after;
      selectionStart = start + openFence.length;
      selectionEnd = selectionStart + inner.length;
      break;
    }
    case 'heading': {
      if (!selected) {
        const lineStart = start === 0 ? 0 : doc.lastIndexOf('\n', start - 1) + 1;
        const prefix = '# ';
        nextValue = doc.slice(0, lineStart) + prefix + doc.slice(lineStart);
        selectionStart = start + prefix.length;
        selectionEnd = end + prefix.length;
      } else {
        const lead = start > 0 && doc[start - 1] !== '\n' ? '\n' : '';
        const prefixed = selected
          .split('\n')
          .map(line => `# ${line}`)
          .join('\n');
        nextValue = before + lead + prefixed + after;
        selectionStart = start + lead.length;
        selectionEnd = selectionStart + prefixed.length;
      }
      break;
    }
    case 'bullet-list': {
      if (!selected) {
        const lineStart = start === 0 ? 0 : doc.lastIndexOf('\n', start - 1) + 1;
        const prefix = '- ';
        nextValue = doc.slice(0, lineStart) + prefix + doc.slice(lineStart);
        selectionStart = start + prefix.length;
        selectionEnd = end + prefix.length;
      } else {
        const lead = start > 0 && doc[start - 1] !== '\n' ? '\n' : '';
        const prefixed = selected
          .split('\n')
          .map(line => `- ${line}`)
          .join('\n');
        nextValue = before + lead + prefixed + after;
        selectionStart = start + lead.length;
        selectionEnd = selectionStart + prefixed.length;
      }
      break;
    }
    case 'numbered-list': {
      if (!selected) {
        const lineStart = start === 0 ? 0 : doc.lastIndexOf('\n', start - 1) + 1;
        const prefix = '1. ';
        nextValue = doc.slice(0, lineStart) + prefix + doc.slice(lineStart);
        selectionStart = start + prefix.length;
        selectionEnd = end + prefix.length;
      } else {
        const lead = start > 0 && doc[start - 1] !== '\n' ? '\n' : '';
        const prefixed = selected
          .split('\n')
          .map((line, index) => `${index + 1}. ${line}`)
          .join('\n');
        nextValue = before + lead + prefixed + after;
        selectionStart = start + lead.length;
        selectionEnd = selectionStart + prefixed.length;
      }
      break;
    }
  }

  if (nextValue.length > MARKDOWN_EDITOR_LIMIT) {
    return null;
  }

  return { value: nextValue, selectionStart, selectionEnd };
}

function CodeMirrorDraft({
  value,
  onChange,
  disabled = false,
  cspNonce,
  sessionKey = 0,
  label = 'Markdown draft',
  viewRef,
  onUnavailable,
}: Omit<MarkdownEditorProps, 'styleNonce'> & {
  cspNonce: string | null;
  viewRef: MutableRefObject<EditorView | null>;
  onUnavailable: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editable = useRef(new Compartment());
  const contentAttrs = useRef(new Compartment());
  const latest = useRef({ value, onChange, disabled, label, onUnavailable });

  useEffect(() => {
    latest.current = { value, onChange, disabled, label, onUnavailable };
  }, [value, onChange, disabled, label, onUnavailable]);

  useEffect(() => {
    if (!host.current) return;
    let editor: EditorView | undefined;
    try {
      const extensions: Extension[] = [
        markdown(),
        EditorView.lineWrapping,
        ...(cspNonce ? [EditorView.cspNonce.of(cspNonce)] : []),
        contentAttrs.current.of(
          EditorView.contentAttributes.of({
            'aria-label': latest.current.label,
            'aria-multiline': 'true',
          }),
        ),
        editable.current.of([
          EditorView.editable.of(!latest.current.disabled),
          EditorState.readOnly.of(latest.current.disabled),
        ]),
        EditorState.changeFilter.of(
          transaction =>
            !transaction.docChanged || transaction.newDoc.length <= MARKDOWN_EDITOR_LIMIT,
        ),
        EditorView.updateListener.of(update => {
          if (update.docChanged && !latest.current.disabled) {
            const text = update.state.doc.toString();
            if (text !== latest.current.value) {
              latest.current.onChange(text);
            }
          }
        }),
      ];

      editor = new EditorView({
        parent: host.current,
        state: EditorState.create({
          doc: latest.current.value,
          extensions,
        }),
      });
      viewRef.current = editor;
    } catch {
      editor?.destroy();
      latest.current.onUnavailable();
    }
    return () => {
      editor?.destroy();
      if (viewRef.current === editor) {
        viewRef.current = null;
      }
    };
  }, [cspNonce, sessionKey, viewRef]);

  useEffect(() => {
    const editor = viewRef.current;
    if (!editor || editor.state.doc.toString() === value) return;
    editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value } });
  }, [value, viewRef]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: editable.current.reconfigure([
        EditorView.editable.of(!disabled),
        EditorState.readOnly.of(disabled),
      ]),
    });
  }, [disabled, viewRef]);

  useEffect(() => {
    viewRef.current?.dispatch({
      effects: contentAttrs.current.reconfigure(
        EditorView.contentAttributes.of({
          'aria-label': label,
          'aria-multiline': 'true',
        }),
      ),
    });
  }, [label, viewRef]);

  return <div ref={host} className="vl-md-editor__cm-host" />;
}

export function MarkdownEditor({
  value,
  onChange,
  disabled = false,
  styleNonce,
  sessionKey = 0,
  label = 'Markdown draft',
}: MarkdownEditorProps) {
  const [preview, setPreview] = useState(false);
  const [previewOnly, setPreviewOnly] = useState(false);
  const [editorFailed, setEditorFailed] = useState(false);
  const cmViewRef = useRef<EditorView | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const pendingSelectionRef = useRef<{ start: number; end: number } | null>(null);
  const textareaId = useId();

  useEffect(() => {
    setPreview(false);
    setPreviewOnly(false);
  }, [sessionKey]);

  useLayoutEffect(() => {
    const pending = pendingSelectionRef.current;
    const textarea = textareaRef.current;
    if (!pending || !textarea) return;
    pendingSelectionRef.current = null;
    try {
      textarea.setSelectionRange(pending.start, pending.end);
    } catch {
      // Ignore selection restoration errors in detached DOM environments
    }
  }, [value]);

  const cmConfig = useMemo(() => resolveCodeMirrorConfig(styleNonce), [styleNonce]);
  const useCodeMirror = cmConfig.mountCodeMirror && !editorFailed;
  const writeHidden = preview && previewOnly;

  function handleFormat(action: MarkdownFormatAction) {
    if (disabled || writeHidden) return;

    if (useCodeMirror && cmViewRef.current) {
      const editor = cmViewRef.current;
      const doc = editor.state.doc.toString();
      const main = editor.state.selection.main;
      const result = applyMarkdownFormat(doc, main.from, main.to, action);
      if (!result) return;
      editor.dispatch({
        changes: { from: 0, to: editor.state.doc.length, insert: result.value },
        selection: { anchor: result.selectionStart, head: result.selectionEnd },
      });
      editor.focus();
      return;
    }

    const textarea = textareaRef.current;
    const from = textarea?.selectionStart ?? value.length;
    const to = textarea?.selectionEnd ?? value.length;
    const result = applyMarkdownFormat(value, from, to, action);
    if (!result) return;
    pendingSelectionRef.current = {
      start: result.selectionStart,
      end: result.selectionEnd,
    };
    onChange(result.value);
    textarea?.focus();
  }

  function handleWritePaneKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (disabled || writeHidden) return;
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    const key = event.key.toLowerCase();
    if (key === 'b') {
      event.preventDefault();
      handleFormat('bold');
    } else if (key === 'i') {
      event.preventDefault();
      handleFormat('italic');
    } else if (key === 'e') {
      event.preventDefault();
      handleFormat('inline-code');
    }
  }

  function handleToolbarKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (
      event.key !== 'ArrowRight' &&
      event.key !== 'ArrowLeft' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
    );
    if (buttons.length === 0) return;
    const activeIndex = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (activeIndex === -1) return;

    event.preventDefault();
    let nextIndex = activeIndex;
    if (event.key === 'ArrowRight') {
      nextIndex = (activeIndex + 1) % buttons.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (activeIndex - 1 + buttons.length) % buttons.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = buttons.length - 1;
    }
    buttons[nextIndex]?.focus();
  }

  const panesClassName = preview
    ? previewOnly
      ? 'vl-md-editor__panes vl-md-editor__panes--preview-only'
      : 'vl-md-editor__panes vl-md-editor__panes--split'
    : 'vl-md-editor__panes';

  return (
    <div
      className="markdown-editor vl-md-editor"
      data-preview-mode={preview ? (previewOnly ? 'preview' : 'split') : 'edit'}
    >
      <div className="vl-md-editor__chrome">
        <div
          role="toolbar"
          aria-label="Markdown formatting"
          className="vl-md-toolbar"
          onKeyDown={handleToolbarKeyDown}
        >
          {TOOLBAR_ITEMS.map(item => (
            <button
              key={item.action}
              type="button"
              className="vl-md-toolbar__btn"
              aria-label={item.label}
              title={item.shortcut ? `${item.label} (${item.shortcut})` : item.label}
              disabled={disabled || writeHidden}
              onMouseDown={event => event.preventDefault()}
              onClick={() => handleFormat(item.action)}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="vl-md-editor__controls">
          <span className="vl-md-editor__budget vl-tabular">
            {value.length.toLocaleString('en-US')} / {MARKDOWN_EDITOR_LIMIT.toLocaleString('en-US')}
          </span>
          {preview ? (
            <UiButton
              variant="ghost"
              aria-pressed={previewOnly}
              onClick={() => setPreviewOnly(current => !current)}
            >
              {previewOnly ? 'Split view' : 'Preview only'}
            </UiButton>
          ) : null}
          <UiButton
            variant="outline"
            icon={preview ? 'eye-off' : 'eye'}
            aria-expanded={preview}
            onClick={() =>
              setPreview(current => {
                if (current) setPreviewOnly(false);
                return !current;
              })
            }
          >
            {preview ? 'Hide preview' : 'Preview Markdown'}
          </UiButton>
        </div>
      </div>

      <div className={panesClassName}>
        {!writeHidden ? (
          <div className="vl-md-editor__write-pane" onKeyDownCapture={handleWritePaneKeyDown}>
            {useCodeMirror ? (
              <>
                <span
                  className="vl-md-editor__label"
                  onClick={() => cmViewRef.current?.focus()}
                >
                  {label}
                </span>
                <div className="vl-md-editor__surface">
                  <CodeMirrorDraft
                    value={value}
                    onChange={onChange}
                    disabled={disabled}
                    cspNonce={cmConfig.cspNonce}
                    sessionKey={sessionKey}
                    label={label}
                    viewRef={cmViewRef}
                    onUnavailable={() => setEditorFailed(true)}
                  />
                </div>
              </>
            ) : (
              <div className="vl-md-editor__label-wrap">
                <label htmlFor={textareaId} className="vl-md-editor__label">
                  {label}
                </label>
                <div className="vl-md-editor__surface">
                  <textarea
                    ref={textareaRef}
                    id={textareaId}
                    className="vl-md-editor__textarea"
                    value={value}
                    maxLength={MARKDOWN_EDITOR_LIMIT}
                    disabled={disabled}
                    onChange={event => onChange(event.target.value)}
                  />
                </div>
              </div>
            )}
          </div>
        ) : null}

        {preview ? (
          <div className="vl-md-editor__preview-pane">
            <div className="vl-md-editor__preview-header">
              <span>Safe Markdown preview</span>
            </div>
            <SafeMarkdown text={value} enhanced />
          </div>
        ) : null}
      </div>
    </div>
  );
}
