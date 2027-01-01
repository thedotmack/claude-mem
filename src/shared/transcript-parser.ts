import { readTranscriptTail } from './advisor-transcript.js';
import { codexRolloutItems } from './codex-rollout.js';
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'fs';
import { logger } from '../utils/logger.js';
import { stripMemoryTags, stripPromptTags, stripSystemReminderBlocks } from '../utils/tag-stripping.js';

/**
 * First backward chunk. The last 64 KB of a 2 GB Claude Code transcript already
 * holds ~5 assistant entries; 256 KB covers a long tool-only run-up to the
 * final text turn in one read.
 */
export const TRANSCRIPT_TAIL_INITIAL_BYTES = 256 * 1024;

/**
 * Largest single chunk the backward scan reads. Chunks grow 4x per step up to
 * this size so a far-back answer costs few syscalls, while peak memory stays
 * at one chunk plus one carried line and the current multipart message -
 * never the whole file. The old
 * `readFileSync(path, 'utf-8')` needed the entire transcript in one string,
 * which hits JavaScriptCore's 2^31-1 cap (Bun reports ENOMEM) and V8's
 * 0x1fffffe8 cap (ERR_STRING_TOO_LONG); a 2.16 GB session lost every
 * Stop-hook summary that way.
 */
export const TRANSCRIPT_TAIL_MAX_CHUNK_BYTES = 64 * 1024 * 1024;

/**
 * How far past the text hit the combined turn reader keeps looking for a
 * model-bearing assistant entry. Claude Code stamps `message.model` on every
 * assistant entry, so the model is normally in the same chunk as the text;
 * formats that never carry it (Kimi wire keeps the model in
 * `profile.bind.modelAlias`) must not turn every Stop into a whole-file read.
 */
export const TRANSCRIPT_MODEL_SEARCH_BUDGET_BYTES = TRANSCRIPT_TAIL_MAX_CHUNK_BYTES;

export interface TranscriptTailOptions {
  /** Bytes read by the first chunk (default TRANSCRIPT_TAIL_INITIAL_BYTES). */
  initialBytes?: number;
  /** Largest chunk the scan grows to (default TRANSCRIPT_TAIL_MAX_CHUNK_BYTES). */
  maxChunkBytes?: number;
  /**
   * Bytes the combined turn reader may scan beyond the text hit for a model
   * (default TRANSCRIPT_MODEL_SEARCH_BUDGET_BYTES). Only the model search is
   * bounded; the text search always reaches the start of the file.
   */
  modelSearchBudgetBytes?: number;
}

/**
 * Fill `buffer` from `position`, looping on short reads. Returns the number of
 * bytes actually read, which is less than `buffer.length` only at EOF (the
 * file shrank between `fstat` and `read`).
 */
function readFully(fd: number, buffer: Buffer, position: number): number {
  let filled = 0;
  while (filled < buffer.length) {
    const n = readSync(fd, buffer, filled, buffer.length - filled, position + filled);
    if (n === 0) break;
    filled += n;
  }
  return filled;
}

/**
 * Yield the transcript's complete lines in backward chunks: the last chunk
 * first, each chunk's text holding only whole lines (a line torn at the chunk
 * boundary is carried into the next, earlier chunk, so entries are never
 * parsed from a fragment). `isFirstChunkOfFile` is true on the chunk that
 * reaches byte 0 - the caller's last chance to fall back. `byteLength` is the
 * number of bytes READ from disk in this step (not the bytes yielded as text),
 * and a step that only extends the carried line still yields - with empty
 * `text` - so a caller's byte budget advances while a huge line is being
 * assembled and can stop the walk mid-line.
 */
function* readTranscriptChunksBackward(
  transcriptPath: string,
  options: TranscriptTailOptions
): Generator<{ text: string; byteLength: number; isFirstChunkOfFile: boolean; textOffset: number }> {
  const maxChunk = Math.max(1, options.maxChunkBytes ?? TRANSCRIPT_TAIL_MAX_CHUNK_BYTES);
  let chunkBytes = Math.min(maxChunk, Math.max(1, options.initialBytes ?? TRANSCRIPT_TAIL_INITIAL_BYTES));

  const fd = openSync(transcriptPath, 'r');
  try {
    let end = fstatSync(fd).size;
    let carry: Buffer[] = []; // torn line fragments, newest first
    let carryBytes = 0;
    const completeLine = (head: Buffer): Buffer => carry.length
      ? Buffer.concat([head, ...carry.reverse()], head.length + carryBytes)
      : head;

    while (end > 0) {
      const start = Math.max(0, end - chunkBytes);
      const chunk = Buffer.alloc(end - start);
      const got = readFully(fd, chunk, start);
      const data = got === chunk.length ? chunk : chunk.subarray(0, got);
      if (start === 0) {
        yield { text: completeLine(data).toString('utf-8'), byteLength: data.length, isFirstChunkOfFile: true, textOffset: 0 };
        return;
      }

      const firstNewline = data.indexOf(0x0a);
      if (firstNewline === -1) {
        // The whole chunk is the middle of one line - keep carrying it, but
        // still report the bytes read so budgets advance.
        carry.push(data);
        carryBytes += data.length;
        yield { text: '', byteLength: data.length, isFirstChunkOfFile: false, textOffset: start };
      } else {
        const text = completeLine(data.subarray(firstNewline + 1)).toString('utf-8');
        carryBytes = firstNewline;
        carry = firstNewline ? [data.subarray(0, firstNewline)] : [];
        yield { text, byteLength: data.length, isFirstChunkOfFile: false, textOffset: start + firstNewline + 1 };
      }

      end = start;
      chunkBytes = Math.min(chunkBytes * 4, maxChunk);
    }

  } finally {
    closeSync(fd);
  }
}

/**
 * Walk the transcript backwards chunk by chunk until `probe` returns a value.
 * `probe` sees each chunk's complete lines (newest chunk first) and
 * `isFirstChunkOfFile` on the last one, where it must return whatever a
 * whole-file read would have returned (fallbacks included). On earlier chunks
 * it returns `undefined` for anything an earlier chunk might improve on, and
 * is responsible for remembering its own fallback across calls.
 *
 * Returns `undefined` (after a warn) when the path is missing, the file does
 * not exist, the file is empty, or the probe never produced a value.
 */
function scanTranscriptBackward<T>(
  transcriptPath: string,
  probe: (chunkText: string, isFirstChunkOfFile: boolean, chunkBytes: number, textOffset: number) => T | undefined,
  options: TranscriptTailOptions = {}
): T | undefined {
  if (!transcriptPath || !existsSync(transcriptPath)) {
    logger.warn('PARSER', `Transcript path missing or file does not exist: ${transcriptPath}`);
    return undefined;
  }

  let sawContent = false;
  for (const chunk of readTranscriptChunksBackward(transcriptPath, options)) {
    if (!sawContent && chunk.text.trim()) sawContent = true;
    const hit = probe(chunk.text, chunk.isFirstChunkOfFile, chunk.byteLength, chunk.textOffset);
    if (hit !== undefined) return hit;
  }

  if (!sawContent) {
    logger.warn('PARSER', `Transcript file exists but is empty: ${transcriptPath}`);
  }
  return undefined;
}

/**
 * Yield parsed JSONL entries from the last line to the first. Blank lines and
 * lines that fail to parse are skipped so callers only ever see objects.
 */
function* parseJsonlLinesBackward(content: string, position?: { offset: number }): Generator<any> {
  const lines = content.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const rawLine = lines[i];
    // Include skipped lines and the LF separating adjacent lines. The first
    // complete line in a chunk may start well after the physical read offset.
    if (position) position.offset -= Buffer.byteLength(rawLine) + (i === lines.length - 1 ? 0 : 1);
    if (!rawLine) continue;
    // Tolerate truncated/malformed JSONL lines (crash mid-write, partial flush).
    // A bad line shouldn't crash the summarization pipeline — skip and move on.
    let line: any;
    try {
      line = JSON.parse(rawLine);
    } catch {
      // [ANTI-PATTERN IGNORED]: malformed/truncated JSONL lines are expected (crash mid-write,
      // partial flush) and this fires per bad line while scanning backwards over the whole
      // transcript; recovery is to skip the line and keep scanning, so logging each one would
      // flood the log with noise for a documented, tolerated condition.
      continue;
    }
    if (typeof line === 'object' && line !== null && !Array.isArray(line)) yield line;
  }
}

/**
 * Walk a JSONL transcript backwards in chunks and return the newest entry
 * `pick` maps to a value, reading only as far back as that entry. Returns
 * `undefined` when the file is missing, empty, or has no such entry. A file
 * that exists but cannot be opened or read throws, so the caller decides what
 * an unreadable transcript means.
 */
export function findLastJsonlEntryBackward<T>(
  transcriptPath: string,
  pick: (entry: any, byteOffset: number) => T | undefined,
  options: TranscriptTailOptions = {}
): T | undefined {
  return scanTranscriptBackward(
    transcriptPath,
    (chunkText, _first, _bytes, textOffset) => {
      const position = { offset: textOffset + Buffer.byteLength(chunkText) };
      for (const entry of parseJsonlLinesBackward(chunkText, position)) {
        const picked = pick(entry, position.offset);
        if (picked !== undefined) return picked;
      }
      return undefined;
    },
    options
  );
}

export function extractLastMessage(
  transcriptPath: string,
  role: 'user' | 'assistant',
  stripSystemReminders: boolean = false,
  tailOptions?: TranscriptTailOptions
): string {
  return extractLastTurnBackward(transcriptPath, role, stripSystemReminders, false, tailOptions).text;
}

interface AssistantTurnOptions extends TranscriptTailOptions {
  /** Stop and PreCompact must not pair a new prompt with an older reply. */
  currentTurnOnly?: boolean;
}

/** Both the model and text scans must stop at the same prompt, even within a chunk. */
function* currentTurnEntries(content: string, turn: { reachedPrompt: boolean }): Generator<any> {
  for (const row of parseJsonlLinesBackward(content)) {
    // Kimi stamps every row of the main agent's log with agentId "main".
    if (row.isSidechain || (row.agentId && row.agentId !== 'main')) continue;
    if (row.isCompactSummary) {
      turn.reachedPrompt = true;
      return;
    }
    if (row.isMeta) continue;
    if (isKimiPrompt(row)) {
      turn.reachedPrompt = true;
      return;
    }
    if ((row.type ?? row.role ?? row.message?.role) === 'user') {
      // Tool results are user-role rows too. Only text or media starts a turn.
      const blocks = row.message?.content;
      const hasMedia = Array.isArray(blocks) && blocks.some(block => block?.type === 'image' || block?.type === 'document');
      if (hasMedia || stripSystemReminderBlocks(contentToText(blocks) ?? '').trim()) {
        turn.reachedPrompt = true;
        return;
      }
    }
    yield row;
  }
}

/**
 * Shared backward walk for the text readers. Real text in the newest chunk
 * wins immediately; a tool-only synthesis is remembered as the fallback (the
 * NEWEST one, matching whole-file semantics) and only returned once the walk
 * has reached the start of the file or the requested turn without finding
 * text. The model, when requested, is the newest assistant model in scope.
 */
function extractLastTurnBackward(
  transcriptPath: string,
  role: 'user' | 'assistant',
  stripSystemReminders: boolean,
  wantModel: boolean,
  tailOptions?: AssistantTurnOptions
): { text: string; model?: string } {
  let text: string | undefined;
  let fallbackText: string | null = null;
  let model: string | undefined;
  let bytesPastText = 0;
  const kimiStep: KimiAssistantStep = { parts: [] };
  const turn = tailOptions?.currentTurnOnly ? { reachedPrompt: false } : undefined;
  const modelBudget = Math.max(0, tailOptions?.modelSearchBudgetBytes ?? TRANSCRIPT_MODEL_SEARCH_BUDGET_BYTES);

  const result = scanTranscriptBackward(
    transcriptPath,
    (chunkText, isFirstChunkOfFile, chunkBytes) => {
      // The model is the NEWEST assistant entry that carries one. A text hit on
      // a model-less entry does not end the search, but the search past the hit
      // is bounded: a format that never stamps `message.model` would otherwise
      // turn every Stop into a whole-file read.
      if (text !== undefined) bytesPastText += chunkBytes;
      if (wantModel && model === undefined) {
        model = findLastAssistantModel(turn ? currentTurnEntries(chunkText, turn) : parseJsonlLinesBackward(chunkText));
      }
      if (text === undefined) {
        const hit = findLastMessageInChunk(chunkText, role, stripSystemReminders, kimiStep, isFirstChunkOfFile, turn);
        if (hit.kind === 'text') {
          text = hit.text;
        } else if (hit.kind !== 'none' && fallbackText === null) {
          // Whole-file semantics: the NEWEST matching turn with no text decides
          // the fallback - a blank turn yields '' even if an older turn was
          // tool-only. Latch it from the first chunk that holds a matching turn.
          fallbackText = hit.text;
        }
      }
      const modelSettled = !wantModel || model !== undefined || bytesPastText >= modelBudget;
      const done = text !== undefined && modelSettled;
      if (done || isFirstChunkOfFile || turn?.reachedPrompt) {
        return { text: text ?? fallbackText ?? '', model };
      }
      return undefined;
    },
    tailOptions
  );

  if (!result) return { text: '' };
  return wantModel ? result : { text: result.text };
}

/** A Stop can race the rollout flush. Only trust the current turn in one
 * bounded tail. Never widen the scan to find an earlier assistant message. */
// The Codex Stop hook reads this on every turn, and the current turn sits at
// the end of the rollout. Same budget and reason as ADVISOR_SCAN_TAIL_BYTES
// (advisor-transcript.ts), which the same Stop hook reads: whole
// multi-megabyte rollouts would slow the hook as the session grows.
const CODEX_STOP_SCAN_TAIL_BYTES = 2 * 1024 * 1024;

export function extractCodexAssistantTurn(transcriptPath: string, expectedTurnId?: string): { text: string; model?: string } {
  const { text, startOffset } = readTranscriptTail(transcriptPath, CODEX_STOP_SCAN_TAIL_BYTES);
  // Without a paired id a partial tail could be copied fork/import history.
  if (startOffset && !expectedTurnId) return { text: '' };
  let answer = '';
  let model: string | undefined;
  let promptSeen = false;
  let privateTurn = false;
  let answerTurnId: string | undefined;
  for (const entry of codexRolloutItems(text.split('\n'))) {
    if (entry.boundary) {
      answer = '';
      answerTurnId = undefined;
      if (!entry.sameTurn) model = undefined;
      promptSeen = false;
      privateTurn = false;
      continue;
    }
    const { record, item, turnId, prompt } = entry;
    if (record.type === 'turn_context' && typeof item.model === 'string') model = item.model;
    if (prompt !== undefined) {
      promptSeen = true;
      privateTurn = stripPromptTags(prompt).isPrivate;
    }
    if (!privateTurn && (promptSeen || turnId) && entry.answer?.trim()) {
      answer = entry.answer;
      answerTurnId = turnId;
    }
  }
  // The prompt outside a partial tail may have been private.
  if ((startOffset && !promptSeen) || (expectedTurnId && answerTurnId !== expectedTurnId)) return { text: '' };
  return { text: stripSystemReminderBlocks(answer).trim(), model };
}

/**
 * Read the transcript tail ONCE and extract both the last assistant text and
 * the model that assistant turn was running. The Stop hook needs both, and a
 * long transcript should not be read from disk twice for it.
 */
export function extractLastAssistantTurn(
  transcriptPath: string,
  stripSystemReminders: boolean = false,
  tailOptions?: AssistantTurnOptions
): { text: string; model?: string } {
  const turn = extractLastTurnBackward(transcriptPath, 'assistant', stripSystemReminders, true, tailOptions);
  return turn.model === undefined ? { text: turn.text } : turn;
}

/**
 * Antigravity CLI (`agy`) transcript node types → chat roles. Its
 * `brain/<session>/.system_generated/logs/transcript.jsonl` lines are shaped
 * `{step_index, source, type, content}` with the text at the TOP LEVEL
 * (`content`), not under `message.content` (issue #4057). Only PLANNER_RESPONSE
 * carries the assistant's final text — RUN_COMMAND / VIEW_FILE / etc. also
 * carry `source: 'MODEL'`, so we discriminate on `type`, never on `source`.
 */
const ANTIGRAVITY_TYPE_TO_ROLE: Record<string, 'user' | 'assistant'> = {
  USER_INPUT: 'user',
  PLANNER_RESPONSE: 'assistant',
};

/**
 * Reduce a message content value to plain text. Returns `null` for an unknown
 * shape so callers can skip the line (rather than treating it as empty text).
 * Handles a top-level string, a Claude-style content array (`{type:'text',text}`),
 * and a generic `{text}` array (Antigravity, when content isn't a bare string).
 */
export function contentToText(msgContent: unknown): string | null {
  if (typeof msgContent === 'string') return msgContent;
  if (Array.isArray(msgContent)) {
    return msgContent
      .filter(
        (c: any): c is { text: string } =>
          !!c && typeof c === 'object' && typeof c.text === 'string' &&
          (c.type === undefined || c.type === 'text')
      )
      .map((c) => c.text)
      .join('\n');
  }
  return null;
}

/**
 * Kimi Code wire.jsonl is event-sourced; role is carried by envelope type:
 * - user/assistant: {"type":"context.append_message","message":{"role":...,"content":...}}
 * - assistant: {"type":"context.append_loop_event","event":{"type":"content.part",
 *              ...,"part":{"type":"text","text":"..."}}}  (part.type "think" is reasoning — skipped)
 */
function kimiWireRole(line: any): 'user' | 'assistant' | undefined {
  if (line?.type === 'context.append_message') {
    const role = line.message?.role;
    return role === 'user' || role === 'assistant' ? role : undefined;
  }
  if (
    line?.type === 'context.append_loop_event' &&
    line.event?.type === 'content.part' &&
    line.event?.part?.type === 'text'
  ) {
    return 'assistant';
  }
  return undefined;
}

/**
 * Kimi opens every turn with `turn.prompt`, also one a schedule started, and appends a message typed mid-turn
 * without it. It writes hook output and reminders as user messages too; `origin` tells those from a prompt.
 */
function isKimiPrompt(line: any): boolean {
  return line?.type === 'turn.prompt'
    || (kimiWireRole(line) === 'user' && (line.message.origin?.kind ?? 'user') === 'user');
}

function kimiWireText(line: any, role: 'user' | 'assistant'): string {
  if (line?.type === 'context.append_message') {
    return contentToText(line.message?.content) ?? '';
  }
  if (role === 'assistant' && line?.type === 'context.append_loop_event') {
    const text = line.event?.part?.text;
    return typeof text === 'string' ? text : '';
  }
  return '';
}

interface KimiAssistantStep {
  uuid?: string;
  parts: string[];
}

/** Kimi records each content block separately, but stepUuid identifies one
 * assistant message. Keep collecting across disk chunks until its step.begin
 * or an earlier step/message boundary (such as an omitted or truncated
 * step.begin). Numeric turn/step counters can repeat after a session resumes.
 */
function* coalesceKimiAssistantSteps(
  rows: Iterable<any>,
  state: KimiAssistantStep,
  isFirstChunkOfFile: boolean,
  turn?: { reachedPrompt: boolean },
): Generator<any> {
  const completeStep = () => {
    const text = state.parts.reverse().join('');
    state.uuid = undefined;
    state.parts = [];
    return { type: 'assistant', message: { content: text } };
  };

  for (const line of rows) {
    const event = line.type === 'context.append_loop_event' ? line.event : undefined;
    const isTextPart = event?.type === 'content.part' && event.part?.type === 'text'
      && typeof event.part.text === 'string';
    const stepUuid = typeof event?.stepUuid === 'string' && event.stepUuid.trim() ? event.stepUuid : undefined;
    if (state.uuid !== undefined) {
      if (isTextPart && stepUuid === state.uuid) {
        state.parts.push(event.part.text);
        continue;
      }

      // Unknown or malformed records can occur between blocks of one step.
      // Only flush on a known boundary, then reconsider it for an earlier reply.
      const role = line.type === 'context.append_message' ? line.message?.role : line.type ?? line.role;
      const isMessage = role === 'user' || role === 'assistant'
        || line.type === 'USER_INPUT' || line.type === 'PLANNER_RESPONSE';
      const isBoundary = isMessage || line.type === 'turn.prompt' || line.type === 'turn.ended'
        || event?.type === 'step.begin' || event?.type === 'step.end'
        || (stepUuid !== undefined && stepUuid !== state.uuid)
        || (isTextPart && event.stepUuid == null); // Legacy standalone text.
      if (!isBoundary) continue;
      yield completeStep();
    }
    if (isTextPart && stepUuid !== undefined) {
      state.uuid = stepUuid;
      state.parts.push(event.part.text);
      continue;
    }
    yield line;
  }
  if ((isFirstChunkOfFile || turn?.reachedPrompt) && state.uuid !== undefined) yield completeStep();
}

function unwrapAntigravityArg(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed.trim() || undefined;
    } catch {
      return trimmed.slice(1, -1).trim() || undefined;
    }
  }
  return trimmed;
}

export function synthesizeAntigravityToolDescription(toolCalls: unknown): string {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) return '';
  const labels = toolCalls
    .filter((t: any) => t && typeof t === 'object' && typeof t.name === 'string' && t.name)
    .map((t: any) => {
      const name: string = t.name;
      const args = (t.args && typeof t.args === 'object' && !Array.isArray(t.args))
        ? t.args as Record<string, unknown>
        : {};
      const rawFilePath = unwrapAntigravityArg(args.file_path ?? args.Path ?? args.path);
      const filePath = rawFilePath ? stripMemoryTags(rawFilePath) : '';
      if (filePath) return `${name}(${filePath})`;
      const rawCommand = unwrapAntigravityArg(args.command ?? args.CommandLine);
      // Strip private/memory tags before truncating to 60 chars so a closing
      // `</private>` tag past the cutoff cannot be sliced off and leak private text.
      const command = rawCommand ? stripMemoryTags(rawCommand) : '';
      if (command) return `${name}(${command.slice(0, 60)})`;
      return name;
    });
  if (labels.length === 0) return '';
  return `[Session ended mid-task. Last tools used: ${labels.join(', ')}]`;
}

/**
 * Last-resort stand-in for a tool-only assistant turn: names the tools it
 * called, so a session that ended mid-tool-call (every assistant turn is
 * tool_use only) still has something to summarize. A Bash command is clipped
 * to 60 characters; the observer already saw the full tool inputs.
 */
function synthesizeToolDescription(msgContent: any[]): string {
  const toolUses = msgContent.filter((c: any) => c?.type === 'tool_use');
  if (toolUses.length === 0) return '';
  const labels = toolUses.map((t: any) => {
    const name: string = t.name ?? 'unknown';
    const input = t.input ?? {};
    const filePath = input.file_path ? stripMemoryTags(String(input.file_path)) : '';
    if (filePath) return `${name}(${filePath})`;
    // Strip private/memory tags before truncating to 60 chars so a closing
    // `</private>` tag past the cutoff cannot be sliced off and leak private text.
    const command = input.command ? stripMemoryTags(String(input.command)) : '';
    if (command) return `${name}(${command.slice(0, 60)})`;
    return name;
  });
  return `[Session ended mid-task. Last tools used: ${labels.join(', ')}]`;
}

/**
 * Extract last message from a JSONL transcript.
 *
 * Supports four field conventions for the per-line role marker:
 * - Claude Code:      `{"type":"assistant","message":{"content":...}}`
 * - Cursor:           `{"role":"assistant","message":{"content":...}}`
 * - Antigravity CLI:  `{"type":"PLANNER_RESPONSE","content":"..."}` (top-level)
 * - Kimi Code:        wire.jsonl `context.append_message` / `context.append_loop_event`
 *
 * The most recent assistant turn is often a pure tool_use block with no text
 * content (especially in Cursor, where the agent's last action before the
 * user replies is a tool call). We therefore keep scanning backwards until
 * we find a turn with non-empty text content, instead of returning early on
 * the first matching role.
 */
export function extractLastMessageFromJsonl(
  content: string,
  role: 'user' | 'assistant',
  stripSystemReminders: boolean
): string {
  return findLastMessageInJsonl(content, role, stripSystemReminders).text;
}

/**
 * How `findLastMessageInJsonl` arrived at its text:
 * - `text`:        a matching turn with real (non-blank) text content
 * - `synthesized`: the newest usable matching turn was tool-only; `text` names the tools
 * - `blank`:       the newest usable matching turn had blank text and no tool calls;
 *                  `text` is that blank string (whole-file semantics return it)
 * - `none`:        no usable matching turn (no matching role, or only entries
 *                  skipped for missing/unknown content); `text` is ''
 *
 * The backward chunk walk needs the distinction: `synthesized`/`blank` from the
 * NEWEST chunk that holds a usable matching turn is the fallback a whole-file read
 * would return, so it is latched there and never replaced by an older chunk's
 * tool description; `none` says nothing about the file and is skipped.
 */
export interface LastMessageHit {
  kind: 'text' | 'synthesized' | 'blank' | 'none';
  text: string;
}

export function findLastMessageInJsonl(
  content: string,
  role: 'user' | 'assistant',
  stripSystemReminders: boolean
): LastMessageHit {
  return findLastMessageInChunk(content, role, stripSystemReminders, { parts: [] }, true);
}

function findLastMessageInChunk(
  content: string,
  role: 'user' | 'assistant',
  stripSystemReminders: boolean,
  kimiStep: KimiAssistantStep,
  isFirstChunkOfFile: boolean,
  turn?: { reachedPrompt: boolean },
): LastMessageHit {
  let lastEmptyText: string | null = null;
  let lastEmptyKind: 'synthesized' | 'blank' = 'blank';

  const rows = turn ? currentTurnEntries(content, turn) : parseJsonlLinesBackward(content);
  const messages = role === 'assistant'
    ? coalesceKimiAssistantSteps(rows, kimiStep, isFirstChunkOfFile, turn)
    : rows;
  for (const line of messages) {
    const kimiRole = kimiWireRole(line);
    const antigravityRole = typeof line.type === 'string'
      ? ANTIGRAVITY_TYPE_TO_ROLE[line.type]
      : undefined;
    const lineRole = kimiRole ?? antigravityRole ?? line.type ?? line.role;
    if (lineRole !== role) continue;

    let text: string;
    let msgContent: unknown;
    if (kimiRole !== undefined) {
      text = kimiWireText(line, role);
    } else {
      // Antigravity nodes carry text at the top level; Claude/Cursor nest it under
      // `message.content`. A tool-only PLANNER_RESPONSE omits `content` and
      // carries `tool_calls` instead, so synthesize a fallback description when
      // no text turn exists.
      msgContent = antigravityRole !== undefined ? line.content : line.message?.content;
      if (msgContent === undefined || msgContent === null) {
        if (antigravityRole === 'assistant' && lastEmptyText === null && Array.isArray(line.tool_calls)) {
          const toolSummary = synthesizeAntigravityToolDescription(line.tool_calls);
          if (toolSummary) {
            lastEmptyText = toolSummary;
            lastEmptyKind = 'synthesized';
          }
        }
        continue;
      }

      // Unknown content shape (number, plain object, etc.) — skip rather than
      // throw. A single weird line should not crash the entire summary pipeline;
      // we already tolerate malformed JSONL in parseJsonlLinesBackward, and this
      // is the same class of defensive forward compat (CodeRabbit / Greptile
      // review on PR #2282).
      const extracted = contentToText(msgContent);
      if (extracted === null) continue;
      text = extracted;
    }

    if (stripSystemReminders) {
      text = stripSystemReminderBlocks(text);
      text = text.replace(/\n{3,}/g, '\n\n').trim();
    }

    if (text && text.trim()) {
      return { kind: 'text', text };
    }
    // Remember the first (most recent) empty-text turn as a fallback so the
    // caller can still distinguish "no matching role" from "matching role but
    // tool-only turns" if every later turn is empty.
    if (lastEmptyText === null) {
      lastEmptyText = text;
      // If this turn was tool-only, synthesize a description as a last resort
      // so the summarizer has something rather than silently skipping the session.
      if (!lastEmptyText.trim() && Array.isArray(msgContent)) {
        const toolSummary = synthesizeToolDescription(msgContent);
        if (toolSummary) {
          lastEmptyText = toolSummary;
          lastEmptyKind = 'synthesized';
        }
      }
    }
  }

  if (lastEmptyText === null) {
    return { kind: 'none', text: '' };
  }
  return { kind: lastEmptyKind, text: lastEmptyText };
}

/**
 * Extract the model id the OBSERVED session is running from its transcript.
 *
 * Every assistant entry in a Claude Code / Cursor transcript carries
 * `message.model` (e.g. `"claude-fable-5-1"`), and Antigravity CLI stamps
 * top-level `model` on `PLANNER_RESPONSE` entries. We scan backwards so the
 * value reflects the most recent turn — this covers mid-session `/model`
 * switches.
 *
 * This is the observed-session model (what the user's IDE is running), NOT the
 * observer model claude-mem uses to write observations.
 */
export function extractLastAssistantModel(
  transcriptPath: string,
  tailOptions?: TranscriptTailOptions
): string | undefined {
  // Silent on a missing path: the model is telemetry, and the Stop handler
  // already decided whether the transcript matters for the summary itself.
  if (!transcriptPath || !existsSync(transcriptPath)) return undefined;
  return scanTranscriptBackward(
    transcriptPath,
    (chunkText) => extractLastAssistantModelFromJsonl(chunkText),
    tailOptions
  );
}

export function extractLastAssistantModelFromJsonl(content: string): string | undefined {
  return findLastAssistantModel(parseJsonlLinesBackward(content));
}

function findLastAssistantModel(entries: Iterable<any>): string | undefined {
  for (const line of entries) {
    const antigravityRole = typeof line.type === 'string'
      ? ANTIGRAVITY_TYPE_TO_ROLE[line.type]
      : undefined;
    if (antigravityRole === 'assistant') {
      if (typeof line.model === 'string' && line.model) return line.model;
      continue;
    }
    if ((line.type ?? line.role) !== 'assistant') continue;
    const model = line.message?.model;
    if (typeof model === 'string' && model) return model;
  }
  return undefined;
}
