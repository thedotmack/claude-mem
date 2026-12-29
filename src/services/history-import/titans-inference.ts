import {
  buildConversationObservationPrompt, escapeConversationText, parseConversationObservations,
  type ConversationExchange,
} from '../../sdk/conversation-observer.js';
import { maskXmlLiteralMarkup, OBSERVATION_BLOCK, stripCodeFences, type ParsedObservation } from '../../sdk/parser.js';
import { isConversationObservationType } from '../../shared/conversation-observation-types.js';
import type { ModeConfig } from '../domain/types.js';
import { hasStorableTitle } from '../sqlite/observations/store.js';

// One observer request reads one window of at most 5,700 escaped UTF-8 bytes (about 1,400 tokens),
// mode instructions included. Small windows keep the middle of a long exchange, and each one is
// one observer request, the unit --max-paid-sends counts.
const MAX_PROMPT_BYTES = 5700;

function prompt(exchange: ConversationExchange, mode: ModeConfig, fragment?: number): string {
  const scope = fragment ? `Fragment ${fragment} of a longer exchange. Some words may be missing from either side. Only record signals supported by the visible words.\n` : '';
  return scope + buildConversationObservationPrompt(exchange, mode, true);
}

/** Advance by complete Unicode code points, accounting for expansion of &, < and > in the live prompt. */
function* pieces(text: string, budget: number): Generator<string> {
  let start = 0, end = 0, used = 0;
  for (const char of text) {
    const bytes = Buffer.byteLength(escapeConversationText(char));
    if (used + bytes > budget) {
      yield text.slice(start, end);
      start = end;
      used = 0;
    }
    used += bytes;
    end += char.length;
  }
  if (end > start) yield text.slice(start);
}

/** Each window is smaller than the live head limit, so the middle of a long exchange survives. */
export function* titansPrompts(exchange: ConversationExchange, mode: ModeConfig): Generator<string> {
  const { promptNumber, userText, assistantText } = exchange;
  const empty = { promptNumber, userText: '', assistantText: '' };
  const available = MAX_PROMPT_BYTES - Buffer.byteLength(prompt(empty, mode, Number.MAX_SAFE_INTEGER));
  if (available < 10) throw new Error('The mode instructions exceed the TITANS prompt budget.');
  // Give the longer speaker the unused part of the other's half.
  const half = Math.floor(available / 2);
  const size = (text: string) => text.length > available ? Infinity : Buffer.byteLength(escapeConversationText(text));
  const userBytes = size(userText), assistantBytes = size(assistantText);
  if (userBytes + assistantBytes <= available) {
    yield prompt(exchange, mode);
    return;
  }
  const users = pieces(userText, available - Math.min(half, assistantBytes));
  const replies = pieces(assistantText, available - Math.min(half, userBytes));
  for (let part = 1; ; part++) {
    const user = users.next(), reply = replies.next();
    if (user.done && reply.done) return;
    yield prompt({ promptNumber, userText: user.value ?? '', assistantText: reply.value ?? '' }, mode, part);
  }
}

const fields = new Set(['type', 'title', 'subtitle', 'facts', 'narrative', 'concepts']);

/** The live parser salvages malformed replies. A historical receipt needs every block to be complete. */
export function parseTitansReply(raw: string): ParsedObservation[] | null {
  const xml = stripCodeFences(raw).trim();
  if (/^<skip\s*\/>$/i.test(xml)) return [];
  const markup = maskXmlLiteralMarkup(xml);
  const result: ParsedObservation[] = [];
  let end = 0;
  for (const block of markup.matchAll(new RegExp(OBSERVATION_BLOCK.source, 'gi'))) {
    if (markup.slice(end, block.index).trim()) return null;
    end = block.index + block[0].length;
    const start = block.index + block[0].indexOf('>') + 1;
    const seen = new Set<string>();
    let cursor = 0, clean = '';
    for (const field of block[1].matchAll(/<([a-z][\w-]*)\s*>([\s\S]*?)<\/\1\s*>/gi)) {
      if (block[1].slice(cursor, field.index).trim()) return null;
      cursor = field.index + field[0].length;
      const name = field[1].toLowerCase();
      if (!fields.has(name)) continue; // Drop model-supplied metadata, file and attachment references.
      if (seen.has(name)) return null;
      seen.add(name);
      const body = field[2].trim();
      if (name === 'type' && !isConversationObservationType(body)) return null;
      if (name === 'facts' || name === 'concepts') {
        const item = name === 'facts' ? 'fact' : 'concept';
        if (body.replace(new RegExp(`<${item}\\s*>[^<]*</${item}\\s*>`, 'gi'), '').trim()) return null;
      } else if (body.includes('<')) return null;
      clean += xml.slice(start + field.index, start + cursor);
    }
    if (block[1].slice(cursor).trim() || !seen.has('type') || !seen.has('title')) return null;
    const [observation] = parseConversationObservations(`<observation>${clean}</observation>`);
    if (!observation || !hasStorableTitle(observation.title)) return null;
    result.push(observation);
  }
  return result.length && !markup.slice(end).trim() ? result : null;
}
