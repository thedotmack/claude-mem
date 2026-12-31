import { useEffect } from 'react';

const APP_NAME = 'claude-mem';

/**
 * Names the page in the browser's tab, its history and a new bookmark: "<page> · claude-mem", as the page's own HTML
 * and My Work do. A page that names itself (one session) passes its name; App passes null for it.
 */
export function usePageTitle(page: string | null): void {
  useEffect(() => {
    // A session's name can be a whole prompt, with line breaks.
    if (page !== null) document.title = `${page.replace(/\s+/gu, ' ').trim()} · ${APP_NAME}`;
  }, [page]);
}
