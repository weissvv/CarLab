/**
 * Минималистичная обёртка ленивой загрузки Preact-компонентов без зависимости от Suspense.
 * После первой загрузки модуль кешируется синхронно, чтобы повторное открытие было мгновенным.
 */

import type { ComponentType, JSX } from 'preact';
import { useEffect, useState } from 'preact/hooks';

export function createLazyComponent<P extends object>(
  loader: () => Promise<ComponentType<P>>
): (props: P) => JSX.Element | null {
  let cached: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;

  return function LazyLoadedComponent(props: P): JSX.Element | null {
    const [Comp, setComp] = useState<ComponentType<P> | null>(() => cached);

    useEffect(() => {
      if (cached) {
        if (Comp !== cached) setComp(() => cached);
        return;
      }
      let cancelled = false;
      if (!pending) {
        pending = loader()
          .then((resolved) => {
            cached = resolved;
            return resolved;
          })
          .catch((err) => {
            pending = null;
            try {
              console.error('[CarLab] Lazy chunk load error:', err);
            } catch {
              // ignore console errors
            }
            throw err;
          });
      }
      void pending
        .then((resolved) => {
          if (!cancelled) setComp(() => resolved);
        })
        .catch(() => {});

      return () => {
        cancelled = true;
      };
    }, []);

    const Resolved = cached ?? Comp;
    if (!Resolved) return null;
    return <Resolved {...props} />;
  };
}
