import type { AuthFileItem, CodexPlanObservation } from '@/types';
import type { CredentialQuotaObservation, CredentialQuotaStatus, QuotaBinding, QuotaWindows } from '@/services/api/credentialQuota';
import { explicitCodexPlan, resolveCodexPlanType } from '@/utils/quota/resolvers';

// Boot/revision are request preconditions, not credential generations. Target
// versions and incarnations, as well as source/subject identity, are required.
export const codexPlanBindingKey = ({
  scope,
  targets,
}: Pick<CredentialQuotaStatus, 'scope' | 'targets'>): string | null =>
  scope?.instance_id && scope.instance_incarnation && Array.isArray(targets) && targets.length === 1
    ? JSON.stringify([
        scope.instance_id,
        scope.instance_incarnation,
        ...targets.map((t) => [
          t.resource_id,
          t.incarnation,
          t.identity_version,
          t.credential_version,
          t.config_version,
          t.membership_version,
        ]),
      ])
    : null;

export type HostCodexPlan = CodexPlanObservation & {
  authority: string;
  binding: string;
  queryId: string;
};
export type HostCodexPlanRead = Pick<HostCodexPlan, 'authority' | 'queryId' | 'requestedAtMs'>;

export const hostCodexPlanAuthority = (status: CredentialQuotaStatus): string | null => {
  const binding = codexPlanBindingKey(status);
  return binding &&
    status.sourceId &&
    status.subjectId &&
    status.sourceVersion &&
    status.protocol === 'codex-oauth-wham' &&
    status.accountProvenance === 'selected_oauth_account'
    ? JSON.stringify([binding, status.sourceId, status.subjectId, status.sourceVersion])
    : null;
};

type HostCodexObservation = QuotaBinding & Partial<QuotaWindows> & {
  observedAtMs: number;
  queryStatus: string;
  protocol: string;
  timestampProvenance: string;
  sourceVersion: string;
  planType?: unknown;
};

export const readHostCodexObservation = (
  status: CredentialQuotaStatus,
  obs: CredentialQuotaObservation | undefined
): HostCodexObservation | null => {
  const binding = codexPlanBindingKey(status);
  if (!binding || !hostCodexPlanAuthority(status) || obs?.queryStatus !== 'success' || !obs.queryId || !obs.windowsJson) return null;
  try {
    const payload = JSON.parse(obs.windowsJson) as HostCodexObservation;
    if (
      !Number.isSafeInteger(payload.observedAtMs) ||
      payload.observedAtMs <= 0 ||
      payload.observedAtMs !== obs.observedAtMs ||
      payload.queryStatus !== 'success' ||
      payload.protocol !== status.protocol ||
      payload.accountProvenance !== status.accountProvenance ||
      payload.timestampProvenance !== 'upstream_http_date' ||
      payload.sourceVersion !== status.sourceVersion ||
      codexPlanBindingKey(payload) !== binding
    ) return null;
    return payload;
  } catch {
    return null;
  }
};

export const readHostCodexPlan = (
  status: CredentialQuotaStatus,
  authority: string
): HostCodexPlan | null => {
  const obs = status.lastSuccess;
  const payload = readHostCodexObservation(status, obs);
  const planType = explicitCodexPlan(payload?.planType);
  const binding = codexPlanBindingKey(status);
  if (!obs || !planType || !binding) return null;
  return { planType, observedAtMs: obs.observedAtMs, queryId: obs.queryId, authority, binding };
};

export const hostCodexPlanReadKey = (scope: string, authIndex: string): string =>
  JSON.stringify([scope, authIndex]);

export const mergeHostCodexPlan = (
  previous: HostCodexPlan | undefined,
  observation: HostCodexPlan | null,
  read: HostCodexPlanRead | undefined,
  authority: string
): HostCodexPlan | undefined => {
  const next =
    observation && read?.queryId === observation.queryId && read.authority === authority
      ? { ...observation, requestedAtMs: read.requestedAtMs }
      : observation;
  if (
    previous?.authority === authority &&
    (!next ||
      (!!next.requestedAtMs && (previous.requestedAtMs ?? 0) > next.requestedAtMs) ||
      (previous.observedAtMs ?? 0) > (next.observedAtMs ?? 0) ||
      (previous.queryId === next.queryId && previous.requestedAtMs && !next.requestedAtMs))
  )
    return previous;
  return next ?? undefined;
};

export const resolveCodexDisplayPlan = (
  file: AuthFileItem,
  evidence: CodexPlanObservation | undefined,
  authenticationAtMs: number,
  recentlyConfirmedAtMs: number
): string | null => {
  const inventory = explicitCodexPlan(resolveCodexPlanType(file));
  const requestedAtMs = evidence?.requestedAtMs ?? 0;
  const upstreamObservedAtMs = evidence?.observedAtMs;
  const afterAdoption = !recentlyConfirmedAtMs || requestedAtMs >= recentlyConfirmedAtMs;
  const newer =
    authenticationAtMs > 0
      ? (upstreamObservedAtMs ?? requestedAtMs) > authenticationAtMs
      : requestedAtMs > 0;
  return evidence && afterAdoption && newer ? evidence.planType : inventory;
};
