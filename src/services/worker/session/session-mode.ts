import { ModeManager } from '../../domain/ModeManager.js';
import type { ModeConfig } from '../../domain/types.js';
import type { ActiveSession } from '../../worker-types.js';

/**
 * Platforms whose sessions are observed in their own mode when no project or
 * GStack mode applies. An iMessage session is a group chat, not code work, so
 * it records decisions, plans and promises instead of bug fixes and features.
 * A GBrain import session reads the owner's knowledge pages, so it records
 * people, companies, meetings and facts.
 */
const PLATFORM_MODES: ReadonlyMap<string, string> = new Map([
  ['imessage', 'group-chat'],
  ['gbrain', 'gbrain'],
]);

/** The mode a platform's sessions use by default, or null for the global mode. */
export function platformModeId(platformSource: string | null | undefined): string | null {
  if (!platformSource) return null;
  return PLATFORM_MODES.get(platformSource) ?? null;
}

/**
 * The mode one observer session uses: its project or GStack mode when it has
 * one, then its platform's mode (iMessage: `group-chat`, GBrain: `gbrain`), otherwise the
 * worker's global mode. Never changes the global mode, so two projects with
 * different modes can be observed at the same time.
 */
export function resolveSessionMode(
  session: (Pick<ActiveSession, 'modeOverride'> & { platformSource?: string | null }) | null | undefined,
): ModeConfig {
  const modes = ModeManager.getInstance();
  if (session?.modeOverride) return modes.resolveMode(session.modeOverride);
  const platformMode = platformModeId(session?.platformSource);
  return platformMode ? modes.resolveMode(platformMode) : modes.getActiveMode();
}
