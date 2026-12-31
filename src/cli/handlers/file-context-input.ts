import { homedir } from 'os';
import path from 'path';
import type { NormalizedHookInput } from '../types.js';

export const MAX_FILE_CONTEXT_PATHS = 10;

/**
 * Code Mode REPL scripts call tools with virtual tool_use ids prefixed `repl_`.
 * Their `edit()`/`write()` helpers run a whole-file Read to satisfy the
 * read-before-edit rule and the helper (not the model) consumes the result, so
 * the File Read Gate must not deny it: the denial blocks the write without
 * keeping the file out of the model's context. A script could already read the
 * same file through Bash, so the gate does not apply inside Code Mode at all.
 */
const REPL_INNER_TOOL_USE_ID_PREFIX = 'repl_';

/** Whether this event is a tool call a Code Mode REPL script made. */
export function isReplInnerToolCall(input: Pick<NormalizedHookInput, 'platform' | 'toolUseId'>): boolean {
  return input.platform === 'claude-code'
    && typeof input.toolUseId === 'string'
    && input.toolUseId.startsWith(REPL_INNER_TOOL_USE_ID_PREFIX);
}

/**
 * The `path` forms the by-file lookup sends, forward-slashed and de-duped: the
 * absolute path, the cwd-relative path and, for a file under the home
 * directory, its `~/` form. An observation can store the `~/` form a tool
 * argument used (agy's `read_file` takes the path the model typed), and a
 * lookup by the absolute path alone would miss it.
 */
export function fileHistoryQueryPaths(
  absolutePath: string,
  relativePath: string,
  homeDirectory: string = homedir(),
): string[] {
  const absoluteForward = absolutePath.split(path.sep).join('/');
  const homeForward = homeDirectory.split(path.sep).join('/');
  const homeRelative = absoluteForward.startsWith(homeForward + '/')
    ? '~/' + absoluteForward.slice(homeForward.length + 1)
    : '';
  return Array.from(new Set([absoluteForward, relativePath, homeRelative].filter(Boolean)));
}
