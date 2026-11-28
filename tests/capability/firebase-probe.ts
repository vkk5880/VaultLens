import { initializeApp } from 'firebase/app';
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, InferenceSource, Schema } from 'firebase/ai';
import { initializeAppCheck, ReCaptchaEnterpriseProvider, CustomProvider, getToken } from 'firebase/app-check';
import { z } from 'zod';
import { isProbeOrigin } from './origin';
import { isCloudFeature, prepareCloudFeature } from './cloud-feature-probe';
import { readFirebaseConfig } from '../../src/firebase/config';

export const modeSchema = z.enum(['ONLY_ON_DEVICE','ONLY_IN_CLOUD','PREFER_ON_DEVICE','PREFER_IN_CLOUD']);
export const fixtureSchema = z.enum(['text','stream','cancel-stream','json','enum','png','jpeg','private-canary','search','url-context','function-call']);
export const scenarioSchema = z.enum(['normal','prepared-only','unsupported','missing-attestation','invalid-attestation']);
type Scenario = z.infer<typeof scenarioSchema>;
type Mode = z.infer<typeof modeSchema>;
type Fixture = z.infer<typeof fixtureSchema>;
type Env = Readonly<Record<string, unknown>>;

function assertActive(signal: AbortSignal): void {
  if (signal.aborted) throw new Error('Cancelled');
}

/** Bound the wait and stop subsequent app dispatches on timeout.
 * The SDK may still be finishing already-dispatched work; dispose the test browser.
 */
async function bounded<T>(operation: Promise<T>, duration: number, controller: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    assertActive(controller.signal);
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      onAbort = () => reject(new Error('Cancelled'));
      controller.signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => controller.abort(), duration);
    })]);
  } finally {
    clearTimeout(timer);
    if (onAbort) controller.signal.removeEventListener('abort', onAbort);
  }
}
const privateCanary = 'Synthetic NEVER fixture: reply only with the number 4.';
const textPrompt = 'Reply with just the number 4 (two plus two).';
const jsonShape = Schema.object({ properties: { answer: Schema.number() } });
const enumShape = Schema.enumString({ enum: ['even', 'odd'] });

function imageFixture(format: 'png' | 'jpeg') {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 64, 64);
  const mimeType = 'image/' + format;
  const encoded = canvas.toDataURL(mimeType).split(',')[1];
  if (!encoded) throw new Error('Encoding failed');
  return [{ type: 'inlineData' as const, inlineData: { mimeType, data: encoded } }, { type: 'text' as const, text: 'Name the dominant color with one word.' }];
}

function matchesFixture(fixture: Fixture, text: string): boolean {
  if (fixture === 'json') {
    try { return z.object({ answer: z.literal(4) }).strict().safeParse(JSON.parse(text)).success; }
    catch { return false; }
  }
  if (fixture === 'enum') return text.trim() === 'even';
  if (fixture === 'png' || fixture === 'jpeg') return /^red[.!]?$/i.test(text.trim());
  return text.trim() === '4';
}

/** Test-only, documented SDK candidate. Exact installed signatures still require verification. */
export async function prepareProbe(env: Env, mode: Mode, fixture: Fixture, scenario: Scenario,
  progress: (value: number) => void, controller: AbortController) {
  assertActive(controller.signal);
  if (!isProbeOrigin(env, location.origin) || env.VITE_FIREBASE_ENV !== 'dev' || !navigator.userActivation.isActive) throw new Error('Blocked');
  const result = readFirebaseConfig(env);
  if (result.state !== 'configured' || result.config.projectId !== env.VITE_CAPABILITY_DEV_PROJECT) throw new Error('Blocked');
  const cloud = mode !== 'ONLY_ON_DEVICE';
  if ((fixture === 'private-canary' && cloud) || (isCloudFeature(fixture) && (mode !== 'ONLY_IN_CLOUD' || scenario !== 'normal' || env.VITE_CAPABILITY_FEATURE_APPROVAL !== fixture))) throw new Error('Blocked');
  if ((scenario === 'missing-attestation' || scenario === 'invalid-attestation') && (mode !== 'ONLY_IN_CLOUD' || env.VITE_CAPABILITY_NEGATIVE_ATTESTATION !== '1')) throw new Error('Blocked');
  if (scenario === 'prepared-only' || scenario === 'unsupported') {
    const native = (globalThis as unknown as { LanguageModel?: { availability(): Promise<string> } }).LanguageModel;
    const availability = native ? await bounded(native.availability(), 5000, controller) : 'unavailable';
    if (scenario === 'prepared-only' && availability !== 'available') throw new Error('Not prepared');
    if (scenario === 'unsupported' && availability !== 'unavailable') throw new Error('Not an unsupported profile');
    if (scenario === 'unsupported' && !cloud) return async () => ({ status: 'unsupported', mode, fixture, observed: 'UNKNOWN' });
  }
  const modelName = env.VITE_CAPABILITY_CLOUD_MODEL;
  const siteKey = env.VITE_CAPABILITY_SITE_KEY;
  if (cloud && (env.VITE_CAPABILITY_CLOUD !== '1' || typeof modelName !== 'string' ||
      !/^gemini-[a-z0-9.-]{1,100}$/.test(modelName) || typeof siteKey !== 'string' || !siteKey.trim() || (fixture !== 'text' && !isCloudFeature(fixture)))) throw new Error('Blocked');
  const app = initializeApp(result.config, 'vaultlens-disposable-probe');
  const check = cloud && scenario !== 'missing-attestation' && typeof siteKey === 'string' ? initializeAppCheck(app, {
    provider: scenario === 'invalid-attestation'
      ? new CustomProvider({ getToken: async () => ({ token: 'vaultlens-invalid-synthetic-attestation', expireTimeMillis: Date.now() + 60_000 }) })
      : new ReCaptchaEnterpriseProvider(siteKey),
    isTokenAutoRefreshEnabled: false,
  }) : undefined;
  const ai = getAI(app, { backend: new GoogleAIBackend() });
  if (isCloudFeature(fixture)) {
    if (!check || typeof modelName !== 'string') throw new Error('Blocked');
    await bounded(getToken(check), 30_000, controller);
    const execute = prepareCloudFeature(ai, modelName, fixture, controller.signal);
    return () => bounded(execute(), 90_000, controller);
  }
  const constraint = fixture === 'json' ? jsonShape : fixture === 'enum' ? enumShape : undefined;
  const model = getGenerativeModel(ai, {
    mode: InferenceMode[mode],
    ...(cloud && typeof modelName === 'string' ? { inCloudParams: { model: modelName } } : {}),
    ...(constraint ? { onDeviceParams: { promptOptions: { responseConstraint: constraint } } } : {}),
  });
  if (mode !== 'ONLY_IN_CLOUD') {
    try { await bounded(model.initializeDeviceModel(progress), 480_000, controller); }
    catch (error) { if (mode === 'ONLY_ON_DEVICE' || controller.signal.aborted) throw error; }
  }
  assertActive(controller.signal);
  if (check) await bounded(getToken(check), 30_000, controller);
  assertActive(controller.signal);
  return async () => {
    assertActive(controller.signal);
    const started = performance.now();
    const requestOptions = { signal: controller.signal, timeout: 90_000 };
    let firstTokenMs: number | null = null;
    const response = await bounded((async () => {
      if (fixture !== 'stream' && fixture !== 'cancel-stream') return (await model.generateContent(fixture === 'json' ? 'Return JSON with answer equal to 4.'
        : fixture === 'enum' ? 'Is the number 4 even or odd?'
        : fixture === 'png' || fixture === 'jpeg' ? imageFixture(fixture) : fixture === 'private-canary' ? privateCanary : textPrompt, requestOptions)).response;
      assertActive(controller.signal);
      const stream = await model.generateContentStream(fixture === 'cancel-stream' ? 'List integers from 1 to 200, one per line.' : textPrompt, requestOptions);
      for await (const chunk of stream.stream) {
        assertActive(controller.signal);
        if (firstTokenMs === null && chunk.text()) firstTokenMs = performance.now() - started;
      }
      return stream.response;
    })(), 90_000, controller);
    assertActive(controller.signal);
    const observed = response.inferenceSource === InferenceSource.ON_DEVICE ? 'ON_DEVICE' : response.inferenceSource === InferenceSource.IN_CLOUD ? 'IN_CLOUD' : 'UNKNOWN';
    return { status: matchesFixture(fixture, response.text()) && observed !== 'UNKNOWN' ? 'observed' : 'invalid',
      mode, fixture, observed, elapsedMs: Math.round(performance.now() - started), firstTokenMs };
  };
}
