import { ChromaUnavailableError } from '../worker/search/errors.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { CHROMA_SEARCH_BUDGET_BOUNDS, CHROMA_SEARCH_BUDGET_MS } from '../../ui/memory-search-contract.js';

export { CHROMA_SEARCH_BUDGET_MS };

/** Clamp an integer setting into the bounds; anything else is the default. */
export function resolveChromaSearchBudgetMs(raw: string | undefined): number {
  const configured = Number.parseInt(raw ?? '', 10);
  if (!Number.isInteger(configured)) return CHROMA_SEARCH_BUDGET_MS;
  return Math.min(CHROMA_SEARCH_BUDGET_BOUNDS.max, Math.max(CHROMA_SEARCH_BUDGET_BOUNDS.min, configured));
}

export function getChromaSearchBudgetMs(): number {
  return resolveChromaSearchBudgetMs(
    SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_CHROMA_SEARCH_BUDGET_MS,
  );
}

/**
 * Wait for `read` until the search's deadline, then stop waiting.
 *
 * The read itself is not cancelled: chroma-mcp keeps the SDK's longer request
 * deadline, past which ChromaMcpManager treats it as hung and restarts it.
 * Cancelling or restarting at the search budget instead would tear down a
 * slow-but-healthy chroma-mcp on every slow search, and a large collection that
 * needs longer than the budget to load would never warm up.
 */
export async function withinSearchBudget<T>(read: () => Promise<T>, deadlineMs: number | undefined): Promise<T> {
  if (deadlineMs === undefined) return read();
  const remainingMs = deadlineMs - Date.now();
  if (remainingMs <= 0) {
    throw new ChromaUnavailableError('chroma-mcp search budget spent before another query; using the keyword fallback');
  }
  const pending = read();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new ChromaUnavailableError(
      'chroma-mcp did not answer before the search deadline; using the keyword fallback',
    )), remainingMs);
  });
  try {
    return await Promise.race([pending, budget]);
  } finally {
    clearTimeout(timer);
    // The abandoned read settles later; its failure is ChromaMcpManager's to
    // log and must not surface as an unhandled rejection.
    pending.catch(() => {});
  }
}
