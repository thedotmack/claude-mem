import express, { type Application, type NextFunction, type Request, type Response } from 'express';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  DecisionValidationError, installedPreview, previewPacket, saveDecision, validDecision, validPreview,
} from './personal-profile-preview.js';
import { ChangedProfile, displayedPreferences, localPreferences, validEdit } from './personal-profile-preferences.js';
import { hasForwardedClientHeaders, hasLoopbackHostHeader, isLocalhost } from '../../../../server/middleware/request-auth-helpers.js';
import { paths, expandTilde } from '../../../../shared/paths.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { isForeignBrowserRead } from './SettingsRoutes.js';

const scopes = ['workspace', 'portfolio'] as const;
type Scope = typeof scopes[number];
// The report contains private local file names and history that are outside the
// viewer's synced records. Never serve the HTML export, scripts or arbitrary paths.
const MAX_BYTES = 32 * 1024 * 1024;

export function requireLocalProfile(req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (!isLocalhost(req) || !hasLoopbackHostHeader(req) || hasForwardedClientHeaders(req)
    || isForeignBrowserRead(req) || req.get('X-Claude-Mem-Profile') !== '1'
    || (req.get('sec-fetch-site') && req.get('sec-fetch-site') !== 'same-origin')) {
    res.status(403).json({ code: 'local_profile_only' });
    return;
  }
  next();
}

function currentExclusions(): string {
  const settings = SettingsDefaultsManager.loadFromFile(paths.settings(), true, { readOnly: true });
  const patterns = settings.CLAUDE_MEM_EXCLUDED_PROJECTS.split(',').map(v => v.trim()).filter(Boolean)
    .map(v => expandTilde(v).replace(/\/\*\*$/, '').replace(/\/+$/, ''));
  return createHash('sha256').update(JSON.stringify(patterns)).digest('hex');
}

// This is a local authorization check. The indexer revalidates the installation
// with GitHub on refresh. Rendering the viewer never makes a network call.
async function selectionHash(base: string, scope: Scope): Promise<string> {
  const files = scope === 'workspace' ? [join(base, 'workspace.json')]
    : ['grant.json', 'portfolio.json', 'portfolio-skip.json'].map(name => join(base, 'github', name));
  const hashes = await Promise.all(files.map(async (file, i) => {
    try {
      const source = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await source.stat();
        if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.size > 4 * 1024 * 1024
          || (stat.mode & 0o022)) throw new Error('Invalid selection');
        return createHash('sha256').update(await source.readFile()).digest('hex');
      } finally { await source.close(); }
    } catch (error) {
      if (i !== 0 && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }));
  return createHash('sha256').update(JSON.stringify(hashes)).digest('hex');
}

async function snapshotPath(base: string, scope: Scope): Promise<string | null> {
  if (!process.getuid) return null;
  const uid = process.getuid();
  const directory = scope === 'workspace' ? join(base, 'personal', 'workspace') : join(base, 'personal');
  const file = join(directory, 'viewer.json');
  const consent = scope === 'workspace' ? join(base, 'workspace.json') : join(base, 'github', 'grant.json');
  try {
    if (await realpath(directory) !== directory || await realpath(consent) !== consent) return null;
    const [parent, selection, snapshot] = await Promise.all([lstat(directory), lstat(consent), lstat(file)]);
    if (!parent.isDirectory() || !selection.isFile() || !snapshot.isFile()
      || [parent, selection, snapshot].some(s => s.uid !== uid || (s.mode & 0o077))
      || snapshot.size > MAX_BYTES || snapshot.nlink !== 1 || snapshot.mtimeMs < selection.mtimeMs) return null;
    return file;
  } catch { return null; }
}

async function statusFile(file: string) {
  if (await realpath(file) !== file) throw new Error('Invalid status');
  const source = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await source.stat();
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1
      || stat.size > 1024 * 1024 || (stat.mode & 0o077)) throw new Error('Invalid status');
    const text = await source.readFile('utf8');
    return { data: JSON.parse(text), modified: stat.mtimeMs, text };
  } finally { await source.close(); }
}

// Show aggregate progress for the current local selection. Paths, runner
// configuration, project names and raw maintenance failures stay on disk.
async function workspaceProgress(base: string, exclusions: () => string) {
  try {
    const config = await statusFile(join(base, 'workspace.json'));
    if (config.data?.profile !== true) return;
    const selected = createHash('sha256').update(config.text).digest('hex');
    const signature = createHash('sha256').update(JSON.stringify([selected])).digest('hex');
    const file = await statusFile(join(base, 'progress.json'));
    const state = file.data;
    if (file.modified < config.modified || signature !== state.selectionHash ||
        state.exclusionsHash !== exclusions() || !['discovering', 'indexing', 'ready'].includes(state.state)) return;
    const localPreview = config.data.ranking === 'continuity' && config.data.profile_history === true
      && config.data.recall === false && config.data.memory === false;
    const count = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0;
    return {
      phase: state.state as 'discovering' | 'indexing' | 'ready',
      projects: count(state.projects), files: count(state.files), errors: count(state.errors),
      updated: count(state.profile?.updated),
      asOf: count(state.profile?.asOf),
      recent: Date.now() - file.modified < 10 * 60 * 1000,
      watch: config.data.watch === true,
      mode: localPreview ? 'preview' : config.data.recall !== true ? 'local'
        : config.data.ranking === 'continuity' ? 'continuity' : 'paths',
    };
  } catch { return; }
}

export function setupPersonalProfileRoutes(
  app: Application,
  base = join(homedir(), '.claude-mem-lab', 'ri'),
  exclusions = currentExclusions,
): void {
  let previewBusy = false;
  const handle = (action: 'read' | 'edit' | 'preview' | 'decision') => async (req: Request, res: Response) => {
    const asked = req.query.scope;
    const writing = action === 'edit';
    const preview = action === 'preview';
    const deciding = action === 'decision';
    if (action !== 'read' && (!asked || req.get('sec-fetch-site') !== 'same-origin'
      || req.get('origin') !== req.protocol + '://' + req.get('host'))) {
      res.status(403).json({ code: 'local_profile_only' });
      return;
    }
    if (preview && (asked !== 'workspace' || Object.keys(req.query).length !== 1
      || !req.is('application/json') || !validPreview(req.body))) {
      res.status(400).json({ code: 'invalid_preview' });
      return;
    }
    if (deciding && (asked !== 'workspace' || Object.keys(req.query).length !== 1
      || !req.is('application/json') || !validDecision(req.body))) {
      res.status(400).json({ code: 'invalid_decision' });
      return;
    }
    if (writing && (!req.is('application/json') || !validEdit(req.body))) {
      res.status(400).json({ code: 'invalid_review' });
      return;
    }
    if (asked !== undefined && asked !== 'workspace' && asked !== 'portfolio') {
      res.status(400).json({ code: 'invalid_scope' });
      return;
    }
    try {
      if (action === 'read' && req.query.status === '1') {
        res.json({ progress: await workspaceProgress(base, exclusions) });
        return;
      }
      const files = await Promise.all(scopes.map(scope => snapshotPath(base, scope)));
      const available = scopes.filter((_, i) => files[i] !== null);
      const scope = asked || available[0];
      const file = files[scopes.indexOf(scope)];
      const progress = writing || scope === 'portfolio' ? undefined : await workspaceProgress(base, exclusions);
      if (!file || !process.getuid) {
        res.status(404).json({ available, code: 'no_profile', progress });
        return;
      }
      const source = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = await source.stat();
        if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1
          || stat.size > MAX_BYTES || (stat.mode & 0o077)) throw new Error('Invalid profile');
        const snapshot = JSON.parse(await source.readFile('utf8'));
        const p = snapshot?.profile;
        if (snapshot?.version !== 1 || p?.localOnly !== (scope === 'workspace') || !Array.isArray(p?.projects)
          || !p?.graph?.preferences || typeof p?.reviewScope !== 'string' || !Number.isSafeInteger(p?.asOf)
          || (scope === 'portfolio' && p.viewerEnabled !== true)
          || p.exclusionsHash !== exclusions() || p.selectionHash !== await selectionHash(base, scope)
          || !(await snapshotPath(base, scope))) {
          res.status(409).json({ code: 'refresh_profile' });
          return;
        }
        const preferences = await localPreferences(dirname(file), p, writing ? req.body : undefined);
        if (writing) {
          res.json(preferences);
          return;
        }
        const eligible = scope === 'workspace' && preferences && progress?.phase === 'ready'
          && (progress.mode === 'preview' || progress.mode === 'continuity');
        const runtime = eligible
          ? await installedPreview(base, (await statusFile(join(base, 'workspace.json'))).data) : undefined;
        if (deciding) {
          const { project, path, approach, reason, evidence, share, revision } = req.body;
          const checkout = p.projects[project]?.previewCheckout;
          if (!runtime || !preferences || preferences.revision !== revision || p.asOf > Date.now()
            || typeof checkout !== 'string' || !/^[0-9a-f]{32}$/.test(checkout)) throw new ChangedProfile();
          if (previewBusy) {
            res.status(429).json({ code: 'preview_busy' });
            return;
          }
          previewBusy = true;
          try {
            const saved = await saveDecision(base, runtime, {
              checkout,
              selection: p.selectionHash,
              exclusions: p.exclusionsHash,
              path,
              approach,
              reason,
              evidence,
              share,
            });
            if (p.exclusionsHash !== exclusions() || p.selectionHash !== await selectionHash(base, scope)
              || !(await snapshotPath(base, scope))
              || (await localPreferences(dirname(file), p))?.revision !== revision) throw new ChangedProfile();
            res.json(saved);
          } catch (error) {
            if (error instanceof DecisionValidationError) {
              res.status(400).json({ code: error.code });
              return;
            }
            throw error;
          } finally { previewBusy = false; }
          return;
        }
        if (preview) {
          const { project, prompt, revision } = req.body;
          const checkout = p.projects[project]?.previewCheckout;
          if (!runtime || !preferences || preferences.revision !== revision || p.asOf > Date.now()
            || typeof checkout !== 'string' || !/^[0-9a-f]{32}$/.test(checkout)) throw new ChangedProfile();
          if (previewBusy) {
            res.status(429).json({ code: 'preview_busy' });
            return;
          }
          previewBusy = true;
          try {
            const packet = await previewPacket(base, runtime, {
              checkout, prompt, selection: p.selectionHash, exclusions: p.exclusionsHash,
            });
            // A concurrent edit, deletion or change in eligibility invalidates
            // even a successful result. Never release an older pin.
            if (p.exclusionsHash !== exclusions() || p.selectionHash !== await selectionHash(base, scope)
              || !(await snapshotPath(base, scope))
              || (await localPreferences(dirname(file), p))?.revision !== revision) throw new ChangedProfile();
            res.json({ packet });
          } finally { previewBusy = false; }
          return;
        }
        if (preferences) {
          if (preferences.recordChoices) p.recordChoices = preferences.recordChoices;
          const displayed = displayedPreferences(p);
          for (const [key, data] of Object.entries(preferences.reviews)) {
            Object.assign(displayed[key], data);
          }
        }
        res.json({ scope, available, profile: p, revision: preferences?.revision, progress,
          canPreview: runtime ? true : undefined });
      } finally { await source.close(); }
    } catch (error) {
      if (error instanceof ChangedProfile) {
        res.status(409).json({ code: 'refresh_profile' });
        return;
      }
      res.status(503).json({ code: 'profile_unavailable' });
    }
  };
  app.get('/api/memory/profile', requireLocalProfile, handle('read'));
  const writes = express.Router();
  writes.post('/preferences', requireLocalProfile, express.json({ limit: 4096 }), handle('edit'));
  writes.post('/preview', requireLocalProfile, express.json({ limit: 16384 }), handle('preview'));
  writes.post('/decision', requireLocalProfile, express.json({ limit: 8192 }), handle('decision'));
  app.use('/api/memory/profile', writes);
}
