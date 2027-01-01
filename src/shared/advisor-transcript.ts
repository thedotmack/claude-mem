// SPDX-License-Identifier: Apache-2.0

import { closeSync, existsSync, fstatSync, openSync, readSync } from 'fs';
import { stripEditorContext, stripSystemReminderBlocks } from '../utils/tag-stripping.js';

/**
 * Extraction of `advisor` tool calls from a Claude Code transcript.
 *
 * The advisor tool is a SERVER-side tool: it never goes through the client
 * tool-execution loop, so PostToolUse hooks never fire for it and it never
 * reaches the observation pipeline. Its only durable trace is in the
 * transcript JSONL, where an assistant entry carries a `server_tool_use`
 * content block (name: 'advisor', id: 'srvtoolu_...', empty input — the tool
 * forwards the whole conversation, it takes no arguments) and a following
 * assistant entry carries the paired `advisor_tool_result` block:
 *
 *   success: { type: 'advisor_tool_result', tool_use_id, content: { type: 'advisor_result', text } }
 *   failure: { type: 'advisor_tool_result', tool_use_id, content: { type: 'advisor_tool_result_error', error_code } }
 *
 * The entry-level `advisorModel` field names the model that served the call
 * (e.g. 'claude-fable-5'). Failed calls carry no advice and are skipped.
 */

/**
 * How much of the transcript's end one Stop-hook scan reads first. The scan
 * runs on every Stop, so reading whole multi-megabyte transcripts would make
 * the hook slower as the session grows (plan-17: hooks stay thin). A turn's
 * advisor calls sit at the end of the file, and only a turn that is longer than
 * this is read further back.
 */
export const ADVISOR_SCAN_TAIL_BYTES = 2 * 1024 * 1024;

export interface TranscriptAdvisorCall {
  /** `srvtoolu_...` id of the server_tool_use block — stable dedup key. */
  toolUseId: string;
  /** Entry-level advisorModel of the call entry (e.g. 'claude-fable-5'). */
  advisorModel: string | null;
  /** Full advice text, verbatim. */
  advice: string;
  /** Timestamp of the call entry (falls back to result-entry time). */
  occurredAtEpoch: number;
  /** Byte offset of the call entry's line in the transcript file. */
  transcriptByteOffset: number;
  /** Text of the user message that started the turn containing the call. */
  lastUserMessage: string | null;
}

interface PendingCall {
  advisorModel: string | null;
  occurredAtEpoch: number;
  transcriptByteOffset: number;
  lastUserMessage: string | null;
  userTurnLine: number;
}

function textFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((c): c is { type: 'text'; text: string } =>
      !!c && typeof c === 'object' && (c as { type?: unknown }).type === 'text' && typeof (c as { text?: unknown }).text === 'string')
    .map(c => c.text)
    .join('\n');
}

function parseEpoch(timestamp: unknown): number | null {
  if (typeof timestamp !== 'string') return null;
  const ms = Date.parse(timestamp);
  return Number.isFinite(ms) ? ms : null;
}

export interface ExtractAdvisorCallsOptions {
  /**
   * Only return calls made during the transcript's final turn (after the last
   * user prompt (text or media)). The Stop hook runs once per turn, so
   * scanning just the turn that ended captures each call exactly once;
   * storage-level dedup on toolUseId is the backstop for re-fired hooks.
   */
  currentTurnOnly?: boolean;
  /** Read this many bytes from the end of the file first; with currentTurnOnly, more when the turn's prompt is not in them. */
  maxTailBytes?: number;
}

/**
 * The last `maxBytes` of a file, starting at a line boundary, and the byte
 * offset where that text starts in the file. Shared with the deliverables
 * scan (deliverables-transcript.ts), which reads the same tail.
 */
export function readTranscriptTail(transcriptPath: string, maxBytes: number): { text: string; startOffset: number } {
  const fd = openSync(transcriptPath, 'r');
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const allocated = Buffer.alloc(size - start);
    let bytesRead = 0;
    while (bytesRead < allocated.length) {
      const count = readSync(fd, allocated, bytesRead, allocated.length - bytesRead, start + bytesRead);
      if (count === 0) break;
      bytesRead += count;
    }
    // A successful read may be short, and the file may shrink after fstat.
    // Decode only actual bytes, after completing the bounded read.
    const buffer = allocated.subarray(0, bytesRead);
    if (start === 0) {
      return { text: buffer.toString('utf-8'), startOffset: 0 };
    }
    // At an exact line boundary the first entry is complete and must survive.
    const precedingByte = Buffer.alloc(1);
    if (readSync(fd, precedingByte, 0, 1, start - 1) === 1 && precedingByte[0] === 0x0a) {
      return { text: buffer.toString('utf-8'), startOffset: start };
    }
    // Drop the partial first line: the scan starts at the next whole entry.
    const firstNewline = buffer.indexOf(0x0a);
    if (firstNewline === -1) {
      return { text: '', startOffset: size };
    }
    return {
      text: buffer.subarray(firstNewline + 1).toString('utf-8'),
      startOffset: start + firstNewline + 1,
    };
  } finally {
    closeSync(fd);
  }
}

export function extractAdvisorCalls(
  transcriptPath: string,
  options: ExtractAdvisorCallsOptions = {}
): TranscriptAdvisorCall[] {
  if (!transcriptPath || !existsSync(transcriptPath)) {
    return [];
  }
  for (let maxTailBytes = options.maxTailBytes ?? ADVISOR_SCAN_TAIL_BYTES; ; maxTailBytes *= 2) {
    const { text, startOffset } = readTranscriptTail(transcriptPath, maxTailBytes);
    const { calls, promptSeen } = scanAdvisorCalls(text, options, startOffset);
    // The turn's prompt decides whether its advice is private, and the turn's calls can start before the tail,
    // so a read that began after the prompt is widened until the prompt is in it or the file is read whole.
    if (promptSeen || startOffset === 0 || !options.currentTurnOnly) return calls;
  }
}

/**
 * `startOffset` is where `content` begins in the transcript file, so the byte
 * offsets reported for each call point into the file even when only its tail
 * was read.
 */
export function extractAdvisorCallsFromJsonl(
  content: string,
  options: ExtractAdvisorCallsOptions = {},
  startOffset = 0
): TranscriptAdvisorCall[] {
  return scanAdvisorCalls(content, options, startOffset).calls;
}

function scanAdvisorCalls(
  content: string,
  options: ExtractAdvisorCallsOptions,
  startOffset: number
): { calls: TranscriptAdvisorCall[]; promptSeen: boolean } {
  const lines = content.split('\n');

  let lastUserMessage: string | null = null;
  let lastUserLine = 0;
  const pending = new Map<string, PendingCall>();
  const completed: Array<{ call: TranscriptAdvisorCall; userTurnLine: number }> = [];

  let lineOffset = startOffset;
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const offsetOfLine = lineOffset;
    lineOffset += Buffer.byteLength(rawLine, 'utf-8') + 1;
    if (!rawLine || !rawLine.trim()) continue;
    // Tolerate truncated/malformed JSONL lines (crash mid-write, partial
    // flush) — same policy as transcript-parser.ts.
    let entry: any;
    try {
      entry = JSON.parse(rawLine);
    } catch {
      continue;
    }
    if (entry?.isSidechain === true) continue;

    const entryType = entry?.type ?? entry?.message?.role;
    const msgContent = entry?.message?.content;

    if (entryType === 'user') {
      // Automatic notices, scheduled prompts and a compaction's summary retain the originating user's turn.
      if (entry.isMeta === true || entry.isCompactSummary === true) continue;
      const text = stripSystemReminderBlocks(textFromContent(msgContent))
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      // Tool results are user-role records too, but do not start a turn.
      // An image/document-only prompt does: it must clear the previous
      // prompt's text and keep currentTurnOnly from replaying old advice.
      const hasMedia = Array.isArray(msgContent) && msgContent.some(block =>
        block && typeof block === 'object' && (block.type === 'image' || block.type === 'document'));
      if (text || hasMedia) {
        lastUserMessage = stripEditorContext(text) || null;
        lastUserLine = i + 1;
      }
      continue;
    }

    if (entryType !== 'assistant' || !Array.isArray(msgContent)) continue;

    for (const block of msgContent) {
      if (!block || typeof block !== 'object') continue;

      if (block.type === 'server_tool_use' && block.name === 'advisor' && typeof block.id === 'string') {
        pending.set(block.id, {
          advisorModel: typeof entry.advisorModel === 'string' ? entry.advisorModel : null,
          occurredAtEpoch: parseEpoch(entry.timestamp) ?? 0,
          transcriptByteOffset: offsetOfLine,
          lastUserMessage,
          userTurnLine: lastUserLine,
        });
        continue;
      }

      if (block.type === 'advisor_tool_result' && typeof block.tool_use_id === 'string') {
        const started = pending.get(block.tool_use_id);
        if (!started) continue;
        pending.delete(block.tool_use_id);

        const result = block.content;
        if (!result || typeof result !== 'object' || result.type !== 'advisor_result') {
          // advisor_tool_result_error (or unknown shape) — no advice to record.
          continue;
        }
        const advice = typeof result.text === 'string' ? result.text.trim() : '';
        if (!advice) continue;

        completed.push({
          call: {
            toolUseId: block.tool_use_id,
            advisorModel: started.advisorModel,
            advice,
            occurredAtEpoch: started.occurredAtEpoch || (parseEpoch(entry.timestamp) ?? Date.now()),
            transcriptByteOffset: started.transcriptByteOffset,
            lastUserMessage: started.lastUserMessage,
          },
          userTurnLine: started.userTurnLine,
        });
      }
    }
  }

  // Without the turn's prompt in `content` no user line was seen (lastUserLine 0)
  // and every call belongs to the current turn, which the filter below keeps.
  return {
    calls: completed
      .filter(c => !options.currentTurnOnly || c.userTurnLine === lastUserLine)
      .map(c => c.call),
    promptSeen: lastUserLine > 0,
  };
}
