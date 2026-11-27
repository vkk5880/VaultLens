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
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const execution = runProbe(import.meta.env, selectedMode.data, selectedFixture.data, value => {
        if (!terminal && Number.isFinite(value) && value >= 0 && value <= 1) { progress.hidden = false; progress.value = value; }
      });
      const result = await Promise.race([execution, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), 600_000);
      })]);
      output.textContent = JSON.stringify(result);
    } catch {
      output.textContent = '{"status":"blocked-or-error"}';
    } finally {
      terminal = true; clearTimeout(timer); progress.hidden = true;
    }
  });
}
