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

/** What the mod's own `/compact` says after its name: how it is told from the person's, and what they read in the transcript. */
export const FOLD_COMMAND_ARGS = 'claude-mem Endless Mode: fold finished tool work';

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
  /** Every call that may fold did. */
  isComplete: boolean;
}

export function toolUseIdsOf(messages: readonly SessionMessage[]): string[] {
  return messages.flatMap(message => message.toolUses.map(call => call.tool_use_id));
}

/** The calls Claude Code still sends to the model: `$.session.messages()` lists the folded ones too. */
export function toolUseIdsSent(messages: readonly ApiMessage[]): string[] {
  return messages.flatMap(message => (typeof message.content === 'string' ? [] : message.content))
    .flatMap(block => (block.type === 'tool_use' && typeof block.id === 'string' ? [block.id] : []));
}

const isBlank = (text: string): boolean => text.trim() === '';

/**
 * The conversation with its covered tool work folded, or null when no call is
 * covered. A call outside `foldable` stays whole, wherever it stands.
 */
export function foldConversation(
  messages: readonly SessionMessage[],
  rowsByToolUseId: RowsByToolUseId,
  foldable: ReadonlySet<string>,
): Fold | null {
  const toolUseIds = toolUseIdsOf(messages).filter(toolUseId => foldable.has(toolUseId));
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

type ApiBlock = Exclude<ApiMessage['content'], string>[number];

const blocksOf = (content: unknown): readonly ApiBlock[] =>
  (typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []);

const textsOf = (blocks: readonly ApiBlock[]): string[] =>
  blocks.flatMap(block => (block.type === 'text' && typeof block.text === 'string' && !isBlank(block.text) ? [block.text] : []));

const isMedia = (block: ApiBlock): boolean => block.type === 'image' || block.type === 'document';

/** What each tool call printed, by call id. */
function resultTextsOf(messages: readonly SessionMessage[]): Map<string, string> {
  return new Map(messages.flatMap(message => message.toolResults ?? [])
    .flatMap(result => (typeof result.text === 'string' ? [[result.tool_use_id, result.text] as const] : [])));
}

/** Reminders at the end of a tool result. */
const TRAILING_REMINDERS = /(?:\s*<system-reminder>(?:(?!<system-reminder>)[\s\S])*<\/system-reminder>)+\s*$/;

/**
 * What Claude Code wrote into a tool result behind what the tool printed: words
 * typed while Claude worked, and context from hooks. It would leave with the result.
 */
function textsAddedToResult(block: ApiBlock, resultTexts: ReadonlyMap<string, string>): string[] {
  const printed = resultTexts.get(String(block.tool_use_id)) ?? '';
  return textsOf(blocksOf(block.content)).flatMap(text => {
    if (!isBlank(printed) && printed.includes(text)) return [];
    const added = !isBlank(printed) && text.startsWith(printed) ? text.slice(printed.length) : TRAILING_REMINDERS.exec(text)?.[0] ?? '';
    return isBlank(added) ? [] : [added.trim()];
  });
}

/** The texts in user messages that no tool printed: the person's words, and what Claude Code and hooks put beside them. */
function userTextsOf(messages: readonly ApiMessage[], resultTexts: ReadonlyMap<string, string>): string[] {
  return messages.filter(message => message.role === 'user').flatMap(message => blocksOf(message.content))
    .flatMap(block => (block.type === 'tool_result' ? textsAddedToResult(block, resultTexts) : textsOf([block])));
}

/**
 * The user-side texts that were in the conversation `before` a fold and are
 * nowhere in it `after`. The mod sees the conversation as Claude Code lists it
 * for a compaction (`listed`), and Claude Code may leave out what it keeps
 * beside that list: context from hooks, or words typed while Claude worked.
 */
export function textsLost(before: readonly ApiMessage[], after: readonly ApiMessage[], listed: readonly SessionMessage[]): string[] {
  const resultTexts = resultTextsOf(listed);
  const left = userTextsOf(after, resultTexts).join('\n');
  return [...new Set(userTextsOf(before, resultTexts))].filter(text => !left.includes(text));
}

/**
 * Whether a picture or file stands beside what a tool printed: one the person
 * sent while Claude worked. A mod can put back text and nothing else, so a
 * conversation that holds one is not folded. In a result with an addition of
 * Claude Code's, a picture may be either's, and counts as the person's.
 */
export function holdsMediaBesideToolResults(messages: readonly ApiMessage[], listed: readonly SessionMessage[]): boolean {
  const resultTexts = resultTextsOf(listed);
  return messages.some(message => {
    const blocks = blocksOf(message.content);
    const results = blocks.filter(block => block.type === 'tool_result');
    return message.role === 'user' && results.length > 0
      && (blocks.some(isMedia) || results.some(result => blocksOf(result.content).some(isMedia) && textsAddedToResult(result, resultTexts).length > 0));
  });
}
