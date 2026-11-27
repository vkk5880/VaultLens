/// <reference types="vite/client" />
import { fixtureSchema, modeSchema, scenarioSchema, prepareProbe } from './firebase-probe';

const prepare = document.querySelector<HTMLButtonElement>('#prepare');
const run = document.querySelector<HTMLButtonElement>('#run');
const cancel = document.querySelector<HTMLButtonElement>('#cancel');
const mode = document.querySelector<HTMLSelectElement>('#mode');
const fixture = document.querySelector<HTMLSelectElement>('#fixture');
const scenario = document.querySelector<HTMLSelectElement>('#scenario');
const progress = document.querySelector<HTMLProgressElement>('#progress');
const output = document.querySelector<HTMLElement>('#result');

if (prepare && run && cancel && mode && fixture && scenario && progress && output &&
    import.meta.env.VITE_CAPABILITY_PROBE === '1' && location.origin === 'http://127.0.0.1:4174') {
  prepare.disabled = false;
  const controller = new AbortController();
  let execute: Awaited<ReturnType<typeof prepareProbe>> | undefined;
  let terminal = false;
  const finish = (result: object) => {
    if (terminal) return;
    terminal = true; controller.abort(); run.disabled = true; cancel.disabled = true; progress.hidden = true;
    output.textContent = JSON.stringify(result);
  };
  cancel.addEventListener('click', event => { if (event.isTrusted) finish({ status: 'cancelled' }); });
  prepare.addEventListener('click', async event => {
    if (!event.isTrusted || prepare.disabled || terminal) return;
    prepare.disabled = true; mode.disabled = true; fixture.disabled = true; scenario.disabled = true; cancel.disabled = false;
    const selectedMode = modeSchema.safeParse(mode.value);
    const selectedFixture = fixtureSchema.safeParse(fixture.value);
    const selectedScenario = scenarioSchema.safeParse(scenario.value);
    if (!selectedMode.success || !selectedFixture.success || !selectedScenario.success) { finish({ status: 'blocked' }); return; }
    output.textContent = 'Preparing';
    try {
      execute = await prepareProbe(import.meta.env, selectedMode.data, selectedFixture.data, selectedScenario.data, value => {
        if (!terminal && !controller.signal.aborted && Number.isFinite(value) && value >= 0 && value <= 1) { progress.hidden = false; progress.value = value; }
      }, controller);
      if (!terminal) { progress.hidden = true; output.textContent = 'Prepared'; run.disabled = false; }
    } catch { finish({ status: 'preparation-blocked-or-error' }); }
  });
  run.addEventListener('click', async event => {
    if (!event.isTrusted || run.disabled || terminal || !execute) return;
    run.disabled = true; output.textContent = 'Running';
    try { finish(await execute()); }
    catch { finish({ status: 'inference-blocked-or-error' }); }
  });
}
