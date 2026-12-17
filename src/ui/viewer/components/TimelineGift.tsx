import React, { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { ArrowRightIcon, XIcon } from './icons';

const DISMISSED_KEY = 'claude-mem-timeline-cloud-sync-gift-v1';

export function useTimelineGiftDismissal() {
  const [dismissed, setDismissed] = useState(() => {
    try { return localStorage.getItem(DISMISSED_KEY) === 'true'; }
    catch { return false; }
  });

  useEffect(() => {
    const syncDismissal = (event: StorageEvent) => {
      if (event.key === DISMISSED_KEY && event.newValue === 'true') setDismissed(true);
    };
    window.addEventListener('storage', syncDismissal);
    return () => window.removeEventListener('storage', syncDismissal);
  }, []);

  const dismiss = () => {
    setDismissed(true);
    try { localStorage.setItem(DISMISSED_KEY, 'true'); }
    catch { /* Dismissal still lasts for this visit when storage is unavailable. */ }
  };
  return { dismissed, dismiss };
}

/** A viewer-only offer, as a panel above the timeline's toolbar. Its content never becomes a row in the memory feed. */
export function TimelineGift({ onDismiss }: { onDismiss: () => void }) {
  const { t } = useI18n();
  return (
    <aside className="mem-panel mem-gift" aria-labelledby="timeline-gift-title">
      <div className="mem-gift-body">
        <h2 className="mem-gift-title" id="timeline-gift-title"><span aria-hidden="true">🎁 </span>{t('A gift for Claude-Mem users')}</h2>
        <p className="mem-gift-text">{t('Check Claude’s latest fix from your phone. Get 30 free days of Cloud Sync and the remote Work Viewer. No credit card required.')}</p>
        <a className="mem-textbtn" href="https://cmem.ai/sync?utm_source=timeline_gift&utm_campaign=holiday_cloud_sync" target="_blank" rel="noopener noreferrer">
          cmem.ai/sync<ArrowRightIcon size={18} />
        </a>
      </div>
      <button type="button" className="mem-iconbtn" onClick={onDismiss} aria-label={t('Dismiss the Cloud Sync offer')}>
        <XIcon size={20} />
      </button>
    </aside>
  );
}
