import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';
import { UiButton, UiIcon } from './UiButton';
import './workspace-frame.css';

export interface WorkspaceFrameConfig {
  sidebar?: ReactNode | undefined;
  topbar?: ReactNode | undefined;
  title?: string | undefined;
  rightSlot?: ReactNode | undefined;
  rightSlotLabel?: string | undefined;
  sidebarCollapsed?: boolean | undefined;
  onSidebarCollapsedChange?: ((collapsed: boolean) => void) | undefined;
  mobileNavOpen?: boolean | undefined;
  onMobileNavOpenChange?: ((open: boolean) => void) | undefined;
}

export interface WorkspaceFrameProps extends WorkspaceFrameConfig {
  children?: ReactNode | undefined;
}

interface WorkspaceFrameHostApi {
  updateConfig: (config: WorkspaceFrameConfig | null) => void;
}

const WorkspaceFrameHostContext = createContext<WorkspaceFrameHostApi | null>(null);

export function WorkspaceFrame(props: WorkspaceFrameProps) {
  const host = useContext(WorkspaceFrameHostContext);
  const [overrideConfig, setOverrideConfig] = useState<WorkspaceFrameConfig | null>(null);
  const [internalMobileOpen, setInternalMobileOpen] = useState(false);

  const {
    sidebar,
    topbar,
    title,
    rightSlot,
    rightSlotLabel,
    sidebarCollapsed,
    onSidebarCollapsedChange,
    mobileNavOpen,
    onMobileNavOpenChange,
    children,
  } = props;

  useLayoutEffect(() => {
    if (!host) return;
    host.updateConfig({
      sidebar,
      topbar,
      title,
      rightSlot,
      rightSlotLabel,
      sidebarCollapsed,
      onSidebarCollapsedChange,
      mobileNavOpen,
      onMobileNavOpenChange,
    });
  }, [
    host,
    sidebar,
    topbar,
    title,
    rightSlot,
    rightSlotLabel,
    sidebarCollapsed,
    onSidebarCollapsedChange,
    mobileNavOpen,
    onMobileNavOpenChange,
  ]);

  useLayoutEffect(() => {
    if (!host) return;
    return () => host.updateConfig(null);
  }, [host]);

  // If mounted inside an outer WorkspaceFrame (e.g. App -> LocalKnowledge), delegate chrome slots upward
  // while preserving a single #workspace-main landmark and avoiding remounting LocalKnowledge.
  if (host) {
    return <>{children}</>;
  }

  const active = overrideConfig ?? props;
  const resolvedMobileOpen = active.mobileNavOpen ?? internalMobileOpen;
  const setMobileOpen = (next: boolean) => {
    if (active.onMobileNavOpenChange) {
      active.onMobileNavOpenChange(next);
    } else {
      setInternalMobileOpen(next);
    }
  };
  const hasStudio = Boolean(active.rightSlot);
  const collapsed = Boolean(active.sidebarCollapsed);

  return (
    <WorkspaceFrameHostContext.Provider value={{ updateConfig: setOverrideConfig }}>
      <div
        className="vl-shell"
        data-has-studio={hasStudio ? 'true' : 'false'}
        data-sidebar-collapsed={collapsed ? 'true' : 'false'}
        data-mobile-nav-open={resolvedMobileOpen ? 'true' : 'false'}
      >
        <aside className="vl-shell__sidebar" aria-label="Workspace navigation">
          {active.sidebar ?? (
            <div className="vl-shell__sidebar-default">
              <div className="vl-shell__brand">
                <UiIcon name="shield" size={24} className="vl-shell__brand-icon" />
                <span>VaultLens</span>
              </div>
            </div>
          )}
        </aside>

        {resolvedMobileOpen ? (
          <button
            type="button"
            className="vl-shell__backdrop"
            aria-label="Close navigation drawer"
            onClick={() => setMobileOpen(false)}
          />
        ) : null}

        <div className="vl-shell__center">
          <header className="vl-shell__topbar">
            <div className="vl-shell__topbar-left">
              <UiButton
                variant="icon"
                icon="more"
                aria-label={resolvedMobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
                aria-expanded={resolvedMobileOpen}
                className="vl-shell__mobile-toggle"
                onClick={() => setMobileOpen(!resolvedMobileOpen)}
              />
              {active.topbar ? null : (
                <span className="vl-shell__topbar-title">
                  {active.title ?? 'VaultLens'}
                </span>
              )}
            </div>
            {active.topbar ? (
              <div className="vl-shell__topbar-slot">{active.topbar}</div>
            ) : null}
          </header>

          <div className="vl-shell__scroll">
            <main id="workspace-main" tabIndex={-1} aria-label="VaultLens workspace">
              {children}
            </main>
          </div>
        </div>

        {hasStudio ? (
          <aside
            className="vl-shell__studio"
            aria-label={active.rightSlotLabel ?? 'Detail panel'}
          >
            {active.rightSlot}
          </aside>
        ) : null}
      </div>
    </WorkspaceFrameHostContext.Provider>
  );
}
