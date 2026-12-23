import { openCodeRecoverySource } from './opencode-source.js';
import type { WorkStateRecoverySource } from './types.js';

export const WORK_STATE_RECOVERY_SOURCES: ReadonlyArray<WorkStateRecoverySource> = [
  openCodeRecoverySource,
];

export function listRecoverySourceIds(): string[] {
  return WORK_STATE_RECOVERY_SOURCES.map(source => source.id);
}

export function getRecoverySource(id: string): WorkStateRecoverySource | undefined {
  const normalized = id.trim().toLowerCase();
  return WORK_STATE_RECOVERY_SOURCES.find(source => source.id === normalized);
}
