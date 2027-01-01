
import { logger } from './logger.js';
import { getRedactionConfig, redactForLog, redactSensitive } from './redaction.js';

/** The memory tags (<private> and the rest) whose blocks never reach memory or a screen. */
export const TAG_NAMES = [
  'private',
  'claude-mem-context',
  'claude-mem-rules',
  'claude-mem-timeline',
  'system_instruction',
  'system-instruction',
  'persisted-output',
  'system-reminder',
] as const;
export type TagName = (typeof TAG_NAMES)[number];

const MEMORY_TAG_NAMES = new Set<string>(TAG_NAMES);

// Sticky (stateful, `y`) matchers, applied at an explicit index. The open
// matcher captures only the tag name; the scanner checks that name against
// MEMORY_TAG_NAMES before doing anything else, so a run of ordinary tags like
// `'<div '` (no `>`) is rejected on the name instead of rescanning the suffix
// at every `<`.
const OPEN_TAG_NAME_RE = /<([A-Za-z_][A-Za-z0-9_-]*)/y;
const CLOSE_TAG_RE = /<\/([A-Za-z_][A-Za-z0-9_-]*)\s*>/y;

/**
 * Remove every balanced memory-tag block, including blocks nested inside
 * another memory tag of the same or a different name.
 *
 * An open tag spans `<name` through the first `>`, exactly the range the old
 * `[^>]*>` matched, so attribute text may contain `<` or a `</private>` and the
 * tag still ends where a reader expects. A close tag pairs with the earliest
 * still-open tag of that name and removes the whole span; pairing with the
 * earliest open (not the nearest) makes removal maximal, so a completed inner
 * block is dropped even when its outer tag is never closed and a nested
 * same-name block drops its whole tail. A close tag that falls inside an
 * opener's own span is that opener's attribute text, not a real close, so it is
 * ignored. A tag is removed only when a real close exists, so an unclosed
 * `<private>` in ordinary prose ("explain how <private> works") is left
 * untouched. Mis-nested close tags close the earliest matching open and drop
 * what was opened inside, so tag ordering cannot preserve private content.
 */
function stripBalancedMemoryTags(input: string, tagNames: ReadonlySet<string> = MEMORY_TAG_NAMES): {
  text: string;
  counts: Record<TagName, number>;
  total: number;
} {
  const counts: Record<TagName, number> = Object.fromEntries(
    TAG_NAMES.map(name => [name, 0])
  ) as Record<TagName, number>;

  // No `<` means no memory tag can start, so skip the scan entirely.
  // Tool responses are usually untagged; avoid visiting every character.
  if (!input.includes('<')) {
    return { text: input, counts, total: 0 };
  }

  // Opener names are visited in order. Reuse the next `>` until a later name
  // passes it, then search only the remaining suffix. These disjoint searches
  // keep the scan linear without a per-character delimiter table.
  const len = input.length;
  let nextGt = -1;

  // Per name, the opens whose close tag has not been seen yet, consumed from
  // `head` upward. `removed` collects the half-open ranges `[start, end)` to
  // drop; ranges may nest or overlap, which the union below merges.
  const opens = new Map<TagName, { items: Array<{ start: number; attrEnd: number }>; head: number }>();
  const removed: Array<[number, number]> = [];
  let total = 0;
  let i = 0;

  while (i < len) {
    if (input.charCodeAt(i) !== 0x3c /* < */) {
      i += 1;
      continue;
    }

    CLOSE_TAG_RE.lastIndex = i;
    const close = CLOSE_TAG_RE.exec(input);
    if (close) {
      // The tag list is lowercase; the scanners accept any case, so a
      // `<PRIVATE>…</PRIVATE>` block strips like its lowercase twin (every
      // other private-tag check in the codebase is case-insensitive too).
      const name = close[1].toLowerCase() as TagName;
      const entry = opens.get(name);
      const open = entry && entry.head < entry.items.length ? entry.items[entry.head] : undefined;
      // A close tag inside the opener's own span is that opener's attribute
      // text (for example `note="</private>"`), not a real close.
      if (open && i >= open.attrEnd) {
        entry!.head += 1;
        removed.push([open.start, i + close[0].length]);
        counts[name] += 1;
        total += 1;
      }
      i += close[0].length;
      continue;
    }

    OPEN_TAG_NAME_RE.lastIndex = i;
    const open = OPEN_TAG_NAME_RE.exec(input);
    const openName = open ? open[1].toLowerCase() : '';
    if (open && tagNames.has(openName)) {
      const name = openName as TagName;
      const nameEnd = i + open[0].length;
      if (nameEnd > nextGt) {
        const delimiter = input.indexOf('>', nameEnd);
        nextGt = delimiter === -1 ? len : delimiter;
      }
      const item = { start: i, attrEnd: nextGt };
      const entry = opens.get(name);
      if (entry) {
        entry.items.push(item);
      } else {
        opens.set(name, { items: [item], head: 0 });
      }
      // Continue past the name only, so a memory tag inside this opener's
      // attribute is still scanned as a tag of its own.
      i = nameEnd;
      continue;
    }
    i += 1;
  }

  // Subtract the removed ranges (sorted and merged) from the input.
  removed.sort((a, b) => a[0] - b[0]);
  let out = '';
  let cursor = 0;
  for (const [start, end] of removed) {
    if (start > cursor) out += input.slice(cursor, start);
    if (end > cursor) cursor = end;
  }
  out += input.slice(cursor);
  return { text: out, counts, total };
}

const SYSTEM_REMINDER_OPEN = '<system-reminder>';
const SYSTEM_REMINDER_CLOSE = '</system-reminder>';

/**
 * Remove <system-reminder>...</system-reminder> blocks the way the shipped
 * `/<system-reminder>[\s\S]*?<\/system-reminder>/g` replace did: leftmost open
 * pairs with the first close after it, opens inside that span go with it.
 * Linear indexOf passes replace a regex whose per-position restart made
 * unclosed-tag payloads quadratic. A failed close search proves no close
 * exists for any later open either (the window only shrinks), so the tail,
 * unclosed open included, is kept verbatim.
 */
export function stripSystemReminderBlocks(text: string): string {
  let out = '';
  let pos = 0;
  for (;;) {
    const open = text.indexOf(SYSTEM_REMINDER_OPEN, pos);
    if (open === -1) break;
    const close = text.indexOf(SYSTEM_REMINDER_CLOSE, open + SYSTEM_REMINDER_OPEN.length);
    if (close === -1) break;
    out += text.slice(pos, open);
    pos = close + SYSTEM_REMINDER_CLOSE.length;
  }
  return out + text.slice(pos);
}

const EDITOR_CONTEXT = /^\s*<(ide_opened_file|ide_selection)>[\s\S]*?<\/\1>\s*/;

/**
 * A Claude Code prompt as it was typed. In VS Code, Claude Code puts the path of
 * the open file or the selected lines in front of it, both in the
 * UserPromptSubmit `prompt` and in the transcript. Only that leading block goes:
 * one quoted later in the prompt was typed.
 */
export function stripEditorContext(prompt: string): string {
  return prompt.replace(EDITOR_CONTEXT, '');
}

const MAX_TAG_COUNT = 100;

export function stripTags(input: string): { stripped: string; counts: Record<TagName, number> } {
  return finishStrippedTags(input, stripBalancedMemoryTags(input));
}

function finishStrippedTags(
  input: string,
  { text: stripped, counts, total }: ReturnType<typeof stripBalancedMemoryTags>,
): { stripped: string; counts: Record<TagName, number> } {

  if (total > MAX_TAG_COUNT) {
    logger.warn('SYSTEM', 'tag count exceeds limit', undefined, {
      tagCount: total,
      maxAllowed: MAX_TAG_COUNT,
      contentLength: input.length,
    });
  }

  // The single choke point for opt-in secret redaction (CLAUDE_MEM_REDACT_*):
  // every capture path (tool I/O and tool_uses, prompts incl. prompt storage,
  // assistant messages, server-beta events) strips tags through here, so no
  // site can be missed. A no-op while redaction is disabled.
  const redacted = redactSensitive(stripped.trim(), getRedactionConfig()).redacted;
  return { stripped: redacted, counts };
}

export function stripMemoryTags(content: string): string {
  return stripTags(content).stripped;
}

/** A turn is private only when a balanced <private> block was removed and no user text remains. */
export function stripPromptTags(prompt: string): { stripped: string; isPrivate: boolean } {
  const { stripped, counts } = stripTags(prompt);
  return { stripped, isPrivate: counts.private > 0 && stripped === '' };
}

/**
 * `text` with the balanced blocks of `tagNames` alone removed, by the same
 * scanner as stripTags, and nothing else changed: no trimming, no redaction.
 * For readers that must look past claude-mem's own blocks without the
 * capture-side stripping of every memory tag (the wire gateway's turn
 * detection ignores <claude-mem-timeline> and <claude-mem-rules>).
 */
export function removeTagBlocks(text: string, tagNames: readonly TagName[]): string {
  return stripBalancedMemoryTags(text, new Set(tagNames)).text;
}

/**
 * `text` with what its <private> blocks hold taken out and one empty block
 * left in their place, for text that waits on disk before the worker strips
 * it: nothing private is written, and a prompt that was entirely private is
 * still seen as one.
 */
export function withPrivateBlocksEmptied(text: string): string {
  if (!/<private/i.test(text)) return text;
  const kept = removeTagBlocks(text, ['private']);
  return kept === text ? text : `${kept}<private></private>`;
}

/**
 * A tool name and its input as one log line: redacted first, then stripped of
 * memory tags, so a `<private>` block never reaches the log, the viewer or a
 * bug-report bundle, and a tag inside a secret cannot join its two halves
 * before the boundary-sensitive redaction patterns run. Every log line that
 * carries tool input reads this one form, so a new call site cannot keep the
 * tags by running redaction alone.
 */
export function logSafeToolSummary(toolName: string, toolInput: unknown): string {
  return stripMemoryTags(redactForLog(logger.formatTool(toolName, toolInput)));
}

/**
 * The value with memory tags (<private> and the rest) removed from every
 * string in it (object values and array items, at any depth); the caller's
 * value is not mutated. For structured payloads that leave the hook or are
 * stored as-is, such as server runtime events and session metadata, where the
 * worker path's stripMemoryTags(JSON.stringify(...)) does not apply. Strings
 * without a tag are returned unchanged, so untagged content keeps its exact
 * whitespace.
 */
export function stripMemoryTagsFromJsonStrings<T>(value: T): T {
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') {
      // Gate on the linear scanner, not a regex probe (quadratic on unclosed
      // tags, and blind to `</private >`); its result is reused, not rescanned.
      const scan = stripBalancedMemoryTags(node);
      return scan.total > 0 ? finishStrippedTags(node, scan).stripped : node;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === 'object') {
      return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, walk(child)]));
    }
    return node;
  };
  return walk(value) as T;
}

const PROTOCOL_ONLY_TAGS = ['task-notification', 'agent-message', 'cross-session-message'] as const;

const PROTOCOL_ONLY_REGEX = new RegExp(
  `^\\s*<(${PROTOCOL_ONLY_TAGS.join('|')})\\b[^>]*>(?:(?!<\\1\\b|</\\1\\b)[\\s\\S])*</\\1>\\s*$`,
);

// Bounds how much text PROTOCOL_ONLY_REGEX scans, so a malformed frame that
// opens a protocol tag and never closes it is refused before the regex walks
// the whole prompt. A JS regex scans UTF-16 code units, so the cap counts code
// units (`text.length`), not UTF-8 bytes: a byte cap would refuse a real
// non-ASCII frame the regex handles cheaply, and that frame would then be
// stored as a user prompt and start a session.
const MAX_PROTOCOL_PAYLOAD_CODE_UNITS = 256 * 1024;

export function isInternalProtocolPayload(text: string): boolean {
  if (!text) return false;
  if (text.length > MAX_PROTOCOL_PAYLOAD_CODE_UNITS) return false;
  // Claude can attach reminders to a notification. The hook and worker must
  // agree on whether the rest is a single frame or includes a person's words.
  const payload = text.includes('<system-reminder') ? removeTagBlocks(text, ['system-reminder']) : text;
  return PROTOCOL_ONLY_REGEX.test(payload);
}

/**
 * The openings of the prompts Codex and the Codex app send, through the same
 * UserPromptSubmit hook as a user turn, for their own helper threads. Each
 * became a claude-mem session and spent observer tokens on Codex's internals.
 * Each pattern is the helper's own opening line, never a phrase a person
 * would type.
 */
const CODEX_INTERNAL_PROMPT_OPENINGS: readonly RegExp[] = [
  // Codex app: names a task.
  /^You are a helpful assistant\. You will be presented with a user prompt, and your job is to provide a short title/,
  // Codex memories: the consolidation pass.
  /^## Memory Writing Agent: Phase 2 \(Consolidation\)/,
  // Codex app: onboarding suggestions.
  /^# Overview\r?\n(?:\r?\n)?Generate 0 to 3 hyperpersonalized suggestions/,
  // Codex app: suggests the next message for the empty composer (#4811).
  /^This is an app-generated request for a suggested next user message\. The user did not write this message\./,
  // Codex memories: folds rollout summaries into memory_summary.md (#4811).
  /^Consolidate the supplied rollout summaries into `memory_summary\.md`/,
];

/**
 * Whether a prompt is one of Codex's internal helper prompts. Callers apply it
 * only to platformSource 'codex': the same text from any other host is a
 * person's prompt.
 */
export function isCodexInternalPrompt(text: string): boolean {
  const opening = text.trimStart();
  return CODEX_INTERNAL_PROMPT_OPENINGS.some(pattern => pattern.test(opening));
}

/**
 * Grok Bot's research sub-agent briefing prompts from #4811 arrive through
 * the same UserPromptSubmit hook as a user turn. These are client-generated
 * helper briefings, rather than prompts typed by a person.
 */
const GROK_BOT_INTERNAL_PROMPT_OPENINGS: readonly RegExp[] = [
  // Research verification briefing.
  /^Independently verify every candidate claim in the JSON packet below/,
  // Verified findings rewrite briefing.
  /^Rewrite the verified research findings/,
  // Research question investigation briefing.
  /^Investigate the JSON-encoded question/,
  // Research query decomposition briefing.
  /^Break the JSON-encoded research query/,
];

/**
 * Whether a prompt is one of Grok Bot's internal helper briefings. Callers
 * apply it only to platformSource 'grok-bot': the same text from any other
 * host is a person's prompt.
 */
export function isGrokBotInternalPrompt(text: string): boolean {
  const opening = text.trimStart();
  return GROK_BOT_INTERNAL_PROMPT_OPENINGS.some(pattern => pattern.test(opening));
}
