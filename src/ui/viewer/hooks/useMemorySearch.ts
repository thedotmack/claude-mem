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
      .then(response => response.ok ? response.json() : null)
      .then(info => {
        if (!controller.signal.aborted) setSupported(info?.capabilities?.memorySearch === true);
      })
      .catch(() => { /* Older or unavailable hosts use the loaded rows. */ });
    return () => controller.abort();
  }, []);
  return supported;
}

// Only useMemorySearch writes this phase. A new request starts at loading.
// loading → ready | error. From ready (load more) or error (retry), return to loading.
type SearchPhase = 'loading' | 'ready' | 'error';

interface SearchPage {
  url: string;
  rows: MemorySearchRow[];
  nextOffset: number | null;
  phase: SearchPhase;
  meaningSearch?: MeaningSearchState;
}

const pendingPage = (url: string): SearchPage => ({ url, rows: [], nextOffset: 0, phase: 'loading' });

export function useMemorySearch(url: string | null) {
  const [page, setPage] = useState<SearchPage | null>(null);
  const [refresh, setRefresh] = useState(0);
  const owner = useRef<{ controller: AbortController; url: string; busy: boolean; keywordOnly: boolean } | null>(null);

  async function requestPage(request: NonNullable<typeof owner.current>, offset: number) {
    if (request.busy || request.controller.signal.aborted) return;
    request.busy = true;
    setPage(current => current?.url !== request.url
      ? pendingPage(request.url) : { ...current, phase: 'loading' });
    try {
      const signal = AbortSignal.any([request.controller.signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]);
      const fetchPage = (offset: number) => fetchMemorySearchPage(
        request.keywordOnly ? `${request.url}&viewer_keyword_only=true` : request.url, offset, signal,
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
      request.busy = false;
    }
  }

  useEffect(() => {
    setPage(current => current?.url === url ? current : null);
    if (!url) return;
    const request = { url, controller: new AbortController(), busy: false, keywordOnly: false };
    owner.current = request;
    const timer = window.setTimeout(() => void requestPage(request, 0), SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      request.controller.abort();
      owner.current = null;
    };
  }, [url, refresh]);

  const current = !url ? null : page?.url === url ? page : pendingPage(url);
  return {
    page: current,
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
      void requestPage(request, current.nextOffset);
    },
  };
}
