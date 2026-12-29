// The Stop hook alone opens the host file. Forward only the eligible, finished
// turn to the local worker, never a path, reasoning blocks or a session dump.
import { readTranscriptTail } from './advisor-transcript.js';
import type { TranscriptEvent, TranscriptTurn } from './archived-turn.js';
import { codexRolloutItems } from './codex-rollout.js';
import { isToolSkipped } from './is-tool-skipped.js';
import { scanMediaFields } from './media-ingress.js';
import { isExplicitMemoryWrite, isRecursiveMemoryTool } from './memory-retrieval-tools.js';
import type { SettingsDefaults } from './SettingsDefaultsManager.js';
import { isShellCommandSkipped, shellCommandOf } from './shell-command-skip.js';
import { WORKER_JSON_BODY_LIMIT_BYTES } from './worker-http-limits.js';
import { getRedactionConfig, redactCredentialReaderResponse } from '../utils/redaction.js';
import { stripEditorContext, stripMemoryTags, stripSystemReminderBlocks } from '../utils/tag-stripping.js';

type Filters = Partial<Pick<SettingsDefaults, 'CLAUDE_MEM_SKIP_TOOLS' | 'CLAUDE_MEM_SKIP_BASH_PATTERNS'
  | 'CLAUDE_MEM_SKIP_BASH_PATTERNS_MATCH_EVERY_SEGMENT'>>;
interface TurnOptions {
  sessionId: string;
  platformSource: 'claude' | 'codex';
  turnId?: string;
  lastAssistantMessage: string;
  settings: Filters;
}

function timestamp(value: unknown): number | undefined {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isSafeInteger(ms) && ms > 0 ? ms : undefined;
}

/** Pair outputs only with calls admitted from THIS prompt. An unmatched
 * result may be from a private, excluded or previous call. */
class Turn {
  readonly events: TranscriptEvent[] = [];
  private readonly calls = new Map<string, { toolName: string; credentialReaderMarker: string | null }>();
  partial = false;

  constructor(private readonly settings: Filters) {}

  message(role: 'user' | 'assistant', raw: string, createdAtEpoch?: number): void {
    const text = stripMemoryTags(raw);
    if (text) this.events.push({ role, text, createdAtEpoch });
    else this.partial = true;
  }

  tool(id: unknown, name: unknown, input: unknown, createdAtEpoch?: number): void {
    if (typeof id !== 'string' || !id || stripMemoryTags(id) !== id) {
      this.partial = true;
      return;
    }
    this.calls.delete(id);
    if (typeof name !== 'string' || !name || stripMemoryTags(name) !== name) {
      this.partial = true;
      return;
    }
    // Codex namespaces built-ins as functions.exec_command on some hosts.
    const toolName = name.replace(/^functions\./, '');
    if (isRecursiveMemoryTool(toolName) || isExplicitMemoryWrite(toolName)
      || isToolSkipped(toolName, this.settings.CLAUDE_MEM_SKIP_TOOLS, name)
      || isShellCommandSkipped(toolName, input, this.settings)) {
      this.partial = true;
      return;
    }
    const text = this.payload(input);
    if (!text) return;
    // The archived turn replaces the live tool record, so it needs the same drop.
    const credentialReaderMarker = redactCredentialReaderResponse(shellCommandOf(toolName, input), getRedactionConfig());
    this.calls.set(id, { toolName, credentialReaderMarker });
    this.events.push({ role: 'tool_use', toolName, toolUseId: id, text, createdAtEpoch });
  }

  result(id: unknown, output: unknown, createdAtEpoch?: number): void {
    const call = typeof id === 'string' && this.calls.get(id);
    if (!call || typeof id !== 'string') {
      this.partial = true;
      return;
    }
    this.calls.delete(id);
    const { toolName, credentialReaderMarker } = call;
    const text = credentialReaderMarker ?? this.payload(output);
    if (text) this.events.push({ role: 'tool_result', toolName, toolUseId: id, text, createdAtEpoch });
  }

  private payload(value: unknown): string {
    // Keep the same image and redaction boundaries as the ordinary tool path.
    const safe = scanMediaFields(value, undefined, 'disabled');
    if (safe.failures.length || safe.walkLimitReached) this.partial = true;
    const text = stripMemoryTags(typeof safe.toolInput === 'string'
      ? safe.toolInput : JSON.stringify(safe.toolInput ?? null));
    if (!text) this.partial = true;
    return text;
  }

  finish(reply: string): TranscriptTurn | undefined {
    if (this.events[0]?.role !== 'user') return;
    // A stale tail must never be attached to a newer Stop. The usual live
    // capture still has its independent prompt, tool and final reply records.
    const last = this.events.at(-1);
    if (last?.role !== 'assistant' || last.text !== reply.trim()) return;
    return { events: this.events, partial: this.partial || this.calls.size !== 0 };
  }
}

// Only a missing boundary justifies widening the scan. Do not keep walking
// back through a session when we already know the current turn is ineligible.
const MORE = Symbol('missing turn boundary');
type Scan = TranscriptTurn | typeof MORE | undefined;

function claudeTurn(lines: string[], options: TurnOptions): Scan {
  const turn = new Turn(options.settings);
  const rows = [];
  // A Claude tool result is a user-role record too. Stop at the most recent
  // actual prompt, including an image-only or fully private one.
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].trim()) continue;
    const row = JSON.parse(lines[i]);
    if (!row || row.isSidechain || row.agentId) continue;
    const role = row.type ?? row.message?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    if (row.message?.role && row.message.role !== role) return;
    if (row.message?.channel === 'analysis' || row.channel === 'analysis') continue;
    if (row.sessionId !== options.sessionId || row.isCompactSummary) return;
    const content = row.message?.content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
    if (!Array.isArray(blocks)) return;
    const at = timestamp(row.timestamp);
    // Automatic notices can carry real tool acknowledgements alongside
    // injected text. The latter is neither a prompt nor a public answer.
    if (row.isMeta) {
      if (role === 'user') rows.push({ role, at, blocks: blocks.filter(block => block?.type === 'tool_result') });
      continue;
    }
    if (role === 'user') {
      const prompt = blocks.flatMap(block => block?.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('\n');
      const hasMedia = blocks.some(block => block?.type === 'image' || block?.type === 'document');
      if (hasMedia || stripSystemReminderBlocks(prompt).trim()) {
        turn.message('user', stripEditorContext(prompt), at);
        if (!turn.events.length) return;
        if (hasMedia) turn.partial = true;
        break;
      }
      if (!blocks.some(block => block?.type === 'tool_result')) return;
    }
    rows.push({ role, at, blocks });
  }
  if (!turn.events.length) return MORE;
  for (const { role, at, blocks } of rows.reverse()) {
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      if (role === 'assistant' && block?.type === 'text' && typeof block.text === 'string') {
        // The Stop answer joins adjacent text blocks before tag stripping.
        const parts = [block.text];
        while (blocks[i + 1]?.type === 'text' && typeof blocks[i + 1].text === 'string') parts.push(blocks[++i].text);
        turn.message('assistant', parts.join('\n'), at);
      } else if (role === 'assistant' && block?.type === 'tool_use') {
        turn.tool(block.id, block.name, block.input, at);
      } else if (role === 'user' && block?.type === 'tool_result') {
        const output = block.is_error ? { is_error: true, content: block.content } : block.content;
        turn.result(block.tool_use_id, output, at);
      } else if (!['thinking', 'redacted_thinking'].includes(block?.type)) {
        turn.partial = true;
      }
    }
  }
  return turn.finish(options.lastAssistantMessage);
}

function codexTurn(lines: string[], options: TurnOptions, offset: number): Scan {
  // A copied parent rollout starts before the child's settings event. Require
  // a matching native turn ID if the beginning of the file is outside the tail.
  if (offset && !options.turnId) return MORE;
  // The general rollout reader tolerates broken lines. A skipped row could
  // hide a prompt boundary, so do not archive a malformed tail.
  let sessionMatched = false;
  let forkThread: string | undefined;
  for (const line of lines) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    if (forkThread) {
      if (row?.type === 'event_msg' && row.payload?.type === 'thread_settings_applied'
        && row.payload.thread_id === forkThread) {
        forkThread = undefined;
      }
      continue;
    }
    if (row?.type === 'session_meta') {
      if (row.payload?.id !== options.sessionId) return offset ? MORE : undefined;
      sessionMatched = true;
      if (row.payload.forked_from_id) forkThread = options.sessionId;
    }
  }
  if (!sessionMatched && !options.turnId) return;
  let turn: Turn | undefined;
  let turnId: string | undefined;
  let finalSeen = false;
  for (const item of codexRolloutItems(lines)) {
    if (item.boundary) {
      turn = undefined;
      finalSeen = false;
      continue;
    }
    turnId = item.turnId;
    const at = timestamp(item.record.timestamp);
    if (item.prompt !== undefined) {
      turn = new Turn(options.settings);
      turn.message('user', item.prompt, at);
      if (Array.isArray(item.item.content) && item.item.content.some((part: { type?: string }) => part?.type === 'input_image')) {
        turn.partial = true;
      }
    }
    if (!turn?.events.length) continue;
    const block = item.item;
    if (item.event === 'task_complete' && item.answer) {
      const last = turn.events.at(-1);
      if (last?.role !== 'assistant' || last.text !== stripMemoryTags(item.answer)) turn.message('assistant', item.answer, at);
      finalSeen = true;
    }
    if (item.record.type !== 'response_item') continue;
    if (block.type === 'message' && block.role === 'assistant'
      && (block.phase == null || block.phase === 'commentary' || block.phase === 'final_answer')
      && (block.channel == null || block.channel === 'commentary' || block.channel === 'final')) {
      const parts = block.content.flatMap((part: {type?: string; text?: unknown}) =>
        part?.type === 'output_text' && typeof part.text === 'string' ? [part.text] : []);
      turn.message('assistant', parts.join('\n'), at);
      if (item.answer || block.channel === 'final') finalSeen = true;
    } else if (block.type === 'function_call' || block.type === 'custom_tool_call') {
      const input = block.type === 'function_call' && typeof block.arguments === 'string'
        ? JSON.parse(block.arguments) : block.input ?? block.arguments;
      turn.tool(block.call_id, block.name, input, at);
    } else if (block.type === 'function_call_output' || block.type === 'custom_tool_call_output') {
      turn.result(block.call_id, block.output, at);
    } else if (block.type !== 'reasoning' && block.type !== 'message') {
      turn.partial = true;
    }
  }
  if (!turn || (options.turnId && !turnId)) return MORE;
  if (options.turnId && turnId !== options.turnId) return;
  // Codex may deliver Stop before it flushes the final message. Only a
  // matching native turn ID can pair that answer with an incomplete rollout.
  const last = turn.events.at(-1);
  if (options.turnId && turn.events.length && !finalSeen
    && (last?.role !== 'assistant' || last.text !== options.lastAssistantMessage)) {
    turn.message('assistant', options.lastAssistantMessage);
    turn.partial = true;
  }
  return turn.finish(options.lastAssistantMessage);
}

/** Most turns fit the first tail. Never read a session-sized file just to
 * produce a payload the local worker cannot accept. */
export function readTurnTranscript(path: string, options: TurnOptions): TranscriptTurn | undefined {
  let bytes = 128 * 1024;
  for (;;) {
    const { text, startOffset } = readTranscriptTail(path, bytes);
    const lines = text.split('\n');
    const turn = options.platformSource === 'codex'
      ? codexTurn(lines, options, startOffset)
      : claudeTurn(lines, options);
    if (turn !== MORE) return turn;
    if (!startOffset || bytes >= WORKER_JSON_BODY_LIMIT_BYTES) return;
    bytes = Math.min(bytes * 4, WORKER_JSON_BODY_LIMIT_BYTES);
  }
}
