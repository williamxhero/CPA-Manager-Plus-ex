import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Select } from '@/components/ui/Select';
import {
  matchOfficialBalance,
  type BalanceMatch,
  type BalanceMatchEvidence,
} from '@/services/api/officialBalanceMatch';
import { useTranslation } from 'react-i18next';
import { formatDateTime } from '@/utils/format';
import {
  officialBalanceRequest,
  OfficialBalanceRequestError,
  type BalanceBinding,
  type BalanceJob,
  type OfficialBalanceStatus,
  type OfficialBalanceAdapter,
  type NewAPIConfig,
  type NewAPIConversionProfile,
  type BrowserSessionConfig,
  type VolcengineBalanceProfile,
  type AliyunBalanceProfile,
  type WebBalanceSource,
} from '@/services/api/officialBalance';
import {
  VolcengineBalanceFields,
  type VolcengineBillingCredentials,
} from './VolcengineBalanceFields';
import { AliyunBalanceFields, type AliyunBillingCredentials } from './AliyunBalanceFields';
import { WebBalanceFields, WebBalanceObservation } from './WebBalanceFields';
import { formatBalanceAmount, formatBalanceText } from '@/utils/quota/formatBalanceAmount';
import styles from './OfficialBalancePanel.module.scss';

function MatchEvidence({ evidence }: { evidence: BalanceMatchEvidence }) {
  return (
    <>
      {evidence.source} · {evidence.host} · {evidence.url} ·{' '}
      {evidence.status
        ? `HTTP ${evidence.status}`
        : evidence.source === 'fingerprint'
          ? '未发出探测'
          : '无 HTTP 响应'}
      {` · 命中字段：${evidence.fields.join('、') || '无'}`}
      {evidence.reason ? ` · ${evidence.reason}` : ''}
    </>
  );
}

async function readBalanceStatus(
  base: string,
  managementKey: string,
  bindingJSON: string,
  signal: AbortSignal,
  balanceDrawer: boolean
): Promise<OfficialBalanceStatus> {
  const value = await officialBalanceRequest<OfficialBalanceStatus>(
    base,
    managementKey,
    'GET',
    `?binding=${encodeURIComponent(bindingJSON)}`,
    undefined,
    signal
  );
  if (!balanceDrawer) return value;
  // The compact drawer has no credential editor and needs only public source metadata.
  const { version, adapter, endpoint, configured, state, managerDirectQuery, stale, lastSuccess } = value;
  return {
    ...(JSON.parse(bindingJSON) as BalanceBinding),
    version,
    adapter,
    endpoint,
    configured,
    state,
    managerDirectQuery,
    coreQuery: false,
    coreGate: false,
    stale,
    lastSuccess: lastSuccess?.queryStatus === 'success' ? {
      queryStatus: lastSuccess.queryStatus,
      currency: lastSuccess.currency,
      amountDecimal: lastSuccess.amountDecimal,
      balances: lastSuccess.balances?.slice(0, 1),
      observedAtMs: lastSuccess.observedAtMs,
      ...(lastSuccess.nativeQuota?.state === 'unlimited' ? {
        nativeQuota: { state: 'unlimited', unit: lastSuccess.nativeQuota.unit },
      } : {}),
    } : undefined,
  };
}

const shownAmount = (value?: string) =>
  typeof value === 'string' ? (formatBalanceAmount(value) ?? value) : value;

const endpoints: Record<OfficialBalanceAdapter, string> = {
  deepseek: 'https://api.deepseek.com/user/balance',
  deepinfra: 'https://api.deepinfra.com/payment/checklist',
  'openai-compat-usage-v1': 'https://wawapii.com/v1/usage',
  'volcengine-account-balance-v2022-01-01': 'https://billing.volcengineapi.com/',
  'aliyun-prepaid-cash-v2017-12-14': 'https://business.aliyuncs.com/',
  'newapi-user-self-v1': '',
  'newapi-token-usage-v1': '',
  'newapi-browser-session-v1': 'https://api-top.com/api/user/self',
  layso_billing_web_v1: 'https://layso.ai/dashboard/models',
};
const BALANCE_PROTOCOL_OPTIONS: { value: OfficialBalanceAdapter; label: string }[] = [
  { value: 'deepseek', label: 'DeepSeek · account_wallet' },
  { value: 'deepinfra', label: 'DeepInfra · signed_prepaid_net' },
  { value: 'openai-compat-usage-v1', label: 'OpenAI 兼容 · GET /v1/usage · account_wallet' },
  { value: 'volcengine-account-balance-v2022-01-01', label: '火山引擎 · account_wallet · 独立账务授权' },
  { value: 'aliyun-prepaid-cash-v2017-12-14', label: '阿里云 · prepaid cash · 独立只读账务授权' },
  { value: 'newapi-user-self-v1', label: 'NewAPI · account_wallet · 原生额度' },
  { value: 'newapi-token-usage-v1', label: 'NewAPI · key_remaining · 原生额度' },
  { value: 'newapi-browser-session-v1', label: 'NewAPI · 浏览器同站会话 · account_wallet' },
  { value: 'layso_billing_web_v1', label: 'LAYSO · 只读网页账户余额' },
];
const DRAWER_SOURCE_OPTIONS = BALANCE_PROTOCOL_OPTIONS.filter(
  ({ value }) => value === 'deepseek' || value === 'deepinfra' || value === 'openai-compat-usage-v1'
);
const isAdapter = (value: string | undefined): value is OfficialBalanceAdapter =>
  value === 'deepseek' ||
  value === 'deepinfra' ||
  value === 'openai-compat-usage-v1' ||
  value === 'volcengine-account-balance-v2022-01-01' ||
  value === 'aliyun-prepaid-cash-v2017-12-14' ||
  value === 'newapi-user-self-v1' ||
  value === 'newapi-token-usage-v1' ||
  value === 'newapi-browser-session-v1' ||
  value === 'layso_billing_web_v1';
const observedTime = (ms: number | undefined): string =>
  typeof ms === 'number' && Number.isFinite(ms) && ms > 0 && !Number.isNaN(new Date(ms).getTime())
    ? new Date(ms).toISOString()
    : '未产生采集时间';
const nativeContract = (adapter: string): NewAPIConfig => ({
  protocolConfirmed: false,
  instanceVersion: '',
  nativeUnit: 'newapi_quota',
  auth:
    adapter === 'newapi-token-usage-v1'
      ? 'inference-key-readonly-v1'
      : adapter === 'newapi-browser-session-v1'
        ? 'browser-session-cookie-v1'
        : 'user-pat-with-user-id-v1',
});
const emptyBrowserSession = (): BrowserSessionConfig => ({
  origin: 'https://api-top.com',
  dashboardPath: '/dashboard',
  browserInstanceId: '',
});
const emptyConversion = (): NewAPIConversionProfile => ({
  confirmed: false,
  nativeUnit: 'newapi_quota',
  currency: '',
  moneyPerNativeQuota: '',
  proofReference: '',
  contractVersion: '',
});

const emptyWebSource = (): WebBalanceSource => ({
  site: 'layso',
  accountId: '',
  tenantId: '',
  role: '',
  executionUser: '',
  browser: { family: 'microsoft-edge', profile: 'Profile 1', instanceId: '' },
  currency: 'USD',
  parsingRule: '',
});

export interface OfficialBalancePanelProps {
  adapter?: OfficialBalanceAdapter;
  base: string;
  managementKey: string;
  binding?: BalanceBinding;
  disabled?: boolean;
  supported?: boolean;
  compatibleCandidate?: boolean;
  /** Only the paid-access balance drawer runs source discovery. */
  balanceDrawer?: boolean;
}

export function OfficialBalancePanel({
  base,
  managementKey,
  binding,
  disabled = false,
  supported = true,
  adapter = 'deepseek',
  compatibleCandidate = false,
  balanceDrawer = false,
}: OfficialBalancePanelProps) {
  const protocolLabelId = useId();
  const { t, i18n } = useTranslation();
  const bindingJSON = JSON.stringify(binding);
  const context = useMemo(
    () => ({ base, bindingJSON, adapter, compatibleCandidate, balanceDrawer, disabled, supported }),
    [base, managementKey, bindingJSON, adapter, compatibleCandidate, balanceDrawer, disabled, supported]
  );
  const current = useRef(context);
  const [view, setView] = useState<{
    context: typeof context;
    data?: OfficialBalanceStatus;
    error?: string;
    busy?: boolean;
    readbackRequired?: boolean;
    baselineRequired?: boolean;
    match?: BalanceMatch;
    matching?: boolean;
    matchError?: boolean;
  }>({ context });
  const [editor, setEditor] = useState({
    context,
    adapter: undefined as OfficialBalanceAdapter | undefined,
    secret: '',
    endpoint: undefined as string | undefined,
    permits: undefined as string | undefined,
    clear: false,
    newAPI: undefined as NewAPIConfig | undefined,
    browserSession: undefined as BrowserSessionConfig | undefined,
    volcengine: undefined as VolcengineBalanceProfile | undefined,
    volcengineSecret: undefined as VolcengineBillingCredentials | undefined,
    aliyun: undefined as AliyunBalanceProfile | undefined,
    aliyunSecret: undefined as AliyunBillingCredentials | undefined,
    web: undefined as WebBalanceSource | undefined,
  });
  const pending = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const operationGeneration = generation.current;
  const viewIsCurrent = view.context === context;
  const data = viewIsCurrent ? view.data : undefined;
  const busy = viewIsCurrent && view.busy;
  const readbackRequired = viewIsCurrent && view.readbackRequired;
  const baselineRequired = viewIsCurrent && view.baselineRequired;
  const controlsDisabled = busy || readbackRequired || baselineRequired;
  const edit =
    editor.context === context
      ? editor
      : {
          context,
          adapter: undefined as OfficialBalanceAdapter | undefined,
          secret: '',
          endpoint: undefined as string | undefined,
          permits: undefined as string | undefined,
          clear: false,
          newAPI: undefined as NewAPIConfig | undefined,
          volcengine: undefined as VolcengineBalanceProfile | undefined,
          volcengineSecret: undefined as VolcengineBillingCredentials | undefined,
          aliyun: undefined as AliyunBalanceProfile | undefined,
          aliyunSecret: undefined as AliyunBillingCredentials | undefined,
          web: undefined as WebBalanceSource | undefined,
          browserSession: undefined as BrowserSessionConfig | undefined,
        };
  const match = viewIsCurrent ? view.match : undefined;
  const proposal = match?.status === 'matched' ? match : undefined;
  const registeredAdapter = isAdapter(data?.adapter) && data.endpoint ? data.adapter : undefined;
  const defaultAdapter = isAdapter(data?.adapter) ? data.adapter : compatibleCandidate ? '' : adapter;
  // Manager will drop a stored secret on an authority-changing PUT. The compact
  // drawer only saves first-time manual registrations; Manager arbitrates automatic apply.
  const canRegister = data?.version === 0 && !registeredAdapter && !data.configured;
  const canPreviewMatch = balanceDrawer && data &&
    (!data.configured || !data.managerDirectQuery || data.stale ||
      !['ready', 'success', 'running'].includes(data.state));
  const suggested = !registeredAdapter && !edit.adapter ? proposal?.evidence : undefined;
  const selectedAdapter =
    edit.adapter ?? (balanceDrawer ? (registeredAdapter ?? suggested?.adapter ?? '') : defaultAdapter);
  const hasManualEdits = edit.adapter !== undefined || edit.endpoint !== undefined;
  const canApplyMatch = !!proposal && !proposal.applied && !proposal.applyReason && !hasManualEdits;
  const showDrawerSave =
    canRegister &&
    hasManualEdits &&
    DRAWER_SOURCE_OPTIONS.some(({ value }) => value === selectedAdapter);
  const isNewAPI =
    selectedAdapter === 'newapi-user-self-v1' ||
    selectedAdapter === 'newapi-token-usage-v1' ||
    selectedAdapter === 'newapi-browser-session-v1';
  const isBrowserSession = selectedAdapter === 'newapi-browser-session-v1';
  const isVolcengine = selectedAdapter === 'volcengine-account-balance-v2022-01-01';
  const isAliyun = selectedAdapter === 'aliyun-prepaid-cash-v2017-12-14';
  const isBillingProfile = isVolcengine || isAliyun;
  const isWeb = selectedAdapter === 'layso_billing_web_v1';
  const browserSession =
    edit.browserSession ??
    (data?.adapter === selectedAdapter ? data.browserSession : undefined) ??
    emptyBrowserSession();
  const web =
    edit.web ?? (data?.adapter === selectedAdapter ? data.web : undefined) ?? emptyWebSource();
  const incompleteWeb =
    isWeb &&
    [
      web.accountId,
      web.tenantId,
      web.role,
      web.executionUser,
      web.browser.instanceId,
      web.parsingRule,
    ].some((value) => !/^[a-zA-Z0-9_.:@-]{1,128}$/.test(value));
  const aliyun = edit.aliyun ??
    (data?.adapter === selectedAdapter ? data.aliyun : undefined) ?? {
      site: '',
      accountID: '',
      accountBindingConfirmed: false,
      proofReference: '',
    };
  const aliyunSecret = edit.aliyunSecret ?? { accessKeyID: '', secretAccessKey: '' };
  const hasAliyunSecret = !!(aliyunSecret.accessKeyID || aliyunSecret.secretAccessKey);
  const incompleteAliyun =
    isAliyun &&
    (aliyun.site !== 'china' ||
      !aliyun.accountID.trim() ||
      !aliyun.accountBindingConfirmed ||
      !aliyun.proofReference.trim() ||
      (hasAliyunSecret && (!aliyunSecret.accessKeyID || !aliyunSecret.secretAccessKey)));
  const volcengine = edit.volcengine ??
    (data?.adapter === selectedAdapter ? data.volcengine : undefined) ?? {
      accountID: '',
      currency: '',
      unit: 'major' as const,
      currencyUnitConfirmed: false,
      accountBindingConfirmed: false,
      proofReference: '',
    };
  const volcengineSecret = edit.volcengineSecret ?? { accessKeyID: '', secretAccessKey: '' };
  const hasVolcengineSecret = !!(volcengineSecret.accessKeyID || volcengineSecret.secretAccessKey);
  const incompleteVolcengine =
    isVolcengine &&
    (!volcengine.accountID ||
      volcengine.currency !== 'CNY' ||
      !volcengine.currencyUnitConfirmed ||
      !volcengine.accountBindingConfirmed ||
      !volcengine.proofReference ||
      (hasVolcengineSecret &&
        (!volcengineSecret.accessKeyID || !volcengineSecret.secretAccessKey)));
  const contract =
    edit.newAPI ??
    (data?.adapter === selectedAdapter ? data.newAPI : undefined) ??
    nativeContract(selectedAdapter);
  const conversion = contract.conversion;
  const defaultEndpoint = selectedAdapter ? endpoints[selectedAdapter] : '';
  const registeredEndpoint = registeredAdapter ? data?.endpoint : undefined;
  const endpoint = balanceDrawer
    ? (edit.endpoint ?? registeredEndpoint ?? suggested?.url ?? defaultEndpoint)
    : edit.endpoint || (data?.adapter === selectedAdapter ? data.endpoint : '') || defaultEndpoint;
  const canSaveDrawer = showDrawerSave && !!endpoint.trim() && !!edit.secret.trim();
  const usable = !!base && !!managementKey && !!binding?.targets?.length && !disabled && supported;

  useEffect(() => {
    current.current = context;
    const operations = generation;
    const abort = new AbortController();
    pending.current = abort;
    const isCurrent = () => !abort.signal.aborted && current.current === context;
    const load = async (serviceBase: string, key: string) => {
      let value: OfficialBalanceStatus;
      try {
        value = await readBalanceStatus(serviceBase, key, bindingJSON, abort.signal, balanceDrawer);
      } catch {
        if (isCurrent()) setView({ context, error: 'balance_unavailable' });
        return;
      }
      if (!isCurrent()) return;
      setView({ context, data: value });
    };
    if (usable) void load(base, managementKey);
    return () => {
      operations.current++;
      abort.abort();
      pending.current?.abort();
    };
  }, [context, usable, base, managementKey, bindingJSON, balanceDrawer]);

  const run = async (action: 'save' | 'query' | 'reload' | 'preview-match' | 'apply-match') => {
    if (
      current.current !== context ||
      generation.current !== operationGeneration ||
      !usable ||
      !binding ||
      busy || view.matching ||
      (action === 'preview-match' && !canPreviewMatch) ||
      (action === 'apply-match' && !canApplyMatch) ||
      (action === 'save' && balanceDrawer && !canSaveDrawer) ||
      (action !== 'reload' && (!data || readbackRequired || baselineRequired))
    )
      return;
    // A new operation invalidates callbacks captured against an older baseline.
    generation.current++;
    const abort = new AbortController();
    pending.current?.abort();
    pending.current = abort;
    const previous = data;
    let saved = !!readbackRequired;
    let result = match;
    if (action === 'preview-match') {
      setView({ context, data: previous, matching: true });
      try {
        const preview = await matchOfficialBalance(base, managementKey, binding, abort.signal);
        if (current.current === context && !abort.signal.aborted)
          setView({ context, data: previous, match: preview });
      } catch {
        if (current.current === context && !abort.signal.aborted)
          setView({ context, data: previous, matchError: true });
      }
      return;
    }
    setView({ context, data: previous, match, busy: true, readbackRequired, baselineRequired });
    try {
      if (action === 'apply-match') {
        result = await matchOfficialBalance(base, managementKey, binding, abort.signal, true);
        saved = result.status === 'matched' && result.applied;
      }
      if (action === 'save' && previous) {
        await officialBalanceRequest(
          base,
          managementKey,
          'PUT',
          '',
          {
            ...binding,
            version: previous.version,
            adapter: selectedAdapter,
            endpoint,
            privateTargets:
              isBillingProfile || isWeb
                ? []
                : edit.permits !== undefined
                  ? edit.permits
                      .split(',')
                      .map((ip) => ip.trim())
                      .filter(Boolean)
                  : (previous.privateTargets ?? []),
            timeoutMs: previous.timeoutMs ?? 15000,
            secret: isWeb || isBrowserSession
              ? ''
              : isAliyun
                ? hasAliyunSecret
                  ? JSON.stringify(aliyunSecret)
                  : ''
                : isVolcengine
                  ? hasVolcengineSecret
                    ? JSON.stringify(volcengineSecret)
                    : ''
                  : edit.secret,
            clearSecret: isWeb || isBrowserSession ? true : edit.clear,
            ...(isNewAPI ? { newAPI: contract } : {}),
            ...(isBrowserSession
              ? {
                  browserSession,
                  endpoint: `${browserSession.origin}/api/user/self`,
                  privateTargets: [],
                }
              : {}),
            ...(isVolcengine ? { volcengine } : {}),
            ...(isAliyun ? { aliyun } : {}),
            ...(isWeb ? { web, endpoint: endpoints.layso_billing_web_v1 } : {}),
          },
          abort.signal
        );
        saved = true;
      }
      if (action === 'save' || action === 'reload' || action === 'apply-match') {
        // The write succeeded, but only readback establishes the next editable baseline.
        if (current.current !== context || abort.signal.aborted) return;
        const value = await readBalanceStatus(
          base, managementKey, bindingJSON, abort.signal, balanceDrawer
        );
        if (current.current === context && !abort.signal.aborted) {
          setView({ context, data: value, match: result });
          if (action === 'save' || readbackRequired || !previous)
            setEditor({
              context,
              adapter: undefined as OfficialBalanceAdapter | undefined,
              secret: '',
              endpoint: undefined,
              permits: undefined as string | undefined,
              clear: false,
              newAPI: undefined as NewAPIConfig | undefined,
              volcengine: undefined as VolcengineBalanceProfile | undefined,
              volcengineSecret: undefined as VolcengineBillingCredentials | undefined,
              aliyun: undefined as AliyunBalanceProfile | undefined,
              aliyunSecret: undefined as AliyunBillingCredentials | undefined,
              web: undefined as WebBalanceSource | undefined,
              browserSession: undefined as BrowserSessionConfig | undefined,
            });
        }
      } else if (previous) {
        let job = await officialBalanceRequest<BalanceJob>(
          base,
          managementKey,
          'POST',
          '',
          { ...binding, version: previous.version },
          abort.signal
        );
        const deadline = Date.now() + 65000;
        while (job.state === 'running' && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          if (abort.signal.aborted) return;
          job = await officialBalanceRequest<BalanceJob>(
            base,
            managementKey,
            'GET',
            `?job=${encodeURIComponent(job.id)}`,
            undefined,
            abort.signal
          );
        }
        if (job.state !== 'complete' || !job.status) throw new Error('balance_query_interrupted');
        if (current.current === context && !abort.signal.aborted)
          setView({ context, data: job.status });
      }
    } catch (error) {
      const identityRejected =
        error instanceof OfficialBalanceRequestError && [401, 403, 409].includes(error.status);
      if (current.current === context && !abort.signal.aborted)
        setView({
          context,
          match: result,
          data: identityRejected
            ? undefined
            : saved && previous && (isWeb || previous.web)
              ? { ...previous, lastSuccess: undefined, attempt: undefined }
              : previous?.lastSuccess
                ? { ...previous, stale: true }
                : previous,
          readbackRequired: saved,
          baselineRequired: baselineRequired || action === 'reload' || identityRejected,
          error: identityRejected
            ? `${saved ? '余额来源已保存；' : ''}identity_unavailable · 管理身份或来源版本已失效，请重试回读。`
            : saved
              ? '余额来源已保存，但回读失败；请重试回读后再操作。'
              : 'balance_request_failed_reload_identity',
        });
    }
  };

  if (balanceDrawer) {
    const matchError = viewIsCurrent && view.matchError;
    const matching = viewIsCurrent && view.matching;
    const error = viewIsCurrent && view.error;
    const success = data?.lastSuccess;
    const wallet = success?.balances?.[0];
    const storedAmount = formatBalanceText(success?.currency, success?.amountDecimal) ??
      formatBalanceText(wallet?.currency, wallet?.total) ??
      (success?.nativeQuota?.state === 'unlimited' ? 'unlimited' : undefined);
    const storedTime = success?.observedAtMs ? new Date(success.observedAtMs) : undefined;
    const hasStoredTime = storedTime && Number.isFinite(storedTime.getTime());
    return (
      <section className={styles.balanceDrawer} aria-label="官方余额" aria-busy={busy || matching}>
        {!usable && <p role="status">需完整、已核实的来源身份，才能匹配余额来源。</p>}
        {usable && !data && !error && <p role="status">正在读取余额来源…</p>}
        {error && <p role="alert">{error}</p>}
        {(readbackRequired || baselineRequired) && (
          <button type="button" disabled={busy} onClick={() => void run('reload')}>
            重试回读
          </button>
        )}
        <div className="form-group">
          <label id={protocolLabelId} htmlFor={`${protocolLabelId}-select`}>
            官方余额协议
          </label>
          <Select
            id={`${protocolLabelId}-select`}
            ariaLabelledBy={protocolLabelId}
            value={selectedAdapter}
            disabled={!canRegister || controlsDisabled}
            fullWidth
            placeholder="手动选择已确认协议"
            options={canRegister ? DRAWER_SOURCE_OPTIONS : BALANCE_PROTOCOL_OPTIONS}
            onChange={(next) => {
              if (!canRegister || !isAdapter(next) || next === selectedAdapter) return;
              setEditor({ ...edit, adapter: next, endpoint: undefined, secret: '' });
            }}
          />
        </div>
        {selectedAdapter && (
          <label className={styles.endpoint}>
            查询 HTTPS 地址
            <input
              aria-label="查询 HTTPS 地址"
              type="url"
              value={endpoint}
              readOnly={!canRegister}
              disabled={controlsDisabled}
              onChange={(event) => {
                if (canRegister) setEditor({ ...edit, endpoint: event.target.value });
              }}
            />
          </label>
        )}
        {showDrawerSave && (
          <>
            <label className={styles.endpoint}>
              独立查询密钥
              <input
                aria-label="独立查询密钥"
                type="password"
                autoComplete="off"
                value={edit.secret}
                disabled={controlsDisabled}
                onChange={(event) => setEditor({ ...edit, secret: event.target.value })}
              />
            </label>
            <button
              type="button"
              disabled={controlsDisabled || !canSaveDrawer}
              onClick={() => void run('save')}
            >
              保存余额来源
            </button>
          </>
        )}
        {storedAmount && (
          <p role="status">
            {storedAmount}
            {data?.stale && ' · ' + t('ai_providers.money_summary_stale')}
            {hasStoredTime && (
              <> · <time dateTime={storedTime.toISOString()}>
                {t('ai_providers.money_summary_updated', { time: formatDateTime(storedTime, i18n?.language) })}
              </time></>
            )}
          </p>
        )}
        {data?.configured && data.managerDirectQuery && (
          <button type="button" disabled={controlsDisabled || matching} onClick={() => void run('query')}>
            刷新余额
          </button>
        )}
        {canPreviewMatch && !match && (
          <button type="button" disabled={controlsDisabled || matching} onClick={() => void run('preview-match')}>
            匹配余额来源
          </button>
        )}
        {matching && <p role="status">正在匹配余额来源…</p>}
        {matchError && <p role="status">暂时无法自动匹配余额来源。</p>}
        {match?.status === 'unmatched' && (
          <div>
            <p role="status">未匹配余额来源：{match.reason ?? '未找到可用候选'}</p>
            {match.candidates.length > 0 ? (
              <ul aria-label="探测候选">
                {match.candidates.map((candidate) => (
                  <li key={candidate.adapter}>
                    {candidate.adapter} · <MatchEvidence evidence={candidate} />
                    {!candidate.reason && ' · 未被选为余额来源'}
                  </li>
                ))}
              </ul>
            ) : (
              <p>没有可显示的探测候选。</p>
            )}
          </div>
        )}
        {match?.status === 'needs_web_enrollment' && (
          <div>
            <p role="status">{`需要网页/浏览器会话登记：${match.adapter}`}</p>
            {/* The compact drawer cannot register these protocols; the full panel
                owns their enrollment forms. */}
            <p>{`登记入口：${match.enrollmentEntry} · 请在完整面板中选择该协议并完成登记后重新匹配。`}</p>
          </div>
        )}
        {proposal && (
          <div>
            <p role="status">
              {`自动匹配 · 置信度 ${proposal.confidence}%`}
              {proposal.applied && ' · 已应用'}
              {proposal.applyReason === 'manual_configuration' && ' · 保留手动配置'}
              {proposal.applyReason === 'credential_unavailable' && ' · 无可用的服务端凭据，未应用'}
              {canApplyMatch && registeredAdapter && ' · 当前配置保持不变'}
            </p>
            <p>
              <MatchEvidence evidence={proposal.evidence} />
            </p>
            {canApplyMatch && (
              <button type="button" disabled={controlsDisabled} onClick={() => void run('apply-match')}>
                应用自动匹配
              </button>
            )}
          </div>
        )}
      </section>
    );
  }

  return (
    <section aria-label="官方余额" aria-busy={busy}>
      <h4>官方余额 · Manager 独立只读查询</h4>
      <p>不代表 Core 查询或门禁 ACK；不修改推理凭证或自动策略。</p>
      {!supported ? (
        <p role="status">unsupported · 本票尚未交付此来源协议；不以缺少认证冒充已支持。</p>
      ) : !usable ? (
        <p role="status">identity_unavailable · 需完整、已核实的来源身份</p>
      ) : (
        <>
          <p role="status">
            {data?.state ?? (baselineRequired ? 'identity_unavailable' : 'loading')}
            {data?.stale ? ' · stale' : ''}
          </p>
          {!!data?.nextPeriodicCheckMs && Number.isFinite(data.nextPeriodicCheckMs) && (
            <p>
              {t('credential_policy.next_periodic_check')}:{' '}
              {formatDateTime(new Date(data.nextPeriodicCheckMs), i18n?.language)}
            </p>
          )}
          {viewIsCurrent && view.error && <p role="alert">{view.error}</p>}
          {(readbackRequired || baselineRequired) && (
            <button type="button" disabled={busy} onClick={() => void run('reload')}>
              重试回读
            </button>
          )}
          {data && (
            <>
              <p>
                {data.adapter === 'layso_billing_web_v1' ? '网页来源' : '查询凭据'}：
                {data.configured ? 'configured' : 'needs_configuration'} ·{' '}
                {data.adapter === 'layso_billing_web_v1' ? '无需查询密钥' : '服务端加密保存'}
              </p>
              {data.adapter === 'layso_billing_web_v1' && <WebBalanceObservation status={data} />}
              <p>
                DeepSeek：账户钱包；DeepInfra：有符号预付净额。NewAPI：仅显式确认的实例协议与原生额度，不表示当前站点已授权可用。
              </p>
              <label>
                官方余额协议
                <select
                  aria-label="官方余额协议"
                  value={selectedAdapter}
                  disabled={controlsDisabled}
                  onChange={(event) => {
                    if (isAdapter(event.target.value))
                      setEditor({
                        ...edit,
                        adapter: event.target.value,
                        endpoint: '',
                        secret: '',
                        clear: false,
                        newAPI: undefined,
                        browserSession: undefined,
                        volcengine: undefined,
                        volcengineSecret: undefined,
                        aliyun: undefined,
                        aliyunSecret: undefined,
                        web: undefined,
                      });
                  }}
                >
                  <option value="" disabled>
                    手动选择已确认协议
                  </option>
                  <option value="deepseek">DeepSeek · account_wallet</option>
                  <option value="deepinfra">DeepInfra · signed_prepaid_net</option>
                  <option value="openai-compat-usage-v1">
                    OpenAI 兼容 · GET /v1/usage · account_wallet
                  </option>
                  <option value="volcengine-account-balance-v2022-01-01">
                    火山引擎 · account_wallet · 独立账务授权
                  </option>
                  <option value="aliyun-prepaid-cash-v2017-12-14">
                    阿里云 · prepaid cash · 独立只读账务授权
                  </option>
                  <option value="newapi-user-self-v1">NewAPI · account_wallet · 原生额度</option>
                  <option value="newapi-token-usage-v1">NewAPI · key_remaining · 原生额度</option>
                  <option value="newapi-browser-session-v1">
                    NewAPI · 浏览器同站会话 · account_wallet
                  </option>
                  <option value="layso_billing_web_v1">LAYSO · 只读网页账户余额</option>
                </select>
              </label>
              {compatibleCandidate && (
                <p>候选协议未确认；不会按域名自动选择、探测或推断授权/单位。</p>
              )}
              {isVolcengine && (
                <VolcengineBalanceFields
                  disabled={!!controlsDisabled}
                  profile={volcengine}
                  credentials={volcengineSecret}
                  onProfile={(value) => setEditor({ ...edit, volcengine: value })}
                  onCredentials={(value) => setEditor({ ...edit, volcengineSecret: value })}
                />
              )}
              {isAliyun && (
                <AliyunBalanceFields
                  disabled={!!controlsDisabled}
                  profile={aliyun}
                  credentials={aliyunSecret}
                  onProfile={(value) => setEditor({ ...edit, aliyun: value })}
                  onCredentials={(value) => setEditor({ ...edit, aliyunSecret: value })}
                />
              )}
              {isWeb && (
                <WebBalanceFields
                  source={web}
                  disabled={!!controlsDisabled}
                  onChange={(value) => setEditor({ ...edit, web: value })}
                />
              )}
              {isNewAPI && (
                <fieldset disabled={controlsDisabled}>
                  <legend>显式实例来源合同</legend>
                  <label>
                    <input
                      type="checkbox"
                      aria-label="实例协议已确认"
                      checked={contract.protocolConfirmed}
                      onChange={(e) =>
                        setEditor({
                          ...edit,
                          newAPI: { ...contract, protocolConfirmed: e.target.checked },
                        })
                      }
                    />
                    实例协议、版本、授权与账户范围已由管理员独立确认
                  </label>
                  <label>
                    实例协议版本
                    <input
                      aria-label="实例协议版本"
                      value={contract.instanceVersion}
                      onChange={(e) =>
                        setEditor({
                          ...edit,
                          newAPI: { ...contract, instanceVersion: e.target.value },
                        })
                      }
                    />
                  </label>
                  <label>
                    NewAPI 认证方式
                    <select
                      aria-label="NewAPI 认证方式"
                      value={contract.auth}
                      onChange={(e) =>
                        setEditor({ ...edit, newAPI: { ...contract, auth: e.target.value } })
                      }
                    >
                      {selectedAdapter === 'newapi-user-self-v1' ? (
                        <>
                          <option value="user-pat-with-user-id-v1">
                            独立用户 PAT + 匹配用户 ID
                          </option>
                          <option value="user-pat-v1">已确认的 PAT-only 版本</option>
                        </>
                      ) : selectedAdapter === 'newapi-browser-session-v1' ? (
                        <option value="browser-session-cookie-v1">
                          已登录浏览器同站会话（不导出 Cookie）
                        </option>
                      ) : (
                        <option value="inference-key-readonly-v1">
                          选定推理 Key 的只读用量协议
                        </option>
                      )}
                    </select>
                  </label>
                  {isBrowserSession && (
                    <label>
                      BrowserSkill 实例 ID
                      <input
                        aria-label="BrowserSkill 实例 ID"
                        value={browserSession.browserInstanceId}
                        onChange={(e) =>
                          setEditor({
                            ...edit,
                            browserSession: {
                              ...browserSession,
                              browserInstanceId: e.target.value,
                            },
                          })
                        }
                      />
                    </label>
                  )}
                  {(selectedAdapter === 'newapi-user-self-v1' || isBrowserSession) && (
                    <>
                      <label>
                        查询账户范围
                        <input
                          aria-label="查询账户范围"
                          value={contract.accountScope ?? ''}
                          onChange={(e) =>
                            setEditor({
                              ...edit,
                              newAPI: { ...contract, accountScope: e.target.value },
                            })
                          }
                        />
                      </label>
                      <label>
                        NewAPI 用户 ID
                        <input
                          aria-label="NewAPI 用户 ID"
                          value={contract.userID ?? ''}
                          onChange={(e) =>
                            setEditor({ ...edit, newAPI: { ...contract, userID: e.target.value } })
                          }
                        />
                      </label>
                    </>
                  )}
                  <label>
                    原生额度单位
                    <input aria-label="原生额度单位" readOnly value={contract.nativeUnit} />
                  </label>
                  <p>
                    原生 quota 不是货币。不配置换算合同就只保留原生额度；不得默认 USD 或 500000。
                    当前真实站点版本、授权、单位仍待外部证据，管理员勾选不是独立现场核验。
                  </p>
                  <label>
                    <input
                      type="checkbox"
                      aria-label="启用明确额度换算"
                      checked={!!conversion}
                      onChange={(e) =>
                        setEditor({
                          ...edit,
                          newAPI: {
                            ...contract,
                            conversion: e.target.checked ? emptyConversion() : undefined,
                          },
                        })
                      }
                    />
                    启用明确额度换算（可选，无默认币种或倍率）
                  </label>
                  {conversion && (
                    <fieldset>
                      <legend>明确换算合同：金额主单位 / ONE 原生额度</legend>
                      <label>
                        <input
                          type="checkbox"
                          aria-label="已确认换算合同"
                          checked={conversion.confirmed}
                          onChange={(e) =>
                            setEditor({
                              ...edit,
                              newAPI: {
                                ...contract,
                                conversion: { ...conversion, confirmed: e.target.checked },
                              },
                            })
                          }
                        />
                        管理员声明已取得该单位、币种、方向与倍率的证据
                      </label>
                      <label>
                        换算原生单位
                        <input aria-label="换算原生单位" readOnly value={conversion.nativeUnit} />
                      </label>
                      <label>
                        换算币种
                        <input
                          aria-label="换算币种"
                          value={conversion.currency}
                          onChange={(e) =>
                            setEditor({
                              ...edit,
                              newAPI: {
                                ...contract,
                                conversion: { ...conversion, currency: e.target.value },
                              },
                            })
                          }
                        />
                      </label>
                      <label>
                        每单位原生额度对应金额
                        <input
                          aria-label="每单位原生额度对应金额"
                          value={conversion.moneyPerNativeQuota}
                          onChange={(e) =>
                            setEditor({
                              ...edit,
                              newAPI: {
                                ...contract,
                                conversion: { ...conversion, moneyPerNativeQuota: e.target.value },
                              },
                            })
                          }
                        />
                      </label>
                      <label>
                        换算证据引用
                        <input
                          aria-label="换算证据引用"
                          value={conversion.proofReference}
                          onChange={(e) =>
                            setEditor({
                              ...edit,
                              newAPI: {
                                ...contract,
                                conversion: { ...conversion, proofReference: e.target.value },
                              },
                            })
                          }
                        />
                      </label>
                      <label>
                        换算合同版本
                        <input
                          aria-label="换算合同版本"
                          value={conversion.contractVersion}
                          onChange={(e) =>
                            setEditor({
                              ...edit,
                              newAPI: {
                                ...contract,
                                conversion: { ...conversion, contractVersion: e.target.value },
                              },
                            })
                          }
                        />
                      </label>
                      <p>
                        倍率方向：每 ONE 原生 quota
                        对应多少币种主单位，严格正十进制字符串；不填倒数，不换算
                        cents。证据引用仅填编号，不填密钥、URL或脚本。此合同是管理员声明，不证明当前现场账户或额度单位已独立核验。
                      </p>
                    </fieldset>
                  )}
                  <p>
                    账户、认证、版本、单位或来源合同变化会清除旧查询密钥；空白不能跨合同复用旧 PAT。
                  </p>
                </fieldset>
              )}
              {data.newAPI && (
                <p aria-label="已保存 NewAPI 来源合同">
                  已保存合同：{data.newAPI.instanceVersion} · {data.newAPI.auth} · 用户{' '}
                  {data.newAPI.userID ?? 'key-only'} · 账户{' '}
                  {data.newAPI.accountScope ?? 'independent-key'} · {data.newAPI.nativeUnit} ·
                  confirmed={String(data.newAPI.protocolConfirmed)}
                </p>
              )}
              {data.newAPI?.conversion && (
                <p aria-label="已保存换算合同">
                  已保存换算：{data.newAPI.conversion.nativeUnit} ×{' '}
                  {data.newAPI.conversion.moneyPerNativeQuota} {data.newAPI.conversion.currency} ·
                  证据 {data.newAPI.conversion.proofReference} · 版本{' '}
                  {data.newAPI.conversion.contractVersion} · confirmed=
                  {String(data.newAPI.conversion.confirmed)} ·
                  operator_asserted_contract_not_live_verified
                </p>
              )}
              {!isBillingProfile && !isWeb && !isBrowserSession && (
                <label>
                  只读查询密钥
                  <input
                    aria-label="只读查询密钥"
                    type="password"
                    autoComplete="new-password"
                    value={edit.secret}
                    onChange={(event) => setEditor({ ...edit, secret: event.target.value })}
                    disabled={controlsDisabled}
                  />
                </label>
              )}
              {!isWeb && !isBrowserSession && (
                <>
                  <p>空白仅在来源合同未变时保留现有密钥；不要填写 Core 管理密钥。</p>
                  <label>
                    <input
                      aria-label="明确清除查询密钥"
                      type="checkbox"
                      checked={edit.clear}
                      disabled={controlsDisabled}
                      onChange={(event) => setEditor({ ...edit, clear: event.target.checked })}
                    />
                    明确清除查询密钥
                  </label>
                </>
              )}
              <label>
                查询 HTTPS 地址
                <input
                  aria-label="查询 HTTPS 地址"
                  value={isBrowserSession ? `${browserSession.origin}/api/user/self` : endpoint}
                  readOnly={isBillingProfile || isWeb || isBrowserSession}
                  disabled={controlsDisabled}
                  onChange={(event) => setEditor({ ...edit, endpoint: event.target.value })}
                />
              </label>
              {!isBillingProfile && !isWeb && !isBrowserSession && (
                <label>
                  明确允许的私网 IP（逐项精确授权，逗号分隔）
                  <input
                    aria-label="允许的私网 IP"
                    value={edit.permits ?? data.privateTargets?.join(',') ?? ''}
                    disabled={controlsDisabled}
                    onChange={(event) => setEditor({ ...edit, permits: event.target.value })}
                  />
                </label>
              )}
              <button
                type="button"
                disabled={
                  controlsDisabled ||
                  !selectedAdapter ||
                  (isNewAPI && !contract.protocolConfirmed) ||
                  (isNewAPI && !!conversion && !conversion.confirmed) ||
                  (isBrowserSession &&
                    (!browserSession.browserInstanceId.trim() ||
                      !contract.userID?.trim() ||
                      !contract.accountScope?.trim())) ||
                  incompleteVolcengine ||
                  incompleteAliyun ||
                  incompleteWeb ||
                  (edit.clear &&
                    (isAliyun
                      ? hasAliyunSecret
                      : isVolcengine
                        ? hasVolcengineSecret
                        : !!edit.secret))
                }
                onClick={() => void run('save')}
              >
                保存余额来源
              </button>
              {!readbackRequired && !baselineRequired && (
                <button type="button" disabled={busy} onClick={() => void run('reload')}>
                  刷新观测
                </button>
              )}
              <button
                type="button"
                disabled={controlsDisabled || !data.configured || !data.managerDirectQuery}
                onClick={() => void run('query')}
              >
                手动查询余额
              </button>
              {data.attempt && (
                <p>
                  最近尝试：{data.attempt.queryStatus} · {observedTime(data.attempt.observedAtMs)}
                  {data.attempt.errorCode ? ` · ${data.attempt.errorCode}` : ''}
                </p>
              )}
              {data.lastSuccess && (
                <>
                  <p>
                    最近成功：{observedTime(data.lastSuccess.observedAtMs)} ·
                    {data.lastSuccess.semantic} · 来源 {data.endpoint}
                  </p>
                  {data.adapter === 'layso_billing_web_v1' ? null : data.lastSuccess.nativeQuota ? (
                    <>
                      <p>
                        原生额度（不是货币）：
                        {data.lastSuccess.nativeQuota.remaining ??
                          data.lastSuccess.nativeQuota.state}{' '}
                        · {data.lastSuccess.nativeQuota.unit}
                      </p>
                      <p>
                        额度状态：{data.lastSuccess.nativeQuota.state}；unlimited/unknown
                        不代表零，也不是耗尽或恢复证据。Key 剩余量不是账户钱包。
                      </p>
                      {data.lastSuccess.nativeQuota.state === 'finite' &&
                        data.lastSuccess.amountDecimal !== undefined &&
                        data.lastSuccess.conversion && (
                          <>
                            <p>
                              明确合同换算金额：{data.lastSuccess.currency}{' '}
                              {shownAmount(data.lastSuccess.amountDecimal)}
                              ；与原生额度是同一余额的两种表示，不能相加。
                            </p>
                            <p>
                              换算证据：{data.lastSuccess.conversion.proofReference} ·{' '}
                              {data.lastSuccess.conversion.contractVersion} ·{' '}
                              {data.lastSuccess.conversion.qualification}
                              ；不是独立现场账户或单位验证。
                            </p>
                          </>
                        )}
                    </>
                  ) : data.lastSuccess.aliyunAccount ? (
                    <>
                      <p>
                        阿里预付费现金余额：{data.lastSuccess.currency}{' '}
                        {shownAmount(data.lastSuccess.amountDecimal)}
                      </p>
                      <p>
                        仅取 AvailableCashAmount
                        与同次响应币种；负值保留现金欠款，不与信用额度或可用额度相加。
                      </p>
                      <p>
                        查询账户 {data.lastSuccess.aliyunAccount.accountID} · 身份{' '}
                        {data.lastSuccess.aliyunAccount.identityType} · 关联证据{' '}
                        {data.lastSuccess.aliyunAccount.proofReference} ·{' '}
                        {data.lastSuccess.aliyunAccount.qualification}
                      </p>
                      <p>
                        {data.lastSuccess.aliyunAccount.qualification ===
                        'caller_account_matched_operator_asserted_source_binding_not_key_or_payer_verified'
                          ? 'STS caller 账户已匹配；来源关联仍是管理员声明，所选推理 Key 或最终 payer 未验证。'
                          : '账户验证资格未确认；不能作为所选推理 Key 或最终 payer 归属证明。'}
                        不是 Coding Plan 额度、Core 门禁 ACK 或自动恢复依据。
                      </p>
                    </>
                  ) : data.lastSuccess.volcengineAccount ? (
                    <>
                      <p>
                        资金账户可用余额：{data.lastSuccess.currency}{' '}
                        {shownAmount(data.lastSuccess.amountDecimal)}
                      </p>
                      <p>
                        负值保留账户欠款；可用余额直接取自官方结果，不与现金、信控或冻结金额再次加减。
                      </p>
                      <p>
                        账户 {data.lastSuccess.volcengineAccount.accountID} · 单位{' '}
                        {data.lastSuccess.volcengineAccount.unit} · 关联证据{' '}
                        {data.lastSuccess.volcengineAccount.proofReference} ·{' '}
                        {data.lastSuccess.volcengineAccount.qualification}
                      </p>
                      <p>
                        币种与账户关联是管理员声明，不是独立现场核验，也不是凭证 Coding Plan
                        配额或自动恢复依据。
                      </p>
                    </>
                  ) : data.lastSuccess.semantic === 'signed_prepaid_net' ? (
                    <>
                      <p>
                        DeepInfra 预付净额：{data.lastSuccess.currency}{' '}
                        {shownAmount(data.lastSuccess.amountDecimal)}
                      </p>
                      <p>
                        {shownAmount(data.lastSuccess.amountDecimal)?.startsWith('-')
                          ? '负值表示账户欠款。'
                          : '正值表示预付净信用；零值仅来自实际有效观测。'}
                      </p>
                      <p>
                        第一方账单客户端的
                        signed_prepaid_net；并非全部赠送额度、消费限额或通用实时可支配钱包。不推定
                        recent 的结算时间语义。
                      </p>
                    </>
                  ) : (
                    <>
                      <p>平台可用标志：{String(data.lastSuccess.available)}（不等于余额为零）</p>
                      <ul>
                        {data.lastSuccess.balances?.map((wallet) => (
                          <li key={wallet.currency}>
                            {wallet.currency} 总余额 {shownAmount(wallet.total)} · 赠送部分{' '}
                            {shownAmount(wallet.granted)} · 充值部分 {shownAmount(wallet.toppedUp)}
                          </li>
                        ))}
                      </ul>
                      <p>不同币种不求和；赠送与充值是总余额的组成部分，不重复累计。</p>
                    </>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
