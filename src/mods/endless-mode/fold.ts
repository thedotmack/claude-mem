/**
 * What Endless Mode makes of a conversation: finished tool work leaves it, and
 * claude-mem's timeline rows for that work stand where it was.
 *
 * The rules are the Wire Gateway's (src/services/wire-gateway/endless/):
 * - The latest tool call with an observation is the boundary. Every call at or
 *   before it is covered and folds, the ones the observer skipped included
 *   (they fold with no row). Nothing else folds a call: not its age or size.
 * - Only tool calls and their results leave. What the person said and what
 *   Claude said stays word for word.
 *
 * Where it differs: the rows go into an assistant message at the place of the
 * work. Claude Code joins neighboring messages of one role, so a user message
 * there would become part of the prompt before it and change the bytes the
 * provider has cached (measured 2026-11-17: 2,766 tokens read again, against
 * 142 with the assistant message).
 */
import type { ApiMessage, SessionMessage } from './mod-api.js';

export const TIMELINE_OPEN_TAG = '<claude-mem-timeline>';
export const TIMELINE_CLOSE_TAG = '</claude-mem-timeline>';

/** An observation of a tool call: its id and its timeline row, as the worker renders it. */
export interface ObservationRow {
  observationId: number;
  row: string;
}

export type RowsByToolUseId = ReadonlyMap<string, readonly ObservationRow[]>;

export interface Fold {
  /** The conversation after the fold. */
  messages: SessionMessage[];
  /** How many tool calls left it. */
  foldedCalls: number;
  /** How many timeline rows stand for them. */
  rows: number;
  /** No tool call is left: every one was covered. */
  isComplete: boolean;
}

export function toolUseIdsOf(messages: readonly SessionMessage[]): string[] {
  return messages.flatMap(message => message.toolUses.map(call => call.tool_use_id));
}

const isBlank = (text: string): boolean => text.trim() === '';

/** The conversation with its covered tool work folded, or null when no call is covered. */
export function foldConversation(messages: readonly SessionMessage[], rowsByToolUseId: RowsByToolUseId): Fold | null {
  const toolUseIds = toolUseIdsOf(messages);
  let boundary = toolUseIds.length - 1;
  while (boundary >= 0 && !rowsByToolUseId.get(toolUseIds[boundary])?.length) boundary -= 1;
  if (boundary < 0) return null;
  const covered = new Set(toolUseIds.slice(0, boundary + 1));

  const folded: SessionMessage[] = [];
  const observationsShown = new Set<number>();
  /** Rows of the work left out since the last message kept: they go in front of the next one. */
  let waitingRows: string[] = [];
  let hasFolded = false;

  const placeWaitingRows = (): void => {
    if (waitingRows.length === 0) return;
    folded.push({
      role: 'assistant',
      text: [TIMELINE_OPEN_TAG, ...waitingRows, TIMELINE_CLOSE_TAG].join('\n'),
      toolUses: [],
    });
    waitingRows = [];
  };

  for (const message of messages) {
    if (message.role === 'user') {
      const results = message.toolResults ?? [];
      const keptResults = results.filter(result => !covered.has(result.tool_use_id));
      if (keptResults.length === results.length) {
        placeWaitingRows();
        folded.push(message);
      } else if (!isBlank(message.text) || keptResults.length > 0) {
        placeWaitingRows();
        folded.push({ role: 'user', text: message.text, toolUses: [], ...(keptResults.length > 0 ? { toolResults: keptResults } : {}) });
      }
      continue;
    }

    const coveredCalls = message.toolUses.filter(call => covered.has(call.tool_use_id));
    if (coveredCalls.length === 0 && !hasFolded) {
      folded.push(message);
      continue;
    }
    // From the first fold on, Claude's messages are built again from their
    // words and calls: a thinking block is signed over everything before it,
    // so one that stands after a change would be refused.
    hasFolded = true;
    if (!isBlank(message.text)) {
      placeWaitingRows();
      folded.push({ role: 'assistant', text: message.text, toolUses: [] });
    }
    for (const call of coveredCalls) {
      for (const observation of rowsByToolUseId.get(call.tool_use_id) ?? []) {
        if (observationsShown.has(observation.observationId)) continue;
        observationsShown.add(observation.observationId);
        waitingRows.push(observation.row);
      }
    }
    // Calls that stay come last: their results have to be the very next message.
    const keptCalls = message.toolUses.filter(call => !covered.has(call.tool_use_id));
    if (keptCalls.length > 0) {
      placeWaitingRows();
      folded.push({ role: 'assistant', text: '', toolUses: keptCalls });
    }
  }
  placeWaitingRows();

  return { messages: folded, foldedCalls: covered.size, rows: observationsShown.size, isComplete: covered.size === toolUseIds.length };
}

/**
 * Text Claude Code puts beside the conversation that a fold may not lose: what
 * SessionStart hooks gave Claude (claude-mem's timeline is one), and what the
 * person typed while Claude worked.
 */
const TEXT_A_FOLD_KEEPS = /SessionStart hook additional context|user sent (?:a new|the following) message/i;

function textsToKeep(messages: readonly ApiMessage[]): string[] {
  return messages.flatMap(message => {
    if (message.role !== 'user') return [];
    if (typeof message.content === 'string') return [message.content];
    return message.content.flatMap(block => (block.type === 'text' && typeof block.text === 'string' ? [block.text] : []));
  }).filter(text => TEXT_A_FOLD_KEEPS.test(text));
}

/** The texts a fold may not lose that were there `before` it and are not there `after` it. */
export function textsLost(before: readonly ApiMessage[], after: readonly ApiMessage[]): string[] {
  const left = textsToKeep(after);
  return textsToKeep(before).filter(text => {
    const index = left.findIndex(candidate => candidate.includes(text));
    if (index === -1) return true;
    left.splice(index, 1);
    return false;
  });
}
