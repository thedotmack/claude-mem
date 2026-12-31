import { useEffect, useRef, useState } from 'react';
import { MAX_LISTING_OFFSET } from '../../listing-offset-limit';
import { MEMORY_SEARCH_CALLER_TIMEOUT_MS } from '../../memory-search-contract';
import type { MeaningSearchCoverage } from '../../meaning-search-state';
import { feedItemKey } from '../utils/feed-display';
import { byNewest, fetchMemorySearchPage, inSearchOrder, isNewestFirst, MEMORY_SEARCH_PAGE_SIZE, settledRows, type MemorySearchOrder, type MemorySearchRow } from '../utils/memory-search';

const SEARCH_DELAY_MS = 300;
const SEARCH_TIMEOUT_MS = MEMORY_SEARCH_CALLER_TIMEOUT_MS;

export function useMemorySearchCapability(): boolean {
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/health', { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok || response.status === 503 ? response.json() : null)
      .then(info => {
        if (!controller.signal.aborted) setSupported(info?.capabilities?.memorySearch === true);
      })
      .catch(() => { /* The stream can independently advertise support. */ });
    return () => controller.abort();
  }, []);
  return supported;
}

// Only useMemorySearch writes this phase. loading → ready | error.
// Paging, an explicit retry or a saved-memory change starts at loading.
type SearchPhase = 'loading' | 'ready' | 'error';

interface SearchPage {
  url: string;
  rows: MemorySearchRow[];
  nextOffset: number | null;
  phase: SearchPhase;
  meaningSearch?: MeaningSearchCoverage;
  offsetCapReached?: boolean;
  /** A date-ordered search shows its rows down to this time; older ones wait for the next page (settledRows). */
  settledTo?: number | null;
}

const pendingPage = (url: string): SearchPage => ({ url, rows: [], nextOffset: 0, phase: 'loading' });

interface SearchRequest {
  controller: AbortController;
  url: string;
  busy: boolean;
  keywordOnly: boolean;
  loadedLimit: number;
  requestedLimit: number;
  refreshPending: boolean;
  timer?: number;
}

export function useMemorySearch(searchUrl: string | null) {
  const [order, setOrder] = useState<MemorySearchOrder>('best');
  const url = searchUrl && inSearchOrder(searchUrl, order);
  const [page, setPage] = useState<SearchPage | null>(null);
  const [refresh, setRefresh] = useState(0);
  const owner = useRef<SearchRequest | null>(null);
  const deletedWindow = useRef<Pick<SearchRequest, 'url' | 'loadedLimit' | 'keywordOnly'> | null>(null);

  function scheduleRefresh(request: SearchRequest) {
    if (request.controller.signal.aborted || request.timer !== undefined) return;
    if (request.busy) {
      // A newer memory change needs one fresh read after the current one settles.
      request.refreshPending = true;
      return;
    }
    request.timer = window.setTimeout(() => {
      request.timer = undefined;
      void requestPage(request, 0, request.loadedLimit);
    }, SEARCH_DELAY_MS);
  }

  async function requestPage(request: SearchRequest, offset: number, limit: number) {
    if (request.busy || request.controller.signal.aborted) return;
    request.busy = true;
    request.requestedLimit = limit;
    setPage(current => current?.url !== request.url
      ? pendingPage(request.url) : { ...current, phase: 'loading', nextOffset: offset });
    const call = new AbortController();
    const stop = () => call.abort();
    request.controller.signal.addEventListener('abort', stop);
    const timeout = window.setTimeout(stop, SEARCH_TIMEOUT_MS);
    try {
      const fetchPage = (offset: number) => fetchMemorySearchPage(
        request.keywordOnly ? `${request.url}&viewer_keyword_only=true` : request.url, offset, limit, call.signal,
      );
      let result = await fetchPage(offset);
      if (result.meaningSearch === 'unavailable' && !request.keywordOnly && !request.controller.signal.aborted) {
        // Keyword-only offsets do not correspond to a previous hybrid page.
        request.keywordOnly = true;
        if (offset > 0) {
          limit += offset;
          request.requestedLimit = limit;
          offset = 0;
          setPage(current => current?.url === request.url ? { ...current, nextOffset: 0 } : current);
          result = await fetchPage(offset);
        }
      }
      if (!request.controller.signal.aborted) {
        request.loadedLimit = offset + limit;
        setPage(current => {
          if (current?.url !== request.url) return current;
          const rows = offset === 0 ? [] : current.rows;
          const seen = new Set(rows.map(feedItemKey));
          const additions = result.rows.filter(row => {
            const key = feedItemKey(row);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          const loaded = [...rows, ...additions];
          return { ...result, url: request.url, rows: isNewestFirst(request.url) ? loaded.sort(byNewest) : loaded, phase: 'ready' };
        });
      }
    } catch {
      if (!request.controller.signal.aborted) {
        setPage(current => current?.url === request.url ? { ...current, phase: 'error' } : current);
      }
    } finally {
      window.clearTimeout(timeout);
      request.controller.signal.removeEventListener('abort', stop);
      request.busy = false;
      if (request.refreshPending) {
        request.refreshPending = false;
        scheduleRefresh(request);
      }
    }
  }

  useEffect(() => {
    setPage(current => current?.url === url ? current : null);
    const previous = deletedWindow.current?.url === url ? deletedWindow.current : null;
    const limit = previous?.loadedLimit ?? MEMORY_SEARCH_PAGE_SIZE;
    deletedWindow.current = null;
    if (!url) return;
    const request: SearchRequest = {
      url, controller: new AbortController(), busy: false, keywordOnly: previous?.keywordOnly ?? false,
      loadedLimit: limit, requestedLimit: limit, refreshPending: false,
    };
    owner.current = request;
    scheduleRefresh(request);
    return () => {
      window.clearTimeout(request.timer);
      request.controller.abort();
      owner.current = null;
    };
  }, [url, refresh]);

  const current = !url ? null : page?.url === url ? page : pendingPage(url);
  return {
    page: current && { ...current, rows: settledRows(current.rows, current.settledTo ?? null) },
    order,
    setOrder,
    invalidate: () => {
      if (owner.current) scheduleRefresh(owner.current);
    },
    afterDelete: (keep: (row: MemorySearchRow) => boolean) => {
      const request = owner.current;
      if (!request) return;
      // A deletion shifts the worker's offsets and can race an older page response.
      request.controller.abort();
      deletedWindow.current = { url: request.url, loadedLimit: request.loadedLimit, keywordOnly: request.keywordOnly };
      setPage(previous => previous ? { ...previous, rows: previous.rows.filter(keep), nextOffset: 0, phase: 'loading' } : previous);
      setRefresh(version => version + 1);
    },
    loadMore: () => {
      const request = owner.current;
      if (!request || request.url !== current?.url || current.phase === 'loading' || current.nextOffset === null) return;
      const retry = current.phase === 'error';
      const limit = retry ? request.requestedLimit : Math.min(MEMORY_SEARCH_PAGE_SIZE, MAX_LISTING_OFFSET - current.nextOffset);
      const refreshWindow = request.timer !== undefined || (retry && request.keywordOnly);
      if (retry) request.keywordOnly = false;
      if (refreshWindow) {
        window.clearTimeout(request.timer);
        request.timer = undefined;
        // A save can shift offsets, as can switching back from keyword to meaning search.
        void requestPage(request, 0, current.nextOffset + limit);
      } else {
        void requestPage(request, current.nextOffset, limit);
      }
    },
  };
}
