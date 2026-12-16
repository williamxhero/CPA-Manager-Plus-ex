import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { buildAccountQuotaUsageRanges, buildAccountQuotaWindowDefinitions } from '@/features/accounts/model/accountQuotaWindowDefinitions';
import { cloudDisplayWindows, QwenCloudAccount } from './QwenCloudAccount';
import type { TFunction } from 'i18next';
import { CredentialQuotaPanel } from './CredentialQuotaPanel';

// Real i18next resolves a missing key to defaultValue; mirror that here so an
// unknown producer code still falls back to the raw reason.
const { translations } = vi.hoisted(() => ({
  translations: {
    'accounts.quota_refresh_error_not_logged_in': 'Qwen console is not logged in',
    'accounts.quota_refresh_error_qwencloud_quota_unsupported': 'QwenCloud quota lookup is unavailable',
    'accounts.qwen_console_login': 'Sign in',
  } as Record<string, string>,
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) =>
      translations[key] ?? options?.defaultValue ?? key,
    i18n: { language: 'en' },
  }),
}));

afterEach(() => vi.unstubAllGlobals());

it('invalidates persisted row display on a credential mutation even if auth_index is reused', async () => {
  let finish!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  let calls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => (++calls === 1 ? json(status(42)) : pending))
  );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <CredentialQuotaPanel base="http://manager" managementKey="test" authIndex="a" revision={1} />
    );
  });
  await act(async () => {
    renderer.update(
      <CredentialQuotaPanel base="http://manager" managementKey="test" authIndex="a" revision={2} />
    );
  });
  expect(JSON.stringify(renderer.toJSON())).not.toContain('42');
  await act(async () => {
    finish(json(status(77)));
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('77');
  await act(async () => renderer.unmount());
});

it('refreshes the QwenCloud account without invoking Bailian login', async () => {
  const request = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === 'POST') {
      expect(JSON.parse(String(init.body))).toEqual({ consoleSite: 'qwencloud' });
      return json({ started: true });
    }
    if (url.includes('qwen-console-login')) return json({status: 'success', windows:[{edition:'individual', name:'Monthly', unit:'percent', remaining:63.69}, {edition:'team', name:'Weekly', unit:'credits', remaining:342}]});
    return json({
    ...status(),
    protocol: 'unavailable',
    state: 'unsupported',
    reason: 'qwencloud_quota_unsupported',
    lastSuccess: undefined,
  }); });
  vi.stubGlobal('fetch', request);
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<CredentialQuotaPanel base="http://manager" managementKey="test" authIndex="a" />);
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('342');
  const bar = renderer.root.findByProps({ 'data-quota-progress': 'shared' });
  expect(bar.findAll(node => node.props.style?.width === '64%')).toHaveLength(1);
  expect(renderer.root.findByType('button').props.disabled).toBe(false);
  await act(async () => renderer.root.findByType('button').props.onClick());
  expect(request).toHaveBeenCalledTimes(4);
  await act(async () => renderer.unmount());
});

const status = (percent = 42) => ({
  scope: { instance_id: 'issued-instance' },
  targets: [{ resource_id: 'issued-resource' }],
  sourceId: 'issued-source',
  subjectId: 'issued-subject',
  queryVersion: 1,
  sourceVersion: 'host-source-v1',
  protocol: 'codex-oauth-wham',
  state: 'ready',
  reason: 'selected_oauth',
  version: 1,
  credentialQuery: { state: 'available', reason: 'scoped_credential_query_v1' },
  accountProvenance: 'selected_oauth_account',
  stale: false,
  lastSuccess: {
    observedAtMs: 1793500000000,
    windowsJson: JSON.stringify({
      complete: true,
      accountProvenance: 'selected_oauth_account',
      recoveryEligible: false,
      windows: [
        { name: 'primary', usedPercent: percent, remainingFraction: 0.58, sourceStatus: 'allowed' },
      ],
    }),
  },
});
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });

it('keeps the prior window mounted through refresh and reconciles the persisted result', async () => {
  let finish!: (response: Response) => void;
  const waiting = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  let read = 0;
  const request = vi.fn(async (_url: string, options?: RequestInit) => {
    if (_url.endsWith('/full-refresh') && options?.method === 'GET')
      return json({
        scope: status().scope,
        sources: [
          {
            id: 'host-source',
            queryCapable: true,
            sourceId: 'issued-source',
            subjectId: 'issued-subject',
            queryVersion: 1,
            request: {
              kind: 'credential_quota',
              credential: {
                ...status(),
                auth_index: 'a',
                sourceVersion: 'host-source-v1',
                sourceId: 'issued-source',
                subjectId: 'issued-subject',
                version: 1,
              },
            },
            targets: status().targets,
          },
        ],
      });
    if (options?.method === 'POST') return waiting;
    return json(status(read++ ? 80 : 42));
  });
  vi.stubGlobal('fetch', request);
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <CredentialQuotaPanel base="http://manager" managementKey="test" authIndex="a" />
    );
  });
  await act(async () => {
    renderer.root.findByType('button').props.onClick();
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('42');
  expect(renderer.root.findByType('button').props.disabled).toBe(true);
  await act(async () => {
    finish(json({ id: 'job', state: 'complete', deadlineMs: Date.now() + 1000 }));
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('80');
  expect(request.mock.calls.filter((call) => call[1]?.method === 'POST')).toHaveLength(1);
  expect(
    JSON.parse(String(request.mock.calls.find((c) => c[1]?.method === 'POST')?.[1]?.body))
  ).toMatchObject({
    purpose: 'manual',
    source: {
      kind: 'credential_quota',
      credential: {
        auth_index: 'a',
        sourceId: 'issued-source',
        subjectId: 'issued-subject',
        version: 1,
        targets: [{ resource_id: 'issued-resource' }],
      },
    },
  });
  expect(request.mock.calls.filter((c) => c[1]?.method === 'POST').map((c) => c[0])).toEqual([
    'http://manager/usage-service/full-refresh',
  ]);
  await act(async () => renderer.unmount());
});

it('hides a late prior-instance response and never derives an identity for an unbound row', async () => {
  let finish!: (response: Response) => void;
  const old = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const request = vi.fn(async (url: string) =>
    url.startsWith('http://old') ? old : json(status(77))
  );
  vi.stubGlobal('fetch', request);
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <CredentialQuotaPanel base="http://old" managementKey="test" authIndex="a" />
    );
  });
  await act(async () => {
    renderer.update(<CredentialQuotaPanel base="http://new" managementKey="test" authIndex="b" />);
  });
  await act(async () => {
    finish(json(status(42)));
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('77');
  expect(JSON.stringify(renderer.toJSON())).not.toContain('42');
  await act(async () => {
    renderer.update(<CredentialQuotaPanel base="http://new" managementKey="test" />);
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('runtime_binding_unavailable');
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => renderer.unmount());
});

it('removes invalid old authority on conflict without reflecting authenticated error bodies', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, options?: RequestInit) =>
      options?.method === 'POST'
        ? new Response('SECRET-CANARY', { status: 409 })
        : _url.endsWith('/full-refresh')
          ? json({
              scope: status().scope,
              sources: [
                {
                  id: 'host-source',
                  queryCapable: true,
                  sourceId: 'issued-source',
                  subjectId: 'issued-subject',
                  queryVersion: 1,
                  targets: status().targets,
                  request: {
                    kind: 'credential_quota',
                    credential: {
                      auth_index: 'a',
                      scope: status().scope,
                      targets: status().targets,
                      sourceId: 'issued-source',
                      subjectId: 'issued-subject',
                      sourceVersion: 'host-source-v1',
                      version: 1,
                    },
                  },
                },
              ],
            })
          : json(status())
    )
  );
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <CredentialQuotaPanel base="http://manager" managementKey="test" authIndex="a" />
    );
  });
  await act(async () => {
    renderer.root.findByType('button').props.onClick();
  });
  expect(JSON.stringify(renderer.toJSON())).not.toContain('42');
  expect(JSON.stringify(renderer.toJSON())).not.toContain('SECRET-CANARY');
  expect(JSON.stringify(renderer.toJSON())).toContain('credential_quota_request_failed');
  await act(async () => renderer.unmount());
});
it('reads persisted windows without querying or downloading credentials', async () => {
  const request = vi.fn(
    async (_url: string) =>
      new Response(
        JSON.stringify({
          protocol: 'opencode-go-usage',
          state: 'ready',
          version: 1,
          stale: true,
          attempt: { queryStatus: 'auth_error' },
          lastSuccess: {
            observedAtMs: 1793500000000,
            windowsJson: JSON.stringify({
              complete: false,
              accountProvenance: 'unverified',
              recoveryEligible: false,
              windows: [
                {
                  name: 'rolling',
                  usedPercent: 42,
                  remainingFraction: 0,
                  sourceStatus: 'rate-limited',
                },
              ],
            }),
          },
        }),
        { status: 200 }
      )
  );
  vi.stubGlobal('fetch', request);
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <CredentialQuotaPanel
        base="http://manager"
        managementKey="test"
        authIndex="opaque-current-index"
      />
    );
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('rate-limited');
  expect(JSON.stringify(renderer.toJSON())).toContain('stale');
  expect(JSON.stringify(renderer.toJSON())).toContain('auth_error');
  expect(JSON.stringify(renderer.toJSON())).toContain('42');
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0]?.[0]).toContain('/usage-service/credential-quota?authIndex=');
  await act(async () => renderer.unmount());
});

it.each(['qwen-coding-plan-cli', 'qwen-token-plan-cli'])('shows %s login failures and waits for the sign-in button', async (protocol) => {
  const failed = (errorCode: string) => ({
    ...status(),
    protocol,
    reason: 'configured_cli_source',
    stale: false,
    lastSuccess: undefined,
    attempt: { queryId: 'failed', queryStatus: 'auth_error', errorCode, observedAtMs: 1 },
  });
  let answer = failed('not_logged_in');
  const request = vi.fn(async (_url: string, init?: RequestInit) =>
    json(init?.method === 'POST' ? { started: true } : answer)
  );
  vi.stubGlobal('fetch', request);
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      <CredentialQuotaPanel base="http://manager" managementKey="test" authIndex="a" />
    );
  });
  expect(JSON.stringify(renderer.toJSON())).toContain('Qwen console is not logged in');
  expect(JSON.stringify(renderer.toJSON())).toContain('Sign in');
  await act(async () => {
    renderer.update(
      <CredentialQuotaPanel base="http://manager" managementKey="test" authIndex="a" revision={1} />
    );
  });
  const statusUrl = 'http://manager/usage-service/credential-quota?authIndex=a';
  expect(request.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    [statusUrl, 'GET'],
    [statusUrl, 'GET'],
  ]);
  const signIn = renderer.root.find(
    (node) => node.type === 'button' && node.findAllByProps({ children: 'Sign in' }).length === 1
  );
  await act(async () => signIn.props.onClick());
  expect(request).toHaveBeenLastCalledWith(
    'http://manager/usage-service/qwen-console-login',
    expect.objectContaining({ method: 'POST' })
  );
  expect(JSON.stringify(renderer.toJSON())).toContain('accounts.qwen_console_login_started');
  // A code outside the selected-source vocabulary invents no copy: the panel
  // keeps printing the raw producer reason it always printed.
  answer = failed('QUOTA_AUTH_ERROR');
  await act(async () => renderer.unmount());
  await act(async () => {
    renderer = create(
      <CredentialQuotaPanel base="http://manager" managementKey="test" authIndex="a" />
    );
  });
  const rendered = JSON.stringify(renderer.toJSON());
  expect(rendered).toContain('configured_cli_source');
  expect(rendered).not.toContain('QUOTA_AUTH_ERROR');
  await act(async () => renderer.unmount());
});

it.each(['qwen-coding-plan-cli', 'qwen-token-plan-cli'])(
  'launches %s authorization from the completed refresh before rereading status',
  async (protocol) => {
    const data = { ...status(), protocol };
    const source = {
      targets: data.targets,
      sourceId: data.sourceId,
      subjectId: data.subjectId,
      queryVersion: data.queryVersion,
      queryCapable: true,
      request: { kind: 'credential_quota', credential: { ...data, auth_index: 'a' } },
    };
    let reads = 0;
    const request = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/qwen-console-login')) return json({ started: true });
      if (url.endsWith('/full-refresh')) {
        if (init?.method === 'GET') return json({ scope: data.scope, sources: [source] });
        return json({
          state: 'partial',
          failed: 1,
          items: [{ attempt: { queryStatus: 'auth_error', errorCode: 'not_logged_in' } }],
        });
      }
      return reads++ === 0
        ? json(data)
        : Response.json({ error: 'identity_changed' }, { status: 409 });
    });
    vi.stubGlobal('fetch', request);
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(
        <CredentialQuotaPanel base="http://manager" managementKey="test" authIndex="a" />
      );
    });
    await act(async () => {
      renderer.root.findByType('button').props.onClick();
    });
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      'http://manager/usage-service/credential-quota?authIndex=a',
      'http://manager/usage-service/full-refresh',
      'http://manager/usage-service/full-refresh',
      'http://manager/usage-service/qwen-console-login',
      'http://manager/usage-service/credential-quota?authIndex=a',
    ]);
    expect(JSON.stringify(renderer.toJSON())).toContain('accounts.qwen_console_login_started');
    await act(async () => renderer.unmount());
  }
);

it('keeps depleted account windows and never invents a percentage without a total', () => {
  const windows = cloudDisplayWindows({status:'success', windows:[
    {edition:'individual', name:'Monthly', unit:'percent', remaining:0, resetAt:'2026-12-17T16:00:00Z'},
    {edition:'team', name:'Weekly', unit:'credits', used:50, total:200},
    {edition:'team', name:'5-hour', unit:'credits', remaining:342},
  ]}, ((key:string) => key) as TFunction);
  expect(windows.map(w => w.remainingPercent)).toEqual([0,75]);
  expect(windows[0].resetAtMs).toBe(Date.parse('2026-12-17T16:00:00Z'));
});

it('uses QwenCloud subscription months of unequal lengths for per-key usage', () => {
  const now = Date.parse('2026-12-15T08:00:00Z');
  const windows = cloudDisplayWindows({status:'success', observedAtMs:now, windows:[
    {edition:'individual', name:'Monthly', unit:'percent', remaining:63.66, resetAt:'2026-12-17T16:00:00Z'},
  ]}, ((key:string) => key) as TFunction);
  expect(windows[0].label).toBe('accounts.qwencloud_Monthly');
  const [definition] = buildAccountQuotaWindowDefinitions(windows, now);
  expect(buildAccountQuotaUsageRanges(definition, now)).toEqual([
    {period:'current', fromMs:Date.parse('2026-11-17T16:00:00Z'), toMs:now},
    {period:'previous', fromMs:Date.parse('2026-10-17T16:00:00Z'), toMs:Date.parse('2026-11-17T16:00:00Z')},
  ]);
  expect(definition.quotaProgressObservedAtMs).toBeNull();
});

it('retains a successful reading during manual refresh and replaces it after polling', async () => {
  vi.useFakeTimers();
  const success = (remaining:number) => ({status:'success', observedAtMs:Date.now(),
    windows:[{edition:'individual',name:'Monthly',unit:'percent',remaining}]});
  let reads = 0;
  vi.stubGlobal('fetch', async (_url:string, init:RequestInit) => {
    if (init.method === 'POST') return json({started:true});
    reads++;
    if (reads === 1) return json(success(71));
    if (reads === 2) return json({status:'pending',lastSuccess:success(71)});
    return json(success(53));
  });
  let renderer!:ReactTestRenderer;
  try {
    await act(async () => {renderer=create(<QwenCloudAccount base="http://manager" managementKey="test" />);});
    const width = () => renderer.root.findByProps({'data-quota-progress':'shared'}).find(node=>!!node.props.style?.width).props.style.width;
    expect(width()).toBe('71%');
    await act(async () => {renderer.root.findByType('button').props.onClick();});
    expect(reads).toBe(2);
    expect(width()).toBe('71%');
    await act(async () => { await vi.advanceTimersByTimeAsync(2500); });
    expect(width()).toBe('53%');
  } finally {
    await act(async () => renderer?.unmount());
    vi.useRealTimers();
  }
});
