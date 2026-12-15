import type { TFunction } from 'i18next';
import type { AccountQuotaDisplayWindow } from '@/features/accounts/model/accountQuotaDisplayWindows';
import { QuotaWindowCard } from '@/features/accounts/components/QuotaWindowCard';
import styles from '@/features/accounts/AccountsPage.module.scss';
import { useEffect, useState } from 'react';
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

export function useQwenCloudAccount({
  base,
  managementKey,
  revision,
}: {
  base: string;
  managementKey: string;
  revision?: number | string;
}) {
  const [resultView, setResultView] = useState<{
    base: string;
    managementKey: string;
    data: AccountQuota;
  }>();
  const quota =
    resultView?.base === base && resultView.managementKey === managementKey
      ? resultView.data
      : undefined;
  const setQuota = (data: AccountQuota) => setResultView({ base, managementKey, data });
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
        const data: AccountQuota = await res.json();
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
  }, [base, managementKey, revision, attempt]);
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
  return { quota, busy, refresh };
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
        label: `${t('accounts.qwencloud_' + w.edition, { defaultValue: w.edition })} · ${label}`,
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

export function QwenCloudDetails({ quota, busy, refresh }: ReturnType<typeof useQwenCloudAccount>) {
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
        {quota?.status === 'success' && <strong>{t(verifiedLabel(quota))} · </strong>}
        {t('accounts.qwencloud_scope')}
      </p>
      {quota && quota.status !== 'success' && (
        <p role="status">{t('accounts.qwencloud_' + quota.status)}</p>
      )}
      {quota?.status === 'success' && (
        <>
          {!!quota.observedAtMs && (
            <p>{formatDateTime(new Date(quota.observedAtMs), i18n.language)}</p>
          )}
          {!quota.windows?.length && <p>{t('accounts.qwencloud_empty')}</p>}
          {windows.length > 0 && (
            <div className={styles.quotaCardList}>
              {windows.map((window) => (
                <QuotaWindowCard
                  key={window.key}
                  mode="standard"
                  locale={i18n.language}
                  window={{
                    ...window,
                    usage: null,
                    currentUsage: null,
                    previousUsage: null,
                    previousPeriod: null,
                    forecast: null,
                  }}
                />
              ))}
            </div>
          )}
          {quota.windows?.map((w, i) =>
            w.unit === 'percent' &&
            windows.some((window) => window.key.endsWith(':' + i)) ? null : (
              <p key={i}>
                {t('accounts.qwencloud_' + w.edition, { defaultValue: w.edition })} ·{' '}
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
