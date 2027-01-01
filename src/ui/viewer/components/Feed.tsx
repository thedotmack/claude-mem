import React, { useRef, useEffect, useState, useMemo, useCallback, useImperativeHandle, forwardRef } from 'react';
import { interpolate, useI18n } from '../../i18n';
import { translateViewerError } from '../../i18n/errors';
import { FeedItem } from '../types';
import type { DeletableItemType } from '../utils/feed-deletion';
import { useFeedDeletes } from '../hooks/useFeedItemDelete';
import { Highlight } from './MemorySearchResults';
import { RecordRow, recordTitle } from './RecordRow';
import { ScrollToTop } from './ScrollToTop';
import { UI } from '../constants/ui';
import { WindowedFeed, type WindowedFeedHandle } from './WindowedFeed';
import { FEED_ENDING_WORDS, feedEnding, feedItemKey, foldPromptRepeats, memoriesBefore, memoryCount } from '../utils/feed-display';
import { highlightMatches, searchExcerpt } from '../utils/memory-search';
import { formatCount, formatDayLabel, formatShortDate, formatShortTime, localDayKey } from '../utils/formatters';
import { ArrowUpIcon, StackIcon, WarningIcon } from './icons';

export interface FeedEmptyHint {
  /** What narrows the list, e.g. "Project filter: claude-mem". */
  detail?: string;
  /** Buttons that widen it again ("Show all projects", "Clear filters"). */
  actions: Array<{ label: string; onClick: () => void }>;
}

interface FeedProps {
  /** Every loaded row, newest first; build with buildFeedItems. */
  items: FeedItem[];
  /** The rows a next page cannot land above (settledRowCount); the rest wait for it. A narrowed list shows every loaded match. */
  settledCount?: number;
  /**
   * The page's kinds and search, when any is on. Applied after prompt repeats are folded over every loaded row,
   * so "<n> times in a row" stays true under a search (foldPromptRepeats).
   */
  matches?: (item: FeedItem) => boolean;
  /** The words `matches` looks for: each row marks them in its title, or in an excerpt when they are inside the record. */
  query?: string;
  /** Rendered at the top of the scrolling column (the heading, tabs and toolbar; a session's header). */
  header?: React.ReactNode;
  /** The whole-memory results share the timeline's scroll area and mounted toolbar. */
  searchResults?: React.ReactNode;
  /** The worker searches the whole memory, so a row can offer a link that finds it (RecordRow's canLink). */
  supportsSearch?: boolean;
  onLoadMore: () => void;
  onDeleted: (itemType: DeletableItemType, id: number) => void;
  /**
   * The rows' deletes, when the page keeps them across views (App does, so a refused
   * delete is still on its row after the reader leaves and comes back); otherwise the feed keeps its own.
   */
  deletes?: ReturnType<typeof useFeedDeletes>;
  isLoading: boolean;
  hasMore: boolean;
  loadError?: string | null;
  /** False when the server refused the request outright, so Retry would only repeat it. */
  canRetry?: boolean;
  /** The server's deepest allowed offset when it stopped this list there instead of running out. */
  offsetCapReachedAt?: number | null;
  /** Why an empty list is empty and how to widen it. */
  emptyHint?: FeedEmptyHint;
  /**
   * Load older rows when the end scrolls into view. Off while a filter or search
   * narrows the list: a filter that matches little would otherwise page through
   * the whole history on its own, so the reader asks with a button instead.
   */
  autoLoad?: boolean;
  /** Say each row's project under its title; a session's own page passes false (every row there is that session's). */
  showProject?: boolean;
  /**
   * "{count} memories loaded" beside the first day heading. A session's page leaves it out: its own heading already
   * counts the session's memories ("29 memories"), and two counts of the same rows would disagree while pages load.
   */
  showLoadedCount?: boolean;
}

interface PositionBarHandle { show(index: number, atStart: boolean): void }

/**
 * The slim bar pinned over the list once it scrolls: the current row's day and time,
 * its place among the memories shown, and Top. Counts memories, as the All types menu
 * and the end line do (a folded repeat counts each time).
 */
const PositionBar = forwardRef<PositionBarHandle, { rows: FeedItem[]; before: number[]; memoryCount: number; onTop: () => void }>(
  function PositionBar({ rows, before, memoryCount, onTop }, ref) {
    const { t } = useI18n();
    const [position, setPosition] = useState<{ index: number; atStart: boolean }>({ index: 0, atStart: true });
    useImperativeHandle(ref, () => ({
      show: (index, atStart) => setPosition(previous => previous.index === index && previous.atStart === atStart ? previous : { index, atStart }),
    }), []);
    const index = Math.min(position.index, rows.length - 1);
    const row = rows[index];
    const hidden = position.atStart || !row;
    return (
      <div className="mem-position" aria-hidden={hidden || undefined}>
        <div className="mem-position-bar" hidden={hidden}>
          {row && <span className="mem-position-when">{formatDayLabel(row.created_at_epoch)} · {formatShortTime(row.created_at_epoch)}</span>}
          <span className="mem-position-count">
            {interpolate(t('{position} of {total} loaded'), {
              position: formatCount((before[index] ?? 0) + 1),
              total: formatCount(memoryCount),
            })}
          </span>
          <button type="button" className="mem-btn mem-position-top" onClick={onTop} tabIndex={hidden ? -1 : undefined}>
            <ArrowUpIcon size={16} />{t('Top')}
          </button>
        </div>
      </div>
    );
  });

/**
 * The timeline (and a session's rows): one row per record under a heading per day, the first heading saying how many
 * memories are loaded. One row is open at a time. Long histories are windowed (WindowedFeed), with the pinned
 * position bar and the day rail; older pages load at the end, which says why it stopped.
 */
export function Feed({
  items, settledCount, matches, query = '', header, onLoadMore, onDeleted, deletes: pageDeletes, isLoading, hasMore, loadError, canRetry = true,
  offsetCapReachedAt = null, emptyHint, autoLoad = true, showProject = true, showLoadedCount = true, searchResults, supportsSearch,
}: FeedProps) {
  const { t, locale } = useI18n();
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const feedRef = useRef<HTMLDivElement>(null);
  const windowRef = useRef<WindowedFeedHandle>(null);
  const positionRef = useRef<PositionBarHandle>(null);
  const ownDeletes = useFeedDeletes(onDeleted);
  const deletes = pageDeletes ?? ownDeletes;
  const [openKey, setOpenKey] = useState<string | null>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  const showingSearch = !!searchResults;
  const listed = useMemo(() => matches ? items : items.slice(0, settledCount), [items, settledCount, matches]);
  const { rows, repeats } = useMemo(() => foldPromptRepeats(listed, matches), [listed, matches]);
  const before = useMemo(() => memoriesBefore(rows, repeats), [rows, repeats]);
  // The memories the rows show, a folded repeat counting each time: the pinned bar's and the end line's count.
  const shownMemories = useMemo(() => memoryCount(rows, repeats), [rows, repeats]);
  // The rail's dates are in the reader's language, so a language switch redraws them.
  const dayMarks = useMemo(() => rows.flatMap((row, index) =>
    index === 0 || localDayKey(rows[index - 1].created_at_epoch) !== localDayKey(row.created_at_epoch)
      ? [{ index, label: formatShortDate(row.created_at_epoch, locale) }] : []), [rows, locale]);
  const dayStarts = useMemo(() => new Set(dayMarks.map(mark => mark.index)), [dayMarks]);
  const shownRows = rows.length;
  const loadedCount = listed.length;
  const ending = feedEnding({ rowCount: shownRows, loadedCount, isLoading, hasMore, loadError, autoLoad, filtered: !!matches });
  // "151 memories loaded" on the first day heading; "+" while older pages remain.
  const loadedLegend = interpolate(t(loadedCount === 1 && !hasMore ? '{count} memory loaded' : '{count} memories loaded'), {
    count: `${formatCount(loadedCount)}${hasMore ? '+' : ''}`,
  });

  // The open row is forgotten once it is no longer loaded (deleted, or another scope's rows).
  useEffect(() => {
    if (openKey !== null && !items.some(item => feedItemKey(item) === openKey)) setOpenKey(null);
  }, [items, openKey]);

  useEffect(() => {
    onLoadMoreRef.current = onLoadMore;
  }, [onLoadMore]);

  useEffect(() => {
    const element = loadMoreRef.current;
    if (!element) return;

    const observer = new IntersectionObserver(
      (entries) => {
        // On a slow frame the observer's first check (sentinel not yet in view)
        // and the check after a scroll that brought it into view arrive in one
        // callback, oldest first. Only the newest says where the sentinel is now.
        const latest = entries[entries.length - 1];
        // A notification can arrive after React removed this sentinel but before
        // this effect's cleanup ran, e.g. once the first page of an empty feed
        // started loading and failed. hasMore/isLoading/loadError are stale then,
        // so only a sentinel that is still rendered may load.
        if (latest.isIntersecting && latest.target.isConnected && hasMore && !isLoading && !loadError) {
          onLoadMoreRef.current?.();
        }
      },
      { threshold: UI.LOAD_MORE_THRESHOLD }
    );

    observer.observe(element);

    return () => {
      if (element) {
        observer.unobserve(element);
      }
      observer.disconnect();
    };
  }, [hasMore, isLoading, loadError, autoLoad, showingSearch]);

  const reportTop = useCallback((index: number, atStart: boolean) => positionRef.current?.show(index, atStart), []);
  const toStart = useCallback(() => windowRef.current?.scrollToEdge('start'), []);
  const toggle = useCallback((key: string) => setOpenKey(current => current === key ? null : key), []);

  const matchedWords = (item: FeedItem) => {
    if (!query.trim()) return undefined;
    const title = recordTitle(item, t);
    const excerpt = searchExcerpt(item, query);
    // A row can match by its project or type, and a folded prompt by a repeat: with nothing marked, an excerpt explains nothing.
    const shown = excerpt !== title && highlightMatches(excerpt, query).some(part => part.match);
    return { title: <Highlight text={title} query={query} />, excerpt: shown ? <Highlight text={excerpt} query={query} /> : undefined };
  };

  const renderRow = (item: FeedItem, index: number) => {
    const key = feedItemKey(item);
    return (
      <>
        {dayStarts.has(index) && (
          <div className={`mem-sectionline mem-record-day${index === 0 ? ' mem-record-day--first' : ''}`}>
            <h2 className="mem-section-title">{formatDayLabel(item.created_at_epoch)}</h2>
            {index === 0 && showLoadedCount && <span className="mem-legend">{loadedLegend}</span>}
          </div>
        )}
        <RecordRow item={item} open={openKey === key} onToggle={toggle} showProject={showProject} search={matchedWords(item)}
          repeats={item.itemType === 'prompt' ? repeats.get(key) : undefined}
          deletion={item.itemType === 'prompt' ? undefined : deletes.forRow(key, item.itemType, item.id)} canLink={supportsSearch} />
      </>
    );
  };

  return (
    <main className={`mem-scroll mem-feed${supportsSearch ? ' mem-feed--searchable' : ''}`} ref={feedRef} aria-label={t('Memory timeline')} style={{ overflowAnchor: 'none' }}>
      <ScrollToTop targetRef={feedRef} onTop={showingSearch ? undefined : toStart} />
      <div className="mem-page">
        {!showingSearch && <PositionBar ref={positionRef} rows={rows} before={before} memoryCount={shownMemories} onTop={toStart} />}
        {header}
        {searchResults ?? <>
        <WindowedFeed ref={windowRef} items={rows} itemKey={feedItemKey} scrollRef={feedRef} onTopIndexChange={reportTop} renderItem={renderRow}
          dayMarks={dayMarks} keepMounted={deletes.active} />
        {ending === 'first-load' && (
          <div className="mem-skeleton" aria-busy="true">
            <span className="visually-hidden" role="status">{FEED_ENDING_WORDS['first-load'](t)}</span>
            {/* Six placeholder rows fill the first screen at 1440x900 under the heading, tabs and toolbar (a row is about 84px). */}
            {[0, 1, 2, 3, 4, 5].map(index => (
              <div key={index} className="mem-skeleton-row" aria-hidden="true">
                <span className="mem-skeleton-line mem-skeleton-line--time" />
                <span className="mem-skeleton-mark" />
                <span className="mem-skeleton-body">
                  <span className="mem-skeleton-line" />
                  <span className="mem-skeleton-line mem-skeleton-line--short" />
                </span>
              </div>
            ))}
          </div>
        )}
        {ending === 'loading' && (
          <div className="mem-ending mem-ending--loading" role="status">
            <span className="spinner" aria-hidden="true" />
            {FEED_ENDING_WORDS.loading(t)}
          </div>
        )}
        {(ending === 'empty' || ending === 'no-match' || (ending === 'more' && shownRows === 0)) && (
          <div className="mem-panel mem-empty">
            <span className="mem-mark" aria-hidden="true"><StackIcon size={20} /></span>
            <h2 className="mem-empty-title">{FEED_ENDING_WORDS[ending === 'more' ? (matches ? 'no-match' : 'empty') : ending](t)}</h2>
            <p className="mem-meta">{emptyHint
              ? t('Observations appear here as you work.')
              : t('Observations appear here as you work. If a filter is selected, try another project or category.')}</p>
            {emptyHint?.detail && <p className="mem-meta mem-empty-detail">{emptyHint.detail}</p>}
            {((emptyHint && emptyHint.actions.length > 0) || ending === 'more') && (
              <div className="mem-footeracts">
                {emptyHint?.actions.map(action => <button key={action.label} type="button" className="mem-btn" onClick={action.onClick}>{action.label}</button>)}
                {ending === 'more' && <button type="button" className="mem-btn" onClick={onLoadMore}>{FEED_ENDING_WORDS.more(t)}</button>}
              </div>
            )}
          </div>
        )}
        {ending === 'failed' && loadError && (
          // G17: the plain words, the raw reason folded under Details in monospace, then Retry.
          <div className="mem-ending mem-ending--failed" role="alert">
            <WarningIcon size={18} />
            <div className="mem-ending-text">
              <p className="mem-ending-plain">{FEED_ENDING_WORDS.failed(t)}</p>
              <details className="mem-ending-details">
                <summary>{t('Details')}</summary>
                <pre>{translateViewerError(loadError, t)}</pre>
              </details>
            </div>
            {canRetry && <button type="button" className="mem-btn" onClick={onLoadMore}>{t('Retry')}</button>}
          </div>
        )}
        {ending === null && <div ref={loadMoreRef} className="mem-sentinel" aria-hidden="true" />}
        {ending === 'more' && shownRows > 0 && (
          <div className="mem-ending mem-ending--more">
            <button type="button" className="mem-btn" onClick={onLoadMore}>{FEED_ENDING_WORDS.more(t)}</button>
          </div>
        )}
        {ending === 'end' && (
          <div className="mem-ending mem-ending--end">
            {offsetCapReachedAt !== null
              ? interpolate(t('This list stops at the newest {count} items. Filter by project to see older ones.'), { count: formatCount(offsetCapReachedAt) })
              : interpolate(t('{ending} · {count} shown'), { ending: FEED_ENDING_WORDS.end(t), count: formatCount(shownMemories) })}
          </div>
        )}
        </>}
      </div>
    </main>
  );
}
