import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { formatTimestamp } from '@/features/accounts/model/accountsPagePresentation';
import type { AccountDetailViewModel } from '@/features/accounts/model/accountDetailViewModel';
import {
  buildAccountAutomaticPauseEvidence,
  buildAccountAutomaticPausePresentation,
  type AccountAutomaticPausePresentation,
} from '@/features/accounts/model/accountAutomaticPause';
import { AccountAutomaticPauseSection } from './AccountAutomaticPauseSection';
import { AccountOverviewTab } from './AccountOverviewTab';
import styles from '@/features/accounts/AccountsPage.module.scss';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-i18next')>();
  return {
    ...actual,
    useTranslation: () => ({
      t: (key: string, options?: Record<string, unknown>) => {
        const params = options?.defaultValue;
        if (params !== undefined) return key;
        if (!options) return key;
        const rendered = Object.entries(options)
          .filter(([name]) => name !== 'defaultValue')
          .map(([name, value]) => `${name}=${String(value)}`)
          .join(',');
        return rendered ? `${key}:${rendered}` : key;
      },
      i18n: { language: 'en' },
    }),
  };
});

const readText = (value: unknown): string => {
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(readText).join('');
  if (value && typeof value === 'object' && 'children' in value) {
    return readText((value as { children?: unknown }).children);
  }
  return '';
};

const treeText = (renderer: ReactTestRenderer) => readText(renderer.toJSON());

const renderSection = async (presentation: AccountAutomaticPausePresentation) => {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<AccountAutomaticPauseSection presentation={presentation} />);
  });
  return renderer;
};

const rendersNoControls = (renderer: ReactTestRenderer) => {
  const interactive = renderer.root.findAll(
    (node) =>
      typeof node.type === 'string' &&
      ['button', 'input', 'select', 'textarea'].includes(node.type)
  );
  const switches = renderer.root.findAll(
    (node) => node.props.role === 'switch' || node.props.role === 'button'
  );
  return interactive.length === 0 && switches.length === 0;
};

const onPresentation = () =>
  buildAccountAutomaticPausePresentation(
    buildAccountAutomaticPauseEvidence({
      healthStatus: 'available',
      healthLabelKey: 'accounts.health_available',
      observedAtMs: null,
      restoreAtMs: null,
      nextReviewAtMs: null,
    })
  );

const offPresentation = (overrides?: {
  observedAtMs?: number | null;
  restoreAtMs?: number | null;
}) =>
  buildAccountAutomaticPausePresentation(
    buildAccountAutomaticPauseEvidence({
      healthStatus: 'monthly_exhausted',
      healthLabelKey: 'accounts.health_monthly_exhausted',
      observedAtMs: overrides?.observedAtMs ?? 1_700_000_000_000,
      restoreAtMs: overrides?.restoreAtMs ?? 1_800_000_000_000,
      nextReviewAtMs: 1_750_000_000_000,
    })
  );

const makeDetailView = (
  automaticPause: AccountAutomaticPausePresentation
): AccountDetailViewModel =>
  ({
    health: { tooltipKey: 'accounts.health_tip_raw', tooltipParams: {}, resetAtMs: null },
    overview: {
      decision: {
        status: 'available',
        labelKey: 'accounts.health_available',
        reasonKey: 'accounts.health_reason_available',
        reasonParams: {},
        basisLabelKey: 'accounts.detail_overview_basis_credential_state',
        observedAtMs: null,
      },
      capacity: {
        kind: 'percent',
        statusLabelKey: 'accounts.detail_overview_capacity_missing',
        remainingPercent: null,
        availableGroupCount: null,
        totalGroupCount: null,
        hasData: false,
        descriptionKey: 'accounts.detail_overview_capacity_missing',
        fields: [],
      },
      credential: {
        statusLabelKey: 'accounts.credential_status_manual_disabled',
        sourceLabelKey: 'accounts.credential_source_local',
        fields: [],
      },
      recentStatus: {
        success: 0,
        failure: 0,
        successRate: null,
        recentRequests: [],
        statusMessage: '',
      },
      activity: {
        scope: 'recent_snapshot',
        scopeDays: null,
        metrics: [],
        sourceLabelKey: 'accounts.detail_overview_activity_scope_recent',
        hasActivity: false,
        emptyStateKey: 'accounts.detail_overview_activity_empty_recent',
      },
      attention: null,
      automaticPause,
    },
    quota: { cooldown: null },
  }) as unknown as AccountDetailViewModel;

describe('AccountAutomaticPauseSection', () => {
  it('presents auto-on immediately with no controls and no hint copy', async () => {
    const renderer = await renderSection(onPresentation());
    const text = treeText(renderer);
    const section = renderer.root.findByType('section');
    const badge = section.findAll(
      (node) =>
        typeof node.props.className === 'string' &&
        node.props.className.includes(styles.badgeGood)
    );
    expect(text).toContain('accounts.detail_overview_auto_pause_title');
    expect(text).toContain('accounts.detail_overview_auto_pause_state_on');
    expect(text).toContain('accounts.detail_overview_auto_pause_reason_normal');
    expect(text).not.toContain('accounts.detail_overview_auto_pause_state_reading');
    expect(text).not.toContain('accounts.detail_overview_auto_pause_reading_hint');
    expect(section.props.className).toBe(styles.overviewDecisionCard);
    expect(section.props['data-overview-auto-pause']).toBe('on');
    expect(badge).toHaveLength(1);
    expect(rendersNoControls(renderer)).toBe(true);
    renderer.unmount();
  });

  it('presents monthly auto-off with restore time', async () => {
    const observedAtMs = 1_700_000_000_000;
    const restoreAtMs = 1_800_000_000_000;
    const renderer = await renderSection(offPresentation({ observedAtMs, restoreAtMs }));
    const text = treeText(renderer);
    const section = renderer.root.findByType('section');
    const badge = section.findAll(
      (node) =>
        typeof node.props.className === 'string' &&
        node.props.className.includes(styles.badgeBad)
    );
    expect(text).toContain('accounts.detail_overview_auto_pause_state_off');
    expect(text).toContain('accounts.health_monthly_exhausted');
    expect(text).toContain(formatTimestamp(observedAtMs, 'en'));
    expect(text).toContain(formatTimestamp(restoreAtMs, 'en'));
    expect(section.props.className).toBe(styles.overviewDecisionCard);
    expect(section.props['data-overview-auto-pause']).toBe('off');
    expect(badge).toHaveLength(1);
    renderer.unmount();
  });

  it('keeps a manual credential stop and an automatic pause side by side', async () => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <AccountOverviewTab
          detailView={makeDetailView(offPresentation())}
          getHealthStatusClass={() => ''}
          onSelectTab={() => {}}
        />
      );
    });
    const text = treeText(renderer);
    expect(text).toContain('accounts.credential_status_manual_disabled');
    expect(text).toContain('accounts.detail_overview_auto_pause_state_off');
    expect(text).toContain('accounts.health_monthly_exhausted');
    renderer.unmount();
  });
});