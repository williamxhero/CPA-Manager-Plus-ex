import { describe, expect, it, vi } from 'vitest';
import en from '@/i18n/locales/en.json';
import ru from '@/i18n/locales/ru.json';
import zhCN from '@/i18n/locales/zh-CN.json';
import zhTW from '@/i18n/locales/zh-TW.json';
import {
  formatQuotaRefreshErrorMessage,
  resolveQuotaRefreshErrorCode,
} from './quotaRefreshErrorMessage';

// The only failure vocabulary Manager forwards from the selected Qwen source.
const QWEN_FAILURE_CODES = [
  'not_logged_in',
  'stale_cache',
  'cache_missing',
  'invalid_cache',
  'invalid_quota',
  'invalid_response',
  'timeout',
  'needs_configuration',
  'qwen_cli_quota_failed',
] as const;

describe('quotaRefreshErrorMessage', () => {
  it('extracts the stable machine code prefix', () => {
    expect(resolveQuotaRefreshErrorCode('common_refresh_unavailable:503')).toBe(
      'common_refresh_unavailable'
    );
    expect(resolveQuotaRefreshErrorCode('identity_or_source_changed')).toBe(
      'identity_or_source_changed'
    );
  });

  it('localizes known opaque refresh codes', () => {
    const t = vi.fn((key: string) =>
      key === 'accounts.quota_refresh_error_common_refresh_unavailable'
        ? '额度刷新服务暂时不可用，请稍后重试'
        : ''
    );
    expect(formatQuotaRefreshErrorMessage('common_refresh_unavailable:502', t as never)).toBe(
      '额度刷新服务暂时不可用，请稍后重试'
    );
    expect(t).toHaveBeenCalledWith('accounts.quota_refresh_error_common_refresh_unavailable', {
      defaultValue: '',
    });
  });

  it('renders actionable copy for a bounded Qwen failure instead of the raw code', () => {
    const t = vi.fn((key: string, options?: { defaultValue?: string }) =>
      ((en.accounts as Record<string, string>)[key.replace(/^accounts\./, '')] ??
        options?.defaultValue ??
        key)
    );
    const message = formatQuotaRefreshErrorMessage('not_logged_in', t as never);
    expect(message).toBe(en.accounts.quota_refresh_error_not_logged_in);
    expect(message).not.toBe('not_logged_in');
    expect(message).toContain('Qwen console is not logged in');
  });

  it.each([
    ['en', en],
    ['zh-CN', zhCN],
    ['zh-TW', zhTW],
    ['ru', ru],
  ] as const)('defines non-empty Qwen failure copy in %s', (_name, locale) => {
    const accounts = locale.accounts as Record<string, string>;
    for (const code of QWEN_FAILURE_CODES) {
      const copy = accounts[`quota_refresh_error_${code}`];
      expect(copy, code).toBeTruthy();
      expect(copy).not.toContain(code);
    }
  });
});
