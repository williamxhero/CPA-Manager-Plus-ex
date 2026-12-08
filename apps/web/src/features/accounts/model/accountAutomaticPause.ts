import type { AccountDetailField } from './accountDetailViewModel';
import {
  isAccountHealthAutoPaused,
  type AccountListHealthStatusKey,
} from './accountListPresentation';

export type AccountAutomaticPauseState = 'on' | 'off';

export interface AccountAutomaticPauseEvidence {
  healthStatus: AccountListHealthStatusKey;
  /** Health badge label, e.g. accounts.health_monthly_exhausted → 月耗尽 */
  healthLabelKey: string;
  observedAtMs: number | null;
  /** Quota restore / next check when auto-off; next review candidate when auto-on. */
  nextAtMs: number | null;
}

export interface AccountAutomaticPausePresentation {
  state: AccountAutomaticPauseState;
  stateLabelKey: string;
  reasonLabelKey: string;
  observedAtMs: number | null;
  nextAtMs: number | null;
  fields: AccountDetailField[];
}

export const ACCOUNT_AUTOMATIC_PAUSE_TITLE_KEY = 'accounts.detail_overview_auto_pause_title';

const LABEL_KEYS = {
  state: 'accounts.detail_overview_auto_pause_state',
  reason: 'accounts.detail_overview_auto_pause_reason',
  observed: 'accounts.detail_overview_auto_pause_observed',
  nextReview: 'accounts.detail_overview_auto_pause_next_review',
} as const;

const STATE_LABEL_KEYS: Readonly<Record<AccountAutomaticPauseState, string>> = {
  on: 'accounts.detail_overview_auto_pause_state_on',
  off: 'accounts.detail_overview_auto_pause_state_off',
};

const REASON_NORMAL_KEY = 'accounts.detail_overview_auto_pause_reason_normal';

const MISSING_VALUE_KEYS = {
  observed: 'accounts.detail_overview_auto_pause_observed_missing',
  nextReview: 'accounts.detail_overview_auto_pause_next_review_missing',
} as const;

export const ACCOUNT_AUTOMATIC_PAUSE_I18N_KEYS: readonly string[] = [
  ACCOUNT_AUTOMATIC_PAUSE_TITLE_KEY,
  ...Object.values(LABEL_KEYS),
  ...Object.values(STATE_LABEL_KEYS),
  REASON_NORMAL_KEY,
  ...Object.values(MISSING_VALUE_KEYS),
];

const readTimestamp = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 8_640_000_000_000_000
    ? value
    : null;

const timeField = (
  key: string,
  labelKey: string,
  value: number | null,
  missingKey: string
): AccountDetailField =>
  value === null
    ? { key, labelKey, value: missingKey, valueKind: 'i18n' }
    : { key, labelKey, value, valueKind: 'timestamp' };

/**
 * Build the overview automatic-pause card from evidence already on the detail
 * model. No separate network read: the drawer paints with the same health/quota
 * facts the overview already decided.
 */
export function buildAccountAutomaticPausePresentation(
  evidence: AccountAutomaticPauseEvidence
): AccountAutomaticPausePresentation {
  const autoOff = isAccountHealthAutoPaused(evidence.healthStatus);
  const state: AccountAutomaticPauseState = autoOff ? 'off' : 'on';
  const reasonLabelKey = autoOff
    ? evidence.healthLabelKey || REASON_NORMAL_KEY
    : REASON_NORMAL_KEY;
  const observedAtMs = readTimestamp(evidence.observedAtMs);
  const nextAtMs = readTimestamp(evidence.nextAtMs);

  return {
    state,
    stateLabelKey: STATE_LABEL_KEYS[state],
    reasonLabelKey,
    observedAtMs,
    nextAtMs,
    fields: [
      {
        key: 'automaticPauseState',
        labelKey: LABEL_KEYS.state,
        value: STATE_LABEL_KEYS[state],
        valueKind: 'i18n',
      },
      {
        key: 'automaticPauseReason',
        labelKey: LABEL_KEYS.reason,
        value: reasonLabelKey,
        valueKind: 'i18n',
      },
      timeField(
        'automaticPauseObservedAt',
        LABEL_KEYS.observed,
        observedAtMs,
        MISSING_VALUE_KEYS.observed
      ),
      timeField(
        'automaticPauseNextReview',
        LABEL_KEYS.nextReview,
        nextAtMs,
        MISSING_VALUE_KEYS.nextReview
      ),
    ],
  };
}

export function buildAccountAutomaticPauseEvidence(input: {
  healthStatus: AccountListHealthStatusKey;
  healthLabelKey: string;
  observedAtMs: number | null;
  restoreAtMs: number | null;
  nextReviewAtMs: number | null;
}): AccountAutomaticPauseEvidence {
  const autoOff = isAccountHealthAutoPaused(input.healthStatus);
  return {
    healthStatus: input.healthStatus,
    healthLabelKey: input.healthLabelKey,
    observedAtMs: input.observedAtMs,
    nextAtMs: autoOff ? input.restoreAtMs : input.nextReviewAtMs,
  };
}