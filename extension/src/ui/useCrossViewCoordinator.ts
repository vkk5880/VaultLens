import { useEffect, useState } from 'react';
import {
  createCrossViewCoordinator,
  type CrossViewCoordinator,
  type CrossViewCoordinatorOptions,
} from '../host/cross-view-sync';

/**
 * Resolves a CrossViewCoordinator that is safe under React StrictMode double-mount/cleanup.
 * Uses an explicit external coordinator when provided, or manages an owned instance.
 */
export function useCrossViewCoordinator(
  externalCoordinator: CrossViewCoordinator | undefined,
  options: CrossViewCoordinatorOptions,
): CrossViewCoordinator {
  const { surface, runtime, storageArea } = options;
  const [ownedCoordinator, setOwnedCoordinator] = useState<CrossViewCoordinator | null>(() =>
    externalCoordinator
      ? null
      : createCrossViewCoordinator({ surface, runtime, storageArea }),
  );

  useEffect(() => {
    if (externalCoordinator) {
      return undefined;
    }
    if (!ownedCoordinator || ownedCoordinator.isDisposed()) {
      setOwnedCoordinator(
        createCrossViewCoordinator({ surface, runtime, storageArea }),
      );
      return undefined;
    }
    return () => {
      ownedCoordinator.dispose();
    };
  }, [externalCoordinator, ownedCoordinator, surface, runtime, storageArea]);

  if (externalCoordinator) {
    return externalCoordinator;
  }
  return ownedCoordinator ?? createCrossViewCoordinator({ surface, runtime, storageArea });
}
