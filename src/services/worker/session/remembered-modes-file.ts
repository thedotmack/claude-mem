import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { writeJsonFileAtomic } from '../../../shared/atomic-json.js';
import { logger } from '../../../utils/logger.js';
import type { SessionModeSource } from '../../worker-types.js';

/** A session's project or GStack mode, kept past its live session. */
export interface RememberedMode {
  modeId: string;
  source: SessionModeSource;
}

export type RememberedModeEntries = Array<[number, RememberedMode]>;

/** Where the worker keeps each session's mode across restarts. */
export function rememberedModesFilePath(dataDir: string): string {
  return join(dataDir, 'session-modes.json');
}

function isRememberedMode(value: unknown): value is RememberedMode {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Record<string, unknown>;
  return typeof entry.modeId === 'string'
    && entry.modeId.length > 0
    && (entry.source === 'project' || entry.source === 'gstack');
}

/**
 * Read the remembered modes, oldest first. A missing, unreadable or malformed
 * file gives none, so a session falls back to the global mode as before.
 */
export function loadRememberedModes(filePath: string): RememberedModeEntries {
  if (!existsSync(filePath)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf-8'));
    const sessions = (parsed as { sessions?: unknown } | null)?.sessions;
    if (!Array.isArray(sessions)) return [];
    const entries: RememberedModeEntries = [];
    for (const item of sessions) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      const [sessionDbId, mode] = item;
      if (!Number.isSafeInteger(sessionDbId) || sessionDbId <= 0 || !isRememberedMode(mode)) continue;
      entries.push([sessionDbId, { modeId: mode.modeId, source: mode.source }]);
    }
    return entries;
  } catch (error) {
    logger.warn('SESSION', 'Ignoring unreadable session modes file', { filePath }, error as Error);
    return [];
  }
}

/** Write the remembered modes, oldest first. */
export function saveRememberedModes(filePath: string, entries: RememberedModeEntries): void {
  writeJsonFileAtomic(filePath, { schemaVersion: 1, sessions: entries });
}
