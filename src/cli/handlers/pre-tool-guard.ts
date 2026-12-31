import { Database } from 'bun:sqlite';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { observationsForInjection } from '../../services/context/ManualMemory.js';
import { resolveBranchScope } from '../../services/git/branch-visibility.js';
import { selectRuntime } from '../../services/hooks/runtime-selector.js';
import { getObservationsByFilePath } from '../../services/sqlite/observations/get.js';
import { epochMs } from '../../shared/epoch-ms.js';
import { loadFromFileOnce } from '../../shared/hook-settings.js';
import { isPreToolGuardEnabled, PRE_TOOL_GUARD_MATCHER } from '../../shared/pre-tool-guard-hook-selection.js';
import { resolveDbPath } from '../../shared/paths.js';
import { shouldTrackProject } from '../../shared/should-track-project.js';
import type { ObservationRecord } from '../../types/database.js';
import { logger } from '../../utils/logger.js';
import { getProjectContextWithRoot } from '../../utils/project-name.js';
import { stripMemoryTags } from '../../utils/tag-stripping.js';
import { withinHookDeadline } from '../hook-deadline.js';
import type { EventHandler, NormalizedHookInput } from '../types.js';
import { claimFileContextInjection } from './file-context-dedupe.js';
import { fileHistoryQueryPaths, isReplInnerToolCall, MAX_FILE_CONTEXT_PATHS } from './file-context-input.js';
import { preToolBranchHead } from './memory-search.js';

const EDIT_GUARD_TOOLS = new RegExp(PRE_TOOL_GUARD_MATCHER);
const SKIP = { continue: true, suppressOutput: true };

export function isEditGuardTool(name: string | undefined): boolean {
  return !!name && EDIT_GUARD_TOOLS.test(name);
}

function editPaths({ cwd, toolInput }: NormalizedHookInput): Set<string> {
  const paths = new Set<string>();
  function add(value: unknown) {
    if (typeof value === 'string' && value.trim() && !value.includes('\0')) paths.add(path.resolve(cwd, value));
  }
  if (toolInput && typeof toolInput === 'object') {
    const args = toolInput as Record<string, unknown>;
    add(args.file_path);
    add(args.path);
    if (Array.isArray(args.edits)) {
      for (const edit of args.edits) {
        if (paths.size >= MAX_FILE_CONTEXT_PATHS) break;
        add(edit?.file_path);
      }
    }
  }
  return paths;
}

const guardIcons: Record<string, string> = { decision: '⚖️', security_alert: '🚨', security_note: '🔒' };

function guardLine({ id, type, title, subtitle, narrative }: ObservationRecord): string {
  const icon = guardIcons[type] ?? '⚠️';
  const safeTitle = stripMemoryTags(title || 'Untitled').replace(/\s+/g, ' ').trim().slice(0, 160) || 'Untitled';
  const detail = stripMemoryTags(subtitle || narrative || '').replace(/\s+/g, ' ').trim().slice(0, 180);
  return `- #${id} ${icon} ${safeTitle}${detail ? ' — ' + detail : ''}`;
}

// A write can target a small file or one that does not exist yet. Only look
// at indexed memory, never the target's contents, size, or modification time.
export const preToolGuardHandler: EventHandler = {
  async execute(input) {
    if (!isEditGuardTool(input.toolName) || input.reviewOnly || input.toolTargetIsRemote ||
        input.agentId || isReplInnerToolCall(input) || !input.cwd?.trim()) return SKIP;
    try {
      const started = Date.now();
      const settings = loadFromFileOnce();
      if (!isPreToolGuardEnabled(settings.CLAUDE_MEM_PRE_TOOL_GUARD) || selectRuntime() === 'server' ||
          !shouldTrackProject(input.cwd)) return SKIP;
      const configured = Number.parseInt(settings.CLAUDE_MEM_PRE_TOOL_GUARD_TIMEOUT_MS, 10);
      const budget = Number.isFinite(configured) ? Math.min(1000, Math.max(50, configured)) : 300;
      const deadline = Math.min(started + budget, input.hookDeadlineAt ?? Infinity);
      const targets = editPaths(input);
      const dbPath = resolveDbPath();
      if (!targets.size || Date.now() >= deadline || !existsSync(dbPath)) return SKIP;

      const { context, repoRoot } = getProjectContextWithRoot(input.cwd, undefined, deadline);
      if (!context.allProjects.length || Date.now() >= deadline) return SKIP;
      const branchScope = await withinHookDeadline(deadline, () =>
        resolveBranchScope(input.cwd, { head: preToolBranchHead(input.cwd) }));
      if (branchScope === undefined || Date.now() >= deadline) return SKIP;
      const db = new Database(dbPath, { readonly: true });
      const blocks: string[] = [];
      try {
        if (Date.now() >= deadline) return SKIP;
        db.run(`PRAGMA busy_timeout = ${Math.min(100, budget)}`);
        db.run('PRAGMA query_only = ON');
        for (const absolute of targets) {
          if (Date.now() >= deadline) break;
          const relative = path.relative(input.cwd, absolute).split(path.sep).join('/');
          const paths = fileHistoryQueryPaths(absolute, relative);
          if (repoRoot) {
            const fromRoot = path.relative(repoRoot, absolute).split(path.sep).join('/');
            if (fromRoot && fromRoot !== '..' && !fromRoot.startsWith('../') && !path.isAbsolute(fromRoot)) paths.push(fromRoot);
          }
          const rows = observationsForInjection(getObservationsByFilePath(db, paths, {
            projects: context.allProjects,
            platformSource: settings.CLAUDE_MEM_SESSION_START_INCLUDE_ALL_SOURCES === 'true' ? undefined : input.platform,
            branchScope, activeGuardOnly: true, limit: 5,
          }));
          if (!rows.length || Date.now() >= deadline) continue;
          if (!claimFileContextInjection(input.sessionId, 'guard:' + absolute, epochMs(rows[0].created_at_epoch), deadline)) continue;
          blocks.push([
            `## Active Memory Guard for ${relative.replace(/[\r\n]/g, ' ')}`,
            ...rows.map(guardLine),
            'Check these constraints before editing. Retrieve the listed observations by ID if needed.',
          ].join('\n'));
        }
      } finally {
        db.close();
      }
      return blocks.length ? {
        hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: blocks.join('\n\n') },
      } : SKIP;
    } catch (error) {
      logger.debug('HOOK', 'Skipping active memory guard', { error: String(error) });
      return SKIP;
    }
  },
};
