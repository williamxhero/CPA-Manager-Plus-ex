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

const LABEL = 'config_management.visual.sections.network.retry_after_switch_threshold';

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

const findThresholdInput = (renderer: ReactTestRenderer) =>
  renderer.root.findAllByType(Input).find((input) => input.props.label === LABEL);

describe('retry-after switch threshold control', () => {
  it('shows a number field without a hint and reports edits', () => {
    const { renderer, onChange } = renderEditor({
      retryAfterSwitchThresholdSupported: true,
      retryAfterSwitchThreshold: '30',
    });
    const input = findThresholdInput(renderer);
    expect(input?.props).toMatchObject({ type: 'number', min: '0', step: '1', value: '30' });
    expect(input?.props.hint).toBeUndefined();

    act(() => {
      input?.props.onChange({ target: { value: '45' } });
    });
    expect(onChange).toHaveBeenCalledWith({ retryAfterSwitchThreshold: '45' });
    act(() => renderer.unmount());
  });

  it('shows the validation error on the field', () => {
    const { renderer } = renderEditor(
      { retryAfterSwitchThresholdSupported: true, retryAfterSwitchThreshold: '-1' },
      { retryAfterSwitchThreshold: 'non_negative_integer' }
    );
    expect(findThresholdInput(renderer)?.props.error).toBe(
      'config_management.visual.validation.non_negative_integer'
    );
    act(() => renderer.unmount());
  });

  it('hides the control when the connected Core is older than 8.1.15+1.14.0', () => {
    const { renderer } = renderEditor({ retryAfterSwitchThresholdSupported: false });
    expect(findThresholdInput(renderer)).toBeUndefined();
    act(() => renderer.unmount());
  });
});