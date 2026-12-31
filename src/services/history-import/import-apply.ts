// SPDX-License-Identifier: Apache-2.0
/**
 * `claude-mem import chats`: reading the chats, and applying them in the
 * running local worker.
 *
 * Applying sends each turn to the person's own Claude-Mem observer: the
 * provider and model in settings, through the same one-request path TITANS
 * and an applied history replay use (observer-replay.ts). Nothing here picks a
 * provider of its own. Ollama answers only when someone chose it as their
 * observer. Each request is one send with no retry; the observer's off switch,
 * an unhealthy observer and a quota cooldown stop the run before its first
 * request and between requests. Memory tags (<private> and the rest) are
 * removed from every turn before it is read (replay.ts).
 */
import { resolve, isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { isProjectExcluded } from '../../utils/project-filter.js';
import { ModeManager } from '../domain/ModeManager.js';
import type { SessionStore } from '../sqlite/SessionStore.js';
import type { ObserverHealthState } from '../../shared/observer-health.js';
import type { ConversationObserverCall } from '../worker/conversation-observation.js';
import { DreamError } from './dynamic-observation.js';
import { replayObserver, replayUnavailable } from './observer-replay.js';
import { ChatImportError, IncompleteObserverOutputError, conversationKey, replayHistoricalChats, type ChatObserver } from './replay.js';

export { ChatImportError };
import { readChatExports } from './sources.js';
import { HistoryReplayStore } from './store.js';
import { readWorkspaceChats } from './workspace.js';

export const IMPORT_HELP = [
  'claude-mem import chats (--workspace | <export file or folder> [--project <fallback>]) [--apply] [--limit <new turns>] [--proof]',
  '--workspace finds Claude Code and Codex chats for the current working directory.',
  'Preview the last 30 days without inference or database writes. --apply generates dated observations in the local Claude-Mem database.',
  'Applying runs in the local worker on your Claude-Mem observer (the provider and model in your settings). Each turn is one observer request, billed like any other observer call.',
  'Saved observations follow your existing Cloud Sync settings. Completed turns are reused when you rerun. --proof prints local observation IDs, source message IDs, dates and projects.',
].join('\n');

export interface ImportRequest {
  args: string[];
  /** The caller's working directory: --workspace reads its chats and an export path resolves against it. */
  cwd: string;
}

export function parseImportArgs(args: string[]) {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: {
      help: { type: 'boolean', short: 'h' }, apply: { type: 'boolean' }, proof: { type: 'boolean' },
      workspace: { type: 'boolean' }, project: { type: 'string' }, limit: { type: 'string' },
    } });
  } catch {
    throw new ChatImportError(IMPORT_HELP);
  }
  const { values, positionals } = parsed;
  if (values.help) return { help: true as const, values, positionals, limit: Infinity };
  if (positionals.length !== (values.workspace ? 0 : 1)) throw new ChatImportError(IMPORT_HELP);
  if (values.workspace && values.project !== undefined) {
    throw new ChatImportError('--project is a fallback for exported chats. Use --workspace on its own for this directory.');
  }
  const limit = values.limit === undefined ? Infinity : Number(values.limit);
  if (values.limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new ChatImportError('--limit must be a positive integer.');
  return { help: false as const, values, positionals, limit };
}

/** Reads the chats a request names, after the same exclusion checks the CLI makes. */
export async function readImportHistory(request: ImportRequest, settings: SettingsDefaults) {
  if (!isAbsolute(request.cwd)) throw new ChatImportError('Run import chats from a local directory.');
  const parsed = parseImportArgs(request.args);
  const { values, positionals } = parsed;
  const input = values.workspace ? request.cwd : resolve(request.cwd, positionals[0]);
  const excluded = settings.CLAUDE_MEM_EXCLUDED_PROJECTS;
  if (isProjectExcluded(input, excluded) || isProjectExcluded(request.cwd, excluded)) {
    throw new ChatImportError('This folder is excluded by CLAUDE_MEM_EXCLUDED_PROJECTS.');
  }
  const history = values.workspace ? await readWorkspaceChats(input) : await readChatExports(input, { project: values.project });
  return { parsed, history, excluded };
}

export function summarizeHistory(history: Awaited<ReturnType<typeof readImportHistory>>['history']) {
  const lines: string[] = [];
  const { chats, skipped } = history;
  if ('unreadable' in history && history.unreadable) lines.push(`${history.unreadable} history files could not be read.`);
  if ('compressedSkipped' in history && history.compressedSkipped) lines.push(`${history.compressedSkipped} compressed session files skipped.`);
  const turns = chats.reduce((sum, chat) => sum + chat.messages.length, 0);
  const conversations = new Set(chats.map(conversationKey));
  const projects = new Set(chats.map(chat => {
    // Both native clients can refer to the same cwd. Provider export IDs are scoped to their provider.
    const namespace = chat.source === 'claude-code' || chat.source === 'codex' ? 'workspace' : chat.source;
    return JSON.stringify([namespace, chat.projectId ?? chat.project]);
  }));
  lines.push(`${conversations.size} chats across ${projects.size} projects; ${turns} dated turns in the last 30 days. ${skipped} source records skipped.`);
  if (turns) {
    // Both readers return messages ordered by source time within each project.
    let earliest = Infinity;
    let latest = -Infinity;
    for (const { messages } of chats) {
      if (!messages.length) continue;
      earliest = Math.min(earliest, messages[0].timestampMs);
      latest = Math.max(latest, messages[messages.length - 1].timestampMs);
    }
    lines.push(`Source messages span ${new Date(earliest).toISOString()} to ${new Date(latest).toISOString()}.`);
  }
  return { lines, turns };
}

export interface ApplyImportDeps {
  store: SessionStore;
  settings: () => SettingsDefaults;
  /** The worker's configured observer (SessionManager.getConversationObserver). */
  configured: () => ConversationObserverCall | null | undefined;
  readHealth: () => ObserverHealthState | null;
  /** One line of the report, as the CLI prints it. */
  emit: (line: string) => void;
  /** The caller went away: stop before the next request. */
  cancelled?: () => boolean;
}

/** Runs in the worker. Returns the exit code the CLI should use. */
export async function applyHistoricalChatImport(request: ImportRequest, deps: ApplyImportDeps): Promise<number> {
  const settings = deps.settings();
  const { parsed, history, excluded } = await readImportHistory(request, settings);
  const { values, limit } = parsed;
  if (!values.apply) throw new ChatImportError('Only an applied import runs in the worker.');
  if (!history.chats.length) {
    deps.emit('No dated turns to import.');
    return 0;
  }
  const mode = ModeManager.getInstance().resolveMode(settings.CLAUDE_MEM_MODE);
  const store = new HistoryReplayStore(deps.store);
  const replayDeps = {
    db: () => deps.store.db, configured: deps.configured, settings: deps.settings, readHealth: deps.readHealth,
  };
  const observerFor = replayObserver(replayDeps, { reply: 'text' });
  let announced = false;
  const reportedIds = new Set<number>();
  const result = await replayHistoricalChats(history.chats, store, async unit => {
    if (deps.cancelled?.()) throw new ChatImportError('Import cancelled. Completed turns are kept; rerun to continue.');
    // Checked before the turn's session is opened, so a paused observer leaves nothing behind.
    const blocked = replayUnavailable(replayDeps);
    if (blocked) throw new DreamError(blocked);
    if (!deps.configured()) throw new ChatImportError('Your Claude-Mem observer is not ready yet. Try again once the worker has started.');
    const sessionDbId = store.anchor(unit);
    if (sessionDbId === null) return null;
    const observer = await observerFor({ sessionDbId, promptNumber: 0 });
    const guarded: ChatObserver = {
      get model() { return observer.model; },
      get provider() { return observer.provider; },
      async observe(system, evidence, format, onUsage) {
        try {
          return await observer.observe(system, evidence, format, onUsage);
        } catch (error) {
          if (error instanceof IncompleteObserverOutputError || error instanceof DreamError) throw error;
          // Provider errors can hold transcript text. Do not pass them on.
          throw new ChatImportError('Your Claude-Mem observer request failed. Completed turns are kept; rerun to continue.');
        }
      },
    };
    if (!announced) {
      announced = true;
      deps.emit('Replaying transcript turns on your Claude-Mem observer.');
    }
    return guarded;
  }, mode, limit, (unit, receipt) => {
    if (!values.proof) return;
    for (const id of receipt.ids) {
      if (reportedIds.has(id)) continue;
      reportedIds.add(id);
      deps.emit(JSON.stringify({
        observationId: id, occurredAt: new Date(unit.at).toISOString(), project: unit.project,
        source: unit.source, messageId: unit.messageId,
      }));
    }
  }, excluded);
  deps.emit(`${result.stored} new observations, ${result.existing} previously processed turns, ${result.skipped} turns without a new observation; ${result.calls} observer requests.`);
  let exitCode = 0;
  if (result.unverified) {
    deps.emit(`Partial import. ${result.unverified} turns lacked a verified observation and remain retryable. Rerun to fill the gaps.`);
    exitCode = 2;
  }
  if (result.limited) deps.emit('Reached --limit. Rerun to continue from the next unprocessed turn.');
  return exitCode;
}
