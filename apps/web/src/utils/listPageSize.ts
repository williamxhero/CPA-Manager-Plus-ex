import { useEffect, useState } from 'react';
import { useAuthStore } from '@/stores/useAuthStore';

const STORAGE_KEY = 'cpa.listPageSize';
const SAFE_ID = /^[a-zA-Z0-9._-]{1,64}$/;

type PageSizeMap = Record<string, number>;

let current: PageSizeMap = {};
let loadedScope: string | null = null;
let pendingLoad: Promise<PageSizeMap> | null = null;
let pendingWrite: Promise<void> = Promise.resolve();
const listeners = new Set<() => void>();

function authScope(): string {
  const { apiBase, managementKey } = useAuthStore.getState();
  return `${apiBase ?? ''}\u0000${managementKey ?? ''}`;
}

function notify() {
  listeners.forEach((listener) => listener());
}

function normalizeMap(value: unknown): PageSizeMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const next: PageSizeMap = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const size = Number(raw);
    if (!SAFE_ID.test(key) || !Number.isFinite(size) || size < 1 || size > 1000) continue;
    next[key] = Math.trunc(size);
    if (Object.keys(next).length === 100) break;
  }
  return next;
}

function seedFromLegacyLocalStorage(map: PageSizeMap): PageSizeMap {
  if (typeof localStorage === 'undefined') return map;
  const next = { ...map };
  const assign = (id: string, value: unknown) => {
    const size = Number(value);
    if (next[id] != null || !SAFE_ID.test(id) || !Number.isFinite(size) || size < 1 || size > 1000) {
      return;
    }
    next[id] = Math.trunc(size);
  };
  try {
    const monitoring = JSON.parse(localStorage.getItem('monitoring.centerUiState') || '');
    assign('monitoring.realtime', monitoring?.realtimePageSize);
    assign('monitoring.apiKeys', monitoring?.apiKeyPageSize);
  } catch {
    // Ignore corrupt legacy blobs.
  }
  try {
    const overview = JSON.parse(localStorage.getItem('monitoring.accountOverviewUiState') || '');
    assign('monitoring.accounts.card', overview?.cardPagination?.pageSize);
  } catch {
    // Ignore corrupt legacy blobs.
  }
  try {
    const accounts = JSON.parse(localStorage.getItem('cpa_manager_accounts_workspace_ui_v2') || '');
    assign('accounts', accounts?.pageSize);
  } catch {
    // Ignore corrupt legacy blobs.
  }
  return next;
}

function readLocalMap(): PageSizeMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    return seedFromLegacyLocalStorage(normalizeMap(JSON.parse(localStorage.getItem(STORAGE_KEY) || '')));
  } catch {
    return seedFromLegacyLocalStorage({});
  }
}

function writeLocalMap(map: PageSizeMap) {
  current = normalizeMap(map);
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    // List preferences are best-effort only.
  }
}

function sameMap(left: PageSizeMap, right: PageSizeMap): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  return leftKeys.every((key) => left[key] === right[key]);
}

function publish(map: PageSizeMap) {
  const next = normalizeMap(map);
  if (sameMap(current, next)) return;
  writeLocalMap(next);
  notify();
}

async function request(method: 'GET' | 'PUT', body?: PageSizeMap): Promise<PageSizeMap> {
  const { apiBase, managementKey } = useAuthStore.getState();
  if (!apiBase || !managementKey) throw new Error('list_page_sizes_signed_out');
  const response = await fetch(`${apiBase.replace(/\/$/, '')}/usage-service/list-page-sizes`, {
    method,
    headers: {
      Authorization: `Bearer ${managementKey}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify({ sizes: body }) : undefined,
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('list_page_sizes_unavailable');
  const payload = (await response.json()) as { sizes?: unknown };
  return normalizeMap(payload?.sizes);
}

function ensureCurrent(): PageSizeMap {
  if (Object.keys(current).length === 0) {
    current = readLocalMap();
  }
  return current;
}

export function readListPageSize(
  id: string,
  allowed: readonly number[],
  fallback: number
): number {
  const size = ensureCurrent()[id];
  return typeof size === 'number' && allowed.includes(size) ? size : fallback;
}

export function writeListPageSize(id: string, size: number, allowed: readonly number[]) {
  if (!id || !SAFE_ID.test(id) || !allowed.includes(size)) return;
  publish({ ...ensureCurrent(), [id]: size });
  const task = pendingWrite.then(async () => {
    try {
      publish(await request('PUT', ensureCurrent()));
    } catch {
      // Keep the local preference when the server is temporarily unavailable.
    }
  });
  pendingWrite = task.then(
    () => undefined,
    () => undefined
  );
}

export function subscribeListPageSizes(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function loadListPageSizes(): Promise<PageSizeMap> {
  const { apiBase, managementKey } = useAuthStore.getState();
  if (!apiBase || !managementKey) {
    publish(readLocalMap());
    return Promise.resolve(ensureCurrent());
  }
  const scope = authScope();
  if (loadedScope === scope) {
    return Promise.resolve(ensureCurrent());
  }
  if (!pendingLoad) {
    const local = readLocalMap();
    publish(local);
    pendingLoad = request('GET')
      .then(async (remote) => {
        if (Object.keys(remote).length === 0 && Object.keys(local).length > 0) {
          publish(await request('PUT', local));
        } else if (Object.keys(remote).length > 0) {
          publish(remote);
        }
        loadedScope = scope;
        return ensureCurrent();
      })
      .catch(() => ensureCurrent())
      .finally(() => {
        pendingLoad = null;
        notify();
      });
  }
  return pendingLoad;
}

export function resetListPageSizesForTests(map: PageSizeMap = {}) {
  loadedScope = null;
  pendingLoad = null;
  pendingWrite = Promise.resolve();
  writeLocalMap(map);
  notify();
}

export function useListPageSize(
  id: string,
  allowed: readonly number[],
  fallback: number
): [number, (size: number) => void] {
  const allowedKey = allowed.join(',');
  const [pageSize, setPageSize] = useState(() => readListPageSize(id, allowed, fallback));

  useEffect(() => {
    void loadListPageSizes();
    const sync = () => setPageSize(readListPageSize(id, allowed, fallback));
    sync();
    return subscribeListPageSizes(sync);
    // allowed is represented by allowedKey for stable dependency tracking.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, allowedKey, fallback]);

  return [
    pageSize,
    (size: number) => {
      writeListPageSize(id, size, allowed);
      setPageSize(readListPageSize(id, allowed, fallback));
    },
  ];
}
