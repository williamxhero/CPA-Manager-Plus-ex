import type { AuthFileItem, CodexQuotaState, CredentialScopedQuotaState } from '@/types';
import { normalizeAuthIndex } from '@/utils/authIndex';
import {
  isCredentialIdentityVerified,
  readAuthFileStatusAccountId,
  readAuthFileStatusCodexMemberInvalid,
  resolveCredentialIdentity,
} from '@/utils/authFileCredentialIdentity';
import { getAuthFileStatusIdentityKey } from '@/utils/authFileStatusMutation';

export interface QuotaCredentialIdentity {
  authFileKey: string;
  authFileName: string;
  authIndex: string | null;
  authFileIdentityVerified: boolean;
}

export const buildQuotaCredentialIdentity = (
  file: AuthFileItem | undefined
): Partial<QuotaCredentialIdentity> => {
  if (!file?.name) return {};
  return {
    authFileKey: getAuthFileStatusIdentityKey(file),
    authFileName: file.name,
    authIndex: normalizeAuthIndex(file.authIndex ?? file['auth_index'] ?? file['auth-index']),
    authFileIdentityVerified: isCredentialIdentityVerified(file),
  };
};

// Locator keys can be reused. Bind explicit plan evidence to the selected OAuth
// identity and available inventory markers. A changed file write may be a
// replacement even without last_refresh; compare it for equality only, never
// use it to order a plan observation against inventory.
export const getCodexPlanCredentialKey = (file: AuthFileItem): string | undefined => {
  const accountId = readAuthFileStatusAccountId(file);
  if (!accountId || readAuthFileStatusCodexMemberInvalid(file)) return undefined;
  const { physicalName, runtimeId, authIndex, accountSnapshot } = resolveCredentialIdentity(file);
  return JSON.stringify([
    physicalName, runtimeId, authIndex, accountId, accountSnapshot,
    file.lastRefresh, file['last_refresh'], file['lastRefreshedAt'], file['last_refreshed_at'],
    file['updatedAtMs'], file['updated_at_ms'], file['updatedAt'], file['updated_at'],
    file.modified, file['modtime'],
  ]);
};

export const getScopedCodexPlanObservation = (
  file: AuthFileItem,
  state: CodexQuotaState | undefined
): CodexQuotaState['explicitPlanObservation'] => {
  const observation = state?.explicitPlanObservation;
  return observation && observation.credentialKey === getCodexPlanCredentialKey(file)
    ? observation
    : undefined;
};

export const getQuotaCredentialStoreKey = (file: AuthFileItem): string =>
  buildQuotaCredentialIdentity(file).authFileKey ?? file.name;

export const scopeQuotaStateToCredential = <TState extends CredentialScopedQuotaState>(
  file: AuthFileItem,
  state: TState | undefined
): TState | undefined => {
  if (!state?.authFileKey) return undefined;
  return state.authFileKey === getQuotaCredentialStoreKey(file) ? state : undefined;
};

export const getCredentialScopedQuotaState = <TState extends CredentialScopedQuotaState>(
  states: Record<string, TState>,
  file: AuthFileItem
): TState | undefined => {
  const storeKey = getQuotaCredentialStoreKey(file);
  const scopedState = scopeQuotaStateToCredential(file, states[storeKey]);
  if (scopedState || storeKey === file.name) return scopedState;
  return scopeQuotaStateToCredential(file, states[file.name]);
};
