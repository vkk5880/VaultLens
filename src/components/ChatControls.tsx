import { useState } from 'react';
import { publicQuestion } from '../core/ai/redaction';
import type { ComposerMode } from '../core/ai/route-policy';
import { UiButton } from './UiButton';
import { UiSelect } from './UiField';
import { UiBanner } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './ui-controls.css';

export interface ComposerModeOption {
  readonly value: ComposerMode;
  readonly label: string;
  readonly description: string;
  readonly cloudCapable: boolean;
}

export const composerModes: ReadonlyArray<ComposerModeOption> = [
  {
    value: 'auto',
    label: 'Auto — local first',
    description:
      'Uses on-device model when ready; requires explicit review before any cloud fallback.',
    cloudCapable: false,
  },
  {
    value: 'prefer-device',
    label: 'Prefer device',
    description:
      'Prioritizes local execution; hybrid fallback still requires explicit cloud review.',
    cloudCapable: false,
  },
  {
    value: 'sanitize-cloud',
    label: 'Sanitize & cloud',
    description:
      'Rewrites locally into a standalone public question for manual inspection before cloud review.',
    cloudCapable: true,
  },
  {
    value: 'prefer-cloud',
    label: 'Prefer cloud',
    description:
      'Prepares reviewed public cloud request with local fallback eligibility if verified.',
    cloudCapable: true,
  },
  {
    value: 'cloud-only',
    label: 'Cloud only',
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
  onlineAllowed?: boolean | undefined;
  onVerifyDeviceOnly?: (() => Promise<void> | void) | undefined;
}

export function ChatControls({
  mode,
  disabled,
  onChange,
  strictState = 'STRICT_READY',
  cloudAvailable = true,
  onVerifyDeviceOnly,
}: ChatControlsProps) {
  const [verifying, setVerifying] = useState(false);
  const lockedByPrivacy = !cloudAvailable || strictState === 'STRICT_PENDING';
  const selected: ComposerMode = lockedByPrivacy ? 'auto' : mode;
  const activeMode =
    composerModes.find(choice => choice.value === selected) ?? composerModes[0]!;
  const lockedReason =
    strictState === 'STRICT_PENDING'
      ? 'Cloud routing modes disabled while Device Only verification is pending.'
      : 'Cloud routing modes disabled while Device Only has no verified online release.';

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
          options={composerModes.map(choice => ({
            value: choice.value,
            label: choice.label,
          }))}
          onChange={event => {
            const choice = composerModes.find(
              item => item.value === event.target.value,
            );
            if (choice) {
              onChange(choice.value);
            }
          }}
        />
        {!lockedByPrivacy && activeMode.cloudCapable ? (
          <UiStatusPill
            tone="cloud"
            icon="eye"
            label="Intent only — cloud still requires review"
            className="vl-mode-select__badge"
          />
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

      <details className="vl-mode-select__details">
        <summary className="vl-mode-select__summary">
          All routing modes
        </summary>
        <ul className="vl-mode-select__list">
          {composerModes.map(choice => {
            const isActive = choice.value === selected;
            return (
              <li
                key={choice.value}
                className={
                  isActive
                    ? 'vl-mode-select__item vl-selected'
                    : 'vl-mode-select__item'
                }
                aria-current={isActive ? 'true' : undefined}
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
