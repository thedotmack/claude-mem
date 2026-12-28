import React from 'react';
import { useI18n } from '../../i18n';
import { MEMORY_TABS, tabHash, type MemoryTab } from '../utils/memory-route';
import { isPlainClick } from '../utils/links';
import { wireHash } from '../utils/sessions';

/** A tab under the page's heading: Memory's two (MEMORY_TABS) and the Wire page. */
export type ViewTab = MemoryTab | 'wire';

/** Each tab's words, for every ViewTab (a new tab fails the typecheck here until it has words). */
const TAB_WORDS: Record<ViewTab, (t: (english: string) => string) => string> = {
  timeline: t => t('Timeline'),
  sessions: t => t('Sessions'),
  wire: () => 'Wire',
};

const viewTabHash = (tab: ViewTab): string => tab === 'wire' ? wireHash() : tabHash(tab);

/**
 * Timeline and Sessions (and Wire, once an agent was connected to the wire gateway) under the page's heading (Codex's .tabs): real links to each tab's address, the page
 * shown marked in green with its underline. On a session's own page no tab is drawn; its breadcrumb leads back. A plain
 * click on the tab already shown stays put: its address can differ from the page's (`#/` under `#/?find=x`), and
 * following it would add a history entry that Back returns to with nothing changed.
 */
export function ViewTabs({ active, wireInUse }: { active: ViewTab; wireInUse: boolean }) {
  const { t } = useI18n();
  const tabs: readonly ViewTab[] = wireInUse || active === 'wire' ? [...MEMORY_TABS, 'wire'] : MEMORY_TABS;
  return (
    <nav className="mem-tabs" aria-label={t('Memory views')}>
      {tabs.map(tab => (
        <a key={tab} className="mem-tab" href={viewTabHash(tab)} aria-current={tab === active ? 'page' : undefined}
          onClick={event => { if (tab === active && isPlainClick(event)) event.preventDefault(); }}>
          {TAB_WORDS[tab](t)}
        </a>
      ))}
    </nav>
  );
}
