import React, { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { API_ENDPOINTS } from '../constants/api';

export const SETTINGS_SEARCH_STATES = ['ready', 'disabled', 'unavailable'] as const;
type SettingsSearchState = typeof SETTINGS_SEARCH_STATES[number];
export const SETTINGS_SEARCH_WORDS: Record<SettingsSearchState, string> = {
  ready: 'Meaning search is ready.',
  disabled: 'Meaning search is disabled.',
  unavailable: 'Meaning search is unavailable.',
};

export function SettingsSearchStatus({ compact }: { compact: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const [state, setState] = useState<SettingsSearchState>('unavailable');
  useEffect(() => {
    const controller = new AbortController();
    fetch(API_ENDPOINTS.CHROMA_STATUS, { signal: controller.signal })
      .then(async response => response.ok ? response.json() : null)
      .then(data => {
        if (controller.signal.aborted) return;
        setState(data?.status === 'healthy' ? 'ready' : data?.status === 'disabled' ? 'disabled' : 'unavailable');
      })
      .catch(() => { if (!controller.signal.aborted) setState('unavailable'); });
    return () => controller.abort();
  }, []);
  return (
    <div className="settings-search-status">
      <p role="status">{t(SETTINGS_SEARCH_WORDS[state])}</p>
      {!compact && <>
        <p>{t('Embedding model')} <code>all-MiniLM-L6-v2</code></p>
        <p>{t('Index progress unavailable')}</p>
      </>}
    </div>
  );
}
