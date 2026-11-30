import { useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { ConnectedSyncAccount } from '../core/sync/session-host';
import { UiButton, UiIcon } from './UiButton';
import { UiStatusPill } from './UiStatus';

export interface AccountTopbarProfile {
  readonly uid: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly photoURL?: string | null | undefined;
}

export interface ResolvedAccountIdentity {
  readonly uid: string | null;
  readonly displayName: string;
  readonly email: string | null;
  readonly initials: string;
}

export interface AccountTopbarControlProps {
  workspace?: LocalWorkspace | null | undefined;
  onOpenAccountSettings?: (() => void) | undefined;
  variant?: 'topbar' | 'sidebar' | undefined;
  collapsed?: boolean | undefined;
  className?: string | undefined;
}

interface AccountControlNotice {
  readonly tone: 'info' | 'warning' | 'danger';
  readonly message: string;
}

function cleanText(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function firstChar(token: string | undefined): string {
  if (!token) return '';
  const chars = Array.from(token);
  return chars[0] ?? '';
}

/** Computes deterministic uppercase initials without using external avatar URLs. */
export function computeAccountInitials(
  displayName: string | null | undefined,
  email: string | null | undefined,
  fallbackLabel?: string | null | undefined,
): string {
  const cleanName = cleanText(displayName);
  const cleanEmail = cleanText(email);
  const emailLocal = cleanEmail ? cleanText(cleanEmail.split('@')[0]) : null;
  const cleanFallback = cleanText(fallbackLabel);
  const source = cleanName ?? emailLocal ?? cleanFallback;
  if (!source) return 'G';

  const tokens = source
    .split(/[\s._-]+/)
    .map(part => part.trim())
    .filter(Boolean);

  if (tokens.length >= 2) {
    const first = firstChar(tokens[0]);
    const last = firstChar(tokens[tokens.length - 1]);
    const pair = `${first}${last}`.toUpperCase();
    return pair || 'G';
  }

  const single = firstChar(tokens[0] ?? source).toUpperCase();
  return single || 'G';
}

/** Resolves signed-in Google account identity from workspace without issuing network calls. */
export function resolveAccountIdentity(
  workspace: LocalWorkspace,
): ResolvedAccountIdentity {
  const probe = workspace as unknown as {
    syncAccountProfile?: AccountTopbarProfile | null | undefined;
    online?: {
      sync?: {
        account?: ConnectedSyncAccount | null | undefined;
      } | null | undefined;
    } | null | undefined;
  };
  const profile = probe.syncAccountProfile ?? probe.online?.sync?.account ?? null;
  const fallbackLabel = cleanText(workspace.syncAccountLabel);
  const email =
    cleanText(profile?.email) ??
    (fallbackLabel && fallbackLabel.includes('@') ? fallbackLabel : null);
  const rawName = cleanText(profile?.displayName);
  const emailLocal = email ? cleanText(email.split('@')[0]) : null;
  const displayName = rawName ?? emailLocal ?? fallbackLabel ?? 'Google account';
  const uid = cleanText(profile?.uid);
  const initials = computeAccountInitials(rawName, email, fallbackLabel ?? uid);

  return {
    uid,
    displayName,
    email,
    initials,
  };
}

function isSignInCancellation(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string') {
    if (
      error.code === 'auth/popup-closed-by-user' ||
      error.code === 'auth/cancelled-popup-request' ||
      error.code === 'auth/user-cancelled'
    ) {
      return true;
    }
  }
  if (error instanceof Error) {
    if (
      error.name === 'AbortError' ||
      error.message === 'CANCELLED' ||
      error.message.includes('auth/popup-closed-by-user') ||
      error.message.includes('auth/cancelled-popup-request') ||
      error.message.includes('auth/user-cancelled')
    ) {
      return true;
    }
  }
  return false;
}

function mapSignInErrorMessage(error: unknown): AccountControlNotice {
  if (isSignInCancellation(error)) {
    return {
      tone: 'info',
      message: 'Sign-in cancelled. Device Only remains active.',
    };
  }
  const code = error instanceof Error ? error.message : '';
  if (code === 'BUSY') {
    return {
      tone: 'warning',
      message: 'Finish the active online session before signing in.',
    };
  }
  if (code === 'ATTESTATION_DENIED') {
    return {
      tone: 'warning',
      message: 'App verification failed. Check Account & sync settings.',
    };
  }
  return {
    tone: 'warning',
    message: 'Google sign-in is unavailable right now.',
  };
}

export function AccountTopbarControl({
  workspace,
  onOpenAccountSettings,
  variant = 'topbar',
  collapsed = false,
  className,
}: AccountTopbarControlProps) {
  const menuId = useId();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const focusTargetRef = useRef<'first' | 'last'>('first');

  const [, setSyncTick] = useState(0);
  const [pending, setPending] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [notice, setNotice] = useState<AccountControlNotice | null>(null);

  const strictState = workspace?.strictState ?? 'STRICT_PENDING';
  const syncSelected = Boolean(workspace?.syncSelected);

  useEffect(() => {
    setPending(false);
    if (!workspace) return;
    const refresh = () => setSyncTick(n => n + 1);
    const unsubscribe =
      typeof workspace.syncSubscribe === 'function'
        ? workspace.syncSubscribe(refresh)
        : undefined;
    return () => {
      unsubscribe?.();
    };
  }, [workspace]);

  useEffect(() => {
    if (!workspace || strictState !== 'STRICT_PENDING' || typeof window === 'undefined') {
      return;
    }
    const timer = window.setInterval(() => {
      setSyncTick(n => n + 1);
    }, 250);
    return () => {
      window.clearInterval(timer);
    };
  }, [workspace, strictState]);

  useEffect(() => {
    setPending(false);
    if (syncSelected) {
      setNotice(null);
    } else {
      setMenuOpen(false);
    }
  }, [syncSelected]);

  useEffect(() => {
    if (notice?.tone !== 'info' || typeof window === 'undefined') return;
    const timer = window.setTimeout(() => {
      setNotice(current => (current?.tone === 'info' ? null : current));
    }, 3500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [notice]);

  useEffect(() => {
    if (!menuOpen) return;

    const candidates = [0, 1];
    const order =
      focusTargetRef.current === 'last' ? [...candidates].reverse() : candidates;
    for (const index of order) {
      const node = itemRefs.current[index];
      if (node && node.getAttribute('aria-disabled') !== 'true') {
        node.focus();
        break;
      }
    }
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen && !notice) return;

    function handleOutside(event: MouseEvent | PointerEvent) {
      const target = event.target;
      if (target instanceof Node && wrapRef.current?.contains(target)) {
        return;
      }
      setMenuOpen(false);
      setNotice(null);
    }

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('pointerdown', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('pointerdown', handleOutside);
    };
  }, [menuOpen, notice]);

  if (!workspace) {
    return null;
  }

  const isSidebar = variant === 'sidebar';
  const isCollapsed = isSidebar && Boolean(collapsed);
  const syncEnabled = Boolean(workspace.syncEnabled);
  const strictPending = strictState === 'STRICT_PENDING';
  const signInDisabled = !syncEnabled || strictPending || pending;
  const tiers = workspace.syncTiers ?? { normal: false, vault: false };

  const rootClasses = [
    'vl-account-control',
    isSidebar ? 'vl-account-control--sidebar' : 'vl-account-control--topbar',
    isCollapsed ? 'vl-account-control--collapsed' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  function openMenu(target: 'first' | 'last') {
    focusTargetRef.current = target;
    setNotice(null);
    setMenuOpen(true);
  }

  function closeMenuAndRestoreFocus() {
    setMenuOpen(false);
    triggerRef.current?.focus();
  }

  function moveMenuFocus(startIndex: number, step: 1 | -1) {
    const items = itemRefs.current;
    const count = items.length;
    if (count === 0) return;
    for (let offset = 1; offset <= count; offset++) {
      const idx = (startIndex + step * offset + count) % count;
      const node = items[idx];
      if (node && node.getAttribute('aria-disabled') !== 'true') {
        node.focus();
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
    } else if (event.key === 'Escape' && menuOpen) {
      event.preventDefault();
      closeMenuAndRestoreFocus();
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
        moveMenuFocus(-1, 1);
        break;
      case 'End':
        event.preventDefault();
        moveMenuFocus(0, -1);
        break;
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        closeMenuAndRestoreFocus();
        break;
      case 'Tab':
        setMenuOpen(false);
        break;
    }
  }

  async function handleSignIn() {
    if (!workspace || signInDisabled) return;
    setPending(true);
    setNotice(null);
    try {
      const outcome = await workspace.connectSync(true);
      if (outcome === 'selected') {
        setNotice(null);
      } else if (outcome === 'cancelled') {
        setNotice({
          tone: 'info',
          message: 'Sign-in cancelled. Device Only remains active.',
        });
      } else if (outcome === 'collision') {
        setNotice({
          tone: 'danger',
          message: 'Account collision blocked. Open Account settings to review.',
        });
      } else {
        setNotice({
          tone: 'warning',
          message: 'Google sign-in unavailable. Check Account & sync settings.',
        });
      }
    } catch (error) {
      setNotice(mapSignInErrorMessage(error));
    } finally {
      setPending(false);
      setSyncTick(n => n + 1);
    }
  }

  async function handleSignOut() {
    if (!workspace || pending) return;
    setPending(true);
    setNotice(null);
    try {
      await workspace.disconnectSync();
      setMenuOpen(false);
    } catch {
      setMenuOpen(false);
      setNotice({
        tone: 'warning',
        message: 'Unable to sign out cleanly. Check Account & sync settings.',
      });
    } finally {
      setPending(false);
      setSyncTick(n => n + 1);
    }
  }

  if (!syncSelected) {
    const signInTitle = strictPending
      ? 'Waiting for Device Only verification'
      : !syncEnabled
        ? 'Sync release gate must pass before signing in'
        : 'Sign in with Google for optional encrypted sync';

    return (
      <div
        ref={wrapRef}
        className={rootClasses}
        data-variant={variant}
        data-collapsed={isCollapsed ? 'true' : 'false'}
      >
        <UiButton
          variant="outline"
          icon="cloud"
          iconSize={16}
          block={isSidebar && !isCollapsed}
          busy={pending}
          disabled={signInDisabled}
          aria-label={isCollapsed ? 'Sign in with Google' : undefined}
          title={signInTitle}
          className={
            isCollapsed
              ? 'vl-account-control__signin vl-account-control__signin--collapsed'
              : 'vl-account-control__signin'
          }
          onClick={() => {
            void handleSignIn();
          }}
        >
          {isCollapsed ? null : 'Sign in with Google'}
        </UiButton>

        {notice ? (
          <div
            role={notice.tone === 'danger' ? 'alert' : 'status'}
            className={`vl-account-control__notice vl-account-control__notice--${notice.tone}`}
          >
            <p className="vl-account-control__notice-text">{notice.message}</p>
            <div className="vl-account-control__notice-actions">
              {onOpenAccountSettings ? (
                <UiButton
                  variant="ghost"
                  className="vl-account-control__notice-btn"
                  onClick={() => {
                    setNotice(null);
                    onOpenAccountSettings();
                  }}
                >
                  Account settings
                </UiButton>
              ) : null}
              <UiButton
                variant="icon"
                icon="close"
                iconSize={16}
                aria-label="Dismiss sign-in notice"
                className="vl-account-control__notice-close"
                onClick={() => setNotice(null)}
              />
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  const identity = resolveAccountIdentity(workspace);
  const profileTitle = identity.email
    ? `${identity.displayName} (${identity.email})`
    : identity.displayName;
  const menuClassName = isSidebar
    ? 'vl-menu vl-account-menu vl-account-menu--sidebar'
    : 'vl-menu vl-menu--end vl-account-menu';

  return (
    <div
      ref={wrapRef}
      className={`${rootClasses} vl-menu-wrap`}
      data-variant={variant}
      data-collapsed={isCollapsed ? 'true' : 'false'}
    >
      <button
        ref={triggerRef}
        type="button"
        className={
          isCollapsed
            ? 'vl-account-pill vl-account-pill--collapsed'
            : isSidebar
              ? 'vl-account-pill vl-account-pill--sidebar'
              : 'vl-account-pill'
        }
        aria-label="Google account profile"
        title={profileTitle}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        onClick={() => {
          if (menuOpen) {
            setMenuOpen(false);
          } else {
            openMenu('first');
          }
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="vl-account-pill__avatar" aria-hidden="true">
          {identity.initials}
        </span>
        {isCollapsed ? null : (
          <>
            <span className="vl-account-pill__text">
              <span className="vl-account-pill__name">{identity.displayName}</span>
              {identity.email ? (
                <span className="vl-account-pill__email">{identity.email}</span>
              ) : null}
            </span>
            <UiIcon
              name="chevron"
              size={14}
              direction={menuOpen ? 'up' : 'down'}
              className="vl-account-pill__chevron"
            />
          </>
        )}
      </button>

      {menuOpen ? (
        <div
          id={menuId}
          role="menu"
          aria-label="Google account profile"
          className={menuClassName}
          onKeyDown={handleMenuKeyDown}
        >
          <div role="none" className="vl-account-menu__header">
            <span className="vl-account-menu__avatar" aria-hidden="true">
              {identity.initials}
            </span>
            <div className="vl-account-menu__identity">
              <div className="vl-account-menu__name">{identity.displayName}</div>
              {identity.email ? (
                <div className="vl-account-menu__email">{identity.email}</div>
              ) : null}
              {identity.uid ? (
                <div className="vl-account-menu__uid">
                  Account ID: {identity.uid}
                </div>
              ) : null}
            </div>
          </div>

          <div role="none" className="vl-account-menu__tiers">
            <div className="vl-account-menu__tiers-label">Encrypted sync</div>
            <div className="vl-account-menu__tier-row">
              <span>Normal</span>
              <UiStatusPill
                tone={tiers.normal ? 'cloud' : 'neutral'}
                icon={tiers.normal ? 'check' : 'lock'}
                label={tiers.normal ? 'Enabled' : 'Off'}
              />
            </div>
            <div className="vl-account-menu__tier-row">
              <span>Vault</span>
              <UiStatusPill
                tone={tiers.vault ? 'vault' : 'neutral'}
                icon={tiers.vault ? 'check' : 'lock'}
                label={tiers.vault ? 'Enabled' : 'Off'}
              />
            </div>
          </div>

          <div role="separator" className="vl-account-menu__divider" />

          <button
            ref={node => {
              itemRefs.current[0] = node;
            }}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={!onOpenAccountSettings ? 'true' : undefined}
            className="vl-menu__item vl-account-menu__item"
            onClick={() => {
              if (!onOpenAccountSettings) return;
              setMenuOpen(false);
              onOpenAccountSettings();
            }}
          >
            <UiIcon name="info" size={16} />
            <span className="vl-menu__item-body">
              <span>Account &amp; sync settings</span>
            </span>
          </button>

          <button
            ref={node => {
              itemRefs.current[1] = node;
            }}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={pending ? 'true' : undefined}
            aria-busy={pending ? 'true' : undefined}
            className="vl-menu__item vl-menu__item--danger vl-account-menu__item"
            onClick={() => {
              if (pending) return;
              void handleSignOut();
            }}
          >
            <UiIcon name="close" size={16} />
            <span className="vl-menu__item-body">
              <span>{pending ? 'Signing out…' : 'Sign out'}</span>
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
