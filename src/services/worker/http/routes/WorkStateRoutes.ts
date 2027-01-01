import express, { Request, Response } from 'express';
import { join } from 'node:path';
import { z } from 'zod';
import { DatabaseManager } from '../../DatabaseManager.js';
import { BaseRouteHandler } from '../BaseRouteHandler.js';
import { validateBody } from '../middleware/validateBody.js';
import { isProjectExcluded } from '../../../../utils/project-filter.js';
import { SettingsDefaultsManager } from '../../../../shared/SettingsDefaultsManager.js';
import { DATA_DIR, USER_SETTINGS_PATH } from '../../../../shared/paths.js';
import { getProjectContext } from '../../../../utils/project-name.js';
import { logger } from '../../../../utils/logger.js';
import { redactJsonStrings } from '../../../../utils/redaction.js';
import type { WorkStateFields } from '../../../sqlite/work-state.js';
import { isMyRulesList } from '../../../work-view/my-rules.mjs';
import { isForeignBrowserRead, isForeignLoopbackBrowserWrite } from './SettingsRoutes.js';
import { isMyFocusList } from '../../../work-view/my-focus.mjs';
import { isOwnerGoalsList } from '../../../work-view/owner-goals.mjs';
import { isTopOfMindList } from '../../../work-view/top-of-mind-lists.mjs';
import {
  isWorkStateFields,
  isWorkStateFieldValueMap,
  MAX_WORK_STATE_FIELDS_JSON_CHARS,
  ownerGoalsRowRefusal,
} from '../../../../shared/work-state-fields.js';
import { isSharedWorkList } from '../../../work-view/shared-records.mjs';
import { isClosedWorkStateStatus } from '../../../work-view/work-state-status.mjs';
import { buildWorkStateGuardContext, checkWorkStateWrite } from '../work-state-write-guard.js';
import { resolveWorkStateCloseAcrossLists, workStateWriteKeys, WORK_STATE_CLOSE_TASK_ID_FIELD } from '../work-state-close.js';
import {
  foldWorkStateList,
  fitWorkStateLines,
  renderWorkStateLines,
  WORK_STATE_SECTION_CHARACTER_LIMIT,
} from '../../../context/sections/WorkStateRenderer.js';

export { MAX_WORK_STATE_FIELDS_JSON_CHARS, ownerGoalsRowRefusal };

// The value rules live in shared/work-state-fields.ts, so the grouped-write
// helper refuses exactly what this route refuses. The shape check is kept
// separate to preserve the distinct zod messages for an empty or oversized map.
const workStateFieldsSchema = z.custom<WorkStateFields>(isWorkStateFieldValueMap,
  'fields must map non-empty keys to strings, safe finite numbers, booleans or null',
).transform(fields => ({ ...fields }));

const workStateWriteSchema = z.object({
  cwd: z.string().refine(cwd => cwd.trim().length > 0, 'cwd is required'),
  list: z.string().trim().min(1).max(200).refine(list => !isSharedWorkList(list), 'This list is reserved for shared My Work records'),
  fields: workStateFieldsSchema
    .refine(fields => Object.keys(fields).length > 0, 'fields must set at least one key')
    // An empty map already has its own message above; don't add a second one here.
    .refine(fields => Object.keys(fields).length === 0 || isWorkStateFields(fields),
      `fields must be at most ${MAX_WORK_STATE_FIELDS_JSON_CHARS} characters as JSON`),
});

/**
 * Surface for `work_state_entries`, the agent's canonical to-do lists and
 * working state, called by the work_state_write / work_state_read MCP tools with
 * the session's cwd. A write lands under the checkout's primary project key,
 * except that a worktree's close of its parent's item lands under the parent, and
 * a write that closes a merged project's item, or names it by id, under that
 * project; a read covers every key the checkout reads (worktree parent included),
 * the same scope SessionStart shows. Both answer in plain text for the agent.
 */
export class WorkStateRoutes extends BaseRouteHandler {
  constructor(
    private dbManager: DatabaseManager,
    private writeGuardPath = join(DATA_DIR, 'work-state-write-guard.json'),
  ) {
    super();
  }

  setupRoutes(app: express.Application): void {
    app.post('/api/work-state/entries', validateBody(workStateWriteSchema), this.handleWrite.bind(this));
    app.get('/api/work-state', this.handleRead());
    app.get('/api/work-state/export', this.handleRead(true));
  }

  private handleWrite = this.wrapHandler(async (req: Request, res: Response): Promise<void> => {
    // These rows are the agent's canonical to-do lists, so other localhost pages
    // may not write them. Origin-less callers (the work_state_write MCP tool,
    // save_goals.py) keep the existing loopback-trust model.
    if (isForeignLoopbackBrowserWrite(req)) {
      res.status(403).json({ error: 'Work-state writes from a different localhost origin are not allowed' });
      return;
    }
    const { cwd, list, fields: writtenFields } = req.body as z.infer<typeof workStateWriteSchema>;
    // Redacted before anything reads them: the write guard, the stored row, which
    // syncs and is shown at every SessionStart, and the reply all see this copy.
    const fields = redactJsonStrings(writtenFields);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');

    const settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH);
    if (isProjectExcluded(cwd, settings.CLAUDE_MEM_EXCLUDED_PROJECTS)) {
      logger.debug('WORKER', 'Work state write skipped for an excluded project', { cwd, list });
      res.send('Not saved: this project is excluded from claude-mem (CLAUDE_MEM_EXCLUDED_PROJECTS).');
      return;
    }

    // My Rules rows become the user-level CLAUDE.md import (MY-RULES.md), so they are written only by the
    // origin-checked /api/work-view/rules handler, never by an agent session or another local page.
    if (isMyRulesList(list)) {
      res.status(403).send(`Not saved: "${list}" is written only from My Rules in the claude-mem viewer.`);
      return;
    }
    // My Focus rows are the owner's areas and placements; only the origin-checked /api/work-view/focus handler writes them.
    if (isMyFocusList(list)) {
      res.status(403).send(`Not saved: "${list}" is written only from My Focus in the claude-mem viewer.`);
      return;
    }
    // Top-of-mind rows are markers and their timeline, kept in their own project; only /api/top-of-mind writes them.
    if (isTopOfMindList(list)) {
      res.status(403).send(`Not saved: "${list}" is written only by the top_of_mind_mark tool.`);
      return;
    }

    const checkout = getProjectContext(cwd);
    const store = this.dbManager.getSessionStore();

    // Resolve a close directive (close_task_id) by item id, or refuse a close of a task name
    // the list has never had (naming the open items), before anything validates or stores the
    // write: the guard and the stored row both see the effective fields, never the directive
    // itself (upstream #7688: an exact-string close otherwise orphans the original item and
    // appends a duplicate). An empty task string is list-level state, like a missing task, so
    // it never counts as a close. Only a write that could target an existing item pays the
    // history read; plain updates keep the zero-read path.
    const mayTargetAnItem = fields[WORK_STATE_CLOSE_TASK_ID_FIELD] !== undefined
      || (fields.task !== undefined && fields.task !== null && fields.task !== '' && isClosedWorkStateStatus(fields.status));
    let effectiveFields = fields;
    let targetProject = checkout.primary;
    let writeKeys = [checkout.primary];
    if (mayTargetAnItem) {
      const entries = store.getWorkStateEntries(checkout.allProjects, list);
      // A worktree and a submodule also read their parent, and an environment what it inherits; any other checkout reads only names of its own.
      const ownKeys = checkout.isWorktree || checkout.isSubmodule || checkout.keySource === 'environment' ? [checkout.primary] : checkout.allProjects;
      const resolution = resolveWorkStateCloseAcrossLists(entries, store.getProjectReadKeys(ownKeys), checkout.primary, list, fields);
      if (resolution.kind === 'refusal') {
        res.status(resolution.status).send(`Not saved: ${resolution.reason}`);
        return;
      }
      effectiveFields = resolution.fields;
      targetProject = resolution.project;
      writeKeys = targetProject === checkout.primary ? workStateWriteKeys(entries, checkout, effectiveFields) : [targetProject];
      // Resolution swaps the directive for the target item's full task string and may add a
      // closing status, so the effective map can outgrow the size the incoming map passed;
      // hold resolved writes to the same saved-fields bound the schema enforces.
      if (JSON.stringify(effectiveFields).length > MAX_WORK_STATE_FIELDS_JSON_CHARS) {
        res.status(400).send(`Not saved: fields must be at most ${MAX_WORK_STATE_FIELDS_JSON_CHARS} characters as JSON.`);
        return;
      }
    }

    // Goals rows are validated, not blocked: save_goals.py writes them here. An item of a kind My Work cannot read
    // would stop the whole view (the reader throws rather than guess), so it is refused at the door.
    if (isOwnerGoalsList(list)) {
      const refusal = ownerGoalsRowRefusal(effectiveFields);
      if (refusal) { res.status(400).send(`Not saved: ${refusal}`); return; }
    }

    // A guard set on the merged project covers this write too.
    const scope = { project: targetProject, projects: [...new Set([...checkout.allProjects, targetProject])], list };
    let snapshot: ReturnType<typeof buildWorkStateGuardContext> | undefined;
    const check = await checkWorkStateWrite(this.writeGuardPath, scope, () => {
      snapshot = buildWorkStateGuardContext(store.getWorkStateEntries(checkout.allProjects, list), scope, effectiveFields);
      return snapshot;
    });
    if (check.refusal) {
      res.status(409).send(`Not saved: ${check.refusal}`);
      return;
    }
    if (
      check.checked
      && (!snapshot || JSON.stringify(buildWorkStateGuardContext(store.getWorkStateEntries(checkout.allProjects, list), scope, effectiveFields)) !== JSON.stringify(snapshot))
    ) {
      res.status(409).send('Not saved: the task changed during its write check. Read its current state and retry.');
      return;
    }
    // Together or not at all: half a close would leave the checkouts disagreeing.
    store.db.transaction(() => {
      for (const project of writeKeys) store.appendWorkStateEntry({ project, listName: list, fields: effectiveFields });
    })();
    logger.debug('WORKER', 'Work state entry saved', { projects: writeKeys, list });
    // The row is a `work_state` sync op: nudge the push drain (null when sync is off).
    this.dbManager.getCloudSync()?.notify();
    // Only what is still open, cut like the SessionStart section, so a long-kept
    // list does not repeat its closed items on every write.
    const openLines = renderWorkStateLines(store.getWorkStateEntries(checkout.allProjects, list), Date.now());
    const saved = `Saved to "${list}" in ${writeKeys.join(' and ')}.`;
    res.send(openLines.length > 0
      ? fitWorkStateLines(`${saved} Still open in it:`, openLines, WORK_STATE_SECTION_CHARACTER_LIMIT)
      : `${saved} Nothing in it is open now.`);
  });

  private handleRead = (exportHistory = false) => this.wrapHandler((req: Request, res: Response): void => {
    // The read still resolves the project from `cwd`, and that resolution runs
    // `git` in it (findGitRepoRoot), so another browser page must not choose
    // the directory, even with a no-cors fetch that sends no Origin. Hooks, the
    // CLI and the MCP tool send no browser headers and keep working.
    if (isForeignBrowserRead(req)) {
      res.status(403).json({ error: 'Forbidden', message: 'Work-state reads from another browser page are not allowed' });
      return;
    }
    const cwd = typeof req.query.cwd === 'string' ? req.query.cwd : '';
    if (!cwd.trim()) {
      this.badRequest(res, 'cwd is required');
      return;
    }
    const list = typeof req.query.list === 'string' && req.query.list.trim() ? req.query.list.trim() : undefined;
    const includeClosed = req.query.includeClosed === 'true';

    const checkout = getProjectContext(cwd);
    const entries = this.dbManager.getSessionStore().getWorkStateEntries(checkout.allProjects, list);
    // Export the ordered patches, including closures and cleared fields, rather
    // than the presentation text that an MCP client may have to shorten.
    if (exportHistory) {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', 'attachment; filename="work-state.json"');
      res.json({ version: 1, project: checkout.primary, projects: checkout.allProjects, list: list ?? null, entries });
      return;
    }
    const lines = renderWorkStateLines(entries, Date.now(), includeClosed, true);

    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    if (lines.length > 0) {
      res.send(lines.join('\n'));
    } else if (includeClosed) {
      res.send(`Nothing recorded${list ? ` in "${list}"` : ''} for ${checkout.primary}.`);
    } else {
      res.send(`Nothing open${list ? ` in "${list}"` : ''} for ${checkout.primary}. Pass includeClosed to see closed items.`);
    }
  });
}
