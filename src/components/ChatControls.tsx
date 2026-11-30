import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { publicQuestion } from '../core/ai/redaction';
import type { ComposerMode } from '../core/ai/route-policy';
import {
  formatCloudModelOptionLabel,
  formatServerModelName,
  readServerCloudModels,
  subscribeServerCloudModels,
} from '../core/policy/server-models-and-privacy';
import { UiButton, UiIcon } from './UiButton';
import { UiSelect } from './UiField';
import { UiBanner } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './ui-controls.css';
import './chat.css';

export interface ComposerModeOption {
  readonly value: ComposerMode;
  readonly label: string;
  readonly description: string;
  readonly cloudCapable: boolean;
  readonly disabled?: boolean | undefined;
}

export const AUTO_HYBRID_DESCRIPTION =
  'Firebase Hybrid: uses Gemini Nano 4 locally when ready, or falls back to Cloud AI.';

export const AUTO_CLOUD_FALLBACK_DESCRIPTION =
  'Auto Cloud fallback active (Gemini Nano 4 not available on this device).';

const SANITIZE_CLOUD_OPTION: ComposerModeOption = {
  value: 'sanitize-cloud',
  label: 'Sanitize & Cloud (Firebase AI)',
  description:
    'Rewrites locally into a standalone public question before Firebase AI Logic Cloud execution.',
  cloudCapable: true,
};

export const composerModes: ReadonlyArray<ComposerModeOption> = [
  {
    value: 'auto',
    label: 'Auto (Prefer On-Device)',
    description: AUTO_HYBRID_DESCRIPTION,
    cloudCapable: false,
  },
  {
    value: 'prefer-device',
    label: 'On-Device Only (Nano 4)',
    description: 'Strictly runs on local Gemini Nano 4 without Cloud AI.',
    cloudCapable: false,
  },
  {
    value: 'prefer-cloud',
    label: 'Prefer Cloud (Firebase AI)',
    description: 'Primary Firebase AI Logic Cloud execution with on-device fallback if offline.',
    cloudCapable: true,
  },
  {
    value: 'cloud-only',
    label: 'Cloud Only (Firebase AI)',
    description: 'Direct Firebase AI Logic Cloud model execution.',
    cloudCapable: true,
  },
];

export function preferLocal(
  mode: ComposerMode,
  ready: boolean,
  cloudAvailable = true,
) {
  return (
    ready &&
    (mode === 'auto' ||
      mode === 'prefer-device' ||
      (mode === 'prefer-cloud' && !cloudAvailable))
  );
}

export function isCloudComposerMode(mode: ComposerMode): boolean {
  return (
    mode === 'sanitize-cloud' ||
    mode === 'prefer-cloud' ||
    mode === 'cloud-only'
  );
}

export function resolveCloudQuickMode(question: string): ComposerMode {
  return question.trim().length > 0 && !publicQuestion(question, [])
    ? 'sanitize-cloud'
    : 'prefer-cloud';
}

export interface ChatControlsProps {
  mode: ComposerMode;
  disabled: boolean;
  onChange: (mode: ComposerMode) => void;
  compact?: boolean | undefined;
  strictState?: 'STRICT_PENDING' | 'STRICT_READY' | 'ONLINE_ALLOWED' | undefined;
  cloudAvailable?: boolean | undefined;
  deviceReady?: boolean | undefined;
  deviceSupported?: boolean | undefined;
  onlineAllowed?: boolean | undefined;
  onVerifyDeviceOnly?: (() => Promise<void> | void) | undefined;
  onlyDeviceMode?: boolean | undefined;
  cloudModels?: readonly string[] | undefined;
  selectedCloudModel?: string | undefined;
  onCloudModelChange?: ((model: string) => void) | undefined;
}

export function ChatControls({
  mode,
  disabled,
  onChange,
  compact = false,
  strictState = 'STRICT_READY',
  cloudAvailable = true,
  deviceReady = false,
  deviceSupported = true,
  onVerifyDeviceOnly,
  onlyDeviceMode = false,
  cloudModels,
  selectedCloudModel = '',
  onCloudModelChange,
}: ChatControlsProps) {
  const [verifying, setVerifying] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [showAllModels, setShowAllModels] = useState(false);
  const pickerRef = useRef<HTMLDivElement>(null);
  const serverModels = useSyncExternalStore(
    subscribeServerCloudModels,
    readServerCloudModels,
    readServerCloudModels,
  );

  useEffect(() => {
    if (!pickerOpen) return;
    function onPointerDown(event: MouseEvent) {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        setPickerOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setPickerOpen(false);
      }
    }
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [pickerOpen]);

  const effectiveOnlyDevice = Boolean(onlyDeviceMode && deviceSupported);
  const effectiveDeviceReady = Boolean(deviceSupported && deviceReady);
  const strictPending = strictState === 'STRICT_PENDING' && !effectiveOnlyDevice;
  const lockedByPrivacy = !effectiveOnlyDevice && !cloudAvailable && !deviceSupported;

  const baseModes =
    mode === 'sanitize-cloud'
      ? [...composerModes, SANITIZE_CLOUD_OPTION]
      : composerModes;

  const visibleModes: ReadonlyArray<ComposerModeOption> = baseModes.map(choice => {
    if (choice.value === 'auto') {
      return {
        ...choice,
        description: deviceSupported
          ? AUTO_HYBRID_DESCRIPTION
          : AUTO_CLOUD_FALLBACK_DESCRIPTION,
      };
    }
    if (choice.value === 'prefer-device') {
      return {
        ...choice,
        label: deviceSupported ? 'On-Device Only (Nano 4)' : 'On-Device Only (No Nano 4)',
        disabled: !deviceSupported,
      };
    }
    return {
      ...choice,
      disabled: Boolean(
        choice.cloudCapable && (!cloudAvailable || effectiveOnlyDevice || strictPending),
      ),
    };
  });

  const selected: ComposerMode = effectiveOnlyDevice
    ? mode === 'auto'
      ? 'auto'
      : 'prefer-device'
    : lockedByPrivacy
      ? 'auto'
      : strictPending && isCloudComposerMode(mode)
        ? 'auto'
        : !deviceSupported && mode === 'prefer-device'
          ? 'auto'
          : !cloudAvailable && isCloudComposerMode(mode)
            ? 'auto'
            : mode;

  const activeMode =
    visibleModes.find(choice => choice.value === selected) ?? visibleModes[0]!;
  const lockedReason =
    'Cloud and on-device AI are unavailable in this browser environment.';
  const strictPendingReason =
    'Cloud routing modes disabled while Device Only verification is pending.';

  const trimmedSelectedModel = selectedCloudModel.trim();
  const mergedModels = Array.from(
    new Set([
      ...serverModels.models,
      ...(cloudModels ?? []),
      ...(trimmedSelectedModel ? [trimmedSelectedModel] : []),
    ]),
  );
  const serverModelOptions = showAllModels
    ? mergedModels
    : mergedModels.slice(0, 4);
  const resolvedSelectedModel = trimmedSelectedModel || serverModels.defaultModel;

  const showCloudModelPicker =
    !effectiveOnlyDevice &&
    !strictPending &&
    cloudAvailable &&
    (isCloudComposerMode(selected) ||
      (selected === 'auto' && !effectiveDeviceReady) ||
      (compact && selected !== 'prefer-device'));

  const cloudModelSelectDisabled =
    disabled ||
    lockedByPrivacy ||
    strictPending ||
    !cloudAvailable ||
    effectiveOnlyDevice ||
    selected === 'prefer-device';

  const isLocalActive =
    effectiveOnlyDevice ||
    strictPending ||
    selected === 'prefer-device' ||
    (selected === 'auto' && effectiveDeviceReady);

  const compactPillLabel = (() => {
    if (effectiveOnlyDevice || selected === 'prefer-device') {
      return deviceSupported ? 'Nano 4 · Local' : 'On-Device';
    }
    if (strictPending) {
      return deviceSupported ? 'Auto · Local' : 'Device Only';
    }
    if (selected === 'sanitize-cloud') {
      return 'Sanitize · Cloud';
    }
    const modelName = formatServerModelName(resolvedSelectedModel);
    if (selected === 'auto') {
      return effectiveDeviceReady
        ? 'Auto · Nano 4'
        : cloudAvailable
          ? `Auto · ${modelName}`
          : 'Auto · Local';
    }
    return modelName;
  })();

  async function handleVerifyDeviceOnly() {
    if (!onVerifyDeviceOnly || verifying) return;
    setVerifying(true);
    try {
      await onVerifyDeviceOnly();
    } finally {
      setVerifying(false);
    }
  }

  function handleSelectChange(nextValue: string) {
    if (nextValue === 'prefer-device' && !deviceSupported) {
      return;
    }
    const choice = visibleModes.find(item => item.value === nextValue);
    if (choice && !choice.disabled) {
      onChange(choice.value);
    }
  }

  if (compact) {
    return (
      <div className="vl-mode-select vl-mode-select--compact" ref={pickerRef}>
        <select
          aria-label="Routing intent"
          tabIndex={-1}
          className="vl-sr-only"
          value={selected}
          disabled={disabled || lockedByPrivacy || strictPending}
          onChange={event => handleSelectChange(event.target.value)}
        >
          {visibleModes.map(choice => {
            const isDisabledChoice =
              Boolean(choice.disabled) ||
              (choice.value === 'prefer-device' && !deviceSupported) ||
              (choice.cloudCapable &&
                (!cloudAvailable || effectiveOnlyDevice || strictPending));
            return (
              <option
                key={choice.value}
                value={choice.value}
                disabled={isDisabledChoice}
              >
                {choice.label}
              </option>
            );
          })}
        </select>

        <div className="vl-model-picker">
          <button
            type="button"
            className={
              isLocalActive
                ? 'vl-model-pill vl-model-pill--local'
                : 'vl-model-pill vl-model-pill--cloud'
            }
            aria-haspopup="dialog"
            aria-expanded={pickerOpen}
            aria-label="Model and routing mode"
            title={activeMode.description}
            disabled={disabled || lockedByPrivacy}
            onClick={() => setPickerOpen(prev => !prev)}
          >
            <UiIcon name={isLocalActive ? 'shield' : 'cloud'} size={14} />
            <span className="vl-model-pill__label">{compactPillLabel}</span>
            <UiIcon
              name="chevron"
              direction={pickerOpen ? 'up' : 'down'}
              size={14}
            />
          </button>

          {pickerOpen ? (
            <div
              className="vl-model-popover"
              role="dialog"
              aria-label="Choose AI model and routing mode"
            >
              <div className="vl-model-popover__section">
                <div className="vl-model-popover__heading">Routing mode</div>
                <div className="vl-model-popover__list" role="radiogroup" aria-label="Routing mode">
                  {visibleModes.map(choice => {
                    const isActive = choice.value === selected;
                    const isDisabledChoice =
                      Boolean(choice.disabled) ||
                      (choice.value === 'prefer-device' && !deviceSupported) ||
                      (choice.cloudCapable &&
                        (!cloudAvailable || effectiveOnlyDevice || strictPending));
                    return (
                      <button
                        key={choice.value}
                        type="button"
                        role="radio"
                        aria-checked={isActive}
                        disabled={disabled || isDisabledChoice}
                        className={
                          isActive
                            ? 'vl-model-popover__option vl-model-popover__option--active'
                            : 'vl-model-popover__option'
                        }
                        onClick={() => {
                          if (isDisabledChoice) return;
                          onChange(choice.value);
                          if (choice.value === 'prefer-device') {
                            setPickerOpen(false);
                          }
                        }}
                      >
                        <div className="vl-model-popover__option-main">
                          <span className="vl-model-popover__option-title">
                            {choice.label}
                          </span>
                          <span className="vl-model-popover__option-desc">
                            {choice.description}
                          </span>
                        </div>
                        {isDisabledChoice ? (
                          <UiIcon name="lock" size={14} />
                        ) : isActive ? (
                          <UiIcon name="check" size={14} />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>

              {showCloudModelPicker && !cloudModelSelectDisabled ? (
                <div className="vl-model-popover__section vl-model-popover__section--models">
                  <div className="vl-model-popover__heading-row">
                    <span className="vl-model-popover__heading">Cloud model</span>
                    {mergedModels.length > 4 ? (
                      <button
                        type="button"
                        className="vl-model-popover__more-btn"
                        onClick={() => setShowAllModels(prev => !prev)}
                      >
                        {showAllModels ? 'Show fewer' : 'Show all models'}
                      </button>
                    ) : null}
                  </div>
                  <div className="vl-model-popover__models" role="radiogroup" aria-label="Cloud model">
                    {serverModelOptions.map(modelId => {
                      const isModelActive = modelId === resolvedSelectedModel;
                      return (
                        <button
                          key={modelId}
                          type="button"
                          role="radio"
                          aria-checked={isModelActive}
                          className={
                            isModelActive
                              ? 'vl-model-popover__model vl-model-popover__model--active'
                              : 'vl-model-popover__model'
                          }
                          onClick={() => {
                            onCloudModelChange?.(modelId);
                            setPickerOpen(false);
                          }}
                        >
                          <span>
                            {formatCloudModelOptionLabel(modelId, serverModels.defaultModel)}
                          </span>
                          {isModelActive ? <UiIcon name="check" size={14} /> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {strictPending && onVerifyDeviceOnly ? (
          <UiButton
            variant="outline"
            icon="shield"
            className="vl-model-verify-btn"
            busy={verifying}
            disabled={disabled || verifying}
            onClick={() => void handleVerifyDeviceOnly()}
          >
            Verify Device Only
          </UiButton>
        ) : null}
      </div>
    );
  }

  return (
    <div className="vl-mode-select">
      <div className="vl-mode-select__header">
        <UiSelect
          label="Routing intent"
          value={selected}
          title={activeMode.description}
          disabled={disabled || lockedByPrivacy || strictPending}
          fieldClassName="vl-mode-select__field"
          className="vl-mode-select__control"
          helperText={activeMode.description}
          options={visibleModes.map(choice => ({
            value: choice.value,
            label: choice.label,
            disabled:
              Boolean(choice.disabled) ||
              (choice.value === 'prefer-device' && !deviceSupported) ||
              (choice.cloudCapable &&
                (!cloudAvailable || effectiveOnlyDevice || strictPending)),
          }))}
          onChange={event => handleSelectChange(event.target.value)}
        />

        {showCloudModelPicker ? (
          <div className="vl-mode-select__cloud-model">
            <UiSelect
              label="Cloud model"
              value={resolvedSelectedModel}
              title={`Cloud model: ${formatServerModelName(resolvedSelectedModel)}`}
              disabled={cloudModelSelectDisabled}
              fieldClassName="vl-mode-select__cloud-model-field"
              className="vl-mode-select__cloud-model-control"
              options={serverModelOptions.map(modelId => ({
                value: modelId,
                label: formatCloudModelOptionLabel(modelId, serverModels.defaultModel),
              }))}
              onChange={event => {
                onCloudModelChange?.(event.target.value);
              }}
            />
          </div>
        ) : null}

        {effectiveOnlyDevice ? (
          <UiStatusPill
            tone="privacy"
            icon="shield"
            label="Device only (Cloud hidden by setting)"
            className="vl-mode-select__badge"
          />
        ) : !strictPending && !deviceSupported && selected === 'auto' && cloudAvailable ? (
          <UiStatusPill
            tone="cloud"
            icon="cloud"
            label="Auto · Cloud fallback active"
            className="vl-mode-select__badge"
          />
        ) : !strictPending && !lockedByPrivacy && activeMode.cloudCapable ? (
          <UiStatusPill
            tone="cloud"
            icon="eye"
            label="Firebase AI Logic Cloud"
            className="vl-mode-select__badge"
          />
        ) : null}
      </div>

      {lockedByPrivacy ? (
        <UiBanner
          tone="privacy"
          icon="shield"
          message={lockedReason}
          className="vl-mode-select__lock"
        />
      ) : strictPending ? (
        <UiBanner
          tone="privacy"
          icon="shield"
          message={strictPendingReason}
          className="vl-mode-select__lock"
          action={
            onVerifyDeviceOnly ? (
              <UiButton
                variant="outline"
                icon="shield"
                busy={verifying}
                disabled={disabled || verifying}
                onClick={() => void handleVerifyDeviceOnly()}
              >
                Verify Device Only
              </UiButton>
            ) : undefined
          }
        />
      ) : null}

      {!compact ? (
        <details className="vl-mode-select__details">
          <summary className="vl-mode-select__summary">
            All routing modes
          </summary>
          <ul className="vl-mode-select__list">
            {visibleModes.map(choice => {
              const isActive = choice.value === selected;
              const isDisabledChoice =
                Boolean(choice.disabled) ||
                (choice.value === 'prefer-device' && !deviceSupported) ||
                (choice.cloudCapable && (!cloudAvailable || effectiveOnlyDevice));
              const itemClass = [
                'vl-mode-select__item',
                isActive ? 'vl-selected' : '',
                isDisabledChoice ? 'vl-mode-select__item--disabled' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <li
                  key={choice.value}
                  className={itemClass}
                  aria-current={isActive ? 'true' : undefined}
                  aria-disabled={isDisabledChoice ? 'true' : undefined}
                >
                  <span className="vl-mode-select__item-title">
                    {choice.label}
                  </span>
                  <span className="vl-mode-select__item-desc">
                    {choice.description}
                  </span>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
