import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_AUTOMATIC_PAUSE_I18N_KEYS,
  buildAccountAutomaticPauseEvidence,
  buildAccountAutomaticPausePresentation,
} from './accountAutomaticPause';

const fieldByKey = (
  presentation: ReturnType<typeof buildAccountAutomaticPausePresentation>,
  key: string
) => {
  const field = presentation.fields.find((candidate) => candidate.key === key);
  if (!field) throw new Error(`field not found: ${key}`);
  return field;
};

describe('buildAccountAutomaticPausePresentation', () => {
  it('exposes one read-only row per asked fact', () => {
    const presentation = buildAccountAutomaticPausePresentation(
      buildAccountAutomaticPauseEvidence({
        healthStatus: 'available',
        healthLabelKey: 'accounts.health_available',
        observedAtMs: null,
        restoreAtMs: null,
        nextReviewAtMs: null,
      })
    );
    expect(presentation.fields.map((field) => field.labelKey)).toEqual([
      'accounts.detail_overview_auto_pause_state',
      'accounts.detail_overview_auto_pause_reason',
      'accounts.detail_overview_auto_pause_observed',
      'accounts.detail_overview_auto_pause_next_review',
    ]);
  });

  it('shows auto-on with normal reason from available health', () => {
    const presentation = buildAccountAutomaticPausePresentation(
      buildAccountAutomaticPauseEvidence({
        healthStatus: 'available',
        healthLabelKey: 'accounts.health_available',
        observedAtMs: 1_700_000_000_000,
        restoreAtMs: 1_800_000_000_000,
        nextReviewAtMs: 1_750_000_000_000,
      })
    );
    expect(presentation.state).toBe('on');
    expect(presentation.stateLabelKey).toBe('accounts.detail_overview_auto_pause_state_on');
    expect(fieldByKey(presentation, 'automaticPauseReason')).toMatchObject({
      value: 'accounts.detail_overview_auto_pause_reason_normal',
      valueKind: 'i18n',
    });
    expect(fieldByKey(presentation, 'automaticPauseObservedAt')).toMatchObject({
      value: 1_700_000_000_000,
      valueKind: 'timestamp',
    });
    expect(fieldByKey(presentation, 'automaticPauseNextReview')).toMatchObject({
      value: 1_750_000_000_000,
      valueKind: 'timestamp',
    });
  });

  it('shows auto-off with monthly exhausted reason and restore time', () => {
    const presentation = buildAccountAutomaticPausePresentation(
      buildAccountAutomaticPauseEvidence({
        healthStatus: 'monthly_exhausted',
        healthLabelKey: 'accounts.health_monthly_exhausted',
        observedAtMs: 1_700_000_000_000,
        restoreAtMs: 1_800_000_000_000,
        nextReviewAtMs: 1_750_000_000_000,
      })
    );
    expect(presentation.state).toBe('off');
    expect(presentation.stateLabelKey).toBe('accounts.detail_overview_auto_pause_state_off');
    expect(fieldByKey(presentation, 'automaticPauseReason')).toMatchObject({
      value: 'accounts.health_monthly_exhausted',
      valueKind: 'i18n',
    });
    expect(fieldByKey(presentation, 'automaticPauseNextReview')).toMatchObject({
      value: 1_800_000_000_000,
      valueKind: 'timestamp',
    });
  });

  it('uses restore time for cooldown auto-off instead of next review', () => {
    const presentation = buildAccountAutomaticPausePresentation(
      buildAccountAutomaticPauseEvidence({
        healthStatus: 'weekly_cooldown',
        healthLabelKey: 'accounts.health_weekly_cooldown',
        observedAtMs: null,
        restoreAtMs: 1_900_000_000_000,
        nextReviewAtMs: 1_750_000_000_000,
      })
    );
    expect(presentation.state).toBe('off');
    expect(fieldByKey(presentation, 'automaticPauseReason')).toMatchObject({
      value: 'accounts.health_weekly_cooldown',
      valueKind: 'i18n',
    });
    expect(fieldByKey(presentation, 'automaticPauseNextReview')).toMatchObject({
      value: 1_900_000_000_000,
      valueKind: 'timestamp',
    });
    expect(fieldByKey(presentation, 'automaticPauseObservedAt').value).toBe(
      'accounts.detail_overview_auto_pause_observed_missing'
    );
  });

  it('keeps every rendered i18n key in the shared catalog', () => {
    const rendered = [
      ...buildAccountAutomaticPausePresentation(
        buildAccountAutomaticPauseEvidence({
          healthStatus: 'available',
          healthLabelKey: 'accounts.health_available',
          observedAtMs: null,
          restoreAtMs: null,
          nextReviewAtMs: null,
        })
      ).fields.flatMap((field) =>
        field.valueKind === 'i18n' ? [field.labelKey, String(field.value)] : [field.labelKey]
      ),
      ...buildAccountAutomaticPausePresentation(
        buildAccountAutomaticPauseEvidence({
          healthStatus: 'monthly_exhausted',
          healthLabelKey: 'accounts.health_monthly_exhausted',
          observedAtMs: 1,
          restoreAtMs: 2,
          nextReviewAtMs: 3,
        })
      ).fields.flatMap((field) =>
        field.valueKind === 'i18n' ? [field.labelKey, String(field.value)] : [field.labelKey]
      ),
    ];
    for (const key of rendered) {
      if (key.startsWith('accounts.health_')) continue;
      expect(ACCOUNT_AUTOMATIC_PAUSE_I18N_KEYS).toContain(key);
    }
    expect(new Set(ACCOUNT_AUTOMATIC_PAUSE_I18N_KEYS).size).toBe(
      ACCOUNT_AUTOMATIC_PAUSE_I18N_KEYS.length
    );
  });
});