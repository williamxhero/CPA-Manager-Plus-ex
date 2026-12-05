import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { oauthApi } from '@/services/api/oauth';
import type { ApiClientRequestScope } from '@/services/api/client';
import { useAuthStore, useNotificationStore } from '@/stores';
import type {
  PluginCredentialField,
  PluginCredentialFormDefinition,
} from './pluginCredentialMetadata';
import { QWEN_PRODUCT_FIELD, QWEN_PRODUCT_PLUGIN_ID } from './pluginCredentialMetadata';
import {
  defaultQwenPlanEndpoint,
  isQwenProduct,
  readQwenPlanEndpointIssue,
  QWEN_CODING_PLAN_URLS,
  type QwenProduct,
} from '@/services/api/qwenPlanProducts';
import { isPlanCredentialPlugin } from '@/features/plugins/planPlugins';
import styles from './OAuthPage.module.scss';

interface PluginCredentialFormProps {
  pluginId: string;
  definition: PluginCredentialFormDefinition;
  requestScope: ApiClientRequestScope;
  onCreated: () => void;
  loadingMetadata?: boolean;
}

export function PluginCredentialForm({
  pluginId,
  definition,
  requestScope,
  onCreated,
  loadingMetadata = false,
}: PluginCredentialFormProps) {
  const { t } = useTranslation();
  const { showNotification } = useNotificationStore();
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [createdLabel, setCreatedLabel] = useState('');
  const mounted = useRef(false);
  const inFlight = useRef(false);
  // Only a value the Manager filled in itself may follow a product change; anything
  // the operator typed is reported as a mismatch instead of being rewritten.
  const baseURLAuto = useRef(true);
  const isPlan = isPlanCredentialPlugin(pluginId);
  const isQwen = pluginId === QWEN_PRODUCT_PLUGIN_ID;
  const formFields = isPlan
    ? [...definition.fields].sort(
        (left, right) =>
          ['name', 'product', 'base_url', 'api_key'].indexOf(left.name) -
          ['name', 'product', 'base_url', 'api_key'].indexOf(right.name)
      )
    : definition.fields;
  // Manager-owned enumerated fields carry a default, so an untouched form still
  // submits the explicit value instead of an empty string.
  const fieldValue = (field: PluginCredentialField): string =>
    values[field.name] ?? field.defaultValue ?? '';

  const productLabel = (product: string): string =>
    QWEN_PRODUCT_FIELD.options?.find((option) => option.value === product)?.label ?? product;
  const selectedProduct = (): QwenProduct | undefined => {
    const value = values[QWEN_PRODUCT_FIELD.name] ?? QWEN_PRODUCT_FIELD.defaultValue;
    return isQwenProduct(value) ? value : undefined;
  };

  /**
   * A product change carries only the endpoint the Manager itself would fill in.
   * Coding Plan has two official regions, so it stays empty and the operator
   * states one instead of inheriting the Token Plan default.
   */
  const changeProduct = (product: string) => {
    const nextDefault = isQwenProduct(product) ? defaultQwenPlanEndpoint(product) : '';
    setValues((previous) => {
      const next = { ...previous, [QWEN_PRODUCT_FIELD.name]: product };
      const current = previous.base_url ?? '';
      next.base_url = baseURLAuto.current ? nextDefault : current;
      return next;
    });
  };

  const changeBaseURL = (value: string) => {
    baseURLAuto.current = false;
    setValues((previous) => ({ ...previous, base_url: value }));
  };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (inFlight.current || loadingMetadata) return;
    const payload = Object.fromEntries(
      definition.fields.map((field) => [field.name, fieldValue(field)])
    );
    setError('');
    setCreatedLabel('');
    const missing = definition.fields.find(
      (field) =>
        !(isPlan && field.name === 'base_url') &&
        (field.required || (isPlan && field.name === 'api_key')) &&
        !payload[field.name].trim()
    );
    if (missing) {
      setError(t('plan_credentials.required_field', { field: missing.label }));
      return;
    }
    if (isPlan && payload.base_url?.trim()) {
      try {
        const url = new URL(payload.base_url);
        if (!['http:', 'https:'].includes(url.protocol) || !url.hostname) throw new Error();
      } catch {
        setError(t('plan_credentials.invalid_base_url'));
        return;
      }
    }
    if (isQwen) {
      const product = selectedProduct();
      if (product) {
        const issue = readQwenPlanEndpointIssue(product, payload.base_url);
        if (issue === 'endpoint_required') {
          setError(
            t('plan_credentials.qwen_endpoint_required', {
              china: QWEN_CODING_PLAN_URLS[0],
              intl: QWEN_CODING_PLAN_URLS[1],
            })
          );
          return;
        }
        if (issue === 'endpoint_mismatch') {
          setError(
            t('plan_credentials.qwen_endpoint_mismatch', {
              product: productLabel(product),
              actual: productLabel(product === 'token-plan' ? 'coding-plan' : 'token-plan'),
            })
          );
          return;
        }
      }
    }
    const isConnectionCurrent = () => {
      const auth = useAuthStore.getState();
      return (
        auth.apiBase === requestScope.apiBase && auth.managementKey === requestScope.managementKey
      );
    };
    const isCurrent = () => mounted.current && isConnectionCurrent();
    if (!isCurrent()) return;
    inFlight.current = true;
    setSubmitting(true);
    setError('');
    try {
      const response = await oauthApi.submitPluginCredential(
        pluginId,
        definition.submitPath,
        payload,
        requestScope
      );
      if (!isConnectionCurrent()) return;
      // Credential creation outlives this page; synchronize an already-open accounts list too.
      if (isPlan) onCreated();
      if (!mounted.current) return;
      setValues((previous) =>
        isPlan
          ? {}
          : Object.fromEntries(
              definition.fields.map((field) => [
                field.name,
                field.type === 'password' ? '' : previous[field.name] || '',
              ])
            )
      );
      if (isPlan) baseURLAuto.current = true;
      setCreatedLabel(response?.label || '');
      if (!isPlan) onCreated();
      showNotification(t('plan_credentials.success', { defaultValue: '凭证添加成功' }), 'success');
    } catch (err: unknown) {
      if (!isCurrent()) return;
      let message = err instanceof Error ? err.message : t('plan_credentials.failed');
      if (err && typeof err === 'object' && 'status' in err && err.status === 409) {
        const duplicate = t('plan_credentials.duplicate');
        message = message === duplicate ? duplicate : `${duplicate}: ${message}`;
      }
      // A plugin error must not accidentally echo submitted secrets back into the panel/toast.
      const secrets = definition.fields
        .filter((field) => field.type === 'password')
        .map((field) => payload[field.name])
        .filter(Boolean)
        .sort((left, right) => right.length - left.length);
      for (const secret of secrets) {
        message = message.split(secret).join('[redacted]');
      }
      setError(message);
      showNotification(message, 'error');
    } finally {
      inFlight.current = false;
      if (isCurrent()) setSubmitting(false);
    }
  };

  return (
    <form
      className={`${styles.cardContent} ${isPlan ? styles.planCredentialRow : ''}`}
      onSubmit={submit}
      autoComplete="off"
      noValidate
    >
      {formFields.map((field) =>
        field.type === 'select' ? (
          <div className="form-group" key={field.name}>
            <label htmlFor={`${field.name}-${pluginId}`}>{field.label}</label>
            <select
              id={`${field.name}-${pluginId}`}
              name={field.name}
              className="input"
              value={fieldValue(field)}
              disabled={submitting || loadingMetadata}
              onChange={(event) => {
                if (isQwen && field.name === QWEN_PRODUCT_FIELD.name)
                  changeProduct(event.target.value);
                else setValues((previous) => ({ ...previous, [field.name]: event.target.value }));
              }}
            >
              {(field.options ?? []).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <Input
            key={field.name}
            name={field.name}
            label={field.label}
            placeholder={
              isQwen && field.name === 'base_url' && selectedProduct() === 'coding-plan'
                ? `${QWEN_CODING_PLAN_URLS[0]} | ${QWEN_CODING_PLAN_URLS[1]}`
                : field.placeholder
            }
            type={field.type}
            required={isPlan && field.name === 'base_url' ? false : field.required}
            autoComplete={field.type === 'password' ? 'new-password' : 'off'}
            value={fieldValue(field)}
            disabled={submitting || loadingMetadata}
            onChange={(event) => {
              if (isQwen && field.name === 'base_url') changeBaseURL(event.target.value);
              else setValues((previous) => ({ ...previous, [field.name]: event.target.value }));
            }}
          />
        )
      )}
      <div className={styles.callbackActions}>
        <Button type="submit" loading={submitting || loadingMetadata}>
          {definition.submitLabel}
        </Button>
      </div>
      {createdLabel && (
        <div className="status-badge success" role="status">
          {t('plan_credentials.success')}: {createdLabel}
        </div>
      )}
      {error && (
        <div className="status-badge error" role="alert">
          {error}
        </div>
      )}
    </form>
  );
}
