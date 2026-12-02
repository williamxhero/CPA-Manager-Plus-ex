import { officialBalanceRequest, type BalanceBinding } from './officialBalance';

const paths = {
  deepseek: '/user/balance',
  deepinfra: '/payment/checklist',
  'openai-compat-usage-v1': '/v1/usage',
  'newapi-token-usage-v1': '/api/usage/token/',
} as const;
type MatchAdapter = keyof typeof paths;
const isMatchAdapter = (value: unknown): value is MatchAdapter =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(paths, value);

const matchedFields = new Set([
  'is_available',
  'balance_infos[].currency',
  'balance_infos[].total_balance',
  'balance_infos[].granted_balance',
  'balance_infos[].topped_up_balance',
  'stripe_balance',
  'recent',
  'balance',
  'data.balance',
  'code',
  'data.object',
  'data.unlimited_quota',
  'data.total_available',
]);
const nativeQuotaStates = new Set(['finite', 'unlimited']);
const reasons = new Set([
  'match_busy',
  'access_unavailable',
  'invalid_base_url',
  'credential_unavailable',
  'no_usable_candidate',
  'probe_budget_exhausted',
  'low_confidence',
  'tied_candidates',
  'unsupported_adapter',
  'invalid_endpoint',
  'upstream_unavailable',
  'upstream_status',
  'unreadable_response',
  'contract_mismatch',
  'non_json_content_type',
]);
const safeReason = (value: unknown) =>
  typeof value === 'string' && reasons.has(value) ? value : undefined;

export interface BalanceMatchEvidence {
  source: 'probe' | 'fingerprint';
  adapter: MatchAdapter;
  host: string;
  url: string;
  status: number;
  fields: string[];
  // Native NewAPI quota state; never a converted money amount.
  nativeQuotaState?: 'finite' | 'unlimited';
  reason?: string;
}
// Legacy paid-access enrollment entries the Manager may answer with when a bound
// key cannot prove a recharge balance. The entry path is fixed per protocol.
const enrollmentEntries = {
  layso_billing_web_v1: '/usage-service/official-balance/web-enrollment',
  'newapi-browser-session-v1': '/usage-service/official-balance',
} as const;
export type EnrollmentAdapter = keyof typeof enrollmentEntries;
const isEnrollmentAdapter = (value: unknown): value is EnrollmentAdapter =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(enrollmentEntries, value);
export type BalanceMatch =
  | { status: 'unmatched'; reason?: string; candidates: BalanceMatchEvidence[] }
  | {
      status: 'matched';
      confidence: number;
      evidence: BalanceMatchEvidence;
      applied: boolean;
      applyReason?: 'manual_configuration' | 'credential_unavailable';
    }
  | { status: 'needs_web_enrollment'; adapter: EnrollmentAdapter; enrollmentEntry: string };

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

function readEvidence(value: unknown): BalanceMatchEvidence | undefined {
  const {
    source,
    adapter,
    url,
    status,
    matchedFields: fields,
    nativeQuotaState,
    reason,
  } = record(value);
  if (
    (source !== 'probe' && source !== 'fingerprint') ||
    !isMatchAdapter(adapter) ||
    typeof url !== 'string' ||
    typeof status !== 'number' ||
    !Number.isInteger(status) ||
    (status !== 0 && (status < 100 || status > 599)) ||
    (nativeQuotaState !== undefined &&
      (typeof nativeQuotaState !== 'string' || !nativeQuotaStates.has(nativeQuotaState)))
  )
    return;
  // The native quota state belongs to the read-only NewAPI token contract only.
  if (adapter === 'newapi-token-usage-v1' ? nativeQuotaState === undefined : nativeQuotaState)
    return;
  try {
    // Manager supplies a credential-free origin and a fixed adapter path.
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || url !== parsed.origin + paths[adapter]) return;
    return {
      source,
      adapter,
      url,
      host: parsed.hostname,
      status,
      fields: Array.isArray(fields)
        ? fields.filter(
            (field): field is string => typeof field === 'string' && matchedFields.has(field)
          )
        : [],
      ...(nativeQuotaState ? { nativeQuotaState: nativeQuotaState as 'finite' | 'unlimited' } : {}),
      reason: safeReason(reason),
    };
  } catch {
    return undefined;
  }
}

export async function matchOfficialBalance(
  base: string,
  managementKey: string,
  binding: BalanceBinding,
  signal: AbortSignal,
  apply = false
): Promise<BalanceMatch> {
  // The matcher resolves credentials and the upstream URL server-side. No raw
  // provider config, credential, or endpoint is sent by this client.
  const result = record(
    await officialBalanceRequest<unknown>(
      base,
      managementKey,
      'POST',
      '/match',
      {
        binding: { scope: binding.scope, targets: binding.targets },
        ...(apply ? { apply: true } : {}),
      },
      signal
    )
  );
  // Project only the public evidence contract; never retain extra response fields.
  if (result.status === 'needs_web_enrollment') {
    // The legacy enrollment answer names a protocol plus its own fixed entry.
    const adapter = result.adapter;
    const entry = result.enrollmentEntry;
    if (
      !isEnrollmentAdapter(adapter) ||
      typeof entry !== 'string' ||
      entry !== enrollmentEntries[adapter]
    )
      throw new Error('invalid_balance_match');
    return { status: 'needs_web_enrollment', adapter, enrollmentEntry: entry };
  }
  if (result.status === 'unmatched') {
    const candidates = Array.isArray(result.candidates) ? result.candidates : [];
    return {
      status: 'unmatched',
      reason: safeReason(result.reason),
      candidates: candidates.flatMap((candidate) => {
        const evidence = readEvidence(record(candidate).evidence);
        return evidence ? [evidence] : [];
      }),
    };
  }
  const evidence = readEvidence(result.evidence);
  const confidence = result.confidence;
  if (
    result.status !== 'matched' ||
    !evidence ||
    result.adapter !== evidence.adapter ||
    result.endpoint !== evidence.url ||
    typeof confidence !== 'number' ||
    !Number.isInteger(confidence) ||
    confidence < 0 ||
    confidence > 100
  ) {
    throw new Error('invalid_balance_match');
  }
  return {
    status: 'matched',
    confidence,
    evidence,
    applied: result.applied === true,
    applyReason:
      result.applyReason === 'manual_configuration' ||
      result.applyReason === 'credential_unavailable'
        ? result.applyReason
        : undefined,
  };
}
