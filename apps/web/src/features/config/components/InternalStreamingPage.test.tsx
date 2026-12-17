import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { normalizeInternalStreaming } from '@/services/api/internalStreaming';
import { toStreamingDraft, toStreamingPolicy } from '../internalStreamingDraft';
import { InternalStreamingPage } from './InternalStreamingPage';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  confirm: vi.fn(),
  notify: vi.fn(),
  scope: { apiBase: 'http://manager.test', managementKey: 'synthetic' },
}));

vi.mock('@/services/api/client', () => ({
  apiClient: {
    captureConnection: () => mocks.scope,
    isCurrentConnection: (scope: unknown) => scope === mocks.scope,
    getV8: mocks.get,
    putV8: mocks.put,
    deleteV8: mocks.delete,
  },
}));
vi.mock('@/stores', () => ({
  useAuthStore: (selector: (state: { connectionStatus: string }) => unknown) =>
    selector({ connectionStatus: 'connected' }),
  useNotificationStore: (selector: (state: unknown) => unknown) =>
    selector({ showConfirmation: mocks.confirm, showNotification: mocks.notify }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { mode?: string }) => (values?.mode ? `${key} ${values.mode}` : key),
    i18n: { language: 'en' },
  }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const policyPath = '/internal-streaming';
const fixture = {
  policy: {
    mode: 'auto',
    'idle-timeout': '',
    'compatibility-cache-ttl': '24h',
    providers: {
      alpha: { mode: 'off', 'exclude-models': ['model-v1'] },
      beta: { 'exclude-models': ['model-v1'] },
    },
  },
  legacy: { beta: ['legacy-v1'] },
  entries: [
    {
      id: 'alpha-entry',
      provider: 'alpha',
      model: 'model-v1',
      expires_at: '2026-12-17T10:00:00Z',
      reason: 'stream',
    },
    {
      id: 'beta-entry',
      provider: 'beta',
      model: 'model-v1',
      expires_at: '2026-12-17T11:00:00Z',
      reason: 'stream_options.include_usage',
    },
  ],
  stats: [
    {
      provider: 'beta',
      protocol: 'chat-completions',
      reason: 'existing',
      count: 2,
      send_count: 2,
      elapsed_ms: 29,
    },
  ],
};

describe('internal streaming policy panel', () => {
  let renderer: ReactTestRenderer;
  const show = async () => {
    await act(async () => {
      renderer = create(
        <MemoryRouter>
          <InternalStreamingPage />
        </MemoryRouter>
      );
    });
  };
  const button = (label: string) =>
    renderer.root.findAllByType(Button).find((node) => node.props.children === label);
  const invokeConfirm = async () => {
    const last = mocks.confirm.mock.lastCall?.[0] as { onConfirm: () => Promise<void> };
    await act(async () => last.onConfirm());
  };

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.get.mockResolvedValue(fixture);
    mocks.put.mockResolvedValue({ status: 'ok' });
    mocks.delete.mockResolvedValue({ status: 'ok' });
  });
  afterEach(async () => {
    if (renderer) await act(async () => renderer.unmount());
  });

  it('saves global Off, preserves inherited idle and legacy override semantics, and reads the effective policy back', async () => {
    await show();
    const idle = renderer.root
      .findAllByType(Input)
      .find((node) => node.props.label === 'internal_streaming.idle');
    expect(idle?.props.value).toBe('');
    expect(idle?.props.placeholder).toBe('internal_streaming.idle_inherit');
    const mode = renderer.root
      .findAllByType(Select)
      .find((node) => node.props.ariaLabel === 'internal_streaming.mode');
    await act(async () => {
      mode?.props.onChange('off');
    });
    mocks.get.mockResolvedValueOnce({ ...fixture, policy: { ...fixture.policy, mode: 'off' } });
    await act(async () => {
      button('common.save')?.props.onClick();
    });
    expect(mocks.put).toHaveBeenCalledWith(
      policyPath,
      {
        ...fixture.policy,
        mode: 'off',
        providers: {
          ...fixture.policy.providers,
          beta: { mode: '', 'exclude-models': ['model-v1'] },
        },
      },
      mocks.scope
    );
    expect(mocks.get).toHaveBeenNthCalledWith(2, policyPath, mocks.scope);
    expect(button('common.save')?.props.disabled).toBe(true);
    expect(JSON.stringify(renderer.toJSON())).toContain('legacy-v1');
  });

  it('filters same-name models by provider and clears exactly one opaque record or all records on confirmation', async () => {
    await show();
    const filter = renderer.root
      .findAllByType(Select)
      .find((node) => node.props.ariaLabel === 'internal_streaming.filter_provider');
    await act(async () => {
      filter?.props.onChange('alpha');
    });
    expect(renderer.root.findAllByType('time').map((node) => node.props.dateTime)).toEqual([
      '2026-12-17T10:00:00Z',
    ]);
    await act(async () => {
      button('internal_streaming.clear_entry')?.props.onClick();
    });
    expect(mocks.delete).not.toHaveBeenCalled();
    mocks.get.mockResolvedValueOnce({ ...fixture, entries: fixture.entries.slice(1) });
    await invokeConfirm();
    expect(mocks.delete).toHaveBeenCalledWith(
      policyPath + '/cache',
      { id: 'alpha-entry' },
      mocks.scope
    );
    await act(async () => {
      button('internal_streaming.clear_all')?.props.onClick();
    });
    mocks.get.mockResolvedValueOnce({ ...fixture, entries: [] });
    await invokeConfirm();
    expect(mocks.delete).toHaveBeenLastCalledWith(
      policyPath + '/cache',
      { all: 'true' },
      mocks.scope
    );
    expect(JSON.stringify(renderer.toJSON())).toContain('internal_streaming.no_records');
  });

  it('reports permission errors and exposes no mutation controls', async () => {
    mocks.get.mockRejectedValueOnce({ status: 403 });
    await show();
    expect(renderer.root.findByProps({ role: 'alert' }).props.children).toBe(
      'internal_streaming.permission'
    );
    expect(button('common.save')?.props.disabled).toBe(true);
    expect(button('internal_streaming.clear_all')).toBeUndefined();
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.delete).not.toHaveBeenCalled();
  });

  it('rejects a non-JSON response without exposing a default editable policy', async () => {
    mocks.get.mockResolvedValueOnce('<html>proxy error</html>');
    await show();
    expect(renderer.root.findByProps({ role: 'alert' }).props.children).toBe(
      'internal_streaming.reload_failed'
    );
    expect(button('common.save')?.props.disabled).toBe(true);
  });

  it('allows a cache clear to repair failed persistence when memory has no entries', async () => {
    mocks.get.mockResolvedValueOnce({ ...fixture, entries: [], persistence_error: true });
    await show();
    expect(renderer.root.findByProps({ role: 'alert' }).props.children).toBe(
      'internal_streaming.persistence_error'
    );
    expect(button('internal_streaming.clear_all')?.props.disabled).toBe(false);
  });

  it('retains edits after Core rejects a policy and confirms a reload before discarding them', async () => {
    await show();
    const idle = renderer.root
      .findAllByType(Input)
      .find((node) => node.props.label === 'internal_streaming.idle');
    await act(async () => {
      idle?.props.onChange({ target: { value: 'wrong-duration' } });
    });
    mocks.put.mockRejectedValueOnce({ status: 400 });
    await act(async () => {
      button('common.save')?.props.onClick();
    });
    expect(renderer.root.findByProps({ role: 'alert' }).props.children).toBe(
      'internal_streaming.invalid_policy'
    );
    expect(idle?.props.value).toBe('wrong-duration');
    const reload = renderer.root
      .findAllByType(Button)
      .find((node) => node.props['aria-label'] === 'config_management.reload');
    await act(async () => {
      reload?.props.onClick();
    });
    expect(mocks.get).toHaveBeenCalledTimes(1);
    await invokeConfirm();
    expect(mocks.get).toHaveBeenCalledTimes(2);
    expect(idle?.props.value).toBe('');
  });

  it('locks writes after a successful change with unverified readback', async () => {
    await show();
    const idle = renderer.root
      .findAllByType(Input)
      .find((node) => node.props.label === 'internal_streaming.idle');
    await act(async () => {
      idle?.props.onChange({ target: { value: '7m' } });
    });
    mocks.get.mockRejectedValueOnce(new Error('unavailable'));
    await act(async () => {
      button('common.save')?.props.onClick();
    });
    expect(renderer.root.findByProps({ role: 'alert' }).props.children).toBe(
      'internal_streaming.readback_failed'
    );
    expect(button('common.save')?.props.disabled).toBe(true);
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it('renders older snapshots with missing optional fields and disallows duplicate provider overrides', async () => {
    mocks.get.mockResolvedValueOnce({ policy: {}, entries: null, stats: null });
    await show();
    expect(JSON.stringify(renderer.toJSON())).toContain('internal_streaming.no_records');
    const draft = toStreamingDraft(normalizeInternalStreaming({ policy: {} }).policy);
    expect(toStreamingPolicy(draft).policy?.['idle-timeout']).toBe('');
    draft.providers = [
      { name: 'alpha', mode: '', models: 'one' },
      { name: ' ALPHA ', mode: 'off', models: 'two' },
    ];
    expect(toStreamingPolicy(draft)).toEqual({ error: 'provider_duplicate' });
  });

  it('compares observed usage and reports unknown samples separately from zero tokens', async () => {
    mocks.get.mockResolvedValueOnce({
      ...fixture,
      stats: [
        {
          provider: 'alpha',
          reason: 'aggregate',
          count: 3,
          failures: 1,
          send_count: 3,
          elapsed_ms: 60,
          usage_samples: 2,
          input_tokens: 15,
          output_tokens: 5,
          reasoning_tokens: 0,
          cached_tokens: 0,
        },
        {
          provider: 'alpha',
          reason: 'fallback',
          count: 1,
          failures: 0,
          send_count: 1,
          elapsed_ms: 30,
        },
      ],
    });
    await show();
    const rendered = JSON.stringify(renderer.toJSON());
    expect(rendered).toContain('internal_streaming.reason_aggregate');
    expect(rendered).toContain('internal_streaming.reason_fallback');
    expect(rendered).toContain('internal_streaming.unknown_usage');
    expect(rendered).toContain('internal_streaming.reasoning_tokens');
    expect(renderer.root.findAllByType('strong').map((node) => node.props.children)).toEqual([
      '25%',
      '25%',
    ]);
  });
});
