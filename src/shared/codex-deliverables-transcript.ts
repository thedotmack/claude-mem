import { CODEX_IMPORTED_TURN_PREFIX, CODEX_INJECTED_PREFIXES } from './codex-rollout.js';
import type { TranscriptFileActivity, TranscriptFileWrite } from './deliverables-transcript.js';
import { scanMediaFields } from './media-ingress.js';
import { createHash } from 'node:crypto';
import { isToolSkipped } from './is-tool-skipped.js';
import { WORK_STATE_WRITE_TOOL } from './work-state-tool.js';
import { isPlainRecord } from './native-image-shapes.js';
import { isPublicationTool, productsFromToolUse } from '../services/work-view/work-product.mjs';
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

/** Only links in the final answer count as offered output. The collector separately verifies file type, workspace and disk. */
export function finalAnswerPaths(text: string): string[] {
  const paths: string[] = [];
  const visible = stripMemoryTags(text).replace(/(^|\n)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n\2(?:\n|$)|$)/g, '\n');
  const links = /\[[^\]\n]+\]\(\s*/g;
  while (links.exec(visible) !== null) {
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

function decoded(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}

function failed(result: unknown): boolean {
  return isPlainRecord(result) && (result.isError === true || result.is_error === true || result.error != null
    || result.Err != null || result.status === 'failed' || result.status === 'awaiting_user_submission');
}

function receiptParts(raw: unknown): unknown[] {
  const result = decoded(raw);
  if (failed(result)) return [];
  const blocks = Array.isArray(result) ? result : isPlainRecord(result) && Array.isArray(result.content) ? result.content : [];
  const parts = blocks.map(block => isPlainRecord(block) && ['input_text','text'].includes(String(block.type))
    ? decoded(block.text) : block);
  if (isPlainRecord(result) && result.structuredContent != null) parts.unshift(result.structuredContent);
  if (parts.some(failed)) return [];
  return parts.length ? parts : [result];
}

function imageTool(name: string): boolean {
  return /(?:^|__|\.)(?:imagegen|image_generation|image_generation_call|generate_images?)$/i.test(name);
}

/** Reduce confirmed output receipts inside their originating public prompt. */
export function extractCodexFileActivity(
  lines: string[], currentTurnOnly: boolean, privatePrompt: (value: string) => boolean, expectedTurnId?: string,
  hookAnswer?: { text: string; at: number }, skipTools?: string,
): TranscriptFileActivity {
  const writes = new Map<string, TranscriptFileWrite>();
  const previous = new Map<string, TranscriptFileWrite>();
  const calls = new Map<string, { name: string; args: unknown }>();
  const finished = new Set<string>();
  const workStateWrites: TranscriptFileActivity['workStateWrites'] = [];
  const publications: NonNullable<TranscriptFileActivity['publications']> = [];
  const attachments: NonNullable<TranscriptFileActivity['attachments']> = [];
  let promptSeen = false;
  let privateTurn = false;
  let imported = false;
  let turnId: string | undefined;
  let forkThread: string | undefined;

  const nextTurn = () => {
    if (!currentTurnOnly && promptSeen && !privateTurn && !imported) {
      for (const [path, write] of writes) previous.set(path, write);
    }
    writes.clear();
    calls.clear();
    finished.clear();
    if (currentTurnOnly) {
      publications.length = 0;
      attachments.length = 0;
      workStateWrites.length = 0;
    }
    promptSeen = false;
    privateTurn = false;
  };
  const add = (paths: string[], name: string, callId: string | null, at: number) => {
    if (!promptSeen || privateTurn || imported || isToolSkipped(name,skipTools)) return;
    for (const path of paths) writes.set(path, { path, toolName: name, toolUseId: callId, occurredAtEpoch: at });
  };

  const begin = (id: string, name: string, args: unknown, native: string) => {
    calls.delete(id);
    const nativeName = native.startsWith('mcp__') ? native.split('__').at(-1) : native.replace(/^functions\./,'');
    if (finished.has(id) || isToolSkipped(name,skipTools,nativeName)) return;
    if (name === 'apply_patch' || name === 'functions.apply_patch' || WORK_STATE_WRITE_TOOL.test(name)
        || isPublicationTool(name) || imageTool(name)) calls.set(id,{name,args:decoded(args)});
  };

  const addImages = (content: unknown, id: string, at: number) => {
    for (const media of scanMediaFields(undefined,content,'capture').candidates) {
      if (media.encoded) attachments.push({media,toolUseId:id,occurredAtEpoch:at});
    }
  };

  const complete = (id: string, raw: unknown, at: number) => {
    const call = calls.get(id);
    if (!call) return;
    calls.delete(id);
    finished.add(id);
    const {name,args} = call;
    if (name === 'apply_patch' || name === 'functions.apply_patch') {
      add(patchOutputPaths(raw),'apply_patch',id,at);
      return;
    }
    const parts = receiptParts(raw);
    if (WORK_STATE_WRITE_TOOL.test(name) && isPlainRecord(args) && typeof args.list === 'string') {
      const list = args.list.trim();
      // The worker returns HTTP 200 for excluded projects, with an explicit "Not saved" reply.
      if (!list || !parts.some(part => typeof part === 'string' && part.startsWith(`Saved to "${list}" in `))) return;
      const fields = Array.isArray(args.items) ? args.items : [args.fields];
      for (const row of fields) if (isPlainRecord(row)) workStateWrites.push({list,fields:row,toolUseId:id,occurredAtEpoch:at});
    } else if (isPublicationTool(name)) {
      for (const part of parts) {
        const product = productsFromToolUse({tool_name:name,tool_input:args,tool_response:part}).find(value => value.url);
        if (product?.url) {
          publications.push({url:product.url,title:product.title,toolUseId:id,occurredAtEpoch:at});
          break;
        }
      }
    } else if (imageTool(name)) {
      // Responses API function results encode returned images as input_image data URLs.
      const content = parts.map(part => isPlainRecord(part) && part.type === 'input_image' && typeof part.image_url === 'string'
        ? {type:'image_url',image_url:{url:part.image_url}} : part);
      addImages(content,id,at);
    }
  };

  for (const line of lines) {
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    const item = record?.payload;
    if (!item || typeof item !== 'object') continue;
    if (record.type === 'session_meta' && item.forked_from_id && typeof item.id === 'string') forkThread = item.id;
    if (forkThread) {
      if (record.type === 'event_msg' && item.type === 'thread_settings_applied' && item.thread_id === forkThread) forkThread = undefined;
      continue;
    }
    if ((record.type === 'event_msg' && item.type === 'task_started') || record.type === 'turn_context') {
      if (typeof item.turn_id === 'string' && item.turn_id !== turnId) {
        nextTurn();
        turnId = item.turn_id;
        imported = item.turn_id.startsWith(CODEX_IMPORTED_TURN_PREFIX);
      }
      continue;
    }
    if (typeof item.turn_id === 'string' && item.turn_id.startsWith(CODEX_IMPORTED_TURN_PREFIX)) {
      imported = true;
      nextTurn();
    }
    if (imported || (expectedTurnId !== undefined && turnId !== expectedTurnId)) continue;
    const epoch = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
    const at = Number.isFinite(epoch) ? epoch : 0;
    if (typeof item.turn_id === 'string' && turnId && item.turn_id !== turnId) continue;
    if (record.type === 'event_msg' && item.type === 'task_complete' && typeof item.last_agent_message === 'string') {
      add(finalAnswerPaths(item.last_agent_message), 'final_answer', null, at);
      continue;
    }
    if (record.type === 'event_msg' && promptSeen && !privateTurn && typeof item.call_id === 'string') {
      const invocation = item.invocation;
      if (item.type === 'mcp_tool_call_begin' && typeof invocation?.tool === 'string' && typeof invocation.server === 'string') {
        begin(item.call_id,`mcp__${invocation.server}__${invocation.tool}`,invocation.arguments,invocation.tool);
      } else if (item.type === 'mcp_tool_call_end') {
        complete(item.call_id,item.result?.Ok,at);
      }
    }
    if (record.type !== 'response_item') continue;
    if (item.type === 'message' && Array.isArray(item.content)) {
      if (item.role === 'user') {
        const inputs = item.content.flatMap((part: { type?: string; text?: string } | null) =>
          part?.type === 'input_text' && typeof part.text === 'string' && !CODEX_INJECTED_PREFIXES.some(prefix => part.text!.trimStart().startsWith(prefix))
            ? [part.text] : []);
        const text = inputs.join('\n').trim();
        if (text || item.content.some((part: { type?: string } | null) => part?.type === 'input_image')) {
          nextTurn();
          promptSeen = true;
          privateTurn = privatePrompt(text);
        }
      } else if (item.role === 'assistant' && item.phase === 'final_answer') {
        for (const part of item.content) if (part?.type === 'output_text' && typeof part.text === 'string') {
          add(finalAnswerPaths(part.text), 'final_answer', null, at);
        }
      }
      continue;
    }
    if (!promptSeen || privateTurn) continue;
    if (item.type === 'image_generation_call' && item.status === 'completed' && typeof item.result === 'string' && item.result
        && !isToolSkipped('image_generation_call',skipTools,'image_generation')) {
      // The Responses API permits a missing generation ID. The digest keeps such a receipt stable on duplicate Stop.
      const id = typeof item.id === 'string' && item.id ? item.id : 'image-' + createHash('sha256').update(item.result).digest('hex');
      if (finished.has(id)) continue;
      finished.add(id);
      const mimeType = item.result.startsWith('/9j/') ? 'image/jpeg' : item.result.startsWith('UklGR') ? 'image/webp' : 'image/png';
      addImages([{type:'image',mimeType,data:item.result}],id,at);
      continue;
    }
    if (typeof item.call_id !== 'string') continue;
    if ((item.type === 'custom_tool_call' || item.type === 'function_call') && typeof item.name === 'string') {
      const namespace = item.namespace;
      const name = typeof namespace === 'string' && namespace.startsWith('mcp__') && !item.name.startsWith('mcp__')
        ? namespace + '__' + item.name : namespace === 'functions' && item.name === 'apply_patch' ? 'functions.apply_patch' : item.name;
      begin(item.call_id,name,item.arguments ?? item.input,item.name);
    } else if (item.type === 'custom_tool_call_output' || item.type === 'function_call_output') {
      complete(item.call_id,item.output,at);
    }
  }
  if (expectedTurnId && turnId === expectedTurnId && hookAnswer) {
    // Prefer the native event timestamp when both the persisted answer and the Stop named the same file.
    add(finalAnswerPaths(hookAnswer.text).filter(path => !writes.has(path)), 'final_answer', null, hookAnswer.at);
  }
  for (const [path, write] of writes) previous.set(path, write);
  return { writes: [...previous.values()], workStateWrites, ...(publications.length ? {publications} : {}), ...(attachments.length ? {attachments} : {}), promptSeen, privateTurn };
}
