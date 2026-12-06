import { useEffect, useState } from 'react';
import type { ObserverUsageSummary } from '../../../shared/observer-usage-types.js';
import { API_ENDPOINTS } from '../constants/api.js';
import type { SettingsSection } from '../utils/settings-form.js';

export const OBSERVER_USAGE_VIEWS = ['loading', 'ready', 'unavailable'] as const;
export type ObserverUsageView = typeof OBSERVER_USAGE_VIEWS[number];

export function useObserverUsage(section: SettingsSection | null): {
  state: ObserverUsageView;
  summary: ObserverUsageSummary | null;
  reload: () => void;
} {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ state: ObserverUsageView; summary: ObserverUsageSummary | null }>({
    state: 'loading',
    summary: null,
  });

  useEffect(() => {
    if (section === null) return;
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
  }, [section, attempt]);

  return { ...result, reload: () => setAttempt(current => current + 1) };
}
