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
    expect(input?.props.hint).toBeUndefined();
    expect(input?.props.placeholder).toBeUndefined();
    expect(text).toContain('config_management.visual.sections.network.request_retry');
    expect(text).not.toContain('upstream_error_retry_limit');
    expect(text).toContain(
      'config_management.visual.sections.network.transient_error_cooldown_seconds'
    );
    expect(text).not.toContain('provider_transient_retries_hint');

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
    expect(input?.props.hint).toBeUndefined();
    act(() => renderer.unmount());
  });

  it('hides the control when the connected Core is older than 8.0.77+1.10.0', () => {
    const { renderer } = renderEditor({ providerTransientRetriesSupported: false });
    const text = JSON.stringify(renderer.toJSON());

    expect(findRetryInput(renderer)).toBeUndefined();
    expect(text).not.toContain(LABEL);
    expect(text).toContain('config_management.visual.sections.network.request_retry');
    expect(text).not.toContain('upstream_error_retry_limit');
    expect(text).toContain(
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
    });
    expect(input?.props.hint).toBeUndefined();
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
    expect(input?.props.hint).toBeUndefined();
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
    expect(input?.props.hint).toBeUndefined();
    act(() => renderer.unmount());
  });
});
