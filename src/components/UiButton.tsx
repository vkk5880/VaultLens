import { useId, useState } from 'react';
import type {
  ButtonHTMLAttributes,
  FocusEvent,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  Ref,
} from 'react';
import './ui-controls.css';

export const UI_ICON_NAMES = [
  'shield',
  'lock',
  'unlock',
  'cloud',
  'chat',
  'search',
  'document',
  'table',
  'chart',
  'note',
  'plus',
  'close',
  'chevron',
  'check',
  'warning',
  'trash',
  'copy',
  'expand',
  'refresh',
  'mic',
  'stop',
  'eye',
  'eye-off',
  'info',
  'more',
  'menu',
  'edit',
] as const;

export type UiIconName = (typeof UI_ICON_NAMES)[number];
export type UiIconSize = 14 | 16 | 18 | 20 | 24 | 32 | 40;
export type UiIconDirection = 'up' | 'down' | 'left' | 'right';
export type UiTooltipPlacement = 'top' | 'bottom' | 'right';

export interface UiIconProps {
  name: UiIconName;
  size?: UiIconSize | undefined;
  direction?: UiIconDirection | undefined;
  label?: string | undefined;
  className?: string | undefined;
}

function chevronPath(direction: UiIconDirection): string {
  switch (direction) {
    case 'up':
      return 'M6 15l6-6 6 6';
    case 'left':
      return 'M15 6l-6 6 6 6';
    case 'right':
      return 'M9 6l6 6-6 6';
    case 'down':
    default:
      return 'M6 9l6 6 6-6';
  }
}

function renderIconGeometry(name: UiIconName, direction: UiIconDirection): ReactNode {
  switch (name) {
    case 'shield':
      return (
        <>
          <path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
          <path d="M9.5 12l1.8 1.8L15 10" />
        </>
      );
    case 'lock':
      return (
        <>
          <rect x="5" y="11" width="14" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 8 0v4" />
        </>
      );
    case 'unlock':
      return (
        <>
          <rect x="5" y="11" width="14" height="10" rx="2" />
          <path d="M8 11V7a4 4 0 0 1 7.6-1.7" />
        </>
      );
    case 'cloud':
      return (
        <path d="M6.5 18h11a4 4 0 0 0 .7-7.9A5.5 5.5 0 0 0 7.4 9 3.8 3.8 0 0 0 6.5 18z" />
      );
    case 'chat':
      return (
        <path d="M5 6h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-4 3v-3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z" />
      );
    case 'search':
      return (
        <>
          <circle cx="11" cy="11" r="6.5" />
          <path d="M16 16l4 4" />
        </>
      );
    case 'document':
      return (
        <>
          <path d="M7 3h7l5 5v12a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
          <path d="M14 3v5h5" />
          <path d="M9 13h6" />
          <path d="M9 17h4" />
        </>
      );
    case 'table':
      return (
        <>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M3 10h18" />
          <path d="M9 5v14" />
        </>
      );
    case 'chart':
      return (
        <>
          <path d="M4 19h16" />
          <path d="M7 16v-5" />
          <path d="M12 16V7" />
          <path d="M17 16v-8" />
        </>
      );
    case 'note':
      return (
        <>
          <path d="M5 4h14v11l-5 5H5V4z" />
          <path d="M14 20v-5h5" />
          <path d="M8.5 9h7" />
          <path d="M8.5 13h5" />
        </>
      );
    case 'plus':
      return (
        <>
          <path d="M12 5v14" />
          <path d="M5 12h14" />
        </>
      );
    case 'close':
      return (
        <>
          <path d="M6 6l12 12" />
          <path d="M18 6L6 18" />
        </>
      );
    case 'chevron':
      return <path d={chevronPath(direction)} />;
    case 'check':
      return <path d="M5 12.5l4.5 4.5L19 7.5" />;
    case 'warning':
      return (
        <>
          <path d="M12 3.5l9 16H3l9-16z" />
          <path d="M12 9.5v4.5" />
          <circle cx="12" cy="17" r="0.6" fill="currentColor" stroke="none" />
        </>
      );
    case 'trash':
      return (
        <>
          <path d="M4 7h16" />
          <path d="M9 7V4h6v3" />
          <path d="M6 7l1 13h10l1-13" />
        </>
      );
    case 'copy':
      return (
        <>
          <rect x="9" y="9" width="11" height="11" rx="2" />
          <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
        </>
      );
    case 'expand':
      return (
        <>
          <path d="M14 4h6v6" />
          <path d="M20 4l-6 6" />
          <path d="M10 20H4v-6" />
          <path d="M4 20l6-6" />
        </>
      );
    case 'refresh':
      return (
        <>
          <path d="M20 11a8 8 0 0 0-14.3-4.7L4 8" />
          <path d="M4 4v4h4" />
          <path d="M4 13a8 8 0 0 0 14.3 4.7L20 16" />
          <path d="M20 20v-4h-4" />
        </>
      );
    case 'mic':
      return (
        <>
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0" />
          <path d="M12 18v3" />
        </>
      );
    case 'stop':
      return <rect x="6" y="6" width="12" height="12" rx="2" />;
    case 'eye':
      return (
        <>
          <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6z" />
          <circle cx="12" cy="12" r="2.5" />
        </>
      );
    case 'eye-off':
      return (
        <>
          <path d="M3 3l18 18" />
          <path d="M9.9 5.3A9.5 9.5 0 0 1 12 5c6 0 9.5 7 9.5 7a16.5 16.5 0 0 1-3.3 4.3" />
          <path d="M6.4 6.4A16.5 16.5 0 0 0 2.5 12s3.5 7 9.5 7a9.4 9.4 0 0 0 4.6-1.2" />
        </>
      );
    case 'info':
      return (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M12 11v5" />
          <circle cx="12" cy="8" r="0.6" fill="currentColor" stroke="none" />
        </>
      );
    case 'more':
      return (
        <>
          <circle cx="6" cy="12" r="1.25" fill="currentColor" stroke="none" />
          <circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none" />
          <circle cx="18" cy="12" r="1.25" fill="currentColor" stroke="none" />
        </>
      );
    case 'menu':
      return (
        <>
          <path d="M4 7h16" />
          <path d="M4 12h16" />
          <path d="M4 17h16" />
        </>
      );
    case 'edit':
      return (
        <>
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
        </>
      );
  }
}

export function UiIcon({
  name,
  size = 18,
  direction = 'down',
  label,
  className,
}: UiIconProps) {
  const classes = className ? `vl-icon ${className}` : 'vl-icon';
  const a11yProps = label
    ? { role: 'img' as const, 'aria-label': label }
    : { 'aria-hidden': true as const };

  return (
    <svg
      className={classes}
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      {...a11yProps}
    >
      {renderIconGeometry(name, direction)}
    </svg>
  );
}

export type UiButtonVariant =
  | 'primary'
  | 'secondary'
  | 'outline'
  | 'ghost'
  | 'destructive'
  | 'icon';

interface UiButtonBaseProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  type?: 'button' | 'submit' | 'reset' | undefined;
  destructiveTone?: 'solid' | 'subtle' | undefined;
  block?: boolean | undefined;
  busy?: boolean | undefined;
  icon?: UiIconName | undefined;
  iconDirection?: UiIconDirection | undefined;
  iconPosition?: 'start' | 'end' | undefined;
  iconSize?: 16 | 18 | 20 | undefined;
  tooltip?: string | undefined;
  tooltipPlacement?: UiTooltipPlacement | undefined;
  ref?: Ref<HTMLButtonElement> | undefined;
}

export interface UiStandardButtonProps extends UiButtonBaseProps {
  variant?: Exclude<UiButtonVariant, 'icon'> | undefined;
}

export interface UiIconButtonProps extends UiButtonBaseProps {
  variant: 'icon';
  'aria-label': string;
  icon: UiIconName;
}

export type UiButtonProps = UiStandardButtonProps | UiIconButtonProps;

export function UiButton(props: UiButtonProps) {
  const {
    variant = 'outline',
    destructiveTone = 'solid',
    type = 'button',
    block = false,
    busy = false,
    disabled = false,
    icon,
    iconDirection,
    iconPosition = 'start',
    iconSize,
    tooltip,
    tooltipPlacement = 'top',
    className,
    children,
    onClick,
    onKeyDown,
    onFocus,
    onBlur,
    onMouseEnter,
    onMouseLeave,
    ref,
    ...rest
  } = props;

  const tooltipId = useId();
  const [tooltipVisible, setTooltipVisible] = useState(false);

  const resolvedTooltip =
    tooltip ?? (variant === 'icon' ? props['aria-label'] : undefined);

  const variantClass =
    variant === 'destructive' && destructiveTone === 'subtle'
      ? 'vl-btn--destructive-subtle'
      : `vl-btn--${variant}`;

  const classes = [
    'vl-btn',
    variantClass,
    block ? 'vl-button-block' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const resolvedIconSize = iconSize ?? (variant === 'icon' ? 20 : 18);

  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    if (disabled || busy) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onClick?.(event);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (busy && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape' && tooltipVisible) {
      setTooltipVisible(false);
    }
    onKeyDown?.(event);
  }

  function handleFocus(event: FocusEvent<HTMLButtonElement>) {
    if (resolvedTooltip) {
      setTooltipVisible(true);
    }
    onFocus?.(event);
  }

  function handleBlur(event: FocusEvent<HTMLButtonElement>) {
    setTooltipVisible(false);
    onBlur?.(event);
  }

  function handleMouseEnter(event: MouseEvent<HTMLButtonElement>) {
    if (resolvedTooltip) {
      setTooltipVisible(true);
    }
    onMouseEnter?.(event);
  }

  function handleMouseLeave(event: MouseEvent<HTMLButtonElement>) {
    setTooltipVisible(false);
    onMouseLeave?.(event);
  }

  const spinnerNode = (
    <span className="vl-spinner" aria-hidden="true" data-testid="vl-button-spinner" />
  );

  const iconNode = icon ? (
    <UiIcon name={icon} size={resolvedIconSize} direction={iconDirection} />
  ) : null;

  const describedBy = [
    rest['aria-describedby'],
    resolvedTooltip ? tooltipId : undefined,
  ]
    .filter(Boolean)
    .join(' ');

  const buttonElement = (
    <button
      {...rest}
      ref={ref}
      type={type}
      disabled={disabled}
      aria-busy={busy ? 'true' : undefined}
      aria-describedby={describedBy || undefined}
      className={classes}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      {variant === 'icon' ? (
        busy ? spinnerNode : iconNode
      ) : (
        <>
          {busy ? (
            <span className="vl-btn__icon-slot">{spinnerNode}</span>
          ) : (
            icon &&
            iconPosition === 'start' && (
              <span className="vl-btn__icon-slot">{iconNode}</span>
            )
          )}
          {children !== undefined && children !== null ? (
            <span className="vl-btn__label">{children}</span>
          ) : null}
          {!busy && icon && iconPosition === 'end' ? (
            <span className="vl-btn__icon-slot">{iconNode}</span>
          ) : null}
        </>
      )}
    </button>
  );

  if (!resolvedTooltip) {
    return buttonElement;
  }

  return (
    <span
      className={
        block ? 'vl-tooltip-wrap vl-tooltip-wrap--block' : 'vl-tooltip-wrap'
      }
      onMouseEnter={() => setTooltipVisible(true)}
      onMouseLeave={() => setTooltipVisible(false)}
    >
      {buttonElement}
      <span
        id={tooltipId}
        role="tooltip"
        className="vl-tooltip"
        data-placement={tooltipPlacement}
        data-visible={tooltipVisible ? 'true' : 'false'}
      >
        {resolvedTooltip}
      </span>
    </span>
  );
}
