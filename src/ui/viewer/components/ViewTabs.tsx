import React from 'react';
import { useI18n } from '../../i18n';
import { MEMORY_TABS, tabHash, type MemoryTab } from '../utils/memory-route';
import { isPlainClick } from '../utils/links';
import { wireHash } from '../utils/sessions';

/** A tab under the page's heading: Memory's two (MEMORY_TABS) and the Wire page. */
export type ViewTab = MemoryTab | 'wire';
const VIEW_TABS: readonly ViewTab[] = [...MEMORY_TABS, 'wire'];

/** Each tab's words, for every tab in VIEW_TABS (a new tab fails the typecheck here until it has words). */
const TAB_WORDS: Record<ViewTab, (t: (english: string) => string) => string> = {
  timeline: t => t('Timeline'),
  sessions: t => t('Sessions'),
  wire: () => 'Wire',
};

const viewTabHash = (tab: ViewTab): string => tab === 'wire' ? wireHash() : tabHash(tab);

/**
 * Timeline, Sessions and Wire under the page's heading (Codex's .tabs): real links to each tab's address, the page
 * shown marked in green with its underline. On a session's own page no tab is drawn; its breadcrumb leads back. A plain
 * click on the tab already shown stays put: its address can differ from the page's (`#/` under `#/?find=x`), and
 * following it would add a history entry that Back returns to with nothing changed.
 */
export function ViewTabs({ active }: { active: ViewTab }) {
  const { t } = useI18n();
  return (
    <nav className="mem-tabs" aria-label={t('Memory views')}>
      {VIEW_TABS.map(tab => (
        <a key={tab} className="mem-tab" href={viewTabHash(tab)} aria-current={tab === active ? 'page' : undefined}
          onClick={event => { if (tab === active && isPlainClick(event)) event.preventDefault(); }}>
          {TAB_WORDS[tab](t)}
        </a>
      ))}
    </nav>
  );
}
