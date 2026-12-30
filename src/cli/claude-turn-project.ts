import { normalizePlatformSource } from '../shared/platform-source.js';
import { getProjectContext } from '../utils/project-name.js';
import type { NormalizedHookInput } from './types.js';

/**
 * The project the current turn runs in, for a Claude Code event. Its hooks
 * name the running session's own directory (CLAUDE_PROJECT_DIR), which changes
 * when `claude --resume` continues a conversation in another checkout, so
 * every event of a turn names the same project. Other hosts send the directory
 * a tool ran in, which says nothing about the turn.
 */
export function claudeTurnProject(input: NormalizedHookInput): { turnProject?: string } {
  if (normalizePlatformSource(input.platform) !== 'claude' || !input.cwd) return {};
  return { turnProject: getProjectContext(input.cwd).primary };
}
