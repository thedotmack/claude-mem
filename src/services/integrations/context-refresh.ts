import path from 'path';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { branchHeadQuery, readBranchHead } from '../../utils/git-head.js';

/** Each rules file belongs to its own checkout, which can switch branches between refreshes. */
export function workspaceBranchQuery(
  workspace: string,
  settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH, true, { readOnly: true }),
): string {
  return settings.CLAUDE_MEM_BRANCH_SCOPED_MEMORY === 'false' ? '' : branchHeadQuery(readBranchHead(workspace));
}

const activeRefreshes = new Map<string, { started: number; published: number; pending: number }>();

/**
 * Overlapping summaries can fetch snapshots that finish in reverse order.
 * Once a later refresh publishes, an earlier one must not replace its file.
 * Failed reads/writes do not supersede a usable earlier response. Keep only
 * counters while requests are in flight; this queues or retries no work.
 */
export async function publishContextRefresh(
  file: string,
  fetchContext: () => Promise<string>,
  publish: (context: string) => boolean,
): Promise<boolean> {
  const key = path.resolve(file);
  const state = activeRefreshes.get(key) ?? { started: 0, published: 0, pending: 0 };
  activeRefreshes.set(key, state);
  const sequence = ++state.started;
  state.pending++;
  try {
    const context = await fetchContext();
    if (!context.trim() || sequence < state.published) return false;
    if (!publish(context)) return false;
    state.published = sequence;
    return true;
  } finally {
    if (--state.pending === 0) activeRefreshes.delete(key);
  }
}
