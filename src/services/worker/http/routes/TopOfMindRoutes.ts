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
  rankTopOfMindHowNodes, readTopOfMindForRanking, topOfMindNodeLink,
  type RankedTopOfMindItem, type TopOfMindStore,
} from '../../../top-of-mind/top-of-mind.js';
import {
  TOP_OF_MIND_NOTHING_FITS, TOP_OF_MIND_NOT_CHECKED, formatTopOfMindMatches, isTopOfMindEnabled, parseTopOfMindAnswer, topOfMindQuestion,
} from '../../../top-of-mind/ask.js';
import { askTopOfMindModel, type TopOfMindAsk } from '../../../top-of-mind/model.js';
import { importTopOfMindGraph, validateTopOfMindGraph } from '../../../top-of-mind/import-graph.js';
import { captureEvent } from '../../../telemetry/telemetry.js';
import { topOfMindAskProperties, type TopOfMindAskOutcome } from '../../../telemetry/usage.js';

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
  format: z.enum(['json', 'text']).optional(),
}).passthrough();

const nodeKey = z.string().trim().min(1).max(TOP_OF_MIND_NODE_MAX_CHARS);

const markSchema = z.object({
  // A rule or tool names the observation it marks; a how node may name none.
  observation: z.union([z.string().trim().min(1).max(200), z.number().int().positive()]).optional(),
  kind: z.enum(TOP_OF_MIND_KINDS),
  text: z.string().trim().max(2_000).default(''),
  node: nodeKey.nullable().optional(),
  parent: nodeKey.nullable().optional(),
  links: z.array(nodeKey).max(20).optional(),
  sources: z.array(z.string().trim().max(60)).max(20).optional(),
  title: z.string().trim().max(200).nullable().optional(),
  narrative: z.string().max(TOP_OF_MIND_NARRATIVE_MAX_CHARS).nullable().optional(),
  skill: z.string().max(2_000).nullable().optional(),
  status: z.enum(TOP_OF_MIND_STATUSES).optional(),
  event: z.enum(TOP_OF_MIND_MARK_EVENTS).optional(),
  setBy: z.enum(TOP_OF_MIND_SET_BY).optional(),
  ruleId: z.string().max(200).nullable().optional(),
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

interface TopOfMindDatabaseManager {
  getSessionStore(): SessionStore;
  getCloudSync?(): { notify(): void } | null;
}

export class TopOfMindRoutes extends BaseRouteHandler {
  constructor(
    private dbManager: TopOfMindDatabaseManager,
    private ask: TopOfMindAsk = askTopOfMindModel,
    private enabled: () => boolean = () => isTopOfMindEnabled(SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_TOP_OF_MIND),
  ) {
    super();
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

  private ranked(now = Date.now()): RankedTopOfMindItem[] {
    return this.rankedWithGraph(now).ranked;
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
    const { result, outcome } = await this.answerWithOutcome(body, signal);
    // Only the prompt hook sends a budget: an agent's own top_of_mind call is not a prompt's wait.
    if (outcome && body.budgetMs !== undefined) {
      const durationMs = Date.now() - startedAt;
      // After the reply is on its way: the prompt never waits for the telemetry file.
      setImmediate(() => captureEvent('top_of_mind_asked', topOfMindAskProperties(outcome, durationMs, result.shown.length)));
    }
    return result;
  }

  /** The answer, and how the question ended: null when no question was due (off, empty prompt, empty list). */
  private async answerWithOutcome(
    body: z.infer<typeof askSchema>,
    signal?: AbortSignal,
  ): Promise<{ result: TopOfMindAskResult; outcome: TopOfMindAskOutcome | null }> {
    const nothing: TopOfMindAskResult = { context: '', asked: false, checked: true, shown: [] };
    // The hook strips its prompt already; the MCP tool sends what the agent typed. Private text never reaches a model.
    const prompt = stripMemoryTags(body.prompt ?? '').trim();
    if (!this.enabled()) return { result: { ...nothing, checked: false }, outcome: null };
    if (!prompt) return { result: nothing, outcome: null };
    const ranked = this.ranked();
    if (ranked.length === 0) return { result: nothing, outcome: null };
    const budgetMs = Math.max(0, (body.budgetMs ?? DEFAULT_ASK_BUDGET_MS) - REPLY_MARGIN_MS);
    if (signal?.aborted) return { result: { ...nothing, checked: false }, outcome: 'cancelled' };
    if (budgetMs <= 0) return { result: { ...nothing, checked: false }, outcome: 'skipped_budget' };
    const deadline = Date.now() + budgetMs;
    const controller = new AbortController();
    const onCallerAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', onCallerAbort, { once: true });
    let answer: string | null = null;
    try {
      const work = Promise.resolve()
        .then(() => this.ask(topOfMindQuestion(prompt, ranked), budgetMs, {
          platformSource: body.platformSource,
          observerClaudeConfigDir: normalizeSessionObserverConfigDir(body.observerClaudeConfigDir),
        }, controller.signal))
        .catch((error) => {
          if (!controller.signal.aborted) {
            logger.debug('HTTP', 'top of mind: the question failed, showing nothing', { error: error instanceof Error ? error.message : String(error) });
          }
          return null;
        });
      answer = await this.withDeadline(work, budgetMs, controller);
    } finally {
      signal?.removeEventListener('abort', onCallerAbort);
    }
    const unchecked: TopOfMindAskResult = { ...nothing, asked: true, checked: false };
    // The caller leaving aborts the controller too, so it is read first.
    if (signal?.aborted) return { result: unchecked, outcome: 'cancelled' };
    if (controller.signal.aborted || Date.now() > deadline) return { result: unchecked, outcome: 'timed_out' };
    if (answer === null) return { result: unchecked, outcome: 'error' };
    const matches = parseTopOfMindAnswer(answer, ranked);
    if (matches === null) return { result: unchecked, outcome: 'error' };
    if (matches.length === 0) return { result: { ...nothing, asked: true }, outcome: 'no_match' };
    try {
      const readId = randomUUID();
      // Optional rows: never wait for another process's lock past the prompt's budget.
      appendTopOfMindEventsWithoutWaiting(this.store(), matches.map((match, position) => ({
        itemId: match.item.itemId, event: 'shown' as const,
        context: { readId, position, contentSessionId: body.contentSessionId, sourceProject: body.project, platformSource: body.platformSource, agentId: body.agentId },
      })));
      this.notifySync();
    } catch (error) {
      logger.debug('HTTP', 'top of mind: could not record shown events', { error: error instanceof Error ? error.message : String(error) });
    }
    return {
      result: {
        context: formatTopOfMindMatches(matches),
        asked: true,
        checked: true,
        shown: matches.map(match => ({ itemId: match.item.itemId, kind: match.item.kind, fit: match.fit })),
      },
      outcome: 'answered',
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
      title: strip(body.title), narrative: strip(body.narrative),
    });
    if (!result.ok) {
      if (body.format === 'text') res.status(400).type('text/plain').send(`Not saved: ${result.error}`);
      else res.status(400).json({ error: result.error });
      return;
    }
    this.notifySync();
    if (body.format === 'text') {
      const what = result.item.status === 'off' ? 'Taken out of top of mind'
        : result.created ? 'Marked as top of mind'
        : result.event === 'correction' ? 'Recorded a correction for'
        : result.event === 'repeat' ? 'Recorded a repeat of' : 'Back in top of mind';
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
    if (counts.added + counts.updated + counts.turnedOff > 0) this.notifySync();
    res.json({ graph: checked.graph.graph, version: checked.graph.version, ...counts });
  });
}
