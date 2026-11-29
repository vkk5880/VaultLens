import { useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { LanguageAction } from '../core/tools/local-language';
import { UiButton } from './UiButton';
import { UiToastStatus } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './chat.css';

export function LocalDraftActions({
  workspace,
  id,
  revision,
  text,
  disabled,
  onApply,
}: {
  workspace: LocalWorkspace;
  id: string;
  revision: number;
  text: string;
  disabled: boolean;
  onApply: (text: string) => void;
}) {
  const [result, setResult] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    active.current?.abort();
    active.current = null;
    setBusy(false);
    setResult(null);
  }, [workspace, id, revision, text, disabled]);

  useEffect(() => () => active.current?.abort(), []);

  async function run(action: LanguageAction) {
    if (disabled || busy || !workspace.localLanguageAvailable) return;
    const lease = new AbortController();
    active.current = lease;
    setBusy(true);
    setResult(null);
    try {
      const output = await workspace.languageDraft(id, revision, action, text, lease.signal);
      if (!lease.signal.aborted) {
        setResult(output);
        setStatus('Review before applying.');
      }
    } catch {
      if (!lease.signal.aborted) {
        setStatus('Local language tool unavailable. Original draft retained.');
      }
    } finally {
      if (active.current === lease) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  return (
    <section aria-label="Local draft actions" className="vl-card vl-draft-actions">
      <div className="vl-draft-actions__row">
        <UiButton
          variant="outline"
          icon="note"
          busy={busy}
          disabled={disabled || busy || !workspace.localLanguageAvailable || !text.trim()}
          onClick={() => void run({ kind: 'summarize' })}
        >
          Summarize draft locally
        </UiButton>
      </div>

      {!workspace.localLanguageAvailable && (
        <p className="vl-text-meta">
          Local language tools disabled until independently verified.
        </p>
      )}

      {result !== null && (
        <div className="vl-draft-review">
          <div className="vl-draft-review__header">
            <UiStatusPill tone="privacy" label="Proposed local summary — review before applying" />
          </div>
          <pre className="vl-draft-review__pre">{result}</pre>
          <div className="vl-draft-review__actions">
            <UiButton
              variant="primary"
              disabled={disabled}
              onClick={() => {
                onApply(result);
                setResult(null);
              }}
            >
              Apply reviewed draft
            </UiButton>
            <UiButton variant="ghost" onClick={() => setResult(null)}>
              Discard
            </UiButton>
          </div>
        </div>
      )}

      <UiToastStatus message={status} />
    </section>
  );
}
