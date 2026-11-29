import { useId, useRef } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';
import { UiButton, UiIcon } from './UiButton';
import type { UiIconName } from './UiButton';
import './ui-controls.css';

export interface UiSwitchProps {
  id?: string | undefined;
  label: string;
  description?: string | undefined;
  checked: boolean;
  onCheckedChange: (nextChecked: boolean) => void;
  pending?: boolean | undefined;
  pendingLabel?: string | undefined;
  disabled?: boolean | undefined;
  disabledReason?: string | undefined;
  className?: string | undefined;
}

export function UiSwitch({
  id,
  label,
  description,
  checked,
  onCheckedChange,
  pending = false,
  pendingLabel = 'Updating…',
  disabled = false,
  disabledReason,
  className,
}: UiSwitchProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const descId = description ? `${inputId}-desc` : undefined;
  const reasonId = disabledReason ? `${inputId}-reason` : undefined;
  const describedBy = [descId, reasonId].filter(Boolean).join(' ') || undefined;
  const isLocked = disabled || pending;

  function handleChange(event: ChangeEvent<HTMLInputElement>) {
    if (isLocked) return;
    onCheckedChange(event.currentTarget.checked);
  }

  return (
    <div className={className ? `vl-switch ${className}` : 'vl-switch'}>
      <label
        htmlFor={inputId}
        className={
          isLocked
            ? 'vl-switch__row vl-switch__row--disabled'
            : 'vl-switch__row'
        }
      >
        <span className="vl-switch__text">
          <span className="vl-switch__label">{label}</span>
          {description ? (
            <span id={descId} className="vl-switch__description">
              {description}
            </span>
          ) : null}
        </span>

        <span className="vl-switch__control">
          {pending ? (
            <span className="vl-switch__pending" aria-hidden="true">
              <span className="vl-spinner" />
              <span>{pendingLabel}</span>
            </span>
          ) : null}
          <input
            id={inputId}
            type="checkbox"
            role="switch"
            className="vl-switch__input"
            checked={checked}
            disabled={isLocked}
            aria-busy={pending ? 'true' : undefined}
            aria-describedby={describedBy}
            onChange={handleChange}
          />
          <span className="vl-switch__track" aria-hidden="true">
            <span className="vl-switch__thumb" />
          </span>
        </span>
      </label>
      {disabledReason ? (
        <span id={reasonId} className="vl-field__helper">
          {disabledReason}
        </span>
      ) : null}
    </div>
  );
}

export interface UiTabItem {
  id: string;
  label: string;
  icon?: UiIconName | undefined;
  disabled?: boolean | undefined;
  panelId?: string | undefined;
}

export type UiTabsVariant = 'segmented' | 'underline';

export interface UiTabsProps {
  tabs: readonly UiTabItem[];
  activeId: string;
  onSelect: (id: string) => void;
  label: string;
  variant?: UiTabsVariant | undefined;
  className?: string | undefined;
}

export function UiTabs({
  tabs,
  activeId,
  onSelect,
  label,
  variant = 'segmented',
  className,
}: UiTabsProps) {
  const instanceId = useId();
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const hasEnabledActive = tabs.some(
    tab => tab.id === activeId && !tab.disabled,
  );
  const fallbackTabIndex = tabs.findIndex(tab => !tab.disabled);

  function moveFocus(startIndex: number, step: 1 | -1) {
    const count = tabs.length;
    if (count === 0) return;
    for (let offset = 1; offset <= count; offset++) {
      const candidateIndex = (startIndex + step * offset + count) % count;
      const candidate = tabs[candidateIndex];
      if (candidate && !candidate.disabled) {
        tabRefs.current[candidateIndex]?.focus();
        onSelect(candidate.id);
        return;
      }
    }
  }

  function focusEdge(fromEnd: boolean) {
    const indices = fromEnd
      ? Array.from({ length: tabs.length }, (_, i) => tabs.length - 1 - i)
      : Array.from({ length: tabs.length }, (_, i) => i);
    for (const index of indices) {
      const candidate = tabs[index];
      if (candidate && !candidate.disabled) {
        tabRefs.current[index]?.focus();
        onSelect(candidate.id);
        return;
      }
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault();
        moveFocus(index, 1);
        break;
      case 'ArrowLeft':
        event.preventDefault();
        moveFocus(index, -1);
        break;
      case 'Home':
        event.preventDefault();
        focusEdge(false);
        break;
      case 'End':
        event.preventDefault();
        focusEdge(true);
        break;
    }
  }

  const classes = ['vl-tabs', `vl-tabs--${variant}`, className ?? '']
    .filter(Boolean)
    .join(' ');

  return (
    <div role="tablist" aria-label={label} className={classes}>
      {tabs.map((tab, index) => {
        const isActive = tab.id === activeId;
        const isTabStop = hasEnabledActive
          ? isActive
          : index === fallbackTabIndex;
        const tabClass = isActive ? 'vl-tab vl-selected' : 'vl-tab';
        return (
          <button
            key={tab.id}
            ref={node => {
              tabRefs.current[index] = node;
            }}
            type="button"
            role="tab"
            id={`${instanceId}-tab-${tab.id}`}
            aria-selected={isActive}
            aria-controls={tab.panelId}
            disabled={tab.disabled}
            tabIndex={isTabStop ? 0 : -1}
            className={tabClass}
            onClick={() => {
              if (!tab.disabled) {
                onSelect(tab.id);
              }
            }}
            onKeyDown={event => handleKeyDown(event, index)}
          >
            {tab.icon ? <UiIcon name={tab.icon} size={16} /> : null}
            <span>{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export interface UiChipProps {
  label: string;
  index?: string | number | undefined;
  locator?: string | undefined;
  icon?: UiIconName | undefined;
  selected?: boolean | undefined;
  disabled?: boolean | undefined;
  onClick?: (() => void) | undefined;
  onRemove?: (() => void) | undefined;
  removeLabel?: string | undefined;
  className?: string | undefined;
}

export function UiChip({
  label,
  index,
  locator,
  icon,
  selected = false,
  disabled = false,
  onClick,
  onRemove,
  removeLabel,
  className,
}: UiChipProps) {
  const content = (
    <>
      {index !== undefined ? (
        <span className="vl-chip__index">[{index}]</span>
      ) : null}
      {icon ? <UiIcon name={icon} size={14} /> : null}
      <span className="vl-chip__label">{label}</span>
      {locator ? <span className="vl-chip__locator">{locator}</span> : null}
    </>
  );

  if (onRemove) {
    const groupClass = className ? `vl-chip-group ${className}` : 'vl-chip-group';
    return (
      <span className={groupClass}>
        {onClick ? (
          <button
            type="button"
            className={selected ? 'vl-chip vl-selected' : 'vl-chip'}
            aria-pressed={selected ? true : undefined}
            disabled={disabled}
            onClick={onClick}
          >
            {content}
          </button>
        ) : (
          <span className="vl-chip__content vl-btn__label">{content}</span>
        )}
        <UiButton
          variant="icon"
          icon="close"
          iconSize={16}
          aria-label={removeLabel ?? `Remove ${label}`}
          disabled={disabled}
          className="vl-chip-group__remove"
          onClick={onRemove}
        />
      </span>
    );
  }

  const chipClass = [
    'vl-chip',
    selected ? 'vl-selected' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      className={chipClass}
      aria-pressed={selected ? true : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      {content}
    </button>
  );
}

export type UiStatusTone =
  | 'neutral'
  | 'privacy'
  | 'cloud'
  | 'vault'
  | 'warning'
  | 'danger';

const DEFAULT_STATUS_ICONS: Record<UiStatusTone, UiIconName> = {
  neutral: 'info',
  privacy: 'shield',
  cloud: 'cloud',
  vault: 'lock',
  warning: 'warning',
  danger: 'warning',
};

export interface UiStatusPillProps {
  label: string;
  tone?: UiStatusTone | undefined;
  pending?: boolean | undefined;
  icon?: UiIconName | undefined;
  className?: string | undefined;
}

export function UiStatusPill({
  label,
  tone = 'neutral',
  pending = false,
  icon,
  className,
}: UiStatusPillProps) {
  const effectiveTone: UiStatusTone =
    pending && tone !== 'neutral' ? 'warning' : tone;
  const effectiveIcon =
    icon ?? (pending ? 'refresh' : DEFAULT_STATUS_ICONS[effectiveTone]);
  const classes = ['vl-pill', `vl-pill--${effectiveTone}`, className ?? '']
    .filter(Boolean)
    .join(' ');

  return (
    <span className={classes}>
      <UiIcon name={effectiveIcon} size={14} />
      <span>{label}</span>
    </span>
  );
}
