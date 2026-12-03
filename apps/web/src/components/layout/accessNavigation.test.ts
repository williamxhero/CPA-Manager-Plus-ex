/* fork-requirement: CPAMP-17 */
import { describe, expect, it } from 'vitest';

import { accountsTabTarget, getAccessTab } from './accessNavigation';

describe('access navigation', () => {
  it('groups Accounts views, plan credentials and login into the access workspace', () => {
    expect(getAccessTab('/accounts', '')).toBe('accounts');
    expect(getAccessTab('/ACCOUNTS/', '?view=health')).toBe('health');
    expect(getAccessTab('/accounts', '?view=oauth')).toBe('oauth');
    expect(getAccessTab('/plan-credentials/', '?view=health')).toBe('credentials');
    expect(getAccessTab('/oauth', '?view=health')).toBe('login');
    expect(getAccessTab('/usage', '?view=health')).toBeUndefined();
  });

  it('switches Accounts views without losing filters or unrelated search parameters', () => {
    const target = accountsTabTarget('health', '?keep=1&view=oauth&provider=codex');
    const url = new URL(target, 'https://manager.test');
    expect(url.pathname).toBe('/accounts');
    expect(url.searchParams.get('keep')).toBe('1');
    expect(url.searchParams.get('view')).toBe('health');
    expect(url.searchParams.get('provider')).toBe('codex');
    expect(accountsTabTarget('accounts', '?view=health')).toBe('/accounts');
  });
});
