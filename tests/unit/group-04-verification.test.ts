import { describe, it, expect, vi } from 'vitest';
import { InferenceSource } from 'firebase/ai';
import type { AI } from 'firebase/ai';
import { decideRoute } from '../../src/core/ai/route-policy';
import { DEFAULT_CONFIG, effectiveConfig, parseConfig } from '../../src/core/policy/config-snapshot';
import { responseSource, normalizeResponse } from '../../src/core/ai/adapters/hybrid';
import { publicQuestion, RedactionReviewSession } from '../../src/core/ai/redaction';
import { researchBridge } from '../../src/core/ai/research-bridge';
import { BoundedAgent } from '../../src/core/ai/agent';
import { InferenceBudget } from '../../src/core/ai/budget';
import { ToolRegistry, normalizeTool } from '../../src/core/tools/registry';
import { calculate, queryRecords } from '../../src/core/tools/query-builder';
import { analyticsAgentDelegate } from '../../src/core/tools/analytics-agent-adapter';
import { createOperation } from '../../src/core/contracts/runtime';
import { freezePayload } from '../../src/core/policy/payload';
import type { Payload } from '../../src/core/policy/payload';
import type { EgressBroker } from '../../src/core/policy/dispatch';
import type { AdmissionRequest } from '../../src/core/policy/egress';
import type { KnowledgeRepository } from '../../src/core/knowledge/repository';
import type { NormalRecord } from '../../src/core/storage/schema';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { AnalyticsClient } from '../../src/core/knowledge/analytics-client';
import type { ServiceRegistry } from '../../src/firebase/service-registry';

vi.mock('firebase/ai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('firebase/ai')>();
  return {
    ...actual,
    getGenerativeModel: vi.fn(),
  };
});

import { getGenerativeModel } from 'firebase/ai';
import { cloudTextAdapter } from '../../src/core/ai/adapters/cloud';
import { DeviceAdapter } from '../../src/core/ai/adapters/device';

const PROJECT = 'vaultlens-test';
const MODEL = DEFAULT_CONFIG.cloud_model; // 'gemini-3.5-flash-lite'
const PROFILE = '11111111-1111-4111-8111-111111111111';
const DOC_CSV = '22222222-2222-4222-8222-222222222222';
const DOC_XLSX = '33333333-3333-4333-8333-333333333333';
const NOTE_ID = '44444444-4444-4444-8444-444444444444';

function makeSnapshot(overrides: Partial<typeof DEFAULT_CONFIG> = {}) {
  const parsed = parseConfig(
    { schema: 1, version: 1, config: { ...DEFAULT_CONFIG, ...overrides } },
    PROJECT,
    1_000_000,
    1_001_000,
  );
  expect(parsed).not.toBeNull();
  return parsed!;
}

function makeConfig(overrides: Partial<typeof DEFAULT_CONFIG> = {}, online = true) {
  return effectiveConfig(
    makeSnapshot(overrides),
    PROJECT,
    1_001_000,
    { models: [MODEL], cloud: online, search: true, urlContext: true, live: false, sync: false },
    false,
    false,
  );
}

function makeCtx(purpose: 'infer' | 'retrieve' | 'mutate' = 'infer') {
  return createOperation(
    {
      operationId: crypto.randomUUID(),
      profileId: PROFILE,
      policyEpoch: 1,
      configVersion: 1,
      capabilityVersion: 1,
      purpose,
    },
    120_000,
    new AbortController().signal,
  );
}

function makeNoteRecord(id: string, title: string, text: string, kind: NormalRecord['metadata']['kind'] = 'note', mime: string | null = null): NormalRecord {
  const now = '2026-01-01T00:00:00.000Z';
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: PROFILE,
      revision: 1,
      kind,
      policy: { storage: 'NORMAL', egress: 'NEVER', sync: 'NEVER', version: 1 },
      createdAt: now,
      updatedAt: now,
      state: 'active',
      lineage: [],
      origin: 'captured',
    },
    payload: {
      title,
      tags: ['finance'],
      capturedAt: now,
      fields: { text },
      mime,
      hash: null,
    },
  };
}

describe('Group 04 — Hybrid Inference Routing Matrix', () => {
  it('parses DEFAULT_CONFIG cloud_model with dot version and routes all five composer modes accurately', () => {
    const cfg = makeConfig();
    expect(cfg.cloud).toBe(true);
    expect(cfg.config.cloud_model).toBe('gemini-4-hydrogen');
    expect(cfg.config.cloud_models).toEqual([
      'gemini-4-hydrogen',
      'gemini-4-carbon',
      'gemini-4-neon',
      'gemini-3.8-flash',
    ]);

    const allReady = () => true;
    const onlyCloudReady = (f: string) => f === 'cloudText' || f === 'search' || f === 'urlContext';

    // Strict, chatLocalOnly, and emergency_local_only always force ONLY_ON_DEVICE
    for (const mode of ['auto', 'prefer-device', 'sanitize-cloud', 'prefer-cloud', 'cloud-only'] as const) {
      expect(
        decideRoute({ mode, kind: 'text', strict: true, chatLocalOnly: false, publicEligible: true, exactApproval: true, fallbackVerified: true, config: cfg, ready: allReady }),
      ).toMatchObject({ effective: 'ONLY_ON_DEVICE', next: 'generate' });

      expect(
        decideRoute({ mode, kind: 'text', strict: false, chatLocalOnly: true, publicEligible: true, exactApproval: true, fallbackVerified: true, config: cfg, ready: allReady }),
      ).toMatchObject({ effective: 'ONLY_ON_DEVICE', next: 'generate' });

      expect(
        decideRoute({ mode, kind: 'text', strict: false, chatLocalOnly: false, publicEligible: true, exactApproval: true, fallbackVerified: true, config: makeConfig({ emergency_local_only: true }), ready: allReady }),
      ).toMatchObject({ effective: 'ONLY_ON_DEVICE', next: 'generate' });
    }

    // sanitize-cloud always requires independent public rewrite review
    expect(
      decideRoute({ mode: 'sanitize-cloud', kind: 'text', strict: false, chatLocalOnly: false, publicEligible: false, exactApproval: false, fallbackVerified: true, config: cfg, ready: allReady }),
    ).toMatchObject({ effective: null, next: 'rewrite', approvalRequired: true });

    // Private input never goes to cloud
    expect(
      decideRoute({ mode: 'cloud-only', kind: 'text', strict: false, chatLocalOnly: false, publicEligible: false, exactApproval: true, fallbackVerified: true, config: cfg, ready: allReady }),
    ).toMatchObject({ effective: null, next: 'blocked', reason: 'private-input' });

    // Approved public text routes to PREFER_ON_DEVICE / PREFER_IN_CLOUD only when fallbackVerified
    expect(
      decideRoute({ mode: 'prefer-device', kind: 'text', strict: false, chatLocalOnly: false, publicEligible: true, exactApproval: true, fallbackVerified: true, config: cfg, ready: allReady }),
    ).toMatchObject({ effective: 'PREFER_ON_DEVICE', next: 'generate', approvalRequired: true });

    expect(
      decideRoute({ mode: 'prefer-cloud', kind: 'text', strict: false, chatLocalOnly: false, publicEligible: true, exactApproval: true, fallbackVerified: true, config: cfg, ready: allReady }),
    ).toMatchObject({ effective: 'PREFER_IN_CLOUD', next: 'generate', approvalRequired: true });

    // Without fallbackVerified, prefer-device stays strictly local; prefer-cloud requires ONLY_IN_CLOUD review/dispatch
    expect(
      decideRoute({ mode: 'prefer-device', kind: 'text', strict: false, chatLocalOnly: false, publicEligible: true, exactApproval: true, fallbackVerified: false, config: cfg, ready: allReady }),
    ).toMatchObject({ effective: 'ONLY_ON_DEVICE', next: 'generate' });

    expect(
      decideRoute({ mode: 'prefer-cloud', kind: 'text', strict: false, chatLocalOnly: false, publicEligible: true, exactApproval: true, fallbackVerified: false, config: cfg, ready: allReady }),
    ).toMatchObject({ effective: 'ONLY_IN_CLOUD', next: 'generate', approvalRequired: true });

    // auto suggests cloud review when local is unavailable, never auto-sends
    expect(
      decideRoute({ mode: 'auto', kind: 'text', strict: false, chatLocalOnly: false, publicEligible: true, exactApproval: true, fallbackVerified: true, config: cfg, ready: onlyCloudReady }),
    ).toMatchObject({ effective: null, next: 'review', reason: 'cloud-suggestion', approvalRequired: true });

    // current-info and url require cloud + respective config flag (never dual)
    expect(
      decideRoute({ mode: 'cloud-only', kind: 'current-info', strict: false, chatLocalOnly: false, publicEligible: true, exactApproval: true, fallbackVerified: true, config: cfg, ready: allReady }),
    ).toMatchObject({ effective: 'ONLY_IN_CLOUD', next: 'generate' });
    expect(
      decideRoute({ mode: 'cloud-only', kind: 'url', strict: false, chatLocalOnly: false, publicEligible: true, exactApproval: true, fallbackVerified: true, config: makeConfig({ url_context_enabled: false }), ready: allReady }),
    ).toMatchObject({ effective: null, next: 'blocked', reason: 'cloud-unavailable' });
  });

  it('enforces observed inferenceSource matching and validates cloudTextAdapter & DeviceAdapter boundaries', async () => {
    expect(() => responseSource({ inferenceSource: InferenceSource.ON_DEVICE }, 'ONLY_IN_CLOUD')).toThrow('POLICY_DENIED');
    expect(() => responseSource({ inferenceSource: InferenceSource.IN_CLOUD }, 'ONLY_ON_DEVICE')).toThrow('POLICY_DENIED');
    expect(responseSource({ inferenceSource: InferenceSource.ON_DEVICE }, 'PREFER_ON_DEVICE')).toBe('ON_DEVICE');
    expect(responseSource({ inferenceSource: InferenceSource.IN_CLOUD }, 'PREFER_IN_CLOUD')).toBe('IN_CLOUD');
    expect(() =>
      normalizeResponse(
        { inferenceSource: undefined, candidates: [], promptFeedback: undefined, text: () => 'x' } as never,
        'PREFER_ON_DEVICE',
        0,
      ),
    ).toThrow('MODEL_UNAVAILABLE');

    // cloudTextAdapter rejects preference mode without fallbackVerified
    const registry = { signal: new AbortController().signal, add: vi.fn() } as unknown as ServiceRegistry;
    expect(() =>
      cloudTextAdapter({} as AI, registry, {
        destination: 'https://generativelanguage.googleapis.com',
        backend: 'google-ai',
        project: PROJECT,
        model: MODEL,
        mode: 'PREFER_ON_DEVICE',
        maxBytes: 16384,
        temperature: 0.2,
        maxOutputTokens: 256,
        verified: () => true,
        fallbackVerified: () => false,
      }),
    ).toThrow('POLICY_DENIED');

    // cloudTextAdapter ONLY_IN_CLOUD dispatches verified IN_CLOUD response and rejects mismatched ON_DEVICE
    const generateContent = vi.fn().mockResolvedValue({
      response: {
        inferenceSource: InferenceSource.IN_CLOUD,
        candidates: [{ finishReason: 'STOP' }],
        promptFeedback: undefined,
        text: () => 'Cloud public answer',
      },
    });
    vi.mocked(getGenerativeModel).mockReturnValue({ generateContent, initializeDeviceModel: vi.fn() } as never);
    const adapter = cloudTextAdapter({} as AI, registry, {
      destination: 'https://generativelanguage.googleapis.com',
      backend: 'google-ai',
      project: PROJECT,
      model: MODEL,
      mode: 'ONLY_IN_CLOUD',
      maxBytes: 16384,
      temperature: 0.2,
      maxOutputTokens: 256,
      verified: () => true,
      fallbackVerified: () => false,
    });
    const payload: Payload = {
      purpose: 'inference',
      destination: 'https://generativelanguage.googleapis.com',
      backend: 'google-ai',
      project: PROJECT,
      model: MODEL,
      system: '',
      query: 'Explain compound interest',
      history: [],
      snippets: [],
      attachments: [],
      tools: [],
      toolResults: [],
      urls: [],
      headers: {},
      config: { mode: 'ONLY_IN_CLOUD', grounding: 'none', temperature: 0.2, maxOutputTokens: 256 },
    };
    const out = await adapter.begin(payload, new AbortController().signal);
    expect(out).toMatchObject({ text: 'Cloud public answer', observed: 'IN_CLOUD', finish: 'STOP', blocked: false });

    // DeviceAdapter rejects spoofed PNG bytes on inlineData
    vi.mocked(getGenerativeModel).mockReturnValue({
      initializeDeviceModel: vi.fn().mockResolvedValue(undefined),
      generateContent: vi.fn(),
    } as never);
    Object.defineProperty(navigator, 'userActivation', { value: { isActive: true }, configurable: true });
    const device = new DeviceAdapter({} as AI, {
      current: async () => true,
      verified: () => true,
      prepareAllowed: () => true,
    });
    await device.prepare(new AbortController().signal, () => {});
    await expect(
      device.run(makeCtx(), { text: 'Describe image', image: { mimeType: 'image/png', data: btoa('not-a-png') } }),
    ).rejects.toThrow('INVALID_INPUT');
  });
});

describe('Group 04 — Redaction, Rehydration & Research Bridge', () => {
  it('blocks secrets, tokens, emails, phones, query URLs, and NFKC omission leaks', async () => {
    expect(publicQuestion('What is standard VAT in Germany?', ['Acme Corp'])).toBe(true);
    expect(publicQuestion('api_key = sk_live_12345', [])).toBe(false);
    expect(publicQuestion('token: abcdef123456', [])).toBe(false);
    expect(publicQuestion('bearer xyz123', [])).toBe(false);
    expect(publicQuestion('Contact alice@example.com', [])).toBe(false);
    expect(publicQuestion('Call +1 (415) 555-0199', [])).toBe(false);
    expect(publicQuestion('Check https://example.com/a?secret=1', [])).toBe(false);
    expect(publicQuestion('Question about ａｃｍｅ corp', ['Acme Corp'])).toBe(false);

    const ctx = makeCtx();
    const invalidated = vi.fn();
    const session = new RedactionReviewSession(ctx, async () => true, invalidated);
    const preview = await session.rewrite(
      { text: 'My Acme Corp contract renews May 1', secret: false, omissions: ['Acme Corp'] },
      async () => ({
        text: JSON.stringify({ question: 'What are standard SaaS renewal notice periods?', independent: true, uncertain: false }),
        observed: 'ON_DEVICE',
        finish: 'STOP',
        blocked: false,
        elapsedMs: 10,
      }),
    );
    expect(preview?.question).toBe('What are standard SaaS renewal notice periods?');

    // Editing invalidates existing grant and preserves omission filter
    invalidated.mockClear();
    const edited = await session.edit('How do standard B2B renewal clauses work?');
    expect(invalidated).toHaveBeenCalledTimes(1);
    expect(edited?.question).toBe('How do standard B2B renewal clauses work?');
    await expect(session.edit('How does Acme Corp handle renewals?')).rejects.toThrow('INVALID_INPUT');
    await expect(session.rewrite({ text: 'Private', secret: true, omissions: [] }, vi.fn())).rejects.toThrow('POLICY_DENIED');
  });

  it('completes 3-pass researchBridge and falls back to public-intermediate when local synthesis fails', async () => {
    const ctx = makeCtx();
    const publicText = 'What are standard B2B software renewal notice windows?';
    const payload: Payload = {
      purpose: 'inference',
      destination: 'https://generativelanguage.googleapis.com/',
      backend: 'google-ai',
      project: PROJECT,
      model: MODEL,
      system: '',
      query: publicText,
      history: [],
      snippets: [],
      attachments: [],
      tools: [],
      toolResults: [],
      urls: [],
      headers: {},
      config: { mode: 'ONLY_IN_CLOUD', grounding: 'none', temperature: 0.2, maxOutputTokens: 512 },
    };
    const request = {
      context: ctx,
      binding: { sessionId: 's1', chatId: 'c1', sources: [], fence: { profileId: PROFILE, policyEpoch: 1, accountGeneration: 0, unlockGeneration: 0, runtimeGeneration: 0 } },
      candidate: freezePayload(payload, 16384),
    } as unknown as AdmissionRequest;
    const broker = {
      dispatch: vi.fn(async (_req, _id, commit: (v: unknown) => void) => {
        commit({ text: 'Typically 30 to 60 days prior to term end.', observed: 'IN_CLOUD', finish: 'STOP', blocked: false, elapsedMs: 42 });
        return { status: 'applied' };
      }),
    } as unknown as EgressBroker;
    const clear = vi.fn();

    const complete = await researchBridge({
      context: ctx,
      budget: new InferenceBudget(ctx),
      original: 'My Acme Corp contract ends May 1; when should I send notice?',
      publicQuestion: publicText,
      request,
      adapterId: 'cloud-1',
      broker,
      current: async () => true,
      local: async () => ({ text: 'For your May 1 deadline, 30-60 days means March 2 to April 1.', observed: 'ON_DEVICE', finish: 'STOP', blocked: false, elapsedMs: 15 }),
      clear,
    });
    expect(complete).toEqual({ status: 'complete', text: 'For your May 1 deadline, 30-60 days means March 2 to April 1.', live: false });
    expect(clear).toHaveBeenCalledTimes(1);

    const fallback = await researchBridge({
      context: ctx,
      budget: new InferenceBudget(ctx),
      original: 'Private deadline question',
      publicQuestion: publicText,
      request,
      adapterId: 'cloud-1',
      broker,
      current: async () => true,
      local: async () => { throw new Error('MODEL_UNAVAILABLE'); },
      clear,
    });
    expect(fallback).toEqual({ status: 'public-intermediate', text: 'Typically 30 to 60 days prior to term end.', live: false });
  });
});

describe('Group 04 — Bounded Tools, Agent & Analytics Delegate', () => {
  it('enforces exact decimal math, currency-scoped queryRecords, alias normalization, and XLSX aggregate_dataset in BoundedAgent', async () => {
    expect(normalizeTool('save_memory')).toBe('propose_save');
    expect(normalizeTool('update_memory')).toBe('propose_update');
    expect(normalizeTool('delete_memory')).toBe('propose_delete');
    expect(normalizeTool('eval_sql')).toBeNull();

    expect(calculate({ left: 0.1, right: 0.2, operator: 'add' })).toEqual({ decimal: '0.3', rounded: false });
    expect(calculate({ left: 1, right: 3, operator: 'divide' })).toEqual({ decimal: '0.333333333333', rounded: true });
    expect(() => calculate({ left: 1, right: 0, operator: 'divide' })).toThrow('INVALID_INPUT');

    const receiptA = {
      ...makeNoteRecord(NOTE_ID, 'Coffee', 'Coffee receipt', 'receipt'),
      payload: {
        title: 'Coffee',
        tags: ['food'],
        capturedAt: '2026-01-01T00:00:00.000Z',
        fields: { text: 'Coffee receipt', total: { minor: 450, currency: 'USD' } },
        mime: null,
        hash: null,
      },
    };
    expect(() =>
      queryRecords([receiptA], { kind: 'receipt', filters: [{ field: 'amount', op: 'gt', value: 100 }], sort: { field: 'amount', direction: 'desc' }, limit: 10 }),
    ).toThrow('INVALID_INPUT');
    expect(
      queryRecords([receiptA], {
        kind: 'receipt',
        filters: [
          { field: 'currency', op: 'eq', value: 'USD' },
          { field: 'amount', op: 'gt', value: 100 },
        ],
        sort: { field: 'amount', direction: 'desc' },
        limit: 10,
      }),
    ).toHaveLength(1);

    // End-to-end BoundedAgent with ToolRegistry + XLSX workbook dataset via analyticsAgentDelegate
    const ctx = makeCtx('infer');
    const xlsxMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    const xlsxDoc = makeNoteRecord(DOC_XLSX, 'Q1 Ledger', 'Workbook summary text', 'document', xlsxMime);
    const csvDoc = makeNoteRecord(DOC_CSV, 'Expenses', 'CSV summary text', 'document', 'text/csv');
    const docs = new Map<string, NormalRecord>([
      [DOC_XLSX, xlsxDoc],
      [DOC_CSV, csvDoc],
    ]);
    const repo = {
      read: vi.fn(async (_c: unknown, id: string) => docs.get(id) ?? null),
      scanLocal: vi.fn(async () => ({ records: [...docs.values()], partial: false })),
      assertEpoch: vi.fn(async () => {}),
    } as unknown as KnowledgeRepository;

    const xlsxManifest: DatasetManifest = {
      version: 1,
      source: { id: DOC_XLSX, profileId: PROFILE, revision: 1, policyVersion: 1 },
      hash: 'a'.repeat(64),
      locale: 'canonical',
      timezone: 'UTC',
      encoding: 'utf-8',
      delimiter: ',',
      worksheet: { name: 'Ledger', dateSystem: '1900', cachedFormulas: true },
      columns: [
        { id: 'c1', label: 'Category', type: 'string', scale: 0, unit: null, currency: null },
        { id: 'c2', label: 'Amount', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
      ],
      rowCount: 2,
      rejected: [],
      partial: false,
      nullCounts: [0, 0],
    };
    const fakeClient = {
      query: vi.fn(async (_c: unknown, manifest: DatasetManifest, query: unknown) => ({
        version: 1,
        manifest,
        query,
        filteredRows: '2',
        groupCount: '1',
        truncated: false,
        rows: [{ groups: ['Ops'], aggregates: [{ value: '25.50', denominator: '2' }], filteredRows: '2' }],
      })),
    } as unknown as AnalyticsClient;

    const delegate = analyticsAgentDelegate({
      verified: () => true,
      current: async () => true,
      resolve: async (_c, src) => (src.id === DOC_XLSX ? { client: fakeClient, manifest: xlsxManifest, columns: ['c1', 'c2'] } : null),
    });

    const proposed: string[] = [];
    const registry = new ToolRegistry(
      ctx,
      repo,
      {
        current: async () => true,
        modelReadVerified: () => true,
        propose: async (_c, name) => { proposed.push(name); },
      },
      delegate,
    );

    let mintedHandle = '';
    let step = 0;
    const agent = new BoundedAgent({
      context: ctx,
      budget: new InferenceBudget(ctx),
      tools: registry,
      current: async () => true,
      local: async (_c, prompt) => {
        step++;
        if (step === 1) {
          // Malformed JSON -> triggers single bounded repair
          return { text: '{broken', observed: 'ON_DEVICE', finish: 'STOP', blocked: false, elapsedMs: 5 };
        }
        if (step === 2) {
          // Repaired call: query_records for documents
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'query_records',
              argsJson: JSON.stringify({ kind: 'document', filters: [], sort: { field: 'title', direction: 'asc' }, limit: 10 }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        if (step === 3) {
          const parsed = JSON.parse(prompt) as { evidence: Array<{ status: string; value: { rows: Array<{ handle: string; title: string }> } }> };
          mintedHandle = parsed.evidence[0]!.value.rows.find(r => r.title === 'Q1 Ledger')!.handle;
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'aggregate_dataset',
              argsJson: JSON.stringify({ handle: mintedHandle, column: 'c2', operation: 'sum', groupBy: 'c1', filters: [] }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        if (step === 4) {
          // Alias save_memory -> normalized to propose_save
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'save_memory',
              argsJson: JSON.stringify({ title: 'Ops Spend', text: 'Ops total is 25.50 USD.' }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        return {
          text: JSON.stringify({ action: 'finish', answer: 'Ops total is 25.50 USD.', citations: [mintedHandle] }),
          observed: 'ON_DEVICE',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 5,
        };
      },
    });

    const result = await agent.run('What is total Ops spend in Q1 Ledger?');
    expect(result.status).toBe('complete');
    if (result.status === 'complete') {
      expect(result.text).toBe('Ops total is 25.50 USD.');
      expect(result.citations).toHaveLength(1);
      expect(result.citations[0]!.id).toBe(DOC_XLSX);
      expect(result.inference).toBe(false);
    }
    expect(proposed).toEqual(['propose_save']);
    expect(fakeClient.query).toHaveBeenCalledTimes(1);
  });
});
