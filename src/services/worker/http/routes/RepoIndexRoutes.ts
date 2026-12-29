import express, { Request, Response } from 'express';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { asMs } from '../../../telemetry/common.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite, isOwnViewerOrigin } from './SettingsRoutes.js';
import {
  enrollRepoIndexRepo,
  filterRepoIndexCandidates,
  previewRepoIndexRecall,
  readRepoIndexState,
  saveRepoIndexDecision,
  unenrollRepoIndexRepo,
} from '../../../../shared/repository-recall.js';
import { getProjectContext } from '../../../../utils/project-name.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { CLAUDE_CONFIG_DIR, OBSERVER_SESSIONS_PROJECT, USER_SETTINGS_PATH } from '../../../../shared/paths.js';

/** Test seam: home directory and database manager default to process/worker instances. */
export interface RepoIndexRoutesOptions {
  homeDir?: string;
  dbManager?: DatabaseManager;
}

export interface RecentRepoCandidate {
  root: string;
  name: string;
  project: string;
  sessionCount: number;
  lastSeenEpoch: number;
  enrolled: boolean;
  directlyEnrolled: boolean;
  coveredByParent: boolean;
}

/** Matches lab/repo/lessons.py `eligible(" | ".join([approach, reason, evidence]))` (max 220 chars including two " | " separators). */
export const MAX_COMBINED_DECISION_CHARS = 220;
const SEPARATOR_CHARS = 6; // two " | " separators
const MAX_RECENT_REPOS = 12;

export function combinedDecisionLength(fields: { approach: string; reason: string; evidence: string }): number {
  return fields.approach.length + fields.reason.length + fields.evidence.length + SEPARATOR_CHARS;
}

function realpathOrSelf(target: string): string {
  try {
    return realpathSync(target);
  } catch {
    return target;
  }
}

function gitWalkStops(homeDir: string): Set<string> {
  const stops = new Set<string>(['/']);
  for (const dir of [homeDir, homedir(), tmpdir(), CLAUDE_CONFIG_DIR]) {
    if (!dir) continue;
    stops.add(dir);
    stops.add(realpathOrSelf(dir));
  }
  return stops;
}

/**
 * Walk upward ONLY along a single known path's ancestor chain to locate its Git root.
 * Never lists directories or scans sibling folders.
 */
export function findGitRootBounded(rawPath: string, homeDir = homedir()): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed || !isAbsolute(trimmed) || !existsSync(trimmed)) return null;
  let current: string;
  try {
    const resolved = realpathSync(trimmed);
    const st = statSync(resolved);
    current = st.isDirectory() ? resolved : dirname(resolved);
  } catch {
    return null;
  }
  const stops = gitWalkStops(homeDir);
  for (let depth = 0; depth < 32; depth++) {
    if (stops.has(current)) return null;
    if (existsSync(join(current, '.git'))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return null;
}

function loadExcludedPatterns(): string {
  return process.env.CLAUDE_MEM_EXCLUDED_PROJECTS
    ?? SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_EXCLUDED_PROJECTS
    ?? '';
}

function isCheckoutExcluded(root: string, excluded: string): boolean {
  if (!excluded) return false;
  if (isProjectExcluded(root, excluded)) return true;
  const ctx = getProjectContext(root);
  return Boolean(ctx.primary && isProjectExcluded(ctx.primary, excluded));
}

function parseJsonStringList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

function hasSessionCwdColumn(db: { prepare: (sql: string) => { all: () => unknown[] } }): boolean {
  try {
    const cols = db.prepare('PRAGMA table_info(sdk_sessions)').all() as Array<{ name?: string }>;
    return cols.some(c => c.name === 'cwd');
  } catch {
    return false;
  }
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

const enrollSchema = z.object({
  root: z.string().trim().min(1).max(1024),
  recall: z.boolean().optional(),
  watch: z.boolean().optional(),
  confirmRuntimeInstall: z.boolean().optional(),
}).strict();

const unenrollSchema = z.object({
  root: z.string().trim().min(1).max(1024).optional(),
  disableAll: z.boolean().optional(),
  forget: z.boolean().optional(),
}).strict().refine(
  data => data.disableAll === true || Boolean(data.root),
  { message: 'Specify a repository root to remove or disableAll: true.' },
);

const pinObservationSchema = z.object({
  observationId: z.number().int().positive(),
  enrollIfNeeded: z.boolean().optional(),
  recall: z.boolean().optional(),
  watch: z.boolean().optional(),
  confirmRuntimeInstall: z.boolean().optional(),
}).strict();

/**
 * Local repository index and reviewed-decision endpoints for the localhost viewer.
 *
 * Read-only state, recent repos, and candidates refuse foreign browser origins
 * (`isForeignBrowserRead`) so other localhost pages cannot read repository paths or
 * private notes, and surface runner failures as HTTP 503 instead of pretending empty.
 */
export class RepoIndexRoutes extends BaseRouteHandler {
  constructor(private options: RepoIndexRoutesOptions = {}) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.get('/api/repo-index/state', this.handleGetState.bind(this));
    app.get('/api/repo-index/recent-repos', this.handleGetRecentRepos.bind(this));
    app.get('/api/repo-index/candidates', this.handleGetCandidates.bind(this));
    app.post(
      '/api/repo-index/enroll',
      validateBody(enrollSchema),
      this.handleEnroll.bind(this),
    );
    app.post(
      '/api/repo-index/unenroll',
      validateBody(unenrollSchema),
      this.handleUnenroll.bind(this),
    );
    app.post(
      '/api/repo-index/decisions',
      validateBody(saveDecisionSchema),
      this.handleSaveDecision.bind(this),
    );
    app.post(
      '/api/repo-index/pin-observation',
      validateBody(pinObservationSchema),
      this.handlePinObservation.bind(this),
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

  private handleGetRecentRepos = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    res.set('Cache-Control', 'no-store');
    if (isForeignBrowserRead(req, origin => isOwnViewerOrigin(req, origin, ''))) {
      res.status(403).json({ error: "Recent repositories are only available to the worker's own viewer" });
      return;
    }
    const stateResult = await readRepoIndexState(this.options.homeDir);
    if (!stateResult.ok) {
      res.status(503).json({ error: stateResult.error });
      return;
    }
    if (!this.options.dbManager) {
      res.json({ repos: [] });
      return;
    }
    const db = this.options.dbManager.getSessionStore().db;
    if (!hasSessionCwdColumn(db)) {
      res.json({ repos: [] });
      return;
    }
    const rows = db.prepare(`
      SELECT cwd, MAX(${asMs('started_at_epoch')}) AS last_seen, COUNT(*) AS session_count
      FROM sdk_sessions
      WHERE cwd IS NOT NULL AND TRIM(cwd) != '' AND project != ?
      GROUP BY cwd
      ORDER BY last_seen DESC
      LIMIT 40
    `).all(OBSERVER_SESSIONS_PROJECT) as Array<{
      cwd: string;
      last_seen: number | null;
      session_count: number;
    }>;

    const homeDir = this.options.homeDir ?? homedir();
    const excluded = loadExcludedPatterns();
    const enrolledCheckouts = new Set(stateResult.state.checkouts.map(c => realpathOrSelf(c.root)));
    const directFolders = new Set(stateResult.state.folders.map(f => realpathOrSelf(f)));

    const byRoot = new Map<string, RecentRepoCandidate>();
    for (const row of rows) {
      const root = findGitRootBounded(row.cwd, homeDir);
      if (!root || isCheckoutExcluded(root, excluded)) continue;
      const lastSeen = typeof row.last_seen === 'number' && Number.isFinite(row.last_seen) ? row.last_seen : 0;
      const existing = byRoot.get(root);
      if (existing) {
        existing.sessionCount += row.session_count;
        if (lastSeen > existing.lastSeenEpoch) existing.lastSeenEpoch = lastSeen;
        continue;
      }
      const enrolled = enrolledCheckouts.has(root);
      const directlyEnrolled = directFolders.has(root);
      const ctx = getProjectContext(root);
      byRoot.set(root, {
        root,
        name: basename(root),
        project: ctx.primary || basename(root),
        sessionCount: row.session_count,
        lastSeenEpoch: lastSeen,
        enrolled,
        directlyEnrolled,
        coveredByParent: enrolled && !directlyEnrolled,
      });
    }

    const repos = [...byRoot.values()]
      .sort((a, b) => b.lastSeenEpoch - a.lastSeenEpoch)
      .slice(0, MAX_RECENT_REPOS);
    res.json({ repos });
  });

  private handleEnroll = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Repository enrollment changes from a different localhost origin are not allowed' });
      return;
    }
    const body = req.body as z.infer<typeof enrollSchema>;
    const homeDir = this.options.homeDir ?? homedir();
    const trimmed = body.root.trim();
    if (!isAbsolute(trimmed) || !existsSync(trimmed)) {
      res.status(400).json({ error: 'Choose an existing absolute Git repository folder' });
      return;
    }
    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(trimmed);
      if (!statSync(canonicalRoot).isDirectory()) {
        res.status(400).json({ error: 'Choose an existing Git repository folder' });
        return;
      }
    } catch {
      res.status(400).json({ error: 'Choose an existing Git repository folder' });
      return;
    }
    const stops = gitWalkStops(homeDir);
    if (stops.has(canonicalRoot) || !existsSync(join(canonicalRoot, '.git'))) {
      res.status(400).json({ error: 'Choose an existing Git repository folder' });
      return;
    }
    const excluded = loadExcludedPatterns();
    if (isCheckoutExcluded(canonicalRoot, excluded)) {
      res.status(400).json({ error: 'Checkout is excluded by project exclusion settings' });
      return;
    }
    const result = await enrollRepoIndexRepo(
      {
        root: canonicalRoot,
        recall: body.recall,
        watch: body.watch,
        confirmRuntimeInstall: body.confirmRuntimeInstall,
      },
      this.options.homeDir,
    );
    if (!result.ok) {
      res.status(400).json({
        ok: false,
        error: result.error,
        ...(result.needsRuntimeInstall ? { needsRuntimeInstall: true } : {}),
      });
      return;
    }
    res.json(result);
  });

  private handleUnenroll = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Repository enrollment changes from a different localhost origin are not allowed' });
      return;
    }
    const body = req.body as z.infer<typeof unenrollSchema>;
    const result = await unenrollRepoIndexRepo(body, this.options.homeDir);
    if (!result.ok) {
      res.status(400).json({ ok: false, error: result.error });
      return;
    }
    res.json(result);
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
    const excluded = loadExcludedPatterns();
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
      ORDER BY ${asMs('created_at_epoch')} DESC, id DESC
      LIMIT 40
    `).all(...projects);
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

  private handlePinObservation = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Repository decision saves from a different localhost origin are not allowed' });
      return;
    }
    if (!this.options.dbManager) {
      res.status(503).json({ ok: false, error: 'Memory database is unavailable.' });
      return;
    }
    const body = req.body as z.infer<typeof pinObservationSchema>;
    const db = this.options.dbManager.getSessionStore().db;
    const withCwd = hasSessionCwdColumn(db);
    const row = (withCwd
      ? db.prepare(`
          SELECT o.id, o.project, o.type, o.title, o.subtitle, o.facts,
                 o.files_modified, o.files_read, o.created_at_epoch,
                 s.cwd AS session_cwd
          FROM observations o
          LEFT JOIN sdk_sessions s ON s.memory_session_id = o.memory_session_id
          WHERE o.id = ?
          LIMIT 1
        `).get(body.observationId)
      : db.prepare(`
          SELECT id, project, type, title, subtitle, facts,
                 files_modified, files_read, created_at_epoch,
                 NULL AS session_cwd
          FROM observations
          WHERE id = ?
          LIMIT 1
        `).get(body.observationId)) as {
          id: number;
          project: string;
          type: string;
          title: string | null;
          subtitle: string | null;
          facts: string | null;
          files_modified: string | null;
          files_read: string | null;
          created_at_epoch: number | null;
          session_cwd: string | null;
        } | undefined;

    if (!row || row.type !== 'decision') {
      res.status(400).json({ ok: false, error: 'Only decision observations can be pinned as repository rules.' });
      return;
    }
    const excluded = loadExcludedPatterns();
    if (excluded && isProjectExcluded(row.project, excluded)) {
      res.status(400).json({ ok: false, error: 'This project is excluded from local repository indexing.' });
      return;
    }

    const stateResult = await readRepoIndexState(this.options.homeDir);
    if (!stateResult.ok) {
      res.status(503).json({ ok: false, error: stateResult.error });
      return;
    }
    const homeDir = this.options.homeDir ?? homedir();

    // Locate the matching local checkout:
    // 1. Resolve any concrete recorded local Git checkout from session_cwd or absolute file paths FIRST,
    //    so a decision from unenrolled clone B never falls back to enrolled clone A by shared project name.
    const hintPaths = [
      ...(row.session_cwd ? [row.session_cwd] : []),
      ...parseJsonStringList(row.files_modified),
      ...parseJsonStringList(row.files_read),
    ].filter(p => isAbsolute(p));

    let recordedRoot: string | null = null;
    for (const hint of hintPaths) {
      const found = findGitRootBounded(hint, homeDir);
      if (found) {
        recordedRoot = found;
        break;
      }
    }

    let targetRoot: string | null = null;
    if (recordedRoot) {
      const matched = stateResult.state.checkouts.find(
        co => realpathOrSelf(co.root) === recordedRoot,
      );
      if (matched) {
        targetRoot = matched.root;
      }
    } else {
      // No concrete checkout path recorded on this observation: match a unique enrolled checkout for this project.
      const projectMatches = stateResult.state.checkouts.filter(co => {
        const ctx = getProjectContext(co.root);
        return [ctx.primary, ...ctx.allProjects].includes(row.project);
      });
      if (projectMatches.length === 1) {
        targetRoot = projectMatches[0].root;
      }
    }

    if (!targetRoot) {
      let candidateRoot = recordedRoot;
      if (!candidateRoot && withCwd) {
        const projectCwds = db.prepare(`
          SELECT cwd FROM sdk_sessions
          WHERE project = ? AND cwd IS NOT NULL AND TRIM(cwd) != ''
          ORDER BY ${asMs('started_at_epoch')} DESC, id DESC
          LIMIT 5
        `).all(row.project) as Array<{ cwd: string }>;
        for (const entry of projectCwds) {
          const found = findGitRootBounded(entry.cwd, homeDir);
          if (found) {
            candidateRoot = found;
            break;
          }
        }
      }
      if (!candidateRoot) {
        res.status(400).json({ ok: false, error: 'Could not find a local Git repository for this decision.' });
        return;
      }
      if (isCheckoutExcluded(candidateRoot, excluded)) {
        res.status(400).json({ ok: false, error: 'This repository is excluded from local repository indexing.' });
        return;
      }
      if (body.enrollIfNeeded !== true) {
        res.json({
          ok: false,
          needsEnrollment: true,
          repoRoot: candidateRoot,
          repoName: basename(candidateRoot),
          canSetupInApp: stateResult.state.canSetupInApp,
          needsRuntimeInstall: stateResult.state.needsRuntimeInstall,
        });
        return;
      }
      // Preserve existing recall/watch settings if another repository is already enrolled;
      // only apply defaults on a brand-new first enrollment.
      const enrollRecall = stateResult.state.enabled ? undefined : (body.recall ?? true);
      const enrollWatch = stateResult.state.enabled ? undefined : (body.watch ?? true);
      const enrolled = await enrollRepoIndexRepo(
        {
          root: candidateRoot,
          ...(typeof enrollRecall === 'boolean' ? { recall: enrollRecall } : {}),
          ...(typeof enrollWatch === 'boolean' ? { watch: enrollWatch } : {}),
          confirmRuntimeInstall: body.confirmRuntimeInstall,
        },
        this.options.homeDir,
      );
      if (!enrolled.ok) {
        res.status(400).json({
          ok: false,
          error: enrolled.error,
          ...(enrolled.needsRuntimeInstall ? { needsRuntimeInstall: true } : {}),
        });
        return;
      }
      targetRoot = enrolled.root;
    }

    if (isCheckoutExcluded(targetRoot, excluded)) {
      res.status(400).json({ ok: false, error: 'This repository is excluded from local repository indexing.' });
      return;
    }

    const obsRow = {
      id: row.id,
      title: row.title,
      subtitle: row.subtitle,
      facts: row.facts,
      files_modified: row.files_modified,
      files_read: row.files_read,
      created_at_epoch: row.created_at_epoch,
    };
    const filtered = await filterRepoIndexCandidates(
      { root: targetRoot, observations: [obsRow] },
      this.options.homeDir,
    );
    if (!filtered.ok) {
      res.status(503).json({ ok: false, error: filtered.error });
      return;
    }
    if (filtered.unsupported) {
      res.json({
        ok: false,
        upgradeRequired: true,
        error: 'Your local repository index runtime needs a quick refresh to pin decisions.',
      });
      return;
    }
    if (filtered.alreadyCurrentIds?.includes(row.id)) {
      res.json({ ok: true, alreadyPinned: true, root: targetRoot });
      return;
    }
    const candidate = filtered.candidates[0];
    if (!candidate) {
      // Legacy `candidates`-capable runners omit `alreadyCurrentIds`; check visible decisions first
      // and request a runtime upgrade if we cannot distinguish an already-pinned rule from unpinnable.
      if (filtered.alreadyCurrentIds === undefined) {
        const checkout = stateResult.state.checkouts.find(
          co => realpathOrSelf(co.root) === realpathOrSelf(targetRoot),
        );
        const normalizedTitle = (row.title ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (checkout?.decisions.some(
          d => d.kind === 'decision'
            && d.status === 'current'
            && d.approach.replace(/\s+/g, ' ').trim().toLowerCase() === normalizedTitle,
        )) {
          res.json({ ok: true, alreadyPinned: true, root: targetRoot });
          return;
        }
        if (checkout?.decisionsTruncated) {
          res.json({
            ok: false,
            upgradeRequired: true,
            error: 'Your local repository index runtime needs a quick refresh to check or pin this decision.',
          });
          return;
        }
      }
      res.json({
        ok: false,
        unpinnable: true,
        root: targetRoot,
        error: 'No current indexed file or eligible rule text found for this decision.',
      });
      return;
    }
    const saved = await saveRepoIndexDecision(
      {
        root: targetRoot,
        path: candidate.path,
        approach: candidate.approach,
        reason: candidate.reason,
        evidence: candidate.evidence,
        kind: 'decision',
        share: true,
      },
      this.options.homeDir,
    );
    if (!saved.ok) {
      res.status(400).json({ ok: false, error: saved.error });
      return;
    }
    res.json({
      ok: true,
      id: saved.id,
      root: targetRoot,
      path: candidate.path,
      approach: candidate.approach,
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
