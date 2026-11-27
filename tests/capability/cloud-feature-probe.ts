import { getGenerativeModel, InferenceMode, InferenceSource, Schema, FunctionCallingMode, URLRetrievalStatus } from 'firebase/ai';
import type { AI, Tool } from 'firebase/ai';
import { z } from 'zod';

export type CloudFeature = 'search' | 'url-context' | 'function-call';
export const isCloudFeature = (value: string): value is CloudFeature => ['search','url-context','function-call'].includes(value);

const approvedUrl = 'https://sqlite.org/about.html';
const definitions: Record<CloudFeature, { tools: Tool[]; prompt: string }> = {
  search: { tools: [{ googleSearch: {} }], prompt: 'Use Google Search to find the official SQLite project website.' },
  'url-context': { tools: [{ urlContext: {} }], prompt: 'Read ' + approvedUrl + ' and identify the software described.' },
  'function-call': { tools: [{ functionDeclarations: [{
    name: 'synthetic_echo', description: 'Return the test integer without side effects.',
    parameters: Schema.object({ properties: { value: Schema.integer() } }),
  }] }], prompt: 'Propose a synthetic_echo function call with the integer 4. Do not execute it.' },
};

/** No tool implementation, raw response rendering, storage or execution of model-proposed code. */
export function prepareCloudFeature(ai: AI, modelName: string, feature: CloudFeature, signal: AbortSignal) {
  const definition = definitions[feature];
  const model = getGenerativeModel(ai, {
    mode: InferenceMode.ONLY_IN_CLOUD,
    inCloudParams: { model: modelName, tools: definition.tools,
      ...(feature === 'function-call' ? { toolConfig: { functionCallingConfig: {
        mode: FunctionCallingMode.ANY, allowedFunctionNames: ['synthetic_echo'],
      } } } : {}) },
  });
  return async () => {
    if (signal.aborted) throw new Error('Cancelled');
    const started = performance.now();
    const { response } = await model.generateContent(definition.prompt, { signal, timeout: 90_000 });
    if (signal.aborted) throw new Error('Cancelled');
    const candidate = response.candidates?.[0];
    const grounding = candidate?.groundingMetadata;
    const urls = candidate?.urlContextMetadata?.urlMetadata ?? [];
    const calls = feature === 'function-call' ? response.functionCalls() ?? [] : [];
    const metadata = {
      search: Boolean(grounding?.searchEntryPoint && grounding?.groundingChunks?.length),
      urlContext: urls.some(url => url.retrievedUrl === approvedUrl &&
        url.urlRetrievalStatus === URLRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS),
      functionCall: calls.length === 1 && calls[0]?.name === 'synthetic_echo' &&
        z.object({ value: z.literal(4) }).strict().safeParse(calls[0]?.args).success,
    };
    const matched = feature === 'search' ? metadata.search : feature === 'url-context' ? metadata.urlContext : metadata.functionCall;
    const observed = response.inferenceSource === InferenceSource.IN_CLOUD ? 'IN_CLOUD' : 'UNKNOWN';
    return { status: matched && observed === 'IN_CLOUD' ? 'observed' : 'invalid', fixture: feature,
      observed, elapsedMs: Math.round(performance.now() - started), metadata };
  };
}
