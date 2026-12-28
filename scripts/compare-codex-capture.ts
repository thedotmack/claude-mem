#!/usr/bin/env bun
// SPDX-License-Identifier: Apache-2.0
// Offline check for events missing *before* observer coverage starts. No worker,
// settings, model calls or replay. Supply exactly one local rollout and database.
import { Database } from 'bun:sqlite';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';

export async function compareCodexCapture(
  dbPath: string, rolloutPath: string, session: string,
  since = 0, until = Number.MAX_SAFE_INTEGER,
) {
  if (!session.trim() || !Number.isSafeInteger(since) || !Number.isSafeInteger(until) || since < 0 || since >= until) {
    throw new Error('Invalid session or millisecond range');
  }
  const commands = new Set<string>();
  let matchedSession = false;
  let malformedLines = 0;
  const input = createReadStream(rolloutPath, { encoding: 'utf8' });
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (!line.trim()) continue;
      let row;
      try { row = JSON.parse(line); } catch { malformedLines++; continue; }
      const event = row?.payload;
      if (row?.type === 'session_meta') {
        if (event?.id !== session) throw new Error('Session mismatch');
        matchedSession = true;
      }
      if (row?.type !== 'event_msg' || event?.type !== 'item_completed' || event.thread_id !== session) continue;
      const item = event.item;
      if (item?.type !== 'CommandExecution' || item.status !== 'completed') continue;
      const time = Date.parse(row.timestamp);
      if (!Number.isFinite(time) || typeof item.id !== 'string' || !item.id) {
        malformedLines++;
        continue;
      }
      if (since <= time && time < until) commands.add(item.id);
    }
  } finally {
    input.destroy();
  }
  if (!matchedSession) throw new Error('Missing session header');

  const db = new Database(dbPath, { readonly: true });
  try {
    db.exec('PRAGMA query_only=ON');
    // Use a single snapshot. Ingest and commit may land after the event window.
    // A receipt alone cannot establish that a missing raw row exists.
    const rows = db.query<{ id: string; recorded: number }, [string]>([
      'SELECT t.tool_use_id AS id,',
      ' (t.observation_id IS NOT NULL OR c.tool_use_id IS NOT NULL) AS recorded',
      'FROM tool_uses t LEFT JOIN committed_observation_tool_uses c',
      '  ON c.platform_source=t.platform_source AND c.content_session_id=t.content_session_id',
      '  AND c.tool_use_id=t.tool_use_id',
      "WHERE t.platform_source='codex' AND t.content_session_id=?",
    ].join(' '));
    const completed = commands.size;
    let captured = 0;
    let recorded = 0;
    for (const row of rows.iterate(session)) {
      if (!commands.delete(row.id)) continue;
      captured++;
      if (row.recorded) recorded++;
    }
    return {
      completed, captured, unmatched: completed - captured, recorded,
      withoutReceipt: captured - recorded, malformedLines,
    };
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({ args: Bun.argv.slice(2), options: {
      db: { type: 'string' }, rollout: { type: 'string' }, session: { type: 'string' },
      since: { type: 'string' }, until: { type: 'string' },
    } });
    if (!values.db || !values.rollout || !values.session) throw new Error('Missing input');
    const ms = (value?: string) => value === undefined ? undefined : /^\d+$/.test(value) ? Number(value) : NaN;
    const result = await compareCodexCapture(values.db, values.rollout, values.session, ms(values.since), ms(values.until));
    console.log(JSON.stringify(result));
  } catch {
    // Library errors can include absolute paths, SQLite statements or input data.
    console.error('Check the local files, schema, session and range. Usage: bun scripts/compare-codex-capture.ts --db FILE --rollout FILE --session ID [--since MS] [--until MS]');
    process.exitCode = 1;
  }
}
