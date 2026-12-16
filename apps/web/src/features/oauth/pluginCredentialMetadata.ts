import { getPluginCredentialSubmitPath } from '@/services/api/oauth';
import { QWEN_PRODUCTS, QWEN_TOKEN_PLAN_URL, type QwenProduct } from '@/services/api/qwenPlanProducts';
import { isRecord } from '@/utils/helpers';

export interface PluginCredentialFieldOption {
  value: string;
  label: string;
}

export interface PluginCredentialField {
  name: string;
  label: string;
  placeholder?: string;
  type: 'text' | 'password' | 'select';
  required: boolean;
  options?: PluginCredentialFieldOption[];
  defaultValue?: string;
}

export interface PluginCredentialFormDefinition {
  submitPath: string;
  submitLabel: string;
  fields: PluginCredentialField[];
}

export const readPluginCredentialForm = (
  pluginId: string,
  metadata: unknown
): PluginCredentialFormDefinition | undefined => {
  if (!isRecord(metadata) || metadata.auth_kind !== 'manual_api_key') return undefined;
  if (
    !getPluginCredentialSubmitPath(pluginId, metadata.submit_path) ||
    !Array.isArray(metadata.fields)
  ) {
    throw new Error('Invalid plugin credential form metadata');
  }
  const names = new Set<string>();
  const fields = metadata.fields.map((field): PluginCredentialField => {
    if (
      !isRecord(field) ||
      typeof field.name !== 'string' ||
      !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(field.name) ||
      names.has(field.name)
    ) {
      throw new Error('Invalid plugin credential form field');
    }
    names.add(field.name);
    return {
      name: field.name,
      label: typeof field.label === 'string' ? field.label : field.name,
      placeholder: typeof field.placeholder === 'string' ? field.placeholder : undefined,
      type: field.name === 'api_key' || field.type === 'password' ? 'password' : 'text',
      required: field.required === true,
    };
  });
  if (!fields.length) throw new Error('Invalid plugin credential form metadata');
  return {
    submitPath: metadata.submit_path as string,
    submitLabel:
      typeof metadata.submit_label === 'string' && metadata.submit_label.trim()
        ? metadata.submit_label
        : '添加凭证',
    fields,
  };
};

// Older hosts omit login-start metadata. Keep this compatibility list explicit and plugin-specific.
export const getPluginCredentialFormFallback = (
  pluginId: string
): PluginCredentialFormDefinition | undefined => {
  const baseURLs: Record<string, string> = {
    'cpa-credential-qwen': QWEN_TOKEN_PLAN_URL,
    'cpa-credential-opencode': 'https://opencode.ai/zen/go/v1',
  };
  if (!Object.prototype.hasOwnProperty.call(baseURLs, pluginId)) return undefined;
  return withPlanCredentialProduct(pluginId, {
    submitPath: `/v0/management/plugins/${pluginId}/credentials`,
    submitLabel: '添加凭证',
    fields: [
      {
        name: 'base_url',
        label: 'Base URL',
        placeholder: baseURLs[pluginId],
        type: 'text',
        required: true,
      },
      { name: 'api_key', label: 'API Key', type: 'password', required: true },
      {
        name: 'name',
        label: '别名 (Alias)',
        placeholder: '留空则显示脱敏 API Key',
        type: 'text',
        required: false,
      },
    ],
  });
};

export const QWEN_PRODUCT_PLUGIN_ID = 'cpa-credential-qwen';

const QWEN_PRODUCT_LABELS: Readonly<Record<QwenProduct, string>> = {
  'token-plan': 'Token Plan',
  'coding-plan': 'Coding Plan',
};

/** Qwen enrollment states which official plan the credential belongs to. */
export const QWEN_PRODUCT_FIELD: PluginCredentialField = {
  name: 'product',
  label: 'Product',
  type: 'select',
  required: true,
  defaultValue: 'token-plan',
  options: QWEN_PRODUCTS.map((value) => ({ value, label: QWEN_PRODUCT_LABELS[value] })),
};

/**
 * Qwen always carries the product field, even when an older host advertises only
 * base_url/api_key/name. The Manager owns the product field and the default
 * endpoint for newly enrolled Qwen credentials.
 */
export const withPlanCredentialProduct = (
  pluginId: string,
  definition: PluginCredentialFormDefinition
): PluginCredentialFormDefinition =>
  pluginId !== QWEN_PRODUCT_PLUGIN_ID
    ? definition
    : {
        ...definition,
        fields: [
          ...definition.fields
            .filter((field) => field.name !== 'product')
            .map((field) =>
              field.name === 'base_url'
                ? { ...field, placeholder: QWEN_TOKEN_PLAN_URL, defaultValue: QWEN_TOKEN_PLAN_URL }
                : field
            ),
          QWEN_PRODUCT_FIELD,
        ],
      };

const PLAN_REQUIRED_FIELDS = ['base_url', 'api_key', 'name'] as const;

/** Host field sets may omit the Manager-owned product, but never rename or drop a required one. */
export const isPlanCredentialFieldSet = (pluginId: string, names: readonly string[]): boolean => {
  if (new Set(names).size !== names.length) return false;
  if (!PLAN_REQUIRED_FIELDS.every((name) => names.includes(name))) return false;
  const allowed = new Set<string>([
    ...PLAN_REQUIRED_FIELDS,
    ...(pluginId === QWEN_PRODUCT_PLUGIN_ID ? ['product'] : []),
  ]);
  return names.every((name) => allowed.has(name));
};
