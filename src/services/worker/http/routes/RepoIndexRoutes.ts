import express, { Request, Response } from 'express';
import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite, isOwnViewerOrigin } from './SettingsRoutes.js';
import {
  filterRepoIndexCandidates,
  previewRepoIndexRecall,
  readRepoIndexState,
  saveRepoIndexDecision,
  type RepoIndexDecision,
} from '../../../../shared/repository-recall.js';
import { getProjectContext } from '../../../../utils/project-name.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';

/** Test seam: home directory and database manager default to process/worker instances. */
export interface RepoIndexRoutesOptions {
  homeDir?: string;
  dbManager?: DatabaseManager;
}

/** Matches lab/repo/lessons.py `eligible(" | ".join([approach, reason, evidence]))` (max 220 chars including two " | " separators). */
export const MAX_COMBINED_DECISION_CHARS = 220;
const SEPARATOR_CHARS = 6; // two " | " separators
const MAX_CANDIDATES = 12;

const PRIVATE_TEXT_RE = /https?:\/\/|@|(?:\/Users\/|\/home\/)|[<>]|\b(?:credential|secret|authorization|password|private key|bearer|api.?key|token)\b|[\w-]{32,}|\b[0-9a-f]{10,}\b/i;
const SENSITIVE_PATH_RE = /(?:^|\/)\.(?:env|npmrc|netrc|pypirc|aws|ssh|gnupg|kube)(?:$|[/.])|(?:^|\/)(?:secrets?|credentials?|password|id_rsa|id_ed25519)(?:\.|$)|\.(?:pem|key|p12|jks|pfx|kdbx)$/i;

/** Mirrors lab/repo/postings.py STOP so pure-TS validation matches lab/repo/lessons.py `eligible()`. */
const LESSON_STOP_WORDS = new Set([
  'all', 'and', 'are', 'but', 'can', 'this', 'that', 'for', 'from', 'your',
  'you', 'please', 'how', 'what', 'does', 'would', 'like', 'just', 'need',
  'was', 'the', 'our', 'they', 'where', 'want', 'could', 'with', 'have',
  'into', 'will', 'work', 'about', 'here', 'make', 'now', 'there', 'some',
  'more', 'out', 'get', 'see', 'use', 'which', 'when', 'should', 'has',
  'these', 'let', 'using', 'also', 'going', 'then', 'one', 'don', 'why',
  'know', 'not', 'look', 'find', 'change', 'code', 'file', 'files', 'ts',
  'js', 'src',
]);

function hasUsableTerms(value: string): boolean {
  const split = value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
  const matches = split.match(/[a-z0-9]{3,}/g) ?? [];
  return matches.some(token => !LESSON_STOP_WORDS.has(token));
}

export function combinedDecisionLength(fields: { approach: string; reason: string; evidence: string }): number {
  return fields.approach.length + fields.reason.length + fields.evidence.length + SEPARATOR_CHARS;
}

export interface RepoIndexDecisionCandidate {
  observationId: number;
  path: string;
  title: string;
  approach: string;
  reason: string;
  evidence: string;
  date: string | null;
}

export interface RawDecisionObservation {
  id: number;
  title: string | null;
  subtitle: string | null;
  facts: string | null;
  files_modified: string | null;
  files_read: string | null;
  created_at_epoch: number | null;
}

function parseJsonStringArray(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0) : [];
  } catch {
    return [];
  }
}

function cleanSnippet(raw: string | null | undefined, maxLen: number): string {
  if (!raw) return '';
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxLen) return collapsed;
  return collapsed.slice(0, Math.max(8, maxLen - 1)).trimEnd() + '…';
}

function isEligibleText(value: string): boolean {
  return value.length >= 8
    && value.length <= MAX_COMBINED_DECISION_CHARS
    && /^[\x20-\x7E\u00A0-\uFFFF]+$/.test(value)
    && hasUsableTerms(value)
    && !PRIVATE_TEXT_RE.test(value);
}

function formatEpochDate(epoch: number | null): string | null {
  if (typeof epoch !== 'number' || !Number.isFinite(epoch) || epoch <= 0) return null;
  const ms = epoch > 1e11 ? epoch : epoch * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

function resolveCandidateRepoPath(rootReal: string, rawPath: string, excludedPatterns: string): string | null {
  const trimmed = rawPath.trim().replace(/\\/g, '/');
  if (!trimmed || trimmed.length > 240) return null;
  let rel: string;
  if (isAbsolute(trimmed)) {
    const computed = relative(rootReal, resolve(trimmed)).replace(/\\/g, '/');
    if (!computed || computed.startsWith('..') || isAbsolute(computed)) return null;
    rel = computed;
  } else {
    rel = trimmed.replace(/^\.\//, '');
    if (!rel || rel.split('/').includes('..')) return null;
  }
  if (SENSITIVE_PATH_RE.test(rel)) return null;
  const fullPath = join(rootReal, rel);
  if (excludedPatterns && isProjectExcluded(fullPath, excludedPatterns)) return null;
  try {
    const st = lstatSync(fullPath);
    if (!st.isFile() || st.isSymbolicLink()) return null;
    const real = realpathSync(fullPath);
    const verifiedRel = relative(rootReal, real).replace(/\\/g, '/');
    if (!verifiedRel || verifiedRel.startsWith('..') || isAbsolute(verifiedRel)) return null;
    return verifiedRel;
  } catch {
    return null;
  }
}

/**
 * Convert recent `decision` observations for an enrolled checkout into clean,
 * ready-to-approve candidate decisions bounded to the 220-character lesson limit.
 */
export function buildDecisionCandidates(
  checkoutRoot: string,
  rows: readonly RawDecisionObservation[],
  existingDecisions: readonly Pick<RepoIndexDecision, 'path' | 'kind' | 'status' | 'approach'>[],
  excludedPatterns = '',
  indexedFiles?: ReadonlySet<string>,
): RepoIndexDecisionCandidate[] {
  let rootReal: string;
  try {
    rootReal = realpathSync(checkoutRoot);
  } catch {
    return [];
  }
  const currentByKey = new Set(
    existingDecisions
      .filter(d => d.kind === 'decision' && d.status === 'current')
      .map(d => `${d.path}\0${d.approach.trim().toLowerCase()}`),
  );
  const seen = new Set<string>();
  const results: RepoIndexDecisionCandidate[] = [];

  for (const row of rows) {
    if (results.length >= MAX_CANDIDATES) break;
    const rawFiles = [
      ...parseJsonStringArray(row.files_modified),
      ...parseJsonStringArray(row.files_read),
    ];
    if (rawFiles.length === 0) continue;

    let matchedPath: string | null = null;
    for (const rawFile of rawFiles) {
      const candidate = resolveCandidateRepoPath(rootReal, rawFile, excludedPatterns);
      if (candidate && (!indexedFiles || indexedFiles.has(candidate))) {
        matchedPath = candidate;
        break;
      }
    }
    if (!matchedPath) continue;

    const evidence = `Memory observation #${row.id}`;
    const maxApproach = 96;
    const approach = cleanSnippet(row.title, maxApproach);
    if (!isEligibleText(approach)) continue;

    const remainingForReason = MAX_COMBINED_DECISION_CHARS - SEPARATOR_CHARS - evidence.length - approach.length;
    if (remainingForReason < 8) continue;

    const facts = parseJsonStringArray(row.facts);
    const reasonSource = [row.subtitle, facts[0], 'Recorded during session work']
      .map(v => cleanSnippet(v, remainingForReason))
      .find(v => isEligibleText(v));
    if (!reasonSource) continue;

    const combined = `${approach} | ${reasonSource} | ${evidence}`;
    if (!isEligibleText(combined) || combinedDecisionLength({ approach, reason: reasonSource, evidence }) > MAX_COMBINED_DECISION_CHARS) {
      continue;
    }

    const dedupKey = `${matchedPath}\0${approach.toLowerCase()}`;
    if (currentByKey.has(dedupKey) || seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    results.push({
      observationId: row.id,
      path: matchedPath,
      title: approach,
      approach,
      reason: reasonSource,
      evidence,
      date: formatEpochDate(row.created_at_epoch),
    });
  }
  return results;
}

const saveDecisionSchema = z.object({
  root: z.string().trim().min(1).max(1024),
  path: z.string().trim().min(1).max(400),
  approach: z.string().trim().min(8).max(220),
  reason: z.string().trim().min(8).max(220),
  evidence: z.string().trim().min(8).max(220),
  kind: z.enum(['decision', 'success', 'failure']).optional(),
  share: z.boolean().optional(),
}).strict().refine(
  data => combinedDecisionLength(data) <= MAX_COMBINED_DECISION_CHARS,
  {
    message: `Combined approach, reason, and evidence must be at most ${MAX_COMBINED_DECISION_CHARS} characters including separators.`,
  },
);

const previewSchema = z.object({
  root: z.string().trim().min(1).max(1024),
  prompt: z.string().trim().min(1).max(2000),
}).strict();

/**
 * Local repository index and reviewed-decision endpoints for the localhost viewer.
 *
 * Read-only state and candidates refuse foreign browser origins (`isForeignBrowserRead`)
 * so other localhost pages cannot read repository paths or private notes, and surface
 * runner failures as HTTP 503 instead of pretending the workspace is empty.
 */
export class RepoIndexRoutes extends BaseRouteHandler {
  constructor(private options: RepoIndexRoutesOptions = {}) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/repo-index/state', this.handleGetState.bind(this));
    app.get('/api/repo-index/candidates', this.handleGetCandidates.bind(this));
    app.post(
      '/api/repo-index/decisions',
      validateBody(saveDecisionSchema),
      this.handleSaveDecision.bind(this),
    );
    app.post(
      '/api/repo-index/preview',
      validateBody(previewSchema),
      this.handlePreview.bind(this),
    );
  }

  private handleGetState = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, ''))) {
      res.status(403).json({ error: "Repository index state is only available to the worker's own viewer" });
      return;
    }
    const result = await readRepoIndexState(this.options.homeDir);
    if (!result.ok) {
      res.status(503).json({ error: result.error });
      return;
    }
    res.json(result.state);
  });

  private handleGetCandidates = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, ''))) {
      res.status(403).json({ error: "Repository decision candidates are only available to the worker's own viewer" });
      return;
    }
    const rawRoot = typeof req.query.root === 'string' ? req.query.root.trim() : '';
    if (!rawRoot || rawRoot.length > 1024) {
      res.status(400).json({ error: 'Choose an enrolled checkout root' });
      return;
    }
    const stateResult = await readRepoIndexState(this.options.homeDir);
    if (!stateResult.ok) {
      res.status(503).json({ error: stateResult.error });
      return;
    }
    const checkout = stateResult.state.checkouts.find(c => c.root === rawRoot);
    if (!checkout) {
      res.status(400).json({ error: 'Checkout is not enrolled or is excluded' });
      return;
    }
    const excluded = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS
      ?? SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_EXCLUDED_PROJECTS
      ?? '';
    if (excluded && isProjectExcluded(checkout.root, excluded)) {
      res.status(400).json({ error: 'Checkout is not enrolled or is excluded' });
      return;
    }
    if (!this.options.dbManager) {
      res.json({ candidates: [] });
      return;
    }
    const ctx = getProjectContext(checkout.root);
    if (excluded && ctx.primary && isProjectExcluded(ctx.primary, excluded)) {
      res.status(400).json({ error: 'Checkout is not enrolled or is excluded' });
      return;
    }
    const projects = [...new Set([ctx.primary, ...ctx.allProjects].filter(Boolean))]
      .filter(project => !(excluded && isProjectExcluded(project, excluded)));
    if (projects.length === 0) {
      res.status(400).json({ error: 'Checkout is not enrolled or is excluded' });
      return;
    }
    const placeholders = projects.map(() => '?').join(', ');
    const db = this.options.dbManager.getSessionStore().db;
    const rows = db.prepare(`
      SELECT id, title, subtitle, facts, files_modified, files_read, created_at_epoch
      FROM observations
      WHERE type = 'decision' AND project IN (${placeholders})
      ORDER BY created_at_epoch DESC, id DESC
      LIMIT 40
    `).all(...projects) as RawDecisionObservation[];
    const filtered = await filterRepoIndexCandidates(
      { root: checkout.root, observations: rows },
      this.options.homeDir,
    );
    if (!filtered.ok) {
      res.status(503).json({ error: filtered.error });
      return;
    }
    res.json({
      candidates: filtered.candidates,
      upgradeRequired: Boolean(filtered.unsupported),
    });
  });

  private handleSaveDecision = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Repository decision saves from a different localhost origin are not allowed' });
      return;
    }
    const body = req.body as z.infer<typeof saveDecisionSchema>;
    const result = await saveRepoIndexDecision(body, this.options.homeDir);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(result);
  });

  private handlePreview = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Repository previews from a different localhost origin are not allowed' });
      return;
    }
    const body = req.body as z.infer<typeof previewSchema>;
    const result = await previewRepoIndexRecall(body, this.options.homeDir);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json({ text: result.text });
  });
}
