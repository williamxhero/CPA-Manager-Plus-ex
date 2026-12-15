/* fork-requirement: CPAMP-25 */

import { useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthFileItem } from '@/types';
import type { AuthFileModelItem } from '@/features/authFiles/constants';
import { useAuthFilesModels, type UseAuthFilesModelsResult } from './useAuthFilesModels';

const { mocks } = vi.hoisted(() => ({
  mocks: {
    getModelsForAuthFile: vi.fn(),
    refreshModelsForAuthFile: vi.fn(),
    getModelDefinitions: vi.fn(),
    showNotification: vi.fn(),
    t: (key: string, options?: { message?: string }) =>
      options?.message ? `${key}:${options.message}` : key,
  },
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: mocks.t }),
}));

vi.mock('@/services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/api')>();
  return {
    ...actual,
    authFilesApi: {
      ...actual.authFilesApi,
      getModelsForAuthFile: mocks.getModelsForAuthFile,
      refreshModelsForAuthFile: mocks.refreshModelsForAuthFile,
      getModelDefinitions: mocks.getModelDefinitions,
    },
  };
});

vi.mock('@/stores', () => ({
  useNotificationStore: (
    selector: (state: { showNotification: typeof mocks.showNotification }) => unknown
  ) => selector({ showNotification: mocks.showNotification }),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const file = {
  name: 'shared.json',
  id: 'runtime-codex-1',
  type: 'codex',
  provider: 'codex',
  authIndex: 'auth-1',
  account: 'codex@example.com',
} as AuthFileItem;

describe('useAuthFilesModels', () => {
  let renderer: ReactTestRenderer | null = null;
  let latest: UseAuthFilesModelsResult | null = null;

  function Harness({ connectionKey = 'connection-a' }: { connectionKey?: string }) {
    const result = useAuthFilesModels({ connectionKey });
    useEffect(() => {
      latest = result;
    }, [result]);
    return null;
  }

  beforeEach(() => {
    latest = null;
    renderer = null;
    mocks.getModelsForAuthFile.mockReset();
    mocks.refreshModelsForAuthFile.mockReset();
    mocks.getModelDefinitions.mockReset();
    mocks.showNotification.mockReset();
    mocks.getModelsForAuthFile.mockResolvedValue([{ id: 'gpt-5-codex' }]);
    mocks.refreshModelsForAuthFile.mockResolvedValue([{ id: 'gpt-5-codex' }]);
    mocks.getModelDefinitions.mockResolvedValue([{ id: 'gpt-5-codex' }, { id: 'gpt-5-mini' }]);
  });

  afterEach(() => {
    act(() => renderer?.unmount());
  });

  const mount = async (connectionKey = 'connection-a') => {
    await act(async () => {
      renderer = create(<Harness connectionKey={connectionKey} />);
      await Promise.resolve();
    });
  };

  it('supersedes an old model read when Core publishes the selected credential models', async () => {
    await mount();
    let resolveOld!: (models: AuthFileModelItem[]) => void;
    mocks.getModelsForAuthFile.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOld = resolve;
      })
    );
    let oldRead!: Promise<void>;
    await act(async () => {
      oldRead = latest!.showModels(file);
    });
    mocks.getModelsForAuthFile.mockResolvedValueOnce([{ id: 'new-model' }]);
    await act(async () => {
      latest!.invalidateModels(file, 'success');
    });
    await act(async () => {
      resolveOld([{ id: 'old-model' }]);
      await oldRead;
    });
    expect(latest?.modelsList).toEqual([{ id: 'new-model' }]);
    expect(mocks.getModelsForAuthFile).toHaveBeenCalledTimes(2);
  });

  it('reloads the selected models on the next open without invalidating another auth', async () => {
    await mount();
    const other = { ...file, id: 'another-runtime', authIndex: 'auth-2' };
    await act(async () => {
      await latest!.showModels(file);
      await latest!.showModels(other);
    });
    await act(async () => {
      latest!.invalidateModels(file, 'success', false);
    });
    await act(async () => {
      await latest!.showModels(other);
    });
    expect(mocks.getModelsForAuthFile).toHaveBeenCalledTimes(2);
    mocks.getModelsForAuthFile.mockResolvedValueOnce([{ id: 'new-model' }]);
    await act(async () => {
      await latest!.showModels(file);
    });
    expect(mocks.getModelsForAuthFile).toHaveBeenCalledTimes(3);
    expect(latest?.modelsList).toEqual([{ id: 'new-model' }]);
  });

  it('keeps known models and marks provider refresh as not updated instead of showing an empty catalog', async () => {
    await mount();
    await act(async () => {
      await latest!.showModels(file);
    });
    await act(async () => {
      latest!.invalidateModels(file, 'not_updated');
    });
    expect(latest?.modelsList).toEqual([{ id: 'gpt-5-codex' }]);
    expect(latest?.modelsError).toBe('not_updated');
    expect(mocks.getModelsForAuthFile).toHaveBeenCalledTimes(1);
    mocks.getModelsForAuthFile.mockResolvedValueOnce([]);
    await act(async () => {
      await latest!.refreshModels(file);
    });
    expect(latest?.modelsList).toEqual([{ id: 'gpt-5-codex' }]);
    expect(latest?.modelsError).toBe('not_updated');
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  it('loads models by runtime identity and caches provider definitions', async () => {
    await mount();

    await act(async () => {
      await latest?.showModels(file);
    });

    expect(mocks.getModelsForAuthFile).toHaveBeenCalledWith('runtime-codex-1');
    expect(mocks.getModelDefinitions).toHaveBeenCalledWith('codex');
    expect(latest?.modelsList).toEqual([{ id: 'gpt-5-codex' }]);
    expect(latest?.modelDefinitions).toEqual([{ id: 'gpt-5-codex' }, { id: 'gpt-5-mini' }]);
    expect(mocks.showNotification).not.toHaveBeenCalled();

    await act(async () => {
      await latest?.showModels(file);
    });

    expect(mocks.getModelsForAuthFile).toHaveBeenCalledTimes(1);
    expect(mocks.getModelDefinitions).toHaveBeenCalledTimes(1);
  });

  it('force refreshes both runtime models and definitions', async () => {
    await mount();
    await act(async () => {
      await latest?.showModels(file);
    });

    mocks.getModelsForAuthFile.mockResolvedValueOnce([{ id: 'gpt-5-mini' }]);
    mocks.getModelDefinitions.mockResolvedValueOnce([{ id: 'gpt-5-mini' }]);
    await act(async () => {
      await latest?.refreshModels(file);
    });

    expect(mocks.getModelsForAuthFile).toHaveBeenCalledTimes(2);
    expect(mocks.getModelDefinitions).toHaveBeenCalledTimes(2);
    expect(latest?.modelsList).toEqual([{ id: 'gpt-5-mini' }]);
    expect(latest?.modelDefinitions).toEqual([{ id: 'gpt-5-mini' }]);
    expect(mocks.showNotification).toHaveBeenCalledWith(
      'auth_files.models_refresh_success',
      'success'
    );
  });

  it.each(['qwen', 'opencode-go'])('publishes a %s catalog with an explicit refresh post and no fallback read', async (provider) => {
    const qwenFile = {
      ...file,
      id: 'runtime-qwen-1',
      type: provider,
      provider,
      authIndex: 'auth-qwen-1',
    } as AuthFileItem;
    mocks.getModelsForAuthFile.mockResolvedValueOnce([{ id: 'qwen3-coder-plus' }]);
    mocks.refreshModelsForAuthFile.mockResolvedValueOnce([{ id: 'qwen3.6-plus' }]);
    await mount();

    await act(async () => {
      await latest?.showModels(qwenFile);
    });

    expect(mocks.getModelsForAuthFile).toHaveBeenCalledTimes(1);
    expect(mocks.refreshModelsForAuthFile).not.toHaveBeenCalled();

    await act(async () => {
      await latest?.refreshModels(qwenFile);
    });

    expect(mocks.refreshModelsForAuthFile).toHaveBeenCalledWith('runtime-qwen-1');
    expect(mocks.getModelsForAuthFile).toHaveBeenCalledTimes(1);
    expect(mocks.getModelDefinitions).not.toHaveBeenCalled();
    expect(latest?.modelDefinitions).toEqual([]);
    expect(latest?.modelsList).toEqual([{ id: 'qwen3.6-plus' }]);
    expect(mocks.showNotification).toHaveBeenCalledWith(
      'auth_files.models_refresh_success',
      'success'
    );
  });

  it('reports an empty Qwen refresh without claiming models are available', async () => {
    const qwenFile = { ...file, type: 'qwen', provider: 'qwen' };
    mocks.getModelsForAuthFile.mockResolvedValueOnce([{ id: 'qwen-cached' }]);
    mocks.refreshModelsForAuthFile.mockResolvedValueOnce([]);
    await mount();

    await act(async () => {
      await latest?.showModels(qwenFile);
      await latest?.refreshModels(qwenFile);
    });

    expect(latest?.modelsList).toEqual([]);
    expect(mocks.showNotification).toHaveBeenCalledExactlyOnceWith(
      'auth_files.models_empty',
      'warning'
    );
  });

  it('marks cached Qwen models stale after discovery fails and replaces them on retry', async () => {
    const qwenFile = { ...file, type: 'qwen', provider: 'qwen' };
    mocks.getModelsForAuthFile.mockResolvedValueOnce([{ id: 'qwen-cached' }]);
    mocks.refreshModelsForAuthFile
      .mockRejectedValueOnce(
        Object.assign(new Error('selected_model_refresh_failed'), { status: 502 })
      )
      .mockResolvedValueOnce([{ id: 'qwen-fresh' }]);
    await mount();

    await act(async () => {
      await latest?.showModels(qwenFile);
      await latest?.refreshModels(qwenFile);
    });

    expect(latest?.modelsList).toEqual([{ id: 'qwen-cached' }]);
    expect(latest?.modelsError).toBe('not_updated');
    expect(mocks.showNotification).not.toHaveBeenCalledWith(
      'auth_files.models_refresh_success',
      'success'
    );

    await act(async () => {
      await latest?.refreshModels(qwenFile);
    });

    expect(latest?.modelsList).toEqual([{ id: 'qwen-fresh' }]);
    expect(latest?.modelsError).toBeNull();
    expect(mocks.showNotification).toHaveBeenCalledWith(
      'auth_files.models_refresh_success',
      'success'
    );
  });

  it('surfaces an absent Qwen refresh endpoint without a fallback read or fake success', async () => {
    const qwenFile = {
      ...file,
      id: 'runtime-qwen-1',
      type: 'qwen',
      provider: 'qwen',
      authIndex: 'auth-qwen-1',
    } as AuthFileItem;
    mocks.getModelsForAuthFile.mockResolvedValueOnce([{ id: 'qwen3-coder-plus' }]);
    mocks.refreshModelsForAuthFile.mockRejectedValueOnce(
      Object.assign(new Error('Request failed with status code 405'), { status: 405 })
    );
    await mount();

    await act(async () => {
      await latest?.showModels(qwenFile);
    });
    mocks.showNotification.mockReset();

    await act(async () => {
      await latest?.refreshModels(qwenFile);
    });

    expect(mocks.getModelsForAuthFile).toHaveBeenCalledTimes(1);
    expect(latest?.modelsError).toBe('refresh_unsupported');
    expect(latest?.modelsList).toEqual([{ id: 'qwen3-coder-plus' }]);
    expect(mocks.showNotification).not.toHaveBeenCalledWith(
      'auth_files.models_refresh_success',
      'success'
    );
    expect(mocks.showNotification).not.toHaveBeenCalledWith(
      expect.stringContaining('notification.load_failed'),
      'error'
    );
  });

  it('maps the machine-readable 409 refusal onto the unsupported refresh state', async () => {
    const qwenFile = {
      ...file,
      id: 'runtime-qwen-1',
      type: 'qwen',
      provider: 'qwen',
      authIndex: 'auth-qwen-1',
    } as AuthFileItem;
    mocks.getModelsForAuthFile.mockResolvedValueOnce([{ id: 'qwen3-coder-plus' }]);
    // Core refuses with 409 and a stable code, while the relayed message text is generic.
    mocks.refreshModelsForAuthFile.mockRejectedValueOnce(
      Object.assign(new Error('Request failed with status code 409'), {
        status: 409,
        details: { error: { code: 'selected_model_refresh_unsupported' } },
      })
    );
    await mount();

    await act(async () => {
      await latest?.showModels(qwenFile);
    });
    mocks.showNotification.mockReset();

    await act(async () => {
      await latest?.refreshModels(qwenFile);
    });

    expect(latest?.modelsError).toBe('refresh_unsupported');
    expect(latest?.modelsList).toEqual([{ id: 'qwen3-coder-plus' }]);
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  it('keeps a 409 without the unsupported code as a plain failure', async () => {
    const qwenFile = {
      ...file,
      id: 'runtime-qwen-1',
      type: 'qwen',
      provider: 'qwen',
      authIndex: 'auth-qwen-1',
    } as AuthFileItem;
    mocks.getModelsForAuthFile.mockResolvedValueOnce([{ id: 'qwen3-coder-plus' }]);
    mocks.refreshModelsForAuthFile.mockRejectedValueOnce(
      Object.assign(new Error('Request failed with status code 409'), {
        status: 409,
        details: { error: { code: 'credential_quota_exhausted' } },
      })
    );
    await mount();

    await act(async () => {
      await latest?.showModels(qwenFile);
    });
    mocks.showNotification.mockReset();

    await act(async () => {
      await latest?.refreshModels(qwenFile);
    });

    expect(latest?.modelsError).toBe('failed');
    expect(mocks.showNotification).toHaveBeenCalledWith(
      expect.stringContaining('notification.load_failed'),
      'error'
    );
  });

  it('only marks an explicit refresh as refreshing', async () => {
    let resolveInitial!: (models: AuthFileModelItem[]) => void;
    const initialPromise = new Promise<AuthFileModelItem[]>((resolve) => {
      resolveInitial = resolve;
    });
    mocks.getModelsForAuthFile.mockReturnValueOnce(initialPromise);

    await mount();
    let initialRequest!: Promise<void>;
    await act(async () => {
      initialRequest = latest!.showModels(file);
      await Promise.resolve();
    });

    expect(latest?.modelsLoading).toBe(true);
    expect(latest?.modelsRefreshing).toBe(false);

    await act(async () => {
      resolveInitial([{ id: 'gpt-5-codex' }]);
      await initialRequest;
    });

    let resolveRefresh!: (models: AuthFileModelItem[]) => void;
    const refreshPromise = new Promise<AuthFileModelItem[]>((resolve) => {
      resolveRefresh = resolve;
    });
    mocks.getModelsForAuthFile.mockReturnValueOnce(refreshPromise);

    let refreshRequest!: Promise<void>;
    await act(async () => {
      refreshRequest = latest!.refreshModels(file);
      await Promise.resolve();
    });

    expect(latest?.modelsLoading).toBe(true);
    expect(latest?.modelsRefreshing).toBe(true);

    await act(async () => {
      resolveRefresh([{ id: 'gpt-5-mini' }]);
      await refreshRequest;
    });

    expect(latest?.modelsRefreshing).toBe(false);
  });

  it('keeps last-known model data visible when a force refresh fails', async () => {
    await mount();
    await act(async () => {
      await latest?.showModels(file);
    });

    mocks.getModelsForAuthFile.mockRejectedValueOnce(new Error('runtime unavailable'));
    mocks.getModelDefinitions.mockRejectedValueOnce(new Error('definitions unavailable'));
    await act(async () => {
      await latest?.refreshModels(file);
    });

    expect(latest?.modelsList).toEqual([{ id: 'gpt-5-codex' }]);
    expect(latest?.modelDefinitions).toEqual([{ id: 'gpt-5-codex' }, { id: 'gpt-5-mini' }]);
    expect(latest?.modelsError).toBe('failed');
    expect(latest?.modelDefinitionsError).toBe('failed');
    expect(mocks.showNotification).toHaveBeenCalledWith(
      expect.stringContaining('notification.load_failed'),
      'error'
    );
    expect(mocks.showNotification).not.toHaveBeenCalledWith(
      'auth_files.models_refresh_success',
      'success'
    );
    expect(latest?.modelsSelectionKey).toBe('shared.json\u0000auth-1');
  });

  it('refreshes the currently open credential when no item is supplied', async () => {
    await mount();
    await act(async () => {
      await latest?.showModels(file);
      await latest?.refreshModels();
    });

    expect(mocks.getModelsForAuthFile).toHaveBeenCalledTimes(2);
    expect(mocks.getModelsForAuthFile).toHaveBeenLastCalledWith('runtime-codex-1');
  });

  it('uses the Gemini definition channel for gemini-cli runtime credentials', async () => {
    const geminiFile = {
      ...file,
      id: 'runtime-gemini-1',
      type: 'gemini-cli',
      provider: 'gemini-cli',
    } as AuthFileItem;
    await mount();

    await act(async () => {
      await latest?.showModels(geminiFile);
    });

    expect(mocks.getModelsForAuthFile).toHaveBeenCalledWith('runtime-gemini-1');
    expect(mocks.getModelDefinitions).toHaveBeenCalledWith('gemini');
    expect(latest?.modelsFileType).toBe('gemini-cli');
  });

  it('keeps shared-file runtime identities in separate cache entries', async () => {
    const second = { ...file, id: 'runtime-codex-2', authIndex: 'auth-2' } as AuthFileItem;
    await mount();

    await act(async () => {
      await latest?.showModels(file);
      await latest?.showModels(second);
    });

    expect(mocks.getModelsForAuthFile).toHaveBeenNthCalledWith(1, 'runtime-codex-1');
    expect(mocks.getModelsForAuthFile).toHaveBeenNthCalledWith(2, 'runtime-codex-2');
    expect(mocks.getModelDefinitions).toHaveBeenCalledTimes(1);
  });

  it('retains runtime models when static definitions are unsupported', async () => {
    mocks.getModelDefinitions.mockRejectedValueOnce(new Error('404 Not Found'));
    await mount();

    await act(async () => {
      await latest?.showModels(file);
    });

    expect(latest?.modelsList).toEqual([{ id: 'gpt-5-codex' }]);
    expect(latest?.modelDefinitions).toEqual([]);
    expect(latest?.modelDefinitionsError).toBe('unsupported');
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  it('reports a partial warning when definitions fail during an explicit refresh', async () => {
    await mount();
    await act(async () => {
      await latest?.showModels(file);
    });
    mocks.showNotification.mockReset();

    mocks.getModelsForAuthFile.mockResolvedValueOnce([{ id: 'gpt-5-mini' }]);
    mocks.getModelDefinitions.mockRejectedValueOnce(new Error('definitions unavailable'));
    await act(async () => {
      await latest?.refreshModels(file);
    });

    expect(mocks.showNotification).toHaveBeenCalledWith(
      'auth_files.models_refresh_partial:definitions unavailable',
      'warning'
    );
    expect(mocks.showNotification).not.toHaveBeenCalledWith(
      'auth_files.models_refresh_success',
      'success'
    );
  });

  it('treats unsupported definitions as a successful explicit model refresh', async () => {
    await mount();
    await act(async () => {
      await latest?.showModels(file);
    });
    mocks.showNotification.mockReset();

    mocks.getModelsForAuthFile.mockResolvedValueOnce([{ id: 'gpt-5-mini' }]);
    mocks.getModelDefinitions.mockRejectedValueOnce(new Error('404 Not Found'));
    await act(async () => {
      await latest?.refreshModels(file);
    });

    expect(mocks.showNotification).toHaveBeenCalledWith(
      'auth_files.models_refresh_success',
      'success'
    );
    expect(mocks.showNotification).not.toHaveBeenCalledWith(
      expect.stringContaining('models_refresh_partial'),
      'warning'
    );
  });

  it('classifies an HTTP 404 model endpoint as unsupported even with a generic message', async () => {
    mocks.getModelsForAuthFile.mockRejectedValueOnce(
      Object.assign(new Error('feature unavailable'), { status: 404 })
    );
    await mount();

    await act(async () => {
      await latest?.showModels(file);
    });

    expect(latest?.modelsError).toBe('unsupported');
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  it('keeps a real model endpoint failure distinct from an empty model list', async () => {
    mocks.getModelsForAuthFile.mockRejectedValueOnce(
      Object.assign(new Error('upstream unavailable'), { status: 503 })
    );
    await mount();

    await act(async () => {
      await latest?.showModels(file);
    });

    expect(latest?.modelsError).toBe('failed');
    expect(latest?.modelsList).toEqual([]);
    expect(mocks.showNotification).toHaveBeenCalledWith(
      expect.stringContaining('notification.load_failed'),
      'error'
    );
  });

  it('ignores a stale response after switching to a sibling credential', async () => {
    const second = { ...file, id: 'runtime-codex-2', authIndex: 'auth-2' } as AuthFileItem;
    let resolveFirst!: (models: AuthFileModelItem[]) => void;
    const firstPromise = new Promise<AuthFileModelItem[]>((resolve) => {
      resolveFirst = resolve;
    });
    mocks.getModelsForAuthFile
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce([{ id: 'sibling-model' }]);

    await mount();
    let firstRequest!: Promise<void>;
    await act(async () => {
      firstRequest = latest!.showModels(file);
      await Promise.resolve();
      await latest!.showModels(second);
    });

    expect(latest?.modelsFileName).toBe(second.name);
    expect(latest?.modelsList).toEqual([{ id: 'sibling-model' }]);

    await act(async () => {
      resolveFirst([{ id: 'stale-model' }]);
      await firstRequest;
    });

    expect(latest?.modelsFileType).toBe('codex');
    expect(latest?.modelsList).toEqual([{ id: 'sibling-model' }]);
  });

  it('isolates the same credential identity across CPA connections', async () => {
    let resolveFirst!: (models: AuthFileModelItem[]) => void;
    const firstPromise = new Promise<AuthFileModelItem[]>((resolve) => {
      resolveFirst = resolve;
    });
    mocks.getModelsForAuthFile
      .mockReturnValueOnce(firstPromise)
      .mockResolvedValueOnce([{ id: 'connection-b-model' }]);
    mocks.getModelDefinitions
      .mockResolvedValueOnce([{ id: 'connection-a-definition' }])
      .mockResolvedValueOnce([{ id: 'connection-b-definition' }]);

    await mount('connection-a');
    let firstRequest!: Promise<void>;
    await act(async () => {
      firstRequest = latest!.showModels(file);
      await Promise.resolve();
    });

    await act(async () => {
      renderer?.update(<Harness connectionKey="connection-b" />);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(latest?.modelsList).toEqual([]);
    expect(latest?.modelsSelectionKey).toBe('');

    await act(async () => {
      await latest?.showModels(file);
    });
    expect(latest?.modelsList).toEqual([{ id: 'connection-b-model' }]);
    expect(latest?.modelDefinitions).toEqual([{ id: 'connection-b-definition' }]);

    await act(async () => {
      resolveFirst([{ id: 'stale-connection-a-model' }]);
      await firstRequest;
    });

    expect(latest?.modelsList).toEqual([{ id: 'connection-b-model' }]);
    expect(mocks.getModelsForAuthFile).toHaveBeenCalledTimes(2);
    expect(mocks.getModelDefinitions).toHaveBeenCalledTimes(2);
  });
});
