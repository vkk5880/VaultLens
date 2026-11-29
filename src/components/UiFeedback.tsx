import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { UiButton, UiIcon } from './UiButton';
import type { UiIconName } from './UiButton';
import './ui-controls.css';

export interface UiMenuItem {
  id: string;
  label: string;
  icon?: UiIconName | undefined;
  tone?: 'default' | 'danger' | undefined;
  disabled?: boolean | undefined;
  disabledReason?: string | undefined;
  onSelect: () => void;
}

export interface UiMenuProps {
  label: string;
  items: readonly UiMenuItem[];
  triggerVariant?: 'outline' | 'secondary' | 'ghost' | 'icon' | undefined;
  triggerIcon?: UiIconName | undefined;
  align?: 'start' | 'end' | undefined;
  className?: string | undefined;
}

export function UiMenu({
  label,
  items,
  triggerVariant = 'outline',
  triggerIcon,
  align = 'start',
  className,
}: UiMenuProps) {
  const menuId = useId();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [open, setOpen] = useState(false);
  const focusTargetRef = useRef<'first' | 'last'>('first');
  const itemsRef = useRef(items);
  itemsRef.current = items;

  useEffect(() => {
    if (!open) return;

    const currentItems = itemsRef.current;
    const indices =
      focusTargetRef.current === 'last'
        ? Array.from({ length: currentItems.length }, (_, i) => currentItems.length - 1 - i)
        : Array.from({ length: currentItems.length }, (_, i) => i);

    for (const index of indices) {
      if (!currentItems[index]?.disabled) {
        itemRefs.current[index]?.focus();
        break;
      }
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;

    function handleOutside(event: MouseEvent | PointerEvent) {
      const target = event.target;
      if (target instanceof Node && wrapRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    }

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('pointerdown', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('pointerdown', handleOutside);
    };
  }, [open]);

  function openMenu(target: 'first' | 'last') {
    focusTargetRef.current = target;
    setOpen(true);
  }

  function closeAndRestoreFocus() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function moveMenuFocus(startIndex: number, step: 1 | -1) {
    const count = items.length;
    if (count === 0) return;
    for (let offset = 1; offset <= count; offset++) {
      const candidateIndex = (startIndex + step * offset + count) % count;
      if (!items[candidateIndex]?.disabled) {
        itemRefs.current[candidateIndex]?.focus();
        return;
      }
    }
  }

  function focusEdge(fromEnd: boolean) {
    const indices = fromEnd
      ? Array.from({ length: items.length }, (_, i) => items.length - 1 - i)
      : Array.from({ length: items.length }, (_, i) => i);
    for (const index of indices) {
      if (!items[index]?.disabled) {
        itemRefs.current[index]?.focus();
        return;
      }
    }
  }

  function handleTriggerKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      openMenu('first');
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      openMenu('last');
    } else if (event.key === 'Escape' && open) {
      event.preventDefault();
      closeAndRestoreFocus();
    }
  }

  function handleMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const activeIndex = itemRefs.current.findIndex(
      node => node === document.activeElement,
    );
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        moveMenuFocus(activeIndex >= 0 ? activeIndex : -1, 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveMenuFocus(activeIndex >= 0 ? activeIndex : 0, -1);
        break;
      case 'Home':
        event.preventDefault();
        focusEdge(false);
        break;
      case 'End':
        event.preventDefault();
        focusEdge(true);
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        closeAndRestoreFocus();
        break;
      case 'Tab':
        setOpen(false);
        break;
    }
  }

  const wrapClass = className ? `vl-menu-wrap ${className}` : 'vl-menu-wrap';
  const menuClass =
    align === 'end' ? 'vl-menu vl-menu--end' : 'vl-menu';

  return (
    <div ref={wrapRef} className={wrapClass}>
      {triggerVariant === 'icon' ? (
        <UiButton
          ref={triggerRef}
          variant="icon"
          icon={triggerIcon ?? 'more'}
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => {
            if (open) {
              setOpen(false);
            } else {
              openMenu('first');
            }
          }}
          onKeyDown={handleTriggerKeyDown}
        />
      ) : (
        <UiButton
          ref={triggerRef}
          variant={triggerVariant}
          icon={triggerIcon ?? 'chevron'}
          iconPosition={triggerIcon ? 'start' : 'end'}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => {
            if (open) {
              setOpen(false);
            } else {
              openMenu('first');
            }
          }}
          onKeyDown={handleTriggerKeyDown}
        >
          {label}
        </UiButton>
      )}

      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label={label}
          className={menuClass}
          onKeyDown={handleMenuKeyDown}
        >
          {items.map((item, index) => {
            const itemClass = [
              'vl-menu__item',
              item.tone === 'danger' ? 'vl-menu__item--danger' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <button
                key={item.id}
                ref={node => {
                  itemRefs.current[index] = node;
                }}
                type="button"
                role="menuitem"
                tabIndex={-1}
                aria-disabled={item.disabled ? 'true' : undefined}
                className={itemClass}
                onClick={() => {
                  if (item.disabled) return;
                  item.onSelect();
                  closeAndRestoreFocus();
                }}
              >
                {item.icon ? <UiIcon name={item.icon} size={16} /> : null}
                <span className="vl-menu__item-body">
                  <span>{item.label}</span>
                  {item.disabled && item.disabledReason ? (
                    <span className="vl-menu__item-reason">
                      {item.disabledReason}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

export type UiBannerTone = 'info' | 'warning' | 'danger' | 'privacy' | 'vault';

const BANNER_ICONS: Record<UiBannerTone, UiIconName> = {
  info: 'info',
  warning: 'warning',
  danger: 'warning',
  privacy: 'shield',
  vault: 'lock',
};

export interface UiBannerProps {
  tone?: UiBannerTone | undefined;
  title?: string | undefined;
  message: string;
  icon?: UiIconName | undefined;
  action?: ReactNode | undefined;
  className?: string | undefined;
}

export function UiBanner({
  tone = 'info',
  title,
  message,
  icon,
  action,
  className,
}: UiBannerProps) {
  const classes = ['vl-banner', `vl-banner--${tone}`, className ?? '']
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={classes}
      role={tone === 'danger' ? 'alert' : undefined}
    >
      <div className="vl-banner__main">
        <span className="vl-banner__icon">
          <UiIcon name={icon ?? BANNER_ICONS[tone]} size={18} />
        </span>
        <div className="vl-banner__copy">
          {title ? <span className="vl-banner__title">{title}</span> : null}
          <span className="vl-banner__message">{message}</span>
        </div>
      </div>
      {action ? <div className="vl-banner__action">{action}</div> : null}
    </div>
  );
}

export type UiToastTone = 'neutral' | 'privacy' | 'cloud' | 'warning';

const TOAST_ICONS: Record<UiToastTone, UiIconName> = {
  neutral: 'info',
  privacy: 'shield',
  cloud: 'cloud',
  warning: 'warning',
};

export interface UiToastStatusProps {
  message?: string | null | undefined;
  tone?: UiToastTone | undefined;
  icon?: UiIconName | undefined;
  className?: string | undefined;
}

export function UiToastStatus({
  message,
  tone = 'neutral',
  icon,
  className,
}: UiToastStatusProps) {
  const trimmed = message?.trim() ?? '';
  const classes = [
    'vl-toast-status',
    trimmed ? `vl-toast-status--${tone}` : 'vl-toast-status--empty',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div role="status" aria-live="polite" className={classes}>
      {trimmed ? (
        <>
          <UiIcon name={icon ?? TOAST_ICONS[tone]} size={14} />
          <span>{trimmed}</span>
        </>
      ) : null}
    </div>
  );
}

export interface UiProgressProps {
  label: string;
  value?: number | null | undefined;
  variant?: 'bar' | 'spinner' | undefined;
  className?: string | undefined;
}

export function UiProgress({
  label,
  value,
  variant = 'bar',
  className,
}: UiProgressProps) {
  const isDeterminate =
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1;
  const percent = isDeterminate ? Math.round(value * 100) : null;

  return (
    <div
      className={className ? `vl-progress ${className}` : 'vl-progress'}
      {...(variant === 'spinner'
        ? {
            role: 'progressbar',
            'aria-label': label,
            ...(percent !== null
              ? { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent }
              : {}),
          }
        : {})}
    >
      <div className="vl-progress__header">
        <span className="vl-progress__label">
          {variant === 'spinner' ? (
            <span className="vl-spinner" aria-hidden="true" />
          ) : null}
          <span>{label}</span>
        </span>
        {percent !== null ? (
          <span className="vl-progress__pct vl-tabular">{percent}%</span>
        ) : null}
      </div>
      {variant === 'bar' ? (
        <progress
          className="vl-progress__bar"
          aria-label={label}
          {...(isDeterminate ? { value, max: 1 } : {})}
        />
      ) : null}
    </div>
  );
}

export interface UiSkeletonProps {
  lines?: number | undefined;
  width?: string | undefined;
  height?: string | undefined;
  radius?: 'control' | 'card' | 'pill' | undefined;
  className?: string | undefined;
}

export function UiSkeleton({
  lines = 1,
  width,
  height,
  radius = 'control',
  className,
}: UiSkeletonProps) {
  const safeCount = Math.max(1, Math.floor(lines));
  const lineClass =
    radius === 'card'
      ? 'vl-skeleton__line vl-skeleton__line--card'
      : radius === 'pill'
        ? 'vl-skeleton__line vl-skeleton__line--pill'
        : 'vl-skeleton__line';

  return (
    <div
      aria-hidden="true"
      className={className ? `vl-skeleton ${className}` : 'vl-skeleton'}
    >
      {Array.from({ length: safeCount }, (_, index) => (
        <span
          key={index}
          className={lineClass}
          style={{
            ...(width ? { width } : {}),
            ...(height ? { height } : {}),
          }}
        />
      ))}
    </div>
  );
}

export interface UiEmptyStateProps {
  icon?: UiIconName | undefined;
  title: string;
  description: string;
  primaryAction?: ReactNode | undefined;
  secondaryAction?: ReactNode | undefined;
  className?: string | undefined;
}

export function UiEmptyState({
  icon = 'note',
  title,
  description,
  primaryAction,
  secondaryAction,
  className,
}: UiEmptyStateProps) {
  return (
    <div className={className ? `vl-empty ${className}` : 'vl-empty'}>
      <span className="vl-empty__icon" aria-hidden="true">
        <UiIcon name={icon} size={24} />
      </span>
      <div className="vl-empty__copy">
        <h3 className="vl-heading-card">{title}</h3>
        <p className="vl-empty__description">{description}</p>
      </div>
      {(primaryAction || secondaryAction) ? (
        <div className="vl-empty__actions">
          {primaryAction}
          {secondaryAction}
        </div>
      ) : null}
    </div>
  );
}
