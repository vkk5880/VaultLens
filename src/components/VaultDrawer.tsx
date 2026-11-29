import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { UiButton, UiIcon } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiPasswordInput } from './UiField';
import { UiStatusPill } from './UiStatus';
import './vault.css';

export interface VaultLockNotice {
  tone: 'info' | 'danger';
  message: string;
}

export interface VaultDrawerProps {
  configured: boolean;
  unlocked: boolean;
  pending: boolean;
  onUnlock(password: string, setup: boolean): Promise<void>;
  onLock(): Promise<void>;
  storageReady?: boolean | undefined;
  lockNotice?: VaultLockNotice | null | undefined;
  onClearLockNotice?: (() => void) | undefined;
  children?: ReactNode | undefined;
}

export type PassphraseStrength = 'weak' | 'fair' | 'strong';

export function assessPassphraseStrength(value: string): {
  level: PassphraseStrength;
  label: string;
  hint: string;
} {
  let classes = 0;
  if (/[a-z]/.test(value)) classes++;
  if (/[A-Z]/.test(value)) classes++;
  if (/[0-9]/.test(value)) classes++;
  if (/[^A-Za-z0-9]/.test(value)) classes++;

  if (value.length >= 14 && classes >= 3) {
    return {
      level: 'strong',
      label: 'Strong',
      hint: 'Strong independent passphrase.',
    };
  }
  if (value.length >= 10 && classes >= 2) {
    return {
      level: 'fair',
      label: 'Fair',
      hint: 'Add more length or symbols for stronger protection.',
    };
  }
  return {
    level: 'weak',
    label: 'Weak',
    hint: 'Use at least 12 characters with mixed words, numbers, or symbols.',
  };
}

export function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function VaultLockShieldIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={32}
      height={32}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      aria-hidden="true"
    >
      <path d="M12 2.75l7.5 3.1v5.4c0 4.85-3.2 8.85-7.5 10.95-4.3-2.1-7.5-6.1-7.5-10.95v-5.4L12 2.75z" />
      <rect x="9" y="11.5" width="6" height="5" rx="1.25" />
      <path d="M10.25 11.5v-1.5a1.75 1.75 0 0 1 3.5 0v1.5" />
    </svg>
  );
}

export function VaultDrawer({
  configured,
  unlocked,
  pending,
  onUnlock,
  onLock,
  storageReady = true,
  lockNotice,
  onClearLockNotice,
  children,
}: VaultDrawerProps) {
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [locking, setLocking] = useState(false);
  const [mismatchError, setMismatchError] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    setPassword('');
    setConfirm('');
    setMismatchError('');
    if (unlocked && !pending) {
      setErrorMessage('');
    }
  }, [configured, unlocked, pending]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || pending) return;
    setErrorMessage('');
    setMismatchError('');
    onClearLockNotice?.();

    const value = password;
    const confirmation = confirm;
    setPassword('');
    setConfirm('');

    if (!value) {
      setErrorMessage('Enter your Vault passphrase.');
      return;
    }

    if (utf8ByteLength(value) > 1024) {
      setErrorMessage('Passphrase must be 1024 bytes or fewer.');
      return;
    }

    if (!configured && value !== confirmation) {
      setMismatchError('Passwords do not match.');
      setErrorMessage('Passwords do not match. Enter matching passphrases to create your Vault.');
      return;
    }

    setBusy(true);
    try {
      await onUnlock(value, !configured);
    } catch {
      setErrorMessage(
        configured
          ? 'Incorrect passphrase or Vault could not be unlocked. Wait a moment before retrying if you had recent failed attempts.'
          : 'Could not create Vault. Check your passphrase and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleLock() {
    if (locking) return;
    setErrorMessage('');
    setPassword('');
    setConfirm('');
    onClearLockNotice?.();
    setLocking(true);
    try {
      await onLock();
    } catch {
      setErrorMessage('Vault could not be locked cleanly. Close this tab if the session persists.');
    } finally {
      setLocking(false);
    }
  }

  const showUnlockedSession = unlocked && !pending;
  const strength = !configured && password.length > 0 ? assessPassphraseStrength(password) : null;
  const confirmHint =
    !configured && !mismatchError && confirm.length > 0
      ? password === confirm
        ? 'Passphrases match.'
        : 'Passphrases do not match yet.'
      : undefined;

  return (
    <section aria-label="Vault" className="vl-vault-root">
      <h2 className="vl-heading-page">Vault</h2>

      {showUnlockedSession ? (
        <>
          <div className="vl-vault-header">
            <div className="vl-vault-header__meta">
              <UiStatusPill tone="vault" icon="unlock" label="Vault unlocked" />
              <span className="vl-vault-header__copy">
                Protected session active in this tab
              </span>
            </div>
            <UiButton
              variant="outline"
              icon="lock"
              busy={locking}
              disabled={locking}
              onClick={() => void handleLock()}
            >
              Lock Vault
            </UiButton>
          </div>
          <div className="vl-vault-unlocked">{children}</div>
        </>
      ) : (
        <div className="vl-card vl-vault-gate">
          <div className="vl-vault-gate__header">
            <span className="vl-vault-gate__halo">
              <VaultLockShieldIcon />
            </span>
            <h3 className="vl-vault-gate__title">
              {configured ? 'Vault locked' : 'Create a password-protected Vault'}
            </h3>
            <p className="vl-vault-gate__lead">
              {pending
                ? 'Vault locked. Updating session state…'
                : configured
                  ? 'Vault locked. Enter your passphrase to unlock protected records.'
                  : 'Create an independent passphrase to seal protected records locally.'}
            </p>
          </div>

          {storageReady ? (
            <div className="vl-vault-gate__notice">
              <UiIcon name="shield" size={16} className="vl-vault-gate__notice-icon" />
              <span>Protected records are encrypted at rest on this device.</span>
            </div>
          ) : null}

          {lockNotice && !errorMessage ? (
            <UiBanner tone={lockNotice.tone} message={lockNotice.message} />
          ) : null}

          <form className="vl-vault-gate__form" onSubmit={event => void handleSubmit(event)}>
            <UiPasswordInput
              label="Password"
              autoComplete={configured ? 'current-password' : 'new-password'}
              value={password}
              required
              disabled={busy || pending}
              onChange={event => {
                setPassword(event.target.value);
                if (mismatchError) setMismatchError('');
                if (errorMessage) setErrorMessage('');
                onClearLockNotice?.();
              }}
            />

            {strength ? (
              <div className="vl-vault-strength" aria-live="polite">
                <div className="vl-vault-strength__row">
                  <span className="vl-vault-strength__label">
                    Passphrase strength: <strong>{strength.label}</strong>
                  </span>
                </div>
                <div className="vl-vault-strength__bar" aria-hidden="true">
                  <span
                    className={`vl-vault-strength__fill vl-vault-strength__fill--${strength.level}`}
                  />
                </div>
                <span className="vl-vault-strength__hint">{strength.hint}</span>
              </div>
            ) : null}

            {!configured ? (
              <UiPasswordInput
                label="Confirm password"
                autoComplete="new-password"
                value={confirm}
                error={mismatchError || undefined}
                helperText={confirmHint}
                required
                disabled={busy || pending}
                onChange={event => {
                  setConfirm(event.target.value);
                  if (mismatchError) setMismatchError('');
                  if (errorMessage) setErrorMessage('');
                  onClearLockNotice?.();
                }}
              />
            ) : null}

            <p className="vl-vault-gate__warning">
              Use a long passphrase. A forgotten password cannot be recovered without valid
              recovery material.
            </p>

            <div className="vl-vault-gate__actions">
              <UiButton
                type="submit"
                variant="primary"
                block
                icon={configured ? 'unlock' : 'lock'}
                busy={busy}
                disabled={busy || pending}
              >
                {configured ? 'Unlock' : 'Create Vault'}
              </UiButton>
            </div>
          </form>
        </div>
      )}

      {errorMessage ? <UiBanner tone="danger" message={errorMessage} /> : null}
    </section>
  );
}
