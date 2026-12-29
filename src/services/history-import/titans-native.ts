import { createHash } from 'node:crypto';
import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { codexRolloutItems } from '../../shared/codex-rollout.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { isCodexInternalPrompt, isInternalProtocolPayload, stripEditorContext, stripMemoryTags } from '../../utils/tag-stripping.js';
import { claudeConfigDirectory, createClaudeCodeReader, createCodexReader, readLines } from '../prompt-import/readers.js';
import { HOOK_MATCH_WINDOW_MS } from '../prompt-import/setup-scan.js';
import { isStoredPromptTextCut, normalizeStoredPromptText } from '../sqlite/prompt-storage.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import { messageTime, plainTextBlocks, record, string } from './chat-shape.js';
import { unseenReplyText, visibleClaudeRole } from './native-sources.js';
import { scanPace } from './scan-pace.js';

const MAX_BYTES = 256 * 1024 * 1024; // Same decompressed per-file bound as workspace imports.
const directory = (value: unknown) => typeof value === 'string' ? value : ''; // Spaces can be part of a path.
interface Source { path: string; valid: () => boolean }
interface Exchange { userText: string; at: number; id: string; replies: string[]; untagged: boolean; finished: boolean }

// Reject links anywhere below the native profile, including replacements while
// a local model was reading the turn. Don't trust the path from a DB record.
function identity(profile: string, path: string): string | undefined {
  try {
    const file = lstatSync(path, { bigint: true });
    if (file.isFile() && realpathSync(path) === join(realpathSync(profile), relative(profile, path))) {
      return [file.dev, file.ino, file.size, file.ctimeNs, file.mtimeNs].join(':');
    }
  } catch { /* Removed or inaccessible. */ }
}

async function codexSession(path: string) {
  for await (const line of readLines(path, MAX_BYTES)) {
    if (!line.trim()) continue;
    const row = JSON.parse(line);
    const meta = row.payload;
    if (row.type === 'session_meta' && typeof meta?.source === 'string' && meta.source !== 'exec'
      && meta.originator !== 'codex_exec') return string(meta.id);
    break;
  }
}

async function exchanges(path: string, platform: string, session: string, allowed: (cwd: string) => boolean,
  pace: () => Promise<void>) {
  const turns: Exchange[] = [];
  let current: Exchange | undefined;
  let hasOrigins = false;
  function start(text: string, time: unknown, id: unknown, untagged = false) {
    const userText = stripMemoryTags(text);
    const at = messageTime(time);
    current = undefined;
    // A private prompt from VS Code still has its editor context here.
    if (!stripEditorContext(userText) || !Number.isSafeInteger(at) || isInternalProtocolPayload(userText)
      || (platform === 'codex' && isCodexInternalPrompt(userText))) return;
    current = { userText, at, id: string(id), replies: [], untagged, finished: platform !== 'codex' };
    turns.push(current);
  }

  const seenReplies = new Map<string, Set<string>>();
  const rollout: string[] = [];
  let forkThread: string | undefined;
  let cwd = '';
  for await (const line of readLines(path, MAX_BYTES)) {
    await pace();
    if (!line.trim()) continue;
    // A malformed line might be a private prompt boundary. Never bridge it.
    const row = JSON.parse(line);
    if (platform === 'codex') {
      if (forkThread) {
        if (row.type === 'event_msg' && row.payload?.type === 'thread_settings_applied'
          && row.payload.thread_id === forkThread) {
          forkThread = undefined;
        } else {
          continue;
        }
      }
      if (row.type === 'session_meta') {
        if (rollout.length || row.payload?.id !== session) return [];
        cwd = directory(row.payload.cwd);
        if (row.payload.forked_from_id) forkThread = session;
      }
      // Reuse Stop's fork, import, abort, prompt echo and turn-id handling.
      if (row.type === 'response_item' && row.payload?.type !== 'message') continue;
      if (row.type === 'event_msg' && !['task_started', 'task_complete', 'user_message',
        'turn_aborted', 'thread_settings_applied'].includes(row.payload?.type)) continue;
      rollout.push(line);
      continue;
    }

    if (row.type !== 'user' && row.type !== 'assistant') continue;
    const message = record(row.message);
    if (row.isSidechain || row.agentId || row.channel === 'analysis' || message.channel === 'analysis') {
      if (row.type === 'user') current = undefined;
      continue;
    }
    if (row.type === 'user' && row.origin?.kind) hasOrigins = true;
    if (row.sessionId !== session || (message.role && message.role !== row.type) || !allowed(directory(row.cwd))) {
      current = undefined;
      continue;
    }
    const blocks = message.content;
    if (row.type === 'user' && Array.isArray(blocks) && blocks.length &&
      blocks.every(block => block?.type === 'tool_result')) continue;
    const text = typeof blocks === 'string' ? blocks : plainTextBlocks(blocks);
    const role = visibleClaudeRole(row, !!row.origin);
    if (row.type === 'user') {
      // End the previous exchange even for private, non-human and image-only prompts.
      if (current && text.trim().startsWith('[Request interrupted by user')) current.finished = false;
      current = undefined;
      if (role && !/^<(?:command-|local-command-|task-notification>|system-reminder>)/i.test(text.trim())) {
        start(text, row.timestamp, row.uuid, !row.origin?.kind);
      }
    } else if (role && text && current) {
      const id = string(message.id);
      const seen = seenReplies.get(id) ?? new Set<string>();
      if (id) seenReplies.set(id, seen);
      const unseen = unseenReplyText(seen, text.trim());
      if (unseen) current.replies.push(unseen);
    }
  }

  for (const item of codexRolloutItems(rollout)) {
    await pace();
    if (item.boundary) {
      // Older rollouts have no phase, so an aborted reply can look final.
      if ('aborted' in item && current) current.finished = false;
      current = undefined;
      continue;
    }
    if (item.record.type === 'turn_context') {
      cwd = directory(item.item.cwd);
      if (!allowed(cwd)) current = undefined;
    }
    if (item.prompt !== undefined) {
      current = undefined;
      if (allowed(cwd)) start(item.prompt, item.record.timestamp, item.item.id);
    }
    if (!current || (item.item.channel != null && item.item.channel !== 'final' && item.item.channel !== 'commentary')) continue;
    let answer = item.answer;
    if (answer?.trim() || item.event === 'task_complete') current.finished = true;
    if (item.record.type === 'response_item' && item.item.role === 'assistant' && item.item.phase === 'commentary'
      && Array.isArray(item.item.content)) {
      const blocks: unknown[] = item.item.content;
      answer = blocks.map(record).filter(p => p.type === 'output_text').map(p => string(p.text)).join('\n');
    }
    if (answer && answer !== current.replies.at(-1)) current.replies.push(answer);
  }
  // Newer Claude sessions explicitly mark human input. Untagged prompts
  // count only in older sessions with no origin markers at all.
  return hasOrigins ? turns.filter(turn => !turn.untagged) : turns;
}

/** Older installs retained the human ask, but often no reply. Only match a
 * known local prompt, never import new sessions or infer a turn by position. */
export async function* nativeTitansTurns(store: SessionStore, excluded: string, home = homedir(),
  wanted?: ReadonlySet<number>, stop: () => boolean = () => false) {
  const find = store.db.prepare(`SELECT p.id, p.prompt_text, p.native_prompt_hash, p.native_prompt_id,
      p.origin_device_id, p.submitted_by_agent_id,
      EXISTS (SELECT 1 FROM private_prompt_turns WHERE session_db_id=s.id AND prompt_number=p.prompt_number) AS private,
      EXISTS (SELECT 1 FROM transcript_segments WHERE session_db_id=s.id AND prompt_number=p.prompt_number
        AND role='assistant') AS reply,
      EXISTS (SELECT 1 FROM transcript_segments WHERE session_db_id=s.id AND prompt_number=p.prompt_number
        AND role='user') AND NOT EXISTS (SELECT 1 FROM session_summaries WHERE memory_session_id=s.memory_session_id
        AND prompt_number=p.prompt_number) AS possibly_deleted
    FROM sdk_sessions s JOIN user_prompts p ON p.session_db_id=s.id AND p.content_session_id=s.content_session_id
    WHERE s.id=? AND s.content_session_id=? AND s.platform_source=?
      AND p.prompt_text IN (?, ?) AND p.created_at_epoch BETWEEN ? AND ? LIMIT 2`);
  const pace = scanPace();
  for (const reader of [createClaudeCodeReader(), createCodexReader()]) {
    const platform = reader.platformSource;
    const profile = platform === 'claude' ? claudeConfigDirectory(home)
      : resolve(home === homedir() && process.env.CODEX_HOME || join(home, '.codex'));
    const files = new Map<string, Source | null>();
    for (const file of reader.locate(home).sources) {
      await pace();
      if (stop()) return;
      const { path } = file;
      if (!file.holdsPrompts || file.bytes > MAX_BYTES || isProjectExcluded(path, excluded)) continue;
      const stamp = identity(profile, path);
      if (!stamp) continue;
      try {
        const id = platform === 'claude' ? basename(path, '.jsonl') : await codexSession(path);
        if (id) files.set(id, files.has(id) ? null : { path, valid: () => stamp === identity(profile, path) });
      } catch { /* An unreadable header cannot identify a session. */ }
    }
    for (const [id, file] of files) {
      await pace();
      if (stop()) return;
      if (!file || !file.valid()) continue;
      const dbId = store.findSessionDbIdByContentSessionId(id, platform);
      if (dbId == null || (wanted && !wanted.has(dbId))) continue;
      const session = store.getSessionById(dbId);
      if (!session || isProjectExcluded(session.project, excluded)) continue;
      const cwd = store.getSessionCwd(dbId);
      if (cwd && isProjectExcluded(cwd, excluded)) continue;
      const allowed = (dir: string) => isAbsolute(dir) && !isProjectExcluded(dir, excluded)
        && (cwd ? resolve(dir) === resolve(cwd) : basename(dir) === session.project);
      let turns: Exchange[];
      try { turns = await exchanges(file.path, platform, id, allowed, pace); }
      catch { continue; } // A damaged source must not prevent other sessions from being read.

      const match = (turn: Exchange) => {
        if (store.isBeforeSessionDeletion(platform, id, turn.at)) return;
        // Older installs recorded the prompt with VS Code's editor context.
        const spellings = [turn.userText, stripEditorContext(turn.userText)].map(normalizeStoredPromptText);
        const rows = find.all(dbId, id, platform, ...spellings, turn.at - HOOK_MATCH_WINDOW_MS, turn.at + HOOK_MATCH_WINDOW_MS) as
          { id: number; prompt_text: string; native_prompt_hash: string | null; native_prompt_id: string | null; origin_device_id: string | null;
            submitted_by_agent_id: string | null; private: number; reply: number; possibly_deleted: number }[];
        const [p] = rows;
        if (rows.length !== 1 || p.origin_device_id !== null || p.submitted_by_agent_id || p.private || p.reply || p.possibly_deleted) return;
        if (p.native_prompt_id && p.native_prompt_id !== turn.id && p.native_prompt_id !== 'transcript:' + turn.id) return;
        if (p.native_prompt_hash ? p.native_prompt_hash !== createHash('sha256').update(turn.userText).digest('hex')
          : isStoredPromptTextCut(p.prompt_text)) return;
        return p.id;
      };
      // The mapping must be unique in both directions, even if the second
      // native occurrence of an identical prompt has no reply.
      const matches = new Map<number, Exchange | null>();
      for (const turn of turns) {
        await pace();
        const key = match(turn);
        if (key) matches.set(key, matches.has(key) ? null : turn);
      }
      for (const [promptId, turn] of matches) {
        await pace();
        if (!turn) continue;
        // An unfinished turn still counts above, as a second occurrence of its prompt.
        const assistantText = turn.finished ? stripMemoryTags(turn.replies.join('\n')) : '';
        const valid = () => file.valid() && match(turn) === promptId;
        if (assistantText && valid()) yield { promptId, userText: stripEditorContext(turn.userText), assistantText, valid };
      }
    }
  }
}
