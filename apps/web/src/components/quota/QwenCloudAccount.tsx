import type { TFunction } from 'i18next';
import type { AccountQuotaDisplayWindow } from '@/features/accounts/model/accountQuotaDisplayWindows';
import { QuotaWindowCard } from '@/features/accounts/components/QuotaWindowCard';
import styles from '@/features/accounts/AccountsPage.module.scss';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { startQwenConsoleLogin } from '@/services/api/credentialQuota';
import { formatDateTime } from '@/utils/format';

interface AccountQuota {
  status: 'idle' | 'pending' | 'login_required' | 'error' | 'no_plan' | 'success';
  observedAtMs?: number;
  windows?: Array<{
    edition: string;
    name: string;
    unit?: string;
    used?: number;
    remaining?: number;
    total?: number;
    resetAt?: string;
  }>;
}

type CloudRead = AccountQuota & { lastSuccess?: AccountQuota | null };

function usableSnapshot(value?: AccountQuota | null) {
  if (
    value?.status !== 'success' ||
    !Number.isSafeInteger(value.observedAtMs) ||
    !Array.isArray(value.windows) ||
    !value.windows.length
  )
    return undefined;
  const now = Date.now();
  if (value.observedAtMs! > now + 60_000 || now - value.observedAtMs! > 24 * 3600_000)
    return undefined;
  const windows = value.windows.filter(
    (w) =>
      w &&
      typeof w.name === 'string' &&
      typeof w.edition === 'string' &&
      (!w.resetAt || Date.parse(w.resetAt) > now)
  );
  return windows.length
    ? { status: 'success' as const, observedAtMs: value.observedAtMs, windows }
    : undefined;
}

function readSnapshot(key: string) {
  if (!key) return undefined;
  try {
    return usableSnapshot(JSON.parse(localStorage.getItem(key) ?? 'null'));
  } catch {
    return undefined;
  }
}

export function useQwenCloudAccount({
  base,
  managementKey,
  revision,
  cacheScope,
}: {
  base: string;
  managementKey: string;
  revision?: number | string;
  cacheScope?: string;
}) {
  const key = cacheScope ? 'cpa.accounts.qwencloud.v1.' + cacheScope : '';
  const cached = useMemo(() => readSnapshot(key), [key]);
  const [view, setView] = useState<{
    base: string;
    managementKey: string;
    key: string;
    data: CloudRead;
  }>();
  const current =
    view?.base === base && view.managementKey === managementKey && view.key === key
      ? view.data
      : undefined;
  const snapshot = useMemo(() => {
    if (!current) return cached;
    if (current.status === 'success') return current;
    if (current.status === 'no_plan') return undefined;
    return usableSnapshot(current.lastSuccess);
  }, [cached, current]);
  const quota = snapshot ?? current;
  const setQuota = (data: CloudRead) => {
    const saved = usableSnapshot(data.status === 'success' ? data : data.lastSuccess);
    if (key) {
      try {
        if (saved) localStorage.setItem(key, JSON.stringify(saved));
        else if (
          data.status === 'no_plan' ||
          data.status === 'success' ||
          data.lastSuccess === null
        )
          localStorage.removeItem(key);
      } catch {
        /* In-memory read remains available when storage is disabled. */
      }
    }
    setView((previous) => {
      const prior =
        previous?.key === key && previous.managementKey === managementKey && previous.base === base
          ? previous.data
          : undefined;
      const fallback = prior?.status === 'success' ? prior : prior ? prior.lastSuccess : cached;
      return {
        base,
        managementKey,
        key,
        data:
          data.status === 'success' || data.status === 'no_plan'
            ? data
            : {
                ...data,
                lastSuccess: data.lastSuccess === undefined ? fallback : data.lastSuccess,
              },
      };
    });
  };
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!base || !managementKey) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const deadline = Date.now() + 15 * 60_000;
    const read = async () => {
      try {
        const res = await fetch(
          base.replace(/\/$/, '') + '/usage-service/qwen-console-login?consoleSite=qwencloud',
          {
            headers: { Authorization: 'Bearer ' + managementKey },
            signal: abort.signal,
            cache: 'no-store',
            redirect: 'error',
          }
        );
        if (!res.ok) throw new Error();
        const data: CloudRead = await res.json();
        if (abort.signal.aborted) return;
        setQuota(data);
        if (data.status === 'pending' || data.status === 'login_required') {
          if (Date.now() < deadline) timer = setTimeout(read, 2500);
          else setQuota({ status: 'error' });
        }
      } catch {
        if (!abort.signal.aborted) setQuota({ status: 'error' });
      }
    };
    void read();
    return () => {
      abort.abort();
      clearTimeout(timer);
    };
  }, [base, managementKey, revision, attempt, key]);
  const refresh = async () => {
    setBusy(true);
    const result = await startQwenConsoleLogin(base, managementKey, undefined, 'qwencloud').catch(
      () => undefined
    );
    if (result?.started) {
      setQuota({ status: 'pending' });
      setAttempt((n) => n + 1);
    } else setQuota({ status: 'error' });
    setBusy(false);
  };
  return { quota, busy, refresh, refreshStatus: current?.status };
}

export function QwenCloudAccount(props: Parameters<typeof useQwenCloudAccount>[0]) {
  const account = useQwenCloudAccount(props);
  return <QwenCloudDetails {...account} />;
}

function verifiedLabel(quota: AccountQuota) {
  // An older successful account read does not prove the CLI is still signed in.
  const age = Date.now() - (quota.observedAtMs ?? 0);
  return age >= 0 && age < 15 * 60_000
    ? 'accounts.qwencloud_verified'
    : 'accounts.qwencloud_snapshot';
}

export function cloudPlanLabel(quota: AccountQuota | undefined, t: TFunction) {
  if (quota?.status !== 'success') return null;
  const editions = new Set(quota.windows?.map((w) => w.edition));
  return (
    [...editions]
      .map((edition) => t('accounts.qwencloud_' + edition, { defaultValue: edition }))
      .join(' / ') || null
  );
}

// The domestic CLI reports midnight UTC+8 on the subscription anniversary.
// End-of-month dates can be clipped, so leave ambiguous periods unmeasured.
function subscriptionMonth(reset: number, observed?: number) {
  const offset = 8 * 3600000;
  const local = new Date(reset + offset);
  if (
    !observed ||
    !Number.isFinite(reset) ||
    local.getUTCDate() > 27 ||
    local.getTime() % 86400000 !== 0
  )
    return {};
  local.setUTCMonth(local.getUTCMonth() - 1);
  const start = local.getTime() - offset;
  if (observed < start || observed >= reset) return {};
  return {
    windowMode: 'calendar' as const,
    cycleStartMs: start,
    cycleEndMs: reset,
    limitWindowSeconds: (reset - start) / 1000,
    fromMs: start,
    toMs: reset,
    modelScope: { kind: 'all' as const, complete: true },
  };
}

// Display only: these windows describe the CLI account, never credential health or routing.
export function cloudDisplayWindows(
  quota: AccountQuota | undefined,
  t: TFunction
): AccountQuotaDisplayWindow[] {
  if (quota?.status !== 'success') return [];
  return (quota.windows ?? []).flatMap((w, i): AccountQuotaDisplayWindow[] => {
    const total = w.unit === 'percent' ? 100 : w.total;
    if (typeof total !== 'number' || !Number.isFinite(total) || total <= 0) return [];
    const left = w.remaining ?? (typeof w.used === 'number' ? total - w.used : NaN);
    if (!Number.isFinite(left) || left < 0 || left > total) return [];
    const remainingPercent = total === 100 ? left : (left / total) * 100;
    const reset = Date.parse(w.resetAt ?? '');
    const label = t('accounts.qwencloud_' + w.name, { defaultValue: w.name });
    return [
      {
        key: `qwencloud-account:${w.edition}:${w.name}:${i}`,
        label,
        kind:
          w.name === 'Monthly'
            ? 'monthly'
            : w.name === 'Weekly'
              ? 'weekly'
              : w.name === '5-hour'
                ? 'five_hour'
                : 'unknown',
        remainingPercent,
        usedPercent: 100 - remainingPercent,
        resetAtMs: Number.isFinite(reset) ? reset : null,
        resetLabel: '-',
        resetAccuracy: Number.isFinite(reset) ? 'exact' : 'unknown',
        observedAtMs: quota.observedAtMs,
        limitWindowSeconds: null,
        fromMs: null,
        toMs: null,
        ...(w.name === 'Monthly' && w.edition === 'individual'
          ? subscriptionMonth(reset, quota.observedAtMs)
          : {}),
      },
    ];
  });
}

export function QwenCloudSummary({ quota, compact }: { quota?: AccountQuota; compact?: boolean }) {
  const { t, i18n } = useTranslation();
  if (!quota) return <>{t('accounts.qwencloud_pending')}</>;
  if (quota.status !== 'success') return <>{t('accounts.qwencloud_' + quota.status)}</>;
  const title = [
    t('accounts.qwencloud_scope'),
    quota.observedAtMs && formatDateTime(new Date(quota.observedAtMs), i18n.language),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <span title={title} data-qwencloud-account="true">
      {t(verifiedLabel(quota))}
      {!compact &&
        quota.windows?.map(
          (w, i) =>
            typeof w.remaining === 'number' && (
              <span key={i}>
                {' '}
                · {t('accounts.qwencloud_' + w.name, { defaultValue: w.name })}{' '}
                {t('accounts.qwencloud_remaining')} {w.remaining}
                {w.unit === 'percent' ? '%' : ' Credits'}
              </span>
            )
        )}
    </span>
  );
}

export function QwenCloudDetails({
  quota,
  refreshStatus,
  busy,
  refresh,
  usage,
}: ReturnType<typeof useQwenCloudAccount> & {
  usage?: (
    window: AccountQuotaDisplayWindow
  ) => import('@/features/accounts/model/accountQuotaWindowUsagePresentation').AccountQuotaWindowUsagePresentation;
}) {
  const { t, i18n } = useTranslation();
  const windows = cloudDisplayWindows(quota, t);
  return (
    <section
      className={styles.quotaSection}
      aria-label={t('credential_policy.backend_quota')}
      data-credential-quota="true"
    >
      <h3>{t('accounts.qwencloud_title')}</h3>
      <p>
        {quota?.status === 'success' && (
          <strong>
            {t(refreshStatus === 'success' ? verifiedLabel(quota) : 'accounts.qwencloud_snapshot')}{' '}
            ·{' '}
          </strong>
        )}
        {t('accounts.qwencloud_scope')}
      </p>
      {refreshStatus && refreshStatus !== 'success' && (
        <p role="status">{t('accounts.qwencloud_' + refreshStatus)}</p>
      )}
      {quota?.status === 'success' && (
        <>
          {!!quota.observedAtMs && (
            <p>{formatDateTime(new Date(quota.observedAtMs), i18n.language)}</p>
          )}
          {!quota.windows?.length && <p>{t('accounts.qwencloud_empty')}</p>}
          {windows.length > 0 && (
            <div className={styles.quotaCardList}>
              {windows.map((window) => {
                const data = usage?.(window);
                return (
                  <QuotaWindowCard
                    key={window.key}
                    mode="standard"
                    locale={i18n.language}
                    window={{
                      ...window,
                      usage: data?.currentUsage ?? null,
                      currentUsage: data?.currentUsage ?? null,
                      previousUsage: data?.previousUsage ?? null,
                      previousPeriod: data?.previousPeriod ?? null,
                      forecast: data?.forecast ?? null,
                    }}
                  />
                );
              })}
            </div>
          )}
          {quota.windows?.map((w, i) =>
            w.unit === 'percent' &&
            windows.some((window) => window.key.endsWith(':' + i)) ? null : (
              <p key={i}>
                {t('accounts.qwencloud_' + w.name, { defaultValue: w.name })}
                {(['remaining', 'used', 'total'] as const).map(
                  (k) =>
                    typeof w[k] === 'number' && (
                      <span key={k}>
                        {' '}
                        · {t('accounts.qwencloud_' + k)} {w[k]}
                        {w.unit === 'percent' ? '%' : ' Credits'}
                      </span>
                    )
                )}
                {w.resetAt && (
                  <>
                    {' '}
                    · {t('accounts.qwencloud_reset')}{' '}
                    {formatDateTime(new Date(w.resetAt), i18n.language)}
                  </>
                )}
              </p>
            )
          )}
        </>
      )}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={busy}
        onClick={() => void refresh()}
      >
        {t('credential_policy.backend_refresh')}
      </Button>
    </section>
  );
}
