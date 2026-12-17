import type {
  InternalStreamingPolicy,
  StreamingAccessMode,
  StreamingMode,
} from '@/services/api/internalStreaming';

export interface StreamingAccessDraft {
  name: string;
  mode: StreamingAccessMode;
  models: string;
}

export interface StreamingPolicyDraft {
  mode: StreamingMode;
  idle: string;
  ttl: string;
  providers: StreamingAccessDraft[];
}

export function toStreamingDraft(policy: InternalStreamingPolicy): StreamingPolicyDraft {
  return {
    mode: policy.mode,
    idle: policy['idle-timeout'],
    ttl: policy['compatibility-cache-ttl'],
    providers: Object.entries(policy.providers).map(([name, provider]) => ({
      name,
      mode: provider.mode,
      models: provider['exclude-models'].join('\n'),
    })),
  };
}

export function toStreamingPolicy(draft: StreamingPolicyDraft) {
  const idle = draft.idle.trim();
  const ttl = draft.ttl.trim();
  if (!ttl) return { error: 'duration' as const };

  const names = new Set<string>();
  const providers: [string, InternalStreamingPolicy['providers'][string]][] = [];
  for (const row of draft.providers) {
    const name = row.name.trim().toLowerCase();
    if (!name) return { error: 'provider_required' as const };
    if (names.has(name)) return { error: 'provider_duplicate' as const };
    names.add(name);
    providers.push([
      name,
      {
        mode: row.mode,
        'exclude-models': [
          ...new Set(
            row.models
              .split('\n')
              .map((model) => model.trim())
              .filter(Boolean)
          ),
        ],
      },
    ]);
  }
  return {
    policy: {
      mode: draft.mode,
      'idle-timeout': idle,
      'compatibility-cache-ttl': ttl,
      providers: Object.fromEntries(providers),
    } satisfies InternalStreamingPolicy,
  };
}
