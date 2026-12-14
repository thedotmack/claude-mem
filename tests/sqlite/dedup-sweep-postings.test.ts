import { describe, expect, it } from 'bun:test';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { backfillProjectDedup, recordTier1Candidates, sweepProjectCandidates } from '../../src/services/sqlite/dedup-store.js';
import { classifyPair } from '../../src/services/dedup/nearDuplicate.js';
import { buildIdfFn, idf } from '../../src/services/dedup/idf.js';
import { tokenizeWs } from '../../src/services/dedup/normalize.js';

const cfg = { cosineThreshold: 0.1, idfVetoDf: 10, minSharedTokens: 2, maxScan: 2000, maxBackfillRows: 50000 };

describe('full dedup sweep across overlapping postings', () => {
  it('retains every unique reorder pair, its score and review status across interleaved projects', () => {
    const store = new SessionStore(':memory:');
    try {
      for (const project of ['project', 'other']) {
        const session = store.createSDKSession(`content-${project}`, project, 'prompt');
        store.updateMemorySessionId(session, `memory-${project}`);
      }
      const insert = store.db.prepare(`INSERT INTO observations
        (memory_session_id, project, type, title, created_at, created_at_epoch)
        VALUES (?, ?, 'discovery', ?, '2026-01-01T00:00:00.000Z', 1)`);
      const expected: number[][] = [];
      store.db.transaction(() => {
        for (let group = 0; group < 12; group++) {
          const a = `topic-${group}`;
          const b = `component-${group}`;
          const titles = [`${a} ${b} common`, `${b} ${a} common`, `common ${a} ${a} ${b}`,
            ...Array.from({ length: 5 }, (_, member) => `${a} ${b} common revision-${group}-${member}`)];
          const ids = titles.map(title => {
            const id = Number(insert.run('memory-project', 'project', title).lastInsertRowid);
            insert.run('memory-other', 'other', title);
            return id;
          });
          expected.push([ids[1], ids[0]], [ids[2], ids[0]], [ids[2], ids[1]]);
        }
      })();
      backfillProjectDedup(store.db, 'project');
      backfillProjectDedup(store.db, 'other');
      expect(sweepProjectCandidates(store.db, 'project', cfg)).toBe(expected.length);
      const candidates = store.db.prepare(`SELECT observation_id, duplicate_of_id, score, status
        FROM observation_dedup_candidates ORDER BY observation_id, duplicate_of_id`).all() as Array<{
        observation_id: number; duplicate_of_id: number; score: number; status: string;
      }>;
      expect(candidates.map(row => [row.observation_id, row.duplicate_of_id])).toEqual(expected);
      for (const candidate of candidates) {
        expect(candidate.score).toBeCloseTo(1, 12);
        expect(candidate.status).toBe('pending');
      }
      store.db.exec("UPDATE observation_dedup_candidates SET status = 'dismissed'");
      expect(sweepProjectCandidates(store.db, 'project', cfg)).toBe(0);
      expect(store.db.prepare("SELECT COUNT(*) count FROM observation_dedup_candidates WHERE status = 'dismissed'").get())
        .toEqual({ count: expected.length });

      // 'common' appears in every title and is excluded from the posting gate.
      // Repeated copies of a token must not count as additional shared tokens.
      expect(sweepProjectCandidates(store.db, 'other', { ...cfg, minSharedTokens: 3 })).toBe(0);
      expect(store.db.prepare("SELECT COUNT(*) count FROM observation_dedup_candidates WHERE project = 'other'").get())
        .toEqual({ count: 0 });
    } finally {
      store.close();
    }
  });

  it('matches classifyPair across exact, code-identifier, unicode, veto, and cosine-zero boundaries', () => {
    const store = new SessionStore(':memory:');
    try {
      const session = store.createSDKSession('content-parity', 'parity', 'prompt');
      store.updateMemorySessionId(session, 'memory-parity');
      const insert = store.db.prepare(`INSERT INTO observations
        (memory_session_id, project, type, title, created_at, created_at_epoch)
        VALUES ('memory-parity', 'parity', 'discovery', ?, '2026-01-01T00:00:00.000Z', ?)`);
      const titles = [
        'Fix C++ parser crash',
        'Fix C# parser crash',
        'Fix C++ parser crash!',
        'café auth token refresh',
        'cafe\u0301 auth token refresh',
        'token auth refresh cache',
        'auth token cache refresh',
        'auth token unique-veto-1',
        'auth token unique-veto-2',
        '!!! ??? ---',
        '*** /// ===',
      ];
      const ids = titles.map((title, idx) => Number(insert.run(title, 1_700_000_000_000 + idx).lastInsertRowid));
      backfillProjectDedup(store.db, 'parity');

      const dfRows = store.db.prepare('SELECT token, df FROM token_df WHERE project = ?').all('parity') as { token: string; df: number }[];
      const dfMap = new Map(dfRows.map(r => [r.token, r.df]));
      const idfFn = buildIdfFn(t => dfMap.get(t) ?? 0, titles.length);
      const parityCfg = { cosineThreshold: 0.5, idfVetoDf: 1, minSharedTokens: 2, maxScan: 2000, maxBackfillRows: 50000 };
      const thresholds = {
        cosineThreshold: parityCfg.cosineThreshold,
        vetoThetaIdf: idf(parityCfg.idfVetoDf + 1, titles.length),
        minSharedTokens: parityCfg.minSharedTokens,
      };

      const expectedSweep: Array<{ obsId: number; dupId: number; score: number }> = [];
      for (let i = 0; i < titles.length; i++) {
        const setI = new Set(tokenizeWs(titles[i]));
        for (let j = i + 1; j < titles.length; j++) {
          const setJ = new Set(tokenizeWs(titles[j]));
          let sh = 0;
          for (const t of setI) if (setJ.has(t)) sh++;
          if (sh < parityCfg.minSharedTokens) continue;
          const verdict = classifyPair(titles[i], titles[j], idfFn, thresholds);
          if (verdict.tier === 'candidate') {
            expectedSweep.push({ obsId: ids[j], dupId: ids[i], score: verdict.score });
          }
        }
      }
      expectedSweep.sort((a, b) => a.obsId - b.obsId || a.dupId - b.dupId);

      sweepProjectCandidates(store.db, 'parity', parityCfg);
      const actualSweep = store.db.prepare(`SELECT observation_id AS obsId, duplicate_of_id AS dupId, score
        FROM observation_dedup_candidates ORDER BY observation_id, duplicate_of_id`).all() as Array<{ obsId: number; dupId: number; score: number }>;
      expect(actualSweep).toEqual(expectedSweep);

      // Verify recordTier1Candidates parity on a fresh probe title against all stored rows.
      store.db.exec('DELETE FROM observation_dedup_candidates');
      const probeTitle = 'cache refresh auth token';
      const probeId = Number(insert.run(probeTitle, 1_700_000_000_999).lastInsertRowid);
      const expectedLive = titles
        .map((t, idx) => ({ dupId: ids[idx], verdict: classifyPair(probeTitle, t, idfFn, thresholds) }))
        .filter(x => x.verdict.tier === 'candidate')
        .map(x => ({ obsId: probeId, dupId: x.dupId, score: x.verdict.score }))
        .sort((a, b) => a.dupId - b.dupId);

      recordTier1Candidates(store.db, 'parity', probeId, probeTitle, parityCfg);
      const actualLive = store.db.prepare(`SELECT observation_id AS obsId, duplicate_of_id AS dupId, score
        FROM observation_dedup_candidates ORDER BY duplicate_of_id`).all() as Array<{ obsId: number; dupId: number; score: number }>;
      expect(actualLive).toEqual(expectedLive);

      // Exercise the zero-norm branch directly: when doc_count = 0, idf(df, 0) === 0
      // so every prepared title has normSq === 0 and cosine must resolve to 0 (not NaN).
      const zeroSession = store.createSDKSession('content-zero', 'zero-norm', 'prompt');
      store.updateMemorySessionId(zeroSession, 'memory-zero');
      const insertZero = store.db.prepare(`INSERT INTO observations
        (memory_session_id, project, type, title, created_at, created_at_epoch)
        VALUES ('memory-zero', 'zero-norm', 'discovery', ?, '2026-01-01T00:00:00.000Z', ?)`);
      const zeroTitles = ['alpha beta gamma', 'beta alpha gamma'];
      const zeroIds = zeroTitles.map((title, idx) => Number(insertZero.run(title, 1_700_000_001_000 + idx).lastInsertRowid));
      const zeroCfg = { cosineThreshold: 0, idfVetoDf: 1, minSharedTokens: 2, maxScan: 2000, maxBackfillRows: 50000 };
      const zeroIdfFn = buildIdfFn(() => 0, 0);
      const zeroThresholds = {
        cosineThreshold: zeroCfg.cosineThreshold,
        vetoThetaIdf: idf(zeroCfg.idfVetoDf + 1, 0),
        minSharedTokens: zeroCfg.minSharedTokens,
      };
      const expectedZero = classifyPair(zeroTitles[0], zeroTitles[1], zeroIdfFn, zeroThresholds);
      expect(expectedZero).toEqual({ tier: 'candidate', method: 'idf_cosine', score: 0 });

      expect(sweepProjectCandidates(store.db, 'zero-norm', zeroCfg)).toBe(1);
      const actualZeroSweep = store.db.prepare(`SELECT observation_id AS obsId, duplicate_of_id AS dupId, score
        FROM observation_dedup_candidates WHERE project = 'zero-norm'`).all();
      expect(actualZeroSweep).toEqual([{ obsId: zeroIds[1], dupId: zeroIds[0], score: 0 }]);

      store.db.exec("DELETE FROM observation_dedup_candidates WHERE project = 'zero-norm'");
      const probeZeroTitle = 'gamma alpha beta';
      const probeZeroId = Number(insertZero.run(probeZeroTitle, 1_700_000_001_999).lastInsertRowid);
      expect(recordTier1Candidates(store.db, 'zero-norm', probeZeroId, probeZeroTitle, zeroCfg)).toBe(2);
      const actualZeroLive = store.db.prepare(`SELECT observation_id AS obsId, duplicate_of_id AS dupId, score
        FROM observation_dedup_candidates WHERE project = 'zero-norm' ORDER BY duplicate_of_id`).all();
      expect(actualZeroLive).toEqual([
        { obsId: probeZeroId, dupId: zeroIds[0], score: 0 },
        { obsId: probeZeroId, dupId: zeroIds[1], score: 0 },
      ]);
    } finally {
      store.close();
    }
  });
});

