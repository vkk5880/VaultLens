import { useEffect, useRef, useState } from 'react';
import { UiButton, UiIcon } from '@web/components/UiButton';
import {
  clearExtensionAppCheckDebugToken,
  getExtensionAppCheckDebugToken,
  setExtensionAppCheckDebugToken,
} from '../host/extension-app-check';
import type {
  ExtensionHybridAiEngine,
  ExtensionHybridMode,
  HybridGenerationOutcome,
  StructuredTakeawaysResult,
} from '../host/firebase-ai-hybrid';
import './extension-hybrid-ai.css';

export interface ExtensionHybridAiPanelProps {
  readonly engine: ExtensionHybridAiEngine;
  readonly deviceOnly: boolean;
  readonly lockEpoch: number;
  readonly defaultOpen?: boolean | undefined;
  readonly seedPrompt?: string | undefined;
  readonly onSaveNote?: ((title: string, markdown: string) => Promise<void>) | undefined;
  readonly onEnableHybridReady?: (() => void) | undefined;
}

const HYBRID_MODE_OPTIONS: ReadonlyArray<{
  readonly value: ExtensionHybridMode;
  readonly label: string;
}> = [
  {
    value: 'auto-hybrid',
    label: 'Auto (Firebase SDK PREFER_ON_DEVICE -> Cloud)',
  },
  {
    value: 'prefer-cloud',
    label: 'Prefer Cloud (SDK PREFER_IN_CLOUD -> Nano 4)',
  },
  {
    value: 'only-on-device',
    label: 'On-Device Only (Nano 4 / Local)',
  },
  {
    value: 'only-in-cloud',
    label: 'Cloud Only (Gemini Cloud)',
  },
];

export function ExtensionHybridAiPanel({
  engine,
  deviceOnly,
  lockEpoch,
  defaultOpen = false,
  seedPrompt,
  onSaveNote,
  onEnableHybridReady,
}: ExtensionHybridAiPanelProps) {
  const [open, setOpen] = useState<boolean>(defaultOpen);
  const [plusOpen, setPlusOpen] = useState<boolean>(false);
  const [mode, setMode] = useState<ExtensionHybridMode>('auto-hybrid');
  const [prompt, setPrompt] = useState<string>(seedPrompt ?? '');
  const [enableLocalTools, setEnableLocalTools] = useState<boolean>(false);
  const [enableSearchGrounding, setEnableSearchGrounding] = useState<boolean>(false);
  const [mediaFiles, setMediaFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<boolean>(false);
  const [streamingText, setStreamingText] = useState<string>('');
  const [outcome, setOutcome] = useState<HybridGenerationOutcome | null>(null);
  const [structured, setStructured] = useState<StructuredTakeawaysResult | null>(null);
  const [tokenCount, setTokenCount] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [appCheckInput, setAppCheckInput] = useState<string>('');
  const [appCheckReady, setAppCheckReady] = useState<boolean>(false);

  const abortRef = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const prevLockEpochRef = useRef<number>(lockEpoch);

  useEffect(() => {
    let active = true;
    void getExtensionAppCheckDebugToken().then(token => {
      if (active && token) {
        setAppCheckReady(true);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (typeof seedPrompt === 'string' && seedPrompt.trim().length > 0) {
      setPrompt(seedPrompt);
    }
  }, [seedPrompt]);

  // Scrub all transient prompts, outputs, and media immediately on Vault Lock
  useEffect(() => {
    if (lockEpoch !== prevLockEpochRef.current) {
      prevLockEpochRef.current = lockEpoch;
      abortRef.current?.abort();
      abortRef.current = null;
      setBusy(false);
      setPrompt('');
      setStreamingText('');
      setOutcome(null);
      setStructured(null);
      setTokenCount(null);
      setErrorMessage('');
      setAppCheckInput('');
      setPlusOpen(false);
      setMediaFiles([]);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }, [lockEpoch]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const nanoDetected = engine.hasNanoPromptApi();

  const handleRunHybrid = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || busy) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setErrorMessage('');
    setStreamingText('');
    setOutcome(null);
    setStructured(null);

    try {
      const result = await engine.generateHybrid({
        prompt: trimmed,
        mode,
        enableLocalTools: !deviceOnly && enableLocalTools,
        enableSearchGrounding: !deviceOnly && enableSearchGrounding,
        ...(mediaFiles.length > 0 && !deviceOnly ? { mediaFiles } : {}),
        onChunk: delta => {
          if (!controller.signal.aborted) {
            setStreamingText(prev => prev + delta);
          }
        },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setOutcome(result);
        setStreamingText('');
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const code = err instanceof Error ? err.message : '';
        setErrorMessage(
          code === 'POLICY_DENIED'
            ? deviceOnly
              ? 'Blocked while Device Only is active. Switch to Hybrid Ready for cloud features.'
              : 'Cloud/Live policy denied. Check Firebase config, extension origin, or App Check debug token.'
            : 'Hybrid AI request could not complete. Check network or App Check configuration.',
        );
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  };

  const handleStructuredJson = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || busy) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(true);
    setErrorMessage('');
    setOutcome(null);
    setStreamingText('');

    try {
      const res = await engine.extractStructuredTakeaways(trimmed, {
        mode,
        signal: controller.signal,
      });
      if (!controller.signal.aborted) {
        setStructured(res);
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        const code = err instanceof Error ? err.message : '';
        setErrorMessage(
          code === 'POLICY_DENIED'
            ? 'Blocked while Device Only is active.'
            : 'Structured JSON extraction unavailable.',
        );
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  };

  const handleCountTokens = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setErrorMessage('');
    try {
      const res = await engine.countPromptTokens(trimmed);
      setTokenCount(res.totalTokens);
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      setErrorMessage(
        code === 'POLICY_DENIED'
          ? 'Token count uses Gemini Cloud — switch to Hybrid Ready first.'
          : 'Unable to count tokens.',
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSaveOutcomeToNotes = async () => {
    if (!onSaveNote) return;
    const body = outcome
      ? outcome.text
      : structured
        ? [
            `### Summary`,
            structured.summary,
            '',
            '### Key Points',
            ...structured.keyPoints.map(p => `- ${p}`),
            ...(structured.actionItems.length > 0
              ? ['', '### Action Items', ...structured.actionItems.map(a => `- [ ] ${a}`)]
              : []),
          ].join('\n')
        : '';
    if (!body) return;
    setBusy(true);
    try {
      await onSaveNote(`Hybrid AI: ${prompt.trim().slice(0, 60) || 'Summary'}`, body);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section
      aria-label="Firebase AI Logic Hybrid Studio"
      data-testid="ext-hybrid-ai-panel"
      className="vl-ext-hybrid-panel"
    >
      <div className="vl-ext-hybrid-bar">
        <div className="vl-ext-hybrid-bar__meta">
          <span className="vl-ext-hybrid-bar__title">Firebase AI Logic</span>
          <span
            data-testid="ext-hybrid-posture-badge"
            className={
              deviceOnly
                ? 'vl-ext-hybrid-badge vl-ext-hybrid-badge--device'
                : 'vl-ext-hybrid-badge vl-ext-hybrid-badge--cloud'
            }
          >
            {deviceOnly
              ? nanoDetected
                ? 'Nano 4 On-Device'
                : 'Local Device-Only'
              : 'Auto Hybrid (Nano 4 + Cloud)'}
          </span>
        </div>

        <button
          type="button"
          data-testid="ext-hybrid-ai-toggle"
          aria-expanded={open}
          aria-label={
            open
              ? 'Collapse Firebase AI Logic Hybrid Studio'
              : 'Expand Firebase AI Logic Hybrid Studio'
          }
          className="vl-ext-hybrid-toggle-btn"
          onClick={() => setOpen(prev => !prev)}
        >
          <UiIcon name={deviceOnly ? 'shield' : 'cloud'} size={14} />
          <span>{open ? 'Hide Hybrid AI' : 'Hybrid AI'}</span>
        </button>
      </div>

      {open ? (
        <div className="vl-ext-hybrid-body" data-testid="ext-hybrid-ai-body">
          <div className="vl-ext-composer-pill">
            <textarea
              id="ext-hybrid-prompt-input"
              data-testid="ext-hybrid-prompt-input"
              aria-label="Prompt (Nano 4 on-device first, Gemini Cloud fallback)"
              className="vl-ext-composer-textarea"
              placeholder="Ask anything"
              value={prompt}
              disabled={busy}
              onChange={e => {
                setPrompt(e.target.value);
                setTokenCount(null);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && prompt.trim() && !busy) {
                  e.preventDefault();
                  void handleRunHybrid();
                }
              }}
            />

            <div className="vl-ext-composer-toolbar">
              <div className="vl-ext-composer-left">
                <button
                  type="button"
                  data-testid="ext-plus-btn"
                  aria-label="Attach and tools"
                  aria-expanded={plusOpen}
                  className="vl-ext-plus-btn"
                  disabled={busy}
                  onClick={() => setPlusOpen(prev => !prev)}
                >
                  +
                </button>

                <select
                  id="ext-hybrid-mode-select"
                  data-testid="ext-hybrid-mode-select"
                  aria-label="Firebase SDK Routing Mode"
                  className="vl-ext-model-pill"
                  value={deviceOnly && (mode === 'only-in-cloud' || mode === 'prefer-cloud') ? 'auto-hybrid' : mode}
                  disabled={busy}
                  onChange={e => setMode(e.target.value as ExtensionHybridMode)}
                >
                  {HYBRID_MODE_OPTIONS.map(opt => (
                    <option
                      key={opt.value}
                      value={opt.value}
                      disabled={
                        deviceOnly && (opt.value === 'only-in-cloud' || opt.value === 'prefer-cloud')
                      }
                    >
                      {opt.label}
                    </option>
                  ))}
                </select>

                {enableLocalTools && !deviceOnly ? (
                  <button
                    type="button"
                    className="vl-ext-pill-chip vl-ext-pill-chip--sky"
                    onClick={() => setEnableLocalTools(false)}
                  >
                    Tools ×
                  </button>
                ) : null}

                {enableSearchGrounding && !deviceOnly ? (
                  <button
                    type="button"
                    className="vl-ext-pill-chip vl-ext-pill-chip--emerald"
                    onClick={() => setEnableSearchGrounding(false)}
                  >
                    Search ×
                  </button>
                ) : null}

                {mediaFiles.length > 0 ? (
                  <span className="vl-ext-hybrid-badge">{mediaFiles.length} file</span>
                ) : null}

                {tokenCount !== null ? (
                  <span className="vl-ext-hybrid-badge" data-testid="ext-hybrid-token-badge">
                    {tokenCount} tokens
                  </span>
                ) : null}
              </div>

              <div className="vl-ext-composer-right">
                {deviceOnly && onEnableHybridReady ? (
                  <UiButton
                    variant="outline"
                    icon="cloud"
                    data-testid="ext-hybrid-enable-cloud-btn"
                    disabled={busy}
                    onClick={onEnableHybridReady}
                  >
                    Hybrid Ready
                  </UiButton>
                ) : null}

                <button
                  type="button"
                  data-testid="ext-hybrid-run-btn"
                  aria-label={deviceOnly ? 'Run Locally' : 'Run Auto Hybrid'}
                  title={deviceOnly ? 'Run Locally' : 'Run Auto Hybrid'}
                  className="vl-ext-send-circle-btn"
                  disabled={busy || !prompt.trim()}
                  onClick={() => void handleRunHybrid()}
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M12 19V5" />
                    <path d="m5 12 7-7 7 7" />
                  </svg>
                </button>
              </div>
            </div>
          </div>

          <div className="vl-ext-plus-popover" hidden={!plusOpen} data-testid="ext-plus-popover">
            <div className="vl-ext-hybrid-controls">
              <label className="vl-ext-hybrid-field" htmlFor="ext-appcheck-token-input">
                <span>
                  App Check Debug Token (session-only ·{' '}
                  <strong data-testid="ext-appcheck-status">
                    {appCheckReady ? 'Ready' : 'Not set'}
                  </strong>
                  )
                </span>
                <div className="vl-ext-hybrid-actions">
                  <input
                    id="ext-appcheck-token-input"
                    data-testid="ext-appcheck-token-input"
                    type="password"
                    autoComplete="off"
                    className="vl-ext-hybrid-select"
                    placeholder="Paste Firebase App Check debug UUID..."
                    value={appCheckInput}
                    disabled={busy}
                    onChange={e => setAppCheckInput(e.target.value)}
                  />
                  <UiButton
                    variant="outline"
                    data-testid="ext-appcheck-save-btn"
                    disabled={busy || !appCheckInput.trim()}
                    onClick={() => {
                      void setExtensionAppCheckDebugToken(appCheckInput).then(() => {
                        setAppCheckReady(true);
                        setAppCheckInput('');
                      });
                    }}
                  >
                    Apply
                  </UiButton>
                  {appCheckReady ? (
                    <UiButton
                      variant="outline"
                      data-testid="ext-appcheck-clear-btn"
                      disabled={busy}
                      onClick={() => {
                        void clearExtensionAppCheckDebugToken().then(() => {
                          setAppCheckReady(false);
                          setAppCheckInput('');
                        });
                      }}
                    >
                      Clear
                    </UiButton>
                  ) : null}
                </div>
              </label>
            </div>

            <div className="vl-ext-hybrid-checks">
              <label className="vl-ext-hybrid-check">
                <input
                  type="checkbox"
                  data-testid="ext-hybrid-tools-toggle"
                  checked={enableLocalTools && !deviceOnly}
                  disabled={busy || deviceOnly || enableSearchGrounding}
                  onChange={e => setEnableLocalTools(e.target.checked)}
                />
                <span>Function Calling (Local Notes + Decimal Math)</span>
              </label>

              <label className="vl-ext-hybrid-check">
                <input
                  type="checkbox"
                  data-testid="ext-hybrid-search-toggle"
                  checked={enableSearchGrounding && !deviceOnly}
                  disabled={busy || deviceOnly}
                  onChange={e => {
                    setEnableSearchGrounding(e.target.checked);
                    if (e.target.checked) setEnableLocalTools(false);
                  }}
                />
                <span>Google Search Grounding</span>
              </label>

              <label className="vl-ext-hybrid-check">
                <span>Media:</span>
                <input
                  ref={fileInputRef}
                  type="file"
                  aria-label="Attach multimodal media for Firebase AI"
                  data-testid="ext-hybrid-media-input"
                  accept="image/png,image/jpeg,application/pdf,audio/wav,video/mp4"
                  disabled={busy || deviceOnly}
                  onChange={e => setMediaFiles(Array.from(e.target.files ?? []))}
                />
              </label>
            </div>

            <div className="vl-ext-hybrid-actions">
              <UiButton
                variant="secondary"
                data-testid="ext-hybrid-structured-btn"
                disabled={busy || !prompt.trim()}
                onClick={() => void handleStructuredJson()}
              >
                Structured JSON
              </UiButton>

              <UiButton
                variant="outline"
                data-testid="ext-hybrid-tokens-btn"
                disabled={busy || deviceOnly || !prompt.trim()}
                onClick={() => void handleCountTokens()}
              >
                Count Tokens
              </UiButton>
            </div>
          </div>

          {errorMessage ? (
            <p role="status" data-testid="ext-hybrid-error" className="vl-text-meta">
              {errorMessage}
            </p>
          ) : null}

          {streamingText ? (
            <div className="vl-ext-hybrid-output" data-testid="ext-hybrid-streaming">
              <span className="vl-ext-hybrid-badge">Streaming…</span>
              <p className="vl-ext-hybrid-output__text">{streamingText}</p>
            </div>
          ) : null}

          {outcome ? (
            <div className="vl-ext-hybrid-output" data-testid="ext-hybrid-result">
              <div className="vl-ext-hybrid-output__header">
                <span
                  data-testid="ext-hybrid-observed-source"
                  className={
                    outcome.observedSource === 'ON_DEVICE'
                      ? 'vl-ext-hybrid-badge vl-ext-hybrid-badge--device'
                      : 'vl-ext-hybrid-badge vl-ext-hybrid-badge--cloud'
                  }
                >
                  {outcome.observedSource}
                </span>
                <span className="vl-ext-hybrid-badge" data-testid="ext-hybrid-sdk-mode">
                  {outcome.sdkMode}
                </span>
                <span className="vl-ext-hybrid-badge">{outcome.elapsedMs} ms</span>
                {outcome.toolCallsExecuted.map(toolName => (
                  <span key={toolName} className="vl-ext-hybrid-badge">
                    Tool: {toolName}
                  </span>
                ))}
              </div>

              <p className="vl-ext-hybrid-output__text">{outcome.text}</p>

              {outcome.groundedSources.length > 0 ? (
                <ul className="vl-ext-hybrid-list" aria-label="Grounded sources">
                  {outcome.groundedSources.map((src, idx) => (
                    <li key={`${src.url}:${idx}`}>
                      <a href={src.url} target="_blank" rel="noopener noreferrer">
                        {src.title}
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}

              {onSaveNote ? (
                <div className="vl-ext-hybrid-actions">
                  <UiButton
                    variant="outline"
                    icon="note"
                    data-testid="ext-hybrid-save-note-btn"
                    disabled={busy}
                    onClick={() => void handleSaveOutcomeToNotes()}
                  >
                    Save to Notes
                  </UiButton>
                </div>
              ) : null}
            </div>
          ) : null}

          {structured ? (
            <div className="vl-ext-hybrid-output" data-testid="ext-hybrid-structured-result">
              <div className="vl-ext-hybrid-output__header">
                <span
                  data-testid="ext-hybrid-observed-source"
                  className={
                    structured.observedSource === 'ON_DEVICE'
                      ? 'vl-ext-hybrid-badge vl-ext-hybrid-badge--device'
                      : 'vl-ext-hybrid-badge vl-ext-hybrid-badge--cloud'
                  }
                >
                  {structured.observedSource}
                </span>
                <span className="vl-ext-hybrid-badge">Sentiment: {structured.sentiment}</span>
                <span className="vl-ext-hybrid-badge">{structured.elapsedMs} ms</span>
              </div>
              <p className="vl-ext-hybrid-output__text">{structured.summary}</p>
              {structured.keyPoints.length > 0 ? (
                <ul className="vl-ext-hybrid-list">
                  {structured.keyPoints.map((pt, idx) => (
                    <li key={idx}>{pt}</li>
                  ))}
                </ul>
              ) : null}
              {onSaveNote ? (
                <div className="vl-ext-hybrid-actions">
                  <UiButton
                    variant="outline"
                    icon="note"
                    data-testid="ext-hybrid-save-note-btn"
                    disabled={busy}
                    onClick={() => void handleSaveOutcomeToNotes()}
                  >
                    Save to Notes
                  </UiButton>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
