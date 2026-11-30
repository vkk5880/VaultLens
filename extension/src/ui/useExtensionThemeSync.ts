import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import type { ThemeOption } from '@web/components/Settings';
import {
  EXTENSION_BUS_CHANNEL_NAME,
  parseExtensionBusEvent,
} from '../contracts/messages';
import {
  type CrossViewCoordinator,
  type CrossViewSurface,
} from '../host/cross-view-sync';
import { useCrossViewCoordinator } from './useCrossViewCoordinator';

export type ResolvedExtensionTheme = 'light' | 'dark';

export interface UseExtensionThemeSyncOptions {
  readonly coordinator?: CrossViewCoordinator | undefined;
  readonly surface?: CrossViewSurface | undefined;
  readonly targetElement?: HTMLElement | null | undefined;
  readonly matchMedia?: ((query: string) => MediaQueryList) | undefined;
  readonly resyncKey?: number | undefined;
}

export interface ExtensionThemeSyncState {
  readonly themePreference: ThemeOption;
  readonly resolvedTheme: ResolvedExtensionTheme;
  readonly setThemePreference: (next: ThemeOption) => void;
}

const DARK_COLOR_SCHEME_QUERY = '(prefers-color-scheme: dark)';

function isThemeOption(value: unknown): value is ThemeOption {
  return value === 'system' || value === 'light' || value === 'dark';
}

function resolveMatchMediaFn(
  explicit?: (query: string) => MediaQueryList,
): ((query: string) => MediaQueryList) | null {
  if (typeof explicit === 'function') {
    return explicit;
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia.bind(window);
  }
  return null;
}

function readSystemPrefersDark(
  matchMediaFn: ((query: string) => MediaQueryList) | null,
): boolean {
  if (!matchMediaFn) return false;
  try {
    return Boolean(matchMediaFn(DARK_COLOR_SCHEME_QUERY).matches);
  } catch {
    return false;
  }
}

export function resolveExtensionTheme(
  preference: ThemeOption,
  systemPrefersDark: boolean,
): ResolvedExtensionTheme {
  if (preference === 'dark') return 'dark';
  if (preference === 'light') return 'light';
  return systemPrefersDark ? 'dark' : 'light';
}

export function applyExtensionThemeToElement(
  element: HTMLElement | null,
  preference: ThemeOption,
  resolvedTheme: ResolvedExtensionTheme,
): void {
  if (!element) return;
  element.dataset.theme = resolvedTheme;
  element.dataset.themePreference = preference;
  element.style.colorScheme =
    preference === 'system' ? 'light dark' : resolvedTheme;
}

export function useExtensionThemeSync(
  options: UseExtensionThemeSyncOptions = {},
): ExtensionThemeSyncState {
  const {
    coordinator: externalCoordinator,
    surface = 'sidepanel',
    targetElement,
    matchMedia: explicitMatchMedia,
    resyncKey = 0,
  } = options;

  const coordinator = useCrossViewCoordinator(externalCoordinator, { surface });

  const matchMediaFn = useMemo(
    () => resolveMatchMediaFn(explicitMatchMedia),
    [explicitMatchMedia],
  );

  const [themePreference, setThemePreferenceState] = useState<ThemeOption>(
    () => coordinator.getSnapshot().themePreference,
  );
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() =>
    readSystemPrefersDark(matchMediaFn),
  );

  // Subscribe to cross-view-sync coordinator theme changes without touching deviceOnly / vaultLocked
  useEffect(() => {
    setThemePreferenceState(coordinator.getSnapshot().themePreference);
    return coordinator.subscribe(snapshot => {
      setThemePreferenceState(snapshot.themePreference);
    });
  }, [coordinator]);

  // Also accept EC01 `THEME_PREFERENCE_CHANGED` (`{ theme }`) bus events from peer extension modules
  useEffect(() => {
    const handleBusMessage = (raw: unknown) => {
      const parsed = parseExtensionBusEvent(raw);
      if (!parsed.ok || parsed.event.type !== 'THEME_PREFERENCE_CHANGED') {
        return;
      }
      setThemePreferenceState(parsed.event.theme);
    };

    const channel =
      typeof BroadcastChannel === 'function'
        ? new BroadcastChannel(EXTENSION_BUS_CHANNEL_NAME)
        : null;
    if (channel) {
      channel.onmessage = (event: MessageEvent<unknown>) => {
        handleBusMessage(event.data);
      };
    }

    const chromeRuntime = (
      globalThis as {
        chrome?: {
          runtime?: {
            onMessage?: {
              addListener(cb: (msg: unknown) => void): void;
              removeListener(cb: (msg: unknown) => void): void;
            };
          };
        };
      }
    ).chrome?.runtime;

    if (chromeRuntime?.onMessage) {
      chromeRuntime.onMessage.addListener(handleBusMessage);
    }

    return () => {
      if (channel) {
        channel.onmessage = null;
        channel.close();
      }
      if (chromeRuntime?.onMessage) {
        try {
          chromeRuntime.onMessage.removeListener(handleBusMessage);
        } catch {
          // Ignore teardown listener removal errors.
        }
      }
    };
  }, []);

  // Track OS prefers-color-scheme changes for 'system' preference
  useEffect(() => {
    if (!matchMediaFn) return;
    let mediaList: MediaQueryList;
    try {
      mediaList = matchMediaFn(DARK_COLOR_SCHEME_QUERY);
    } catch {
      return;
    }

    setSystemPrefersDark(Boolean(mediaList.matches));
    const handleChange = (event: MediaQueryListEvent) => {
      setSystemPrefersDark(Boolean(event.matches));
    };

    if (typeof mediaList.addEventListener === 'function') {
      mediaList.addEventListener('change', handleChange);
      return () => {
        mediaList.removeEventListener('change', handleChange);
      };
    }
    if (typeof mediaList.addListener === 'function') {
      mediaList.addListener(handleChange);
      return () => {
        mediaList.removeListener(handleChange);
      };
    }
    return undefined;
  }, [matchMediaFn]);

  const resolvedTheme = resolveExtensionTheme(
    themePreference,
    systemPrefersDark,
  );

  const effectiveTarget =
    targetElement !== undefined
      ? targetElement
      : typeof document !== 'undefined'
        ? document.documentElement
        : null;

  // Apply synchronously before paint to prevent flash of unstyled theme
  useLayoutEffect(() => {
    applyExtensionThemeToElement(
      effectiveTarget,
      themePreference,
      resolvedTheme,
    );
  }, [effectiveTarget, themePreference, resolvedTheme, resyncKey]);

  // Re-assert after child mount effects (e.g., LocalKnowledge initial mount) and guard against child dataset.theme deletions
  useEffect(() => {
    applyExtensionThemeToElement(
      effectiveTarget,
      themePreference,
      resolvedTheme,
    );
    if (!effectiveTarget || typeof MutationObserver !== 'function') {
      return undefined;
    }
    const expectedColorScheme =
      themePreference === 'system' ? 'light dark' : resolvedTheme;
    const observer = new MutationObserver(() => {
      if (
        effectiveTarget.dataset.theme !== resolvedTheme ||
        effectiveTarget.dataset.themePreference !== themePreference ||
        effectiveTarget.style.colorScheme !== expectedColorScheme
      ) {
        applyExtensionThemeToElement(
          effectiveTarget,
          themePreference,
          resolvedTheme,
        );
      }
    });
    observer.observe(effectiveTarget, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-theme-preference', 'style'],
    });
    return () => {
      observer.disconnect();
    };
  }, [effectiveTarget, themePreference, resolvedTheme, resyncKey]);

  const setThemePreference = useCallback(
    (next: ThemeOption) => {
      if (!isThemeOption(next)) return;
      const updated = coordinator.broadcastTheme(next);
      setThemePreferenceState(updated.themePreference);
    },
    [coordinator],
  );

  return {
    themePreference,
    resolvedTheme,
    setThemePreference,
  };
}
