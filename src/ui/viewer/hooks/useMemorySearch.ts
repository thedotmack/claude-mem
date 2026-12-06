import { useEffect, useRef, useState } from 'react';
import type { MeaningSearchProgress } from '../../meaning-search-state';
import { feedItemKey } from '../utils/feed-display';
import { fetchMemorySearchPage, type MemorySearchRow } from '../utils/memory-search';

const SEARCH_DELAY_MS = 300;
const SEARCH_TIMEOUT_MS = 15_000;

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
  meaningSearch?: MeaningSearchProgress;
}

const pendingPage = (url: string): SearchPage => ({ url, rows: [], nextOffset: 0, phase: 'loading' });

export function useMemorySearch(url: string | null) {
  const [page, setPage] = useState<SearchPage | null>(null);
  const owner = useRef<{ controller: AbortController; url: string; busy: boolean } | null>(null);

  async function requestPage(request: NonNullable<typeof owner.current>, offset: number) {
    if (request.busy || request.controller.signal.aborted) return;
    request.busy = true;
    setPage(current => offset === 0 || current?.url !== request.url
      ? pendingPage(request.url) : { ...current, phase: 'loading' });
    try {
      const signal = AbortSignal.any([request.controller.signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]);
      const result = await fetchMemorySearchPage(request.url, offset, signal);
      if (!request.controller.signal.aborted) {
        setPage(current => {
          if (current?.url !== request.url) return current;
          const seen = new Set(current.rows.map(feedItemKey));
          const additions = result.rows.filter(row => {
            const key = feedItemKey(row);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          });
          return { ...result, url: request.url, rows: [...current.rows, ...additions], phase: 'ready' };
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
    setPage(null);
    if (!url) return;
    const request = { url, controller: new AbortController(), busy: false };
    owner.current = request;
    const timer = window.setTimeout(() => void requestPage(request, 0), SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      request.controller.abort();
      owner.current = null;
    };
  }, [url]);

  const current = !url ? null : page?.url === url ? page : pendingPage(url);
  return {
    page: current,
    loadMore: () => {
      const request = owner.current;
      if (!request || request.url !== current?.url || current.phase === 'loading' || current.nextOffset === null) return;
      void requestPage(request, current.nextOffset);
    },
  };
}
