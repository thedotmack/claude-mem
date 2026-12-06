import { useEffect, useState } from 'react';
import type { ObserverUsageSummary } from '../../../shared/observer-usage-types.js';
import { API_ENDPOINTS } from '../constants/api.js';

export const OBSERVER_USAGE_VIEWS = ['loading', 'ready', 'unavailable'] as const;
export type ObserverUsageView = typeof OBSERVER_USAGE_VIEWS[number];

export function useObserverUsage(enabled: boolean): {
  state: ObserverUsageView;
  summary: ObserverUsageSummary | null;
  reload: () => void;
} {
  const [hasOpened, setHasOpened] = useState(enabled);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ state: ObserverUsageView; summary: ObserverUsageSummary | null }>({
    state: 'loading',
    summary: null,
  });

  useEffect(() => {
    if (enabled) setHasOpened(true);
  }, [enabled]);

  useEffect(() => {
    if (!hasOpened) return;
    const controller = new AbortController();
    setResult(current => ({ ...current, state: 'loading' }));

    fetch(API_ENDPOINTS.OBSERVER_USAGE, { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error(`Observer usage HTTP ${response.status}`);
        return await response.json() as ObserverUsageSummary;
      })
      .then(summary => {
        if (!controller.signal.aborted) setResult({ state: 'ready', summary });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult(current => ({ ...current, state: 'unavailable' }));
      });
    return () => controller.abort();
  }, [hasOpened, attempt]);

  return { ...result, reload: () => setAttempt(current => current + 1) };
}
