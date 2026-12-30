// SPDX-License-Identifier: Apache-2.0
/**
 * Top of mind over HTTP: the ranked list, the question on every prompt, and
 * the mark an agent writes when the owner repeats a rule, corrects a reach or
 * names the tool for a job. The UserPromptSubmit hook calls /ask with what is
 * left of its budget; the top_of_mind and top_of_mind_mark MCP tools call all
 * three. Marks are top_of_mind observations and shown events work_state
 * rows (top-of-mind.ts), nudged to Cloud Sync.
 */
import express, { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { normalizeSessionObserverConfigDir } from '../../../../shared/observer-account.js';
import { logger } from '../../../../utils/logger.js';
import { stripMemoryTags } from '../../../../utils/tag-stripping.js';
import type { SessionStore } from '../../../sqlite/SessionStore.js';
import {
  TOP_OF_MIND_KINDS, TOP_OF_MIND_MARK_EVENTS, TOP_OF_MIND_NARRATIVE_MAX_CHARS, TOP_OF_MIND_NODE_MAX_CHARS, TOP_OF_MIND_SET_BY,
  TOP_OF_MIND_STATUSES, appendTopOfMindEventsWithoutWaiting, formatTopOfMindListing, markTopOfMind, rankTopOfMind,
  rankTopOfMindHowNodes, readTopOfMindForRanking, topOfMindNodeLink, appendTopOfMindMiss,
  type RankedTopOfMindItem, type TopOfMindStore,
} from '../../../top-of-mind/top-of-mind.js';
import {
  TOP_OF_MIND_NOTHING_FITS, TOP_OF_MIND_NOT_CHECKED, formatTopOfMindNote, isTopOfMindEnabled, parseTopOfMindCorpusAnswer,
} from '../../../top-of-mind/ask.js';
import {
  askTopOfMindModel, type TopOfMindAsk, type TopOfMindAskAnswer, type TopOfMindAskPath, type TopOfMindUsage,
} from '../../../top-of-mind/model.js';
import { TopOfMindCorpusService } from '../../../top-of-mind/corpus-session.js';
import { corpusPrefixHash, renderCorpusTail, renderShortLayout, topOfMindCorpusPath } from '../../../top-of-mind/corpus.js';
import { DATA_DIR } from '../../../../shared/paths.js';
import { importTopOfMindGraph, validateTopOfMindGraph } from '../../../top-of-mind/import-graph.js';
import { findCurrentTurnSession } from '../../../top-of-mind/layer3-store.js';
import { normalizePlatformSource } from '../../../../shared/platform-source.js';
import { redactSecrets } from '../../../telemetry/error-scrub.js';
import { captureEvent } from '../../../telemetry/telemetry.js';
import { topOfMindAskProperties, topOfMindLayer3Properties, type TopOfMindAskOutcome } from '../../../telemetry/usage.js';

/** An ask from a tool (no hook budget) may wait this long. */
const DEFAULT_ASK_BUDGET_MS = 20_000;
/** No caller waits longer than this. */
const MAX_ASK_BUDGET_MS = 60_000;
/** Kept back from the caller's budget for the answer to reach it. */
const REPLY_MARGIN_MS = 500;

const optionalText = (max: number) => z.string().max(max).optional();

const askSchema = z.object({
  prompt: z.string().max(200_000).optional(),
  project: optionalText(512),
  contentSessionId: optionalText(256),
  platformSource: optionalText(128),
  agentId: optionalText(256),
  observerClaudeConfigDir: z.string().min(1).max(4096).nullable().optional(),
  budgetMs: z.number().int().positive().max(MAX_ASK_BUDGET_MS).optional(),
  /** The prompt's number in its session: a miss records it. */
  promptNumber: z.number().int().positive().max(1_000_000_000).optional(),
  /**
   * The room the host leaves for the note, when it has a limit: the prompt
   * hook sends what Claude Code's 10,000-character context limit leaves after
   * the lines it already holds. An agent's own call sends none and gets every line.
   */
  noteMaxChars: z.number().int().nonnegative().max(1_000_000).optional(),
  format: z.enum(['json', 'text']).optional(),
}).passthrough();

const nodeKey = z.string().trim().min(1).max(TOP_OF_MIND_NODE_MAX_CHARS);

/** Who a caller may say wrote a mark: anyone but layer 3, which only the worker's own run writes (top-of-mind/layer3.ts). */
const CALLER_SET_BY = TOP_OF_MIND_SET_BY.filter((value): value is Exclude<typeof value, 'layer3'> => value !== 'layer3') as
  [Exclude<typeof TOP_OF_MIND_SET_BY[number], 'layer3'>, ...Exclude<typeof TOP_OF_MIND_SET_BY[number], 'layer3'>[]];

const markSchema = z.object({
  // A rule or tool names the observation it marks; a how node may name none.
  observation: z.union([z.string().trim().min(1).max(200), z.number().int().positive()]).optional(),
  kind: z.enum(TOP_OF_MIND_KINDS),
  text: z.string().trim().max(2_000).default(''),
  node: nodeKey.nullable().optional(),
  parent: nodeKey.nullable().optional(),
  links: z.array(nodeKey).optional(),
  sources: z.array(z.string().trim().max(60)).optional(),
  title: z.string().trim().max(200).nullable().optional(),
  narrative: z.string().max(TOP_OF_MIND_NARRATIVE_MAX_CHARS).nullable().optional(),
  skill: z.string().max(2_000).nullable().optional(),
  status: z.enum(TOP_OF_MIND_STATUSES).optional(),
  event: z.enum(TOP_OF_MIND_MARK_EVENTS).optional(),
  setBy: z.enum(CALLER_SET_BY).optional(),
  ruleId: z.string().max(200).nullable().optional(),
  pinned: z.boolean().optional(),
  format: z.enum(['json', 'text']).optional(),
}).passthrough();

const importSchema = z.object({
  // The parsed graph file; its shape is checked by validateTopOfMindGraph. The worker never opens a path.
  graph: z.unknown(),
  off: z.boolean().optional(),
});

export interface TopOfMindAskResult {
  /** The lines to show, or '' when nothing fits. */
  context: string;
  /** Whether a model was asked: false for an empty list, an empty prompt, or the setting off. */
  asked: boolean;
  /** Whether that is an answer: false when the setting is off, or the model failed or was late. */
  checked: boolean;
  shown: Array<{ itemId: string; kind: string; fit: number }>;
}

/** How the question was asked and what it cost, for telemetry (never the prompt, a job, an id or a project). */
export interface TopOfMindAskTrace {
  path: TopOfMindAskPath;
  provider: string | null;
  reason?: string;
  usage?: TopOfMindUsage;
  noteChars: number;
}

interface TopOfMindDatabaseManager {
  getSessionStore(): SessionStore;
  getCloudSync?(): { notify(): void } | null;
}

/** The turn an agent's miss was filed under, as layer 3 takes it. */
export interface AgentMissTurn { sessionDbId: number; contentSessionId: string; promptNumber: number; platformSource: string }

export class TopOfMindRoutes extends BaseRouteHandler {
  private corpusService: TopOfMindCorpusService | null;

  constructor(
    private dbManager: TopOfMindDatabaseManager,
    private ask: TopOfMindAsk = askTopOfMindModel,
    private enabled: () => boolean = () => isTopOfMindEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_TOP_OF_MIND),
    corpusService?: TopOfMindCorpusService | null,
  ) {
    super();
    this.corpusService = corpusService === undefined
      ? new TopOfMindCorpusService({
        db: () => this.dbManager.getSessionStore().db,
        localDeviceId: () => this.dbManager.getSessionStore().getLocalSyncDeviceId(),
        path: topOfMindCorpusPath(DATA_DIR),
        mayRun: () => this.enabled(),
        // Counts and closed values only: never an entry, an id or a project.
        onJob: job => captureEvent('top_of_mind_corpus', {
          corpus_action: job.action, outcome: job.outcome === 'ok' ? 'ok' : 'error', duration_ms: Math.round(job.durationMs),
          corpus_entries: job.entries, token_estimate: job.tokens, cache_write_tokens: job.cacheWriteTokens ?? 0,
        }),
      })
      : corpusService;
  }

  /** The corpus every question is asked against; null only when a caller turned it off. */
  corpus(): TopOfMindCorpusService | null {
    return this.corpusService;
  }

  /** A top-of-mind record was written: the corpus catches up in the background. */
  private noteWrite(): void {
    try { this.corpusService?.noteWrite(); }
    catch (error) { logger.debug('HTTP', 'top of mind: could not schedule the corpus', { error: error instanceof Error ? error.message : String(error) }); }
  }

  /** Records were written outside these routes (Personal AI): nudge Cloud Sync and the corpus. */
  written(): void {
    this.notifySync();
    this.noteWrite();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/top-of-mind', this.handleList);
    app.post('/api/top-of-mind/ask', validateBody(askSchema), this.handleAsk);
    app.post('/api/top-of-mind/mark', validateBody(markSchema), this.handleMark);
    app.post('/api/top-of-mind/import', validateBody(importSchema), this.handleImport);
  }

  private store(): TopOfMindStore {
    return this.dbManager.getSessionStore();
  }

  /** The ranked rules and tools, and every how node that is on (the graph's nodes are always in). */
  private rankedWithGraph(now = Date.now()): { ranked: RankedTopOfMindItem[]; howNodes: RankedTopOfMindItem[] } {
    const store = this.store();
    const { items, events } = readTopOfMindForRanking(store.db, store.getLocalSyncDeviceId());
    return { ranked: rankTopOfMind(items, events, now), howNodes: rankTopOfMindHowNodes(items, events, now) };
  }

  /** The rows are a `work_state` sync op: nudge the push drain (none when sync is off). */
  private notifySync(): void {
    try { this.dbManager.getCloudSync?.()?.notify(); }
    catch (error) { logger.debug('HTTP', 'top of mind: could not nudge Cloud Sync', { error: error instanceof Error ? error.message : String(error) }); }
  }

  private handleList = this.wrapHandler((req: Request, res: Response): void => {
    if (isForeignBrowserRead(req)) {
      res.status(403).json({ error: 'Forbidden', message: 'Top-of-mind reads from another browser page are not allowed' });
      return;
    }
    const { ranked, howNodes } = this.rankedWithGraph();
    if (req.query.format === 'text') {
      res.type('text/plain').send(formatTopOfMindListing(ranked, howNodes));
      return;
    }
    res.json({ items: ranked, howNodes });
  });

  /**
   * The question on every prompt. No model call when the setting is off, the
   * prompt is empty, or nothing is top of mind. A late or failed answer shows
   * nothing. Each line shown is one `shown` event on the timeline.
   */
  async answer(body: z.infer<typeof askSchema>, signal?: AbortSignal): Promise<TopOfMindAskResult> {
    const startedAt = Date.now();
    const { result, outcome, trace } = await this.answerWithOutcome(body, signal);
    // Only the prompt hook sends a budget: an agent's own top_of_mind call is not a prompt's wait.
    if (outcome && body.budgetMs !== undefined) {
      const durationMs = Date.now() - startedAt;
      // After the reply is on its way: the prompt never waits for the telemetry file.
      setImmediate(() => captureEvent('top_of_mind_asked', topOfMindAskProperties(outcome, durationMs, result.shown.length, trace)));
    }
    return result;
  }

  /** Set by the worker: an agent's miss filed under a turn is handed to layer 3, which re-runs a turn whose Stop it already looked at. */
  private agentMissListener: (turn: AgentMissTurn) => void = () => {};

  setAgentMissListener(listener: (turn: AgentMissTurn) => void): void {
    this.agentMissListener = listener;
  }

  /** One miss observation, then Cloud Sync and the corpus are nudged. Never throws. */
  private writeMiss(input: Parameters<typeof appendTopOfMindMiss>[1]): boolean {
    try {
      if (appendTopOfMindMiss(this.store(), input) === null) return false;
      this.notifySync();
      this.noteWrite();
      return true;
    } catch (error) {
      logger.debug('HTTP', 'top of mind: could not record a miss', { error: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  /**
   * A miss an agent ran into itself (its own top_of_mind call, or a memory
   * search that found nothing), filed under the turn in progress in its
   * project: the active session whose prompt was recorded last, at that
   * session's current prompt number. That turn's Stop then runs layer 3 for it
   * as for a prompt's own miss. With no such session (an MCP client without
   * Claude-Mem's hooks) the miss is still recorded, with no turn, and counted
   * as `skipped_no_turn`. The job is the agent's words, private parts stripped
   * and secrets redacted, never the user's prompt. Nothing when top of mind is
   * off, and nothing for a turn whose whole prompt was private.
   */
  recordAgentMiss(job: string, project: string | undefined): void {
    try {
      if (!this.enabled()) return;
      const words = redactSecrets(stripMemoryTags(job)).trim();
      if (!words) return;
      const store = this.dbManager.getSessionStore();
      const session = findCurrentTurnSession(store.db, project);
      const promptNumber = session ? store.getPromptNumberFromUserPrompts(session.contentSessionId, session.sessionDbId) : 0;
      const turn = session && promptNumber > 0 ? session : null;
      // A whole-private turn stores nothing, as the observer stores nothing of it: not even the agent's words.
      if (turn && store.getUserPrompt(turn.contentSessionId, promptNumber, turn.sessionDbId)?.trim() === '') return;
      const wrote = this.writeMiss({
        job: words, sourceProject: project,
        ...(turn ? { contentSessionId: turn.contentSessionId, promptNumber, platformSource: turn.platformSource ?? undefined } : {}),
      });
      if (wrote && !turn) setImmediate(() => captureEvent('top_of_mind_layer3', topOfMindLayer3Properties({ outcome: 'skipped_no_turn' })));
      // A miss that comes after its turn's Stop was looked at (another client in the project while the session is idle) is not left behind.
      if (wrote && turn) {
        this.agentMissListener({
          sessionDbId: turn.sessionDbId, contentSessionId: turn.contentSessionId, promptNumber,
          platformSource: normalizePlatformSource(turn.platformSource ?? undefined),
        });
      }
    } catch (error) {
      logger.debug('HTTP', 'top of mind: could not record an agent\'s miss', { error: error instanceof Error ? error.message : String(error) });
    }
  }

  /** The answer, and how the question ended: null when no question was due (off, empty prompt, empty list). */
  private async answerWithOutcome(
    body: z.infer<typeof askSchema>,
    signal?: AbortSignal,
  ): Promise<{ result: TopOfMindAskResult; outcome: TopOfMindAskOutcome | null; trace?: TopOfMindAskTrace }> {
    const nothing: TopOfMindAskResult = { context: '', asked: false, checked: true, shown: [] };
    // The hook strips its prompt already; the MCP tool sends what the agent typed. Private text never reaches a model.
    const prompt = stripMemoryTags(body.prompt ?? '').trim();
    if (!this.enabled()) return { result: { ...nothing, checked: false }, outcome: null };
    if (!prompt) return { result: nothing, outcome: null };
    const { ranked, howNodes } = this.rankedWithGraph();
    if (ranked.length === 0 && howNodes.length === 0) return { result: nothing, outcome: null };
    const budgetMs = Math.max(0, (body.budgetMs ?? DEFAULT_ASK_BUDGET_MS) - REPLY_MARGIN_MS);
    if (signal?.aborted) return { result: { ...nothing, checked: false }, outcome: 'cancelled' };
    if (budgetMs <= 0) return { result: { ...nothing, checked: false }, outcome: 'skipped_budget' };
    // The corpus as last synced: the prompt path only reads it. New records reach it in the background.
    const service = this.corpusService;
    let corpus: Parameters<TopOfMindAsk>[4];
    try {
      if (service?.hasUnread()) service.noteWrite();
      if (service) {
        const snapshot = service.snapshot();
        corpus = {
          prefix: snapshot.prefix, entryCount: snapshot.entryCount, prefixHash: corpusPrefixHash(service.current()),
          tail: renderCorpusTail({ ranked, howNodes, project: body.project, prompt }), service,
        };
      }
    } catch (error) {
      logger.debug('HTTP', 'top of mind: the corpus could not be read; asking the short layout', { error: error instanceof Error ? error.message : String(error) });
      corpus = undefined;
    }
    const deadline = Date.now() + budgetMs;
    const controller = new AbortController();
    const onCallerAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onCallerAbort, { once: true });
    let reply: string | TopOfMindAskAnswer | null = null;
    try {
      const work = Promise.resolve()
        .then(() => this.ask(renderShortLayout(prompt, ranked, howNodes), budgetMs, {
          platformSource: body.platformSource,
          observerClaudeConfigDir: normalizeSessionObserverConfigDir(body.observerClaudeConfigDir),
        }, controller.signal, corpus))
        .catch((error) => {
          if (!controller.signal.aborted) {
            logger.debug('HTTP', 'top of mind: the question failed, showing nothing', { error: error instanceof Error ? error.message : String(error) });
          }
          return null;
        });
      reply = await this.withDeadline(work, budgetMs, controller);
    } finally {
      signal?.removeEventListener('abort', onCallerAbort);
    }
    const answer = typeof reply === 'string' || reply === null ? reply : reply.answer;
    const trace: TopOfMindAskTrace = typeof reply === 'object' && reply !== null
      ? { path: reply.path, provider: reply.provider, reason: reply.reason, usage: reply.usage, noteChars: 0 }
      : { path: 'none', provider: null, noteChars: 0 };
    const unchecked: TopOfMindAskResult = { ...nothing, asked: true, checked: false };
    // The caller leaving aborts the controller too, so it is read first.
    if (signal?.aborted) return { result: unchecked, outcome: 'cancelled', trace };
    if (controller.signal.aborted || Date.now() > deadline) return { result: unchecked, outcome: 'timed_out', trace };
    if (answer === null) return { result: unchecked, outcome: 'error', trace };
    const parsed = parseTopOfMindCorpusAnswer(answer, [...ranked, ...howNodes]);
    if (parsed === null) return { result: unchecked, outcome: 'error', trace: { ...trace, reason: 'unparseable' } };
    // A job no how node covers (the parser drops the miss once a how node fit) is
    // recorded for layer 3, even when a rule fit. Never the prompt itself.
    const missed = parsed.miss !== '';
    if (missed) {
      if (body.contentSessionId) {
        // The prompt hook's ask names its own session; with no prompt number there is no turn to re-read, so it is only counted.
        const wrote = this.writeMiss({
          job: parsed.miss, contentSessionId: body.contentSessionId, promptNumber: body.promptNumber,
          sourceProject: body.project, platformSource: body.platformSource,
        });
        if (wrote && body.promptNumber === undefined) {
          setImmediate(() => captureEvent('top_of_mind_layer3', topOfMindLayer3Properties({ outcome: 'skipped_no_turn' })));
        }
      } else {
        // An agent's own top_of_mind call: the turn it runs in is re-observed like a prompt's.
        this.recordAgentMiss(parsed.miss, body.project);
      }
    }
    if (parsed.matches.length === 0) return { result: { ...nothing, asked: true }, outcome: missed ? 'missed' : 'no_match', trace };
    const note = formatTopOfMindNote(parsed.matches, howNodes, body.noteMaxChars);
    if (!note.text) return { result: { ...nothing, asked: true }, outcome: 'no_match', trace };
    try {
      const readId = randomUUID();
      // Optional rows: never wait for another process's lock past the prompt's budget.
      appendTopOfMindEventsWithoutWaiting(this.store(), note.shown.map((itemId, position) => ({
        itemId, event: 'shown' as const,
        context: { readId, position, contentSessionId: body.contentSessionId, sourceProject: body.project, platformSource: body.platformSource, agentId: body.agentId },
      })));
      this.notifySync();
    } catch (error) {
      logger.debug('HTTP', 'top of mind: could not record shown events', { error: error instanceof Error ? error.message : String(error) });
    }
    return {
      result: {
        context: note.text,
        asked: true,
        checked: true,
        shown: parsed.matches.filter(match => note.shown.includes(match.item.itemId))
          .map(match => ({ itemId: match.item.itemId, kind: match.item.kind, fit: match.fit })),
      },
      outcome: 'answered',
      trace: { ...trace, noteChars: note.text.length },
    };
  }

  /** The answer, or null once the budget is spent or the caller disconnects: a slow provider never holds the prompt. */
  private withDeadline<T>(work: Promise<T | null>, budgetMs: number, controller: AbortController): Promise<T | null> {
    if (budgetMs <= 0 || controller.signal.aborted) {
      if (!controller.signal.aborted) controller.abort(new Error('top of mind budget elapsed'));
      return Promise.resolve(null);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const cancel = new Promise<null>((resolve) => {
      onAbort = () => resolve(null);
      controller.signal.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => {
        controller.abort(new Error('top of mind budget elapsed'));
        resolve(null);
      }, budgetMs);
    });
    return Promise.race([work, cancel]).finally(() => {
      clearTimeout(timer);
      if (onAbort) controller.signal.removeEventListener('abort', onAbort);
    });
  }

  private handleAsk = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Top-of-mind questions from a different localhost origin are not allowed' });
      return;
    }
    const body = req.body as z.infer<typeof askSchema>;
    const abortController = new AbortController();
    const socket = req.socket;
    const abortOnDisconnect = (): void => {
      if (res.writableEnded || abortController.signal.aborted) return;
      abortController.abort(new Error('Client disconnected before top-of-mind ask finished'));
    };
    // Node fires res 'close' on a dropped client; Bun's node:http fires the socket's 'close', so watch both.
    res.on('close', abortOnDisconnect);
    socket?.on('close', abortOnDisconnect);
    try {
      const result = await this.answer(body, abortController.signal);
      if (res.writableEnded || res.destroyed || abortController.signal.aborted) return;
      if (body.format === 'text') {
        res.type('text/plain').send(result.context || (result.checked ? TOP_OF_MIND_NOTHING_FITS : TOP_OF_MIND_NOT_CHECKED));
        return;
      }
      res.json(result);
    } finally {
      res.off('close', abortOnDisconnect);
      socket?.off('close', abortOnDisconnect);
    }
  });

  private handleMark = this.wrapHandler((req: Request, res: Response): void => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Top-of-mind writes from a different localhost origin are not allowed' });
      return;
    }
    const body = req.body as z.infer<typeof markSchema>;
    const strip = (value: string | null | undefined) => typeof value === 'string' ? stripMemoryTags(value) : value;
    const result = markTopOfMind(this.store(), {
      // Saved, synced and put in later questions, so private text and secrets come out first.
      observation: body.observation, kind: body.kind, text: stripMemoryTags(body.text),
      skill: strip(body.skill), status: body.status,
      event: body.event, setBy: body.setBy, ruleId: body.ruleId,
      node: body.node, parent: body.parent, links: body.links, sources: body.sources,
      title: strip(body.title), narrative: strip(body.narrative), pinned: body.pinned,
    });
    if (!result.ok) {
      if (body.format === 'text') res.status(400).type('text/plain').send(`Not saved: ${result.error}`);
      else res.status(400).json({ error: result.error });
      return;
    }
    this.notifySync();
    this.noteWrite();
    if (body.format === 'text') {
      const what = result.item.status === 'off' ? 'Taken out of top of mind'
        : result.created ? 'Marked as top of mind'
        : result.event === 'correction' ? 'Recorded a correction for'
        : result.event === 'repeat' ? 'Recorded a repeat of'
        : body.pinned === undefined ? 'Back in top of mind' : body.pinned ? 'Now always kept up' : 'No longer always kept up';
      const link = result.item.kind === 'how' && result.item.node ? topOfMindNodeLink(result.item.node) : result.item.observation;
      res.type('text/plain').send(`${what}: [${result.item.kind}] ${result.item.text} (item ${result.item.itemId}${link ? `, ${link}` : ''}).`);
      return;
    }
    res.json(result);
  });

  /**
   * Import a how-to graph file the person passed to `npx claude-mem top-of-mind
   * import <path>`. Local only, like the other routes; nothing else calls it.
   */
  private handleImport = this.wrapHandler((req: Request, res: Response): void => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Top-of-mind imports from a different localhost origin are not allowed' });
      return;
    }
    const body = req.body as z.infer<typeof importSchema>;
    const checked = validateTopOfMindGraph(body.graph);
    if (!checked.ok) {
      res.status(400).json({ error: checked.error });
      return;
    }
    const counts = importTopOfMindGraph(this.store(), checked.graph, { off: body.off === true });
    if (counts.added + counts.updated + counts.turnedOff > 0) {
      this.notifySync();
      this.noteWrite();
    }
    res.json({ graph: checked.graph.graph, version: checked.graph.version, ...counts });
  });
}
