import { describe, expect, it } from 'bun:test';
import { retrieveWithDrex, SESSIONS_KEPT, universeCapsHit, UNIVERSE_OBSERVATIONS, UNIVERSE_SESSIONS } from '../../src/services/worker/drex-memory-retrieval.js';
import { MAX_DECISION_BODY_BYTES, type DecisionClient } from '../../src/services/work-view/request-judge.mjs';
import type { ObservationSearchResult, SessionSummarySearchResult } from '../../src/services/sqlite/types.js';

let nextId = 1;
const observation = (session: string, title: string, narrative = ''): ObservationSearchResult => ({
  id: nextId++, memory_session_id: session, project: 'p', text: null, type: 'discovery', title, subtitle: null,
  facts: null, narrative, concepts: null, files_read: null, files_modified: null, prompt_number: 1,
  discovery_tokens: 0, created_at: '2026-12-01T00:00:00.000Z', created_at_epoch: Date.UTC(2026, 11, 1),
});
const summary = (session: string, learned: string): SessionSummarySearchResult => ({
  id: nextId++, memory_session_id: session, project: 'p', request: 'work on the app', investigated: null, learned,
  completed: null, next_steps: null, files_read: null, files_edited: null, notes: null, prompt_number: 1,
  discovery_tokens: 0, created_at: '2026-12-01T00:00:00.000Z', created_at_epoch: Date.UTC(2026, 11, 1),
});

/** A Drex stand-in: yes is likely when the question's text names one of `likely`, in the order given. */
function fakeDrex(likely: string[]) {
  const calls: { state: unknown; questions: Record<string, { type: string; instructions: string }>; signal?: AbortSignal }[] = [];
  const client = {
    name: 'drex', label: 'Drex', url: 'https://console.nace.ai/v1/systemone', model: 'drex-latest',
    async decide(state: unknown, questions: Record<string, { type: string; instructions: string }>, options: { signal?: AbortSignal } = {}) {
      calls.push({ state, questions, signal: options.signal });
      const answers = Object.fromEntries(Object.entries(questions).map(([id, q]) => {
        const rank = likely.findIndex(word => q.instructions.includes(word));
        return [id, { noul: rank === -1 ? 0.01 : 0.99 - rank * 0.01 }];
      }));
      return { answers };
    },
  } as unknown as DecisionClient;
  return { client, calls };
}

describe('Drex memory retrieval', () => {
  it('reads every session summary, then the kept sessions\' observations, and finds what search missed', async () => {
    const sessions = Array.from({ length: 8 }, (_, n) => `s${n}`);
    const universe = sessions.flatMap(s => [observation(s, `${s} routine edit`), observation(s, `${s} test run`)]);
    // Search ranked two unrelated rows; the answer sits in a session whose summary mentions the migration.
    const answer = observation('s6', 'Postgres migration needs the lock timeout raised');
    const candidates = [universe[0], universe[2]];
    const summaries = sessions.map(s => summary(s, s === 's6' ? 'the Postgres migration failed on a lock' : 'nothing notable'));
    const { client, calls } = fakeDrex(['Postgres migration needs', 'Postgres migration failed']);

    const result = await retrieveWithDrex({ prompt: 'Why did the migration time out?', candidates, universe: [...universe, answer], summaries, client });

    expect(calls).toHaveLength(2);
    expect(calls[0].state).toEqual({ query: 'Why did the migration time out?' });
    const sessionQuestions = Object.values(calls[0].questions);
    expect(sessionQuestions).toHaveLength(8);
    expect(sessionQuestions.every(q => q.type === 'noul' && q.instructions.startsWith('Session summary: Request: work on the app')
      && q.instructions.endsWith('\nCould this session contain information that helps answer the query?'))).toBe(true);
    // The second step scores search's candidates and every observation of the 5 kept sessions, once each.
    const memoryQuestions = Object.values(calls[1].questions).map(q => q.instructions);
    expect(memoryQuestions.every(text => text.startsWith('Memory: ') && text.endsWith('\nDoes this memory help answer the query?'))).toBe(true);
    expect(memoryQuestions.some(text => text.includes('Postgres migration needs'))).toBe(true);
    expect(result.observationsScored).toBe(memoryQuestions.length);
    expect(result.sessionsScored).toBe(8);
    expect(result.observations[0]).toBe(answer);
  });

  it('keeps search\'s candidates in the second step even when their sessions are not kept', async () => {
    const sessions = Array.from({ length: SESSIONS_KEPT + 3 }, (_, n) => `s${n}`);
    const universe = sessions.map(s => observation(s, `${s} work`));
    const searchHit = universe[universe.length - 1];
    const summaries = sessions.map(s => summary(s, s === 's0' ? 'KEEP' : 'other'));
    const { client, calls } = fakeDrex(['KEEP', `${searchHit.title}`]);

    const result = await retrieveWithDrex({ prompt: 'q', candidates: [searchHit], universe, summaries, client });

    expect(Object.values(calls[1].questions).some(q => q.instructions.includes(searchHit.title!))).toBe(true);
    expect(result.observations).toContain(searchHit);
  });

  it('skips the session step when there are no more sessions than it keeps', async () => {
    const universe = Array.from({ length: SESSIONS_KEPT }, (_, n) => observation(`s${n}`, `memory ${n}`));
    const { client, calls } = fakeDrex(['memory 3']);

    const result = await retrieveWithDrex({ prompt: 'q', candidates: [], universe, summaries: [], client });

    expect(calls).toHaveLength(1);
    expect(result.sessionsScored).toBe(0);
    expect(result.observations.map(row => row.title)[0]).toBe('memory 3');
  });

  it('describes a session without a summary by its observations\' titles', async () => {
    const universe = Array.from({ length: SESSIONS_KEPT + 1 }, (_, n) => observation(`s${n}`, `title ${n}`));
    const { client, calls } = fakeDrex([]);

    await retrieveWithDrex({ prompt: 'q', candidates: [], universe, summaries: [], client });

    expect(Object.values(calls[0].questions)[0].instructions).toStartWith('Session summary: Observations: title 0\n');
  });

  it('keeps an emoji whole where a text is cut, in session and memory questions', async () => {
    const cutAt = (characters: number) => `${'a'.repeat(characters - 1)}🚀 more`;
    const universe = [
      observation('titles only', cutAt(120)),
      { ...observation('s0', cutAt(400), cutAt(800)), subtitle: cutAt(400) },
      ...Array.from({ length: SESSIONS_KEPT }, (_, n) => observation(`s${n + 1}`, `title ${n}`)),
    ];
    const { client, calls } = fakeDrex([]);

    await retrieveWithDrex({ prompt: 'q', candidates: universe.slice(0, 2), universe, summaries: [summary('s0', cutAt(400))], client });

    const texts = calls.flatMap(call => Object.values(call.questions).map(q => q.instructions));
    expect(texts.filter(text => text.includes('a…'))).toHaveLength(3);
    expect(texts.filter(text => !text.isWellFormed())).toEqual([]);
  });

  it('splits requests at 512 questions and under the body limit, and maps every answer back to its row', async () => {
    const universe = Array.from({ length: 700 }, (_, n) => observation('one-session', `row ${n}`, 'x'.repeat(700)));
    const { client, calls } = fakeDrex(['row 699']);

    const result = await retrieveWithDrex({ prompt: 'q', candidates: [], universe, summaries: [], client });

    expect(calls.length).toBeGreaterThan(1);
    for (const call of calls) {
      expect(Object.keys(call.questions).length).toBeLessThanOrEqual(512);
      const body = JSON.stringify({ model: 'drex-latest', state: call.state, questions: call.questions });
      expect(Buffer.byteLength(body, 'utf8')).toBeLessThanOrEqual(MAX_DECISION_BODY_BYTES);
    }
    expect(calls.reduce((n, call) => n + Object.keys(call.questions).length, 0)).toBe(700);
    expect(result.observations[0].title).toBe('row 699');
  });

  it('passes the caller\'s signal to every request', async () => {
    const universe = Array.from({ length: SESSIONS_KEPT + 1 }, (_, n) => observation(`s${n}`, `t${n}`));
    const { client, calls } = fakeDrex([]);
    const controller = new AbortController();

    await retrieveWithDrex({ prompt: 'q', candidates: [], universe, summaries: [], client, signal: controller.signal });

    expect(calls).toHaveLength(2);
    expect(calls.every(call => call.signal && !call.signal.aborted)).toBe(true);
    controller.abort();
    expect(calls.every(call => call.signal!.aborted)).toBe(true);
  });

  it('describes a session by its newest summary, whatever order the summaries arrive in', async () => {
    const universe = Array.from({ length: SESSIONS_KEPT + 1 }, (_, n) => observation(`s${n}`, `t${n}`));
    const older = { ...summary('s0', 'OLDER summary'), created_at_epoch: Date.UTC(2026, 10, 1) };
    const newer = { ...summary('s0', 'NEWER summary'), created_at_epoch: Date.UTC(2026, 11, 1) };

    const seconds = { ...newer, created_at_epoch: newer.created_at_epoch / 1000 };
    const tied = { ...older, created_at_epoch: newer.created_at_epoch };

    for (const summaries of [[newer, older], [older, newer], [older, seconds], [seconds, tied]]) {
      const { client, calls } = fakeDrex([]);
      await retrieveWithDrex({ prompt: 'q', candidates: [], universe, summaries, client });
      const s0 = Object.values(calls[0].questions)[0].instructions;
      expect(s0).toContain('NEWER summary');
      expect(s0).not.toContain('OLDER summary');
    }
  });

  it('cancels the batches still running when one batch fails', async () => {
    const universe = Array.from({ length: 700 }, (_, n) => observation('one-session', `row ${n}`, 'x'.repeat(700)));
    const signals: AbortSignal[] = [];
    const client = {
      decide: (_state: unknown, _questions: unknown, { signal }: { signal: AbortSignal }) => {
        signals.push(signal);
        if (signals.length === 1) return Promise.reject(new Error('Drex answered 500'));
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      },
    } as unknown as DecisionClient;

    await expect(retrieveWithDrex({ prompt: 'q', candidates: [], universe, summaries: [], client })).rejects.toThrow('Drex answered 500');
    expect(signals.length).toBeGreaterThan(1);
    expect(signals.every(signal => signal.aborted)).toBe(true);
  });

  it('fails when an answer has no probability, so the caller keeps search\'s order', async () => {
    const client = { decide: async () => ({ answers: {} }) } as unknown as DecisionClient;
    await expect(retrieveWithDrex({ prompt: 'q', candidates: [], universe: [observation('s', 't')], summaries: [], client }))
      .rejects.toThrow('Drex answered without a probability for memory 0.');
  });
});

describe('universeCapsHit', () => {
  it('names each read that reached its cap, so the route can report rows left unread', () => {
    expect(universeCapsHit(UNIVERSE_OBSERVATIONS - 1, UNIVERSE_SESSIONS - 1)).toEqual([]);
    expect(universeCapsHit(UNIVERSE_OBSERVATIONS, 0)).toEqual([`observations (newest ${UNIVERSE_OBSERVATIONS})`]);
    expect(universeCapsHit(0, UNIVERSE_SESSIONS)).toEqual([`session summaries (newest ${UNIVERSE_SESSIONS})`]);
  });
});
