import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { authFilesApi, type AuthFilesApiRequestScope } from '@/services/api';
import { useNotificationStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import { normalizeProviderKey, type AuthFileModelItem } from '@/features/authFiles/constants';
import {
  getAuthFilePatchTarget,
  getAuthFileSelectionKey,
} from '@/features/authFiles/model/credentialStatus';
import { getHttpStatusCode } from '@/features/authFiles/oauthAliasValidation';

export type ModelsError = 'unsupported' | 'failed' | 'not_updated' | 'refresh_unsupported' | null;
type ProviderModelRefresh = 'success' | 'not_updated';
type ModelDefinitionsError = 'unsupported' | 'failed' | null;

/**
 * Providers whose Core publishes the runtime catalog only when the panel asks for
 * an explicit refresh (POST `/auth-files/models`). Reads stay GET everywhere; a
 * provider listed here swaps only the explicit refresh call, never the open/autoload read.
 */
export const EXPLICIT_CATALOG_REFRESH_PROVIDERS: ReadonlySet<string> = new Set(['qwen', 'opencode-go']);

const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message.trim() : '';

/** Core refuses a selected-credential refresh it cannot publish with this stable code. */
const SELECTED_MODEL_REFRESH_UNSUPPORTED = 'selected_model_refresh_unsupported';

/**
 * Reads the machine-readable code from a relayed Core body. The API layer keeps
 * only a normalized human message, so the body code is the one stable signal
 * left for a 409 the panel must not report as a generic failure.
 */
const readErrorCode = (error: unknown): string => {
  if (!error || typeof error !== 'object') return '';
  const bodies = [(error as { details?: unknown }).details, (error as { data?: unknown }).data];
  for (const body of bodies) {
    if (!body || typeof body !== 'object') continue;
    const payload = body as Record<string, unknown>;
    const nested = payload.error;
    const code =
      typeof nested === 'string'
        ? nested
        : nested && typeof nested === 'object'
          ? (nested as Record<string, unknown>).code
          : payload.code;
    if (typeof code === 'string' && code.trim()) return code.trim();
  }
  return '';
};

const isUnsupportedEndpointError = (error: unknown, includeBadRequest = false): boolean => {
  const status = getHttpStatusCode(error);
  if (status === 404 || status === 405 || (includeBadRequest && status === 400)) return true;
  if (status === 409 && readErrorCode(error) === SELECTED_MODEL_REFRESH_UNSUPPORTED) return true;
  return /(?:404|405|not found|unsupported|unknown channel)/i.test(getErrorMessage(error));
};

export type UseAuthFilesModelsResult = {
  modelsModalOpen: boolean;
  modelsLoading: boolean;
  modelsRefreshing: boolean;
  modelsList: AuthFileModelItem[];
  modelDefinitions: AuthFileModelItem[];
  modelDefinitionsLoading: boolean;
  modelDefinitionsError: ModelDefinitionsError;
  modelsFileName: string;
  modelsFileType: string;
  modelsSelectionKey: string;
  modelsError: ModelsError;
  showModels: (item: AuthFileItem) => Promise<void>;
  refreshModels: (item?: AuthFileItem) => Promise<void>;
  invalidateModels: (
    item: AuthFileItem,
    providerRefresh?: ProviderModelRefresh,
    reloadOpen?: boolean
  ) => void;
  closeModelsModal: () => void;
};

export type UseAuthFilesModelsOptions = {
  connectionKey?: string | null;
  requestScope?: AuthFilesApiRequestScope;
};

type CurrentModelsTarget = {
  connectionKey: string;
  item: AuthFileItem;
};

const getScopedModelsKey = (connectionKey: string, item: AuthFileItem): string =>
  `${connectionKey}\u0000${getAuthFileSelectionKey(item)}`;

const getScopedDefinitionsKey = (connectionKey: string, channel: string): string =>
  `${connectionKey}\u0000${channel}`;

export function useAuthFilesModels(
  options: UseAuthFilesModelsOptions = {}
): UseAuthFilesModelsResult {
  const { t } = useTranslation();
  const showNotification = useNotificationStore((state) => state.showNotification);
  const normalizedConnectionKey = String(options.connectionKey ?? '');
  const requestScope = options.requestScope;
  const connectionKeyRef = useRef(normalizedConnectionKey);

  const [modelsModalOpen, setModelsModalOpen] = useState(false);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsRefreshing, setModelsRefreshing] = useState(false);
  const [modelsList, setModelsList] = useState<AuthFileModelItem[]>([]);
  const [modelDefinitions, setModelDefinitions] = useState<AuthFileModelItem[]>([]);
  const [modelDefinitionsLoading, setModelDefinitionsLoading] = useState(false);
  const [modelDefinitionsError, setModelDefinitionsError] = useState<ModelDefinitionsError>(null);
  const [modelsFileName, setModelsFileName] = useState('');
  const [modelsFileType, setModelsFileType] = useState('');
  const [modelsSelectionKey, setModelsSelectionKey] = useState('');
  const [modelsConnectionKey, setModelsConnectionKey] = useState(normalizedConnectionKey);
  const [modelsError, setModelsError] = useState<ModelsError>(null);
  const modelsCacheRef = useRef<Map<string, AuthFileModelItem[]>>(new Map());
  const modelDefinitionsCacheRef = useRef<Map<string, AuthFileModelItem[]>>(new Map());
  const staleModelsRef = useRef<Set<string>>(new Set());
  const providerModelsNotUpdatedRef = useRef<Set<string>>(new Set());
  const requestIdRef = useRef(0);
  const currentItemRef = useRef<CurrentModelsTarget | null>(null);

  useEffect(() => {
    let cancelled = false;
    connectionKeyRef.current = normalizedConnectionKey;
    requestIdRef.current += 1;
    currentItemRef.current = null;
    queueMicrotask(() => {
      if (cancelled) return;
      setModelsModalOpen(false);
      setModelsLoading(false);
      setModelsRefreshing(false);
      setModelsList([]);
      setModelDefinitions([]);
      setModelDefinitionsLoading(false);
      setModelDefinitionsError(null);
      setModelsFileName('');
      setModelsFileType('');
      setModelsSelectionKey('');
      setModelsConnectionKey(normalizedConnectionKey);
      setModelsError(null);
    });
    return () => {
      cancelled = true;
    };
  }, [normalizedConnectionKey]);

  const closeModelsModal = useCallback(() => {
    setModelsModalOpen(false);
  }, []);

  const loadModels = useCallback(
    async (item: AuthFileItem, force: boolean) => {
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;
      const requestConnectionKey = normalizedConnectionKey;
      const selectionKey = getAuthFileSelectionKey(item);
      const cacheKey = getScopedModelsKey(requestConnectionKey, item);
      const patchTarget = getAuthFilePatchTarget(item);
      const selector = String(patchTarget.runtimeId ?? '').trim() || item.name;
      const provider = normalizeProviderKey(String(item.type ?? item.provider ?? ''));
      // Explicit refresh may have to publish the catalog first: those providers
      // answer only on POST, while the ordinary open/autoload read stays GET.
      const publishesCatalogOnRefresh = force && EXPLICIT_CATALOG_REFRESH_PROVIDERS.has(provider);
      // Provider-wide definitions can belong to a different plan from this credential.
      // The static endpoint uses `gemini` for `gemini-cli` credentials.
      const definitionsChannel =
        EXPLICIT_CATALOG_REFRESH_PROVIDERS.has(provider) ? '' : provider === 'gemini-cli' ? 'gemini' : provider;
      const definitionsCacheKey = definitionsChannel
        ? getScopedDefinitionsKey(requestConnectionKey, definitionsChannel)
        : '';
      currentItemRef.current = { connectionKey: requestConnectionKey, item };
      setModelsConnectionKey(requestConnectionKey);
      setModelsSelectionKey(selectionKey);
      setModelsFileName(item.name);
      setModelsFileType(provider);
      const notUpdated =
        !publishesCatalogOnRefresh && providerModelsNotUpdatedRef.current.has(cacheKey);
      setModelsError(notUpdated ? 'not_updated' : null);
      setModelsModalOpen(true);
      setModelsRefreshing(force);

      const cachedModels = modelsCacheRef.current.get(cacheKey);
      const cachedDefinitions = definitionsChannel
        ? modelDefinitionsCacheRef.current.get(definitionsCacheKey)
        : [];
      // An explicit standalone reload can read Core's existing runtime catalog,
      // but cannot promote it to a successful upstream publication.
      const shouldLoadModels =
        force || (!notUpdated && (staleModelsRef.current.has(cacheKey) || !cachedModels));
      const shouldLoadDefinitions = Boolean(definitionsChannel) && (force || !cachedDefinitions);

      if (cachedModels) setModelsList(cachedModels);
      else setModelsList([]);
      if (cachedDefinitions) setModelDefinitions(cachedDefinitions);
      else setModelDefinitions([]);

      setModelsLoading(shouldLoadModels);
      setModelDefinitionsLoading(shouldLoadDefinitions);
      setModelDefinitionsError(null);

      const modelsPromise = shouldLoadModels
        ? publishesCatalogOnRefresh
          ? requestScope
            ? authFilesApi.refreshModelsForAuthFile(selector, requestScope)
            : authFilesApi.refreshModelsForAuthFile(selector)
          : requestScope
            ? authFilesApi.getModelsForAuthFile(selector, requestScope)
            : authFilesApi.getModelsForAuthFile(selector)
        : Promise.resolve(cachedModels ?? []);
      const definitionsPromise = shouldLoadDefinitions
        ? requestScope
          ? authFilesApi.getModelDefinitions(definitionsChannel, requestScope)
          : authFilesApi.getModelDefinitions(definitionsChannel)
        : Promise.resolve(cachedDefinitions ?? []);

      const [modelsResult, definitionsResult] = await Promise.allSettled([
        modelsPromise,
        definitionsPromise,
      ]);
      if (requestIdRef.current !== requestId || connectionKeyRef.current !== requestConnectionKey) {
        return;
      }

      let modelsRequestSucceeded = false;
      if (modelsResult.status === 'fulfilled') {
        if (shouldLoadModels && (!notUpdated || modelsResult.value.length > 0)) {
          modelsRequestSucceeded = !notUpdated;
          modelsCacheRef.current.set(cacheKey, modelsResult.value);
          staleModelsRef.current.delete(cacheKey);
          if (publishesCatalogOnRefresh) providerModelsNotUpdatedRef.current.delete(cacheKey);
          setModelsList(modelsResult.value);
        }
      } else if (!notUpdated) {
        const errorMessage = getErrorMessage(modelsResult.reason);
        if (isUnsupportedEndpointError(modelsResult.reason)) {
          // An absent refresh endpoint is its own state: no fallback read and no
          // success toast, because neither would prove Core published a catalog.
          setModelsError(publishesCatalogOnRefresh ? 'refresh_unsupported' : 'unsupported');
        } else {
          const status = getHttpStatusCode(modelsResult.reason);
          if (
            publishesCatalogOnRefresh &&
            cachedModels?.length &&
            (status == null || status === 502)
          ) {
            providerModelsNotUpdatedRef.current.add(cacheKey);
            setModelsError('not_updated');
          } else {
            setModelsError('failed');
          }
          showNotification(
            `${t('notification.load_failed')}: ${errorMessage || t('common.unknown_error')}`,
            'error'
          );
        }
      }

      if (definitionsResult.status === 'fulfilled') {
        if (definitionsChannel) {
          modelDefinitionsCacheRef.current.set(definitionsCacheKey, definitionsResult.value);
        }
        setModelDefinitions(definitionsResult.value);
      } else {
        setModelDefinitionsError(
          isUnsupportedEndpointError(definitionsResult.reason, true) ? 'unsupported' : 'failed'
        );
      }

      if (force && modelsRequestSucceeded) {
        if (
          publishesCatalogOnRefresh &&
          modelsResult.status === 'fulfilled' &&
          modelsResult.value.length === 0
        ) {
          showNotification(t('auth_files.models_empty'), 'warning');
        } else if (
          definitionsResult.status === 'rejected' &&
          !isUnsupportedEndpointError(definitionsResult.reason, true)
        ) {
          const errorMessage = getErrorMessage(definitionsResult.reason);
          showNotification(
            t('auth_files.models_refresh_partial', {
              message: errorMessage || t('common.unknown_error'),
            }),
            'warning'
          );
        } else {
          showNotification(t('auth_files.models_refresh_success'), 'success');
        }
      }

      setModelsLoading(false);
      setModelsRefreshing(false);
      setModelDefinitionsLoading(false);
    },
    [normalizedConnectionKey, requestScope, showNotification, t]
  );

  const showModels = useCallback(
    async (item: AuthFileItem) => {
      await loadModels(item, false);
    },
    [loadModels]
  );

  const refreshModels = useCallback(
    async (item?: AuthFileItem) => {
      const currentTarget = currentItemRef.current;
      const target =
        item ??
        (currentTarget?.connectionKey === normalizedConnectionKey ? currentTarget.item : null);
      if (!target) return;
      await loadModels(target, true);
    },
    [loadModels, normalizedConnectionKey]
  );

  const invalidateModels = useCallback(
    (item: AuthFileItem, providerRefresh?: ProviderModelRefresh, reloadOpen = true) => {
      const key = getScopedModelsKey(normalizedConnectionKey, item);
      staleModelsRef.current.add(key);
      if (!providerRefresh) return;
      const target = currentItemRef.current;
      const isTarget = target && getScopedModelsKey(target.connectionKey, target.item) === key;
      if (isTarget) requestIdRef.current += 1;
      if (providerRefresh === 'not_updated') {
        providerModelsNotUpdatedRef.current.add(key);
        if (isTarget) {
          setModelsLoading(false);
          setModelsRefreshing(false);
          setModelDefinitionsLoading(false);
          setModelsError('not_updated');
        }
      } else {
        providerModelsNotUpdatedRef.current.delete(key);
        // No provider call here. Read the runtime catalog that Core published.
        if (isTarget && reloadOpen) void loadModels(item, false);
      }
    },
    [loadModels, normalizedConnectionKey]
  );

  const hasCurrentConnection = modelsConnectionKey === normalizedConnectionKey;

  return {
    modelsModalOpen: hasCurrentConnection && modelsModalOpen,
    modelsLoading: hasCurrentConnection && modelsLoading,
    modelsRefreshing: hasCurrentConnection && modelsRefreshing,
    modelsList: hasCurrentConnection ? modelsList : [],
    modelDefinitions: hasCurrentConnection ? modelDefinitions : [],
    modelDefinitionsLoading: hasCurrentConnection && modelDefinitionsLoading,
    modelDefinitionsError: hasCurrentConnection ? modelDefinitionsError : null,
    modelsFileName: hasCurrentConnection ? modelsFileName : '',
    modelsFileType: hasCurrentConnection ? modelsFileType : '',
    modelsSelectionKey: hasCurrentConnection ? modelsSelectionKey : '',
    modelsError: hasCurrentConnection ? modelsError : null,
    showModels,
    refreshModels,
    invalidateModels,
    closeModelsModal,
  };
}
