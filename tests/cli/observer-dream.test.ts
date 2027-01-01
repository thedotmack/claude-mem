// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, expect, it, mock } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dreamFromArchive, runObserverDream } from '../../src/cli/observer-dream.js';
import { replayJson, replayObserver } from '../../src/services/history-import/observer-replay.js';
import { SessionStore } from '../../src/services/sqlite/SessionStore.js';
import { readArchivedTurn, readArchiveSeries, saveArchivedTurn, saveMetaObservation, searchArchivedEvents } from '../../src/services/sqlite/transcript-archive.js';

let dir: string, dbPath: string, settingsPath: string;
let store: SessionStore;
let sessionDbId: number;
let args: string[];
const scope = () => ({ projects: ['builds'], sessionDbId, promptNumber: 1 });
const settings = (changes = {}) => writeFileSync(settingsPath, JSON.stringify(changes));
const observe = mock(async (_system: string, _request: string, _format?: object) => '[]');
const observer = mock(async () => ({ model: 'local-fixture', observe }));
const run = (...flags: string[]) => dreamFromArchive([...args, ...flags], { dbPath, settingsPath, observer });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'layer3-dream-'));
  dbPath = join(dir, 'db.sqlite');
  settingsPath = join(dir, 'settings.json');
  settings();
  store = new SessionStore(dbPath);
  sessionDbId = store.createSDKSession('build-session', 'builds', 'Stream builds.');
  store.updateMemorySessionId(sessionDbId, 'memory-builds');
  store.saveUserPrompt('build-session', 1, 'Stream builds.', sessionDbId);
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
    { role: 'user', text: 'Stream builds.' },
    { role: 'tool_use', toolName: 'Connect', toolUseId: 'a', text: 'open' },
    { role: 'tool_result', toolName: 'Connect', toolUseId: 'a', text: 'first connection timed out' },
    { role: 'assistant', text: 'Retry worked.' },
  ] });
  args = ['--project', 'builds', '--session-db-id', String(sessionDbId), '--from', '1'];
  observer.mockClear();
  observe.mockClear();
  observe.mockResolvedValue('[]');
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function finding(sourceObservationIds: number[] = []) {
  const { eventId } = readArchivedTurn(store.db, scope()).events[2];
  return { text: 'Retry may hide failure.', evidence: [{ eventId, quote: 'connection timed out' }], sourceObservationIds };
}

it('previews only counts and omissions without loading a model or exposing evidence', async () => {
  const preview = await run('--to', '2');
  expect(preview).toMatchObject({ preview: true, events: 4, incompleteTurns: [2], maxCalls: 1, calls: 0 });
  expect(JSON.stringify(preview)).not.toContain('timed out');
  expect(observer).not.toHaveBeenCalled();
});

it('can re-observe a turn without any notes and answer a new question without saving it', async () => {
  const result = finding();
  observe.mockResolvedValue(JSON.stringify([result, result]));
  const report = await run('--question', 'Did any connection fail?', '--apply');
  expect(report).toMatchObject({ calls: 1, findings: [{ ...result, sourceEventIds: [result.evidence[0].eventId] }] });
  expect(JSON.parse(observe.mock.calls[0][1])).toMatchObject({
    question: 'Did any connection fail?', observations: [],
    events: readArchivedTurn(store.db, scope()).events,
  });
  expect(readArchivedTurn(store.db, scope()).metaObservations).toHaveLength(0);
});

it('searches by question, includes nearby evidence late in a turn and merges overlapping hits', async () => {
  args = ['--project', 'builds', '--question', 'Why did the upload stall?'];
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
    ...Array.from({ length: 25 }, (_, i) => ({ role: 'assistant' as const, text: 'Preamble ' + i })),
    { role: 'tool_use', toolName: 'Connect', text: 'open' },
    { role: 'tool_result', toolName: 'Connect', text: 'upload timed out' },
    { role: 'assistant', text: 'Retry upload.' },
  ] });
  const other = store.createSDKSession('elsewhere', 'other', 'upload');
  saveArchivedTurn(store.db, { sessionDbId: other, promptNumber: 1, events: [{ role: 'user', text: 'upload stall' }] });
  const preview = await run();
  expect(preview).toMatchObject({ events: 3, maxCalls: 1, calls: 0 });
  expect(preview.matches).toHaveLength(2);
  expect(JSON.stringify(preview)).not.toContain('upload');
  expect(observer).not.toHaveBeenCalled();
  const eventId = preview.matches!.find(hit => hit.sequence === 27)!.eventId;
  observe.mockResolvedValue(JSON.stringify([{
    text: 'Upload timeout.', evidence: [{ eventId, quote: 'upload timed out' }], sourceObservationIds: [],
  }]));
  const answer = await run('--apply');
  expect(answer).toMatchObject({ calls: 1, findings: [{ sourceEventIds: [eventId] }] });
  const request = JSON.parse(observe.mock.calls[0][1]);
  expect(request.question).toBe(args[3]);
  expect(request.events.map((event: { text: string }) => event.text)).toEqual(['open', 'upload timed out', 'Retry upload.']);
  expect(readArchivedTurn(store.db, scope()).metaObservations).toHaveLength(0);
});

it('isolates question windows and prior titles by session, even at the same prompt number', async () => {
  const second = store.createSDKSession('second', 'builds', 'Retry');
  store.updateMemorySessionId(second, 'second-memory');
  saveArchivedTurn(store.db, { sessionDbId: second, promptNumber: 1, events: [{ role: 'user', text: 'Retry again' }] });
  const id = store.storeObservation('second-memory', 'builds', {
    title: 'Another issue', type: 'discovery', subtitle: null, narrative: null, facts: [],
    concepts: [], files_read: [], files_modified: [],
  }, 1).id;
  args = ['--project', 'builds', '--question', 'Retry'];
  observe.mockImplementation(async (_, json) => {
    const { events, observations } = JSON.parse(json);
    const event = events.find((e: { text: string }) => e.text.includes('Retry'));
    return JSON.stringify([{
      text: 'Retry mentioned.', evidence: [{ eventId: event.eventId, quote: 'Retry' }],
      sourceObservationIds: observations.map((row: { id: number }) => row.id),
    }]);
  });
  expect(await run('--apply', '--save')).toMatchObject({ calls: 2 });
  expect(readArchivedTurn(store.db, scope()).metaObservations).toMatchObject([{ sourceObservationIds: [] }]);
  expect(readArchivedTurn(store.db, { ...scope(), sessionDbId: second }).metaObservations)
    .toMatchObject([{ sourceObservationIds: [id] }]);
});

it('does not infer without hits and rejects incomplete or ambiguous ranges', async () => {
  args = ['--project', 'builds'];
  await expect(run('--apply')).rejects.toThrow('Usage');
  args.push('--question', 'quartz');
  for (const field of ['--from', '--to', '--cursor', '--session-db-id']) {
    await expect(run('--apply', field, '1')).rejects.toThrow('Usage');
  }
  expect(await run('--apply')).toMatchObject({ events: 0, calls: 0, findings: [] });
  expect(observer).not.toHaveBeenCalled();
});

const plan = { lens: 'Identify retries that hide an underlying failure', terms: ['retry', 'failure'] };

it('can scan without keyword overlap, preview the cost, then save only the cited findings', async () => {
  args = ['--project', 'builds', '--question', 'Which remedy masks outages?'];
  expect(await run()).toMatchObject({ events: 0 });
  const preview = await run('--dynamic');
  expect(preview).toMatchObject({ dynamic: true, events: 4, maxCalls: 3, calls: 0, coverageComplete: true });
  expect(JSON.stringify(preview)).not.toContain('timed out');
  expect(observer).not.toHaveBeenCalled();
  const result = finding();
  observe.mockResolvedValueOnce(JSON.stringify(plan))
    .mockResolvedValueOnce(JSON.stringify([result]))
    .mockResolvedValueOnce(JSON.stringify({ answer: result.text, matched: [0] }));
  const report = await run('--dynamic', '--apply', '--save');
  expect(report).toMatchObject({ calls: 3, lens: plan.lens, answer: result.text, matched: [0], retrieval: 'fts',
    coverageComplete: true, findings: [{ sourceEventIds: [result.evidence[0].eventId] }] });
  expect(readArchivedTurn(store.db, scope()).metaObservations).toMatchObject([{ text: result.text }]);
});

it('limits dynamic scans to one project, includes partial events, and resumes exclusively by event ID', async () => {
  const other = store.createSDKSession('other', 'other-project', 'Hidden.');
  saveArchivedTurn(store.db, { sessionDbId: other, promptNumber: 1, events: [{ role: 'user', text: 'Hidden.' }] });
  const second = store.createSDKSession('next', 'builds', 'Another build.');
  saveArchivedTurn(store.db, { sessionDbId: second, promptNumber: 1, partial: true,
    events: Array.from({ length: 12 }, (_, i) => ({ role: 'assistant' as const, text: 'Step ' + i })) });
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 2, events: [{ role: 'user', text: 'Retry.' }] });
  args = ['--project', 'builds', '--question', 'Which remedy masks outages?', '--dynamic'];
  const first = await run();
  const archived = readArchiveSeries(store.db, { projects: ['builds'], limit: 64 });
  expect(archived.events).toHaveLength(17);
  expect(archived.turns).toMatchObject([{ sessionDbId }, { sessionDbId: second, partial: true }, { sessionDbId }]);
  const cursor = archived.events[15].eventId;
  expect(first).toMatchObject({ events: 16, next: { cursor }, coverageComplete: false, maxCalls: 6 });
  const secondPage = await run('--cursor', String(cursor));
  expect(secondPage).toMatchObject({ events: 1, next: null, coverageComplete: false });
  expect(readArchiveSeries(store.db, { projects: ['builds'], cursor }).events).toEqual(archived.events.slice(16));
  expect(observer).not.toHaveBeenCalled();
});

it('requires a question and withholds synthesis for incomplete or missing turns in an explicit range', async () => {
  await expect(run('--dynamic', '--apply')).rejects.toThrow('Usage');
  args.push('--dynamic', '--question', 'Which remedy masks outages?');
  expect(await run('--to', '2')).toMatchObject({ coverageComplete: false, incompleteTurns: [2] });
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 2, partial: true, events: [{ role: 'user', text: 'Retry' }] });
  expect(await run()).toMatchObject({ coverageComplete: true, events: 4 });
  observe.mockResolvedValueOnce(JSON.stringify(plan)).mockResolvedValueOnce(JSON.stringify([finding()]));
  const report = await run('--to', '2', '--apply');
  expect(report).toMatchObject({ coverageComplete: false, events: 5, incompleteTurns: [2], answer: null, calls: 3 });
  expect(observe).toHaveBeenCalledTimes(3);
  expect(observe.mock.calls.slice(1).map(([, json]) => JSON.parse(json).events.length)).toEqual([4, 1]);
  expect(readArchivedTurn(store.db, scope()).metaObservations).toHaveLength(0);
});

it('stops before the next call or save if the caller disconnects during dynamic observation', async () => {
  let cancelled = false;
  observe.mockResolvedValueOnce(JSON.stringify(plan)).mockImplementationOnce(async () => {
    cancelled = true;
    return JSON.stringify([finding()]);
  });
  await expect(dreamFromArchive([...args, '--dynamic', '--question', 'Which remedy masks outages?', '--apply', '--save'], {
    dbPath, settingsPath, observer, isCancelled: () => cancelled,
  })).rejects.toThrow('cancelled');
  expect(observe).toHaveBeenCalledTimes(2);
  expect(readArchivedTurn(store.db, scope()).metaObservations).toHaveLength(0);
});

it('keeps resumed ranges incomplete even when a page ended at a turn boundary', async () => {
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1,
    events: Array.from({ length: 16 }, (_, i) => ({ role: 'assistant' as const, text: 'Step ' + i })) });
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 2, events: [{ role: 'user', text: 'Retry.' }] });
  args.push('--dynamic', '--question', 'Which remedy masks outages?', '--to', '2');
  const first = await run();
  expect(first).toMatchObject({ next: { from: 2, cursor: 0 }, coverageComplete: false });
  args[5] = String(first.next!.from);
  expect(await run('--cursor', String(first.next!.cursor))).toMatchObject({ next: null, events: 1, coverageComplete: false });
});

it('saves only explicitly cited event and observation edges when requested', async () => {
  const id = store.storeObservation('memory-builds', 'builds', {
    title: 'Stream repaired', type: 'bugfix', subtitle: null, narrative: null, facts: [],
    concepts: [], files_read: [], files_modified: [],
  }, 1).id;
  const result = finding([id]);
  observe.mockResolvedValue(JSON.stringify([result]));
  await run('--apply', '--save');
  expect(JSON.parse(observe.mock.calls[0][1]).observations).toEqual([{ id, promptNumber: 1, title: 'Stream repaired' }]);
  expect(readArchivedTurn(store.db, scope()).metaObservations).toMatchObject([{
    sourceEventIds: [result.evidence[0].eventId], sourceObservationIds: [id], text: result.text,
  }]);
});

it('requires a cited event from each turn whose prior observations informed the finding', async () => {
  store.saveUserPrompt('build-session', 2, 'Follow up', sessionDbId);
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 2, partial: true, events: [
    { role: 'user', text: 'Follow up' }, { role: 'assistant', text: 'It failed again.' },
  ] });
  const id = store.storeObservation('memory-builds', 'builds', {
    title: 'Regression', type: 'discovery', subtitle: null, narrative: null, facts: [],
    concepts: [], files_read: [], files_modified: [],
  }, 2).id;
  const result = finding([id]);
  observe.mockResolvedValue(JSON.stringify([result]));
  await expect(run('--to', '2', '--apply', '--save')).rejects.toThrow('unverifiable');
  const turn2 = { ...scope(), promptNumber: 2 };
  const { eventId } = readArchivedTurn(store.db, turn2).events[1];
  result.evidence.push({ eventId, quote: 'failed again' });
  observe.mockResolvedValue(JSON.stringify([result, { ...result, evidence: [...result.evidence].reverse() }]));
  const report = await run('--to', '2', '--apply', '--save');
  expect(report).toMatchObject({ incompleteTurns: [2], findings: [{ sourceObservationIds: [id] }] });
  expect(readArchivedTurn(store.db, scope()).metaObservations).toEqual(readArchivedTurn(store.db, turn2).metaObservations);
});

it('refuses bogus quotes, event IDs, unrelated observation IDs and partial saves', async () => {
  for (const unsupported of [
    { ...finding(), evidence: [{ eventId: 500, quote: 'connection timed out' }] },
    { ...finding(), evidence: [{ eventId: finding().evidence[0].eventId, quote: 'invented' }] },
    finding([700]),
  ]) {
    observe.mockResolvedValue(JSON.stringify([finding(), unsupported]));
    await expect(run('--apply', '--save')).rejects.toThrow('unverifiable');
  }
  expect(readArchivedTurn(store.db, scope()).metaObservations).toHaveLength(0);
});

it('refuses missing consent, broad scopes and excluded projects before querying a model', async () => {
  await expect(run('--save')).rejects.toThrow('Usage');
  await expect(run('--apply', '--from', '1')).rejects.toThrow('Usage');
  await expect(run('--apply', '--to', '17')).rejects.toThrow('Usage');
  args[1] = 'other';
  await expect(run('--apply')).rejects.toThrow();
  args[1] = 'BUILDS';
  settings({ CLAUDE_MEM_EXCLUDED_PROJECTS: 'builds' });
  await expect(run('--apply')).rejects.toThrow('excluded');
  args[1] = 'builds';
  for (const config of [
    { CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED: 'false' },
    { CLAUDE_MEM_TRANSCRIPT_SEGMENTS_ENABLED: 'false' },
    { CLAUDE_MEM_OBSERVER_ENABLED: 'false' },
    { CLAUDE_MEM_EXCLUDED_PROJECTS: 'builds' },
    { CLAUDE_MEM_SKIP_TOOLS: 'Connect' },
  ]) {
    settings(config);
    await expect(run('--apply')).rejects.toThrow();
  }
  expect(observer).not.toHaveBeenCalled();
});

it('fails closed if evidence disappears during local inference', async () => {
  const result = finding();
  observe.mockImplementationOnce(async () => {
    store.db.query('DELETE FROM user_prompts WHERE session_db_id = ?').run(sessionDbId);
    return JSON.stringify([result]);
  });
  await expect(run('--apply', '--save')).rejects.toThrow();
  expect(observe).toHaveBeenCalledTimes(1);
});

it('reports the model-call budget and stops if archiving is switched off between calls', async () => {
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
    { role: 'user', text: 'Stream builds.' }, { role: 'assistant', text: 'x'.repeat(15_000) },
  ] });
  expect(await run()).toMatchObject({ preview: true, maxCalls: 2, calls: 0 });
  observe.mockImplementationOnce(async () => {
    settings({ CLAUDE_MEM_TRANSCRIPT_ARCHIVE_ENABLED: 'false' });
    return '[]';
  });
  await expect(run('--apply')).rejects.toThrow('requires local transcript');
  expect(observe).toHaveBeenCalledTimes(1);
});

it('stops at one page and resumes explicitly without seeing any event twice', async () => {
  store.saveUserPrompt('build-session', 2, 'New request', sessionDbId);
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 2, events: [
    { role: 'user', text: 'New request' },
    ...Array.from({ length: 18 }, (_, i) => ({ role: 'assistant' as const, text: 'Step ' + i })),
  ] });
  const first = await run('--apply', '--to', '2');
  expect(first.events).toBe(16);
  expect(first.next?.from).toBe(2);
  expect(observe).toHaveBeenCalledTimes(1);
  const next = first.next!;
  args[5] = String(next.from);
  const second = await run('--apply', '--cursor', String(next.cursor));
  expect(second.next).toBeNull();
  const ids = observe.mock.calls.flatMap(([, json]) => JSON.parse(json).events.map((e: { eventId: number }) => e.eventId));
  expect(ids).toHaveLength(23);
  expect(new Set(ids).size).toBe(23);
});

it('changes the observation rule, ranks new findings and counts distinct participants with evidence', async () => {
  const id = store.storeObservation('memory-builds', 'builds', {
    title: 'Two cats, Pip and Lou', type: 'discovery', subtitle: null, narrative: null,
    facts: ['Two animals in view.', '<private>Never replay this.</private>'],
    concepts: [], files_read: [], files_modified: [],
  }, 1).id;
  const captions = ['Lou slept beside a glass bead.', 'Pip batted the glass bead.', 'Pip chased it again.'];
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1,
    events: captions.map(text => ({ role: 'tool_result' as const, text })) });
  const { events } = readArchivedTurn(store.db, scope());
  const question = 'How many cats played with marbles?';
  const findings = ['Lou asleep nearby', 'Pip playing with marble', 'Pip chasing it again'].map((text, i) => ({
    text, evidence: [{ eventId: events[i].eventId, quote: captions[i] }], sourceObservationIds: [id],
  }));
  const lens = 'Record physical interaction per named animal and exclude mere proximity.';
  const responses = [
    { lens, terms: ['batted', 'glass bead'], distinctUnit: 'cats' },
    findings,
    { answer: 'Two sightings', matched: [1, 2], entities: [
      { identity: 'Pip', matched: [1] }, { identity: ' PIP ', matched: [2] },
    ] },
  ];
  const embeddings = {
    embedQuery: mock(async (_query: string) => Float32Array.of(1, 0)),
    embedDocuments: mock(async (_texts: string[]) => [
      [Float32Array.of(0, 1)], [Float32Array.of(1, 0)], [Float32Array.of(0.8, 0.6)],
    ]),
  };
  observe.mockImplementation(async () => JSON.stringify(responses.shift()));
  const report = await dreamFromArchive([...args, '--question', question, '--dynamic', '--apply'], {
    dbPath, settingsPath, observer, embeddings,
  });
  expect(JSON.parse(observe.mock.calls[0][1]).sources[0].observations).toMatchObject([
    { id, facts: ['Two animals in view.'] },
  ]);
  expect(JSON.stringify(observe.mock.calls)).not.toContain('Never replay this.');
  expect(observe.mock.calls[1][1]).not.toContain('Two animals in view.');
  expect(JSON.parse(observe.mock.calls[1][1]).lens).toBe(lens);
  expect(embeddings.embedQuery).toHaveBeenCalledWith(question);
  expect(embeddings.embedDocuments).toHaveBeenCalledWith(findings.map(f => f.text));
  expect(JSON.parse(observe.mock.calls[2][1]).candidates.map((row: { index: number }) => row.index)).toEqual([1, 2, 0]);
  expect(report).toMatchObject({ count: 1, matched: [1, 2], retrieval: 'vector', calls: 3 });
  expect(readArchivedTurn(store.db, scope()).metaObservations).toHaveLength(0);
});

it('falls back to temporary FTS and rejects out-of-range answer citations before saving', async () => {
  observe.mockResolvedValueOnce(JSON.stringify(plan)).mockResolvedValueOnce(JSON.stringify([finding()]))
    .mockResolvedValueOnce(JSON.stringify({ answer: 'Unsupported', matched: [1] }));
  await expect(dreamFromArchive([...args, '--question', 'Why did it fail?', '--dynamic', '--apply', '--save'], {
    dbPath, settingsPath, observer, embeddings: {
      embedQuery: async () => { throw new Error('busy'); }, embedDocuments: async () => [],
    },
  })).rejects.toThrow('unknown finding');
  expect(readArchivedTurn(store.db, scope()).metaObservations).toHaveLength(0);
});

it('replays, cites and saves the history of a project merged into the requested one', async () => {
  const id = store.storeObservation('memory-builds', 'builds', {
    title: 'Stream repaired', type: 'bugfix', subtitle: null, narrative: null, facts: [],
    concepts: [], files_read: [], files_modified: [],
  }, 1).id;
  store.db.query("UPDATE observations SET merged_into_project = 'platform' WHERE project = 'builds'").run();
  const target = store.createSDKSession('platform-session', 'platform', 'Ship it.');
  saveArchivedTurn(store.db, { sessionDbId: target, promptNumber: 1, events: [{ role: 'user', text: 'Ship it.' }] });

  args = ['--project', 'platform', '--question', 'Which remedy masks outages?', '--dynamic'];
  expect(await run()).toMatchObject({ events: 5, coverageComplete: true });

  args = ['--project', 'platform', '--session-db-id', String(sessionDbId), '--from', '1'];
  const result = finding([id]);
  observe.mockResolvedValue(JSON.stringify([result]));
  expect(await run('--apply', '--save')).toMatchObject({ events: 4, findings: [{ sourceObservationIds: [id] }] });
  expect(readArchivedTurn(store.db, scope()).metaObservations).toMatchObject([{ text: result.text, sourceObservationIds: [id] }]);

  // Excluding the source project still withholds its evidence from the merged one.
  settings({ CLAUDE_MEM_EXCLUDED_PROJECTS: 'builds' });
  await expect(run('--apply')).rejects.toThrow('excluded');
});

it('honors the exclusion of the checkout it was asked about, not the process directory', async () => {
  settings({ CLAUDE_MEM_EXCLUDED_PROJECTS: process.cwd() });
  expect(await run()).toMatchObject({ preview: true, events: 4 });
  await expect(dreamFromArchive(args, { dbPath, settingsPath, observer, checkoutPath: process.cwd() })).rejects.toThrow('excluded');
});

// Only the local model is scripted. Each question opens a new reader, so reuse
// must come from committed, indexed evidence and cannot depend on chat state.
it('adds deployment facts, narrows a clarification and joins saved actions to quantities without replay', async () => {
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
    { role: 'user', text: 'Roll both services.' },
    { role: 'tool_use', toolName: 'Deploy', toolUseId: 'a', text: 'roll --all' },
    { role: 'tool_result', toolName: 'Deploy', toolUseId: 'a', text: 'Atlas restarted 7 workers. Operator Kai.' },
    { role: 'tool_result', toolName: 'Deploy', toolUseId: 'a', text: 'Hera restarted 13 workers. Operator Atlas. Zone west.' },
  ] });
  const [, , atlas, hera] = readArchivedTurn(store.db, scope()).events;
  const indexed = () => searchArchivedEvents(store.db, { projects: ['builds'], query: 'rollout' });
  expect(indexed()).toEqual([]);
  args.push('--dynamic', '--apply', '--save', '--question');
  const request = (i: number) => JSON.parse(observe.mock.calls[i][1]);
  const countPlan = { lens: 'Workers restarted per service', terms: ['rollout'], sumUnit: 'workers' };
  const counts = [atlas, hera].map(({ eventId, text }) => ({
    text: 'Rollout: ' + text.split('.')[0], evidence: [{ eventId, quote: text.split('.')[0] }], sourceObservationIds: [],
  }));
  observe.mockResolvedValueOnce(JSON.stringify(countPlan))
    .mockResolvedValueOnce(JSON.stringify([...counts, counts[0]]))
    .mockResolvedValueOnce(JSON.stringify({
      answer: 'Use the supplied values', matched: [0, 1], quantities: [
        { eventId: atlas.eventId, quantity: 7, matched: [0] },
        { eventId: hera.eventId, quantity: 13, matched: [1] },
      ],
    }));
  expect(await run('How many workers restarted in total?')).toMatchObject({
    count: 20, calls: 3, newFindingIndexes: [0, 1], reusedIds: [],
  });
  expect(request(0).prior).toEqual([]);
  expect(indexed().map(hit => hit.eventId).sort()).toEqual([atlas.eventId, hera.eventId].sort());
  const initial = readArchivedTurn(store.db, scope()).metaObservations;
  expect(initial).toHaveLength(2);

  observe.mockClear();
  const action = { text: 'Atlas operated the Hera rollout',
    evidence: [{ eventId: hera.eventId, quote: 'Hera restarted 13 workers. Operator Atlas.' }], sourceObservationIds: [] };
  observe.mockResolvedValueOnce(JSON.stringify({
    lens: 'Identify the operator, not the service', terms: ['operator'], revisitEventIds: [hera.eventId],
  })).mockResolvedValueOnce(JSON.stringify([action]))
    .mockResolvedValueOnce(JSON.stringify({ answer: action.text, matched: [2] }));
  const clarification = await run('By Atlas I mean the operator. Did Atlas roll Hera?');
  expect(clarification).toMatchObject({ revisitedEventIds: [hera.eventId], newFindingIndexes: [2], calls: 3 });
  expect(request(0).prior).toHaveLength(2);
  expect(JSON.stringify(request(0))).not.toContain('Zone west');
  expect(request(1).events).toEqual([hera]);
  const saved = readArchivedTurn(store.db, scope()).metaObservations;
  expect(saved).toHaveLength(3);
  for (const note of initial) expect(saved).toContainEqual(note);

  observe.mockClear();
  observe.mockResolvedValueOnce(JSON.stringify({ ...countPlan, filtered: true, revisitEventIds: [] }))
    .mockImplementationOnce(async (_, json) => {
      const { candidates } = JSON.parse(json);
      const matched = candidates.filter((row: { sourceEventIds: number[] }) =>
        row.sourceEventIds.includes(hera.eventId)).map((row: { index: number }) => row.index);
      expect(matched).toHaveLength(2);
      return JSON.stringify({ answer: 'One qualifying rollout', matched,
        quantities: [{ eventId: hera.eventId, quantity: 13, matched }] });
    });
  expect(await run('How many workers restarted on the service Atlas operated?')).toMatchObject({
    count: 13, calls: 2, revisitedEventIds: [], newFindingIndexes: [],
  });
  expect(observe).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(observe.mock.calls)).not.toContain('Zone west');
  expect(readArchivedTurn(store.db, scope()).metaObservations).toEqual(saved);
  store.db.query('DELETE FROM user_prompts WHERE session_db_id = ?').run(sessionDbId);
  expect(indexed()).toEqual([]);
});

it('keeps cross-turn notes out of a narrower question and refuses out-of-range extraction', async () => {
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 2, events: [{ role: 'assistant', text: 'Recovered.' }] });
  const first = readArchivedTurn(store.db, scope()).events[2].eventId;
  const second = readArchivedTurn(store.db, { ...scope(), promptNumber: 2 }).events[0].eventId;
  saveMetaObservation(store.db, { projects: ['builds'], text: 'Timeout followed by recovery',
    sourceEventIds: [first, second], sourceObservationIds: [] });
  expect(readArchivedTurn(store.db, scope()).metaObservations).toHaveLength(1);
  observe.mockResolvedValueOnce(JSON.stringify({ ...plan, revisitEventIds: [second] }));
  await expect(run('--dynamic', '--question', 'Which connection failed?', '--apply', '--save')).rejects.toThrow();
  expect(observe).toHaveBeenCalledTimes(1);
  expect(JSON.parse(observe.mock.calls[0][1]).prior).toEqual([]);
  expect(JSON.stringify(observe.mock.calls)).not.toContain('Timeout followed by recovery');
});

it('revisits an unrecorded turn for a total and withholds incomplete, duplicated or foreign quantities', async () => {
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
    { role: 'tool_result', toolName: 'Connect', text: '1 connection failure' },
  ] });
  const first = readArchivedTurn(store.db, scope()).events[0].eventId;
  const prior = saveMetaObservation(store.db, { projects: ['builds'], text: '1 connection failure',
    sourceEventIds: [first], sourceObservationIds: [] });
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 2, events: [
    { role: 'tool_result', toolName: 'Connect', text: '12 more timeouts' },
  ] });
  const second = readArchivedTurn(store.db, { ...scope(), promptNumber: 2 }).events[0].eventId;
  const a = { eventId: first, quantity: 1, matched: [0] };
  const b = { eventId: second, quantity: 12, matched: [1] };
  args.push('--to', '2', '--question', 'How many connections failed?', '--dynamic', '--apply');
  for (const [quantities, count] of [
    [[a], null],
    [[a, b, b], null],
    [[a, { ...b, quantity: 2 }], null],
    [[{ ...a, matched: [0, 1] }, b], null],
    [[a, b], 13],
  ] as const) {
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'failures', revisitEventIds: [] }))
      .mockResolvedValueOnce(JSON.stringify([{
        text: '12 more failures', evidence: [{ eventId: second, quote: '12 more timeouts' }], sourceObservationIds: [],
      }]))
      .mockResolvedValueOnce(JSON.stringify({ answer: 'A total', matched: quantities.flatMap(q => q.matched), quantities }));
    expect(await run()).toMatchObject({ revisitedEventIds: [second], reusedIds: [prior.id], count });
  }
  expect(readArchivedTurn(store.db, { ...scope(), promptNumber: 2 }).metaObservations).toEqual([]);
});

it('stops if a saved fact is deleted after planning even though the transcript still exists', async () => {
  const { eventId } = readArchivedTurn(store.db, scope()).events[2];
  const note = saveMetaObservation(store.db, { projects: ['builds'], text: 'Connection failure',
    sourceEventIds: [eventId], sourceObservationIds: [] });
  observe.mockImplementationOnce(async (_, json) => {
    expect(JSON.parse(json).prior).toEqual([note]);
    store.db.query('DELETE FROM transcript_meta WHERE id = ?').run(note.id);
    return JSON.stringify({ ...plan, revisitEventIds: [] });
  });
  await expect(run('--question', 'Did the connection fail?', '--dynamic', '--apply', '--save')).rejects.toThrow('changed');
  expect(observe).toHaveBeenCalledTimes(1);
  expect(readArchivedTurn(store.db, scope()).metaObservations).toEqual([]);
});

it('never saves an invented amount supported only by an unrelated exact quote', async () => {
  observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'failures' }))
    .mockResolvedValueOnce(JSON.stringify([{ ...finding(), text: '19 failures' }]));
  expect(await run('--dynamic', '--question', 'How many connections failed?', '--apply', '--save')).toMatchObject({
    coverageComplete: false, calls: 2, answer: null, count: null, findings: [],
  });
  expect(readArchivedTurn(store.db, scope()).metaObservations).toEqual([]);
});

it('withholds a total when a second tool result in the same turn has no finding', async () => {
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
    { role: 'tool_result', toolName: 'Connect', text: 'East saw 6 failures' },
    { role: 'tool_result', toolName: 'Connect', text: 'West saw 8 failures' },
  ] });
  const { eventId, text } = readArchivedTurn(store.db, scope()).events[0];
  observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'failures' }))
    .mockResolvedValueOnce(JSON.stringify([{ text, evidence: [{ eventId, quote: text }], sourceObservationIds: [] }]))
    .mockResolvedValueOnce(JSON.stringify({
      answer: 'Six', matched: [0], quantities: [{ eventId, quantity: 6, matched: [0] }],
    }));
  expect(await run('--dynamic', '--question', 'How many failures across all regions?', '--apply'))
    .toMatchObject({ answer: null, count: null });
});

it('checks every claimed amount before saving or reusing a finding, including non-count passes', async () => {
  const quote = 'Attempt 1 saw 3 timeouts';
  const text = 'Attempt 1 saw 19 timeouts';
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [{ role: 'tool_result', text: quote }] });
  const { eventId } = readArchivedTurn(store.db, scope()).events[0];
  args.push('--dynamic', '--apply', '--save', '--question');
  for (const sumUnit of ['failures', null]) {
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit }))
      .mockResolvedValueOnce(JSON.stringify([{ text, evidence: [{ eventId, quote }], sourceObservationIds: [] }]));
    expect(await run(sumUnit ? 'How many failures?' : 'What happened?')).toMatchObject({
      calls: 2, answer: null, count: null, findings: [], coverageComplete: false,
    });
    expect(readArchivedTurn(store.db, scope()).metaObservations).toEqual([]);
  }

  // An older note remains in storage but cannot stand in for the source.
  const prior = saveMetaObservation(store.db, { projects: ['builds'], text, sourceEventIds: [eventId], sourceObservationIds: [] });
  observe.mockImplementationOnce(async (_, json) => {
    expect(JSON.parse(json).prior).toEqual([]);
    return JSON.stringify({ ...plan, sumUnit: 'timeouts', revisitEventIds: [] });
  }).mockResolvedValueOnce(JSON.stringify([{ text: quote, evidence: [{ eventId, quote }], sourceObservationIds: [] }]))
    .mockResolvedValueOnce(JSON.stringify({ answer: 'Recovered', matched: [0], quantities: [{ eventId, quantity: 3, matched: [0] }] }));
  expect(await run('How many timeouts?')).toMatchObject({ reusedIds: [], revisitedEventIds: [eventId], count: 3 });
  expect(readArchivedTurn(store.db, scope()).metaObservations).toContainEqual(prior);
});

it('normalizes grouped integers while rejecting pieces of dates, decimals and identifiers', async () => {
  const text = 'Build v0.7.9 processed 1,000 requests on 2026-03-19. Took 14.25 min. Queue JOB_23.';
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [{ role: 'tool_result', text }] });
  const { eventId } = readArchivedTurn(store.db, scope()).events[0];
  args.push('--dynamic', '--apply', '--save', '--question', 'How many requests?');
  const generate = (quantity: number, quote: string) => {
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'requests' }))
      .mockResolvedValueOnce(JSON.stringify([{
        text: 'Processed ' + quantity + ' requests', evidence: [{ eventId, quote }], sourceObservationIds: [],
      }]));
  };
  for (const n of [7, 1, 19, 14, 25, 23]) {
    generate(n, text);
    expect(await run()).toMatchObject({ findings: [], count: null, coverageComplete: false });
  }
  generate(19, '19');
  expect(await run()).toMatchObject({ findings: [], count: null, coverageComplete: false });
  generate(1000, text);
  observe.mockResolvedValueOnce(JSON.stringify({
    answer: 'Processed', matched: [0], quantities: [{ eventId, quantity: 1000, matched: [0] }],
  }));
  expect(await run()).toMatchObject({ count: 1000, coverageComplete: true });
  expect(readArchivedTurn(store.db, scope()).metaObservations).toHaveLength(1);
});

it('requests explicit plan fields and an object of cited findings only for dynamic generation', async () => {
  const flags = ['--dynamic', '--apply', '--question', 'Which remedy masks outages?'];
  const explicit = { ...plan, sumUnit: null, distinctUnit: null, filtered: false, revisitEventIds: null };
  const wrapped = { findings: [finding()] };
  observe.mockResolvedValueOnce(JSON.stringify(explicit))
    .mockResolvedValueOnce(JSON.stringify(wrapped))
    .mockResolvedValueOnce(JSON.stringify({ answer: finding().text, matched: [0] }));
  expect(await run(...flags)).toMatchObject({ calls: 3, answer: finding().text, findings: wrapped.findings });
  const ordinary = observe.mock.calls[2][2] as { properties: object };
  expect(Object.keys(ordinary.properties)).toEqual(['matched', 'answer']);
  expect(observe.mock.calls[0][2]).toMatchObject({
    type: 'object', required: expect.arrayContaining(['lens', 'terms', 'revisitEventIds', 'distinctUnit', 'sumUnit', 'filtered']),
  });
  expect(observe.mock.calls[1][2]).toMatchObject({
    type: 'object', required: ['findings'], properties: { findings: { type: 'array', maxItems: 4 } },
  });

  observe.mockResolvedValueOnce(JSON.stringify(explicit))
    .mockResolvedValueOnce(JSON.stringify({ findings: [{ ...finding(), evidence: [{ eventId: 999, quote: 'missing' }] }] }));
  await expect(run(...flags, '--save')).rejects.toThrow('unverifiable');
  observe.mockResolvedValueOnce(JSON.stringify(wrapped));
  await expect(run('--apply', '--save')).rejects.toThrow('unverifiable');
  expect(observe.mock.calls.at(-1)?.[2]).toBeUndefined();
  expect(readArchivedTurn(store.db, scope()).metaObservations).toEqual([]);
});

it('counts an original result once even when a saved assistant note repeats it', async () => {
  const text = 'Atlas completed 14 jobs.';
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
    { role: 'tool_result', text },
    { role: 'assistant', text },
  ] });
  const [result, echo] = readArchivedTurn(store.db, scope()).events;
  const prior = saveMetaObservation(store.db, { projects: ['builds'], text,
    sourceEventIds: [echo.eventId], sourceObservationIds: [] });
  const original = { eventId: result.eventId, quantity: 14, matched: [1] };
  const repeated = { eventId: echo.eventId, quantity: 14, matched: [0] };
  const ask = (quantities: object[], filtered = false) => {
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'jobs', filtered,
      revisitEventIds: filtered ? [result.eventId] : [] }))
      .mockResolvedValueOnce(JSON.stringify({ findings: [{
        text, evidence: [{ eventId: result.eventId, quote: text }], sourceObservationIds: [],
      }] }))
      .mockResolvedValueOnce(JSON.stringify({ quantities }));
    return run('--dynamic', '--apply', '--question', 'How many jobs did Atlas complete?');
  };
  expect(await ask([original])).toMatchObject({
    count: 14, matched: [1], reusedIds: [prior.id], revisitedEventIds: [result.eventId],
  });
  expect(await ask([original, repeated])).toMatchObject({ count: null, matched: [] });
  expect(await ask([repeated])).toMatchObject({ count: null, matched: [] });
  expect(await ask([{ ...original, qualifier: 'Atlas' }], true)).toMatchObject({ count: 14 });
  expect(await ask([{ ...repeated, qualifier: 'Atlas' }], true)).toMatchObject({ count: null });
});

it('withholds a partial total even when one citation covers the only tool result', async () => {
  const atlas = 'Atlas restarted 7 workers.';
  const hera = 'Hera restarted 13 workers.';
  for (const [second, quotes] of [
    [hera, [atlas, hera]],
    [hera, [atlas]],
    ['Hera restarted 7 workers.', [atlas]],
    ['Hera restarted thirteen workers.', [atlas]],
    ['Hera restarted thirty workers.', [atlas]],
    ['Hera restarted twenty-one workers.', [atlas]],
    ['Hera restarted FORTY-TWO workers.', [atlas]],
    ['Hera restarted a hundred workers.', [atlas]],
    ['Hera restarted a dozen workers.', [atlas]],
  ] as const) {
    saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
      { role: 'tool_result', text: atlas + ' ' + second },
      { role: 'assistant', text: atlas },
    ] });
    const { eventId } = readArchivedTurn(store.db, scope()).events[0];
    const findings = quotes.map(text => ({ text, evidence: [{ eventId, quote: text }], sourceObservationIds: [] }));
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'workers' }))
      .mockResolvedValueOnce(JSON.stringify({ findings }))
      .mockResolvedValueOnce(JSON.stringify({ quantities: [{ eventId, quantity: 7, matched: [0] }] }));
    expect(await run('--dynamic', '--apply', '--question', 'How many workers restarted in total?'))
      .toMatchObject({ calls: 3, answer: null, count: null, matched: [], quantities: [] });
  }
});

it.each(['13', 'thirty'])('checks a saved excerpt against %s more workers but preserves an Atlas subtotal', async extra => {
  const text = 'Atlas restarted 7 workers.';
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
    { role: 'tool_result', text: text + ' Hera restarted ' + extra + ' workers.' },
  ] });
  const { eventId } = readArchivedTurn(store.db, scope()).events[0];
  const note = saveMetaObservation(store.db, { projects: ['builds'], text, sourceEventIds: [eventId], sourceObservationIds: [] });
  for (const filtered of [false, true]) {
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'workers', filtered, revisitEventIds: [] }))
      .mockResolvedValueOnce(JSON.stringify({ quantities: [{ eventId, quantity: 7, matched: [0], qualifier: 'Atlas' }] }));
    const question = filtered ? 'How many workers did Atlas restart?' : 'How many workers restarted in total?';
    expect(await run('--dynamic', '--apply', '--question', question))
      .toMatchObject({ calls: 2, reusedIds: [note.id], revisitedEventIds: [], count: filtered ? 7 : null });
  }
});

it.each([
  ['Atlas completed seven hundred jobs.', 7, null],
  ['Atlas completed twenty jobs.', 20, 20],
  ['apps/thirty/api completed 7 jobs.', 7, 7],
] as const)('checks number words in "%s" before accepting a complete count', async (text, quantity, count) => {
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [{ role: 'tool_result', text }] });
  const { eventId } = readArchivedTurn(store.db, scope()).events[0];
  observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'jobs' }))
    .mockResolvedValueOnce(JSON.stringify([{ text, evidence: [{ eventId, quote: text }], sourceObservationIds: [] }]))
    .mockResolvedValueOnce(JSON.stringify({ quantities: [{ eventId, quantity, matched: [0] }] }));
  expect(await run('--dynamic', '--apply', '--question', 'How many jobs were completed in total?'))
    .toMatchObject({ count });
});

it('does not use the number in a source label as its contribution', async () => {
  const text = 'Batch 2 processed 1,000 jobs.';
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [{ role: 'tool_result', text }] });
  const { eventId } = readArchivedTurn(store.db, scope()).events[0];
  for (const quantity of [2, 1000]) {
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'jobs' }))
      .mockResolvedValueOnce(JSON.stringify([{ text, evidence: [{ eventId, quote: text }], sourceObservationIds: [] }]))
      .mockResolvedValueOnce(JSON.stringify({ quantities: [{ eventId, quantity, matched: [0] }] }));
    expect(await run('--dynamic', '--apply', '--question', 'How many jobs were processed in total?'))
      .toMatchObject({ count: quantity === 2 ? null : 1000 });
  }
});

it('still totals conversational sources when a turn has no tool results', async () => {
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
    { role: 'user', text: 'Atlas completed 14 jobs.' },
    { role: 'assistant', text: 'Hera completed 3 jobs.' },
  ] });
  const events = readArchivedTurn(store.db, scope()).events;
  observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'jobs' }))
    .mockResolvedValueOnce(JSON.stringify({ findings: events.map(({ eventId, text }) => ({
      text, evidence: [{ eventId, quote: text }], sourceObservationIds: [],
    })) }))
    .mockResolvedValueOnce(JSON.stringify({ quantities: events.map(({ eventId }, i) => ({
      eventId, quantity: [14, 3][i], matched: [i],
    })) }));
  expect(await run('--dynamic', '--apply', '--question', 'How many jobs were completed?'))
    .toMatchObject({ count: 17, matched: [0, 1] });
});

it('derives sums and citations from one partition of sources, requiring support for every exclusion', async () => {
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
    { role: 'tool_result', text: 'Atlas processed 14 jobs.' },
    { role: 'tool_result', text: 'Hera was excluded from the run.' },
  ] });
  const events = readArchivedTurn(store.db, scope()).events;
  const findings = events.map(({ eventId, text }) => ({
    text, evidence: [{ eventId, quote: text }], sourceObservationIds: [],
  }));
  args.push('--dynamic', '--apply', '--question', 'How many jobs were processed?');
  const a = { eventId: events[0].eventId, quantity: 14, matched: [0] };
  const b = { eventId: events[1].eventId, quantity: null, matched: [1], qualifier: 'excluded from the run' };
  const ask = (response: object) => {
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'jobs' }))
      .mockResolvedValueOnce(JSON.stringify({ findings }))
      .mockResolvedValueOnce(JSON.stringify(response));
    return run();
  };
  expect(await ask({ quantities: [a, b] })).toMatchObject({
    count: 14, answer: 'Total jobs = 14', quantities: [a, b], matched: [0, 1],
  });
  const schema = observe.mock.calls[2][2] as { properties: object };
  expect(Object.keys(schema.properties)).toEqual(['quantities']);
  for (const response of [
    { quantities: [] },
    { quantities: [a, a, b] },
    { quantities: [a, { ...b, qualifier: 'invented' }] },
    { quantities: [a, { ...b, matched: [0] }] },
    { quantities: [a, { ...b, matched: [99] }] },
    { quantities: [a, { ...b, eventId: 999 }] },
    { quantities: [{ ...a, quantity: null, qualifier: 'Atlas' }, b] },
    { quantities: [a, b], answer: null, matched: [], excludedEventIds: [a.eventId] },
    { quantities: [a, b], answer: 'A total', matched: [0, 1], excludedEventIds: [a.eventId] },
  ]) {
    expect(await ask(response)).toMatchObject({ answer: null, count: null, matched: [] });
  }
  await expect(ask({ quantities: [a, b], extra: true })).rejects.toThrow('invalid observation plan or answer');
});

it('cannot exclude a positive quantity by quoting part or all of its own finding', async () => {
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
    { role: 'tool_result', text: '11 workers restarted.' },
    { role: 'tool_result', text: '13 workers restarted.' },
  ] });
  const events = readArchivedTurn(store.db, scope()).events;
  const findings = events.map(({ eventId, text }) => ({
    text, evidence: [{ eventId, quote: text }], sourceObservationIds: [],
  }));
  for (const qualifier of ['w', '13', 'workers', 'workers restarted', '13 workers restarted.']) {
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'workers' }))
      .mockResolvedValueOnce(JSON.stringify({ findings }))
      .mockResolvedValueOnce(JSON.stringify({ quantities: [
        { eventId: events[0].eventId, quantity: 11, matched: [0] },
        { eventId: events[1].eventId, quantity: null, matched: [1], qualifier },
      ] }));
    expect(await run('--dynamic', '--apply', '--question', 'How many workers restarted in total?'))
      .toMatchObject({ answer: null, count: null, matched: [] });
  }
});

it('allows a trailing pronoun in an action finding but never uses it as a verified quantity', async () => {
  const quote = '2 candidate builds were available. No selection was recorded.';
  saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [{ role: 'tool_result', text: quote }] });
  const { eventId } = readArchivedTurn(store.db, scope()).events[0];
  const text = 'The log mentions builds without saying the operator selected one.';
  args.push('--dynamic', '--apply', '--save', '--question');
  const generate = (claim: string, sumUnit: string | null) => {
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit, revisitEventIds: [] }))
      .mockResolvedValueOnce(JSON.stringify({ findings: [{
        text: claim, evidence: [{ eventId, quote }], sourceObservationIds: [],
      }] }));
  };
  for (const claim of ['Selected one build.', 'Selected 1.', 'Selected three.']) {
    generate(claim, null);
    expect(await run('What was selected?')).toMatchObject({ findings: [], coverageComplete: false });
  }
  generate(text, null);
  observe.mockResolvedValueOnce(JSON.stringify({ answer: text, matched: [0] }));
  expect(await run('What was selected?')).toMatchObject({ answer: text, coverageComplete: true });
  generate(text, 'builds');
  expect(await run('How many builds were selected?')).toMatchObject({
    answer: null, count: null, reusedIds: [], revisitedEventIds: [eventId], findings: [],
  });
  expect(readArchivedTurn(store.db, scope()).metaObservations).toHaveLength(1);
});

it('accepts a numbered exclusion but not a negated exclusion or an adjective describing a counted group', async () => {
  for (const [text, qualifier, count] of [
    ['Attempt 2 was excluded from the run.', 'excluded from the run', 14],
    ['api.prod was excluded from the run.', 'excluded from the run', 14],
    ['"api.prod" was excluded from the run.', 'was excluded', 14],
    ['apps/backend/production has been excluded from the run.', 'excluded from the run', 14],
    ['The production build for the primary European tenant was excluded from the run.', 'excluded from the run', 14],
    ['api.prod was not excluded from the run.', 'excluded from the run', null],
    ['"api.prod" was never excluded from the run.', 'excluded from the run', null],
    ['apps/backend/production might have been excluded from the run.', 'excluded from the run', null],
    ['Hera was excluded from the run because no workers were available.', 'excluded from the run', 14],
    ['Atlas had no failures, but Hera was excluded from the run.', 'excluded from the run', 14],
    ['Atlas reported no delayed jobs, but Hera was excluded from the run.', 'was excluded', 14],
    ['Hera was never actually excluded from the run.', 'excluded from the run', null],
    ['Hera was not, in fact, ever excluded from the run.', 'excluded from the run', null],
    ['Hera was not (as reported) excluded from the run.', 'excluded from the run', null],
    ['Hera was not delayed and excluded from the run.', 'excluded from the run', null],
    ['Hera was not\nexcluded from the run.', 'excluded from the run', null],
    ['Hera wasn’t ever excluded from the run.', 'excluded from the run', null],
    ['No attempt was excluded from the run.', 'excluded from the run', null],
    ['Hera might have been excluded from the run.', 'excluded from the run', null],
    ['Hera was excluded from the run if the deadline passed.', 'excluded from the run', null],
    ['Was Hera excluded from the run?', 'excluded from the run', null],
    ['Hera counted workers excluded from the run.', 'excluded from the run', null],
    ['Attempt 2 was not excluded from the run.', 'excluded from the run', null],
    ['Attempt 2 was not, in fact, excluded from the run.', 'excluded from the run', null],
    ['Attempt 2 processed 8 excluded jobs.', 'excluded jobs', null],
    ['Hera was excluded from the run after processing thirty jobs.', 'excluded from the run', null],
  ] as const) {
    saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
      { role: 'tool_result', text: 'Atlas processed 14 jobs.' },
      { role: 'tool_result', text },
    ] });
    const events = readArchivedTurn(store.db, scope()).events;
    const findings = events.map(({ eventId, text }) => ({
      text, evidence: [{ eventId, quote: text }], sourceObservationIds: [],
    }));
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'jobs' }))
      .mockResolvedValueOnce(JSON.stringify({ findings }))
      .mockResolvedValueOnce(JSON.stringify({ quantities: [
        { eventId: events[0].eventId, quantity: 14, matched: [0] },
        { eventId: events[1].eventId, quantity: null, matched: [1], qualifier },
      ] }));
    expect(await run('--dynamic', '--apply', '--question', 'How many jobs were processed?')).toMatchObject({ count });
  }
});

it('uses scoped title hints only for ordinary synthesis and withholds uncited prose', async () => {
  const { eventId } = readArchivedTurn(store.db, scope()).events[2];
  store.storeObservation('memory-builds', 'builds', {
    title: 'Deployment West', type: 'discovery', subtitle: null, narrative: null, facts: ['Planning hint only'],
    concepts: [], files_read: [], files_modified: [],
  }, 1);
  saveMetaObservation(store.db, { projects: ['builds'], text: 'Connection failure',
    sourceEventIds: [eventId], sourceObservationIds: [] });
  observe.mockResolvedValueOnce(JSON.stringify({ ...plan, revisitEventIds: [] }))
    .mockResolvedValueOnce(JSON.stringify({ matched: [], answer: 'No supporting evidence' }));
  const question = 'Which deployment failed?';
  expect(await run('--question', question, '--dynamic', '--apply'))
    .toMatchObject({ answer: null, matched: [], revisitedEventIds: [] });
  const [system, data, format] = observe.mock.calls[1];
  expect(system).toContain('locator hints only');
  expect(format).toMatchObject({ properties: { answer: { type: 'string' } } });
  expect(JSON.parse(data)).toEqual({ question, candidates: [{
    index: 0, text: 'Connection failure', sourceEventIds: [eventId], evidence: [], sourceTitles: ['Deployment West'],
  }] });
});

it('never discards completed work when a different subject in the same event was excluded', async () => {
  const positive = 'Atlas processed 13 jobs.';
  const excluded = 'Hera was excluded from the run.';
  const mixed = positive + ' ' + excluded;
  for (const [original, notes, quantity, expected] of [
    [mixed, [mixed], null, null],
    [mixed, [excluded], null, null],
    [mixed, [excluded, positive], null, null],
    [excluded + ' ' + positive, [excluded], null, null],
    ['Atlas completed 13 jobs, but ' + excluded, [excluded], null, null],
    [mixed, [positive, excluded], 13, 27],
  ] as const) {
    saveArchivedTurn(store.db, { sessionDbId, promptNumber: 1, events: [
      { role: 'tool_result', text: 'West processed 14 jobs.' },
      { role: 'tool_result', text: original },
    ] });
    const [west, other] = readArchivedTurn(store.db, scope()).events;
    const findings = [west.text, ...notes].map((text, i) => ({
      text, evidence: [{ eventId: i === 0 ? west.eventId : other.eventId, quote: text }], sourceObservationIds: [],
    }));
    observe.mockResolvedValueOnce(JSON.stringify({ ...plan, sumUnit: 'jobs' }))
      .mockResolvedValueOnce(JSON.stringify({ findings }))
      .mockResolvedValueOnce(JSON.stringify({ quantities: [
        { eventId: west.eventId, quantity: 14, matched: [0] },
        { eventId: other.eventId, quantity, matched: [1], ...(quantity === null && { qualifier: 'excluded from the run' }) },
      ] }));
    expect(await run('--dynamic', '--apply', '--question', 'How many jobs were processed?')).toMatchObject({ count: expected });
  }
});

it('refuses to apply without the configured observer, and the CLI sends an applied replay to the worker', async () => {
  await expect(dreamFromArchive([...args, '--apply'], { dbPath, settingsPath })).rejects.toThrow('Claude-Mem observer');
  const request = mock(async (_path: string, _init: any) => new Response(JSON.stringify({ preview: false, calls: 1, findings: [] }), { status: 200 }));
  const write = process.stdout.write;
  process.stdout.write = (() => true) as typeof process.stdout.write;
  try {
    const local = { dbPath, settingsPath, workerSettingsPath: settingsPath, checkoutPath: dir, request: request as any, resolveWorkerBaseUrl: () => 'http://127.0.0.1:37777' };
    expect(await runObserverDream([...args, '--apply'], local)).toBe(0);
    // A remote worker never receives the question or the checkout path.
    const stderr = process.stderr.write;
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      expect(await runObserverDream([...args, '--apply'], { ...local, resolveWorkerBaseUrl: () => 'https://worker.example.com' })).toBe(1);
      // A worker URL in the worker's own settings file counts too, even when it is a loopback forward.
      const workerSettings = join(dir, 'worker-settings.json');
      writeFileSync(workerSettings, JSON.stringify({ CLAUDE_MEM_WORKER_URL: 'http://127.0.0.1:9999' }));
      expect(await runObserverDream([...args, '--apply'], { ...local, workerSettingsPath: workerSettings })).toBe(1);
    } finally {
      process.stderr.write = stderr;
    }
  } finally {
    process.stdout.write = write;
  }
  expect(request).toHaveBeenCalledTimes(1);
  const [path, init] = request.mock.calls[0];
  expect(path).toBe('/api/transcript/dream');
  expect(JSON.parse(init.body)).toEqual({ args: [...args, '--apply'], checkoutPath: dir });
  // An Ollama model name is no longer an option: the observer's model comes from settings.
  await expect(dreamFromArchive([...args, '--model', 'llama3'], { dbPath, settingsPath })).rejects.toThrow('Usage');
});

it('applies through the configured observer, within its off switch and quota cooldown', async () => {
  const calls: any[] = [];
  let health: any = null;
  let enabled = 'true';
  const configured = async (input: any) => {
    calls.push(input);
    return { text: 'Found:\n```json\n' + JSON.stringify([finding()]) + '\n```', model: 'observer-model', usage: { inputTokens: 9, outputTokens: 3 } };
  };
  const factory = replayObserver({
    db: () => store.db, configured: () => configured, readHealth: () => health,
    settings: () => ({ CLAUDE_MEM_OBSERVER_ENABLED: enabled }) as any, now: () => 1_000,
  });
  const result = await dreamFromArchive([...args, '--apply'], { dbPath, settingsPath, observer: factory });
  expect(result).toMatchObject({ preview: false, calls: 1, model: 'observer-model' });
  expect((result as any).findings).toHaveLength(1);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ sessionDbId, contentSessionId: 'build-session', project: 'builds', promptNumber: 1, purpose: 'history_replay' });
  health = { quotaCooldown: { until: 2_000 } };
  await expect(dreamFromArchive([...args, '--apply'], { dbPath, settingsPath, observer: factory })).rejects.toThrow('quota');
  health = null;
  enabled = 'false';
  await expect(dreamFromArchive([...args, '--apply'], { dbPath, settingsPath, observer: factory })).rejects.toThrow('turned off');
  expect(calls).toHaveLength(1);
});

it('reads the JSON out of a hosted observer reply', () => {
  expect(replayJson('[]')).toBe('[]');
  expect(replayJson('```json\n{"findings":[]}\n```')).toBe('{"findings":[]}');
  expect(replayJson('Sure. {"answer":"x","matched":[0]} Done.')).toBe('{"answer":"x","matched":[0]}');
  expect(replayJson('{"findings":[]}\nThat is all I found.')).toBe('{"findings":[]}');
  expect(replayJson('no json here')).toBe('no json here');
});
