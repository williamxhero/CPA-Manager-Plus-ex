import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiKeyMutation } from '@/components/config/ApiKeysCardEditor';
import type { ManagerConfigResponse } from '@/services/api/usageService';
import type { VisualConfigValues } from '@/types/visualConfig';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';

vi.mock('react-dom', () => ({
  createPortal: (children: ReactNode) => children,
}));

const mocks = vi.hoisted(() => ({
  fetchConfigYaml: vi.fn(),
  saveConfigYaml: vi.fn(),
  apiKeysList: vi.fn(),
  apiKeysReplace: vi.fn(),
  apiKeysReplaceValue: vi.fn(),
  apiKeysDeleteValue: vi.fn(),
  apiKeyMutationErrors: [] as unknown[],
  getInfo: vi.fn(),
  showNotification: vi.fn(),
  showConfirmation: vi.fn(),
  commitApiKeysText: vi.fn(),
  loadVisualValuesFromYaml: vi.fn(),
  applyVisualChangesToYaml: vi.fn(),
  setVisualValues: vi.fn(),
  clearCache: vi.fn(),
  fetchGlobalConfig: vi.fn(),
  setUsageServiceConfig: vi.fn(),
  getManagerConfig: vi.fn(),
  saveManagerConfig: vi.fn(),
  reloadPage: vi.fn(),
  capturedApiKeyOperationStart: null as (() => void) | null,
  capturedApiKeyOperationEnd: null as (() => void) | null,
  translate: (key: string) => key,
  useRealVisualConfig: false,
  runtimeControls: {
    quotaRefreshIntervalMs: 3_600_000,
    quotaFetchedAtMs: 0,
    autoStartStopEnabled: false,
    autoStartStopIds: [] as string[],
    balanceTexts: {} as Record<string, string>,
  },
  visualState: {
    apiKeysText: 'sk-old',
    dirty: false,
  },
  serverVersion: 'v8.0.11',
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.translate }),
}));

vi.mock('@/components/common/PageTransitionLayer', () => ({
  usePageTransitionLayer: () => null,
}));

vi.mock('@/hooks/useMediaQuery', () => ({
  useMediaQuery: () => false,
}));

vi.mock('@/components/config/VisualConfigEditor', () => ({
  VisualConfigEditor: ({
    values,
    onChange,
    onPersistApiKeyMutation,
    onApiKeyOperationStart,
    onApiKeyOperationEnd,
  }: {
    values: VisualConfigValues;
    onChange: (values: Partial<VisualConfigValues>) => void;
    onPersistApiKeyMutation: (mutation: ApiKeyMutation) => Promise<string[]>;
    onApiKeyOperationStart: () => void;
    onApiKeyOperationEnd: () => void;
  }) => {
    mocks.capturedApiKeyOperationStart = onApiKeyOperationStart;
    mocks.capturedApiKeyOperationEnd = onApiKeyOperationEnd;
    const runMutation = async (mutation: ApiKeyMutation) => {
      try {
        onApiKeyOperationStart();
        await onPersistApiKeyMutation(mutation);
      } catch (error) {
        // The real editor renders mutation errors. This harness only observes the page contract.
        mocks.apiKeyMutationErrors.push(error);
      } finally {
        onApiKeyOperationEnd();
      }
    };

    return (
      <div data-test="visual-editor">
        <output data-test="api-keys">{values.apiKeysText}</output>
        <button type="button" data-test="enable-debug" onClick={() => onChange({ debug: true })} />
        <button
          type="button"
          data-test="change-quota"
          onClick={() => onChange({ quotaRefreshIntervalMinutes: '90' })}
        />
        <button
          type="button"
          data-test="change-request-retry"
          onClick={() => onChange({ requestRetry: '-1' })}
        />
        <button
          type="button"
          data-test="change-provider-transient-retries"
          onClick={() => onChange({ providerTransientRetries: '2' })}
        />
        <button
          type="button"
          data-test="change-provider-transient-retries-invalid"
          onClick={() => onChange({ providerTransientRetries: '21' })}
        />
        <button
          type="button"
          data-test="change-retry-controls"
          onClick={() =>
            onChange({
              requestRetry: '2',
              providerTransientRetries: '4',
              minRetryInterval: '5',
              maxRetryCredentials: '3',
            })
          }
        />
        <button
          type="button"
          data-test="change-min-retry-interval"
          onClick={() => onChange({ minRetryInterval: '5' })}
        />
        <button
          type="button"
          data-test="enable-commercial"
          onClick={() => onChange({ commercialMode: true })}
        />
        <button
          type="button"
          data-test="create-key"
          onClick={() => runMutation({ type: 'create', apiKey: 'sk-new' })}
        />
        <button
          type="button"
          data-test="replace-key"
          onClick={() => runMutation({ type: 'replace', oldApiKey: 'sk-old', newApiKey: 'sk-new' })}
        />
        <button
          type="button"
          data-test="delete-key"
          onClick={() => runMutation({ type: 'delete', apiKey: 'sk-old' })}
        />
      </div>
    );
  },
}));

vi.mock('./components/ManagerConfigPanel', () => ({
  ManagerConfigPanel: ({
    managerSaving,
    onCollectorModeChange,
    onCPABaseInputChange,
    onCPAManagementKeyInputChange,
  }: {
    managerSaving: boolean;
    onCollectorModeChange: (value: string) => void;
    onCPABaseInputChange: (value: string) => void;
    onCPAManagementKeyInputChange: (value: string) => void;
  }) => (
    <div data-test="manager-panel">
      <button
        type="button"
        data-test="manager-dirty"
        disabled={managerSaving}
        onClick={() => onCollectorModeChange('http')}
      />
      <button
        type="button"
        data-test="manager-change-cpa"
        disabled={managerSaving}
        onClick={() => onCPABaseInputChange('http://cpa-next.local:8317')}
      />
      <button
        type="button"
        data-test="manager-change-key"
        disabled={managerSaving}
        onClick={() => onCPAManagementKeyInputChange('next-management-key')}
      />
    </div>
  ),
}));

vi.mock('@/components/config/DiffModal', () => ({
  DiffModal: ({ open, onConfirm }: { open: boolean; onConfirm: () => Promise<void> }) =>
    open ? <button type="button" data-test="confirm-save" onClick={onConfirm} /> : null,
}));

vi.mock('@/components/config/ConfigSourceEditor', () => ({
  default: ({
    value,
    onChange,
    editable,
  }: {
    value: string;
    onChange: (value: string) => void;
    editable: boolean;
  }) => (
    <textarea
      data-test="source-editor"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      readOnly={!editable}
    />
  ),
}));

vi.mock('@/components/ui/SegmentedTabs', () => ({
  SegmentedTabs: ({
    items,
    activeTab,
    onChange,
  }: {
    items: ReadonlyArray<{ id: string; label: ReactNode; disabled?: boolean }>;
    activeTab: string;
    onChange?: (tab: string) => void;
  }) => (
    <div data-test="tabs">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          data-tab={item.id}
          data-active={item.id === activeTab}
          disabled={item.disabled}
          onClick={() => onChange?.(item.id)}
        >
          {item.label}
        </button>
      ))}
    </div>
  ),
}));

vi.mock('@/stores', () => ({
  useAuthStore: (
    selector: (state: {
      connectionStatus: string;
      managementKey: string;
      serverVersion: string;
      serverCommit: string;
    }) => unknown
  ) =>
    selector({
      connectionStatus: 'connected',
      managementKey: 'management-key',
      serverVersion: mocks.serverVersion,
      serverCommit: 'e2bff01',
    }),
  useNotificationStore: (
    selector: (state: {
      showNotification: typeof mocks.showNotification;
      showConfirmation: typeof mocks.showConfirmation;
    }) => unknown
  ) =>
    selector({
      showNotification: mocks.showNotification,
      showConfirmation: mocks.showConfirmation,
    }),
  useThemeStore: (selector: (state: { resolvedTheme: string }) => unknown) =>
    selector({ resolvedTheme: 'light' }),
  useConfigStore: {
    getState: () => ({
      clearCache: mocks.clearCache,
      fetchConfig: mocks.fetchGlobalConfig,
    }),
  },
  useUsageServiceStore: (
    selector: (state: { setUsageServiceConfig: typeof mocks.setUsageServiceConfig }) => unknown
  ) => selector({ setUsageServiceConfig: mocks.setUsageServiceConfig }),
}));

vi.mock('@/hooks/useVisualConfig', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useVisualConfig')>();
  return {
    useVisualConfig: (runtime?: Parameters<typeof actual.useVisualConfig>[0]) => {
      const realConfig = actual.useVisualConfig(runtime);
      if (mocks.useRealVisualConfig) return realConfig;
      return {
        visualValues: {
          apiKeysText: mocks.visualState.apiKeysText,
          redisUsageQueueRetentionSeconds: '60',
        },
        visualDirty: mocks.visualState.dirty,
        visualParseError: null,
        visualValidationErrors: {},
        visualHasPayloadValidationErrors: false,
        loadVisualValuesFromYaml: mocks.loadVisualValuesFromYaml,
        applyVisualChangesToYaml: mocks.applyVisualChangesToYaml,
        setVisualValues: mocks.setVisualValues,
        commitApiKeysText: mocks.commitApiKeysText,
      };
    },
  };
});

vi.mock('@/services/api/configFile', () => ({
  configFileApi: {
    fetchConfigYaml: mocks.fetchConfigYaml,
    saveConfigYaml: mocks.saveConfigYaml,
  },
}));

vi.mock('@/services/api/apiKeys', () => ({
  apiKeysApi: {
    list: mocks.apiKeysList,
    replace: mocks.apiKeysReplace,
    replaceValue: mocks.apiKeysReplaceValue,
    deleteValue: mocks.apiKeysDeleteValue,
  },
}));

vi.mock('@/services/api/usageService', () => ({
  getUsageServiceErrorCode: () => '',
  isUsageServiceId: (service?: string) => service === 'test-manager',
  normalizeUsageServiceBase: (value: string) => value,
  usageServiceApi: {
    getInfo: mocks.getInfo,
    getManagerConfig: mocks.getManagerConfig,
    saveManagerConfig: mocks.saveManagerConfig,
  },
}));

vi.mock('@/utils/connection', () => ({
  detectApiBaseFromLocation: () => 'http://panel.local',
}));

vi.mock('@/utils/quota/runtimeControls', () => ({
  loadRuntimeControls: vi.fn(async () => mocks.runtimeControls),
  readRuntimeControls: vi.fn(() => mocks.runtimeControls),
  writeRuntimeControls: vi.fn(async (next: typeof mocks.runtimeControls) => {
    mocks.runtimeControls = next;
  }),
}));

const { ConfigPage } = await import('./ConfigPage');

const INITIAL_YAML = 'api-keys:\n  - sk-old\n';
const LATEST_WITHOUT_OLD_KEY = 'api-keys: []\n';
const MANAGER_CONFIG_RESPONSE: ManagerConfigResponse = {
  config: {
    cpaConnection: {
      cpaBaseUrl: 'http://cpa.local:8317',
      managementKeyConfigured: true,
    },
    collector: {
      enabled: true,
      collectorMode: 'auto',
      queue: 'usage',
      popSide: 'right',
      batchSize: 100,
      pollIntervalMs: 500,
      queryLimit: 50000,
    },
    externalUsageService: {
      enabled: false,
      serviceBase: '',
    },
  },
  source: 'db',
  cpaUsage: {
    usageStatisticsEnabled: true,
    redisUsageQueueRetentionSeconds: 60,
  },
};

let renderer: ReactTestRenderer | null = null;
const originalLocalStorage = globalThis.localStorage;
const originalDocument = globalThis.document;

type ConfirmationOptions = {
  onConfirm: () => void | Promise<void>;
};

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

const createDeferred = <T,>(): Deferred<T> => {
  let resolve!: Deferred<T>['resolve'];
  let reject!: Deferred<T>['reject'];
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
};

const flush = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

const mountPage = async () => {
  await act(async () => {
    renderer = create(<ConfigPage />);
  });
  await flush();
  return renderer as ReactTestRenderer;
};

const click = async (testId: string) => {
  const target = renderer?.root.findByProps({ 'data-test': testId });
  if (!target) throw new Error(`Test target not found: ${testId}`);
  await act(async () => {
    await target.props.onClick();
  });
  await flush();
};

const clickTab = async (tab: string) => {
  const target = renderer?.root.findByProps({ 'data-tab': tab });
  if (!target) throw new Error(`Tab not found: ${tab}`);
  await act(async () => {
    await target.props.onClick();
  });
  await flush();
};

const startPendingSave = async () => {
  const target = renderer?.root.findByProps({ 'aria-label': 'config_management.save' });
  if (!target) throw new Error('Save button not found');
  let pending!: Promise<unknown>;
  await act(async () => {
    pending = target.props.onClick() as Promise<unknown>;
    await Promise.resolve();
  });
  await flush();
  return { pending };
};

const clickSave = async () => {
  const target = renderer?.root.findByProps({ 'aria-label': 'config_management.save' });
  if (!target) throw new Error('Save button not found');
  await act(async () => {
    await target.props.onClick();
  });
  await flush();
};

const getPendingConfirmation = (): ConfirmationOptions => {
  const call = mocks.showConfirmation.mock.calls[mocks.showConfirmation.mock.calls.length - 1];
  const options = call?.[0] as ConfirmationOptions | undefined;
  if (!options) throw new Error('Confirmation not found');
  return options;
};

const confirmPending = async () => {
  const confirmation = getPendingConfirmation();
  await act(async () => {
    await confirmation.onConfirm();
  });
  await flush();
};

const configureManagerMode = () => {
  mocks.getInfo.mockResolvedValue({ service: 'test-manager' });
  mocks.getManagerConfig.mockResolvedValue(MANAGER_CONFIG_RESPONSE);
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.useRealVisualConfig = false;
  mocks.serverVersion = 'v8.0.11';
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: () => null,
      setItem: vi.fn(),
    },
  });
  mocks.fetchConfigYaml.mockResolvedValue(INITIAL_YAML);
  mocks.saveConfigYaml.mockResolvedValue(undefined);
  mocks.apiKeysList.mockResolvedValue([]);
  mocks.apiKeysReplace.mockResolvedValue(undefined);
  mocks.apiKeysReplaceValue.mockResolvedValue(undefined);
  mocks.apiKeysDeleteValue.mockResolvedValue(undefined);
  mocks.apiKeyMutationErrors.length = 0;
  mocks.getInfo.mockRejectedValue(new Error('not a Manager Server panel'));
  mocks.getManagerConfig.mockResolvedValue(MANAGER_CONFIG_RESPONSE);
  mocks.saveManagerConfig.mockResolvedValue(MANAGER_CONFIG_RESPONSE);
  mocks.capturedApiKeyOperationStart = null;
  mocks.capturedApiKeyOperationEnd = null;
  mocks.loadVisualValuesFromYaml.mockReturnValue({ ok: true });
  mocks.applyVisualChangesToYaml.mockImplementation((yaml: string) => yaml);
  mocks.commitApiKeysText.mockImplementation((apiKeysText: string) => {
    mocks.visualState.apiKeysText = apiKeysText;
    mocks.visualState.dirty = false;
  });
  mocks.visualState.apiKeysText = 'sk-old';
  mocks.visualState.dirty = false;
  mocks.runtimeControls = {
    quotaRefreshIntervalMs: 3_600_000,
    quotaFetchedAtMs: 0,
    autoStartStopEnabled: false,
    autoStartStopIds: [],
    balanceTexts: {},
  };
  vi.stubGlobal('window', { location: { reload: mocks.reloadPage } });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: { body: {} },
  });
});

afterEach(() => {
  if (renderer) {
    act(() => renderer?.unmount());
    renderer = null;
  }
  vi.unstubAllGlobals();
  if (originalLocalStorage === undefined) {
    Reflect.deleteProperty(globalThis, 'localStorage');
  } else {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: originalLocalStorage,
    });
  }
  if (originalDocument === undefined) {
    Reflect.deleteProperty(globalThis, 'document');
  } else {
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: originalDocument,
    });
  }
});

describe('ConfigPage v8 API-key persistence with the real visual config hook', () => {
  it.each([
    { operation: 'create', expectedKeys: ['sk-old', 'sk-new'] },
    { operation: 'replace', expectedKeys: ['sk-new'] },
    { operation: 'delete', expectedKeys: [] },
  ])(
    'keeps client and upstream keys separate across $operation, reload, and save',
    async ({ operation, expectedKeys }) => {
      mocks.useRealVisualConfig = true;
      const initialConfig = {
        debug: false,
        access: { 'api-keys': ['sk-old'] },
        'api-keys': {
          gemini: [{ keys: [{ 'api-key': 'upstream-gemini' }] }],
        },
      };
      let serverConfig = structuredClone(initialConfig);
      mocks.fetchConfigYaml.mockImplementation(async () => stringifyYaml(serverConfig));
      mocks.saveConfigYaml.mockImplementation(async (yaml: string) => {
        serverConfig = parseYaml(yaml);
      });
      mocks.apiKeysList.mockImplementation(async () => [...serverConfig.access['api-keys']]);
      mocks.apiKeysReplace.mockImplementation(async (keys: string[]) => {
        serverConfig.access['api-keys'] = [...keys];
      });
      mocks.apiKeysReplaceValue.mockImplementation(async (oldKey: string, newKey: string) => {
        serverConfig.access['api-keys'] = serverConfig.access['api-keys'].map((key) =>
          key === oldKey ? newKey : key
        );
      });
      mocks.apiKeysDeleteValue.mockImplementation(async (key: string) => {
        serverConfig.access['api-keys'] = serverConfig.access['api-keys'].filter(
          (existing) => existing !== key
        );
      });
      const displayedKeys = () =>
        renderer?.root.findByProps({ 'data-test': 'api-keys' }).children.join('');

      await mountPage();
      expect(displayedKeys()).toBe('sk-old');
      expect(mocks.apiKeysList).not.toHaveBeenCalled();

      await click(`${operation}-key`);
      expect(mocks.apiKeyMutationErrors).toEqual([]);
      expect(displayedKeys()).toBe(expectedKeys.join('\n'));
      expect(mocks.saveConfigYaml).not.toHaveBeenCalled();
      if (operation === 'create') {
        expect(mocks.apiKeysReplace).toHaveBeenCalledWith(['sk-old', 'sk-new']);
      } else if (operation === 'replace') {
        expect(mocks.apiKeysReplaceValue).toHaveBeenCalledWith('sk-old', 'sk-new');
      } else {
        expect(mocks.apiKeysDeleteValue).toHaveBeenCalledWith('sk-old');
      }

      // A fresh mount must get the same list from YAML, not the canonical API response in memory.
      act(() => renderer?.unmount());
      await mountPage();
      expect(displayedKeys()).toBe(expectedKeys.join('\n'));

      await click('enable-debug');
      await clickSave();
      await click('confirm-save');

      expect(mocks.saveConfigYaml).toHaveBeenCalledTimes(1);
      expect(serverConfig).toEqual({
        access: { 'api-keys': expectedKeys },
        'api-keys': initialConfig['api-keys'],
        observability: { logs: { debug: true } },
      });
      expect(displayedKeys()).toBe(expectedKeys.join('\n'));
    }
  );
});

describe('ConfigPage CPA v8 visual persistence', () => {
  it('keeps quota refresh edits local until the visual save action', async () => {
    mocks.useRealVisualConfig = true;
    await mountPage();

    await click('change-quota');
    expect(mocks.runtimeControls.quotaRefreshIntervalMs).toBe(3_600_000);

    await clickSave();
    expect(mocks.runtimeControls.quotaRefreshIntervalMs).toBe(90 * 60_000);
    expect(mocks.saveConfigYaml).not.toHaveBeenCalled();
  });

  it('persists request retry through the canonical routing retry path', async () => {
    mocks.useRealVisualConfig = true;
    mocks.serverVersion = '8.0.77+1.11.0';
    let serverYaml = 'config-version: 8\nrouting:\n  retry:\n    request-retry: 4\n';
    mocks.fetchConfigYaml.mockImplementation(async () => serverYaml);
    mocks.saveConfigYaml.mockImplementation(async (yaml: string) => {
      serverYaml = yaml;
    });

    await mountPage();
    await click('change-request-retry');
    await clickSave();
    await click('confirm-save');

    const parsed = parseYaml(serverYaml, { merge: true }) as {
      routing?: { retry?: Record<string, unknown> };
    };
    expect(parsed.routing?.retry?.['request-retry']).toBe(-1);
    expect(parsed.routing?.retry?.['upstream-error-retry-limit']).toBeUndefined();
    expect(serverYaml).not.toContain('upstream-error-retry-limit');
  });

  it('rejects request retry -1 on a Core older than 8.0.77+1.11.0', async () => {
    mocks.useRealVisualConfig = true;
    mocks.serverVersion = '8.0.77+1.10.0';
    mocks.fetchConfigYaml.mockImplementation(
      async () => 'config-version: 8\nrouting:\n  retry:\n    request-retry: 4\n'
    );

    await mountPage();
    await click('change-request-retry');

    const saveButton = renderer?.root.findByProps({ 'aria-label': 'config_management.save' });
    expect(saveButton?.props.disabled).toBe(true);
    expect(mocks.saveConfigYaml).not.toHaveBeenCalled();
  });

  it('persists same-provider retries through the canonical routing retry path', async () => {
    mocks.useRealVisualConfig = true;
    mocks.serverVersion = '8.0.77+1.10.0';
    let serverYaml = 'config-version: 8\nrouting:\n  retry: {}\n';
    mocks.fetchConfigYaml.mockImplementation(async () => serverYaml);
    mocks.saveConfigYaml.mockImplementation(async (yaml: string) => {
      serverYaml = yaml;
    });

    await mountPage();
    await click('change-provider-transient-retries');
    await clickSave();
    await click('confirm-save');

    const parsed = parseYaml(serverYaml, { merge: true }) as {
      routing?: { retry?: Record<string, unknown> };
    };
    expect(parsed.routing?.retry?.['provider-transient-retries']).toBe(2);
    expect(parsed.routing?.retry?.['upstream-error-retry-limit']).toBeUndefined();
    expect(serverYaml).not.toContain('upstream-error-retry-limit');
  });

  it('leaves same-provider retries out of an untouched visual save', async () => {
    mocks.useRealVisualConfig = true;
    mocks.serverVersion = '8.0.77+1.10.0';
    let serverYaml = 'config-version: 8\nrouting:\n  retry: {}\n';
    mocks.fetchConfigYaml.mockImplementation(async () => serverYaml);
    mocks.saveConfigYaml.mockImplementation(async (yaml: string) => {
      serverYaml = yaml;
    });

    await mountPage();
    await click('enable-debug');
    await clickSave();
    await click('confirm-save');

    const parsed = parseYaml(serverYaml, { merge: true }) as {
      routing?: { retry?: Record<string, unknown> };
      observability?: { logs?: { debug?: boolean } };
    };
    expect(parsed.observability?.logs?.debug).toBe(true);
    expect(parsed.routing?.retry?.['provider-transient-retries']).toBeUndefined();
  });

  it('does not write same-provider retries when the connected Core is older', async () => {
    mocks.useRealVisualConfig = true;
    mocks.serverVersion = 'v8.0.11';
    const serverYaml = 'config-version: 8\nrouting:\n  retry: {}\n';
    mocks.fetchConfigYaml.mockImplementation(async () => serverYaml);

    await mountPage();
    await click('change-provider-transient-retries');
    await clickSave();

    expect(mocks.saveConfigYaml).not.toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith(
      'config_management.diff.no_changes',
      'info'
    );
    expect(serverYaml).not.toContain('provider-transient-retries');
  });

  it('persists the retry controls through min-retry-interval and leaves transient cooldown', async () => {
    mocks.useRealVisualConfig = true;
    mocks.serverVersion = '8.0.77+1.12.0';
    let serverYaml = [
      'config-version: 8',
      'routing:',
      '  retry:',
      '    max-retry-interval: 30',
      '  cooldown:',
      '    transient-error-cooldown-seconds: 60',
      '',
    ].join('\n');
    mocks.fetchConfigYaml.mockImplementation(async () => serverYaml);
    mocks.saveConfigYaml.mockImplementation(async (yaml: string) => {
      serverYaml = yaml;
    });

    await mountPage();
    await click('change-retry-controls');
    await clickSave();
    await click('confirm-save');

    const parsed = parseYaml(serverYaml, { merge: true }) as {
      routing?: { retry?: Record<string, unknown>; cooldown?: Record<string, unknown> };
    };
    expect(Object.keys(parsed.routing?.retry ?? {})).toEqual([
      'request-retry',
      'provider-transient-retries',
      'min-retry-interval',
      'max-retry-credentials',
    ]);
    expect(parsed.routing?.retry).toEqual({
      'request-retry': 2,
      'provider-transient-retries': 4,
      'min-retry-interval': 5,
      'max-retry-credentials': 3,
    });
    expect(parsed.routing?.cooldown?.['transient-error-cooldown-seconds']).toBe(60);
    expect(serverYaml.match(/transient-error-cooldown-seconds/g)).toEqual([
      'transient-error-cooldown-seconds',
    ]);
    expect(serverYaml).not.toContain('max-retry-interval');
    expect(serverYaml).not.toContain('upstream-error-retry-limit');
  });

  it('writes max-retry-interval when Core is older than the min-interval gate', async () => {
    mocks.useRealVisualConfig = true;
    mocks.serverVersion = '8.0.77+1.11.0';
    let serverYaml = [
      'config-version: 8',
      'routing:',
      '  retry:',
      '    max-retry-interval: 30',
      '',
    ].join('\n');
    mocks.fetchConfigYaml.mockImplementation(async () => serverYaml);
    mocks.saveConfigYaml.mockImplementation(async (yaml: string) => {
      serverYaml = yaml;
    });

    await mountPage();
    await click('change-min-retry-interval');
    await clickSave();
    await click('confirm-save');

    const parsed = parseYaml(serverYaml, { merge: true }) as {
      routing?: { retry?: Record<string, unknown> };
    };
    expect(parsed.routing?.retry?.['max-retry-interval']).toBe(5);
    expect(parsed.routing?.retry?.['min-retry-interval']).toBeUndefined();
    expect(serverYaml).not.toContain('transient-error-cooldown-seconds');
    expect(serverYaml).not.toContain('min-retry-interval');
  });

  it('disables save when same-provider retries are outside 0 to 20', async () => {
    mocks.useRealVisualConfig = true;
    mocks.serverVersion = '8.0.77+1.10.0';
    mocks.fetchConfigYaml.mockImplementation(
      async () => 'config-version: 8\nrouting:\n  retry: {}\n'
    );

    await mountPage();
    await click('change-provider-transient-retries-invalid');

    const saveButton = renderer?.root.findByProps({ 'aria-label': 'config_management.save' });
    expect(saveButton?.props.disabled).toBe(true);
    expect(mocks.saveConfigYaml).not.toHaveBeenCalled();
  });

  it('resolves merged commercial mode when deciding the restart warning', async () => {
    mocks.useRealVisualConfig = true;
    let serverYaml = [
      'defaults: &server',
      '  commercial-mode: false',
      'server:',
      '  <<: *server',
      '',
    ].join('\n');
    mocks.fetchConfigYaml.mockImplementation(async () => serverYaml);
    mocks.saveConfigYaml.mockImplementation(async (yaml: string) => {
      serverYaml = yaml;
    });

    await mountPage();
    await click('enable-commercial');
    await clickSave();
    await click('confirm-save');

    const effective = parseYaml(serverYaml, { merge: true }) as {
      server?: Record<string, unknown>;
    };
    expect(effective.server?.['commercial-mode']).toBe(true);
    expect(mocks.showNotification).toHaveBeenCalledWith(
      'notification.commercial_mode_restart_required',
      'warning'
    );
  });

  it('saves commercial mode to server.commercial-mode and emits the restart warning', async () => {
    mocks.useRealVisualConfig = true;
    let serverConfig: {
      'config-version': number;
      server: { 'commercial-mode': boolean };
    } = {
      'config-version': 8,
      server: { 'commercial-mode': false },
    };
    mocks.fetchConfigYaml.mockImplementation(async () => stringifyYaml(serverConfig));
    mocks.saveConfigYaml.mockImplementation(async (yaml: string) => {
      serverConfig = parseYaml(yaml) as typeof serverConfig;
    });

    await mountPage();
    await click('enable-commercial');
    await clickSave();
    await click('confirm-save');

    expect(serverConfig.server['commercial-mode']).toBe(true);
    expect(serverConfig).not.toHaveProperty('commercial-mode');
    expect(mocks.showNotification).toHaveBeenCalledWith(
      'notification.commercial_mode_restart_required',
      'warning'
    );
  });

  it('preserves the latest management secret during a visual save from a stale source draft', async () => {
    mocks.useRealVisualConfig = true;
    const oldYaml = [
      'config-version: 8',
      'management:',
      '  secret-key: old-secret',
      '  allow-remote: false',
      'upstream:',
      '  codex:',
      '    stream-bootstrap-timeout: 20s',
      '',
    ].join('\n');
    const latestYaml = oldYaml.replace('old-secret', 'latest-secret');
    let serverYaml = oldYaml;
    let savedYaml = '';
    mocks.fetchConfigYaml.mockImplementation(async () => serverYaml);
    mocks.saveConfigYaml.mockImplementation(async (yaml: string) => {
      savedYaml = yaml;
      serverYaml = yaml;
    });

    await mountPage();
    await clickTab('source');
    const sourceEditor = renderer?.root.findByProps({ 'data-test': 'source-editor' });
    await act(async () => {
      sourceEditor?.props.onChange({ target: { value: `${oldYaml}# source draft\n` } });
    });
    await flush();
    await clickTab('visual');

    serverYaml = latestYaml;
    await click('enable-debug');
    await clickSave();
    await click('confirm-save');

    expect(parseYaml(savedYaml).management['secret-key']).toBe('latest-secret');
  });
});

describe('ConfigPage API-key source snapshot safety', () => {
  it('marks Source stale and reports an unknown outcome when create PUT rejects', async () => {
    mocks.apiKeysList.mockResolvedValueOnce([]);
    mocks.apiKeysReplace.mockRejectedValueOnce(new Error('create response lost'));
    mocks.fetchConfigYaml
      .mockReset()
      .mockResolvedValueOnce(INITIAL_YAML)
      .mockResolvedValueOnce(LATEST_WITHOUT_OLD_KEY);
    await mountPage();

    await click('create-key');

    expect(mocks.apiKeysReplace).toHaveBeenCalledWith(['sk-new']);
    expect(mocks.apiKeysList).toHaveBeenCalledTimes(1);
    expect(mocks.commitApiKeysText).not.toHaveBeenCalled();
    expect(mocks.apiKeyMutationErrors).toHaveLength(1);
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).toBe(
      'api_key_mutation_outcome_unknown'
    );

    await clickTab('source');

    expect(mocks.fetchConfigYaml).toHaveBeenCalledTimes(2);
    expect(renderer?.root.findByProps({ 'data-tab': 'source' }).props['data-active']).toBe(true);
    expect(renderer?.root.findByProps({ 'data-test': 'source-editor' }).props.value).toBe(
      LATEST_WITHOUT_OLD_KEY
    );
  });

  it('keeps Source unavailable when create PUT rejects and the stale refresh also fails', async () => {
    mocks.apiKeysList.mockResolvedValueOnce([]);
    mocks.apiKeysReplace.mockRejectedValueOnce(new Error('create response lost'));
    mocks.fetchConfigYaml
      .mockReset()
      .mockResolvedValueOnce(INITIAL_YAML)
      .mockRejectedValueOnce(new Error('source refresh failed'));
    await mountPage();

    await click('create-key');
    await clickTab('source');

    expect(renderer?.root.findByProps({ 'data-tab': 'visual' }).props['data-active']).toBe(true);
    expect(renderer?.root.findAllByProps({ 'data-test': 'source-editor' })).toHaveLength(0);
    expect(mocks.saveConfigYaml).not.toHaveBeenCalled();
  });

  it('does not PUT when the create preflight response is malformed', async () => {
    mocks.apiKeysList.mockRejectedValueOnce(new Error('Invalid API key list response'));
    await mountPage();

    await click('create-key');

    expect(mocks.apiKeysList).toHaveBeenCalledTimes(1);
    expect(mocks.apiKeysReplace).not.toHaveBeenCalled();
    expect(mocks.apiKeysReplaceValue).not.toHaveBeenCalled();
    expect(mocks.apiKeysDeleteValue).not.toHaveBeenCalled();
    expect(mocks.commitApiKeysText).not.toHaveBeenCalled();
    expect(mocks.apiKeyMutationErrors).toHaveLength(1);
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).not.toBe(
      'api_key_mutation_outcome_unknown'
    );

    await clickTab('source');

    expect(mocks.fetchConfigYaml).toHaveBeenCalledTimes(1);
    expect(renderer?.root.findAllByProps({ 'data-test': 'source-editor' })).toHaveLength(1);
  });

  it('does not PATCH when the replace preflight response is malformed', async () => {
    mocks.apiKeysList.mockRejectedValueOnce(new Error('Invalid API key list response'));
    await mountPage();

    await click('replace-key');

    expect(mocks.apiKeysList).toHaveBeenCalledTimes(1);
    expect(mocks.apiKeysReplace).not.toHaveBeenCalled();
    expect(mocks.apiKeysReplaceValue).not.toHaveBeenCalled();
    expect(mocks.apiKeysDeleteValue).not.toHaveBeenCalled();
    expect(mocks.commitApiKeysText).not.toHaveBeenCalled();
    expect(mocks.apiKeyMutationErrors).toHaveLength(1);
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).not.toBe(
      'api_key_mutation_outcome_unknown'
    );

    await clickTab('source');

    expect(mocks.fetchConfigYaml).toHaveBeenCalledTimes(1);
    expect(renderer?.root.findAllByProps({ 'data-test': 'source-editor' })).toHaveLength(1);
  });

  it('marks Source stale and reports an unknown outcome when replace PATCH rejects', async () => {
    mocks.apiKeysList.mockResolvedValueOnce(['sk-old']);
    mocks.apiKeysReplaceValue.mockRejectedValueOnce(new Error('replace response lost'));
    mocks.fetchConfigYaml
      .mockReset()
      .mockResolvedValueOnce(INITIAL_YAML)
      .mockResolvedValueOnce(LATEST_WITHOUT_OLD_KEY);
    await mountPage();

    await click('replace-key');

    expect(mocks.apiKeysReplaceValue).toHaveBeenCalledWith('sk-old', 'sk-new');
    expect(mocks.apiKeysList).toHaveBeenCalledTimes(1);
    expect(mocks.commitApiKeysText).not.toHaveBeenCalled();
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).toBe(
      'api_key_mutation_outcome_unknown'
    );

    await clickTab('source');

    expect(mocks.fetchConfigYaml).toHaveBeenCalledTimes(2);
    expect(renderer?.root.findByProps({ 'data-tab': 'source' }).props['data-active']).toBe(true);
  });

  it('marks Source stale and reports an unknown outcome when delete rejects', async () => {
    mocks.apiKeysDeleteValue.mockRejectedValueOnce(new Error('delete response lost'));
    mocks.fetchConfigYaml
      .mockReset()
      .mockResolvedValueOnce(INITIAL_YAML)
      .mockResolvedValueOnce(LATEST_WITHOUT_OLD_KEY);
    await mountPage();

    await click('delete-key');

    expect(mocks.apiKeysDeleteValue).toHaveBeenCalledWith('sk-old');
    expect(mocks.commitApiKeysText).not.toHaveBeenCalled();
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).toBe(
      'api_key_mutation_outcome_unknown'
    );

    await clickTab('source');

    expect(mocks.fetchConfigYaml).toHaveBeenCalledTimes(2);
    expect(renderer?.root.findByProps({ 'data-tab': 'source' }).props['data-active']).toBe(true);
  });

  it('marks Source stale after delete succeeds but canonical key refresh fails', async () => {
    mocks.apiKeysList.mockRejectedValueOnce(new Error('canonical refresh failed'));
    mocks.fetchConfigYaml
      .mockResolvedValueOnce(INITIAL_YAML)
      .mockRejectedValueOnce(new Error('source refresh failed'));
    await mountPage();

    await click('delete-key');

    expect(mocks.apiKeysDeleteValue).toHaveBeenCalledWith('sk-old');
    expect(mocks.commitApiKeysText).not.toHaveBeenCalled();
    expect(mocks.apiKeyMutationErrors).toHaveLength(1);
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).toBe(
      'api_key_state_refresh_failed'
    );

    await clickTab('source');

    expect(mocks.fetchConfigYaml).toHaveBeenCalledTimes(2);
    expect(renderer?.root.findByProps({ 'data-tab': 'visual' }).props['data-active']).toBe(true);
    expect(renderer?.root.findAllByProps({ 'data-test': 'source-editor' })).toHaveLength(0);
    expect(mocks.saveConfigYaml).not.toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith('notification.refresh_failed', 'error');
  });

  it('keeps Source stale after a malformed post-write canonical response', async () => {
    mocks.apiKeysList
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('Invalid API key list response'));
    mocks.fetchConfigYaml
      .mockResolvedValueOnce(INITIAL_YAML)
      .mockRejectedValueOnce(new Error('source refresh failed'));
    await mountPage();

    await click('create-key');

    expect(mocks.apiKeysReplace).toHaveBeenCalledWith(['sk-new']);
    expect(mocks.commitApiKeysText).not.toHaveBeenCalled();
    expect(mocks.apiKeyMutationErrors).toHaveLength(1);
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).toBe(
      'api_key_state_refresh_failed'
    );

    await clickTab('source');

    expect(mocks.fetchConfigYaml).toHaveBeenCalledTimes(2);
    expect(renderer?.root.findByProps({ 'data-tab': 'visual' }).props['data-active']).toBe(true);
  });

  it('keeps Source stale and skips alias migration after replace canonical refresh fails', async () => {
    mocks.apiKeysList
      .mockResolvedValueOnce(['sk-old'])
      .mockRejectedValueOnce(new Error('canonical refresh failed'));
    mocks.fetchConfigYaml
      .mockResolvedValueOnce(INITIAL_YAML)
      .mockRejectedValueOnce(new Error('source refresh failed'));
    await mountPage();

    await click('replace-key');

    expect(mocks.apiKeysReplaceValue).toHaveBeenCalledWith('sk-old', 'sk-new');
    expect(mocks.commitApiKeysText).not.toHaveBeenCalled();
    expect(mocks.apiKeyMutationErrors).toHaveLength(1);
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).toBe(
      'api_key_state_refresh_failed'
    );

    await clickTab('source');

    expect(mocks.fetchConfigYaml).toHaveBeenCalledTimes(2);
    expect(renderer?.root.findByProps({ 'data-tab': 'visual' }).props['data-active']).toBe(true);
  });

  it('keeps a successful API-key commit when the source snapshot refresh fails', async () => {
    mocks.fetchConfigYaml
      .mockReset()
      .mockResolvedValueOnce(INITIAL_YAML)
      .mockRejectedValueOnce(new Error('snapshot refresh failed'));
    mocks.apiKeysList.mockResolvedValueOnce([]).mockResolvedValueOnce(['sk-new']);
    mocks.visualState.dirty = true;
    await mountPage();

    await click('create-key');

    expect(mocks.apiKeysReplace).toHaveBeenCalledWith(['sk-new']);
    expect(mocks.commitApiKeysText).toHaveBeenCalledWith('sk-new');
    expect(mocks.visualState.dirty).toBe(false);
    expect(mocks.saveConfigYaml).not.toHaveBeenCalled();
  });

  it('keeps the Visual tab and does not show the stale source buffer when refresh fails', async () => {
    mocks.fetchConfigYaml
      .mockReset()
      .mockResolvedValueOnce(INITIAL_YAML)
      .mockRejectedValueOnce(new Error('snapshot refresh failed'))
      .mockRejectedValueOnce(new Error('source refresh failed'));
    mocks.apiKeysList.mockResolvedValueOnce([]).mockResolvedValueOnce(['sk-new']);
    await mountPage();

    await click('create-key');
    await clickTab('source');

    expect(renderer?.root.findByProps({ 'data-tab': 'visual' }).props['data-active']).toBe(true);
    expect(renderer?.root.findAllByProps({ 'data-test': 'source-editor' })).toHaveLength(0);
    expect(mocks.showNotification).toHaveBeenCalledWith('notification.refresh_failed', 'error');
  });

  it('reloads the latest YAML before opening Source after a stale snapshot', async () => {
    mocks.fetchConfigYaml
      .mockReset()
      .mockResolvedValueOnce(INITIAL_YAML)
      .mockRejectedValueOnce(new Error('snapshot refresh failed'))
      .mockResolvedValueOnce(LATEST_WITHOUT_OLD_KEY);
    mocks.apiKeysList.mockResolvedValueOnce([]).mockResolvedValueOnce(['sk-new']);
    await mountPage();

    await click('create-key');
    await clickTab('source');

    const sourceEditor = renderer?.root.findByProps({ 'data-test': 'source-editor' });
    expect(sourceEditor?.props.value).toBe(LATEST_WITHOUT_OLD_KEY);
    expect(renderer?.root.findByProps({ 'data-tab': 'source' }).props['data-active']).toBe(true);
  });
});

describe('ConfigPage API-key replace preflight', () => {
  it('commits the canonical list when create preflight finds a duplicate', async () => {
    mocks.apiKeysList.mockResolvedValueOnce(['sk-new']);
    await mountPage();

    await click('create-key');

    expect(mocks.apiKeysReplace).not.toHaveBeenCalled();
    expect(mocks.commitApiKeysText).toHaveBeenCalledWith('sk-new');
    expect(mocks.apiKeyMutationErrors).toHaveLength(1);
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).toBe(
      'api_key_duplicate'
    );
  });

  it('does not PATCH a stale old key and commits the canonical list', async () => {
    mocks.apiKeysList.mockResolvedValueOnce(['sk-other']);
    await mountPage();

    await click('replace-key');

    expect(mocks.apiKeysReplaceValue).not.toHaveBeenCalled();
    expect(mocks.commitApiKeysText).toHaveBeenCalledWith('sk-other');
    expect(mocks.showNotification).not.toHaveBeenCalledWith(
      'notification.save_failed',
      expect.anything()
    );
  });

  it('does not PATCH and commits the canonical list when the replacement key already exists', async () => {
    mocks.apiKeysList.mockResolvedValueOnce(['sk-old', 'sk-new']);
    await mountPage();

    await click('replace-key');

    expect(mocks.apiKeysReplaceValue).not.toHaveBeenCalled();
    expect(mocks.commitApiKeysText).toHaveBeenCalledWith('sk-old\nsk-new');
    expect(mocks.apiKeyMutationErrors).toHaveLength(1);
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).toBe(
      'api_key_duplicate'
    );
  });

  it('orders normal replace as preflight GET, PATCH, canonical GET', async () => {
    const events: string[] = [];
    mocks.apiKeysList.mockImplementation(async () => {
      events.push('get');
      return events.filter((event) => event === 'get').length === 1 ? ['sk-old'] : ['sk-new'];
    });
    mocks.apiKeysReplaceValue.mockImplementation(async () => {
      events.push('patch');
    });
    await mountPage();

    await click('replace-key');

    expect(events).toEqual(['get', 'patch', 'get']);
    expect(mocks.apiKeysReplaceValue).toHaveBeenCalledWith('sk-old', 'sk-new');
  });

  it('sends the raw canonical old key when replacing a whitespace-padded entry', async () => {
    mocks.apiKeysList.mockResolvedValueOnce(['  sk-old  ']).mockResolvedValueOnce(['sk-new']);
    await mountPage();

    await click('replace-key');

    expect(mocks.apiKeysReplaceValue).toHaveBeenCalledWith('  sk-old  ', 'sk-new');
  });

  it('does not PATCH when the old runtime identity is canonically ambiguous', async () => {
    mocks.apiKeysList.mockResolvedValueOnce(['sk-old', '  sk-old  ']);
    await mountPage();

    await click('replace-key');

    expect(mocks.apiKeysReplaceValue).not.toHaveBeenCalled();
    expect(mocks.commitApiKeysText).toHaveBeenCalledWith('sk-old\n  sk-old  ');
    expect(mocks.apiKeyMutationErrors).toHaveLength(1);
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).toBe(
      'api_key_ambiguous'
    );

    const fetchCallsAfterPreflight = mocks.fetchConfigYaml.mock.calls.length;
    await clickTab('source');
    expect(mocks.fetchConfigYaml).toHaveBeenCalledTimes(fetchCallsAfterPreflight);
  });

  it('does not PATCH when the new runtime identity already exists with whitespace', async () => {
    mocks.apiKeysList.mockResolvedValueOnce(['sk-old', '  sk-new  ']);
    await mountPage();

    await click('replace-key');

    expect(mocks.apiKeysReplaceValue).not.toHaveBeenCalled();
    expect(mocks.commitApiKeysText).toHaveBeenCalledWith('sk-old\n  sk-new  ');
    expect(mocks.apiKeyMutationErrors).toHaveLength(1);
    expect((mocks.apiKeyMutationErrors[0] as Error & { code?: string }).code).toBe(
      'api_key_duplicate'
    );
  });
});

describe('ConfigPage Manager/API-key operation lock', () => {
  it('blocks switching CPA bases while Visual config has unsaved changes', async () => {
    configureManagerMode();
    mocks.visualState.dirty = true;
    await mountPage();
    await clickTab('manager');

    await click('manager-change-cpa');
    await clickSave();

    expect(mocks.saveManagerConfig).not.toHaveBeenCalled();
    expect(mocks.reloadPage).not.toHaveBeenCalled();
    expect(mocks.showConfirmation).not.toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith(
      'config_management.manager.cpa_switch_unsaved_config',
      'warning'
    );
  });

  it('blocks switching CPA bases while Source has unsaved changes', async () => {
    configureManagerMode();
    await mountPage();
    await clickTab('source');

    const sourceEditor = renderer?.root.findByProps({ 'data-test': 'source-editor' });
    if (!sourceEditor) throw new Error('Source editor not found');
    act(() => {
      sourceEditor.props.onChange({ target: { value: `${INITIAL_YAML}# unsaved draft\n` } });
    });

    await clickTab('manager');
    await click('manager-change-cpa');
    await clickSave();

    expect(mocks.saveManagerConfig).not.toHaveBeenCalled();
    expect(mocks.reloadPage).not.toHaveBeenCalled();
    expect(mocks.showConfirmation).not.toHaveBeenCalled();
    expect(mocks.showNotification).toHaveBeenCalledWith(
      'config_management.manager.cpa_switch_unsaved_config',
      'warning'
    );
  });

  it('reloads once after a successful CPA base switch', async () => {
    configureManagerMode();
    await mountPage();
    await clickTab('manager');
    await click('manager-change-cpa');

    const saveDeferred = createDeferred<ManagerConfigResponse>();
    mocks.saveManagerConfig.mockReturnValueOnce(saveDeferred.promise);
    await clickSave();

    expect(mocks.showConfirmation).toHaveBeenCalledTimes(1);
    expect(mocks.saveManagerConfig).not.toHaveBeenCalled();
    const confirmation = getPendingConfirmation();
    let savePromise!: Promise<void>;
    await act(async () => {
      savePromise = confirmation.onConfirm() as Promise<void>;
      await Promise.resolve();
    });
    await flush();

    expect(mocks.saveManagerConfig).toHaveBeenCalledTimes(1);
    expect(mocks.reloadPage).not.toHaveBeenCalled();

    saveDeferred.resolve(MANAGER_CONFIG_RESPONSE);
    await act(async () => {
      await savePromise;
    });
    await flush();

    expect(mocks.reloadPage).toHaveBeenCalledTimes(1);
  });

  it('reloads after a CPA base save request fails', async () => {
    configureManagerMode();
    await mountPage();
    await clickTab('manager');
    await click('manager-change-cpa');
    mocks.saveManagerConfig.mockRejectedValueOnce(new Error('CPA switch failed'));
    await clickSave();

    const confirmation = getPendingConfirmation();
    await act(async () => {
      await confirmation.onConfirm();
    });
    await flush();

    expect(mocks.reloadPage).toHaveBeenCalledTimes(1);
  });

  it('does not reload for a Management Key-only save', async () => {
    configureManagerMode();
    await mountPage();
    await clickTab('manager');
    await click('manager-change-key');
    await clickSave();
    await confirmPending();

    expect(mocks.saveManagerConfig).toHaveBeenCalledTimes(1);
    expect(mocks.reloadPage).not.toHaveBeenCalled();
  });

  it('does not reload when a Management Key-only save request fails', async () => {
    configureManagerMode();
    await mountPage();
    await clickTab('manager');
    await click('manager-change-key');
    mocks.saveManagerConfig.mockRejectedValueOnce(new Error('Management Key rejected'));
    await clickSave();

    const confirmation = getPendingConfirmation();
    await act(async () => {
      await expect(confirmation.onConfirm()).rejects.toThrow('Management Key rejected');
    });
    await flush();

    expect(mocks.reloadPage).not.toHaveBeenCalled();
  });

  it('blocks API-key operation and tab changes while Manager Save is pending', async () => {
    configureManagerMode();
    await mountPage();
    await clickTab('manager');
    await click('manager-dirty');

    const saveDeferred = createDeferred<ManagerConfigResponse>();
    mocks.saveManagerConfig.mockReturnValueOnce(saveDeferred.promise);
    const { pending: savePromise } = await startPendingSave();

    expect(renderer?.root.findByProps({ 'data-tab': 'visual' }).props.disabled).toBe(true);
    expect(renderer?.root.findByProps({ 'data-tab': 'source' }).props.disabled).toBe(true);
    expect(renderer?.root.findByProps({ 'data-tab': 'manager' }).props.disabled).toBe(true);
    expect(renderer?.root.findByProps({ 'data-tab': 'manager' }).props['data-active']).toBe(true);

    expect(mocks.capturedApiKeyOperationStart).toEqual(expect.any(Function));
    expect(() => mocks.capturedApiKeyOperationStart!()).toThrow();
    expect(mocks.apiKeysList).not.toHaveBeenCalled();
    expect(mocks.apiKeysReplace).not.toHaveBeenCalled();
    expect(mocks.apiKeysReplaceValue).not.toHaveBeenCalled();
    expect(mocks.apiKeysDeleteValue).not.toHaveBeenCalled();

    saveDeferred.resolve(MANAGER_CONFIG_RESPONSE);
    await act(async () => {
      await savePromise;
    });
    await flush();

    expect(renderer?.root.findByProps({ 'data-tab': 'visual' }).props.disabled).toBe(false);
  });

  it('blocks Manager Save while an API-key operation is in flight', async () => {
    configureManagerMode();
    await mountPage();
    await clickTab('manager');
    await click('manager-dirty');

    expect(mocks.capturedApiKeyOperationStart).toEqual(expect.any(Function));
    act(() => {
      mocks.capturedApiKeyOperationStart!();
    });
    await flush();

    await clickSave();

    expect(mocks.saveManagerConfig).not.toHaveBeenCalled();

    expect(mocks.capturedApiKeyOperationEnd).toEqual(expect.any(Function));
    act(() => {
      mocks.capturedApiKeyOperationEnd!();
    });
    await flush();
  });

  it('releases the Manager Save lock after a successful request', async () => {
    configureManagerMode();
    await mountPage();
    await clickTab('manager');
    await click('manager-dirty');

    const saveDeferred = createDeferred<ManagerConfigResponse>();
    mocks.saveManagerConfig.mockReturnValueOnce(saveDeferred.promise);
    const { pending: savePromise } = await startPendingSave();

    saveDeferred.resolve(MANAGER_CONFIG_RESPONSE);
    await act(async () => {
      await savePromise;
    });
    await flush();

    await clickTab('visual');
    await click('create-key');

    expect(mocks.apiKeysList).toHaveBeenCalled();
    expect(mocks.apiKeysReplace).toHaveBeenCalledWith(['sk-new']);
    expect(mocks.reloadPage).not.toHaveBeenCalled();
  });

  it('releases the Manager Save lock after a failed request', async () => {
    configureManagerMode();
    await mountPage();
    await clickTab('manager');
    await click('manager-dirty');

    const saveDeferred = createDeferred<ManagerConfigResponse>();
    mocks.saveManagerConfig.mockReturnValueOnce(saveDeferred.promise);
    const { pending: savePromise } = await startPendingSave();

    saveDeferred.reject(new Error('Manager save failed'));
    await act(async () => {
      await savePromise;
    });
    await flush();

    await clickTab('visual');
    await click('create-key');

    expect(mocks.apiKeysList).toHaveBeenCalled();
    expect(mocks.apiKeysReplace).toHaveBeenCalledWith(['sk-new']);
  });
});
