import { useState, useSyncExternalStore } from 'react';
import { publicQuestion } from '../core/ai/redaction';
import type { ComposerMode } from '../core/ai/route-policy';
import {
  formatCloudModelOptionLabel,
  formatServerModelName,
  readServerCloudModels,
  subscribeServerCloudModels,
} from '../core/policy/server-models-and-privacy';
import { UiButton } from './UiButton';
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
  selectedCloudModel = '',
  onCloudModelChange,
}: ChatControlsProps) {
  const [verifying, setVerifying] = useState(false);
  const serverModels = useSyncExternalStore(
    subscribeServerCloudModels,
    readServerCloudModels,
    readServerCloudModels,
  );

  const effectiveOnlyDevice = Boolean(onlyDeviceMode && deviceSupported);
  const effectiveDeviceReady = Boolean(deviceSupported && deviceReady);
  const lockedByStrictPending = !effectiveOnlyDevice && strictState === 'STRICT_PENDING';
  const lockedByPrivacy =
    lockedByStrictPending || (!effectiveOnlyDevice && !cloudAvailable && !deviceSupported);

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
      disabled:
        choice.cloudCapable &&
        (!cloudAvailable || effectiveOnlyDevice || strictState === 'STRICT_PENDING'),
    };
  });

  const selected: ComposerMode = effectiveOnlyDevice
    ? mode === 'auto'
      ? 'auto'
      : 'prefer-device'
    : lockedByPrivacy
      ? 'auto'
      : !deviceSupported && mode === 'prefer-device'
        ? 'auto'
        : !cloudAvailable && isCloudComposerMode(mode)
          ? 'auto'
          : mode;

  const activeMode =
    visibleModes.find(choice => choice.value === selected) ?? visibleModes[0]!;
  const lockedReason =
    strictState === 'STRICT_PENDING'
      ? 'Cloud routing modes disabled while Device Only verification is pending.'
      : 'Cloud and on-device AI are unavailable in this browser environment.';

  const serverModelOptions = serverModels.models.slice(0, 4);
  const resolvedSelectedModel =
    selectedCloudModel && serverModelOptions.includes(selectedCloudModel)
      ? selectedCloudModel
      : serverModels.defaultModel;

  const showCloudModelPicker =
    compact ||
    (!effectiveOnlyDevice &&
      cloudAvailable &&
      (isCloudComposerMode(selected) || (selected === 'auto' && !effectiveDeviceReady)));

  const cloudModelSelectDisabled =
    disabled ||
    lockedByPrivacy ||
    !cloudAvailable ||
    effectiveOnlyDevice ||
    selected === 'prefer-device';

  async function handleVerifyDeviceOnly() {
    if (!onVerifyDeviceOnly || verifying) return;
    setVerifying(true);
    try {
      await onVerifyDeviceOnly();
    } finally {
      setVerifying(false);
    }
  }

  return (
    <div className={compact ? 'vl-mode-select vl-mode-select--compact' : 'vl-mode-select'}>
      <div className="vl-mode-select__header">
        <UiSelect
          label={compact ? 'Firebase AI mode' : 'Routing intent'}
          value={selected}
          title={activeMode.description}
          disabled={disabled || lockedByPrivacy}
          fieldClassName="vl-mode-select__field"
          className="vl-mode-select__control"
          helperText={compact ? undefined : activeMode.description}
          options={visibleModes.map(choice => ({
            value: choice.value,
            label: choice.label,
            disabled:
              Boolean(choice.disabled) ||
              (choice.value === 'prefer-device' && !deviceSupported) ||
              (choice.cloudCapable &&
                (!cloudAvailable || effectiveOnlyDevice || strictState === 'STRICT_PENDING')),
          }))}
          onChange={event => {
            const nextValue = event.target.value;
            if (nextValue === 'prefer-device' && !deviceSupported) {
              return;
            }
            const choice = visibleModes.find(item => item.value === nextValue);
            if (choice && !choice.disabled) {
              onChange(choice.value);
            }
          }}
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

        {!compact ? (
          effectiveOnlyDevice ? (
            <UiStatusPill
              tone="privacy"
              icon="shield"
              label="Device only (Cloud hidden by setting)"
              className="vl-mode-select__badge"
            />
          ) : !deviceSupported && selected === 'auto' && cloudAvailable ? (
            <UiStatusPill
              tone="cloud"
              icon="cloud"
              label="Auto · Cloud fallback active"
              className="vl-mode-select__badge"
            />
          ) : !lockedByPrivacy && activeMode.cloudCapable ? (
            <UiStatusPill
              tone="cloud"
              icon="eye"
              label="Firebase AI Logic Cloud"
              className="vl-mode-select__badge"
            />
          ) : null
        ) : null}
      </div>

      {lockedByPrivacy ? (
        <UiBanner
          tone={strictState === 'STRICT_PENDING' ? 'warning' : 'privacy'}
          icon={strictState === 'STRICT_PENDING' ? 'warning' : 'shield'}
          message={lockedReason}
          className="vl-mode-select__lock"
          action={
            strictState === 'STRICT_PENDING' && onVerifyDeviceOnly ? (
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
