import { codexRolloutItems } from './codex-rollout.js';
import type { TranscriptFileActivity, TranscriptFileWrite } from './deliverables-transcript.js';
import { stripMemoryTags } from '../utils/tag-stripping.js';

const MARKDOWN_PUNCTUATION = /[!-/:-@\[-`{-~]/;

/** Read one inline-link destination, including balanced parentheses and an optional title. */
function linkDestination(text: string, start: number): { value: string; end: number } | null {
  let index = start;
  const angle = text[index] === '<';
  if (angle) index++;
  const valueStart = index;
  // A Windows drive path uses `\` as its separator, so `C:\work\_build` must
  // keep every backslash rather than read `\_` as a Markdown escape.
  const windowsDrive = /^(?:sandbox:)?[A-Za-z]:\\/.test(text.slice(valueStart));
  let depth = 0;
  while (index < text.length) {
    const character = text[index];
    if (!windowsDrive && character === '\\' && MARKDOWN_PUNCTUATION.test(text[index + 1] ?? '')) {
      index += 2;
      continue;
    }
    if (angle) {
      if (character === '>') break;
      if (character === '<' || character === '\n' || character === '\r') return null;
    } else {
      if (/\s/.test(character)) break;
      if (character === '(') depth++;
      else if (character === ')') {
        if (depth === 0) break;
        depth--;
      } else if (character === '<') return null;
    }
    index++;
  }
  if (depth !== 0 || (angle && text[index] !== '>')) return null;
  const rawValue = text.slice(valueStart, index);
  const value = windowsDrive ? rawValue : rawValue.replace(/\\([!-~])/g, (escaped, character: string) =>
    MARKDOWN_PUNCTUATION.test(character) ? character : escaped);
  if (angle) index++;
  const valueEnd = index;
  while (/\s/.test(text[index] ?? '') && index < text.length) index++;
  if (text[index] !== ')') {
    // A title is separated from the destination by whitespace. Its delimiters
    // belong to the link, never to the filesystem path.
    const opener = text[index];
    if (index === valueEnd || (opener !== '"' && opener !== "'" && opener !== '(')) return null;
    const closer = opener === '(' ? ')' : opener;
    index++;
    while (index < text.length && text[index] !== closer) {
      if (text[index] === '\\' && MARKDOWN_PUNCTUATION.test(text[index + 1] ?? '')) index++;
      else if (opener === '(' && text[index] === '(') return null;
      index++;
    }
    if (text[index] !== closer) return null;
    index++;
    while (/\s/.test(text[index] ?? '') && index < text.length) index++;
  }
  return text[index] === ')' ? { value, end: index + 1 } : null;
}

/** Skip fenced examples at the top level or introduced by a list marker. */
function stripFencedCodeBlocks(text: string): string {
  const visible: string[] = [];
  let fence: { character: string; length: number; indent: string } | null = null;
  for (const line of text.split(/\r\n?|\n/)) {
    // A nonblank line outside the list item ends its fence. Check closers relative to the item.
    if (fence && !line.startsWith(fence.indent) && line.trim()) fence = null;
    const listPrefix: string = fence?.indent ?? /^ {0,3}(?:[-+*]|\d{1,9}[.)]) {1,4}(?=[`~])/.exec(line)?.[0] ?? '';
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.slice(listPrefix.length));
    if (fence) {
      if (marker && marker[1][0] === fence.character && marker[1].length >= fence.length && /^[ \t]*$/.test(marker[2])) {
        fence = null;
      }
      continue;
    }
    if (marker && !(marker[1][0] === '`' && marker[2].includes('`'))) {
      fence = { character: marker[1][0], length: marker[1].length, indent: ' '.repeat(listPrefix.length) };
      continue;
    }
    visible.push(line);
  }
  return visible.join('\n');
}

/** Find the nearest same-line closer for each possible opener in one backward pass. */
function inlineCodeEnds(text: string): Map<number, number> {
  const ends = new Map<number, number>();
  if (!text.includes('`')) return ends;
  const nextEndByWidth = new Map<number, number>();
  for (let index = text.length - 1; index >= 0; index--) {
    if (text[index] === '\n') nextEndByWidth.clear();
    if (text[index] !== '`') continue;

    const end = index + 1;
    while (index > 0 && text[index - 1] === '`') index--;
    const start = index;
    const width = end - start;

    // In prose an odd number of backslashes escapes only the first tick.
    // Inside code the backslashes are literal, so the full run can close a span.
    while (index > 0 && text[index - 1] === '\\') index--;
    const openerWidth = width - ((start - index) % 2);
    const closer = nextEndByWidth.get(openerWidth);
    if (closer !== undefined) ends.set(start, closer);
    nextEndByWidth.set(width, end);
  }
  return ends;
}

/** Only links in the final answer count as offered output. The collector separately verifies file type, workspace and disk. */
function finalAnswerPaths(text: string): string[] {
  const paths: string[] = [];
  const visible = stripFencedCodeBlocks(stripMemoryTags(text));
  const codeEnds = inlineCodeEnds(visible);
  const links = /`+|\[[^\]\n]+\]\(\s*/g;
  let match;
  while ((match = links.exec(visible)) !== null) {
    if (match[0][0] === '`') {
      links.lastIndex = codeEnds.get(match.index) ?? links.lastIndex;
      continue;
    }
    const destination = linkDestination(visible, links.lastIndex);
    if (!destination) continue;
    links.lastIndex = destination.end;
    const value = destination.value.replace(/^sandbox:/, '');
    if (!/^(?:\/(?!\/)|[A-Za-z]:[\\/])/.test(value) || /[?#\u0000]/.test(value)) continue;
    try {
      const path = decodeURIComponent(value);
      if (!/[\r\n\u0000]/.test(path)) paths.push(path);
    } catch { /* A malformed destination cannot identify a local file. */ }
  }
  return paths;
}

/** Codex's apply_patch result names the files it actually changed. A transcript may wrap it in the tool's JSON envelope. */
function patchOutputPaths(output: unknown): string[] {
  if (typeof output !== 'string') return [];
  let text = output;
  if (text.trimStart().startsWith('{')) {
    try {
      const result = JSON.parse(text);
      if (result?.metadata?.exit_code !== 0 || typeof result.output !== 'string') return [];
      text = result.output;
    } catch { return []; }
  }
  const [status, ...changes] = text.trimEnd().split(/\r?\n/);
  if (status !== 'Success. Updated the following files:') return [];
  return changes.flatMap(line => {
    const changed = /^[AM] (.+)$/.exec(line);
    return changed ? [changed[1]] : [];
  });
}

/** Codex's own record of an applied patch, with full paths: `patch_apply_end`, or a completed FileChange item in its
 * newer history. A patch made from code mode has no other record: only the surrounding `exec` call is written down. */
function appliedPatch(event: unknown, item: any): { id: string; paths: string[] } | null {
  const patch = event === 'patch_apply_end' ? item
    : event === 'item_completed' && item.item?.type === 'FileChange' ? item.item : null;
  const id = patch?.call_id ?? patch?.id;
  if (patch?.status !== 'completed' || typeof id !== 'string') return null;
  const paths = Object.entries<any>(patch.changes ?? {}).flatMap(([path, change]) =>
    change?.type === 'add' || change?.type === 'update' ? [change.move_path || path] : []);
  return { id, paths };
}

/** Read the native rollout's user messages, applied patches and final answer. Reasoning and shell commands provide no file evidence. */
export function extractCodexFileActivity(
  lines: string[], currentTurnOnly: boolean, privatePrompt: (value: string) => boolean, expectedTurnId?: string,
  hookAnswer?: { text: string; at: number },
): TranscriptFileActivity {
  const writes = new Map<string, TranscriptFileWrite>();
  const previous = new Map<string, TranscriptFileWrite>();
  const patchCalls = new Set<string>();
  let promptSeen = false;
  let privateTurn = false;
  let turnId: string | undefined;
  let turnStartSeen = false;

  const nextTurn = () => {
    if (!expectedTurnId && !currentTurnOnly && promptSeen && !privateTurn) {
      for (const [path, write] of writes) previous.set(path, write);
    }
    writes.clear();
    patchCalls.clear();
    promptSeen = false;
    privateTurn = false;
  };
  const add = (paths: string[], name: string, callId: string | null, at: number) => {
    if (!promptSeen || privateTurn) return;
    for (const path of paths) writes.set(path, { path, toolName: name, toolUseId: callId, occurredAtEpoch: at });
  };

  for (const entry of codexRolloutItems(lines)) {
    if (entry.boundary) {
      if (entry.sameTurn) {
        // Stop runs once, at the end of the turn, so files made before the follow-up count too.
        patchCalls.clear();
        promptSeen = privateTurn = false;
      } else {
        nextTurn();
        turnId = undefined;
        turnStartSeen = true;
      }
      continue;
    }
    const { record, item, prompt, answer } = entry;
    turnId = entry.turnId;
    if (expectedTurnId && turnId && turnId !== expectedTurnId) continue;
    const epoch = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
    const at = Number.isFinite(epoch) ? epoch : 0;
    if (prompt !== undefined) {
      promptSeen = true;
      privateTurn = privatePrompt(prompt);
      // Private work can change the files made before it, also with shell commands, which leave no file evidence.
      if (privateTurn) writes.clear();
    }
    if (answer && (entry.event === 'task_complete' || item.phase === 'final_answer')) {
      add(finalAnswerPaths(answer), 'final_answer', null, at);
    }
    const patch = appliedPatch(entry.event, item);
    if (patch) {
      // The tool's text result can follow, with paths relative to the patch's own folder.
      patchCalls.delete(patch.id);
      add(patch.paths, 'apply_patch', patch.id, at);
    }
    if (record.type !== 'response_item') continue;
    if (typeof item.call_id !== 'string') continue;
    if (item.type === 'custom_tool_call' || item.type === 'function_call') {
      patchCalls.delete(item.call_id);
      if (item.name === 'apply_patch' || item.name === 'functions.apply_patch') patchCalls.add(item.call_id);
    } else if ((item.type === 'custom_tool_call_output' || item.type === 'function_call_output') && patchCalls.delete(item.call_id)) {
      add(patchOutputPaths(item.output), 'apply_patch', item.call_id, at);
    }
  }
  // An initially unnamed prompt can be paired by a subsequent turn_context.
  if (expectedTurnId && turnId !== expectedTurnId) nextTurn();
  if (expectedTurnId && turnId === expectedTurnId && hookAnswer) {
    // Prefer the native event timestamp when both the persisted answer and the Stop named the same file.
    add(finalAnswerPaths(hookAnswer.text).filter(path => !writes.has(path)), 'final_answer', null, hookAnswer.at);
  }
  for (const [path, write] of writes) previous.set(path, write);
  return { writes: [...previous.values()], workStateWrites: [], promptSeen, privateTurn, turnStartSeen };
}
