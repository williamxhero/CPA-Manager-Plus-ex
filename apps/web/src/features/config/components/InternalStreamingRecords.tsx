import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfigSection } from '@/components/config/ConfigSection';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import type { InternalStreamingSnapshot } from '@/services/api/internalStreaming';
import styles from './InternalStreamingPage.module.scss';

export function InternalStreamingRecords({
  snapshot,
  disabled,
  onClear,
}: {
  snapshot: InternalStreamingSnapshot;
  disabled: boolean;
  onClear: (id: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const [selected, setSelected] = useState('');
  const sources = [...new Set([...snapshot.entries, ...snapshot.stats].map((row) => row.provider))]
    .filter((name): name is string => Boolean(name))
    .sort();
  const provider = sources.includes(selected) ? selected : '';
  const entries = snapshot.entries.filter((row) => !provider || row.provider === provider);
  const stats = snapshot.stats.filter((row) => !provider || row.provider === provider);
  const options = [
    { value: '', label: t('internal_streaming.all_providers') },
    ...sources.map((name) => ({ value: name, label: name })),
  ];
  const dash = '–';
  const metric = (value: number | undefined) =>
    typeof value === 'number' ? value.toLocaleString(i18n.language) : dash;
  const percent = (count: number | undefined, total: number | undefined) =>
    typeof count === 'number' && typeof total === 'number' && total > 0
      ? (count / total).toLocaleString(i18n.language, {
          style: 'percent',
          maximumFractionDigits: 1,
        })
      : dash;
  const attempts = stats.every((row) => typeof row.count === 'number')
    ? stats.reduce((sum, row) => sum + (row.count ?? 0), 0)
    : undefined;
  const fallbacks = stats
    .filter((row) => row.reason === 'fallback')
    .reduce((sum, row) => sum + (row.count ?? 0), 0);
  const failures = stats.every((row) => typeof row.failures === 'number')
    ? stats.reduce((sum, row) => sum + (row.failures ?? 0), 0)
    : undefined;
  const reason = (value?: string) =>
    value
      ? t(`internal_streaming.reason_${value.replace(/\./g, '_')}`, { defaultValue: value })
      : dash;
  const formatExpiry = (value?: string) => {
    if (!value || !Number.isFinite(Date.parse(value))) return dash;
    return new Date(value).toLocaleString(i18n.language);
  };

  return (
    <>
      <ConfigSection
        title={t('internal_streaming.compatibility')}
        description={t('internal_streaming.compatibility_description')}
      >
        {snapshot.persistenceError && (
          <p className="error-box" role="alert">
            {t('internal_streaming.persistence_error')}
          </p>
        )}
        <div className={styles.actions}>
          <Select
            ariaLabel={t('internal_streaming.filter_provider')}
            value={provider}
            options={options}
            onChange={setSelected}
            fullWidth={false}
          />
          <Button
            type="button"
            variant="danger"
            size="sm"
            disabled={disabled || (!snapshot.entries.length && !snapshot.persistenceError)}
            onClick={() => onClear(null)}
          >
            {t('internal_streaming.clear_all')}
          </Button>
        </div>
        {entries.length > 0 ? (
          <div className={styles.tableScroll}>
            <table className={styles.table} aria-label={t('internal_streaming.compatibility')}>
              <thead>
                <tr>
                  <th scope="col">{t('internal_streaming.provider')}</th>
                  <th scope="col">{t('internal_streaming.protocol')}</th>
                  <th scope="col">{t('internal_streaming.model')}</th>
                  <th scope="col">{t('internal_streaming.capability')}</th>
                  <th scope="col">{t('internal_streaming.reason')}</th>
                  <th scope="col">{t('internal_streaming.expires')}</th>
                  <th scope="col">{t('internal_streaming.actions')}</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((row) => (
                  <tr key={row.id}>
                    <td>{row.provider || dash}</td>
                    <td>{row.protocol || dash}</td>
                    <td>{row.model || dash}</td>
                    <td>{row.capability || dash}</td>
                    <td>{reason(row.reason)}</td>
                    <td>
                      <time dateTime={row.expires_at}>{formatExpiry(row.expires_at)}</time>
                    </td>
                    <td>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={disabled}
                        onClick={() => onClear(row.id)}
                      >
                        {t('internal_streaming.clear_entry')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className={styles.note}>{t('internal_streaming.no_records')}</p>
        )}
      </ConfigSection>
      <ConfigSection
        title={t('internal_streaming.stats')}
        description={t('internal_streaming.stats_description')}
      >
        {stats.length > 0 ? (
          <>
            <div className={styles.rateList}>
              <div>
                {t('internal_streaming.fallback_rate')}{' '}
                <strong>{percent(fallbacks, attempts)}</strong>
              </div>
              <div>
                {t('internal_streaming.failure_rate')}{' '}
                <strong>{percent(failures, attempts)}</strong>
              </div>
            </div>
            <div className={styles.tableScroll}>
              <table className={styles.table} aria-label={t('internal_streaming.stats')}>
                <thead>
                  <tr>
                    <th scope="col">{t('internal_streaming.provider')}</th>
                    <th scope="col">{t('internal_streaming.protocol')}</th>
                    <th scope="col">{t('internal_streaming.reason')}</th>
                    <th scope="col">{t('internal_streaming.count')}</th>
                    <th scope="col">{t('internal_streaming.failures')}</th>
                    <th scope="col">{t('internal_streaming.failure_rate')}</th>
                    <th scope="col">{t('internal_streaming.send_count')}</th>
                    <th scope="col">{t('internal_streaming.mean_latency')}</th>
                    <th scope="col">{t('internal_streaming.usage')}</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.map((row) => (
                    <tr key={JSON.stringify([row.provider, row.protocol, row.reason])}>
                      <td>{row.provider || dash}</td>
                      <td>{row.protocol || dash}</td>
                      <td>{reason(row.reason)}</td>
                      <td>{metric(row.count)}</td>
                      <td>{metric(row.failures)}</td>
                      <td>{percent(row.failures, row.count)}</td>
                      <td>{metric(row.send_count)}</td>
                      <td>
                        {metric(
                          row.count && typeof row.elapsed_ms === 'number'
                            ? Math.round(row.elapsed_ms / row.count)
                            : undefined
                        )}
                      </td>
                      <td>
                        {row.usage_samples ? (
                          <dl className={styles.usageDetails}>
                            <div>
                              <dt>{t('internal_streaming.usage_samples')}</dt>
                              <dd>{metric(row.usage_samples)}</dd>
                            </div>
                            <div>
                              <dt>{t('internal_streaming.input_tokens')}</dt>
                              <dd>{metric(row.input_tokens)}</dd>
                            </div>
                            <div>
                              <dt>{t('internal_streaming.output_tokens')}</dt>
                              <dd>{metric(row.output_tokens)}</dd>
                            </div>
                            <div>
                              <dt>{t('internal_streaming.reasoning_tokens')}</dt>
                              <dd>{metric(row.reasoning_tokens)}</dd>
                            </div>
                            <div>
                              <dt>{t('internal_streaming.cached_tokens')}</dt>
                              <dd>{metric(row.cached_tokens)}</dd>
                            </div>
                          </dl>
                        ) : (
                          t('internal_streaming.unknown_usage')
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className={styles.note}>{t('internal_streaming.no_stats')}</p>
        )}
      </ConfigSection>
    </>
  );
}
