import React, { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { API_ENDPOINTS } from '../constants/api';
import { CHROMA_STATUSES, type ChromaStatus } from '../../../shared/chroma-status';

export const SETTINGS_SEARCH_WORDS: Record<ChromaStatus, string> = {
  healthy: 'Chroma is reachable.',
  disabled: 'Meaning search is disabled.',
  unhealthy: 'Could not verify the Chroma connection.',
};

export function SettingsSearchStatus(): React.JSX.Element {
  const { t } = useI18n();
  const [state, setState] = useState<ChromaStatus | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch(API_ENDPOINTS.CHROMA_STATUS, { signal: controller.signal })
      .then(async response => response.ok ? response.json() : null)
      .then(data => {
        if (controller.signal.aborted) return;
        setState(CHROMA_STATUSES.find(status => status === data?.status) ?? 'unhealthy');
      })
      .catch(() => { if (!controller.signal.aborted) setState('unhealthy'); });
    return () => controller.abort();
  }, []);
  return (
    <div className="settings-search-status">
      {state && <p role="status">{t(SETTINGS_SEARCH_WORDS[state])}</p>}
    </div>
  );
}
