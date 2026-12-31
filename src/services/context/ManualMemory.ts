import { manualMemoryTitle } from '../../shared/text-truncation.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import type { LocalObservation } from './types.js';

type InjectionFields = Pick<LocalObservation, 'memory_session_id'> &
  Partial<Pick<LocalObservation, 'title' | 'subtitle' | 'narrative'>>;

/** Only automatic context gets a sanitized copy. Explicit searches retain the saved text. */
export function observationsForInjection<Row extends InjectionFields>(rows: Row[]): Row[] {
  return rows.map((row): Row | null => {
    if (!row.memory_session_id?.startsWith('manual-')) return row;
    const text = row.narrative ?? '';
    const narrative = stripMemoryTags(text);
    if (!narrative) return null;
    // A stored fallback title may end inside a private block. Strip the full
    // narrative before taking its excerpt. Explicit titles are independent.
    const title = row.title === manualMemoryTitle(text) ? '' : stripMemoryTags(row.title ?? '');
    return {
      ...row,
      title: title || manualMemoryTitle(narrative),
      narrative,
      subtitle: row.subtitle && stripMemoryTags(row.subtitle),
    };
  }).filter((row): row is Row => row !== null);
}
