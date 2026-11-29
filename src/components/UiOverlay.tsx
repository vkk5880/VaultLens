import { useEffect, useId, useRef, useState } from 'react';
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { UiButton } from './UiButton';
import './ui-overlay.css';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function isHiddenOrInertWithin(el: HTMLElement, boundary: HTMLElement): boolean {
  let cur: HTMLElement | null = el;
  while (cur && cur !== boundary) {
    if (
      cur.hasAttribute('hidden') ||
      cur.getAttribute('aria-hidden') === 'true' ||
      cur.hasAttribute('inert') ||
      Boolean(cur.inert)
    ) {
      return true;
    }
    if (cur instanceof HTMLFieldSetElement && cur.disabled) {
      return true;
    }
    const parent: HTMLElement | null = cur.parentElement;
    if (
      parent instanceof HTMLDetailsElement &&
      !parent.open &&
      cur.tagName !== 'SUMMARY'
    ) {
      return true;
    }
    cur = parent;
  }
  return false;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    el => !isHiddenOrInertWithin(el, container),
  );
}

interface BackgroundLockEntry {
  count: number;
  hadInert: boolean;
  prevAriaHidden: string | null;
}

const backgroundLockMap = new Map<HTMLElement, BackgroundLockEntry>();

function acquireBackgroundLocks(portalNode: HTMLDivElement | null): HTMLElement[] {
  const locked: HTMLElement[] = [];
  for (const child of Array.from(document.body.children)) {
    if (!(child instanceof HTMLElement)) continue;
    if (portalNode && (child === portalNode || child.contains(portalNode))) continue;
    if (child.classList.contains('vl-overlay-portal')) continue;

    const existing = backgroundLockMap.get(child);
    if (existing) {
      existing.count += 1;
    } else {
      backgroundLockMap.set(child, {
        count: 1,
        hadInert: child.hasAttribute('inert') || Boolean(child.inert),
        prevAriaHidden: child.getAttribute('aria-hidden'),
      });
      child.inert = true;
      child.setAttribute('inert', '');
      child.setAttribute('aria-hidden', 'true');
    }
    locked.push(child);
  }
  return locked;
}

function releaseBackgroundLocks(locked: readonly HTMLElement[]) {
  for (const element of locked) {
    const entry = backgroundLockMap.get(element);
    if (!entry) continue;
    entry.count -= 1;
    if (entry.count <= 0) {
      backgroundLockMap.delete(element);
      if (entry.hadInert) {
        element.inert = true;
        element.setAttribute('inert', '');
      } else {
        element.inert = false;
        element.removeAttribute('inert');
      }
      if (entry.prevAriaHidden === null) {
        element.removeAttribute('aria-hidden');
      } else {
        element.setAttribute('aria-hidden', entry.prevAriaHidden);
      }
    }
  }
}

function useModalLayer({
  open,
  closeDisabled,
  onClose,
  portalRef,
  panelRef,
  initialFocusRef,
}: {
  open: boolean;
  closeDisabled: boolean;
  onClose: () => void;
  portalRef: RefObject<HTMLDivElement | null>;
  panelRef: RefObject<HTMLElement | null>;
  initialFocusRef?: RefObject<HTMLElement | null> | undefined;
}) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closeDisabledRef = useRef(closeDisabled);
  closeDisabledRef.current = closeDisabled;
  const initialFocusPropRef = useRef(initialFocusRef);
  initialFocusPropRef.current = initialFocusRef;
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;

    triggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const lockedElements = acquireBackgroundLocks(portalRef.current);

    const panel = panelRef.current;
    if (panel) {
      const preferred = initialFocusPropRef.current?.current;
      const target =
        preferred && panel.contains(preferred)
          ? preferred
          : getFocusableElements(panel)[0] ?? panel;
      target.focus();
    }

    return () => {
      releaseBackgroundLocks(lockedElements);

      if (triggerRef.current && triggerRef.current.isConnected) {
        triggerRef.current.focus();
      }
      triggerRef.current = null;
    };
  }, [open, portalRef, panelRef]);

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && !closeDisabledRef.current) {
        onCloseRef.current();
      }
      return;
    }

    if (event.key !== 'Tab') return;
    const panel = panelRef.current;
    if (!panel) return;

    const focusables = getFocusableElements(panel);
    if (focusables.length === 0) {
      event.preventDefault();
      panel.focus();
      return;
    }

    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    const active = document.activeElement;

    if (event.shiftKey) {
      if (active === first || active === panel || !panel.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !panel.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  return { handleKeyDown };
}

export interface UiDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string | undefined;
  size?: 'standard' | 'wide' | undefined;
  closeDisabled?: boolean | undefined;
  closeOnBackdropClick?: boolean | undefined;
  closeLabel?: string | undefined;
  initialFocusRef?: RefObject<HTMLElement | null> | undefined;
  footer?: ReactNode | undefined;
  className?: string | undefined;
  children?: ReactNode | undefined;
}

export function UiDialog({
  open,
  onClose,
  title,
  description,
  size = 'standard',
  closeDisabled = false,
  closeOnBackdropClick = true,
  closeLabel = 'Close dialog',
  initialFocusRef,
  footer,
  className,
  children,
}: UiDialogProps) {
  const titleId = useId();
  const descId = useId();
  const portalRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const { handleKeyDown } = useModalLayer({
    open,
    closeDisabled,
    onClose,
    portalRef,
    panelRef,
    initialFocusRef,
  });

  if (!open) {
    return null;
  }

  const dialogClass = [
    'vl-dialog',
    'vl-overlay-dialog',
    size === 'wide' ? 'vl-overlay-dialog--wide' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return createPortal(
    <div ref={portalRef} className="vl-overlay-portal">
      <div
        className="vl-overlay-scrim"
        onClick={event => {
          if (
            event.target === event.currentTarget &&
            closeOnBackdropClick &&
            !closeDisabled
          ) {
            onClose();
          }
        }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={description ? descId : undefined}
          tabIndex={-1}
          className={dialogClass}
          onKeyDown={handleKeyDown}
        >
          <div className="vl-overlay-header">
            <div className="vl-overlay-header__text">
              <h2 id={titleId} className="vl-heading-section">
                {title}
              </h2>
              {description ? (
                <p id={descId} className="vl-overlay-desc">
                  {description}
                </p>
              ) : null}
            </div>
            <UiButton
              variant="icon"
              icon="close"
              aria-label={closeLabel}
              disabled={closeDisabled}
              onClick={() => {
                if (!closeDisabled) onClose();
              }}
            />
          </div>
          <div className="vl-overlay-body">{children}</div>
          {footer ? <div className="vl-overlay-footer">{footer}</div> : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export interface UiDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string | undefined;
  mode?: 'overlay' | 'docked' | undefined;
  width?: number | undefined;
  closeDisabled?: boolean | undefined;
  closeOnBackdropClick?: boolean | undefined;
  closeLabel?: string | undefined;
  initialFocusRef?: RefObject<HTMLElement | null> | undefined;
  footer?: ReactNode | undefined;
  className?: string | undefined;
  children?: ReactNode | undefined;
}

export function UiDrawer({
  open,
  onClose,
  title,
  description,
  mode = 'overlay',
  width = 340,
  closeDisabled = false,
  closeOnBackdropClick = true,
  closeLabel = 'Close drawer',
  initialFocusRef,
  footer,
  className,
  children,
}: UiDrawerProps) {
  const titleId = useId();
  const descId = useId();
  const portalRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const isModal = open && mode === 'overlay';
  const { handleKeyDown } = useModalLayer({
    open: isModal,
    closeDisabled,
    onClose,
    portalRef,
    panelRef,
    initialFocusRef,
  });

  if (!open) {
    return null;
  }

  const drawerClass = [
    'vl-drawer',
    mode === 'overlay' ? 'vl-drawer--overlay' : 'vl-drawer--docked',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  const panelContent = (
    <>
      <div className="vl-overlay-header">
        <div className="vl-overlay-header__text">
          <h2 id={titleId} className="vl-heading-section">
            {title}
          </h2>
          {description ? (
            <p id={descId} className="vl-overlay-desc">
              {description}
            </p>
          ) : null}
        </div>
        <UiButton
          variant="icon"
          icon="close"
          aria-label={closeLabel}
          disabled={closeDisabled}
          onClick={() => {
            if (!closeDisabled) onClose();
          }}
        />
      </div>
      <div className="vl-overlay-body">{children}</div>
      {footer ? <div className="vl-overlay-footer">{footer}</div> : null}
    </>
  );

  const drawerStyle = { '--vl-drawer-width': `${width}px` } as CSSProperties;

  if (mode === 'docked') {
    return (
      <aside
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        style={drawerStyle}
        className={drawerClass}
        onKeyDown={event => {
          if (event.key === 'Escape' && !event.repeat && !closeDisabled) {
            event.preventDefault();
            onClose();
          }
        }}
      >
        {panelContent}
      </aside>
    );
  }

  return createPortal(
    <div ref={portalRef} className="vl-overlay-portal">
      <div
        className="vl-overlay-scrim vl-overlay-scrim--drawer"
        onClick={event => {
          if (
            event.target === event.currentTarget &&
            closeOnBackdropClick &&
            !closeDisabled
          ) {
            onClose();
          }
        }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={description ? descId : undefined}
          tabIndex={-1}
          style={drawerStyle}
          className={drawerClass}
          onKeyDown={handleKeyDown}
        >
          {panelContent}
        </div>
      </div>
    </div>,
    document.body,
  );
}

export interface UiSplitPaneProps {
  main: ReactNode;
  side: ReactNode;
  open?: boolean | undefined;
  width?: number | undefined;
  defaultWidth?: number | undefined;
  minWidth?: number | undefined;
  maxWidth?: number | undefined;
  minMainWidth?: number | undefined;
  separatorLabel?: string | undefined;
  onWidthChange?: ((width: number) => void) | undefined;
  className?: string | undefined;
}

function clampWidth(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function UiSplitPane({
  main,
  side,
  open = true,
  width: controlledWidth,
  defaultWidth = 440,
  minWidth = 320,
  maxWidth = 560,
  minMainWidth = 440,
  separatorLabel = 'Resize studio panel',
  onWidthChange,
  className,
}: UiSplitPaneProps) {
  const safeMin = Math.max(320, minWidth);
  const safeMax = Math.min(560, Math.max(safeMin, maxWidth));
  const safeDefault = clampWidth(defaultWidth, safeMin, safeMax);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [uncontrolledWidth, setUncontrolledWidth] = useState(safeDefault);
  const stopActiveDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      stopActiveDragRef.current?.();
    };
  }, []);

  const currentWidth = clampWidth(
    controlledWidth ?? uncontrolledWidth,
    safeMin,
    safeMax,
  );

  function computeDynamicMax(): number {
    const containerWidth = containerRef.current?.getBoundingClientRect().width ?? 0;
    if (containerWidth > minMainWidth + safeMin) {
      return Math.min(safeMax, Math.floor(containerWidth - minMainWidth));
    }
    return safeMax;
  }

  function commitWidth(nextRaw: number) {
    const clamped = clampWidth(nextRaw, safeMin, computeDynamicMax());
    if (controlledWidth === undefined) {
      setUncontrolledWidth(clamped);
    }
    onWidthChange?.(clamped);
  }

  function startDrag(startX: number, kind: 'mouse' | 'pointer') {
    if (stopActiveDragRef.current) return;
    const startWidth = currentWidth;

    function handleMove(clientX: number) {
      const delta = startX - clientX;
      commitWidth(startWidth + delta);
    }

    function onMouseMove(event: MouseEvent) {
      handleMove(event.clientX);
    }

    function onPointerMove(event: PointerEvent) {
      handleMove(event.clientX);
    }

    function stopDrag() {
      stopActiveDragRef.current = null;
      if (kind === 'pointer') {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', stopDrag);
        window.removeEventListener('pointercancel', stopDrag);
      } else {
        window.removeEventListener('mousemove', onMouseMove);
        window.removeEventListener('mouseup', stopDrag);
      }
    }

    stopActiveDragRef.current = stopDrag;
    if (kind === 'pointer') {
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', stopDrag);
      window.addEventListener('pointercancel', stopDrag);
    } else {
      window.addEventListener('mousemove', onMouseMove);
      window.addEventListener('mouseup', stopDrag);
    }
  }

  function handleSeparatorKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 48 : 16;
    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault();
        commitWidth(currentWidth + step);
        break;
      case 'ArrowRight':
        event.preventDefault();
        commitWidth(currentWidth - step);
        break;
      case 'Home':
        event.preventDefault();
        commitWidth(safeMin);
        break;
      case 'End':
        event.preventDefault();
        commitWidth(safeMax);
        break;
    }
  }

  return (
    <div
      ref={containerRef}
      className={className ? `vl-split-pane ${className}` : 'vl-split-pane'}
    >
      <div className="vl-split-pane__main">{main}</div>
      {open ? (
        <>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={separatorLabel}
            aria-valuemin={safeMin}
            aria-valuemax={safeMax}
            aria-valuenow={currentWidth}
            tabIndex={0}
            className="vl-split-pane__handle"
            onMouseDown={event => {
              event.preventDefault();
              startDrag(event.clientX, 'mouse');
            }}
            onPointerDown={event => {
              event.preventDefault();
              startDrag(event.clientX, 'pointer');
            }}
            onDoubleClick={() => commitWidth(safeDefault)}
            onKeyDown={handleSeparatorKeyDown}
          >
            <span className="vl-split-pane__grip" aria-hidden="true" />
          </div>
          <div
            className="vl-split-pane__side"
            style={{ width: `${currentWidth}px` }}
          >
            {side}
          </div>
        </>
      ) : null}
    </div>
  );
}
