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
import { FILLER, hasTranscriptArchive } from '../sqlite/transcript-archive.js';
import { asMs } from '../telemetry/common.js';
import {
  TOP_OF_MIND_MISS_JOB_MAX_CHARS, TOP_OF_MIND_OBSERVATION_TYPE, TOP_OF_MIND_PROJECT, readTopOfMindRecord, topOfMindRecordSql,
  type TopOfMindLayer3Record, type TopOfMindMiss,
} from './top-of-mind.js';

/** The learned node's key stays well under the 120-character node limit. */
const LEARNED_SLUG_MAX_CHARS = 40;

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
 * The misses this device wrote for one turn, oldest first: the prompt hook's
 * ask, an agent's own top_of_mind call and an agent's empty memory search all
 * record the turn's session and prompt number with the miss. A miss pulled
 * from another device, or one written with no turn, is never returned.
 */
export function findTurnMisses(db: Database, contentSessionId: string, promptNumber: number): TopOfMindMiss[] {
  if (!contentSessionId || !Number.isSafeInteger(promptNumber) || promptNumber < 1) return [];
  const rows = db.prepare(`
    SELECT id, metadata, created_at_epoch FROM observations
    WHERE project = ? AND type = ? AND origin_device_id IS NULL AND prompt_number = ?
      AND ${eventIs('miss')} AND ${topOfMindRecordSql('content_session_id')} = ?
    ORDER BY id
  `).all(TOP_OF_MIND_PROJECT, TOP_OF_MIND_OBSERVATION_TYPE, promptNumber, contentSessionId) as Row[];
  const misses: TopOfMindMiss[] = [];
  for (const row of rows) {
    const record = readTopOfMindRecord(row.metadata);
    const job = typeof record?.job === 'string' ? record.job.trim().slice(0, TOP_OF_MIND_MISS_JOB_MAX_CHARS) : '';
    if (!record || record.event !== 'miss' || !job || typeof record.event_id !== 'string') continue;
    misses.push({
      eventId: record.event_id, observationId: row.id, job,
      atEpoch: typeof record.at_epoch === 'number' ? record.at_epoch : row.created_at_epoch,
      contentSessionId, promptNumber,
      sourceProject: record.source_project ?? null, platformSource: record.platform_source ?? null,
    });
  }
  return misses;
}

/** The latest miss this device wrote for one turn (findTurnMisses), or null. */
export function findTurnMiss(db: Database, contentSessionId: string, promptNumber: number): TopOfMindMiss | null {
  return findTurnMisses(db, contentSessionId, promptNumber).at(-1) ?? null;
}

/** The turn in progress in a project, as far as this device's records tell it. */
export interface TopOfMindCurrentTurn {
  sessionDbId: number;
  contentSessionId: string;
  platformSource: string | null;
}

/**
 * The session in this project whose latest turn began last, among active
 * sessions: the turn an agent's own top_of_mind call or memory search runs in.
 * A turn begins with its recorded user prompt, or with its anchor when the
 * whole prompt was private (private_prompt_turns), so a private turn in
 * progress is found as itself and never hands its agent's words to another
 * session's turn. Its prompt number comes from the session store (private turns
 * included). Null when no active session in the project has begun a turn (an
 * MCP client with no Claude-Mem hooks, or no project).
 */
export function findCurrentTurnSession(db: Database, project: string | undefined): TopOfMindCurrentTurn | null {
  const name = project?.trim();
  if (!name) return null;
  const row = db.prepare(`
    SELECT id, content_session_id, platform_source, MAX(
      COALESCE((SELECT MAX(${asMs('u.created_at_epoch')}) FROM user_prompts u WHERE u.session_db_id = s.id), 0),
      COALESCE((SELECT MAX(${asMs('p.created_at_epoch')}) FROM private_prompt_turns p WHERE p.session_db_id = s.id), 0)
    ) AS began_at
    FROM sdk_sessions s
    WHERE s.project = ? AND s.status = 'active'
    ORDER BY began_at DESC, s.id DESC LIMIT 1
  `).get(name) as { id: number; content_session_id: string; platform_source: string | null; began_at: number } | null;
  return row && row.began_at > 0 && row.content_session_id
    ? { sessionDbId: row.id, contentSessionId: row.content_session_id, platformSource: row.platform_source }
    : null;
}

/**
 * Whether the turn's Stop already archived its reply: only the Stop writes the
 * archive's 'turn' and 'reply' slots (archive-capture.ts archiveReply), right
 * before it hands the turn to layer 3.
 */
export function turnStopArchived(db: Database, sessionDbId: number, promptNumber: number): boolean {
  if (!hasTranscriptArchive(db)) return false;
  return !!db.prepare(`SELECT 1 FROM transcript_events WHERE session_db_id = ? AND prompt_number = ? AND slot IN ('turn', 'reply') LIMIT 1`)
    .get(sessionDbId, promptNumber);
}

export interface Layer3RunRecord { atEpoch: number; local: boolean; layer3: TopOfMindLayer3Record }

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
