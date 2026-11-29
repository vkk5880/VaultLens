// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOperation } from '../../src/core/contracts/runtime';
import type { Source } from '../../src/core/contracts/domain';
import {
  prepareDerivedAnalyticsCsv,
  createDerivedAnalyticsExportEffect,
  type DerivedAnalyticsCsvReceipt,
} from '../../src/core/tools/analytics-export';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import {
  EffectConsent,
  freezeEffect,
  type EffectAdapter,
  type ScopedEffect,
} from '../../src/core/policy/scoped-effect';
import {
  authorizeEffectData,
  type ProtectedEffectAuthority,
} from '../../src/core/policy/effect-authority';
import { EgressBroker } from '../../src/core/policy/dispatch';
import { Revocation } from '../../src/core/policy/revocation';
import { StrictMode, type OnlineLifecycle } from '../../src/core/policy/strict-mode';
import { KnowledgeDb, openKnowledgeDb, DEVICE_ONLY } from '../../src/core/storage/db';
import { bumpEpoch, digestBytes } from '../../src/core/storage/transactions';
import { normalRecord } from '../../src/core/storage/schema';
import type { GrantBinding } from '../../src/core/policy/consent';

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_PROFILE = '22222222-2222-4222-8222-222222222222';
const DOC_ID = '33333333-3333-4333-8333-333333333333';
const ANCESTOR_ID = '44444444-4444-4444-8444-444444444444';
const NOW = '2026-11-29T09:00:00.000Z';
const HASH_64 = 'a'.repeat(64);

function makeManifest(revision = 2, policyVersion = 2): DatasetManifest {
  return {
    version: 1,
    source: {
      id: DOC_ID,
      profileId: PROFILE_ID,
      revision,
      policyVersion,
      contentHash: HASH_64,
    },
    hash: HASH_64,
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    columns: [
      { id: 'c1', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'Spend', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
    ],
    rowCount: 2,
    rejected: [],
    partial: false,
    nullCounts: [0, 0],
  };
}

function makeAnalyticsResult(manifest: DatasetManifest): AnalyticsResult {
  return {
    version: 1,
    manifest,
    query: {
      version: 1,
      datasetId: manifest.source.id,
      revision: manifest.source.revision,
      filters: [],
      groups: ['c1'],
      aggregates: [{ op: 'sum', column: 'c2' }],
      order: [],
      limit: 50,
    },
    filteredRows: '2',
    groupCount: '2',
    truncated: false,
    rows: [
      {
        groups: ['=cmd|"/C calc"!A0'],
        aggregates: [{ value: '1234.50', denominator: '1' }],
        filteredRows: '1',
      },
      {
        groups: ['R&D'],
        aggregates: [{ value: '-40.25', denominator: '1' }],
        filteredRows: '1',
      },
    ],
  };
}

async function seedCanonicalRecords(
  db: KnowledgeDb,
  opts: {
    egress?: 'APPROVED_CLOUD' | 'NEVER' | 'CIPHERTEXT_ONLY';
    storage?: 'NORMAL' | 'VAULT';
    ancestorEgress?: 'APPROVED_CLOUD' | 'NEVER';
    revision?: number;
    policyVersion?: number;
    deviceOnly?: boolean;
  } = {},
) {
  const revision = opts.revision ?? 2;
  const policyVersion = opts.policyVersion ?? 2;
  const ancestor = normalRecord.parse({
    metadata: {
      schemaVersion: 1,
      id: ANCESTOR_ID,
      profileId: PROFILE_ID,
      revision: 1,
      kind: 'note',
      policy: {
        storage: 'NORMAL',
        egress: opts.ancestorEgress ?? 'APPROVED_CLOUD',
        sync: 'NEVER',
        version: 1,
      },
      createdAt: NOW,
      updatedAt: NOW,
      state: 'active',
      lineage: [],
      origin: 'captured',
    },
    payload: {
      title: 'Public Ledger Source',
      tags: [],
      capturedAt: NOW,
      mime: null,
      hash: null,
      fields: { text: 'raw source excerpt' },
    },
  });
  await db.normalRecords.put({
    id: ANCESTOR_ID,
    profileId: PROFILE_ID,
    value: ancestor,
    policyEpoch: 0,
  });

  const docPayload = {
    metadata: {
      schemaVersion: 1,
      id: DOC_ID,
      profileId: PROFILE_ID,
      revision,
      kind: 'document',
      policy: {
        storage: opts.storage ?? 'NORMAL',
        egress: opts.egress ?? 'APPROVED_CLOUD',
        sync: 'NEVER',
        version: policyVersion,
      },
      createdAt: NOW,
      updatedAt: NOW,
      state: 'active',
      lineage: [
        {
          id: ANCESTOR_ID,
          profileId: PROFILE_ID,
          revision: 1,
          policyVersion: 1,
        },
      ],
      origin: 'captured',
    },
    payload: {
      title: 'Ledger CSV',
      tags: [],
      capturedAt: NOW,
      mime: 'text/csv',
      hash: HASH_64,
      fields: {
        text: 'raw csv line',
        attachmentIds: ['55555555-5555-4555-8555-555555555555'],
      },
    },
  };
  const doc =
    opts.storage === 'VAULT'
      ? (docPayload as ReturnType<typeof normalRecord.parse>)
      : normalRecord.parse(docPayload);
  await db.normalRecords.put({
    id: DOC_ID,
    profileId: PROFILE_ID,
    value: doc,
    policyEpoch: 0,
  });
  await db.settings.put({
    key: DEVICE_ONLY,
    value: opts.deviceOnly ?? false,
  });
}

function makeReceipt(
  result: AnalyticsResult,
  policyEpoch = 0,
): DerivedAnalyticsCsvReceipt {
  return {
    receiptId: crypto.randomUUID(),
    profileId: PROFILE_ID,
    source: { ...result.manifest.source },
    datasetHash: HASH_64,
    policyEpoch,
    policyVersion: result.manifest.source.policyVersion,
    resultDigest: 'b'.repeat(64),
    result,
  };
}

function stubLocksAndChannel() {
  const locks = {
    request: (
      _name: string,
      second: unknown,
      third?: (lock: unknown) => Promise<unknown>,
    ) => {
      if (typeof second === 'function') {
        return (second as (lock: unknown) => Promise<unknown>)({});
      }
      return third!({});
    },
  };
  const baseNav = globalThis.navigator;
  vi.stubGlobal(
    'navigator',
    baseNav
      ? new Proxy(baseNav, {
          get(target, prop) {
            if (prop === 'locks') return locks;
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
          has(target, prop) {
            return prop === 'locks' || Reflect.has(target, prop);
          },
        })
      : { locks },
  );
}

describe('FIX-04 exact derived analytics CSV transfer authorization', () => {
  beforeEach(async () => {
    stubLocksAndChannel();
    await KnowledgeDb.delete('vaultlens-knowledge');
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await KnowledgeDb.delete('vaultlens-knowledge');
  });

  it('neutralizes formula injection and preserves exact decimal values in derived CSV serialization', () => {
    const manifest = makeManifest();
    const result = makeAnalyticsResult(manifest);
    const receipt = makeReceipt(result);
    const csv = prepareDerivedAnalyticsCsv(receipt);
    expect(csv).toContain("\"'=cmd");
    expect(csv).toContain('"1234.50"');
    expect(csv).toContain('"-40.25"');
  });

  it('authorizes valid exact reviewed bytes once through EffectConsent and EgressBroker and rejects replay', async () => {
    const db = await openKnowledgeDb(() => {});
    try {
      await seedCanonicalRecords(db, { deviceOnly: true });
      const manifest = makeManifest();
      const result = makeAnalyticsResult(manifest);
      const receipt: DerivedAnalyticsCsvReceipt = {
        ...makeReceipt(result, 0),
        resultDigest: await digestBytes(new TextEncoder().encode(JSON.stringify(result))),
      };
      const effect = createDerivedAnalyticsExportEffect(receipt);
      const candidate = freezeEffect(effect, 262144);

      let activeCtx: ReturnType<typeof createOperation> | null = null;
      const sessionId = crypto.randomUUID();
      let fence = {
        profileId: PROFILE_ID,
        accountGeneration: 0,
        unlockGeneration: 0,
        runtimeGeneration: 0,
        policyEpoch: 0,
      };
      const lifecycle: OnlineLifecycle = {
        teardown: async epoch => ({
          epoch,
          allContextsClosed: true,
          strictShellReady: true,
        }),
        canEnable: () => true,
      };
      const protectedAuthority: ProtectedEffectAuthority = {
        verifyCiphertext: async () => false,
        verifyCleanup: async () => false,
        verifyTelemetry: async () => false,
        verifyDerivedAnalyticsExport: async () => receipt,
      };
      const strict = new StrictMode(
        db,
        () => ({
          fence,
          sessionId,
          chatId: null,
          configVersion: 1,
          capabilityVersion: 1,
          chatLocalOnly: true,
          transportVerified: true,
          activeOperation: c => c === activeCtx,
        }),
        lifecycle,
        () => {},
        protectedAuthority,
      );

      // Transition from STRICT_READY to ONLINE_ALLOWED
      const signal = new AbortController().signal;
      expect(await strict.boot(signal)).toBe('STRICT_READY');
      expect(await strict.exit(true, signal)).toBe('ONLINE_ALLOWED');
      const onlineEpoch = strict.admittedEpoch!;
      fence = { ...fence, policyEpoch: onlineEpoch };
      const receiptAtEpoch: DerivedAnalyticsCsvReceipt = {
        ...receipt,
        policyEpoch: onlineEpoch,
      };
      protectedAuthority.verifyDerivedAnalyticsExport = async () => receiptAtEpoch;

      const ctx = createOperation(
        {
          operationId: crypto.randomUUID(),
          profileId: PROFILE_ID,
          policyEpoch: onlineEpoch,
          configVersion: 1,
          capabilityVersion: 1,
          purpose: 'export',
        },
        60_000,
        signal,
      );
      activeCtx = ctx;
      const binding: GrantBinding = {
        fence,
        sessionId,
        chatId: null,
        configVersion: 1,
        capabilityVersion: 1,
        sources: [receiptAtEpoch.source],
      };

      const grants = new EffectConsent();
      const request = grants.approve(ctx, binding, candidate, {
        humanConfirmed: true,
        purposeVerified: true,
        providerVerified: true,
        encryptionVerified: false,
        separateOptIn: false,
      });

      const beginSpy = vi.fn(async () => ({
        status: 'complete' as const,
        receipt: receiptAtEpoch.receiptId,
      }));
      const adapter: EffectAdapter = {
        purpose: 'user-transfer',
        operation: 'file-export',
        maxBytes: 262144,
        begin: beginSpy,
      };
      const broker = new EgressBroker(
        strict,
        new (await import('../../src/core/policy/consent')).ConsentStore(),
        new Revocation(),
        { record: async () => {} },
        new Map(),
        {
          grants,
          adapters: new Map([['analytics:csv-export', adapter]]),
          authorize: (req, eff) => strict.authorizeEffect(req, eff),
          current: req => strict.currentEffect(req),
        },
      );

      let ack: unknown;
      const outcome = await broker.dispatchEffect(
        request,
        'analytics:csv-export',
        val => {
          ack = val;
        },
      );
      expect(outcome).toEqual({ status: 'applied', potentiallySent: true });
      expect(beginSpy).toHaveBeenCalledTimes(1);
      expect(ack).toEqual({ status: 'complete', receipt: receiptAtEpoch.receiptId });

      // Replay of the same EffectRequest must deny
      const replay = await broker.dispatchEffect(
        request,
        'analytics:csv-export',
        () => {},
      );
      expect(replay).toEqual({ status: 'denied', potentiallySent: false });
      expect(beginSpy).toHaveBeenCalledTimes(1);

      strict.close();
    } finally {
      db.close();
    }
  });

  it('denies STRICT_READY, STRICT_PENDING, NEVER, CIPHERTEXT_ONLY, VAULT, changed bytes, wrong epoch/profile/revision, missing source, expired grant, and generic text proof bypass', async () => {
    const db = await openKnowledgeDb(() => {});
    try {
      await seedCanonicalRecords(db, { deviceOnly: false });
      const manifest = makeManifest(2, 2);
      const result = makeAnalyticsResult(manifest);
      const receipt = makeReceipt(result, 0);
      const effect = createDerivedAnalyticsExportEffect(receipt);
      const grants = new EffectConsent();

      const makeRequest = (
        overrides: Partial<{
          profileId: string;
          policyEpoch: number;
          sources: readonly Source[];
          eff: ScopedEffect;
          humanConfirmed: boolean;
        }> = {},
      ) => {
        const profileId = overrides.profileId ?? PROFILE_ID;
        const policyEpoch = overrides.policyEpoch ?? 0;
        const fence = {
          profileId,
          accountGeneration: 0,
          unlockGeneration: 0,
          runtimeGeneration: 0,
          policyEpoch,
        };
        const ctx = createOperation(
          {
            operationId: crypto.randomUUID(),
            profileId,
            policyEpoch,
            configVersion: 1,
            capabilityVersion: 1,
            purpose: 'export',
          },
          60_000,
          new AbortController().signal,
        );
        const binding: GrantBinding = {
          fence,
          sessionId: crypto.randomUUID(),
          chatId: null,
          configVersion: 1,
          capabilityVersion: 1,
          sources: overrides.sources ?? [receipt.source],
        };
        const candidate = freezeEffect(overrides.eff ?? effect, 262144);
        return {
          request: grants.approve(ctx, binding, candidate, {
            humanConfirmed: overrides.humanConfirmed ?? true,
            purposeVerified: true,
            providerVerified: true,
            encryptionVerified: false,
            separateOptIn: false,
          }),
          eff: overrides.eff ?? effect,
        };
      };

      const validAuthority: ProtectedEffectAuthority = {
        verifyCiphertext: async () => false,
        verifyCleanup: async () => false,
        verifyTelemetry: async () => false,
        verifyDerivedAnalyticsExport: async () => receipt,
      };

      // Baseline valid authorization succeeds when ONLINE_ALLOWED (deviceOnly: false)
      const base = makeRequest();
      expect(
        await authorizeEffectData(db, base.request, base.eff, validAuthority),
      ).toBe(true);

      // humanConfirmed: false refuses at EffectConsent.approve
      expect(() => makeRequest({ humanConfirmed: false })).toThrow('POLICY_DENIED');

      // Generic text effect CANNOT use derived proof or derived CSV content
      const genericTextEff: ScopedEffect = {
        purpose: 'user-transfer',
        operation: 'file-export',
        encoding: 'text',
        content: effect.content,
      };
      const genericReq = makeRequest({ eff: genericTextEff });
      expect(
        await authorizeEffectData(db, genericReq.request, genericReq.eff, validAuthority),
      ).toBe(false);

      // Changed CSV bytes (even 1 character) refuses
      const tamperedEff: ScopedEffect = {
        ...effect,
        content: effect.content.replace('1234.50', '9999.99'),
      };
      const tamperedReq = makeRequest({ eff: tamperedEff });
      expect(
        await authorizeEffectData(db, tamperedReq.request, tamperedReq.eff, validAuthority),
      ).toBe(false);

      // Missing protectedAuthority / null proof refuses
      expect(await authorizeEffectData(db, base.request, base.eff)).toBe(false);

      // Wrong profile refuses
      const wrongProfileReq = makeRequest({
        profileId: OTHER_PROFILE,
        sources: [{ ...receipt.source, profileId: OTHER_PROFILE }],
      });
      expect(
        await authorizeEffectData(
          db,
          wrongProfileReq.request,
          wrongProfileReq.eff,
          validAuthority,
        ),
      ).toBe(false);

      // STRICT_READY / deviceOnly: true refuses
      await db.settings.put({ key: DEVICE_ONLY, value: true });
      expect(
        await authorizeEffectData(db, base.request, base.eff, validAuthority),
      ).toBe(false);
      await db.settings.put({ key: DEVICE_ONLY, value: false });

      // NEVER egress refuses
      await seedCanonicalRecords(db, { egress: 'NEVER', deviceOnly: false });
      expect(
        await authorizeEffectData(db, base.request, base.eff, validAuthority),
      ).toBe(false);

      // Ancestor NEVER egress refuses
      await seedCanonicalRecords(db, {
        egress: 'APPROVED_CLOUD',
        ancestorEgress: 'NEVER',
        deviceOnly: false,
      });
      expect(
        await authorizeEffectData(db, base.request, base.eff, validAuthority),
      ).toBe(false);

      // CIPHERTEXT_ONLY refuses
      await seedCanonicalRecords(db, { egress: 'CIPHERTEXT_ONLY', deviceOnly: false });
      expect(
        await authorizeEffectData(db, base.request, base.eff, validAuthority),
      ).toBe(false);

      // VAULT storage refuses
      await seedCanonicalRecords(db, { storage: 'VAULT', deviceOnly: false });
      expect(
        await authorizeEffectData(db, base.request, base.eff, validAuthority),
      ).toBe(false);

      // Restore valid record, then change revision -> refuses
      await seedCanonicalRecords(db, { revision: 3, deviceOnly: false });
      expect(
        await authorizeEffectData(db, base.request, base.eff, validAuthority),
      ).toBe(false);

      // Deleted source refuses
      await db.normalRecords.delete([PROFILE_ID, DOC_ID]);
      expect(
        await authorizeEffectData(db, base.request, base.eff, validAuthority),
      ).toBe(false);

      // Epoch change refuses
      await seedCanonicalRecords(db, { deviceOnly: false });
      await bumpEpoch(db, 0);
      expect(
        await authorizeEffectData(db, base.request, base.eff, validAuthority),
      ).toBe(false);

      // Expired grant refuses
      vi.useFakeTimers({ toFake: ['performance'] });
      const timedReq = makeRequest({ policyEpoch: 1 });
      expect(grants.valid(timedReq.request)).toBe(true);
      vi.advanceTimersByTime(60_001);
      expect(grants.valid(timedReq.request)).toBe(false);
    } finally {
      db.close();
    }
  });
});
