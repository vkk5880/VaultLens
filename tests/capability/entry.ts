/// <reference types="vite/client" />
import { fixtureSchema, modeSchema, runProbe } from './firebase-probe';

const button = document.querySelector<HTMLButtonElement>('#run');
const mode = document.querySelector<HTMLSelectElement>('#mode');
const fixture = document.querySelector<HTMLSelectElement>('#fixture');
const progress = document.querySelector<HTMLProgressElement>('#progress');
const output = document.querySelector<HTMLElement>('#result');

if (button && mode && fixture && progress && output && import.meta.env.VITE_CAPABILITY_PROBE === '1' &&
    location.origin === 'http://127.0.0.1:4174') {
  button.disabled = false;
  button.addEventListener('click', async event => {
    if (!event.isTrusted || button.disabled) return;
    button.disabled = true;
    const selectedMode = modeSchema.safeParse(mode.value);
    const selectedFixture = fixtureSchema.safeParse(fixture.value);
    if (!selectedMode.success || !selectedFixture.success) { output.textContent = '{"status":"blocked"}'; return; }
    output.textContent = 'Running';
    let terminal = false;
    const controller = new AbortController();
    try {
      const result = await runProbe(import.meta.env, selectedMode.data, selectedFixture.data, value => {
        if (!terminal && !controller.signal.aborted && Number.isFinite(value) && value >= 0 && value <= 1) { progress.hidden = false; progress.value = value; }
      }, controller);
      output.textContent = JSON.stringify(result);
    } catch {
      output.textContent = '{"status":"blocked-or-error"}';
    } finally {
      terminal = true; controller.abort(); progress.hidden = true;
    }
  });
}
