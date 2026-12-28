// SPDX-License-Identifier: Apache-2.0
/**
 * The question on every prompt: does anything in top of mind apply to it?
 * One model call over the short ranked list, with the user's own model
 * setting, answered as JSON. Nothing in top of mind, or an empty prompt, asks
 * nothing. A late or failed answer shows nothing: the prompt is never held.
 *
 * The system text, the question's layout, the fit threshold and the output
 * lines are the shared contract with cmem.ai, word for word.
 */
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import {
  TOP_OF_MIND_MISS_JOB_MAX_CHARS, topOfMindLine, topOfMindNodeLink, topOfMindNodeTitle, type RankedTopOfMindItem, type TopOfMindKind,
  type TopOfMindSetBy,
} from './top-of-mind.js';

/** What a how line says of a node layer 3 learned from past work, until the owner or an agent marks it again. */
export const TOP_OF_MIND_LEARNED_LABEL = '(learned from past work, not confirmed)';

export const TOP_OF_MIND_SYSTEM_PROMPT = "You check a short list of the user's standing rules and tools against their new prompt. Reply with JSON only, in this shape: {\"matches\":[{\"id\":\"<item id>\",\"fit\":<0-100>}]}. Include an item only if it clearly applies to this prompt. For a rule, fit is how sure you are it applies. For a tool, fit is how sure you are it is the right tool for this job. If nothing applies, reply {\"matches\":[]}. Items marked [how] are jobs and steps of the user's how-to graph: for one, fit is how sure you are the prompt asks for that job. When the prompt asks for a job and no [how] item covers it, also add \"miss\":\"<the job in a few words>\"; a question, a thank-you or chat is not a job.";

/** The prompt goes in up to this many characters. */
export const TOP_OF_MIND_PROMPT_MAX_CHARS = 4_000;
/** A match shows only at this fit or above. */
export const TOP_OF_MIND_MIN_FIT = 60;
/** At most this many lines are shown for one prompt. */
export const TOP_OF_MIND_MAX_SHOWN = 3;
export const TOP_OF_MIND_NOTHING_FITS = 'Nothing in top of mind fits this prompt.';
/** No answer is not "nothing fits": an agent that asked before briefing a helper has to know the difference. */
export const TOP_OF_MIND_NOT_CHECKED = 'Top of mind was not checked: it is off, or the model gave no usable answer in time. Call top_of_mind without a prompt to read the whole list.';

/**
 * CLAUDE_MEM_TOP_OF_MIND, read one way by the prompt hook and the worker. The
 * settings loader merges the shipped default ('true'), so an install that never
 * touched it is on; only 'true' is on, so an unreadable value asks nothing.
 */
export function isTopOfMindEnabled(value: unknown): boolean {
  return String(value ?? '').trim().toLowerCase() === 'true';
}

/** The answer's JSON Schema, for providers that take one. */
export const TOP_OF_MIND_ANSWER_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'string' }, fit: { type: 'number' } },
        required: ['id', 'fit'],
      },
    },
    // The job a [how] graph does not cover; a provider that enforces the schema would drop it otherwise.
    miss: { type: 'string' },
  },
  required: ['matches'],
};

export function topOfMindQuestion(prompt: string, items: readonly Pick<RankedTopOfMindItem, 'itemId' | 'kind' | 'text'>[]): string {
  return `Prompt:\n${retainTextHeadTail(prompt, TOP_OF_MIND_PROMPT_MAX_CHARS, 0).head}\n\nTop of mind:\n${items.map(item => `- ${item.itemId} [${item.kind}] ${item.text}`).join('\n')}`;
}

export interface TopOfMindMatch<T> {
  item: T;
  fit: number;
}

/**
 * The matches worth showing: known ids only, fit at least 60, highest fit
 * first, at most 3. Null when the answer is not the JSON asked for: that is
 * no answer, not "nothing fits".
 * A model may wrap the JSON in a code fence or a sentence, so the outermost
 * object in the text is read.
 */
export function parseTopOfMindAnswer<T extends { itemId: string }>(answer: string, items: readonly T[]): TopOfMindMatch<T>[] | null {
  const start = answer.indexOf('{');
  const end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(answer.slice(start, end + 1)); }
  catch { return null; }
  const matches = (parsed as { matches?: unknown })?.matches;
  if (!Array.isArray(matches)) return null;
  const byId = new Map(items.map(item => [item.itemId, item]));
  const best = new Map<string, number>();
  for (const match of matches) {
    const id = typeof match?.id === 'string' ? match.id.trim() : '';
    const raw = typeof match?.fit === 'number' ? match.fit : typeof match?.fit === 'string' ? Number(match.fit) : NaN;
    if (!byId.has(id) || !Number.isFinite(raw)) continue;
    const fit = Math.round(Math.min(100, Math.max(0, raw)));
    if (fit >= TOP_OF_MIND_MIN_FIT && fit > (best.get(id) ?? -1)) best.set(id, fit);
  }
  return [...best.entries()]
    .map(([id, fit]) => ({ item: byId.get(id)!, fit }))
    .sort((a, b) => b.fit - a.fit)
    .slice(0, TOP_OF_MIND_MAX_SHOWN);
}

/** How each kind is worded for the agent. */
const MATCH_LINE: Record<TopOfMindKind, (text: string, fit: number) => string> = {
  rule: text => `- Rule: ${text}`,
  tool: (text, fit) => `- Tool (${fit}% fit): ${text}`,
  how: (text, fit) => `- How to (${fit}% fit): ${text}`,
};

/** The lines the agent sees, or '' when nothing matched. `Steps:` follows only an item with steps. */
export function formatTopOfMindMatches(matches: readonly TopOfMindMatch<Pick<RankedTopOfMindItem, 'kind' | 'text' | 'skill'>>[]): string {
  if (matches.length === 0) return '';
  return ['Top of mind for this prompt:', ...matches.map(({ item, fit }) => {
    const head = MATCH_LINE[item.kind](topOfMindLine(item.text), fit);
    // One line per item, also for a row synced from another device: a line break here would read as another rule.
    return item.skill ? `${head} Steps: ${item.skill.replace(/\s+/g, ' ')}` : head;
  })].join('\n');
}

/** The whole note an agent is shown, header included, at most this many characters (about 750 tokens). */
export const TOP_OF_MIND_NOTE_MAX_CHARS = 3_000;
/** At most this many children per level of a how block. */
export const TOP_OF_MIND_NOTE_MAX_CHILDREN = 7;
/** One how block keeps to about this many characters before the whole-note cap. */
export const TOP_OF_MIND_NOTE_BLOCK_MAX_CHARS = 1_500;

type GraphItem = Pick<RankedTopOfMindItem, 'itemId' | 'kind' | 'text' | 'skill' | 'title' | 'node' | 'parent' | 'links'> & { setBy?: TopOfMindSetBy };

const learnedLabel = (item: { setBy?: TopOfMindSetBy }): string => item.setBy === 'layer3' ? ` ${TOP_OF_MIND_LEARNED_LABEL}` : '';

export interface TopOfMindCorpusMatch<T> {
  item: T;
  fit: number;
  /** A child of a matched how node to open one more step of. */
  next?: T;
}

/**
 * The corpus answer: matches (known ids, fit at least 60, highest first, at
 * most 3), each how match with an optional `next` that must be one of its
 * children, and the miss. A miss counts only when no how node matched: a fixed
 * check here, not the model's word. Null when the answer is not the JSON asked for.
 */
export function parseTopOfMindCorpusAnswer<T extends GraphItem>(
  answer: string,
  items: readonly T[],
): { matches: TopOfMindCorpusMatch<T>[]; miss: string } | null {
  const matches = parseTopOfMindAnswer(answer, items);
  if (matches === null) return null;
  let parsed: { matches?: Array<{ id?: unknown; next?: unknown }>; miss?: unknown } = {};
  try { parsed = JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)); }
  catch { return null; }
  const byNode = new Map(items.filter(item => item.kind === 'how' && item.node).map(item => [item.node!, item]));
  const nextById = new Map<string, string>();
  for (const match of parsed.matches ?? []) {
    if (typeof match?.id === 'string' && typeof match?.next === 'string') nextById.set(match.id.trim(), match.next.trim());
  }
  const withNext = matches.map(({ item, fit }) => {
    const nextKey = item.kind === 'how' ? nextById.get(item.itemId) : undefined;
    const next = nextKey ? byNode.get(nextKey) : undefined;
    return next && next.parent === item.node ? { item, fit, next } : { item, fit };
  });
  const rawMiss = typeof parsed.miss === 'string' ? topOfMindLine(parsed.miss).slice(0, TOP_OF_MIND_MISS_JOB_MAX_CHARS) : '';
  const miss = withNext.some(match => match.item.kind === 'how') ? '' : rawMiss;
  return { matches: withNext, miss };
}

interface NoteLine {
  text: string;
  /** 0: the match's own line; 1: a child; 2: a child of the `next` child. */
  depth: 0 | 1 | 2;
  match: number;
  itemId: string;
}

const childrenOf = <T extends GraphItem>(nodes: readonly T[], node: string): T[] =>
  nodes.filter(item => item.kind === 'how' && item.parent === node)
    .sort((a, b) => (a.node! < b.node! ? -1 : a.node! > b.node! ? 1 : 0))
    .slice(0, TOP_OF_MIND_NOTE_MAX_CHILDREN);

function childLine(child: GraphItem, indent: string): string {
  const title = topOfMindNodeTitle(child);
  const line = topOfMindLine(child.text);
  // A child with no words of its own that only points to another node.
  if (line === title && (child.links?.length ?? 0) > 0) return `${indent}- ${title} → Open: ${topOfMindNodeLink(child.links![0])}`;
  return `${indent}- ${title}${line === title ? '' : `: ${line}`} Open: ${topOfMindNodeLink(child.node!)}${learnedLabel(child)}`;
}

/**
 * The note for a corpus answer, rendered from the graph and never from model
 * text: each matched how node with its children one level down, and the `next`
 * child one more; rules and tools in their version-1 lines. Each how block
 * keeps to about 1,500 characters and the whole note to 3,000; over a cap,
 * lines go deepest first, then the lowest-fit match's children, then the
 * lowest-fit match. A line is never cut. Returns the text and the item ids of
 * every line shown.
 */
export function formatTopOfMindNote<T extends GraphItem>(
  matches: readonly TopOfMindCorpusMatch<T>[],
  howNodes: readonly T[],
): { text: string; shown: string[] } {
  if (matches.length === 0) return { text: '', shown: [] };
  const lines: NoteLine[] = [];
  matches.forEach(({ item, fit, next }, match) => {
    if (item.kind !== 'how' || !item.node) {
      const head = MATCH_LINE[item.kind](topOfMindLine(item.text), fit);
      lines.push({ text: item.skill ? `${head} Steps: ${item.skill.replace(/\s+/g, ' ')}` : head, depth: 0, match, itemId: item.itemId });
      return;
    }
    const title = topOfMindNodeTitle(item);
    const words = topOfMindLine(item.text) === title ? '' : `: ${topOfMindLine(item.text)}`;
    const block: NoteLine[] = [{ text: `- How to ${title} (${fit}% fit)${words} Open: ${topOfMindNodeLink(item.node)}${learnedLabel(item)}`, depth: 0, match, itemId: item.itemId }];
    for (const child of childrenOf(howNodes, item.node)) {
      block.push({ text: childLine(child, '  '), depth: 1, match, itemId: child.itemId });
      if (next && child.itemId === next.itemId) {
        for (const grandchild of childrenOf(howNodes, child.node!)) {
          block.push({ text: childLine(grandchild, '    '), depth: 2, match, itemId: grandchild.itemId });
        }
      }
    }
    trim(block, TOP_OF_MIND_NOTE_BLOCK_MAX_CHARS, 0);
    lines.push(...block);
  });
  const header = 'Top of mind for this prompt:';
  trim(lines, TOP_OF_MIND_NOTE_MAX_CHARS, header.length + 1);
  return { text: [header, ...lines.map(line => line.text)].join('\n'), shown: lines.map(line => line.itemId) };
}

/** Drop whole lines until the lines (one newline each) plus `reserved` fit `max`: deepest first, lowest fit (last match) first. */
function trim(lines: NoteLine[], max: number, reserved: number): void {
  const size = () => reserved + lines.reduce((sum, line) => sum + line.text.length + 1, 0) - (lines.length > 0 ? 1 : 0);
  while (lines.length > 0 && size() > max) {
    const lastMatch = Math.max(...lines.map(line => line.match));
    const pick = (depth: number, onlyMatch?: number) => {
      for (let index = lines.length - 1; index >= 0; index--) {
        if (lines[index].depth === depth && (onlyMatch === undefined || lines[index].match === onlyMatch)) return index;
      }
      return -1;
    };
    let index = pick(2);
    if (index < 0) index = pick(1, lastMatch);
    if (index < 0) {
      for (let at = lines.length - 1; at >= 0; at--) if (lines[at].match === lastMatch) lines.splice(at, 1);
      continue;
    }
    lines.splice(index, 1);
  }
}
