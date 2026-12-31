import { posix, win32 } from 'node:path';
import express, { Request, Response } from 'express';
import { z } from 'zod';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import type { DatabaseManager } from '../../DatabaseManager.js';
import { saveMemory } from '../../../memory/save-memory.js';
import { logger } from '../../../../utils/logger.js';
import { getProjectContext, isAbsoluteFilesystemPath, normalizeExplicitProject } from '../../../../utils/project-name.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';
import { jsonTextBytes, noteTextMaxBytes, PROJECT_MAX_UTF8_BYTES } from '../../../../shared/setup-note-limits.js';
import type { MemorySaveRefusalReason } from '../../../../shared/memory-save-refusal.js';
import { observationLabel, observationModelLabel } from '../../../../shared/observation-provenance.js';

const optionalLabel = z.string().trim().refine(value => !!observationLabel(value), 'Expected a known identifier of up to 200 characters').optional();
const saveMemorySchema = z.object({
  text: z.string().trim().min(1),
  title: z.string().optional(),
  project: z.string().optional(),
  platformSource: optionalLabel,
  source: optionalLabel,
  model: z.string().trim().refine(value => !!observationModelLabel(value), 'Expected a known model identifier').optional(),
  provider: optionalLabel,
  producer: optionalLabel,
  transport: optionalLabel,
  observedModel: optionalLabel,
  agentType: optionalLabel,
  agentId: optionalLabel,
  metadata: z.record(z.string(), z.unknown()).optional(),
  cwd: z.string().optional(),
}).strict();

export class MemoryRoutes extends BaseRouteHandler {
  constructor(
    private dbManager: DatabaseManager,
    private defaultProject: string
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.post('/api/memory/save', validateBody(saveMemorySchema), this.handleSaveMemory.bind(this));
  }

  private handleSaveMemory = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    // An explicit save writes a user-visible memory observation, so other
    // localhost pages may not trigger it. Origin-less clients (the MCP
    // save_memory tool, Hermes, grok-bot) keep the existing loopback-trust model.
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Memory saves from a different localhost origin are not allowed' });
      return;
    }
    const { cwd, ...input } = req.body as z.infer<typeof saveMemorySchema>;
    const setupHandoff = req.query?.setupHandoff === 'true';
    const checkout = cwd?.trim() ? cwd : undefined;
    // Loaded even without cwd: an excluded checkout named as an absolute
    // project path must still be refused.
    const excluded = process.env.CLAUDE_MEM_EXCLUDED_PROJECTS
      ?? SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH).CLAUDE_MEM_EXCLUDED_PROJECTS;
    // Setup accepts pasted paths. Also check the canonical spelling for redundant
    // separators and dot segments, without replacing the checkout used for resolution.
    const excludedCheckout = (path: string) => {
      if (isProjectExcluded(path, excluded)) return true;
      if (!setupHandoff || !excluded) return false;
      // A leading // can be a UNC share or redundant POSIX separators. Check both.
      // Compare UNC share roots without a trailing slash, as the glob matcher does.
      const matchesFolder = (normalized: string) => {
        const root = /^(?:[A-Za-z]:)?[\\/]$/.test(normalized);
        const folder = root ? normalized : normalized.replace(/[\\/]$/, '');
        return folder !== path && isProjectExcluded(folder, excluded);
      };
      return (path.startsWith('/') && matchesFolder(posix.normalize(path)))
        || ((!path.startsWith('/') || path.startsWith('//')) && matchesFolder(win32.normalize(path)));
    };
    if (checkout && excludedCheckout(checkout)) {
      res.json({ success: false, skipped: true, reason: 'project_excluded' satisfies MemorySaveRefusalReason });
      return;
    }
    const rawProject = input.project?.trim() || (typeof input.metadata?.project === 'string' ? input.metadata.project.trim() : '');
    if (rawProject && isAbsoluteFilesystemPath(rawProject)) {
      if (excludedCheckout(rawProject)) {
        res.json({ success: false, skipped: true, reason: 'project_excluded' satisfies MemorySaveRefusalReason });
        return;
      }
      // An absolute path names a checkout, not a project: reduce it so the save
      // cannot create an orphan project keyed by the path.
      const normalized = normalizeExplicitProject(rawProject);
      input.project = normalized;
      // Only rewrite a metadata project that is itself a path: a plain string
      // there is the caller's own label and must survive normalization.
      if (typeof input.metadata?.project === 'string' && isAbsoluteFilesystemPath(input.metadata.project)) {
        input.metadata = { ...input.metadata, project: normalized };
      }
    } else if (checkout && !rawProject) {
      input.project = getProjectContext(checkout).primary;
    }
    // Setup offers a lookup prompt after saving. Check the actual stored identity, which may
    // be a short project for a deep checkout or a longer configured alias for a short path.
    if (setupHandoff) {
      // The handoff form usually has no checkout. Honor exclusions on the name the
      // person entered, or the configured identity that a checkout resolves to.
      const project = input.project?.trim() ?? '';
      if (isProjectExcluded(project, excluded)) {
        res.json({ success: false, skipped: true, reason: 'project_excluded' satisfies MemorySaveRefusalReason });
        return;
      }
      input.project = project;
      if (!project || Buffer.byteLength(project, 'utf8') > PROJECT_MAX_UTF8_BYTES ||
          jsonTextBytes(input.text) > noteTextMaxBytes({ project, title: input.title ?? '' })) {
        res.status(400).json({ error: 'Shorten the project name or note before saving.' });
        return;
      }
    }
    const result = saveMemory(this.dbManager, this.defaultProject, input, checkout ? { projectRoot: checkout } : undefined);
    logger.debug('HTTP', 'Explicit memory request completed', { id: result.id });
    res.json(result);
  });
}
