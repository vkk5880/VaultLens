import type { ClipIntent } from '../contracts/clip-payload';

export const CONTEXT_MENU_IDS = Object.freeze({
  SAVE_SELECTION: 'vaultlens-save-selection',
  ASK_SELECTION: 'vaultlens-ask-selection',
  CLIP_PAGE: 'vaultlens-clip-page',
  ANALYZE_TABLE: 'vaultlens-analyze-table',
} as const);

export type ExtensionContextMenuId =
  (typeof CONTEXT_MENU_IDS)[keyof typeof CONTEXT_MENU_IDS];

export interface ExtensionContextMenuDefinition {
  readonly id: ExtensionContextMenuId;
  readonly title: string;
  readonly contexts: readonly ('selection' | 'page')[];
}

export const EXTENSION_CONTEXT_MENUS: readonly ExtensionContextMenuDefinition[] =
  Object.freeze([
    {
      id: CONTEXT_MENU_IDS.SAVE_SELECTION,
      title: 'Save selection to VaultLens Note',
      contexts: ['selection'],
    },
    {
      id: CONTEXT_MENU_IDS.ASK_SELECTION,
      title: 'Ask VaultLens about selection',
      contexts: ['selection'],
    },
    {
      id: CONTEXT_MENU_IDS.CLIP_PAGE,
      title: 'Clip page to VaultLens Markdown',
      contexts: ['page'],
    },
    {
      id: CONTEXT_MENU_IDS.ANALYZE_TABLE,
      title: 'Extract & analyze page table (CSV)',
      contexts: ['page'],
    },
  ]);

export interface ContextMenuClipAction {
  readonly extractionType:
    | 'EXTRACT_ACTIVE_SELECTION'
    | 'EXTRACT_ACTIVE_PAGE'
    | 'EXTRACT_ACTIVE_TABLES';
  readonly intent: ClipIntent;
  readonly openSurface: 'sidepanel' | 'workspace';
}

export function resolveContextMenuClipAction(
  menuItemId: string | number,
): ContextMenuClipAction | null {
  switch (menuItemId) {
    case CONTEXT_MENU_IDS.SAVE_SELECTION:
      return {
        extractionType: 'EXTRACT_ACTIVE_SELECTION',
        intent: 'save-note',
        openSurface: 'sidepanel',
      };
    case CONTEXT_MENU_IDS.ASK_SELECTION:
      return {
        extractionType: 'EXTRACT_ACTIVE_SELECTION',
        intent: 'ask-chat',
        openSurface: 'sidepanel',
      };
    case CONTEXT_MENU_IDS.CLIP_PAGE:
      return {
        extractionType: 'EXTRACT_ACTIVE_PAGE',
        intent: 'save-note',
        openSurface: 'sidepanel',
      };
    case CONTEXT_MENU_IDS.ANALYZE_TABLE:
      return {
        extractionType: 'EXTRACT_ACTIVE_TABLES',
        intent: 'analyze-csv',
        openSurface: 'workspace',
      };
    default:
      return null;
  }
}

export interface ChromeContextMenusLike {
  removeAll?(callback?: () => void): Promise<void> | void;
  create(
    createProperties: {
      id: string;
      title: string;
      contexts: ('selection' | 'page')[];
    },
    callback?: () => void,
  ): unknown;
}

function invokeRemoveAll(contextMenus: ChromeContextMenusLike): Promise<void> {
  if (typeof contextMenus.removeAll !== 'function') {
    return Promise.resolve();
  }
  return new Promise<void>(resolve => {
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    try {
      const maybePromise = contextMenus.removeAll?.(() => done());
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(maybePromise).then(done, done);
      } else if (contextMenus.removeAll && contextMenus.removeAll.length === 0) {
        done();
      }
    } catch {
      done();
    }
  });
}

function invokeCreateMenu(
  contextMenus: ChromeContextMenusLike,
  def: ExtensionContextMenuDefinition,
): Promise<void> {
  return new Promise<void>(resolve => {
    let settled = false;
    const done = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };
    try {
      const maybePromise = contextMenus.create(
        {
          id: def.id,
          title: def.title,
          contexts: [...def.contexts],
        },
        () => done(),
      );
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(maybePromise).then(done, done);
      } else if (contextMenus.create.length < 2) {
        done();
      }
    } catch {
      done();
    }
  });
}

function resolveDefaultContextMenus(): ChromeContextMenusLike | undefined {
  const chromeGlobal = (
    globalThis as { chrome?: { contextMenus?: ChromeContextMenusLike } }
  ).chrome;
  return chromeGlobal?.contextMenus;
}

let menuRegistrationChain: Promise<void> = Promise.resolve();

export async function registerExtensionContextMenus(
  contextMenusApi?: ChromeContextMenusLike,
): Promise<void> {
  const api = contextMenusApi ?? resolveDefaultContextMenus();
  if (!api) {
    return;
  }

  const run = async () => {
    await invokeRemoveAll(api);
    for (const menuDef of EXTENSION_CONTEXT_MENUS) {
      await invokeCreateMenu(api, menuDef);
    }
  };

  const next = menuRegistrationChain.then(run, run);
  menuRegistrationChain = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}
