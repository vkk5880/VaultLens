import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from 'react';
import { UiButton, UiIcon } from './UiButton';
import './workspace-frame.css';

export type WorkspaceSection =
  | 'chats'
  | 'knowledge'
  | 'vault'
  | 'notes'
  | 'analytics'
  | 'settings';

export const WORKSPACE_SECTIONS: readonly { id: WorkspaceSection; label: string }[] = [
  { id: 'chats', label: 'Chats' },
  { id: 'knowledge', label: 'Knowledge' },
  { id: 'vault', label: 'Vault' },
  { id: 'notes', label: 'Notes' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'settings', label: 'Settings' },
];

export interface WorkspaceFrameConfig {
  sidebar?: ReactNode | undefined;
  sidebarBody?: ReactNode | undefined;
  topbar?: ReactNode | undefined;
  title?: string | undefined;
  activeSection?: WorkspaceSection | undefined;
  onSelectSection?: ((section: WorkspaceSection) => void) | undefined;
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

function sectionTitle(section?: WorkspaceSection): string {
  const match = WORKSPACE_SECTIONS.find(item => item.id === section);
  return match?.label ?? 'VaultLens';
}

export function WorkspaceFrame(props: WorkspaceFrameProps) {
  const host = useContext(WorkspaceFrameHostContext);
  const [overrideConfig, setOverrideConfig] = useState<WorkspaceFrameConfig | null>(null);
  const [internalMobileOpen, setInternalMobileOpen] = useState(false);

  const {
    sidebar,
    sidebarBody,
    topbar,
    title,
    activeSection,
    onSelectSection,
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
      sidebarBody,
      topbar,
      title,
      activeSection,
      onSelectSection,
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
    sidebarBody,
    topbar,
    title,
    activeSection,
    onSelectSection,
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

  const defaultSidebar = (
    <div className="vl-shell__sidebar-default">
      <div className="vl-shell__brand">
        <UiIcon name="shield" size={24} className="vl-shell__brand-icon" />
        <span>VaultLens</span>
      </div>
      {active.onSelectSection ? (
        <nav aria-label="Workspace sections" className="vl-nav" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          {WORKSPACE_SECTIONS.map(section => {
            const isCurrent = active.activeSection === section.id;
            return (
              <button
                key={section.id}
                type="button"
                className={isCurrent ? 'vl-button-block vl-selected' : 'vl-button-block'}
                aria-current={isCurrent ? 'page' : undefined}
                onClick={() => {
                  active.onSelectSection?.(section.id);
                  setMobileOpen(false);
                }}
              >
                {section.label}
              </button>
            );
          })}
        </nav>
      ) : null}
      {active.sidebarBody}
    </div>
  );

  return (
    <WorkspaceFrameHostContext.Provider value={{ updateConfig: setOverrideConfig }}>
      <div
        className="vl-shell"
        data-has-studio={hasStudio ? 'true' : 'false'}
        data-sidebar-collapsed={collapsed ? 'true' : 'false'}
        data-mobile-nav-open={resolvedMobileOpen ? 'true' : 'false'}
      >
        <aside className="vl-shell__sidebar" aria-label="Workspace navigation">
          {active.sidebar ?? defaultSidebar}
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
                  {active.title ?? sectionTitle(active.activeSection)}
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
