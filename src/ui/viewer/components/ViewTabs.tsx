import React from 'react';
import { useI18n } from '../../i18n';
import { MEMORY_TABS, tabHash, type MemoryTab } from '../utils/memory-route';
import { isPlainClick } from '../utils/links';

/** Each tab's words, for every tab in MEMORY_TABS (a new tab fails the typecheck here until it has words). */
const TAB_WORDS: Record<MemoryTab, (t: (english: string) => string) => string> = {
  timeline: t => t('Timeline'),
  sessions: t => t('Sessions'),
  profile: t => t('Profile'),
};

/**
 * Timeline, Sessions and the on-device Profile under the page's heading (Codex's .tabs): real links to each tab's address, the page shown
 * marked in green with its underline. On a session's own page no tab is drawn; its breadcrumb leads back. A plain
 * click on the tab already shown stays put: its address can differ from the page's (`#/` under `#/?find=x`), and
 * following it would add a history entry that Back returns to with nothing changed.
 */
export function ViewTabs({ active }: { active: MemoryTab }) {
  const { t } = useI18n();
  const local = typeof window !== 'undefined' && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  return (
    <nav className="mem-tabs" aria-label={t('Memory views')}>
      {MEMORY_TABS.filter(tab => tab !== 'profile' || local).map(tab => (
        <a key={tab} className="mem-tab" href={tabHash(tab)} aria-current={tab === active ? 'page' : undefined}
          onClick={event => {
            if (tab === 'profile' && window.location.hash !== tabHash(tab)) return;
            if (tab === active && isPlainClick(event)) event.preventDefault();
          }}>
          {TAB_WORDS[tab](t)}
        </a>
      ))}
    </nav>
  );
}
