import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ConfigSection } from '@/components/config/ConfigSection';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { IconRefreshCw } from '@/components/ui/icons';
import { apiClient, type ApiClientRequestScope } from '@/services/api/client';
import {
  internalStreamingApi,
  type InternalStreamingSnapshot,
  type StreamingAccessMode,
  type StreamingMode,
} from '@/services/api/internalStreaming';
import { useAuthStore, useNotificationStore } from '@/stores';
import {
  toStreamingDraft,
  toStreamingPolicy,
  type StreamingAccessDraft,
} from '../internalStreamingDraft';
import { InternalStreamingRecords } from './InternalStreamingRecords';
import styles from './InternalStreamingPage.module.scss';

type Connection = Readonly<ApiClientRequestScope>;
type Action = 'reload' | 'save' | 'clear';
type PageData = { scope: Connection; snapshot: InternalStreamingSnapshot | null; error?: string };

function statusOf(error: unknown): number | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof error.status === 'number'
  ) {
    return error.status;
  }
}

function errorKey(error: unknown, action: Action): string {
  switch (statusOf(error)) {
    case 401:
    case 403:
      return 'permission';
    case 404:
    case 405:
      return 'unsupported';
    case 428:
      return 'unconfigured';
    case 400:
      return action === 'save' ? 'invalid_policy' : 'clear_failed';
    default:
      return `${action}_failed`;
  }
}

export function InternalStreamingPage() {
  const { t } = useTranslation();
  const scope = useAuthStore(() => apiClient.captureConnection());
  const connected = useAuthStore((state) => state.connectionStatus === 'connected');
  const confirm = useNotificationStore((state) => state.showConfirmation);
  const notify = useNotificationStore((state) => state.showNotification);
  const [page, setPage] = useState<PageData | null>(null);
  const [draft, setDraft] = useState<ReturnType<typeof toStreamingDraft> | null>(null);
  const [busy, setBusy] = useState<Action | null>(null);
  const active = useRef<Connection | null>(null);
  const operation = useRef<object | null>(null);
  const datalist = useId();
  const snapshot = page?.scope === scope ? page.snapshot : null;
  const problem = page?.scope === scope ? page.error : undefined;
  const dirty =
    snapshot !== null &&
    JSON.stringify(draft) !== JSON.stringify(toStreamingDraft(snapshot.policy));
  const validation = draft ? toStreamingPolicy(draft) : null;
  const needsReload = Boolean(
    problem && problem !== 'invalid_policy' && problem !== 'clear_failed'
  );
  const disabled = !connected || busy !== null || !snapshot || needsReload;

  useEffect(() => {
    if (!connected) return;
    active.current = scope;
    let pending = true;
    void internalStreamingApi.load(scope).then(
      (next) => {
        if (!pending || !apiClient.isCurrentConnection(scope)) return;
        setPage({ scope, snapshot: next });
        setDraft(toStreamingDraft(next.policy));
        setBusy(null);
      },
      (err: unknown) => {
        if (!pending || !apiClient.isCurrentConnection(scope)) return;
        setPage({ scope, snapshot: null, error: errorKey(err, 'reload') });
        setDraft(null);
        setBusy(null);
      }
    );
    return () => {
      pending = false;
      active.current = null;
      operation.current = null;
    };
  }, [scope, connected]);

  const run = async (action: Action, clearID?: string | null) => {
    const current = () => active.current === scope && apiClient.isCurrentConnection(scope);
    if (!current() || operation.current || (action !== 'reload' && disabled)) return;
    const ticket = {};
    operation.current = ticket;
    setBusy(action);
    let applied = false;
    try {
      if (action === 'save') {
        if (!validation?.policy) return;
        await internalStreamingApi.save(validation.policy, scope);
        applied = true;
      } else if (action === 'clear') {
        if (clearID === undefined) return;
        await internalStreamingApi.clear(clearID, scope);
        applied = true;
      }
      if (!current()) return;
      const next = await internalStreamingApi.load(scope);
      if (!current()) return;
      setPage({ scope, snapshot: next });
      if (action !== 'clear') setDraft(toStreamingDraft(next.policy));
      if (action !== 'reload') notify(t(`internal_streaming.${action}_succeeded`), 'success');
    } catch (error: unknown) {
      if (!current()) return;
      const key = applied ? 'readback_failed' : errorKey(error, action);
      setPage({ scope, snapshot, error: key });
    } finally {
      if (operation.current === ticket) {
        operation.current = null;
        if (current()) setBusy(null);
      }
    }
  };

  const reload = () => {
    if (!dirty) {
      void run('reload');
      return;
    }
    confirm({
      title: t('common.unsaved_changes_title'),
      message: t('config_management.reload_confirm_message'),
      confirmText: t('config_management.reload'),
      onConfirm: () => run('reload'),
    });
  };
  const clear = (id: string | null) => {
    confirm({
      title: t(`internal_streaming.${id === null ? 'clear_all' : 'clear_entry'}`),
      message: t(`internal_streaming.${id === null ? 'clear_all_confirm' : 'clear_entry_confirm'}`),
      variant: 'danger',
      onConfirm: () => run('clear', id),
    });
  };
  const updateAccess = (index: number, change: Partial<StreamingAccessDraft>) =>
    setDraft(
      (current) =>
        current && {
          ...current,
          providers: current.providers.map((entry, i) =>
            i === index ? { ...entry, ...change } : entry
          ),
        }
    );

  const options = [
    { value: 'auto', label: t('internal_streaming.auto') },
    { value: 'off', label: t('internal_streaming.off') },
  ];
  const accessOptions = [{ value: '', label: t('internal_streaming.inherit') }, ...options];
  const suggestedNames = snapshot
    ? [
        ...new Set(
          [
            ...Object.keys(snapshot.legacy),
            ...snapshot.stats.map((row) => row.provider),
            ...snapshot.entries.map((row) => row.provider),
          ].filter((name): name is string => Boolean(name))
        ),
      ].sort()
    : [];

  return (
    <div className={styles.page}>
      <header className={styles.pageHeader}>
        <div>
          <Link to="/config">{t('config_management.title')}</Link>
          <h1>{t('internal_streaming.title')}</h1>
        </div>
        <div className={styles.actions}>
          <Button
            type="button"
            variant="secondary"
            onClick={reload}
            disabled={!connected || busy !== null || page?.scope !== scope}
            aria-label={t('config_management.reload')}
          >
            <IconRefreshCw size={15} aria-hidden="true" /> {t('config_management.reload')}
          </Button>
          <Button
            type="button"
            onClick={() => void run('save')}
            loading={busy === 'save'}
            disabled={disabled || !dirty || !validation?.policy}
          >
            {t('common.save')}
          </Button>
        </div>
      </header>
      {!connected && (
        <div className="error-box" role="alert">
          {t('config_management.status_disconnected')}
        </div>
      )}
      {connected && page?.scope !== scope && <p role="status">{t('common.loading')}</p>}
      {connected && problem && (
        <div className="error-box" role="alert">
          {t(`internal_streaming.${problem}`)}
        </div>
      )}
      {connected && snapshot && draft && (
        <>
          <ConfigSection
            title={t('internal_streaming.policy')}
            description={t('internal_streaming.policy_description')}
          >
            <div className={styles.fields}>
              <div>
                <p className={styles.fieldLabel}>{t('internal_streaming.mode')}</p>
                <Select
                  ariaLabel={t('internal_streaming.mode')}
                  value={draft.mode}
                  options={options}
                  disabled={disabled}
                  onChange={(value) => setDraft({ ...draft, mode: value as StreamingMode })}
                />
              </div>
              <Input
                label={t('internal_streaming.idle')}
                placeholder={t('internal_streaming.idle_inherit')}
                hint={t('internal_streaming.idle_hint')}
                value={draft.idle}
                disabled={disabled}
                onChange={(event) => setDraft({ ...draft, idle: event.target.value })}
              />
              <Input
                label={t('internal_streaming.ttl')}
                hint={t('internal_streaming.ttl_hint')}
                value={draft.ttl}
                disabled={disabled}
                onChange={(event) => setDraft({ ...draft, ttl: event.target.value })}
              />
            </div>
            <p className={styles.note} role="status">
              {t('internal_streaming.effective_mode', {
                mode: t(`internal_streaming.${snapshot.policy.mode}`),
              })}
              {dirty && ` · ${t('config_management.status_dirty')}`}
            </p>
            {validation?.error && (
              <p className="error-box" role="alert">
                {t(`internal_streaming.validation_${validation.error}`)}
              </p>
            )}
          </ConfigSection>
          <ConfigSection
            title={t('internal_streaming.overrides')}
            description={t('internal_streaming.overrides_description')}
          >
            <datalist id={datalist}>
              {suggestedNames.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
            {draft.providers.map((entry, index) => (
              <div className={styles.accessRow} key={index}>
                <Input
                  label={t('internal_streaming.provider')}
                  value={entry.name}
                  list={datalist}
                  disabled={disabled}
                  onChange={(event) => updateAccess(index, { name: event.target.value })}
                />
                <div>
                  <p className={styles.fieldLabel}>{t('internal_streaming.mode')}</p>
                  <Select
                    ariaLabel={t('internal_streaming.mode')}
                    value={entry.mode}
                    options={accessOptions}
                    disabled={disabled}
                    onChange={(value) =>
                      updateAccess(index, { mode: value as StreamingAccessMode })
                    }
                  />
                </div>
                <label className={styles.modelField}>
                  {t('internal_streaming.exclusions')}
                  <textarea
                    className="input"
                    rows={2}
                    value={entry.models}
                    disabled={disabled}
                    onChange={(event) => updateAccess(index, { models: event.target.value })}
                  />
                </label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={disabled}
                  onClick={() =>
                    setDraft({ ...draft, providers: draft.providers.filter((_, i) => i !== index) })
                  }
                >
                  {t('common.delete')}
                </Button>
              </div>
            ))}
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={disabled}
              onClick={() =>
                setDraft({
                  ...draft,
                  providers: [...draft.providers, { name: '', mode: '', models: '' }],
                })
              }
            >
              {t('internal_streaming.add_override')}
            </Button>
            {Object.keys(snapshot.legacy).length > 0 && (
              <div className={styles.legacy}>
                <h3>{t('internal_streaming.legacy')}</h3>
                <dl>
                  {Object.entries(snapshot.legacy).map(([name, models]) => (
                    <div key={name}>
                      <dt>{name}</dt>
                      <dd>{models.join(', ') || '–'}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
          </ConfigSection>
          <InternalStreamingRecords snapshot={snapshot} disabled={disabled} onClear={clear} />
        </>
      )}
    </div>
  );
}
