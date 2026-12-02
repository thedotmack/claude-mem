import { describe, expect, it } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { buildAgentView, readAgentRecords } from '../../../src/services/work-view/agent-view.mjs';
import { reduceWorkState } from '../../../src/services/work-view/data-source.mjs';

const NOW = Date.parse('2026-11-05T12:00:00Z');
const ref = (n: number) => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, label: `image-${n}`, inspection: 'uninspected' });
const manifest = (...ids: number[]) => JSON.stringify({ cmem_media_v1: { version: 1, attachments: ids.map(ref) } });

/**
 * A real migrated database: one conversation with one ask and four observations from that turn. Databases from older
 * releases also carry observations.content_session_id; SessionStore's own schema never adds it (`fresh: true` keeps it out).
 */
function databaseWithImages({ fresh = false } = {}) {
  const database = new Database(':memory:');
  new SessionStore(database);
  const hasContentSession = database.prepare('PRAGMA table_info(observations)').all().some((column: any) => column.name === 'content_session_id');
  if (!fresh && !hasContentSession) database.exec('ALTER TABLE observations ADD COLUMN content_session_id TEXT');
  database.prepare(`INSERT INTO sdk_sessions (id, content_session_id, memory_session_id, project, platform_source, user_prompt, started_at, started_at_epoch, status)
    VALUES (1, 'content-1', 'memory-1', 'repo', 'claude', 'Build the image gallery', '2026-11-05T11:00:00Z', ?, 'active')`).run(NOW - 3_600_000);
  database.prepare(`INSERT INTO user_prompts (id, session_db_id, content_session_id, prompt_number, prompt_text, created_at, created_at_epoch)
    VALUES (10, 1, 'content-1', 1, 'Build the image gallery', '2026-11-05T11:00:00Z', ?)`).run(NOW - 3_600_000);
  const observation = database.prepare(fresh
    ? `INSERT INTO observations (id, memory_session_id, project, prompt_number, type, title, metadata, created_at, created_at_epoch)
    VALUES (?, 'memory-1', 'repo', 1, 'discovery', ?, ?, '2026-11-05T11:30:00Z', ?)`
    : `INSERT INTO observations (id, memory_session_id, content_session_id, project, prompt_number, type, title, metadata, created_at, created_at_epoch)
    VALUES (?, 'memory-1', 'content-1', 'repo', 1, 'discovery', ?, ?, '2026-11-05T11:30:00Z', ?)`);
  observation.run(1, 'Read the first screenshot', manifest(1, 2), NOW - 40 * 60_000);
  observation.run(2, 'Planned the layout', null, NOW - 30 * 60_000);
  // An invalid namespace fails closed: the row renders image-free.
  observation.run(3, 'Recorded a broken manifest', JSON.stringify({ cmem_media_v1: { version: 2, attachments: [] } }), NOW - 20 * 60_000);
  observation.run(4, 'Read two more screenshots', manifest(2, 3, 4, 5), NOW - 10 * 60_000);
  return database;
}

describe('observation images ride the work view snapshot', () => {
  it('attaches validated refs to observation activity and summarizes them on the request, with no raw metadata', () => {
    const database = databaseWithImages();
    const state = reduceWorkState([], { currentProject: 'repo', currentProjectScope: ['repo'] });
    const view = buildAgentView(state, readAgentRecords(database, { workState: state, now: NOW }), { now: NOW });
    const [request] = view.humanRequests;
    expect(view.humanRequests).toHaveLength(1);
    const media = Object.fromEntries(request.activity.map((entry: any) => [entry.id, entry.media]));
    expect(media['observation:1']).toEqual({ version: 1, attachments: [ref(1), ref(2)] });
    expect(media['observation:4']).toEqual({ version: 1, attachments: [ref(2), ref(3), ref(4), ref(5)] });
    expect(request.activity.filter((entry: any) => Object.hasOwn(entry, 'media')).map((entry: any) => entry.id).sort()).toEqual(['observation:1', 'observation:4']);
    // Five distinct images (image-2 is linked twice); the preview is the newest four.
    expect(request.media).toEqual({ count: 5, preview: [ref(2), ref(3), ref(4), ref(5)] });
    // Ids and labels only: neither the column nor its namespace leaves the projection.
    const wire = JSON.stringify(view);
    expect(wire).not.toContain('"metadata"');
    expect(wire).not.toContain('cmem_media_v1');
  });

  it('a freshly migrated database (no observations.content_session_id) still shows its observations and images', () => {
    const database = databaseWithImages({ fresh: true });
    expect(database.prepare('PRAGMA table_info(observations)').all().some((column: any) => column.name === 'content_session_id')).toBe(false);
    const state = reduceWorkState([], { currentProject: 'repo', currentProjectScope: ['repo'] });
    const [request] = buildAgentView(state, readAgentRecords(database, { workState: state, now: NOW }), { now: NOW }).humanRequests;
    expect(request.activity.filter((entry: any) => entry.kind === 'observation')).toHaveLength(4);
    expect(request.media).toEqual({ count: 5, preview: [ref(2), ref(3), ref(4), ref(5)] });
  });

  it('a database without the metadata column keeps its observations and shows no images', () => {
    const database = databaseWithImages();
    // Recreate the old layout without an index that depends on the absent column.
    database.exec('DROP INDEX IF EXISTS idx_observations_source_fingerprint');
    database.exec('ALTER TABLE observations DROP COLUMN metadata');
    const state = reduceWorkState([], { currentProject: 'repo', currentProjectScope: ['repo'] });
    const [request] = buildAgentView(state, readAgentRecords(database, { workState: state, now: NOW }), { now: NOW }).humanRequests;
    expect(request.activity.filter((entry: any) => entry.kind === 'observation')).toHaveLength(4);
    expect(request.activity.some((entry: any) => Object.hasOwn(entry, 'media'))).toBe(false);
    expect(Object.hasOwn(request, 'media')).toBe(false);
  });
});

describe('a request\'s records name the conversation they were recorded in (design pass Phase 9)', () => {
  it('each observation row carries its session\'s conversation key, as the request\'s conversations are keyed', () => {
    const database = databaseWithImages();
    const state = reduceWorkState([], { currentProject: 'repo', currentProjectScope: ['repo'] });
    const [request] = buildAgentView(state, readAgentRecords(database, { workState: state, now: NOW }), { now: NOW }).humanRequests;
    const key = JSON.stringify(['conversation', 'claude', 'content-1']);
    expect(request.conversationKeys).toContain(key);
    // My Work's Conversation door leads with the session the newest record names (pages/request.tsx).
    expect([...new Set(request.activity.map((entry: any) => entry.conversationKey))]).toEqual([key]);
  });

  // A work-state update (no database: the recorded list entries and captured calls as readAgentRecords hands them over,
  // as agent-view-attribution.test.mjs builds them).
  const session = { id: 3, project: 'repo', platform_source: 'codex', memory_session_id: 'memory-three', content_session_id: 'session-three', status: 'active', started_at_epoch: NOW - 600_000 };
  const started = { task: 'Build the gallery', status: 'doing', progress: 'Started the gallery.' };
  const entry = (id: number, fields: object, at: number) => ({ id, project: 'repo', list_name: 'gallery', fields: JSON.stringify(fields), created_at_epoch: at });
  const call = (id: number, fields: object, at: number) => ({ id, project: 'repo', platform_source: 'codex', agent_id: null, agent_type: 'main',
    session_db_id: session.id, memory_session_id: session.memory_session_id, content_session_id: session.content_session_id,
    prompt_number: 1, tool_input: JSON.stringify({ list: 'gallery', fields }), created_at_epoch: at });
  const workStateRows = (entries: object[], calls: object[]) => {
    const view = buildAgentView(reduceWorkState(entries, { currentProject: 'repo', currentProjectScope: ['repo'] }), { sessions: [session], calls }, { now: NOW });
    return { view, rows: view.agents.flatMap((agent: any) => agent.activity).filter((row: any) => row.kind === 'work-state') };
  };

  it('a work-state update names the conversation whose captured call wrote it', () => {
    const { rows } = workStateRows([entry(1, started, NOW - 120_000)], [call(10, started, NOW - 120_000)]);
    expect(rows.map((row: any) => [row.id, row.conversationKey])).toEqual([['work-state:1', JSON.stringify(['conversation', 'codex', 'session-three'])]]);
  });

  it('a newer update no call wrote names no conversation, though the work stays credited to the older write\'s session', () => {
    const later = { task: 'Build the gallery', progress: 'A saved update arrived from somewhere else.' };
    const { view, rows } = workStateRows([entry(1, started, NOW - 120_000), entry(2, later, NOW - 1_000)], [call(10, started, NOW - 120_000)]);
    // The row is the newest write's; the session that made the older one may not have made it.
    expect(rows.map((row: any) => [row.id, row.conversationKey])).toEqual([['work-state:2', null]]);
    const work = view.agents.flatMap((agent: any) => agent.work).find((item: any) => item.title === 'Build the gallery');
    expect(work.attribution.meaning).toBe('latest-linked-update-author');
  });
});
