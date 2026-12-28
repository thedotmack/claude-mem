// Gives each Cursor conversation the memory timeline once.
//
// Cursor runs every matching hook from every source and joins their
// additional_context, so one conversation can ask for the timeline several times:
//   - hooks.json at user and project scope, the Cursor marketplace plugin, and
//     the Claude Code plugin Cursor loads can each have a session-start hook;
//   - a hooks.json from an older install asks on beforeSubmitPrompt, which is
//     every prompt. Those installs get the timeline with their first prompt.
// The first hook with an answer claims the conversation; the rest stay quiet.
//
// A checkout set up with `claude-mem cursor install` also has the timeline in an
// always-applied rule file. While that file holds it, the hooks leave it out.
import { existsSync, readFileSync, realpathSync } from 'fs';
import { join } from 'path';
import { CURSOR_CONTEXT_PENDING, cursorContextFile, readCursorRegistry } from '../utils/cursor-utils.js';
import { resolveDataDir } from './paths.js';
import { sessionMarkerFiles } from './session-marker-files.js';
import { logger } from '../utils/logger.js';

const deliveredContext = sessionMarkerFiles('cursor-context-delivered', 'cursor-context-gate');

export function cursorContextDelivered(conversationId: string | undefined): boolean {
  return Boolean(conversationId) && deliveredContext.has(conversationId!);
}

/** True for the one hook process that may deliver this conversation's context. */
export function claimCursorContext(conversationId: string | undefined): boolean {
  return !conversationId || deliveredContext.claim(conversationId);
}

/** Whether this checkout's rule file is kept up to date and already holds the timeline. */
export function cursorRuleHoldsTimeline(project: string, workspace: string): boolean {
  try {
    const registry = readCursorRegistry(join(resolveDataDir(), 'cursor-projects.json'));
    const registered = Object.hasOwn(registry, project) ? registry[project].workspacePath : undefined;
    const rule = cursorContextFile(workspace);
    return registered !== undefined
      && existsSync(rule)
      && existsSync(registered)
      && realpathSync(registered) === realpathSync(workspace)
      && !readFileSync(rule, 'utf8').includes(CURSOR_CONTEXT_PENDING);
  } catch (error) {
    logger.warn('HOOK', 'Could not read the Cursor context rule; the hook delivers the timeline', {
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}
