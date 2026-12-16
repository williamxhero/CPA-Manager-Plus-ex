/**
 * The two official Qwen plans a credential can belong to. Enrollment states one
 * explicitly instead of letting Core or the plugin infer it from the base URL.
 *
 * Endpoint knowledge mirrors the Qwen provider's own `config.InferProduct`: only
 * official hosts carry product evidence. A custom endpoint stays `unknown` and is
 * never re-assigned a product by guess.
 */
export const QWEN_PRODUCTS = ['token-plan', 'coding-plan'] as const;
export type QwenProduct = (typeof QWEN_PRODUCTS)[number];
export const isQwenProduct = (value: unknown): value is QwenProduct =>
  typeof value === 'string' && (QWEN_PRODUCTS as readonly string[]).includes(value);

/** Qwen China endpoint for new Token Plan credentials. */
export const QWEN_TOKEN_PLAN_URL =
  'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1';

/** Historical fallback for existing Qwen credentials without a saved endpoint. */
export const QWEN_LEGACY_TOKEN_PLAN_URL =
  'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1';

/** Official Coding Plan endpoints, China first, then international. */
export const QWEN_CODING_PLAN_URLS = [
  'https://coding.dashscope.aliyuncs.com/v1',
  'https://coding-intl.dashscope.aliyuncs.com/v1',
] as const;

const BAILIAN_TOKEN_PLAN_HOST = /^token-plan(\.[a-z0-9-]+)*\.maas\.aliyuncs\.com$/;
const QWEN_TOKEN_PLAN_HOSTS: ReadonlySet<string> = new Set([
  new URL(QWEN_TOKEN_PLAN_URL).hostname,
  'token-plan.maas.qwencloudapi.com',
]);
const CODING_PLAN_HOSTS: ReadonlySet<string> = new Set([
  'coding.dashscope.aliyuncs.com',
  'coding-intl.dashscope.aliyuncs.com',
]);

const readHostname = (value: string): string => {
  try {
    return new URL(value.trim()).hostname.toLowerCase();
  } catch {
    return '';
  }
};

/**
 * Reports which plan family publishes an endpoint, or `unknown` when the host
 * carries no product evidence. A custom gateway must stay unknown: assigning it
 * a product could send a credential to a host it was not enrolled for.
 */
export const classifyQwenPlanEndpoint = (value: string): QwenProduct | 'unknown' => {
  const host = readHostname(value);
  if (!host) return 'unknown';
  if (CODING_PLAN_HOSTS.has(host)) return 'coding-plan';
  return QWEN_TOKEN_PLAN_HOSTS.has(host.replace(/\.$/, '')) || BAILIAN_TOKEN_PLAN_HOST.test(host)
    ? 'token-plan'
    : 'unknown';
};

/**
 * The endpoint the Manager may fill in by itself. Coding Plan has two official
 * regions, so the operator chooses one instead of inheriting a regional guess.
 */
export const defaultQwenPlanEndpoint = (product: QwenProduct): string =>
  product === 'token-plan' ? QWEN_TOKEN_PLAN_URL : '';

export type QwenPlanEndpointIssue = 'endpoint_required' | 'endpoint_mismatch';

/**
 * Coherence check between the declared product and the endpoint. A blank URL
 * means "use the official default", which only describes Token Plan, and an
 * official endpoint of the other family contradicts the declaration.
 */
export const readQwenPlanEndpointIssue = (
  product: QwenProduct,
  baseURL: string
): QwenPlanEndpointIssue | null => {
  if (!baseURL.trim()) return product === 'coding-plan' ? 'endpoint_required' : null;
  const family = classifyQwenPlanEndpoint(baseURL);
  if (family === 'unknown' || family === product) return null;
  return 'endpoint_mismatch';
};
