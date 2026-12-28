// SPDX-License-Identifier: Apache-2.0
/**
 * What layer 3 reads and keys in the top-of-mind timeline
 * (docs/architecture/top-of-mind.md, "Layer 3"): the miss a turn wrote, the
 * job's group key, the learned node's key, and the run records written so far.
 * Reads only; layer3.ts writes. Kept apart from top-of-mind.ts, which the
 * prompt hook bundles, because the job key reuses the archive's word list.
 */
import { createHash } from 'node:crypto';
import type { Database } from 'bun:sqlite';
import { FILLER } from '../sqlite/transcript-archive.js';
import {
  TOP_OF_MIND_MISS_JOB_MAX_CHARS, TOP_OF_MIND_OBSERVATION_TYPE, TOP_OF_MIND_PROJECT, readTopOfMindRecord, topOfMindRecordSql,
  type TopOfMindLayer3Record, type TopOfMindMiss,
} from './top-of-mind.js';

/** The learned node's key stays well under the 120-character node limit. */
const LEARNED_SLUG_MAX_CHARS = 40;
/** A run record lists at most this many misses. */
const MAX_LISTED_MISSES = 50;

/** The job's words: lower-case, filler dropped, each once, sorted. "Publish the blog post" and "publish a blog post" match. */
export function topOfMindJobWords(job: string): string[] {
  const words = job.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter(word => word.length > 1 && !FILLER.has(word)))].sort();
}

/**
 * The job's group key: the first 16 hex characters of sha256 of its sorted
 * words (or of the whole job in lower case when every word is filler). The
 * same on every device. It only stops one job being re-observed twice; it
 * never decides that a job is covered.
 */
export function topOfMindJobKey(job: string): string {
  const words = topOfMindJobWords(job);
  const basis = words.length > 0 ? words.join(' ') : job.toLowerCase().replace(/\s+/g, ' ').trim();
  return createHash('sha256').update(basis).digest('hex').slice(0, 16);
}

/**
 * The learned how node's key for a job: `learned-` plus its plain words and
 * six characters of the group key, so two devices that learn the same job
 * write the same node. A word with other letters than a-z and 0-9 is left out
 * of the slug; the hash still tells jobs apart.
 */
export function learnedNodeKey(job: string): string {
  const key = topOfMindJobKey(job);
  let slug = '';
  for (const word of topOfMindJobWords(job).filter(word => /^[a-z0-9]+$/.test(word))) {
    const next = slug ? `${slug}-${word}` : word;
    if (next.length > LEARNED_SLUG_MAX_CHARS) break;
    slug = next;
  }
  return slug ? `learned-${slug}-${key.slice(0, 6)}` : `learned-${key.slice(0, 12)}`;
}

const eventIs = (event: string) => `${topOfMindRecordSql('event')} = '${event}'`;

interface Row { id: number; metadata: string | null; created_at_epoch: number }

/**
 * The miss this device wrote for one turn: the prompt hook's ask records the
 * session and prompt number with it. A miss pulled from another device, or one
 * from an agent's own top_of_mind call (no turn), is never returned. The latest
 * when there are several.
 */
export function findTurnMiss(db: Database, contentSessionId: string, promptNumber: number): TopOfMindMiss | null {
  if (!contentSessionId || !Number.isSafeInteger(promptNumber) || promptNumber < 1) return null;
  const row = db.prepare(`
    SELECT id, metadata, created_at_epoch FROM observations
    WHERE project = ? AND type = ? AND origin_device_id IS NULL AND prompt_number = ?
      AND ${eventIs('miss')} AND ${topOfMindRecordSql('content_session_id')} = ?
    ORDER BY id DESC LIMIT 1
  `).get(TOP_OF_MIND_PROJECT, TOP_OF_MIND_OBSERVATION_TYPE, promptNumber, contentSessionId) as Row | null;
  const record = row ? readTopOfMindRecord(row.metadata) : null;
  const job = typeof record?.job === 'string' ? record.job.trim().slice(0, TOP_OF_MIND_MISS_JOB_MAX_CHARS) : '';
  if (!row || !record || record.event !== 'miss' || !job || typeof record.event_id !== 'string') return null;
  return {
    eventId: record.event_id, observationId: row.id, job,
    atEpoch: typeof record.at_epoch === 'number' ? record.at_epoch : row.created_at_epoch,
    contentSessionId, promptNumber,
    sourceProject: record.source_project ?? null, platformSource: record.platform_source ?? null,
  };
}

/** Every miss event on this device, its own and pulled ones, whose job has this key; newest first, at most 50. */
export function missEventIdsWithKey(db: Database, key: string): string[] {
  const rows = db.prepare(`
    SELECT metadata FROM observations
    WHERE project = ? AND type = ? AND ${eventIs('miss')}
    ORDER BY id DESC
  `).all(TOP_OF_MIND_PROJECT, TOP_OF_MIND_OBSERVATION_TYPE) as Array<{ metadata: string | null }>;
  const ids: string[] = [];
  for (const row of rows) {
    const record = readTopOfMindRecord(row.metadata);
    if (typeof record?.job !== 'string' || typeof record.event_id !== 'string') continue;
    if (topOfMindJobKey(record.job) !== key || ids.includes(record.event_id)) continue;
    ids.push(record.event_id);
    if (ids.length >= MAX_LISTED_MISSES) break;
  }
  return ids;
}

export interface Layer3RunRecord { atEpoch: number; local: boolean; layer3: TopOfMindLayer3Record }

/** Run records for this key written at or after `sinceEpoch`, from this device and pulled ones, newest first. */
export function recentLayer3Runs(db: Database, key: string, sinceEpoch: number): Layer3RunRecord[] {
  const rows = db.prepare(`
    SELECT metadata, created_at_epoch, origin_device_id FROM observations
    WHERE project = ? AND type = ? AND ${eventIs('layer3')} AND ${topOfMindRecordSql('layer3.key')} = ?
      AND created_at_epoch >= ?
    ORDER BY created_at_epoch DESC, id DESC
  `).all(TOP_OF_MIND_PROJECT, TOP_OF_MIND_OBSERVATION_TYPE, key, sinceEpoch) as Array<Row & { origin_device_id: string | null }>;
  const runs: Layer3RunRecord[] = [];
  for (const row of rows) {
    const record = readTopOfMindRecord(row.metadata);
    if (!record?.layer3 || typeof record.layer3 !== 'object') continue;
    runs.push({ atEpoch: typeof record.at_epoch === 'number' ? record.at_epoch : row.created_at_epoch, local: row.origin_device_id === null, layer3: record.layer3 });
  }
  return runs;
}

/** Whether a run record of this device already lists this miss: a repeated Stop of one turn is never handed to the observer twice. */
export function layer3RunListsMiss(db: Database, missEventId: string): boolean {
  return !!db.prepare(`
    SELECT 1 FROM observations
    WHERE project = ? AND type = ? AND origin_device_id IS NULL AND ${eventIs('layer3')}
      AND EXISTS (SELECT 1 FROM json_each(${topOfMindRecordSql('layer3.miss_event_ids')}) WHERE value = ?)
    LIMIT 1
  `).get(TOP_OF_MIND_PROJECT, TOP_OF_MIND_OBSERVATION_TYPE, missEventId);
}

/**
 * This device's `reobserved` records written at or after `sinceEpoch` that no
 * later record of this device closed (learned, nothing_found or failed for the
 * same tool use): hand-overs whose observer answer is still to be read. Oldest
 * first.
 */
export function openReobservations(db: Database, sinceEpoch: number): Layer3RunRecord[] {
  const rows = db.prepare(`
    SELECT o.metadata, o.created_at_epoch FROM observations o
    WHERE o.project = ? AND o.type = ? AND o.origin_device_id IS NULL AND ${topOfMindRecordSql('event', 'o.metadata')} = 'layer3'
      AND ${topOfMindRecordSql('layer3.outcome', 'o.metadata')} = 'reobserved' AND o.created_at_epoch >= ?
      AND NOT EXISTS (
        SELECT 1 FROM observations c
        WHERE c.project = o.project AND c.type = o.type AND c.origin_device_id IS NULL
          AND ${topOfMindRecordSql('event', 'c.metadata')} = 'layer3'
          AND ${topOfMindRecordSql('layer3.outcome', 'c.metadata')} != 'reobserved'
          AND ${topOfMindRecordSql('layer3.tool_use_id', 'c.metadata')} = ${topOfMindRecordSql('layer3.tool_use_id', 'o.metadata')}
      )
    ORDER BY o.created_at_epoch, o.id
  `).all(TOP_OF_MIND_PROJECT, TOP_OF_MIND_OBSERVATION_TYPE, sinceEpoch) as Row[];
  const runs: Layer3RunRecord[] = [];
  for (const row of rows) {
    const record = readTopOfMindRecord(row.metadata);
    if (!record?.layer3 || typeof record.layer3.tool_use_id !== 'string' || !record.layer3.tool_use_id) continue;
    runs.push({ atEpoch: typeof record.at_epoch === 'number' ? record.at_epoch : row.created_at_epoch, local: true, layer3: record.layer3 });
  }
  return runs;
}
