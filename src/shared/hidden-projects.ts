// SPDX-License-Identifier: Apache-2.0
/**
 * Projects no person works in, kept out of the places people and agents look
 * by default: the observer's own sessions, and top of mind's records (rules,
 * tools, how-to nodes and misses, written as observations under their own
 * project). Only the display, search, list, pagination, live-broadcast, export
 * and vector-index sites use this list. Cleanups that act on the observer
 * project (CleanupV12_4_3) keep naming it alone, so they never count or delete
 * top-of-mind rows. A record here still opens by id.
 */
import { OBSERVER_SESSIONS_PROJECT } from './paths.js';
import { TOP_OF_MIND_PROJECT } from '../services/work-view/top-of-mind-lists.mjs';

export const HIDDEN_DISPLAY_PROJECTS: readonly string[] = [OBSERVER_SESSIONS_PROJECT, TOP_OF_MIND_PROJECT];

/** `<column> NOT IN (?, ?)` with its parameters: the clause every display site adds. */
export function hiddenDisplayProjectsSql(column: string): { sql: string; params: string[] } {
  return { sql: `${column} NOT IN (${HIDDEN_DISPLAY_PROJECTS.map(() => '?').join(', ')})`, params: [...HIDDEN_DISPLAY_PROJECTS] };
}

export function isHiddenDisplayProject(project: string | null | undefined): boolean {
  return typeof project === 'string' && HIDDEN_DISPLAY_PROJECTS.includes(project);
}
