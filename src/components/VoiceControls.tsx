import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { browserSpeechSupport } from '../core/tools/local-speech';
import { UiButton, UiIcon } from './UiButton';
import { UiToastStatus } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './chat.css';

export interface VoiceControlsProps {
  readonly workspace: LocalWorkspace;
  readonly id: string;
  readonly revision: number;
  readonly lastResponse: string | undefined;
  readonly disabled: boolean;
  readonly onTranscript: (text: string) => void;
  readonly locale?: string | undefined;
  readonly compact?: boolean | undefined;
}

function SpeakerIcon() {
  return (
    <svg
      className="vl-icon"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M11 5L6 9H3v6h3l5 4V5z" />
      <path d="M15.5 8.5a5 5 0 0 1 0 7" />
      <path d="M18.5 6a8.5 8.5 0 0 1 0 12" />
    </svg>
  );
}

export function VoiceControls({
  workspace,
  id,
  revision,
  lastResponse,
  disabled,
  onTranscript,
  locale = 'en-US',
  compact = false,
}: VoiceControlsProps) {
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [activeKind, setActiveKind] = useState<'dictate' | 'read' | null>(null);
  const active = useRef<AbortController | null>(null);

  const abortActive = useCallback((nextStatus?: string) => {
    const controller = active.current;
    if (!controller) return;
    active.current = null;
    controller.abort();
    setBusy(false);
    setActiveKind(null);
    if (nextStatus !== undefined) {
      setStatus(nextStatus);
    }
  }, []);

  useEffect(() => {
    return () => {
      abortActive();
    };
  }, [workspace, id, revision, abortActive]);

  useEffect(() => {
    if (disabled || !workspace.localSpeechAvailable) {
      abortActive();
    }
  }, [disabled, workspace.localSpeechAvailable, abortActive]);

  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => {
      if (!workspace.localSpeechAvailable) {
        abortActive('Stopped.');
      }
    }, 150);
    return () => window.clearInterval(timer);
  }, [busy, workspace, abortActive]);

  function stop() {
    abortActive('Stopped.');
  }

  async function run(kind: 'dictate' | 'read') {
    if (disabled || active.current || !workspace.localSpeechAvailable) return;
    if (kind === 'read' && (!lastResponse || !id)) return;
    const lease = new AbortController();
    active.current = lease;
    setBusy(true);
    setActiveKind(kind);
    setStatus('');
    try {
      if (kind === 'dictate') {
        const text = await workspace.dictateDraft(
          id,
          revision,
          locale,
          lease.signal,
        );
        if (!lease.signal.aborted && active.current === lease) {
          onTranscript(text);
        }
      } else if (lastResponse && id) {
        await workspace.readResponse(
          id,
          revision,
          lastResponse,
          locale,
          lease.signal,
        );
      }
      if (!lease.signal.aborted && active.current === lease) {
        setStatus('Finished locally.');
      }
    } catch {
      if (!lease.signal.aborted && active.current === lease) {
        const support = browserSpeechSupport();
        const missingApi =
          kind === 'dictate' ? !support.recognition : !support.synthesis;
        setStatus(
          missingApi
            ? 'Local speech unavailable or interrupted. Typed input preserved. Web Speech API is not supported in this browser.'
            : 'Local speech unavailable or interrupted. Typed input preserved.',
        );
      }
    } finally {
      if (active.current === lease) {
        active.current = null;
        setBusy(false);
        setActiveKind(null);
      }
    }
  }

  const speechAvailable = workspace.localSpeechAvailable;

  if (compact) {
    return (
      <div className="vl-voice-compact">
        {busy ? (
          <button
            type="button"
            className="vl-voice-mic-btn vl-voice-mic-btn--active"
            aria-label="Stop voice"
            title="Listening locally — click to stop"
            onClick={stop}
          >
            <UiIcon name="stop" size={14} />
          </button>
        ) : (
          <button
            type="button"
            className="vl-voice-mic-btn"
            aria-label="Dictate locally"
            aria-pressed={false}
            title={
              speechAvailable
                ? 'Dictate locally'
                : 'Local dictation unavailable in this browser'
            }
            disabled={disabled || !speechAvailable}
            onClick={() => void run('dictate')}
          >
            <UiIcon name="mic" size={16} />
          </button>
        )}
        {status ? (
          <UiToastStatus
            message={status}
            tone={status.includes('unavailable') ? 'warning' : 'privacy'}
            className="vl-sr-only"
          />
        ) : null}
      </div>
    );
  }

  return (
    <section
      aria-label="Local voice controls"
      className="vl-voice-controls"
    >
      <div className="vl-voice-controls__row">
        <UiButton
          variant="outline"
          icon="mic"
          aria-pressed={busy && activeKind === 'dictate'}
          disabled={disabled || busy || !speechAvailable}
          onClick={() => void run('dictate')}
        >
          Dictate locally
        </UiButton>

        <UiButton
          variant="outline"
          aria-pressed={busy && activeKind === 'read'}
          disabled={
            disabled || busy || !lastResponse || !id || !speechAvailable
          }
          onClick={() => void run('read')}
        >
          <SpeakerIcon />
          <span>Read latest response locally</span>
        </UiButton>

        {busy ? (
          <div className="vl-voice-controls__active">
            <UiStatusPill
              tone="privacy"
              icon={activeKind === 'dictate' ? 'mic' : 'info'}
              label={
                activeKind === 'dictate'
                  ? 'Listening locally…'
                  : 'Reading locally…'
              }
              className="vl-voice-controls__pill"
            />
            <UiButton
              variant="destructive"
              destructiveTone="subtle"
              icon="stop"
              onClick={stop}
            >
              Stop voice
            </UiButton>
          </div>
        ) : null}
      </div>

      {!speechAvailable ? (
        <p className="vl-voice-controls__disabled">
          Local speech disabled until browser, locale and offline processing are
          verified.
        </p>
      ) : null}

      <UiToastStatus
        message={status}
        tone={status.includes('unavailable') ? 'warning' : 'privacy'}
      />
    </section>
  );
}
