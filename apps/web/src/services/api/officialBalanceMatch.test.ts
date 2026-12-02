import { afterEach, expect, it, vi } from 'vitest';
import type { BalanceBinding } from './officialBalance';
import { matchOfficialBalance } from './officialBalanceMatch';

afterEach(() => vi.unstubAllGlobals());

const binding = {
  scope: {},
  targets: [{ resource_id: '44444444-4444-4444-8444-444444444444' }],
} as unknown as BalanceBinding;
const endpoint = 'https://api-top.com/api/usage/token/';
const newAPIEvidence = {
  source: 'probe',
  host: 'api-top.com',
  adapter: 'newapi-token-usage-v1',
  url: endpoint,
  status: 200,
  matchedFields: [
    'code',
    'data.object',
    'data.unlimited_quota',
    'data.total_used',
    'SECRET-CANARY',
  ],
  nativeQuotaState: 'unlimited',
};

function respond(payload: unknown) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(payload)));
  vi.stubGlobal('fetch', fetcher);
}

const matched = (evidence: unknown = newAPIEvidence, extra: object = {}) => ({
  status: 'matched',
  confidence: 100,
  adapter: 'newapi-token-usage-v1',
  endpoint,
  evidence,
  applied: false,
  ...extra,
});
const read = () =>
  matchOfficialBalance(
    'http://manager.invalid/',
    'panel-key',
    binding,
    new AbortController().signal
  );

it('accepts the native read-only NewAPI token contract and drops non-contract fields', async () => {
  respond(matched());
  await expect(read()).resolves.toEqual({
    status: 'matched',
    confidence: 100,
    applied: false,
    applyReason: undefined,
    evidence: {
      source: 'probe',
      adapter: 'newapi-token-usage-v1',
      host: 'api-top.com',
      url: endpoint,
      status: 200,
      fields: ['code', 'data.object', 'data.unlimited_quota'],
      nativeQuotaState: 'unlimited',
      reason: undefined,
    },
  });
});

it('keeps a finite native quota state without inventing money', async () => {
  respond(
    matched({
      ...newAPIEvidence,
      matchedFields: ['code', 'data.object', 'data.unlimited_quota', 'data.total_available'],
      nativeQuotaState: 'finite',
    })
  );
  const result = await read();
  expect(result).toMatchObject({
    evidence: {
      nativeQuotaState: 'finite',
      fields: ['code', 'data.object', 'data.unlimited_quota', 'data.total_available'],
    },
  });
  expect(JSON.stringify(result)).not.toMatch(/amountDecimal|currency/);
});

it.each([
  ['missing native state', { ...newAPIEvidence, nativeQuotaState: undefined }],
  ['unknown native state', { ...newAPIEvidence, nativeQuotaState: 'exhausted' }],
  [
    'foreign adapter state',
    { ...newAPIEvidence, adapter: 'deepseek', url: 'https://api.deepseek.com/user/balance' },
  ],
  ['ungated path', { ...newAPIEvidence, url: 'https://api-top.com/user/balance' }],
  ['unknown adapter', { ...newAPIEvidence, adapter: 'newapi-session-v1' }],
])('rejects %s', async (_name, evidence) => {
  const adapter = (evidence as { adapter: string }).adapter;
  respond(
    matched(evidence, {
      adapter,
      endpoint: (evidence as { url: string }).url,
    })
  );
  await expect(read()).rejects.toThrow('invalid_balance_match');
});

it('accepts the legacy enrollment answer with its own fixed entry', async () => {
  respond({
    status: 'needs_web_enrollment',
    adapter: 'layso_billing_web_v1',
    endpoint: 'https://layso.ai/dashboard/models',
    confidence: 100,
    reason: 'browser_session_required',
    candidates: [],
    enrollmentEntry: '/usage-service/official-balance/web-enrollment',
  });
  await expect(read()).resolves.toEqual({
    status: 'needs_web_enrollment',
    adapter: 'layso_billing_web_v1',
    enrollmentEntry: '/usage-service/official-balance/web-enrollment',
  });
});

it.each([
  [
    'foreign entry',
    { adapter: 'layso_billing_web_v1', enrollmentEntry: '/usage-service/official-balance' },
  ],
  [
    'probe adapter',
    { adapter: 'newapi-token-usage-v1', enrollmentEntry: '/usage-service/official-balance' },
  ],
  ['missing entry', { adapter: 'newapi-browser-session-v1' }],
])('rejects an enrollment answer with %s', async (_name, payload) => {
  respond({ status: 'needs_web_enrollment', ...payload });
  await expect(read()).rejects.toThrow('invalid_balance_match');
});

it('filters unmatched newapi candidates through the same allowlist', async () => {
  respond({
    status: 'unmatched',
    reason: 'tied_candidates',
    candidates: [
      { adapter: 'newapi-token-usage-v1', evidence: newAPIEvidence },
      {
        adapter: 'newapi-token-usage-v1',
        evidence: { ...newAPIEvidence, nativeQuotaState: 'unknown' },
      },
      { adapter: 'other', evidence: { ...newAPIEvidence, adapter: 'other' } },
    ],
  });
  await expect(read()).resolves.toEqual({
    status: 'unmatched',
    reason: 'tied_candidates',
    candidates: [
      {
        source: 'probe',
        adapter: 'newapi-token-usage-v1',
        host: 'api-top.com',
        url: endpoint,
        status: 200,
        fields: ['code', 'data.object', 'data.unlimited_quota'],
        nativeQuotaState: 'unlimited',
        reason: undefined,
      },
    ],
  });
});
