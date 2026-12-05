import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { Input } from '@/components/ui/Input';
import {
  DEFAULT_VISUAL_VALUES,
  type VisualConfigValidationErrors,
  type VisualConfigValues,
} from '@/types/visualConfig';
import { VisualConfigEditor } from './VisualConfigEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock('@/components/common/PageTransitionLayer', () => ({
  usePageTransitionLayer: () => ({ isCurrentLayer: false }),
}));

vi.mock('@/hooks/useMediaQuery', () => ({
  useMediaQuery: () => false,
}));

vi.mock('./VisualConfigEditorBlocks', () => ({
  ApiKeysCardEditor: () => null,
  PayloadFilterRulesEditor: () => null,
  PayloadRulesEditor: () => null,
  PluginStoreAuthEditor: () => null,
  StringListEditor: () => null,
}));

const LABEL = 'config_management.visual.sections.network.provider_transient_retries';

const renderEditor = (
  values: Partial<VisualConfigValues> = {},
  validationErrors?: VisualConfigValidationErrors
) => {
  let renderer!: ReactTestRenderer;
  const onChange = vi.fn();
  act(() => {
    renderer = create(
      <VisualConfigEditor
        values={{ ...DEFAULT_VISUAL_VALUES, ...values }}
        validationErrors={validationErrors}
        onChange={onChange}
        onPersistApiKeyMutation={async () => []}
        onRefreshApiKeys={async () => []}
        onApiKeyOperationStart={() => undefined}
        onApiKeyOperationEnd={() => undefined}
      />
    );
  });
  return { renderer, onChange };
};

const findRetryInput = (renderer: ReactTestRenderer) =>
  renderer.root.findAllByType(Input).find((input) => input.props.label === LABEL);

describe('provider transient retries control', () => {
  it('shows a label and value next to the other network retry controls', () => {
    const { renderer, onChange } = renderEditor({
      providerTransientRetriesSupported: true,
      providerTransientRetries: '6',
    });
    const input = findRetryInput(renderer);
    const text = JSON.stringify(renderer.toJSON());

    expect(input?.props).toMatchObject({
      type: 'number',
      min: '0',
      max: '20',
      step: '1',
      value: '6',
    });
    expect(input?.props.hint).toBe(
      'config_management.visual.sections.network.provider_transient_retries_hint'
    );
    expect(input?.props.placeholder).toBeUndefined();
    expect(text).toContain('config_management.visual.sections.network.request_retry');
    expect(text).not.toContain('upstream_error_retry_limit');
    expect(text).not.toContain(
      'config_management.visual.sections.network.transient_error_cooldown_seconds'
    );
    expect(text).toContain('provider_transient_retries_hint');

    act(() => {
      input?.props.onChange({ target: { value: '2' } });
    });
    expect(onChange).toHaveBeenCalledWith({ providerTransientRetries: '2' });
    act(() => renderer.unmount());
  });

  it('shows the max-20 error on the field', () => {
    const { renderer } = renderEditor(
      { providerTransientRetriesSupported: true, providerTransientRetries: '21' },
      { providerTransientRetries: 'max_20' }
    );
    const input = findRetryInput(renderer);
    expect(input?.props.error).toBe('config_management.visual.validation.max_20');
    expect(input?.props.hint).toBe(
      'config_management.visual.sections.network.provider_transient_retries_hint'
    );
    act(() => renderer.unmount());
  });

  it('hides the control when the connected Core is older than 8.0.77+1.10.0', () => {
    const { renderer } = renderEditor({ providerTransientRetriesSupported: false });
    const text = JSON.stringify(renderer.toJSON());

    expect(findRetryInput(renderer)).toBeUndefined();
    expect(text).not.toContain(LABEL);
    expect(text).toContain('config_management.visual.sections.network.request_retry');
    expect(text).not.toContain('upstream_error_retry_limit');
    expect(text).not.toContain(
      'config_management.visual.sections.network.transient_error_cooldown_seconds'
    );
    act(() => renderer.unmount());
  });
});

const REQUEST_LABEL = 'config_management.visual.sections.network.request_retry';

describe('request retry control', () => {
  it('shows the loaded value without a hint when Core accepts -1', () => {
    const { renderer, onChange } = renderEditor({
      requestRetryUnboundedSupported: true,
      requestRetry: '-1',
    });
    const input = renderer.root.findAllByType(Input).find((item) => item.props.label === REQUEST_LABEL);
    const text = JSON.stringify(renderer.toJSON());

    expect(input?.props).toMatchObject({
      type: 'number',
      step: '1',
      value: '-1',
      hint: 'config_management.visual.sections.network.request_retry_hint',
    });
    expect(input?.props.placeholder).toBeUndefined();
    expect(text).not.toContain('upstream_error_retry_limit');

    act(() => {
      input?.props.onChange({ target: { value: '0' } });
    });
    expect(onChange).toHaveBeenCalledWith({ requestRetry: '0' });
    act(() => renderer.unmount());
  });

  it('keeps the previous placeholder when Core does not accept -1', () => {
    const { renderer } = renderEditor();
    const input = renderer.root.findAllByType(Input).find((item) => item.props.label === REQUEST_LABEL);
    expect(input?.props.placeholder).toBe('3');
    expect(input?.props.hint).toBe(
      'config_management.visual.sections.network.request_retry_hint'
    );
    expect(input?.props.value).toBe('');
    act(() => renderer.unmount());
  });

  it('shows the request-retry validation error on the field', () => {
    const { renderer } = renderEditor(
      { requestRetryUnboundedSupported: true, requestRetry: '-2' },
      { requestRetry: 'request_retry' }
    );
    const input = renderer.root.findAllByType(Input).find((item) => item.props.label === REQUEST_LABEL);
    expect(input?.props.error).toBe('config_management.visual.validation.request_retry');
    expect(input?.props.hint).toBe(
      'config_management.visual.sections.network.request_retry_hint'
    );
    act(() => renderer.unmount());
  });
});

const RETRY_LABELS = {
  request: 'config_management.visual.sections.network.request_retry',
  provider: 'config_management.visual.sections.network.provider_transient_retries',
  minInterval: 'config_management.visual.sections.network.min_retry_interval',
  maxInterval: 'config_management.visual.sections.network.max_retry_interval',
  credentials: 'config_management.visual.sections.network.max_retry_credentials',
};

const inputLabels = (renderer: ReactTestRenderer) =>
  renderer.root.findAllByType(Input).map((input) => String(input.props.label));

describe('network retry control order', () => {
  it('shows request rounds, same-credential retries, minimum interval, then credential count', () => {
    const { renderer, onChange } = renderEditor({
      requestRetryUnboundedSupported: true,
      requestRetry: '-1',
      providerTransientRetriesSupported: true,
      providerTransientRetries: '6',
      minRetryIntervalSupported: true,
      minRetryInterval: '5',
      maxRetryCredentials: '3',
    });
    const labels = inputLabels(renderer);
    const order = [
      labels.indexOf(RETRY_LABELS.request),
      labels.indexOf(RETRY_LABELS.provider),
      labels.indexOf(RETRY_LABELS.minInterval),
      labels.indexOf(RETRY_LABELS.credentials),
    ];
    const text = JSON.stringify(renderer.toJSON());

    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((left, right) => left - right));
    expect(new Set(order).size).toBe(order.length);
    expect(labels).not.toContain(RETRY_LABELS.maxInterval);
    expect(text).not.toContain('transient_error_cooldown_seconds');
    expect(text).not.toContain('upstream_error_retry_limit');
    expect(text).toContain('max_retry_credentials_hint');
    expect(text).toContain('min_retry_interval_hint');

    const expectedHints: Record<string, string> = {
      [RETRY_LABELS.request]: 'config_management.visual.sections.network.request_retry_hint',
      [RETRY_LABELS.provider]:
        'config_management.visual.sections.network.provider_transient_retries_hint',
      [RETRY_LABELS.minInterval]: 'config_management.visual.sections.network.min_retry_interval_hint',
      [RETRY_LABELS.credentials]:
        'config_management.visual.sections.network.max_retry_credentials_hint',
    };
    for (const [label, hint] of Object.entries(expectedHints)) {
      const input = renderer.root.findAllByType(Input).find((item) => item.props.label === label);
      expect(input?.props.hint).toBe(hint);
    }

    const interval = renderer.root
      .findAllByType(Input)
      .find((item) => item.props.label === RETRY_LABELS.minInterval);
    act(() => {
      interval?.props.onChange({ target: { value: '8' } });
    });
    expect(onChange).toHaveBeenCalledWith({ minRetryInterval: '8' });
    act(() => renderer.unmount());
  });

  it('keeps the old interval label in the same slot when Core is below 8.0.77+1.12.0', () => {
    const { renderer } = renderEditor({
      providerTransientRetriesSupported: true,
      minRetryIntervalSupported: false,
      minRetryInterval: '9',
    });
    const labels = inputLabels(renderer);
    const request = labels.indexOf(RETRY_LABELS.request);
    const provider = labels.indexOf(RETRY_LABELS.provider);
    const interval = labels.indexOf(RETRY_LABELS.maxInterval);
    const credentials = labels.indexOf(RETRY_LABELS.credentials);

    expect(labels).not.toContain(RETRY_LABELS.minInterval);
    expect(request).toBeGreaterThanOrEqual(0);
    expect(request).toBeLessThan(provider);
    expect(provider).toBeLessThan(interval);
    expect(interval).toBeLessThan(credentials);
    expect(JSON.stringify(renderer.toJSON())).not.toContain('transient_error_cooldown_seconds');

    const intervalInput = renderer.root
      .findAllByType(Input)
      .find((item) => item.props.label === RETRY_LABELS.maxInterval);
    const credentialsInput = renderer.root
      .findAllByType(Input)
      .find((item) => item.props.label === RETRY_LABELS.credentials);
    expect(intervalInput?.props.hint).toBeUndefined();
    expect(intervalInput?.props.value).toBe('9');
    expect(credentialsInput?.props.hint).toBe(
      'config_management.visual.sections.network.max_retry_credentials_hint'
    );
    act(() => renderer.unmount());
  });
});
