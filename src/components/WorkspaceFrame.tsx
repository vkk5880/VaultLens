import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { AccountTopbarControl } from './AccountTopbarControl';
import { ExecutionInspector } from './ExecutionInspector';
import { InferenceStatus, type VaultHudTarget } from './InferenceStatus';
import { UiButton, UiIcon, type UiIconName } from './UiButton';
import { UiDrawer, UiSplitPane } from './UiOverlay';
import './workspace-frame.css';

export type WorkspaceSection =
  | 'chats'
  | 'knowledge'
  | 'vault'
  | 'notes'
  | 'analytics'
  | 'settings';

export const WORKSPACE_SECTIONS: readonly {
  id: WorkspaceSection;
  label: string;
  icon: UiIconName;
}[] = [
  { id: 'chats', label: 'Chats', icon: 'chat' },
  { id: 'knowledge', label: 'Knowledge', icon: 'document' },
  { id: 'vault', label: 'Vault', icon: 'lock' },
  { id: 'notes', label: 'Notes', icon: 'note' },
  { id: 'analytics', label: 'Analytics', icon: 'chart' },
  { id: 'settings', label: 'Settings', icon: 'info' },
];

const PRIMARY_NAV_SECTIONS = WORKSPACE_SECTIONS.filter(s => s.id !== 'settings');

export interface WorkspaceInspectorTarget {
  id: string;
  revision: number;
  lockEpoch?: number | undefined;
}

export interface WorkspaceFrameConfig {
  workspace?: LocalWorkspace | null | undefined;
  vault?: VaultHudTarget | null | undefined;
  sidebar?: ReactNode | undefined;
  sidebarBody?: ReactNode | undefined;
  topbar?: ReactNode | undefined;
  title?: string | undefined;
  activeSection?: WorkspaceSection | undefined;
  onSelectSection?: ((section: WorkspaceSection) => void) | undefined;
  onOpenAccountSettings?: (() => void) | undefined;
  onNewChat?: (() => void) | undefined;
  newChatDisabled?: boolean | undefined;
  onSearch?: (() => void) | undefined;
  vaultUnlocked?: boolean | undefined;
  onLockVault?: (() => void | Promise<void>) | undefined;
  inspectorTarget?: WorkspaceInspectorTarget | null | undefined;
  inspectorOpen?: boolean | undefined;
  onInspectorOpenChange?: ((open: boolean) => void) | undefined;
  rightSlot?: ReactNode | undefined;
  rightSlotLabel?: string | undefined;
  rightSlotResizable?: boolean | undefined;
  onCloseRightSlot?: (() => void) | undefined;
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

export interface WorkspaceSidebarContextValue {
  readonly workspace: LocalWorkspace | null;
  readonly disabled: boolean;
}

const WorkspaceFrameHostContext = createContext<WorkspaceFrameHostApi | null>(null);
export const WorkspaceSidebarContext = createContext<WorkspaceSidebarContextValue | null>(null);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"], .cm-editor'));
}

function focusWorkspaceSearchInput() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  window.requestAnimationFrame(() => {
    const searchInput = document.querySelector<HTMLInputElement>(
      '#workspace-main input[type="search"]',
    );
    if (searchInput && !searchInput.disabled) {
      searchInput.focus();
    }
  });
}

function sectionTitle(section?: WorkspaceSection): string {
  const match = WORKSPACE_SECTIONS.find(item => item.id === section);
  return match?.label ?? 'VaultLens';
}

type StudioViewportMode = 'desktop' | 'tablet' | 'mobile';

function readStudioViewportMode(): StudioViewportMode {
  if (typeof window === 'undefined') return 'desktop';
  if (window.innerWidth < 768) return 'mobile';
  if (window.innerWidth < 1024) return 'tablet';
  return 'desktop';
}

export function WorkspaceFrame(props: WorkspaceFrameProps) {
  const host = useContext(WorkspaceFrameHostContext);
  const [overrideConfig, setOverrideConfig] = useState<WorkspaceFrameConfig | null>(null);
  const [internalMobileOpen, setInternalMobileOpen] = useState(false);
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const [internalInspectorOpen, setInternalInspectorOpen] = useState(false);
  const [studioViewportMode, setStudioViewportMode] = useState<StudioViewportMode>(() =>
    readStudioViewportMode(),
  );
  const inspectorTriggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (host || typeof window === 'undefined') return;
    const onResize = () => setStudioViewportMode(readStudioViewportMode());
    onResize();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [host]);

  const {
    workspace,
    vault,
    sidebar,
    sidebarBody,
    topbar,
    title,
    activeSection,
    onSelectSection,
    onOpenAccountSettings,
    onNewChat,
    newChatDisabled,
    onSearch,
    vaultUnlocked,
    onLockVault,
    inspectorTarget,
    inspectorOpen,
    onInspectorOpenChange,
    rightSlot,
    rightSlotLabel,
    rightSlotResizable,
    onCloseRightSlot,
    sidebarCollapsed,
    onSidebarCollapsedChange,
    mobileNavOpen,
    onMobileNavOpenChange,
    children,
  } = props;

  useLayoutEffect(() => {
    if (!host) return;
    host.updateConfig({
      workspace,
      vault,
      sidebar,
      sidebarBody,
      topbar,
      title,
      activeSection,
      onSelectSection,
      onOpenAccountSettings,
      onNewChat,
      newChatDisabled,
      onSearch,
      vaultUnlocked,
      onLockVault,
      inspectorTarget,
      inspectorOpen,
      onInspectorOpenChange,
      rightSlot,
      rightSlotLabel,
      rightSlotResizable,
      onCloseRightSlot,
      sidebarCollapsed,
      onSidebarCollapsedChange,
      mobileNavOpen,
      onMobileNavOpenChange,
    });
  }, [
    host,
    workspace,
    vault,
    sidebar,
    sidebarBody,
    topbar,
    title,
    activeSection,
    onSelectSection,
    onOpenAccountSettings,
    onNewChat,
    newChatDisabled,
    onSearch,
    vaultUnlocked,
    onLockVault,
    inspectorTarget,
    inspectorOpen,
    onInspectorOpenChange,
    rightSlot,
    rightSlotLabel,
    rightSlotResizable,
    onCloseRightSlot,
    sidebarCollapsed,
    onSidebarCollapsedChange,
    mobileNavOpen,
    onMobileNavOpenChange,
  ]);

  useLayoutEffect(() => {
    if (!host) return;
    return () => host.updateConfig(null);
  }, [host]);

  const active = overrideConfig ?? props;
  const activeRightSlot = active.rightSlot;
  const activeInspectorTarget = active.inspectorTarget ?? null;
  const activeLockEpoch = activeInspectorTarget?.lockEpoch ?? 0;
  const prevLockEpochRef = useRef(activeLockEpoch);
  const onSearchRef = useRef(active.onSearch);
  onSearchRef.current = active.onSearch;

  useEffect(() => {
    if (host || typeof document === 'undefined') return;
    function handleGlobalSearchShortcut(event: KeyboardEvent) {
      const triggerSearch = onSearchRef.current;
      if (!triggerSearch || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;

      const isSlash =
        event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey;
      const isCommandK =
        (event.key === 'k' || event.key === 'K') &&
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey;

      if (!isSlash && !isCommandK) return;
      if (isSlash && (isEditableTarget(document.activeElement) || isEditableTarget(event.target))) {
        return;
      }

      event.preventDefault();
      triggerSearch();
      focusWorkspaceSearchInput();
    }

    document.addEventListener('keydown', handleGlobalSearchShortcut);
    return () => document.removeEventListener('keydown', handleGlobalSearchShortcut);
  }, [host]);

  // Close internal inspector when an exclusive rightSlot (e.g. ArtifactWorkspace) opens or Vault locks.
  useEffect(() => {
    if (host) return;
    const lockAdvanced = prevLockEpochRef.current !== activeLockEpoch;
    prevLockEpochRef.current = activeLockEpoch;
    if (activeRightSlot || !activeInspectorTarget || lockAdvanced) {
      setInternalInspectorOpen(false);
      active.onInspectorOpenChange?.(false);
    }
  }, [host, activeRightSlot, activeInspectorTarget, activeLockEpoch, active]);

  // If mounted inside an outer WorkspaceFrame (e.g. App -> LocalKnowledge), delegate chrome slots upward
  // while preserving a single #workspace-main landmark and avoiding remounting LocalKnowledge.
  if (host) {
    return <>{children}</>;
  }

  const resolvedMobileOpen = active.mobileNavOpen ?? internalMobileOpen;
  const setMobileOpen = (next: boolean) => {
    if (active.onMobileNavOpenChange) {
      active.onMobileNavOpenChange(next);
    } else {
      setInternalMobileOpen(next);
    }
  };
  const collapsed = active.sidebarCollapsed ?? internalCollapsed;
  const setCollapsed = (next: boolean) => {
    if (active.onSidebarCollapsedChange) {
      active.onSidebarCollapsedChange(next);
    } else {
      setInternalCollapsed(next);
    }
  };

  const canInspect = Boolean(active.workspace && activeInspectorTarget);
  const resolvedInspectorOpen = active.inspectorOpen ?? internalInspectorOpen;
  const setInspectorOpen = (next: boolean) => {
    if (active.onInspectorOpenChange) {
      active.onInspectorOpenChange(next);
    } else {
      setInternalInspectorOpen(next);
    }
  };

  // Exclusive right studio slot: explicit rightSlot (ArtifactWorkspace / custom panel) supersedes ExecutionInspector
  const showInspectorStudio =
    !activeRightSlot && canInspect && resolvedInspectorOpen;
  const hasStudio = Boolean(activeRightSlot) || showInspectorStudio;
  const useSplitStudio = Boolean(
    activeRightSlot && active.rightSlotResizable && studioViewportMode === 'desktop',
  );
  const useOverlayStudio = Boolean(
    activeRightSlot && active.rightSlotResizable && studioViewportMode !== 'desktop',
  );
  const useAsideStudio = Boolean(activeRightSlot && !active.rightSlotResizable) || showInspectorStudio;
  const settingsActive = active.activeSection === 'settings';
  const vaultSnap = active.vault ? active.vault.snapshot() : null;
  const effectiveVaultUnlocked = vaultSnap
    ? Boolean(vaultSnap.unlocked && !vaultSnap.pending)
    : Boolean(active.vaultUnlocked);

  // Never expose protected titles in the Topbar when inside Vault.
  const displayTitle =
    active.activeSection === 'vault'
      ? 'Vault'
      : (active.title ?? sectionTitle(active.activeSection));

  const showPrivacyHud =
    !active.topbar ||
    active.workspace !== undefined ||
    active.vault !== undefined ||
    active.vaultUnlocked !== undefined;

  const handleOpenAccountSettings =
    active.onOpenAccountSettings || active.onSelectSection
      ? () => {
          if (active.onOpenAccountSettings) {
            active.onOpenAccountSettings();
          } else {
            active.onSelectSection?.('settings');
          }
        }
      : undefined;

  const renderSidebarContent = (inDrawer: boolean) => {
    const isCollapsed = inDrawer ? false : collapsed;
    const sidebarOpenAccountSettings = handleOpenAccountSettings
      ? () => {
          setMobileOpen(false);
          handleOpenAccountSettings();
        }
      : undefined;
    const hasScrollContent = Boolean(
      active.onNewChat ||
        active.onSelectSection ||
        (!isCollapsed && active.sidebarBody),
    );

    return (
      <div className="vl-shell__sidebar-inner">
        {!inDrawer ? (
          <div className="vl-shell__sidebar-brand">
            {!isCollapsed ? (
              <div className="vl-shell__brand">
                <UiIcon name="shield" size={24} className="vl-shell__brand-icon" />
                <h1 className="vl-shell__brand-title">VaultLens</h1>
              </div>
            ) : (
              <h1 className="vl-sr-only">VaultLens</h1>
            )}
            <UiButton
              variant="icon"
              icon="chevron"
              iconDirection={isCollapsed ? 'right' : 'left'}
              aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              aria-expanded={!isCollapsed}
              tooltip={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              tooltipPlacement="bottom"
              className="vl-shell__collapse-toggle"
              onClick={() => setCollapsed(!collapsed)}
            />
          </div>
        ) : null}

        {active.workspace ? (
          <div className="vl-shell__sidebar-account">
            <AccountTopbarControl
              variant="sidebar"
              collapsed={isCollapsed}
              workspace={active.workspace}
              onOpenAccountSettings={sidebarOpenAccountSettings}
            />
          </div>
        ) : null}

        {hasScrollContent ? (
          <div className="vl-shell__sidebar-scroll">
            {active.onNewChat ? (
              <div className="vl-shell__sidebar-cta">
                <UiButton
                  variant="primary"
                  icon="plus"
                  block={!isCollapsed}
                  disabled={active.newChatDisabled}
                  aria-label="New chat"
                  title="New chat"
                  onClick={() => {
                    active.onNewChat?.();
                    setMobileOpen(false);
                  }}
                >
                  {isCollapsed ? null : 'New chat'}
                </UiButton>
              </div>
            ) : null}

            {active.onSelectSection ? (
              <nav aria-label="Workspace sections" className="vl-shell__nav-list">
                {PRIMARY_NAV_SECTIONS.map(section => {
                  const isCurrent = active.activeSection === section.id;
                  const iconName: UiIconName =
                    section.id === 'vault'
                      ? effectiveVaultUnlocked
                        ? 'unlock'
                        : 'lock'
                      : section.icon;
                  const accessibleLabel =
                    section.id === 'vault'
                      ? effectiveVaultUnlocked
                        ? 'Vault (unlocked)'
                        : 'Vault (locked)'
                      : section.label;
                  return (
                    <button
                      key={section.id}
                      type="button"
                      className={
                        isCurrent
                          ? 'vl-nav-item vl-text-nav vl-selected'
                          : 'vl-nav-item vl-text-nav'
                      }
                      aria-current={isCurrent ? 'page' : undefined}
                      aria-label={accessibleLabel}
                      data-vault-unlocked={
                        section.id === 'vault'
                          ? effectiveVaultUnlocked
                            ? 'true'
                            : 'false'
                          : undefined
                      }
                      title={accessibleLabel}
                      onClick={() => {
                        active.onSelectSection?.(section.id);
                        setMobileOpen(false);
                      }}
                    >
                      <UiIcon name={iconName} size={18} />
                      {isCollapsed ? null : (
                        <span className="vl-nav-item__label">{section.label}</span>
                      )}
                    </button>
                  );
                })}
                {active.onSearch ? (
                  <button
                    type="button"
                    className="vl-nav-item vl-text-nav"
                    aria-label="Search"
                    title="Search (/)"
                    onClick={() => {
                      active.onSearch?.();
                      setMobileOpen(false);
                      focusWorkspaceSearchInput();
                    }}
                  >
                    <UiIcon name="search" size={18} />
                    {isCollapsed ? null : (
                      <>
                        <span className="vl-nav-item__label">Search</span>
                        <kbd className="vl-nav-item__shortcut" aria-hidden="true">
                          /
                        </kbd>
                      </>
                    )}
                  </button>
                ) : null}
              </nav>
            ) : null}

            {!isCollapsed && active.sidebarBody ? (
              <div
                className="vl-shell__sidebar-body"
                onClick={event => {
                  if (inDrawer && event.target instanceof Element) {
                    const clickedButton = event.target.closest('button');
                    if (
                      clickedButton &&
                      !clickedButton.hasAttribute('aria-haspopup') &&
                      clickedButton.getAttribute('role') !== 'menuitem'
                    ) {
                      setMobileOpen(false);
                    }
                  }
                }}
              >
                {active.sidebarBody}
              </div>
            ) : null}
          </div>
        ) : null}

        {active.onSelectSection ? (
          <div className="vl-shell__sidebar-footer">
            <button
              type="button"
              className={
                settingsActive
                  ? 'vl-nav-item vl-text-nav vl-selected'
                  : 'vl-nav-item vl-text-nav'
              }
              aria-current={settingsActive ? 'page' : undefined}
              aria-label="Settings"
              title="Settings"
              onClick={() => {
                active.onSelectSection?.('settings');
                setMobileOpen(false);
              }}
            >
              <UiIcon name="info" size={18} />
              {isCollapsed ? null : (
                <span className="vl-nav-item__label">Settings</span>
              )}
            </button>
          </div>
        ) : null}
      </div>
    );
  };

  const hostApi = useMemo<WorkspaceFrameHostApi>(
    () => ({ updateConfig: setOverrideConfig }),
    [],
  );

  const sidebarContextValue = useMemo<WorkspaceSidebarContextValue>(
    () => ({
      workspace: active.workspace ?? null,
      disabled: Boolean(active.newChatDisabled),
    }),
    [active.workspace, active.newChatDisabled],
  );

  return (
    <WorkspaceFrameHostContext.Provider value={hostApi}>
      <WorkspaceSidebarContext.Provider value={sidebarContextValue}>
        <div
          className="vl-shell"
          data-has-studio={hasStudio ? 'true' : 'false'}
          data-studio-layout={useSplitStudio ? 'split' : useOverlayStudio ? 'overlay' : undefined}
          data-sidebar-collapsed={collapsed ? 'true' : 'false'}
          data-mobile-nav-open={resolvedMobileOpen ? 'true' : 'false'}
        >
          <aside className="vl-shell__sidebar" aria-label="Workspace navigation">
            {active.sidebar ?? renderSidebarContent(false)}
          </aside>

          <UiDrawer
            open={resolvedMobileOpen}
            onClose={() => setMobileOpen(false)}
            title="VaultLens"
            mode="overlay"
            width={300}
            closeLabel="Close navigation drawer"
            className="vl-shell__nav-drawer"
          >
            {active.sidebar ?? renderSidebarContent(true)}
          </UiDrawer>

          <div className="vl-shell__center">
            <header className="vl-shell__topbar">
              <div className="vl-shell__topbar-left">
                <UiButton
                  variant="icon"
                  icon="menu"
                  tooltipPlacement="bottom"
                  aria-label={resolvedMobileOpen ? 'Close navigation menu' : 'Open navigation menu'}
                  aria-expanded={resolvedMobileOpen}
                  className="vl-shell__mobile-toggle"
                  onClick={() => setMobileOpen(!resolvedMobileOpen)}
                />
              {active.topbar ? null : (
                <span className="vl-shell__topbar-title">{displayTitle}</span>
              )}
              {canInspect ? (
                <UiButton
                  ref={inspectorTriggerRef}
                  variant={showInspectorStudio ? 'secondary' : 'ghost'}
                  icon="info"
                  iconSize={16}
                  aria-expanded={showInspectorStudio}
                  aria-controls={
                    showInspectorStudio ? 'vl-execution-inspector-drawer' : undefined
                  }
                  className="vl-shell__inspector-toggle"
                  onClick={() => setInspectorOpen(!showInspectorStudio)}
                >
                  Execution inspector
                </UiButton>
              ) : null}
            </div>
            {active.topbar ? (
              <div className="vl-shell__topbar-slot">{active.topbar}</div>
            ) : null}
            {showPrivacyHud ? (
              <div className="vl-shell__topbar-hud">
                <InferenceStatus
                  workspace={active.workspace}
                  compact
                  vault={active.vault}
                  vaultUnlocked={effectiveVaultUnlocked}
                  onLockVault={active.onLockVault}
                  onOpenVault={
                    active.onSelectSection
                      ? () => active.onSelectSection?.('vault')
                      : undefined
                  }
                />
                <AccountTopbarControl
                  variant="topbar"
                  workspace={active.workspace}
                  onOpenAccountSettings={handleOpenAccountSettings}
                />
              </div>
            ) : null}
          </header>

          <UiSplitPane
            open={useSplitStudio}
            defaultWidth={440}
            minWidth={320}
            maxWidth={560}
            minMainWidth={440}
            separatorLabel="Resize artifact workspace"
            className="vl-shell__split-pane"
            main={
              <div className="vl-shell__scroll">
                <main
                  id="workspace-main"
                  className={active.activeSection === 'chats' ? 'vl-main--chat-full' : undefined}
                  tabIndex={-1}
                  aria-label="VaultLens workspace"
                >
                  {children}
                </main>
              </div>
            }
            side={
              useSplitStudio ? (
                <aside
                  className="vl-shell__studio vl-shell__studio--split"
                  aria-label={active.rightSlotLabel ?? 'Detail panel'}
                >
                  {activeRightSlot}
                </aside>
              ) : null
            }
          />
        </div>

        {useAsideStudio ? (
          showInspectorStudio && active.workspace && activeInspectorTarget ? (
            <aside className="vl-shell__studio" data-inspector-studio="true" role="none">
              <ExecutionInspector
                workspace={active.workspace}
                id={activeInspectorTarget.id}
                revision={activeInspectorTarget.revision}
                lockEpoch={activeInspectorTarget.lockEpoch}
                open={showInspectorStudio}
                onClose={() => setInspectorOpen(false)}
                drawerMode="docked"
                returnFocusRef={inspectorTriggerRef}
              />
            </aside>
          ) : activeRightSlot ? (
            <aside
              className="vl-shell__studio"
              aria-label={active.rightSlotLabel ?? 'Detail panel'}
            >
              {activeRightSlot}
            </aside>
          ) : null
        ) : null}

        {useOverlayStudio ? (
          <UiDrawer
            open
            onClose={() => active.onCloseRightSlot?.()}
            title={active.rightSlotLabel ?? 'Artifact workspace'}
            mode="overlay"
            width={440}
            closeLabel="Close artifact workspace"
            className="vl-studio-drawer"
          >
            <aside
              className="vl-shell__studio vl-shell__studio--drawer"
              aria-label={active.rightSlotLabel ?? 'Artifact workspace'}
            >
              {activeRightSlot}
            </aside>
          </UiDrawer>
        ) : null}
        </div>
      </WorkspaceSidebarContext.Provider>
    </WorkspaceFrameHostContext.Provider>
  );
}
