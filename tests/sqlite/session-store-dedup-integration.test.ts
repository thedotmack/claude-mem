import { describe, it, expect, beforeEach, afterEach, spyOn } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { SessionSearch } from '../../src/services/sqlite/SessionSearch.js';
import { SettingsDefaultsManager } from '../../src/shared/SettingsDefaultsManager.js';
import { mainAgentRowSql } from '../../src/shared/subagent-predicate.js';

const ENV_KEYS = ['CLAUDE_MEM_DEDUP_ENABLED', 'CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS', 'CLAUDE_MEM_DEDUP_MAX_SCAN'] as const;
const saved: Record<string, string | undefined> = {};

function obs(title: string, narrative = 'n') {
  return { type: 'discovery', title, subtitle: null as string | null, facts: [] as string[], narrative, concepts: [] as string[], files_read: [] as string[], files_modified: [] as string[] };
}

describe('storeObservation dedup integration (#3038)', () => {
  let store: any;
  beforeEach(() => {
    for (const k of ENV_KEYS) saved[k] = process.env[k];
    store = new SessionStore(':memory:');
  });
  afterEach(() => {
    store.close();
    for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  function session(mem: string, project = 'p', platformSource?: string): string {
    const id = store.createSDKSession(`content-${mem}`, project, 'prompt', undefined, platformSource);
    store.updateMemorySessionId(id, mem);
    return mem;
  }
  const rowCount = (project = 'p') => (store.db.prepare('SELECT COUNT(*) c FROM observations WHERE project = ?').get(project) as any).c;
  const candCount = () => (store.db.prepare('SELECT COUNT(*) c FROM observation_dedup_candidates').get() as any).c;

  it('Tier-0 keeps main-agent and subagent rows apart, so main-agent work never hides in a subagent row (#3310)', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    const t = Date.now();
    const sub = store.storeObservation(session('s1'), 'p', { ...obs('Fixed the flaky test'), agent_id: 'agent-1', agent_type: 'Explore' }, 1, 0, t);
    const main = store.storeObservation(session('s2'), 'p', obs('fixed the flaky test.'), 1, 0, t + 1000);
    expect(main.id).not.toBe(sub.id);
    expect(main.mergedIntoExisting).toBe(false);
    // What SessionStart reads with CLAUDE_MEM_CONTEXT_MAIN_AGENT_ONLY=true.
    const mainAgentIds = (store.db.prepare(`SELECT id FROM observations o WHERE ${mainAgentRowSql('o')}`).all() as { id: number }[]).map(r => r.id);
    expect(mainAgentIds).toEqual([main.id]);

    // Same scope still merges: another subagent, and a transcript-watch row (agent id alone = main agent).
    const sub2 = store.storeObservation(session('s3'), 'p', { ...obs('FIXED the flaky test!'), agent_id: 'agent-2', agent_type: 'Plan' }, 1, 0, t + 2000);
    expect(sub2.id).toBe(sub.id);
    const seat = store.storeObservation(session('s4'), 'p', { ...obs('Fixed the flaky test'), agent_id: 'seat-1' }, 1, 0, t + 3000);
    expect(seat.id).toBe(main.id);
  });

  for (const enabled of ['false', 'true']) {
    it(`retains separate approvals with the same title and deduplicates retries (dedup ${enabled})`, () => {
      process.env.CLAUDE_MEM_DEDUP_ENABLED = enabled;
      const mem = session('grants');
      for (const [type, title] of [['decision', 'Approval for staging'], ['approval', 'Staging permission']]) {
        const first = { ...obs(title), type, facts: ['Approver qa-7', '10:01 UTC'] };
        const second = { ...first, facts: ['Approver qa-8', '10:03 UTC'] };
        const result = store.storeObservations(mem, 'p', [first, second, first, second], null);
        const [a, b] = result.observationIds;
        expect(a).not.toBe(b);
        expect(result.observationIds).toEqual([a, b, a, b]);
        expect(result.insertedObservationIds).toEqual([a, b]);
        expect(store.getObservationById(b)?.facts).toBe(JSON.stringify(second.facts));
      }
    });

    it(`keeps identical findings searchable in each checkout of one session (dedup ${enabled})`, () => {
      process.env.CLAUDE_MEM_DEDUP_ENABLED = enabled;
      const mem = session('moving', 'alpha', 'codex');
      const finding = obs('Build version');
      const write = (project: string, child = false) => store.storeObservation(mem, project, {
        ...finding, ...(child && { agent_id: 'child', agent_type: 'Explore' }),
      }).id;
      const alpha = write('alpha');
      const beta = write('beta');
      const gamma = write('gamma');
      const delta = write('delta');
      const child = write('beta', true);
      expect(new Set([alpha, beta, gamma, delta, child]).size).toBe(5);
      expect(write('Alpha')).toBe(alpha);
      expect(write('beta')).toBe(beta);
      const search = new SessionSearch(store.db);
      expect(search.searchObservations('version', { project: 'gamma' }).map(row => row.id)).toEqual([gamma]);

      store.db.prepare('DELETE FROM observations WHERE id IN (?, ?)').run(alpha, beta);
      expect(write('GAMMA')).toBe(gamma);
      expect(write('beta', true)).toBe(child);
      store.db.prepare('UPDATE observations SET project = ? WHERE id = ?').run('renamed', delta);
      expect(write('renamed')).toBe(delta);
      expect(write('delta')).not.toBe(delta);
      expect(rowCount('gamma')).toBe(1);
      expect(rowCount('beta')).toBe(1);
    });

    it(`keeps same-session retries in the agent scope SessionStart can see (dedup ${enabled})`, () => {
      process.env.CLAUDE_MEM_DEDUP_ENABLED = enabled;
      const mem = session('shared');
      const main = { agent_id: 'seat' };
      const child = { agent_id: 'child', agent_type: 'Explore' };
      const visible: number[] = [];
      for (const childFirst of [true, false]) {
        const finding = obs(childFirst ? 'Child first' : 'Parent first');
        const write = (agent: typeof main) => store.storeObservation(mem, 'p', { ...finding, ...agent }).id;
        const first = write(childFirst ? child : main);
        const second = write(childFirst ? main : child);
        expect(second).not.toBe(first);
        expect(write(main)).toBe(childFirst ? second : first);
        expect(write(child)).toBe(childFirst ? first : second);
        visible.push(childFirst ? second : first);
      }
      const rows = store.db.prepare(`SELECT id FROM observations o WHERE ${mainAgentRowSql('o')} ORDER BY id`).all();
      expect(rows.map((r: { id: number }) => r.id)).toEqual(visible);
      expect(rowCount()).toBe(4);
    });
  }

  it('retains the agent scope of a structured variant after its original row is deleted', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'false';
    const mem = session('variants');
    const original = store.storeObservation(mem, 'p', obs('Same title'));
    const main = { ...obs('Same title'), facts: ['A second finding'] };
    const child = { ...main, agent_id: 'a', agent_type: 'Explore' };
    const childId = store.storeObservation(mem, 'p', child).id;
    const mainId = store.storeObservation(mem, 'p', main).id;
    expect(mainId).not.toBe(childId);

    store.db.prepare('DELETE FROM observations WHERE id = ?').run(original.id);
    expect(store.storeObservation(mem, 'p', main).id).toBe(mainId);
    expect(store.storeObservation(mem, 'p', { ...child, agent_id: 'b' }).id).toBe(childId);
    expect(rowCount()).toBe(2);
  });

  it('Tier-0: collapses a normalized-equal title across sessions and bumps occurrence_count', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    const t = Date.now();
    const a = store.storeObservation(session('s1'), 'p', obs('On-Demand Checkpoint.'), 1, 0, t);
    const b = store.storeObservation(session('s2'), 'p', obs('on demand checkpoint'), 1, 0, t + 1000);
    expect(b.id).toBe(a.id);
    expect(rowCount()).toBe(1);
    const occ = (store.db.prepare('SELECT occurrence_count FROM observations WHERE id = ?').get(a.id) as any).occurrence_count;
    expect(occ).toBe(2);
  });

  it('neither a Tier-0 merge NOR a content_hash retry grows token_df/doc_count (maintenance = real inserts only)', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    const t = Date.now();
    store.storeObservation(session('s1'), 'p', obs('On-Demand Checkpoint.'), 1, 0, t);
    const doc0 = (store.db.prepare("SELECT doc_count FROM dedup_meta WHERE project='p'").get() as any).doc_count;
    const df0 = (store.db.prepare("SELECT COUNT(*) c FROM token_df WHERE project='p'").get() as any).c;
    expect(doc0).toBe(1);
    expect(df0).toBeGreaterThan(0);

    store.storeObservation(session('s2'), 'p', obs('on demand checkpoint'), 1, 0, t + 1000); // Tier-0 merge
    store.storeObservation('s1', 'p', obs('On-Demand Checkpoint.'), 1, 0, t);                  // content_hash retry

    const doc1 = (store.db.prepare("SELECT doc_count FROM dedup_meta WHERE project='p'").get() as any).doc_count;
    const df1 = (store.db.prepare("SELECT COUNT(*) c FROM token_df WHERE project='p'").get() as any).c;
    expect(doc1).toBe(doc0); // merge + retry add no documents
    expect(df1).toBe(df0);
    const occ = (store.db.prepare('SELECT occurrence_count FROM observations LIMIT 1').get() as any).occurrence_count;
    expect(occ).toBe(2); // exactly one merge bump (the retry did NOT bump)
  });

  it('Tier-0: keeps a legacy seconds row newer than a millisecond row, so the canonical row stays the oldest', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    const title = 'Warm the cache';
    const oldestMs = Date.UTC(2023, 0, 1);
    const legacyMs = Date.UTC(2025, 0, 1);
    const first = store.storeObservation(session('s1'), 'p', obs(title), 1, 0, oldestMs);
    // A revision that authored its own row, then was stored before the millisecond epoch.
    const legacy = store.storeObservation(session('s2'), 'p', obs(title), 1, 0, legacyMs, undefined, { skipTitleDedup: true });
    store.db.run('UPDATE observations SET created_at_epoch = ? WHERE id = ?', [legacyMs / 1000, legacy.id]);
    // The next duplicate belongs to the oldest row; raw seconds sort below every millisecond row.
    const merged = store.storeObservation(session('s3'), 'p', obs(title), 1, 0, Date.now());
    expect(merged.id).toBe(first.id);
    expect(merged.mergedIntoExisting).toBe(true);
    const counts = store.db
      .query('SELECT id, occurrence_count FROM observations ORDER BY id')
      .all() as { id: number; occurrence_count: number }[];
    expect(counts).toEqual([
      { id: first.id, occurrence_count: 2 },
      { id: legacy.id, occurrence_count: 1 },
    ]);
  });

  it('Tier-1: the candidate window reaches a legacy seconds row that is newer than a full millisecond window', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    process.env.CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS = '2';
    process.env.CLAUDE_MEM_DEDUP_MAX_SCAN = '2';
    const mem = session('s1');
    let t = Date.now() - 60_000;
    store.storeObservation(mem, 'p', obs('alpha bravo'), 1, 0, t++);
    store.storeObservation(mem, 'p', obs('charlie delta'), 1, 0, t++);
    // The newest memory of the project, stored before the millisecond epoch.
    const newest = Date.now();
    const legacy = store.storeObservation(mem, 'p', obs('build the worker service module'), 1, 0, newest, undefined, {
      skipTitleDedup: true,
    });
    store.db.run('UPDATE observations SET created_at_epoch = ? WHERE id = ?', [Math.floor(newest / 1000), legacy.id]);
    const reorder = store.storeObservation(mem, 'p', obs('worker build the service module'), 1, 0, newest + 1000);
    expect(reorder.id).not.toBe(legacy.id); // a reorder is not a Tier-0 exact match
    const cand = store.db.prepare(
      'SELECT method, status FROM observation_dedup_candidates WHERE observation_id = ? AND duplicate_of_id = ?'
    ).get(reorder.id, legacy.id) as any;
    expect(cand?.method).toBe('idf_cosine');
    expect(cand?.status).toBe('pending');
  });

  it('Tier-0: does NOT collapse the same normalized title across DIFFERENT projects', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    const t = Date.now();
    store.storeObservation(session('s1', 'p1'), 'p1', obs('Same Title'), 1, 0, t);
    store.storeObservation(session('s2', 'p2'), 'p2', obs('Same Title'), 1, 0, t + 1000);
    expect(rowCount('p1')).toBe(1);
    expect(rowCount('p2')).toBe(1);
  });

  it('disabled (default): normalized-equal cross-session titles both insert (byte-identical legacy behavior)', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'false';
    const t = Date.now();
    store.storeObservation(session('s1'), 'p', obs('On-Demand Checkpoint.'), 1, 0, t);
    store.storeObservation(session('s2'), 'p', obs('on demand checkpoint'), 1, 0, t + 1000);
    expect(rowCount()).toBe(2);
    expect(candCount()).toBe(0);
  });

  it('Tier-1: persists a review-only candidate for a reorder near-dup once the corpus is warm', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    process.env.CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS = '2';
    const mem = session('s1');
    let t = Date.now();
    store.storeObservation(mem, 'p', obs('alpha bravo charlie delta'), 1, 0, t++);
    store.storeObservation(mem, 'p', obs('echo foxtrot golf hotel'), 1, 0, t++);
    const r1 = store.storeObservation(mem, 'p', obs('build the worker service module'), 1, 0, t++);
    const r2 = store.storeObservation(mem, 'p', obs('worker build the service module'), 1, 0, t++); // pure reorder
    expect(r2.id).not.toBe(r1.id); // reorder is NOT Tier-0 exact
    const cand = store.db.prepare(
      'SELECT method, status FROM observation_dedup_candidates WHERE observation_id = ? AND duplicate_of_id = ?'
    ).get(r2.id, r1.id) as any;
    expect(cand?.method).toBe('idf_cosine');
    expect(cand?.status).toBe('pending');
  });

  it('storeObservations batch: collapses an intra-batch normalized-equal pair to one row', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    const mem = session('s1');
    const res = store.storeObservations(mem, 'p', [obs('Foo Bar!'), obs('foo bar'), obs('Distinct One')], null, 1, 0, Date.now());
    expect(res.observationIds[0]).toBe(res.observationIds[1]); // the pair collapsed to one id
    expect(rowCount()).toBe(2); // {foo bar} + {distinct one}
    const occ = (store.db.prepare('SELECT occurrence_count FROM observations WHERE id = ?').get(res.observationIds[0]) as any).occurrence_count;
    expect(occ).toBe(2);
  });

  it('storeObservations batch: disabled leaves legacy behavior (no collapse, no candidates)', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'false';
    const mem = session('s1');
    store.storeObservations(mem, 'p', [obs('Foo Bar!'), obs('foo bar')], null, 1, 0, Date.now());
    expect(rowCount()).toBe(2);
    expect(candCount()).toBe(0);
  });

  it('cold-start: below MIN_PROJECT_DOCS, Tier-1 is skipped (no candidates) but Tier-0 still merges', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    process.env.CLAUDE_MEM_DEDUP_MIN_PROJECT_DOCS = '10';
    const mem = session('s1');
    let t = Date.now();
    const r1 = store.storeObservation(mem, 'p', obs('build the worker service module'), 1, 0, t++);
    store.storeObservation(mem, 'p', obs('worker build the service module'), 1, 0, t++); // reorder, but cold-start
    expect(candCount()).toBe(0);
    // Tier-0 exact still works even cold:
    const dup = store.storeObservation(mem, 'p', obs('Build The Worker Service Module'), 1, 0, t++);
    expect(dup.id).toBe(r1.id);
  });

  it('Tier-0 is platform-scoped: a Codex observation never merges into a Claude row', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    const t = Date.now();
    const claude = store.storeObservation(session('s1', 'p', 'claude'), 'p', obs('On-Demand Checkpoint.'), 1, 0, t);
    const codex = store.storeObservation(session('s2', 'p', 'codex'), 'p', obs('on demand checkpoint'), 1, 0, t + 1000);
    expect(codex.id).not.toBe(claude.id);
    expect(codex.mergedIntoExisting).toBe(false);
    expect(rowCount()).toBe(2);
    // ...but a second Codex session does merge into the Codex row.
    const codexAgain = store.storeObservation(session('s3', 'p', 'codex'), 'p', obs('On demand checkpoint!'), 1, 0, t + 2000);
    expect(codexAgain.id).toBe(codex.id);
    expect(codexAgain.mergedIntoExisting).toBe(true);
  });

  it('flags each merged item so callers can skip the fanout (Chroma, SSE, alerts) for it', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    const t = Date.now();
    store.storeObservation(session('s1'), 'p', obs('Checkpoint written'), 1, 0, t);
    const res = store.storeObservations(session('s2'), 'p', [obs('New fact'), obs('checkpoint written'), obs('new fact!')], null, 1, 0, t + 1000);
    // item 0 new, item 1 merges into the older row, item 2 merges into item 0 of this batch
    expect(res.mergedIntoExisting).toEqual([false, true, true]);
    expect(res.observationIds[2]).toBe(res.observationIds[0]);
  });

  it('a content_hash retry is not reported as a merge', () => {
    process.env.CLAUDE_MEM_DEDUP_ENABLED = 'true';
    const mem = session('s1');
    const t = Date.now();
    const first = store.storeObservation(mem, 'p', obs('Checkpoint written'), 1, 0, t);
    const retry = store.storeObservation(mem, 'p', obs('Checkpoint written'), 1, 0, t);
    expect(retry.id).toBe(first.id);
    expect(retry.mergedIntoExisting).toBe(false);
  });

  it('honors CLAUDE_MEM_DEDUP_ENABLED from settings.json, not only the environment', () => {
    delete process.env.CLAUDE_MEM_DEDUP_ENABLED;
    expect(store.isDedupEnabled()).toBe(false);
    const load = spyOn(SettingsDefaultsManager, 'loadFromFile').mockImplementation(() => ({
      ...SettingsDefaultsManager.getAllDefaults(),
      CLAUDE_MEM_DEDUP_ENABLED: 'true',
    }));
    try {
      expect(store.isDedupEnabled()).toBe(true);
      const t = Date.now();
      const a = store.storeObservation(session('s1'), 'p', obs('On-Demand Checkpoint.'), 1, 0, t);
      const b = store.storeObservation(session('s2'), 'p', obs('on demand checkpoint'), 1, 0, t + 1000);
      expect(b.id).toBe(a.id);
    } finally {
      load.mockRestore();
    }
  });
});
