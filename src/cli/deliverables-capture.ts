import { nativeStopOutputs } from './native-stop-outputs.js';
import { finalAnswerPaths } from '../shared/codex-deliverables-transcript.js';
// IO discipline (see src/shared/hook-io.ts): runs inside the Stop and
// SubagentStop handlers, so it is PURE toward stdout/stderr: logger.* only,
// never process.stdout.write / console.* / process.exit. Errors are caught by
// the caller and never fail the hook.
import { isProjectExcluded } from '../utils/project-filter.js';
import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'child_process';
import { realpathSync, statSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'path';
import { logger } from '../utils/logger.js';
import { loadFromFileOnce } from '../shared/hook-settings.js';
import { libraryAssetType, protectedLibraryPath, registerLibraryCandidates, type LibraryCandidate } from './library-output-capture.js';
import { extractTranscriptFileActivity, isDeliverablesCaptureEnabled, isPrivatePrompt, returnedImages, type TranscriptWorkStateWrite, type TranscriptFileActivity } from '../shared/deliverables-transcript.js';
export { isDeliverablesCaptureEnabled } from '../shared/deliverables-transcript.js';
import { DELIVERABLE_ERRORS_PER_EVENT } from '../shared/hook-spool.js';
import { fileKind, isWorkProductField, isPublicationTool, productsFromToolUse } from '../services/work-view/work-product.mjs';
import { extractToolErrorQualificationFromToolResponse } from '../shared/tool-error-qualification.js';
import { WORK_STATE_WRITE_TOOL } from '../shared/work-state-tool.js';
import { currentLibraryRequest, hasIdentifiedLibraryTurn, subagentRequest, transcriptLibraryRequest } from './library-request.js';
export { closeLibraryTurn, noteLibraryTurn } from './library-request.js';
import { readTranscriptTail } from '../shared/advisor-transcript.js';
import { contentToText } from '../shared/transcript-parser.js';
import { geminiTypedText, readGeminiMessageLog } from '../shared/gemini-chat.js';
import { geminiAdapter } from './adapters/gemini.js';
import { readContainedFile } from '../services/media/files.js';
import { isToolSkipped } from '../shared/is-tool-skipped.js';
import type { NormalizedHookInput } from './types.js';

/** git answers rev-parse and check-ignore in milliseconds; 5 s bounds a hung git (a stale index lock) so the hook still exits. */
const GIT_TIMEOUT_MS = 5_000;
/** A title from a work-state field, cut like work-product.mjs cuts titles. */
const MAX_TITLE = 140;

/** The kind My Work shows: work-product.mjs's kind for files a person opens, document for text and markdown, otherwise file. */
export function deliverableKind(path: string): string {
  return fileKind(path) ?? (/\.(?:md|markdown|txt|rst)$/i.test(path) ? 'document' : 'file');
}

interface Candidate {
  path: string;
  title: string;
  kind: string;
  declared: boolean;
  list: string | null;
  field: string | null;
  toolUseId: string | null;
  occurredAtEpoch: number;
}

const shortText = (value: unknown): string | null => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) return null;
  // Count and cut whole code points, as deliverables.ts cuts a bucket name: a
  // UTF-16 length counts an astral character twice, and a cut between its two
  // units stores half of one (a lone surrogate) as the last thing in the title.
  const codePoints = [...text];
  return codePoints.length > MAX_TITLE ? `${codePoints.slice(0, MAX_TITLE - 1).join('').trimEnd()}…` : text;
};

/**
 * Where a deliverable may be copied from: the checkout the agent works in and
 * the system temp folders, where the host's scratchpad lives. The same
 * containment as claude-mem's own file tools (resolveWithinWorkspace, #3861),
 * realpath on both sides, so a symlink in the checkout that points outside it
 * is outside. A work_state_write can name any path without a permission
 * prompt; without this, `work_product: ~/.ssh/id_rsa` would land a copy of the
 * key in the bucket. A root that does not exist admits nothing.
 */
export function deliverableRoots(cwd: string): string[] {
  const roots = new Set<string>();
  for (const root of [cwd, tmpdir(), '/tmp']) {
    try { roots.add(realpathSync(root)); } catch { /* not on this machine */ }
  }
  return [...roots];
}

function isWithinRoots(realPath: string, roots: string[]): boolean {
  return roots.some(root => realPath === root || realPath.startsWith(root + sep));
}

function candidatePath(value: unknown, cwd: string): string | null {
  if (typeof value !== 'string') return null;
  const text = value;
  if (!text.trim() || text.includes('\0') || /^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return null;
  const expanded = text.startsWith('~/') ? join(homedir(), text.slice(2)) : text;
  return isAbsolute(expanded) ? expanded : resolve(cwd, expanded);
}

/**
 * A field value as an existing regular file inside one of `roots`: absolute,
 * `~/…`, or relative to the checkout; URLs and plain words are not files. The
 * path is returned as the agent wrote it (the recorded sourcePath), the check
 * is made on what it resolves to.
 */
export function resolveCandidatePath(value: unknown, cwd: string, roots: string[] = deliverableRoots(cwd)): string | null {
  const path = candidatePath(value, cwd);
  if (!path) return null;
  let real: string;
  try {
    real = realpathSync(path);
    if (!statSync(real).isFile()) return null;
  } catch {
    return null;
  }
  if (!isWithinRoots(real, roots)) {
    logger.warn('HOOK', 'A deliverable path is outside the checkout and the temp folders; not copied', { path, resolvesTo: real, roots });
    return null;
  }
  return path;
}

function parseJson(value: string): unknown {
  try { return JSON.parse(value); } catch { return null; }
}

/** The files one work-state write attached. */
export function declaredCandidates(write: TranscriptWorkStateWrite, cwd: string, roots: string[] = deliverableRoots(cwd)): Candidate[] {
  const candidates: Candidate[] = [];
  const base = { declared: true, list: write.list, toolUseId: write.toolUseId, occurredAtEpoch: write.occurredAtEpoch };
  for (const [field, value] of Object.entries(write.fields)) {
    if (isWorkProductField(field)) {
      // Several products arrive as one JSON string (WorkStateRenderer's rule); the agent may also pass a bare path.
      const decoded = typeof value === 'string' && /^\s*[[{]/.test(value) ? parseJson(value) ?? value : value;
      for (const entry of Array.isArray(decoded) ? decoded : [decoded]) {
        const record: Record<string, unknown> = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Record<string, unknown> : { url: entry };
        const path = candidatePath(record.path ?? record.url ?? record.link, cwd);
        if (!path) continue;
        // Attached on purpose: any file counts, whatever its extension.
        candidates.push({ ...base, path, title: shortText(record.title ?? record.name) ?? basename(path), kind: shortText(record.kind) ?? deliverableKind(path), field });
      }
      continue;
    }
    const path = candidatePath(value, cwd);
    if (path && fileKind(path)) candidates.push({ ...base, path, title: basename(path), kind: deliverableKind(path), field });
  }
  return candidates;
}

export interface GitResult {
  /** The exit status; null when git did not run (not installed) or did not finish (killed at GIT_TIMEOUT_MS). */
  status: number | null;
  stdout: string;
  stderr: string;
}
export type GitRunner = (args: string[], cwd: string) => GitResult;

const runGit: GitRunner = (args, cwd) => {
  try {
    const stdout = execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, timeout: GIT_TIMEOUT_MS });
    return { status: 0, stdout, stderr: '' };
  } catch (error: unknown) {
    const failure = error && typeof error === 'object' ? error as { status?: unknown; stderr?: unknown } : {};
    return {
      status: typeof failure.status === 'number' ? failure.status : null,
      stdout: '',
      stderr: typeof failure.stderr === 'string' ? failure.stderr : '',
    };
  }
};

/** Where git places the folder a written file is in: a repository, confirmed outside every repository, or unknown when git could not answer. */
export type RepositoryLookup =
  | { kind: 'repository'; root: string }
  | { kind: 'none' }
  | { kind: 'unknown'; detail: string };

/** Git's one answer that means no repository holds the folder; every other failure (git missing, hung, or refusing a repository it finds dubious) leaves the question open. */
const NOT_A_REPOSITORY = /not a git repository/i;

function lookupRepository(dir: string, git: GitRunner): RepositoryLookup {
  try {
    statSync(dir);
  } catch (error: unknown) {
    return { kind: 'unknown', detail: `the folder cannot be read: ${error instanceof Error ? error.message : String(error)}` };
  }
  const result = git(['rev-parse', '--show-toplevel'], dir);
  const root = result.stdout.trim();
  if (result.status === 0 && root) return { kind: 'repository', root };
  if (result.status === 128 && NOT_A_REPOSITORY.test(result.stderr)) return { kind: 'none' };
  const firstLine = result.stderr.trim().split('\n')[0];
  return {
    kind: 'unknown',
    detail: result.status === null ? 'git did not run or did not finish' : `git exited ${result.status}${firstLine ? `: ${firstLine}` : ''}`,
  };
}

/**
 * A written file is outside the source tree when no repository holds it or
 * the repository ignores it. In a repository and not ignored means source,
 * whether tracked yet or not. When git cannot say — it is missing, hung, or
 * refuses to open the repository — the file is treated as source, so a
 * failed check never copies anything.
 */
export function isOutsideSourceTree(path: string, repositoryCache: Map<string, RepositoryLookup> = new Map(), git: GitRunner = runGit): boolean {
  const dir = dirname(path);
  let lookup = repositoryCache.get(dir);
  if (!lookup) {
    lookup = lookupRepository(dir, git);
    repositoryCache.set(dir, lookup);
    if (lookup.kind === 'unknown') {
      logger.warn('HOOK', 'git could not say whether a folder is in a repository; files written there are left out of the deliverables bucket', { dir, detail: lookup.detail });
    }
  }
  if (lookup.kind === 'none') return true;
  if (lookup.kind === 'unknown') return false;
  const ignored = git(['check-ignore', '-q', '--', path], lookup.root);
  if (ignored.status === 0) return true;
  if (ignored.status === 1) return false;
  logger.warn('HOOK', 'git check-ignore could not tell whether a written file is source; leaving it out of the deliverables bucket', { path, status: ignored.status });
  return false;
}

/**
 * The error list kept to DELIVERABLE_ERRORS_PER_EVENT entries, the last one a
 * count of those cut, so a turn with more failures than that never costs the
 * records of the files that did copy. The hook log names every file.
 */
export function boundedErrors(errors: Array<{ sourcePath: string; error: string }>): Array<{ sourcePath: string; error: string }> {
  if (errors.length <= DELIVERABLE_ERRORS_PER_EVENT) return errors;
  const kept = errors.slice(0, DELIVERABLE_ERRORS_PER_EVENT - 1);
  return [...kept, { sourcePath: '', error: `${errors.length - kept.length} more files were not copied; the hook log names each one` }];
}

export interface CaptureDeliverablesOptions {
  /**
   * SubagentStop: the finished subagent's own transcript, scanned whole and
   * with its sidechain entries (every entry in it is one) for what the
   * subagent made. The session's transcript still decides the turn's privacy.
   */
  subagentTranscriptPath?: string;
}

/** Registers this turn's permitted outputs independently of summary generation. */
export async function captureDeliverables(input: NormalizedHookInput, options: CaptureDeliverablesOptions = {}): Promise<void> {
  const { sessionId, cwd, transcriptPath } = input;
  if (!sessionId || !cwd) return;
  const settings = loadFromFileOnce();
  if (!isDeliverablesCaptureEnabled(process.env.CLAUDE_MEM_DELIVERABLES_ENABLED ?? settings.CLAUDE_MEM_DELIVERABLES_ENABLED)) return;
  if (isProjectExcluded(cwd, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) return;

  if (input.platform === 'kiro' || input.platform === 'atomcode') {
    const evidence = nativeStopOutputs(input, settings.CLAUDE_MEM_SKIP_TOOLS);
    if (evidence) await captureActivity({...input,requestStartedAtEpoch:evidence.started,
      nativeStopReceipt:evidence.receipt,serverLibraryGrant:evidence.receipt.serverGrant},evidence.activity);
    return;
  }
  if (!(options.subagentTranscriptPath ?? transcriptPath)) return;

  if (input.platform === 'gemini' && transcriptPath && !options.subagentTranscriptPath) {
    await captureGeminiOutputs(input, transcriptPath);
    return;
  }

  // The prompt that started the session's current turn decides its privacy, for a subagent's files too: they belong to
  // that turn. A prompt that cannot be read (no session transcript, none in it) decides nothing, and nothing is copied.
  const turn = transcriptPath ? extractTranscriptFileActivity(transcriptPath, {
    skipTools: settings.CLAUDE_MEM_SKIP_TOOLS, currentTurnOnly: true, codexTurnId: input.turnId,
    claudeFinalAnswer: input.platform === 'claude-code' && !options.subagentTranscriptPath && input.lastAssistantMessage
      ? {sessionId, text:input.lastAssistantMessage} : undefined,
    codexFinalAnswer: input.platform === 'codex' && input.lastAssistantMessage
      ? { text: input.lastAssistantMessage, at: Date.now() } : undefined,
  }) : null;
  if (!turn?.promptSeen) {
    logger.debug('HOOK', 'Deliverables are not captured when the turn\'s prompt cannot be read', { sessionId, transcriptPath: transcriptPath ?? null });
    return;
  }
  if (turn.privateTurn) {
    logger.debug('HOOK', 'Deliverables are not captured for a private turn', { sessionId });
    return;
  }
  if (options.subagentTranscriptPath) {
    const grant = subagentRequest(input);
    if (!grant || !input.agentId) return;
    const activity = extractTranscriptFileActivity(options.subagentTranscriptPath, {
      currentTurnOnly:false, includeSidechain:true, skipTools:settings.CLAUDE_MEM_SKIP_TOOLS,
      childLaunch:{sessionId, agentId:input.agentId, at:grant.launchedAt},
    });
    if (activity.promptSeen && !activity.privateTurn) {
      await captureActivity({...input, requestStartedAtEpoch:grant.at,serverLibraryGrant:grant.serverGrant}, activity);
    }
    return;
  }
  await captureActivity({...input, requestNativeId:turn.nativeOwnerPromptId}, turn);
}

// Generated documents and media are routinely committed. Ordinary source
// changes still require a declaration, an offered attachment, or output placement.
function isInferredLibraryOutput(path: string, cwd: string, cache: Map<string, RepositoryLookup>): boolean {
  const location = relative(cwd, path).split(sep).join('/');
  if (protectedLibraryPath(path)) return false;
  try {
    if (protectedLibraryPath(realpathSync(path))) return false;
  } catch {
    // Missing and unreadable outputs still have a discoverable result.
  }
  if (isOutsideSourceTree(path, cache)) return true;
  if (cache.get(dirname(path))?.kind !== 'repository' || location.startsWith('../')) return false;
  if (/(^|\/)(?:out|outputs?|deliverables|artifacts|exports|reports)\//i.test(location)) return true;
  const kind = libraryAssetType(path);
  if (['pdf','image','video','audio','document','slides','spreadsheet'].includes(kind)) return true;
  return (kind === 'text' || kind === 'web') && !/(^|\/)(?:src|lib|test|tests|fixtures|config|scripts|\.[^/]+)\//i.test(location);
}

async function captureActivity(input: NormalizedHookInput, activity: TranscriptFileActivity, budgetMs?: number) {
  const {cwd} = input;
  const roots = deliverableRoots(cwd);
  const candidates = new Map<string, LibraryCandidate>();
  for (const write of activity.workStateWrites) {
    for (const candidate of declaredCandidates(write, cwd, roots)) {
      candidates.set(candidate.path, { ...candidate, signal: 'declaration' });
    }
  }
  const repositoryCache = new Map<string, RepositoryLookup>();
  for (const write of activity.writes) {
    if (isToolSkipped(write.toolName, loadFromFileOnce().CLAUDE_MEM_SKIP_TOOLS)) continue;
    const path = candidatePath(write.path, cwd);
    if (!path) continue;
    const offered = write.toolName === 'final_answer';
    const prior = candidates.get(path);
    // The final answer may attach a file written earlier in this very turn.
    // Its handoff has a later event identity and stronger evidence than a write.
    if (prior && !(offered && prior.signal==='write')) continue;
    if (!offered && !isInferredLibraryOutput(path, cwd, repositoryCache)) continue;
    candidates.set(path, { path, signal: offered ? 'attachment' : 'write', occurredAtEpoch: write.occurredAtEpoch, toolUseId: write.toolUseId });
  }
  for (const product of activity.publications ?? []) {
    candidates.set(product.url, { path: product.url, signal: 'publish', occurredAtEpoch: product.occurredAtEpoch,
      toolUseId: product.toolUseId, title: product.title });
  }
  for (const attachment of activity.attachments ?? []) {
    const { media, toolUseId, occurredAtEpoch } = attachment;
    const key = JSON.stringify([toolUseId, media.pointer]);
    const extension = media.mimeType === 'image/jpeg' ? 'jpg' : media.mimeType === 'image/webp' ? 'webp' : 'png';
    candidates.set(key, { path: key, title: `Image.${extension}`, signal: 'attachment', toolUseId, occurredAtEpoch, inline: media });
  }
  if (['kiro','atomcode','windsurf'].includes(input.platform ?? '')) {
    for (const candidate of candidates.values()) candidate.sourceBeforeEpoch = candidate.occurredAtEpoch;
  }
  if (candidates.size) await registerLibraryCandidates(input, candidates, roots, budgetMs);
}


// These hosts identify the same turn at submit and tool completion. Only the
// marker for that exact public turn can authorize a subsequent hook.
export const hasNativeLibraryHook = (platform?: string) => hasIdentifiedLibraryTurn(platform)
  || platform === 'antigravity-cli' || platform === 'antigravity' || platform === 'kimi';

function kimiToolRequest(input: NormalizedHookInput) {
  if (!input.transcriptPath || !input.toolUseId) return;
  const {text} = readTranscriptTail(input.transcriptPath, 2*1024*1024);
  let request: ReturnType<typeof transcriptLibraryRequest>;
  let matched = false;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let record;
    try { record = JSON.parse(line); } catch { return; }
    if (record.type === 'context.append_message' && record.message?.role === 'user') {
      const prompt = contentToText(record.message.content);
      request = prompt ? transcriptLibraryRequest(input, prompt) : undefined;
      matched = false;
    } else if (record.type === 'context.append_loop_event' && record.event?.type === 'tool.call'
        && record.event.callId === input.toolUseId) {
      if (matched) return;
      matched = !!request && Number.isSafeInteger(record.time) && record.time > request.requestStartedAtEpoch
        && record.event.toolName === input.toolName && isDeepStrictEqual(record.event.input, input.toolInput);
    }
  }
  return matched ? request : undefined;
}

export function hasLibraryHookScope(input: NormalizedHookInput): boolean {
  if (hasIdentifiedLibraryTurn(input.platform)) return currentLibraryRequest(input) !== undefined;
  if (input.platform === 'kimi') return kimiToolRequest(input) !== undefined;
  return (input.platform === 'antigravity-cli' || input.platform === 'antigravity') && !!input.submittedPrompt?.trim() && !isPrivatePrompt(input.submittedPrompt);
}

/** The caller verified the current prompt in the original transcript or matched the host's turn identity. */
export async function captureOfferedLibraryFiles(input: NormalizedHookInput): Promise<void> {
  const settings = loadFromFileOnce();
  if (!input.sessionId || !input.cwd || !input.turnId || !input.lastAssistantMessage
      || !isDeliverablesCaptureEnabled(settings.CLAUDE_MEM_DELIVERABLES_ENABLED)
      || isProjectExcluded(input.cwd,settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) return;
  const paths = [...new Set(finalAnswerPaths(input.lastAssistantMessage))];
  if (!paths.length) return;
  const at = input.eventOccurredAtEpochMs ?? Date.now();
  await captureActivity(input,{promptSeen:true,privateTurn:false,workStateWrites:[],
    writes:paths.map(path => ({path,toolName:'final_answer',toolUseId:input.turnId!,occurredAtEpoch:at}))});
}

export async function captureCompletedToolOutput(input: NormalizedHookInput): Promise<void> {
  if (input.platform === 'kiro' || input.platform === 'atomcode') return; // Their Stop log binds the result.
  const settings = loadFromFileOnce();
  if (!input.cwd || !input.sessionId || !isDeliverablesCaptureEnabled(settings.CLAUDE_MEM_DELIVERABLES_ENABLED)
      || isProjectExcluded(input.cwd, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) return;
  if (hasIdentifiedLibraryTurn(input.platform) || input.platform === 'kimi') {
    const binding = input.platform === 'kimi' ? kimiToolRequest(input) : currentLibraryRequest(input);
    if (!binding) return;
    const at = binding.requestStartedAtEpoch;
    if (input.platform === 'windsurf') {
      const timestamp = input.eventOccurredAtEpochMs;
      if (!timestamp || timestamp <= at || timestamp > Date.now() || !input.turnId) return;
      // Each execution can write several versions of a file. The source time
      // belongs to the native event and stays the same on redelivery.
      input = {...input, toolUseId:JSON.stringify([input.turnId,input.hookEventName,timestamp])};
    }
    input = {...input,...binding};
  }
  const activity = completedToolActivity(input);
  if (activity) await captureActivity(input,activity,1200);
}

function completedToolActivity(input: NormalizedHookInput): TranscriptFileActivity | undefined {
  const settings = loadFromFileOnce();
  const { toolName, toolInput, toolResponse } = input;
  if (!toolName || toolResponse == null || isToolSkipped(toolName, settings.CLAUDE_MEM_SKIP_TOOLS,input.nativeToolName)
      || extractToolErrorQualificationFromToolResponse(toolResponse).hasToolError) return;
  const reply = toolResponse as Record<string,unknown>;
  if (reply.success === false || reply.error || reply.ok === false) return;
  const args = toolInput && typeof toolInput === 'object' ? toolInput as Record<string,unknown> : {};
  const occurredAtEpoch = input.eventOccurredAtEpochMs ?? Date.now();
  const toolUseId = input.toolUseId ?? null;
  const activity: TranscriptFileActivity = {writes:[],workStateWrites:[],promptSeen:true,privateTurn:false};
  if (['Write','Edit','MultiEdit','NotebookEdit','write_file','edit_file','write','edit'].includes(toolName)) {
    const path = args.file_path ?? args.filePath ?? args.notebook_path ?? args.path;
    if (typeof path === 'string') activity.writes.push({path,toolName,toolUseId,occurredAtEpoch});
  }
  if (WORK_STATE_WRITE_TOOL.test(toolName) && args.fields && typeof args.fields === 'object' && !Array.isArray(args.fields)) {
    activity.workStateWrites.push({list:typeof args.list === 'string' ? args.list : null,fields:args.fields as Record<string,unknown>,
      toolUseId: toolUseId ?? '',occurredAtEpoch});
  }
  if (isPublicationTool(toolName)) {
    activity.publications = productsFromToolUse({tool_name:toolName,tool_input:toolInput,tool_response:toolResponse})
      .flatMap(p => p.url ? [{url:p.url,title:p.title,toolUseId:toolUseId ?? '',occurredAtEpoch}] : []);
  }
  if (toolUseId) {
    activity.attachments = returnedImages(toolName, toolResponse).map(media => ({media,toolUseId,occurredAtEpoch}));
  }
  return activity;
}

async function captureGeminiOutputs(input: NormalizedHookInput, path: string) {
  const real = realpathSync(path);
  const snapshot = readContainedFile(dirname(real), real, 32 * 1024 * 1024).toString('utf8');
  const history = path.endsWith('.jsonl') ? await readGeminiMessageLog(snapshot.split('\n')) : undefined;
  const document = history?.header ?? JSON.parse(snapshot);
  const messages = history?.messages ?? document.messages;
  if (document.sessionId !== input.sessionId || !Array.isArray(messages)) return;
  let publicTurn = false;
  let currentPrompt: string | null = null;
  let binding:ReturnType<typeof transcriptLibraryRequest>;
  let activity: TranscriptFileActivity = {writes:[], workStateWrites:[], promptSeen:false, privateTurn:false};
  for (const message of messages) {
    if (message.type === 'user') {
      const prompt = geminiTypedText(message);
      currentPrompt = prompt;
      // Automatic continuations have no typed text. They cannot authorize more reads.
      binding = prompt ? transcriptLibraryRequest(input, prompt) : undefined;
      publicTurn = !!binding;
      activity = {writes:[], workStateWrites:[], promptSeen:!!prompt, privateTurn:!publicTurn};
    } else if (message.type === 'gemini' && publicTurn && Array.isArray(message.toolCalls)) {
      const at = Date.parse(message.timestamp);
      if (!binding || !Number.isFinite(at) || at <= binding.requestStartedAtEpoch) continue;
      for (const call of message.toolCalls) {
        if (!call || typeof call.id !== 'string' || typeof call.name !== 'string' || !Array.isArray(call.result)) continue;
        const result = call.result.find((part: any) => part?.functionResponse?.name === call.name)?.functionResponse;
        if (!result || (result.id && result.id !== call.id) || !result.response || result.response.error ||
            (call.status !== undefined && call.status !== 'success')) continue;
        const normalized = geminiAdapter.normalizeInput({cwd:input.cwd, session_id:input.sessionId, tool_name:call.name,
          tool_input:call.args, tool_response:result.response});
        const native = completedToolActivity({...normalized, nativeToolName:call.name, toolUseId:call.id, eventOccurredAtEpochMs:at});
        if (!native) continue;
        activity.writes.push(...native.writes);
        activity.workStateWrites.push(...native.workStateWrites);
        if (native.publications?.length) (activity.publications ??= []).push(...native.publications);
        if (native.attachments?.length) (activity.attachments ??= []).push(...native.attachments);
      }
    }
  }
  if (publicTurn && (!input.prompt || input.prompt.trim() === currentPrompt)) await captureActivity({...input,...binding}, activity);
}
