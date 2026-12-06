import React, { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { API_ENDPOINTS } from '../constants/api';

/** SettingsSearchStatus writes one result per probe: pending → connected | disabled | unavailable. */
export const SETTINGS_SEARCH_STATES = ['connected', 'disabled', 'unavailable'] as const;
type SettingsSearchState = typeof SETTINGS_SEARCH_STATES[number];
export const SETTINGS_SEARCH_WORDS: Record<SettingsSearchState, string> = {
  connected: 'Chroma is reachable.',
  disabled: 'Meaning search is disabled.',
  unavailable: 'Could not verify the Chroma connection.',
};

export function SettingsSearchStatus({ compact }: { compact: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const [state, setState] = useState<SettingsSearchState | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(API_ENDPOINTS.CHROMA_STATUS, { signal: controller.signal })
      .then(async response => response.ok ? response.json() : null)
      .then(data => {
        if (controller.signal.aborted) return;
        setState(data?.status === 'healthy' ? 'connected' : data?.status === 'disabled' ? 'disabled' : 'unavailable');
      })
      .catch(() => { if (!controller.signal.aborted) setState('unavailable'); });
    return () => controller.abort();
  }, []);
  return (
    <div className="settings-search-status">
      {state && <p role="status">{t(SETTINGS_SEARCH_WORDS[state])}</p>}
      {!compact && <>
        <p>{t('Embedding model')} <code>all-MiniLM-L6-v2</code></p>
        <p>{t('Index progress unavailable')}</p>
      </>}
    </div>
  );
}
