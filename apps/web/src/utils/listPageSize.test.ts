import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadListPageSizes,
  readListPageSize,
  resetListPageSizesForTests,
  writeListPageSize,
} from './listPageSize';

const store = new Map<string, string>();
const fetchMock = vi.fn();

vi.mock('@/stores/useAuthStore', () => ({
  useAuthStore: {
    getState: () => ({
      apiBase: 'http://manager.test',
      managementKey: 'admin-key',
    }),
  },
}));

describe('list page size', () => {
  afterEach(() => {
    store.clear();
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    resetListPageSizesForTests();
  });

  it('keeps each list page size and ignores values outside that list', () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });
    writeListPageSize('aiProviders', 50, [10, 20, 50]);
    writeListPageSize('codexInspection.results', 100, [20, 50, 100]);
    writeListPageSize('aiProviders', 999, [10, 20, 50]);
    expect(readListPageSize('aiProviders', [10, 20, 50], 10)).toBe(50);
    expect(readListPageSize('codexInspection.results', [20, 50, 100], 20)).toBe(100);
    expect(readListPageSize('missing', [10, 20, 50], 10)).toBe(10);
  });

  it('loads server sizes across sessions and seeds an empty server from local values', async () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ sizes: {} }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ sizes: { 'monitoring.realtime': 50 } }),
      });

    resetListPageSizesForTests({ 'monitoring.realtime': 50 });
    await loadListPageSizes();

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      'http://manager.test/usage-service/list-page-sizes',
      expect.objectContaining({ method: 'GET' })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      'http://manager.test/usage-service/list-page-sizes',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ sizes: { 'monitoring.realtime': 50 } }),
      })
    );
    expect(readListPageSize('monitoring.realtime', [10, 50, 100], 10)).toBe(50);
  });

  it('prefers server sizes over local cache after load', async () => {
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    });
    vi.stubGlobal('fetch', fetchMock);
    resetListPageSizesForTests({ 'monitoring.realtime': 10 });
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ sizes: { 'monitoring.realtime': 50 } }),
    });

    await loadListPageSizes();
    expect(readListPageSize('monitoring.realtime', [10, 50, 100], 10)).toBe(50);
  });
});
