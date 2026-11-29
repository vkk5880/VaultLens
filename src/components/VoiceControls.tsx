import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { UiButton } from './UiButton';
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
          'en-US',
          lease.signal,
        );
        if (!lease.signal.aborted && active.current === lease) {
          onTranscript(text);
        }
      } else if (lastResponse) {
        await workspace.readResponse(
          id,
          revision,
          lastResponse,
          'en-US',
          lease.signal,
        );
      }
      if (!lease.signal.aborted && active.current === lease) {
        setStatus('Finished locally.');
      }
    } catch {
      if (!lease.signal.aborted && active.current === lease) {
        setStatus(
          'Local speech unavailable or interrupted. Typed input preserved.',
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

  return (
    <section
      aria-label="Local voice controls"
      className="vl-voice-controls"
    >
      <div className="vl-voice-controls__row">
        <UiButton
          variant="outline"
          icon="mic"
          disabled={disabled || busy || !speechAvailable}
          onClick={() => void run('dictate')}
        >
          Dictate locally
        </UiButton>

        <UiButton
          variant="outline"
          disabled={disabled || busy || !lastResponse || !speechAvailable}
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
