import { ModeManager } from '../../domain/ModeManager.js';
import type { ModeConfig } from '../../domain/types.js';
import type { ActiveSession } from '../../worker-types.js';

/**
 * The mode one observer session uses: its project or GStack mode when it has
 * one, otherwise the worker's global mode. Never changes the global mode, so
 * two projects with different modes can be observed at the same time.
 */
export function resolveSessionMode(session: Pick<ActiveSession, 'modeOverride'> | null | undefined): ModeConfig {
  const modes = ModeManager.getInstance();
  return session?.modeOverride ? modes.resolveMode(session.modeOverride) : modes.getActiveMode();
}
