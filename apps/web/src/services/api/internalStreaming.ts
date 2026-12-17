import { apiClient, type ApiClientRequestScope } from './client';

export type StreamingMode = 'auto' | 'off';
export type StreamingAccessMode = StreamingMode | '';

export interface InternalStreamingPolicy {
  mode: StreamingMode;
  'idle-timeout': string;
  'compatibility-cache-ttl': string;
  providers: Record<string, { mode: StreamingAccessMode; 'exclude-models': string[] }>;
}

export interface CompatibilityRecord {
  id: string;
  provider?: string;
  protocol?: string;
  model?: string;
  capability?: string;
  reason?: string;
  expires_at?: string;
}

export interface StreamingStat {
  provider?: string;
  protocol?: string;
  reason?: string;
  count?: number;
  failures?: number;
  elapsed_ms?: number;
  send_count?: number;
  usage_samples?: number;
  input_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  cached_tokens?: number;
}

interface InternalStreamingWire {
  policy?: Partial<Omit<InternalStreamingPolicy, 'providers'>> & {
    providers?: Record<string, Partial<InternalStreamingPolicy['providers'][string]>>;
  };
  entries?: CompatibilityRecord[] | null;
  stats?: StreamingStat[] | null;
  legacy?: Record<string, string[]> | null;
  persistence_error?: boolean;
}

const PATH = '/internal-streaming';
const stringList = (values: string[] | undefined) =>
  Array.isArray(values) ? values.filter((value) => typeof value === 'string') : [];

export function normalizeInternalStreaming(value: InternalStreamingWire | null | undefined) {
  const policy = value?.policy;
  return {
    policy: {
      mode: policy?.mode === 'off' ? ('off' as const) : ('auto' as const),
      'idle-timeout': policy?.['idle-timeout'] ?? '',
      'compatibility-cache-ttl': policy?.['compatibility-cache-ttl'] || '24h',
      providers: Object.fromEntries(
        Object.entries(policy?.providers ?? {}).map(([name, settings]) => [
          name,
          {
            mode: settings?.mode === 'auto' || settings?.mode === 'off' ? settings.mode : '',
            'exclude-models': stringList(settings?.['exclude-models']),
          } satisfies InternalStreamingPolicy['providers'][string],
        ])
      ),
    } satisfies InternalStreamingPolicy,
    entries: Array.isArray(value?.entries)
      ? value.entries.filter((item) => typeof item?.id === 'string' && item.id !== '')
      : [],
    stats: Array.isArray(value?.stats)
      ? value.stats.filter((item) => item && typeof item === 'object')
      : [],
    legacy: Object.fromEntries(
      Object.entries(value?.legacy ?? {}).map(([name, models]) => [name, stringList(models)])
    ),
    persistenceError: value?.persistence_error === true,
  };
}

export type InternalStreamingSnapshot = ReturnType<typeof normalizeInternalStreaming>;

export const internalStreamingApi = {
  async load(scope: Readonly<ApiClientRequestScope>): Promise<InternalStreamingSnapshot> {
    const data = await apiClient.getV8<unknown>(PATH, scope);
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Invalid internal streaming snapshot');
    }
    return normalizeInternalStreaming(data as InternalStreamingWire);
  },

  async save(policy: InternalStreamingPolicy, scope: Readonly<ApiClientRequestScope>) {
    await apiClient.putV8(PATH, policy, scope);
  },

  async clear(id: string | null, scope: Readonly<ApiClientRequestScope>) {
    if (id === '') throw new Error('Invalid compatibility record ID');
    await apiClient.deleteV8(`${PATH}/cache`, id === null ? { all: 'true' } : { id }, scope);
  },
};
