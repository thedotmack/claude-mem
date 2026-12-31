import React, { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { MEANING_SEARCH_COVERAGE_WORDS } from '../../meaning-search-state';
import type { useFeedDeletes } from '../hooks/useFeedItemDelete';
import type { useMemorySearch } from '../hooks/useMemorySearch';
import { feedItemKey } from '../utils/feed-display';
import type { FeedEmptyHint } from './Feed';
import { highlightMatches, MEMORY_SEARCH_MATCH_WORDS, searchExcerpt } from '../utils/memory-search';
import { openRecordKey } from '../utils/memory-route';
import { RecordRow, recordTitle } from './RecordRow';

type SearchPage = NonNullable<ReturnType<typeof useMemorySearch>['page']>;
type Translate = ReturnType<typeof useI18n>['t'];

const SEARCH_PHASE_WORDS: Record<SearchPage['phase'], (t: Translate, hasRows: boolean) => string> = {
  loading: (t, hasRows) => hasRows ? t('Loading more...') : t('Searching memory…'),
  ready: (t, hasRows) => hasRows ? '' : t('No memories match your search.'),
  error: (t, hasRows) => hasRows ? t('Could not load more search results.') : t('Could not search memory.'),
};

export function Highlight({ text, query }: { text: string; query: string }) {
  return <>{highlightMatches(text, query).map((part, index) => part.match ? <mark key={index}>{part.text}</mark> : part.text)}</>;
}

export function MemorySearchResults({ page, query, onLoadMore, deletes, emptyActions = [] }: {
  page: SearchPage; query: string; onLoadMore: () => void; deletes: ReturnType<typeof useFeedDeletes>;
  /** Buttons that widen a search nothing matched, as the timeline's empty list has. */
  emptyActions?: FeedEmptyHint['actions'];
}) {
  const { t } = useI18n();
  const linkedKey = openRecordKey();
  const [openKey, setOpenKey] = useState(linkedKey);
  // A prompt and an observation can share an id. Their links change the row to open without changing the search.
  useEffect(() => { setOpenKey(linkedKey); }, [linkedKey]);
  const { rows, meaningSearch, phase, nextOffset } = page;
  const hasRows = rows.length > 0;
  const retry = phase === 'error';
  const loading = phase === 'loading';
  const message = SEARCH_PHASE_WORDS[phase](t, hasRows);
  return (
    <section className="mem-search-results" aria-label={t('Search results')}>
      {meaningSearch && (
        <p className="mem-meta mem-meaning-search" role="status">
          {t(MEANING_SEARCH_COVERAGE_WORDS[meaningSearch])}
        </p>
      )}
      <div aria-busy={loading || undefined}>
        {rows.map(item => {
          const key = feedItemKey(item);
          const title = recordTitle(item, t);
          const excerpt = searchExcerpt(item, query);
          return (
            <RecordRow key={key} item={item} open={openKey === key} onToggle={() => setOpenKey(current => current === key ? null : key)}
              canLink deletion={item.itemType === 'prompt' ? undefined : deletes.forRow(key, item.itemType, item.id)}
              search={{
                withDate: true,
                title: <Highlight text={title} query={query} />,
                excerpt: excerpt && excerpt !== title ? <Highlight text={excerpt} query={query} /> : undefined,
                match: item.matchedBy ? t(MEMORY_SEARCH_MATCH_WORDS[item.matchedBy]) : undefined,
              }}
            />
          );
        })}
      </div>
      {message && <p className="mem-meta mem-search-message" role={retry ? 'alert' : 'status'}>{message}</p>}
      {phase === 'ready' && page.offsetCapReached && (
        <p className="mem-meta mem-search-message" role="status">{t('Search result limit reached. Narrow your search to see more.')}</p>
      )}
      {phase === 'ready' && !hasRows && emptyActions.length > 0 && (
        <div className="mem-footeracts">
          {emptyActions.map(action => <button key={action.label} type="button" className="mem-btn" onClick={action.onClick}>{action.label}</button>)}
        </div>
      )}
      {(retry || (hasRows && nextOffset !== null)) && (
        <div className="mem-search-actions">
          <button className="mem-btn" type="button" aria-disabled={loading || undefined} onClick={onLoadMore}>
            {retry ? t('Retry') : t('Load more')}
          </button>
        </div>
      )}
    </section>
  );
}
