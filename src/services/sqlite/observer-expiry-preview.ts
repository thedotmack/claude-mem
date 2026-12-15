// SPDX-License-Identifier: Apache-2.0

import type { Database } from 'bun:sqlite';
import type { SettingsDefaults } from '../../shared/SettingsDefaultsManager.js';
import { expiryFingerprint } from '../../shared/observer-expiry.js';
import { DEFAULT_PLATFORM_SOURCE } from '../../shared/platform-source.js';
import { buildRecoveryManifest } from './observer-coverage.js';

/** Paste only the fingerprints field, one colon-separated list per line. */
export function parseExpiryFingerprints(text: string): string[] {
  const entries = text.trim().split(/:|\r?\n/);
  if (entries.some(value => !/^[a-f0-9]{64}$/.test(value))) {
    throw new Error('Expected expiry fingerprints only');
  }
  return entries;
}

/**
 * Local evidence only. An expired event and an uncovered source row can
 * coincide even if another request is still in flight. Never use this as
 * authorization to run the (potentially much wider) session manifest.
 */
export function previewObserverExpiry(
  db: Database, settings: SettingsDefaults, sessionDbId: number, fingerprints: readonly string[],
) {
  if (!Number.isSafeInteger(sessionDbId) || sessionDbId < 1) throw new Error('Expected a session row ID');
  const session = db.query<{ content_session_id: string; platform_source: string | null }, [number]>(
    'SELECT content_session_id, platform_source FROM sdk_sessions WHERE id = ?',
  ).get(sessionDbId);
  if (!session?.content_session_id) throw new Error('Missing source session');

  const requested = new Set(fingerprints);
  const matches = new Map<string, number | null>();
  // Count collisions before filtering eligibility. Even a committed sibling
  // makes an otherwise unique unobserved row unsafe to attribute.
  const rows = db.query<{ id: number; tool_use_id: string }, [number]>(
    'SELECT id, tool_use_id FROM tool_uses WHERE session_db_id = ? AND tool_use_id IS NOT NULL',
  ).all(sessionDbId);
  for (const row of rows) {
    if (!row.tool_use_id.trim()) continue;
    const fingerprint = expiryFingerprint(sessionDbId, row.tool_use_id);
    if (requested.has(fingerprint)) matches.set(fingerprint, matches.has(fingerprint) ? null : row.id);
  }

  const manifest = buildRecoveryManifest(db, settings, {
    platformSource: session.platform_source || DEFAULT_PLATFORM_SOURCE,
    contentSessionId: session.content_session_id,
  });
  const eligible = new Set(manifest.candidateIds);
  const matchedIds: number[] = [];
  let ambiguous = 0;
  for (const id of matches.values()) {
    if (id === null) ambiguous++;
    else if (eligible.has(id) && Number.isSafeInteger(id)) matchedIds.push(id);
  }
  return {
    matchedIds: matchedIds.sort((a, b) => a - b),
    duplicateFingerprints: fingerprints.length - requested.size,
    missing: requested.size - matches.size,
    ambiguous,
    excluded: matches.size - ambiguous - matchedIds.length,
    otherManifestCandidates: eligible.size - matchedIds.length,
  };
}
