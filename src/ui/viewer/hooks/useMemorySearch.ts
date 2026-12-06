import { useEffect, useRef, useState } from 'react';
import { CHROMA_SEARCH_BUDGET_MS } from '../../memory-search-contract';
import type { MeaningSearchState } from '../../meaning-search-state';
import { feedItemKey } from '../utils/feed-display';
import { fetchMemorySearchPage, type MemorySearchRow } from '../utils/memory-search';

const SEARCH_DELAY_MS = 300;
const SEARCH_TIMEOUT_MS = CHROMA_SEARCH_BUDGET_MS + 10_000;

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
  meaningSearch?: MeaningSearchState;
}

const pendingPage = (url: string): SearchPage => ({ url, rows: [], nextOffset: 0, phase: 'loading' });

interface SearchRequest {
  controller: AbortController;
  url: string;
  busy: boolean;
  keywordOnly: boolean;
  loadedOffset: number;
  refreshPending: boolean;
  timer?: number;
}

export function useMemorySearch(url: string | null) {
  const [page, setPage] = useState<SearchPage | null>(null);
  const [refresh, setRefresh] = useState(0);
  const owner = useRef<SearchRequest | null>(null);

  function scheduleFirstPage(request: SearchRequest) {
    // Keep the loaded pages and their offsets together once the reader has paged.
    if (request.controller.signal.aborted || request.timer !== undefined || request.loadedOffset > 0) return;
    if (request.busy) {
      // A newer memory change needs one fresh read after the current one settles.
      request.refreshPending = true;
      return;
    }
    request.timer = window.setTimeout(() => {
      request.timer = undefined;
      void requestPage(request, 0);
    }, SEARCH_DELAY_MS);
  }

  async function requestPage(request: SearchRequest, offset: number) {
    if (request.busy || request.controller.signal.aborted) return;
    request.busy = true;
    if (offset === 0) request.keywordOnly = false;
    setPage(current => current?.url !== request.url
      ? pendingPage(request.url) : { ...current, phase: 'loading', nextOffset: offset });
    const call = new AbortController();
    const stop = () => call.abort();
    request.controller.signal.addEventListener('abort', stop);
    const timeout = window.setTimeout(stop, SEARCH_TIMEOUT_MS);
    try {
      const fetchPage = (offset: number) => fetchMemorySearchPage(
        request.keywordOnly ? `${request.url}&viewer_keyword_only=true` : request.url, offset, call.signal,
      );
      let result = await fetchPage(offset);
      if (result.meaningSearch === 'unavailable' && !request.keywordOnly && !request.controller.signal.aborted) {
        // Keyword-only offsets do not correspond to a previous hybrid page.
        request.keywordOnly = true;
        if (offset > 0) {
          offset = 0;
          setPage(current => current?.url === request.url ? { ...current, nextOffset: 0 } : current);
          result = await fetchPage(offset);
        }
      }
      if (!request.controller.signal.aborted) {
        request.loadedOffset = offset;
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
          return { ...result, url: request.url, rows: [...rows, ...additions], phase: 'ready' };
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
        scheduleFirstPage(request);
      }
    }
  }

  useEffect(() => {
    setPage(current => current?.url === url ? current : null);
    if (!url) return;
    const request: SearchRequest = {
      url, controller: new AbortController(), busy: false, keywordOnly: false, loadedOffset: 0, refreshPending: false,
    };
    owner.current = request;
    scheduleFirstPage(request);
    return () => {
      window.clearTimeout(request.timer);
      request.controller.abort();
      owner.current = null;
    };
  }, [url, refresh]);

  const current = !url ? null : page?.url === url ? page : pendingPage(url);
  return {
    page: current,
    invalidate: () => {
      if (owner.current) scheduleFirstPage(owner.current);
    },
    afterDelete: (keep: (row: MemorySearchRow) => boolean) => {
      const request = owner.current;
      if (!request) return;
      // A deletion shifts the worker's offsets and can race an older page response.
      request.controller.abort();
      setPage(previous => previous ? { ...previous, rows: previous.rows.filter(keep), nextOffset: 0, phase: 'loading' } : previous);
      setRefresh(version => version + 1);
    },
    loadMore: () => {
      const request = owner.current;
      if (!request || request.url !== current?.url || current.phase === 'loading' || current.nextOffset === null) return;
      if (request.timer !== undefined) {
        window.clearTimeout(request.timer);
        request.timer = undefined;
        request.refreshPending = current.nextOffset > 0;
      }
      void requestPage(request, current.nextOffset);
    },
  };
}
