import { useState } from 'react';
import { publicQuestion } from '../core/ai/redaction';
import type { ComposerMode } from '../core/ai/route-policy';
import { UiButton } from './UiButton';
import { UiSelect } from './UiField';
import { UiBanner } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './ui-controls.css';
import './chat.css';

const DEFAULT_CLOUD_MODELS: readonly string[] = [
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite-preview',
  'gemini-3.1-pro-preview',
];

export interface ComposerModeOption {
  readonly value: ComposerMode;
  readonly label: string;
  readonly description: string;
  readonly cloudCapable: boolean;
}

export const AUTO_HYBRID_DESCRIPTION =
  'Hybrid: uses Gemini Nano 4 on-device when ready or Cloud AI as needed.';

export const AUTO_CLOUD_FALLBACK_DESCRIPTION =
  'Auto (Cloud fallback active — Gemini Nano 4 not supported on this device).';

export const composerModes: ReadonlyArray<ComposerModeOption> = [
  {
    value: 'auto',
    label: 'Auto',
    description: AUTO_HYBRID_DESCRIPTION,
    cloudCapable: false,
  },
  {
    value: 'prefer-device',
    label: 'Device only',
    description:
      'Prioritizes local execution; hybrid fallback still requires explicit cloud review.',
    cloudCapable: false,
  },
  {
    value: 'sanitize-cloud',
    label: 'Sanitize & Cloud',
    description:
      'Rewrites locally into a standalone public question for manual inspection before cloud review.',
    cloudCapable: true,
  },
  {
    value: 'prefer-cloud',
    label: 'Cloud (Hybrid)',
    description:
      'Prepares reviewed public cloud request with local fallback eligibility if verified.',
    cloudCapable: true,
  },
  {
    value: 'cloud-only',
    label: 'Cloud',
    description:
      'Explicit public cloud request (required for gated public media or reviewed aggregate commentary).',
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
  const effectiveOnlyDevice = Boolean(onlyDeviceMode && deviceSupported);
  const effectiveDeviceReady = Boolean(deviceSupported && deviceReady);
  const lockedByPrivacy = !effectiveOnlyDevice && !cloudAvailable && !deviceSupported;

  const resolvedModes = composerModes.map(choice => {
    if (choice.value === 'auto') {
      return {
        ...choice,
        description: deviceSupported
          ? AUTO_HYBRID_DESCRIPTION
          : AUTO_CLOUD_FALLBACK_DESCRIPTION,
      };
    }
    if (choice.value === 'prefer-device' && !deviceSupported) {
      return {
        ...choice,
        label: 'Device only (Unavailable — no Nano 4)',
      };
    }
    return choice;
  });

  const visibleModes = effectiveOnlyDevice
    ? resolvedModes.filter(choice => !choice.cloudCapable)
    : resolvedModes;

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
      ? 'Cloud and on-device routing unavailable until setup completes.'
      : 'Cloud and on-device AI are unavailable in this browser environment.';

  const showCloudModelPicker =
    !effectiveOnlyDevice &&
    cloudAvailable &&
    (isCloudComposerMode(selected) || (selected === 'auto' && !effectiveDeviceReady));
  const resolvedCloudModels =
    selectedCloudModel && !DEFAULT_CLOUD_MODELS.includes(selectedCloudModel)
      ? [selectedCloudModel, ...DEFAULT_CLOUD_MODELS]
      : DEFAULT_CLOUD_MODELS;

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
    <div className="vl-mode-select">
      <div className="vl-mode-select__header">
        <UiSelect
          label="Routing intent"
          value={selected}
          disabled={disabled || lockedByPrivacy}
          fieldClassName="vl-mode-select__field"
          className="vl-mode-select__control"
          helperText={activeMode.description}
          options={visibleModes.map(choice => ({
            value: choice.value,
            label: choice.label,
            disabled:
              (choice.value === 'prefer-device' && !deviceSupported) ||
              (choice.cloudCapable && !cloudAvailable),
          }))}
          onChange={event => {
            const nextValue = event.target.value;
            if (nextValue === 'prefer-device' && !deviceSupported) {
              return;
            }
            const choice = visibleModes.find(item => item.value === nextValue);
            if (choice && !(choice.cloudCapable && !cloudAvailable)) {
              onChange(choice.value);
            }
          }}
        />
        {effectiveOnlyDevice ? (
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
            label="Intent only — cloud still requires review"
            className="vl-mode-select__badge"
          />
        ) : null}
      </div>

      {showCloudModelPicker ? (
        <div className="vl-mode-select__cloud-model">
          <UiSelect
            label="Cloud model"
            value={selectedCloudModel}
            disabled={disabled}
            fieldClassName="vl-mode-select__cloud-model-field"
            className="vl-mode-select__cloud-model-control"
            options={[
              { value: '', label: 'Default Cloud (Firebase AI Logic)' },
              ...resolvedCloudModels.map(modelName => ({
                value: modelName,
                label: modelName,
              })),
            ]}
            onChange={event => {
              onCloudModelChange?.(event.target.value);
            }}
          />
        </div>
      ) : null}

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

      <details className="vl-mode-select__details">
        <summary className="vl-mode-select__summary">
          All routing modes
        </summary>
        <ul className="vl-mode-select__list">
          {visibleModes.map(choice => {
            const isActive = choice.value === selected;
            const isDisabledChoice =
              (choice.value === 'prefer-device' && !deviceSupported) ||
              (choice.cloudCapable && !cloudAvailable);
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
    </div>
  );
}
