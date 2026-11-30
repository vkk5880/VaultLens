import { UiIcon } from '@web/components/UiButton';
import './extension-shell.css';

export type ExtensionUiSurface = 'popup' | 'sidepanel' | 'workspace';
export type ExtensionStatusTone = 'neutral' | 'privacy' | 'warning' | 'danger';

export interface ExtensionSurfaceBarProps {
  readonly surface: ExtensionUiSurface;
  readonly deviceOnly: boolean;
  readonly vaultLocked: boolean;
  readonly statusMessage?: string | null | undefined;
  readonly statusTone?: ExtensionStatusTone | undefined;
  readonly busy?: boolean | undefined;
  readonly clipDisabled?: boolean | undefined;
  readonly onToggleDeviceOnly?: ((nextDeviceOnly: boolean) => void) | undefined;
  readonly onClipPage?: (() => void) | undefined;
  readonly onClipTable?: (() => void) | undefined;
  readonly onLockVault?: (() => void) | undefined;
  readonly onOpenStudio?: (() => void) | undefined;
  readonly onOpenSidePanel?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function ExtensionSurfaceBar({
  surface,
  deviceOnly,
  vaultLocked,
  statusMessage,
  statusTone = 'neutral',
  busy = false,
  clipDisabled = false,
  onToggleDeviceOnly,
  onClipPage,
  onClipTable,
  onLockVault,
  onOpenStudio,
  onOpenSidePanel,
  className,
}: ExtensionSurfaceBarProps) {
  const showQuickClipControls = surface === 'popup' || surface === 'sidepanel';
  const showOpenStudioButton = surface === 'popup' || surface === 'sidepanel';
  const trimmedStatus = typeof statusMessage === 'string' ? statusMessage.trim() : '';
  const hasStatus = trimmedStatus.length > 0;

  const rootClassName = className
    ? `vl-ext-surface-bar ${className}`
    : 'vl-ext-surface-bar';

  const pillClassName = deviceOnly
    ? 'vl-ext-pill vl-ext-pill--device-only'
    : 'vl-ext-pill vl-ext-pill--hybrid-ready';

  const statusToneClass =
    hasStatus && statusTone !== 'neutral' ? ` vl-ext-status--${statusTone}` : '';
  const statusClassName = hasStatus
    ? `vl-ext-status vl-ext-status--visible${statusToneClass}`
    : 'vl-ext-status vl-ext-status--empty';

  return (
    <header
      className={rootClassName}
      data-surface={surface}
      aria-label="VaultLens extension controls"
    >
      <div className="vl-ext-bar-leading">
        <span className="vl-ext-brand">
          <span className="vl-ext-brand-mark" aria-hidden="true">
            <UiIcon name="shield" size={14} />
          </span>
          <span className="vl-ext-brand-text">VaultLens</span>
        </span>

        <button
          type="button"
          data-testid="ext-privacy-pill"
          className={pillClassName}
          aria-pressed={deviceOnly}
          aria-label={
            deviceOnly
              ? 'Privacy posture: Device Only active. Activate to switch to Hybrid Ready.'
              : 'Privacy posture: Hybrid Ready active. Activate to enforce Device Only.'
          }
          title={
            deviceOnly
              ? 'Device Only active (zero network egress). Click to switch to Hybrid Ready.'
              : 'Hybrid Ready active (online opt-in unlocked). Click to enforce Device Only.'
          }
          disabled={busy}
          onClick={() => onToggleDeviceOnly?.(!deviceOnly)}
        >
          <UiIcon name={deviceOnly ? 'shield' : 'cloud'} size={14} />
          <span>{deviceOnly ? 'Device Only' : 'Hybrid Ready'}</span>
        </button>
      </div>

      <div className="vl-ext-bar-actions">
        {showQuickClipControls ? (
          <>
            <button
              type="button"
              data-testid="ext-clip-page-btn"
              className="vl-ext-action-btn"
              disabled={busy || clipDisabled}
              onClick={() => onClipPage?.()}
            >
              <UiIcon name="document" size={14} />
              <span>Clip Page</span>
            </button>
            <button
              type="button"
              data-testid="ext-clip-table-btn"
              className="vl-ext-action-btn"
              disabled={busy || clipDisabled}
              onClick={() => onClipTable?.()}
            >
              <UiIcon name="table" size={14} />
              <span>Clip Table</span>
            </button>
          </>
        ) : null}

        {!vaultLocked ? (
          <button
            type="button"
            data-testid="ext-lock-vault-btn"
            className="vl-ext-action-btn vl-ext-action-btn--vault"
            onClick={() => onLockVault?.()}
          >
            <UiIcon name="lock" size={14} />
            <span>Lock Vault</span>
          </button>
        ) : null}

        {showOpenStudioButton ? (
          <button
            type="button"
            data-testid="ext-open-studio-btn"
            className="vl-ext-action-btn vl-ext-action-btn--primary"
            onClick={() => onOpenStudio?.()}
          >
            <UiIcon name="expand" size={14} />
            <span>Open Studio</span>
          </button>
        ) : onOpenSidePanel ? (
          <button
            type="button"
            data-testid="ext-sidepanel-badge"
            className="vl-ext-action-btn"
            onClick={() => onOpenSidePanel()}
          >
            <span>Side Panel</span>
          </button>
        ) : (
          <span
            data-testid="ext-sidepanel-badge"
            className="vl-ext-hint-badge"
            title="Press Alt+Shift+V to open the companion Side Panel"
          >
            <span>Side Panel · Alt+Shift+V</span>
          </span>
        )}
      </div>

      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="ext-surface-status"
        className={statusClassName}
      >
        {trimmedStatus}
      </div>
    </header>
  );
}
