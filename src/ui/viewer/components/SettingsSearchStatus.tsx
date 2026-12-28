import React, { useEffect, useState } from 'react';
import { useI18n, interpolate } from '../../i18n';
import { API_ENDPOINTS } from '../constants/api';
import { isMeaningSearchState, MEANING_SEARCH_STATE_WORDS, type MeaningSearchStatus } from '../../meaning-search-state';
import { formatCount } from '../utils/formatters';

// The status is two counts read from SQLite, so a short interval is cheap, and
// it keeps the index count moving while the first backfill runs.
const STATUS_REFRESH_MS = 2_000;

export function SettingsSearchStatus(): React.JSX.Element {
  const { t } = useI18n();
  const [status, setStatus] = useState<MeaningSearchStatus | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const response = await fetch(API_ENDPOINTS.SEARCH_STATUS, { signal: controller.signal });
        if (!response.ok) throw new Error('Search status request failed');
        const next: MeaningSearchStatus = await response.json();
        if (!isMeaningSearchState(next.state)) throw new Error('Invalid search state');
        if (controller.signal.aborted) return;
        setStatus(next);
        setFailed(false);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, STATUS_REFRESH_MS);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  return (
    <div className="settings-search-status">
      {failed ? <p role="status">{t('Search status could not be loaded')}</p>
        : status && <p role="status">
          {t(MEANING_SEARCH_STATE_WORDS[status.state])}
          {status.state !== 'off' && status.total > 0 && <> · {interpolate(t('{indexed} of {total} records indexed'), {
            indexed: formatCount(status.indexed),
            total: formatCount(status.total),
          })}</>}
        </p>}
    </div>
  );
}
