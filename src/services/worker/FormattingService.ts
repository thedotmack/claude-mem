
import type { ObservationSearchResult, SessionSummarySearchResult, UserPromptSearchResult } from '../sqlite/types.js';
import { ModeManager } from '../domain/ModeManager.js';
import { logger } from '../../utils/logger.js';
import { formatTime } from '../../shared/timeline-formatting.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';

const CHARS_PER_TOKEN_ESTIMATE = 4;

export const singleLineTitle = (value: string): string => value.replace(/[\r\n\u2028\u2029]+/g, ' ');

/** Text for one Markdown table cell: on one line, with `|` escaped so it does not start another column. */
export const tableCellText = (value: string): string => singleLineTitle(value).replace(/\|/g, '\\|');

/**
 * Branch-scoped memory: ` [branch name]` after a row's title when the memory
 * was learned on a branch, '' otherwise. Kept on one line and safe inside a
 * Markdown table cell.
 */
export const branchTag = (branch: unknown): string => {
  if (typeof branch !== 'string' || !branch.trim()) return '';
  const clean = retainTextHeadTail(tableCellText(branch.trim()), 100, 0).head;
  return ` [branch ${clean}]`;
};

export class FormattingService {
  formatSearchTips(): string {
    return `\n---
💡 Search Strategy:
1. Search with index to see titles, dates, IDs
2. Use timeline to get context around interesting results
3. Batch fetch full details: get_observations(ids=[...])

Tips:
• Filter by type: obs_type="bugfix,feature"
• Filter by date: dateStart="2025-01-01"
• Sort: orderBy="date_desc" or "date_asc"`;
  }

  private estimateReadTokens(obs: ObservationSearchResult): number {
    const size = (obs.title?.length || 0) +
                 (obs.subtitle?.length || 0) +
                 (obs.narrative?.length || 0) +
                 (obs.facts?.length || 0);
    return Math.ceil(size / CHARS_PER_TOKEN_ESTIMATE);
  }

  formatObservationIndex(obs: ObservationSearchResult, _index: number, clock = formatTime): string {
    const id = `#${obs.id}`;
    const time = clock(epochMs(obs.created_at_epoch));
    const icon = ModeManager.getInstance().getTypeIcon(obs.type);
    const title = tableCellText(obs.title || 'Untitled');
    const readTokens = this.estimateReadTokens(obs);
    const workEmoji = ModeManager.getInstance().getWorkEmoji(obs.type);
    const workTokens = obs.discovery_tokens || 0;
    const workDisplay = workTokens > 0 ? `${workEmoji} ${workTokens}` : '-';

    return `| ${id} | ${time} | ${icon} | ${title}${branchTag(obs.branch)} | ~${readTokens} | ${workDisplay} |`;
  }

  formatSessionIndex(session: SessionSummarySearchResult, _index: number, clock = formatTime): string {
    const id = `#S${session.id}`;
    const time = clock(epochMs(session.created_at_epoch));
    const icon = '🎯';
    const title = tableCellText(session.request || `Session ${session.memory_session_id?.substring(0, 8) || 'unknown'}`);

    return `| ${id} | ${time} | ${icon} | ${title}${branchTag(session.branch)} | - | - |`;
  }

  formatUserPromptIndex(prompt: UserPromptSearchResult, _index: number): string {
    const id = `#P${prompt.id}`;
    const time = formatTime(epochMs(prompt.created_at_epoch));
    const icon = '💬';
    const text = singleLineTitle(prompt.prompt_text);
    const title = tableCellText(text.length > 60
      ? retainTextHeadTail(text, 57, 0).head + '...'
      : text);

    return `| ${id} | ${time} | ${icon} | ${title} | - | - |`;
  }

  formatTableHeader(): string {
    return `| ID | Time | T | Title | Read | Work |
|-----|------|---|-------|------|------|`;
  }

  formatSearchTableHeader(): string {
    return `| ID | Time | T | Title | Read |
|----|------|---|-------|------|`;
  }

  formatObservationSearchRow(obs: ObservationSearchResult, lastTime: string, clock = formatTime): { row: string; time: string } {
    const id = `#${obs.id}`;
    const time = clock(epochMs(obs.created_at_epoch));
    const icon = ModeManager.getInstance().getTypeIcon(obs.type);
    const title = tableCellText(obs.title || 'Untitled');
    const readTokens = this.estimateReadTokens(obs);

    const timeDisplay = time === lastTime ? '″' : time;

    return {
      row: `| ${id} | ${timeDisplay} | ${icon} | ${title}${branchTag(obs.branch)} | ~${readTokens} |`,
      time
    };
  }

  formatSessionSearchRow(session: SessionSummarySearchResult, lastTime: string, clock = formatTime): { row: string; time: string } {
    const id = `#S${session.id}`;
    const time = clock(epochMs(session.created_at_epoch));
    const icon = '🎯';
    const title = tableCellText(session.request || `Session ${session.memory_session_id?.substring(0, 8) || 'unknown'}`);

    const timeDisplay = time === lastTime ? '″' : time;

    return {
      row: `| ${id} | ${timeDisplay} | ${icon} | ${title}${branchTag(session.branch)} | - |`,
      time
    };
  }

  formatUserPromptSearchRow(prompt: UserPromptSearchResult, lastTime: string, clock = formatTime): { row: string; time: string } {
    const id = `#P${prompt.id}`;
    const time = clock(epochMs(prompt.created_at_epoch));
    const icon = '💬';
    const text = singleLineTitle(prompt.prompt_text);
    const title = tableCellText(text.length > 60
      ? retainTextHeadTail(text, 57, 0).head + '...'
      : text);

    const timeDisplay = time === lastTime ? '″' : time;

    return {
      row: `| ${id} | ${timeDisplay} | ${icon} | ${title} | - |`,
      time
    };
  }
}
