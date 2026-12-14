import type { MediaErrorCode } from './media-contract.js';
import { isToolSkipped } from './is-tool-skipped.js';
import { existsSync } from 'fs';
import { extractCodexFileActivity, finalAnswerPaths } from './codex-deliverables-transcript.js';
import { readTranscriptTail } from './advisor-transcript.js';
import { stripMemoryTags, stripSystemReminderBlocks } from '../utils/tag-stripping.js';
import { productsFromToolUse, isPublicationTool } from '../services/work-view/work-product.mjs';
import { scanMediaFields, type MediaCandidate } from './media-ingress.js';
import { WORK_STATE_WRITE_TOOL } from './work-state-tool.js';

/**
 * What a Claude Code transcript says the agent made this turn: the files its
 * Write / Edit / NotebookEdit calls touched, the work-state writes that may
 * attach a work product, and whether the prompt that started the turn was
 * private. The Stop hook reads these to find the turn's deliverables
 * (src/cli/deliverables-capture.ts).
 *
 * Same shape as the advisor scan (advisor-transcript.ts): assistant entries
 * carry `tool_use` content blocks `{ id, name, input }`; the following user
 * entry carries the paired `tool_result` block, `is_error: true` when the
 * call failed. A failed write made no file, so it is dropped.
 */

/**
 * The first read's bound, the same as ADVISOR_SCAN_TAIL_BYTES and for the same
 * reason: the scan runs on every Stop and a turn's calls sit at the end of the
 * file. A turn longer than this is read further back, the tail doubling until
 * its prompt is in view (extractTranscriptFileActivity), because the prompt
 * decides whether the turn is private.
 */
export const DELIVERABLE_SCAN_TAIL_BYTES = 2 * 1024 * 1024;

export function isDeliverablesCaptureEnabled(value: string | undefined): boolean {
  return String(value ?? '').trim().toLowerCase() !== 'false';
}

/** Tools whose call names the file they wrote: `file_path` (Write, Edit, MultiEdit) or `notebook_path` (NotebookEdit). */
const FILE_WRITING_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
export type ReturnedImage = MediaCandidate & { failureCode?: MediaErrorCode };
export function returnedImages(toolName: string, response: unknown): ReturnedImage[] {
  if (/^(read|read_file|view_image|open_image|view_file)$/i.test(toolName)) return [];
  const rejected: ReturnedImage[] = [];
  const result = scanMediaFields(undefined, response, 'capture', (media, failureCode) => rejected.push({...media, failureCode}));
  return [...result.candidates.filter(media => !!media.encoded), ...rejected];
}

export interface TranscriptFileWrite {
  path: string;
  toolName: string;
  /** A final-answer attachment has a message, but no tool invocation. */
  toolUseId: string | null;
  occurredAtEpoch: number;
}

export interface TranscriptWorkStateWrite {
  list: string | null;
  fields: Record<string, unknown>;
  toolUseId: string;
  occurredAtEpoch: number;
}

export interface TranscriptFileActivity {
  /** Main-thread human turn observed in the original Claude session transcript. */
  nativeOwnerPromptId?: string;
  publications?: Array<{ url: string; title: string; toolUseId: string; occurredAtEpoch: number }>;
  attachments?: Array<{ media: ReturnedImage; toolUseId: string; occurredAtEpoch: number }>;
  /** One entry per path, the last write to it. */
  writes: TranscriptFileWrite[];
  workStateWrites: TranscriptWorkStateWrite[];
  /** True when the prompt that started the scan's last turn was in the text read; false when the read began after it. */
  promptSeen: boolean;
  /** True when that prompt was entirely <private>: the turn leaves no copy and no record (isPrivatePrompt). */
  privateTurn: boolean;
}

export interface ExtractFileActivityOptions {
  /** Only the transcript's final turn (after the last user prompt). The Stop hook runs once per turn, so each turn is scanned once. */
  currentTurnOnly?: boolean;
  /** When a Codex Stop names a turn, require the matching native rollout boundary. */
  codexTurnId?: string;
  /** The paired Stop payload can contain the final answer before Codex flushes that message to its rollout. */
  codexFinalAnswer?: { text: string; at: number };
  /** Native Stop's final answer must also be the last public transcript message. */
  claudeFinalAnswer?: {sessionId:string; text:string};
  maxTailBytes?: number;
  skipTools?: string;
  /**
   * Read entries marked `isSidechain` too. A session's transcript marks what
   * its subagents did that way, and Stop leaves those to SubagentStop; a
   * subagent's own transcript marks every entry that way, so SubagentStop
   * sets this when it scans the finished subagent's file.
   */
  includeSidechain?: boolean;
  /** A native child transcript belongs to just this agent in this session. */
  childLaunch?: {sessionId:string; agentId:string; at:number};
}

const NO_ACTIVITY: TranscriptFileActivity = { writes: [], workStateWrites: [], promptSeen: false, privateTurn: false };

/**
 * A prompt that is entirely <private> (or other memory tags) marks a private
 * turn: the same test the worker applies to the prompt it stores
 * (prompt-storage.ts), after which observations and summaries for the turn are
 * skipped (PrivacyCheckValidator). A prompt with a private section and other
 * text is not private as a whole.
 */
export function isPrivatePrompt(text: string): boolean {
  return text.trim() !== '' && stripMemoryTags(text).trim() === '';
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((block): block is { type: 'text'; text: string } =>
      !!block && typeof block === 'object' && (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string')
    .map(block => block.text)
    .join('\n');
}

function parseEpoch(timestamp: unknown): number | null {
  if (typeof timestamp !== 'string') return null;
  const ms = Date.parse(timestamp);
  return Number.isFinite(ms) ? ms : null;
}

export function extractTranscriptFileActivity(transcriptPath: string, options: ExtractFileActivityOptions = {}): TranscriptFileActivity {
  if (!transcriptPath || !existsSync(transcriptPath)) return NO_ACTIVITY;
  let maxTailBytes = options.maxTailBytes ?? DELIVERABLE_SCAN_TAIL_BYTES;
  for (;;) {
    const { text, startOffset } = readTranscriptTail(transcriptPath, maxTailBytes);
    if (!text.trim()) return NO_ACTIVITY;
    const activity = extractTranscriptFileActivityFromJsonl(text, options);
    // The turn's prompt decides its privacy, so a read that began after the prompt is widened until the prompt is in it or the file is read whole.
    if (startOffset === 0 || (options.currentTurnOnly !== false && activity.promptSeen)) return activity;
    maxTailBytes *= 2;
  }
}

export function extractTranscriptFileActivityFromJsonl(content: string, options: ExtractFileActivityOptions = {}): TranscriptFileActivity {
  const currentTurnOnly = options.currentTurnOnly ?? true;
  const lines = content.split('\n');
  let lastUserLine = 0;
  let lastPrompt = '';
  let nativeOwnerPromptId: string | undefined;
  let offered: TranscriptFileWrite[] = [];
  // Completion belongs to the invocation seen before a result, not just its
  // ID: an interrupted call must not borrow an older result or file version.
  const privateTurns = new Set<number>();
  const publications: NonNullable<TranscriptFileActivity['publications']> = [];
  const attachments: NonNullable<TranscriptFileActivity['attachments']> = [];
  const resultCalls = new Map<string, { name: string; input: unknown; at: number; turn: number }>();
  const invocations = new Map<string, object>();
  const completed = new WeakSet<object>();
  const writes: Array<TranscriptFileWrite & { userTurnLine: number }> = [];
  const workStateWrites: Array<TranscriptWorkStateWrite & { userTurnLine: number }> = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine || !rawLine.trim()) continue;
    // Tolerate truncated or malformed JSONL lines (a crash mid-write, a partial flush): same policy as transcript-parser.ts.
    let entry: any;
    try {
      entry = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (options.childLaunch) {
      if (entry?.type !== 'user' && entry?.type !== 'assistant') continue;
      if (entry.sessionId !== options.childLaunch.sessionId || entry.agentId !== options.childLaunch.agentId
          || entry.isSidechain !== true) return NO_ACTIVITY;
      if (entry.type === 'assistant' && (parseEpoch(entry.timestamp) ?? 0) < options.childLaunch.at) continue;
    }
    if (['session_meta', 'turn_context', 'event_msg', 'response_item'].includes(entry?.type)) {
      return extractCodexFileActivity(lines.slice(i), currentTurnOnly, isPrivatePrompt, options.codexTurnId, options.codexFinalAnswer, options.skipTools);
    }
    if (entry?.isSidechain === true && !options.includeSidechain) continue;

    const entryType = entry?.type ?? entry?.message?.role;
    const msgContent = entry?.message?.content;

    if (entryType === 'user') {
      if (Array.isArray(msgContent)) {
        for (const block of msgContent) {
          if (block && typeof block === 'object' && block.type === 'tool_result' && typeof block.tool_use_id === 'string') {
            const call = resultCalls.get(block.tool_use_id);
            if (call && call.turn > 0 && call.turn === lastUserLine && block.is_error !== true && !privateTurns.has(call.turn)) {
              if (isPublicationTool(call.name)) {
                for (const product of productsFromToolUse({ tool_name: call.name, tool_input: call.input, tool_response: block.content })) {
                  if (product.url) publications.push({ url: product.url, title: product.title, toolUseId: block.tool_use_id, occurredAtEpoch: call.at });
                }
              }
              for (const media of returnedImages(call.name, block.content)) {
                attachments.push({ media, toolUseId: block.tool_use_id, occurredAtEpoch: call.at });
              }
              resultCalls.delete(block.tool_use_id);
            }
            const invocation = invocations.get(block.tool_use_id);
            if (!invocation || !call || call.turn !== lastUserLine) continue;
            if (block.is_error === true) completed.delete(invocation);
            else completed.add(invocation);
          }
        }
      }
      // Process acknowledgements above, but do not let automatic notices replace the user's privacy scope.
      if (entry.isMeta === true) continue;
      const text = stripSystemReminderBlocks(textFromContent(msgContent)).trim();
      // Tool results are user-role records too, but do not start a turn; a prompt with only an image or document does.
      const hasMedia = Array.isArray(msgContent) && msgContent.some(block =>
        block && typeof block === 'object' && (block.type === 'image' || block.type === 'document'));
      if (text || hasMedia) {
        offered = [];
        lastUserLine = i + 1;
        lastPrompt = text;
        nativeOwnerPromptId = options.claudeFinalAnswer && entry.sessionId===options.claudeFinalAnswer.sessionId &&
          entry.origin?.kind==='human' && !entry.isSidechain && ['cli','claude-desktop'].includes(entry.entrypoint) &&
          /^[a-zA-Z0-9_-]{1,128}$/.test(entry.uuid ?? '') ? 'live-claude:'+entry.uuid : undefined;
        if (isPrivatePrompt(text)) privateTurns.add(lastUserLine);
        if (currentTurnOnly) { publications.length = 0; attachments.length = 0; }
      }
      continue;
    }

    if (entryType !== 'assistant') continue;
    offered = [];
    const answer = options.claudeFinalAnswer;
    if (answer && entry.sessionId === answer.sessionId && !entry.isSidechain && lastUserLine && !privateTurns.has(lastUserLine)
        && typeof entry.uuid === 'string' && entry.uuid && textFromContent(msgContent).trim() === answer.text.trim()
        && (!Array.isArray(msgContent) || !msgContent.some(block => block?.type === 'tool_use'))) {
      const at = parseEpoch(entry.timestamp);
      if (at) offered = finalAnswerPaths(answer.text).map(path => ({
        path, toolName:'final_answer', toolUseId:entry.uuid, occurredAtEpoch:at,
      }));
    }
    if (!Array.isArray(msgContent)) continue;
    const occurredAtEpoch = parseEpoch(entry.timestamp) ?? 0;
    for (const block of msgContent) {
      if (!block || typeof block !== 'object' || block.type !== 'tool_use' || typeof block.name !== 'string' || typeof block.id !== 'string') continue;
      if (isToolSkipped(block.name, options.skipTools)) continue;
      const input = block.input && typeof block.input === 'object' ? block.input as Record<string, unknown> : {};
      resultCalls.set(block.id, { name: block.name, input: isPublicationTool(block.name) ? input : null, at: occurredAtEpoch, turn: lastUserLine });
      if (FILE_WRITING_TOOLS.has(block.name)) {
        const path = typeof input.file_path === 'string' ? input.file_path : typeof input.notebook_path === 'string' ? input.notebook_path : null;
        if (path && path.trim()) {
          const write = { path, toolName: block.name, toolUseId: block.id, occurredAtEpoch, userTurnLine: lastUserLine };
          writes.push(write);
          invocations.set(block.id, write);
        }
        continue;
      }
      if (WORK_STATE_WRITE_TOOL.test(block.name)) {
        const fields = input.fields && typeof input.fields === 'object' && !Array.isArray(input.fields) ? input.fields as Record<string, unknown> : null;
        if (!fields) continue;
        const write = { list: typeof input.list === 'string' ? input.list : null, fields, toolUseId: block.id, occurredAtEpoch, userTurnLine: lastUserLine };
        workStateWrites.push(write);
        invocations.set(block.id, write);
      }
    }
  }

  // With only the file's tail read, the turn may have started before it; then no user line was seen
  // (lastUserLine 0) and everything in the tail belongs to the current turn, which the filter keeps.
  const inTurn = <T extends { userTurnLine: number }>(record: T) =>
    (!currentTurnOnly ? !privateTurns.has(record.userTurnLine) && record.userTurnLine > 0 : record.userTurnLine === lastUserLine) && completed.has(record);
  const lastWriteByPath = new Map<string, TranscriptFileWrite>();
  for (const { userTurnLine: _turn, ...write } of writes.filter(inTurn)) lastWriteByPath.set(write.path, write);
  return {
    writes: [...lastWriteByPath.values(), ...offered],
    ...(publications.length ? { publications } : {}),
    ...(attachments.length ? { attachments } : {}),
    workStateWrites: workStateWrites.filter(inTurn).map(({ userTurnLine: _turn, ...write }) => write),
    ...(nativeOwnerPromptId && {nativeOwnerPromptId}),
    promptSeen: lastUserLine > 0,
    privateTurn: isPrivatePrompt(lastPrompt),
  };
}
