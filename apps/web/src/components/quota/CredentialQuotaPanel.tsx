import { QwenCloudAccount } from './QwenCloudAccount';
import { Button } from '@/components/ui/Button';
import { formatDateTime } from '@/utils/format';
import { useTranslation } from 'react-i18next';
import { refreshCredentialSource, type RefreshProgress } from '@/services/api/fullRefresh';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  credentialQuotaRequest,
  hasCredentialQuotaSourceDiagnostic,
  requiresQwenConsoleLogin,
  startQwenConsoleLogin,
  type CredentialQuotaStatus,
  type QuotaWindows,
} from '@/services/api/credentialQuota';

// Read failures this panel renders as-is; anything else is a transport failure.
const KNOWN_QUOTA_READ_ERRORS = new Set([
  'identity_or_source_changed',
  'current_credential_source_unavailable',
  'credential_quota_request_failed',
]);

export function CredentialQuotaPanel({
  base,
  managementKey,
  authIndex,
  revision,
  cloudOnly = false,
}: {
  base: string;
  managementKey: string;
  authIndex?: string;
  revision?: string | number;
  cloudOnly?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const context = useMemo(
    () => ({ base, managementKey, authIndex, revision }),
    [base, managementKey, authIndex, revision]
  );
  const current = useRef(context);
  const pending = useRef<AbortController | null>(null);
  const [view, setView] = useState<{
    context: typeof context;
    data?: CredentialQuotaStatus;
    error?: string;
    busy?: boolean;
    progress?: RefreshProgress;
    consoleLogin?: 'started' | 'failed';
  }>({ context });
  const data = view.context === context ? view.data : undefined;
  const busy = view.context === context && view.busy;
  const usable = !!base && !!managementKey && !!authIndex;
  useEffect(() => {
    current.current = context;
    const abort = new AbortController();
    pending.current = abort;
    if (usable)
      credentialQuotaRequest<CredentialQuotaStatus>(
        base,
        managementKey,
        'GET',
        `?authIndex=${encodeURIComponent(authIndex!)}`,
        undefined,
        abort.signal
      )
        .then((data) => {
          if (!abort.signal.aborted && current.current === context) setView({ context, data });
        })
        .catch((error: unknown) => {
          if (!abort.signal.aborted && current.current === context)
            setView({
              context,
              // Surface a machine reason this panel already prints verbatim; a
              // transport failure keeps the generic unavailable state.
              error:
                error instanceof Error && KNOWN_QUOTA_READ_ERRORS.has(error.message)
                  ? error.message
                  : 'credential_quota_unavailable',
            });
        });
    return () => {
      abort.abort();
      pending.current?.abort();
    };
  }, [context, usable, base, managementKey, authIndex]);
  let windows: QuotaWindows | undefined;
  try {
    if (data?.lastSuccess?.windowsJson) windows = JSON.parse(data.lastSuccess.windowsJson);
  } catch {
    /* No invented windows. */
  }
  // A failed attempt carries the only actionable producer diagnostic. Reuse the
  // Accounts refresh key convention so a bounded Core code names the next step;
  // an unknown code keeps the raw reason this panel always printed.
  const failedCode =
    data?.attempt && data.attempt.queryStatus !== 'success' ? (data.attempt.errorCode ?? '') : '';
  const failureText = failedCode
    ? t(`accounts.quota_refresh_error_${failedCode}`, { defaultValue: '' })
    : '';
  const reason = data?.reason;
  const sourceReason = failureText || (hasCredentialQuotaSourceDiagnostic(reason)
    ? t(`accounts.quota_refresh_error_${reason}`)
    : reason);
  const needsConsoleLogin = requiresQwenConsoleLogin(data?.protocol, failedCode);
  const requestConsoleLogin = async (signal: AbortSignal): Promise<'started' | 'failed'> => {
    const result = await startQwenConsoleLogin(base, managementKey, signal).catch(() => undefined);
    return result?.started ? 'started' : 'failed';
  };
  const launchConsoleLogin = async () => {
    if (!usable || busy || !needsConsoleLogin || current.current !== context) return;
    pending.current?.abort();
    const abort = new AbortController();
    pending.current = abort;
    setView({ context, data, busy: true });
    const consoleLogin = await requestConsoleLogin(abort.signal);
    if (!abort.signal.aborted && current.current === context)
      setView({ context, data, consoleLogin });
  };
  const refresh = async () => {
    if (!usable || !data || busy || current.current !== context) return;
    pending.current?.abort();
    const abort = new AbortController();
    pending.current = abort;
    const valid = () => !abort.signal.aborted && current.current === context;
    setView({ context, data, busy: true });
    let consoleLogin: 'started' | 'failed' | undefined;
    try {
      const job = await refreshCredentialSource(
        base,
        managementKey,
        {
          scope: data.scope,
          targets: data.targets,
          authIndex: data.auth_index ?? authIndex!,
          sourceId: data.sourceId,
          subjectId: data.subjectId,
          queryVersion: data.queryVersion ?? data.version,
          sourceVersion: data.sourceVersion,
        },
        abort.signal,
        (progress) => {
          if (valid()) setView({ context, data, busy: true, progress });
        }
      ).catch(async (error: unknown) => {
        if (
          valid() && error instanceof Error &&
          requiresQwenConsoleLogin(data.protocol, error.message)
        ) {
          consoleLogin = await requestConsoleLogin(abort.signal);
          return undefined;
        }
        // A completed upstream failure is persisted too. Read its safe status
        // and stale last-success value below; never replay the failed query.
        const control = new Set([
          'identity_or_source_changed',
          'current_credential_source_unavailable',
          'common_refresh_not_completed',
          'common_refresh_unavailable',
        ]);
        if (error instanceof Error && !control.has(error.message)) return undefined;
        throw error;
      });
      if (!valid()) return;
      const next = await credentialQuotaRequest<CredentialQuotaStatus>(
        base,
        managementKey,
        'GET',
        `?authIndex=${encodeURIComponent(authIndex!)}`,
        undefined,
        abort.signal
      );
      if (!valid()) return;
      if (valid())
        setView({
          context,
          data: next,
          consoleLogin,
          error:
            job?.state === 'running' || job?.state === 'discarded'
              ? 'quota_query_not_completed'
              : undefined,
        });
    } catch (error) {
      if (valid())
        setView({
          context,
          data:
            error instanceof Error && error.message === 'identity_or_source_changed'
              ? undefined
              : data,
          consoleLogin,
          error: 'credential_quota_request_failed',
        });
    }
  };
  if (reason === 'qwencloud_quota_unsupported') {
    return <QwenCloudAccount base={base} managementKey={managementKey} revision={revision} />;
  }
  if (cloudOnly) return null;
  return (
    <section aria-label={t('credential_policy.backend_quota')} data-credential-quota="true">
      <h3>{t('credential_policy.windows_title')}</h3>
      {!usable ? (
        <p>runtime_binding_unavailable</p>
      ) : !data ? (
        <p>{(view.context === context && view.error) || 'loading'}</p>
      ) : (
        <>
          <p>
            credential_query_v1: {data.credentialQuery?.state ?? 'unknown'} ·{' '}
            {t('credential_policy.query_not_gate')}
          </p>
          <p>
            {data.protocol} · {data.attempt?.queryStatus ?? data.state} · {sourceReason}
          </p>
          <p>
            {data.accountProvenance} ·{' '}
            {data.manualDisabled ? 'manual_disabled' : t('credential_policy.query_independent')}
          </p>
          {data.lastSuccess && (
            <p>
              {t('credential_policy.last_success')}:{' '}
              {new Date(data.lastSuccess.observedAtMs).toISOString()} {data.stale ? 'stale' : ''}
            </p>
          )}
          {!!data.nextPeriodicCheckMs && Number.isFinite(data.nextPeriodicCheckMs) && (
            <p>
              {t('credential_policy.next_periodic_check')}:{' '}
              {formatDateTime(new Date(data.nextPeriodicCheckMs), i18n?.language)}
            </p>
          )}
          {windows?.windows.map((window, index) => (
            <p key={`${window.name}:${window.model ?? ''}:${index}`}>
              {t('credential_policy.window_usage', {
                name: window.name,
                model: window.model,
                percent: window.usedPercent,
                status: window.sourceStatus,
                reset: window.resetAt,
              })}{' '}
              <span data-quota-window-value="true">
                {window.usedPercent}% · {window.sourceStatus ?? 'unknown'}
              </span>
            </p>
          ))}
          {windows && (
            <p>
              {windows.complete ? 'complete' : 'partial'} · {windows.accountProvenance} ·{' '}
              {t('credential_policy.query_not_gate')}
            </p>
          )}
          <Button
            variant="secondary"
            size="sm"
            type="button"
            disabled={busy || data.state !== 'ready' || data.credentialQuery?.state !== 'available'}
            onClick={() => void refresh()}
          >
            {t(busy ? 'credential_policy.querying' : 'credential_policy.backend_refresh')}
          </Button>
          {needsConsoleLogin && (
            <Button variant="secondary" size="sm" type="button" disabled={busy} onClick={() => void launchConsoleLogin()}>
              {t('accounts.qwen_console_login')}
            </Button>
          )}
        </>
      )}
      {view.context === context && view.progress && (
        <p role="status">{t('credential_policy.progress', { ...view.progress })}</p>
      )}
      {view.context === context && view.consoleLogin && (
        <p role={view.consoleLogin === 'started' ? 'status' : 'alert'}>
          {t(`accounts.qwen_console_login_${view.consoleLogin}`)}
        </p>
      )}
      {view.context === context && view.error && data && <p role="alert">{view.error}</p>}
    </section>
  );
}
