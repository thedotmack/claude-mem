// SPDX-License-Identifier: Apache-2.0
// The primed sessions behind the fork path: one job at a time, a debounce
// after writes, a head swapped only after its turn finished, nothing run when
// top of mind may not run or the corpus is empty, and one head per key.
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SessionStore } from '../../../src/services/sqlite/SessionStore.js';
import { markTopOfMind } from '../../../src/services/top-of-mind/top-of-mind.js';
import { TOP_OF_MIND_CORPUS_MAX_TOKENS, corpusTokens, readCorpusState } from '../../../src/services/top-of-mind/corpus.js';
import {
  TOP_OF_MIND_CORPUS_BACKOFF_MAX_MS, TOP_OF_MIND_CORPUS_BACKOFF_MIN_MS, TopOfMindCorpusService, corpusSessionKeyId, type TopOfMindCorpusSessionKey,
} from '../../../src/services/top-of-mind/corpus-session.js';

const KEY: TopOfMindCorpusSessionKey = {
  profile: '', configDir: '/cfg/a', cwd: '/observer-sessions', model: 'haiku', thinking: '{"type":"disabled"}', systemHash: 'h', ttl: '1h',
};

describe('TopOfMindCorpusService', () => {
  let dir: string;
  let store: SessionStore;
  let turns: Array<{ prompt: string; resume?: string }>;
  let mayRun: boolean;
  let service: TopOfMindCorpusService;
  let release: (() => void) | null;

  const runTurn = async (input: { prompt: string; resume?: string }) => {
    turns.push(input);
    if (release === null) await new Promise<void>(resolve => { release = resolve; });
    return { sessionId: `session-${turns.length}`, cacheWriteTokens: 100 };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'tom-corpus-session-'));
    store = new SessionStore(':memory:', { syncOpsEnabled: false });
    store.setLocalSyncDeviceId('device-a');
    turns = [];
    mayRun = true;
    release = () => {};
    service = new TopOfMindCorpusService({
      db: () => store.db, localDeviceId: () => 'device-a', path: join(dir, 'corpus.json'), mayRun: () => mayRun, extendDebounceMs: 30,
    });
  });
  afterEach(() => {
    service.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('primes once with the whole corpus, then extends the head with only the new entries', async () => {
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan it' });
    service.requestPrime({ key: KEY, runTurn });
    await service.runNow();
    expect(turns).toHaveLength(1);
    expect(turns[0].resume).toBeUndefined();
    expect(turns[0].prompt).toContain('top-of-mind:plan');
    expect(turns[0].prompt).toEndWith('Reply OK.');
    expect(service.freshHead(KEY)?.sessionId).toBe('session-1');

    markTopOfMind(store, { kind: 'how', node: 'build', text: 'build it' });
    expect(service.hasUnread()).toBe(true);
    await service.runNow();
    expect(turns).toHaveLength(2);
    expect(turns[1].resume).toBe('session-1');
    expect(turns[1].prompt).toContain('top-of-mind:build');
    expect(turns[1].prompt).not.toContain('top-of-mind:plan');
    expect(service.freshHead(KEY)?.sessionId).toBe('session-2');
    // The head is on disk, so a restart forks from it.
    expect(readCorpusState(join(dir, 'corpus.json')).heads[corpusSessionKeyId(KEY)].sessionId).toBe('session-2');
  });

  it('runs one job at a time and swaps the head only when its turn has finished', async () => {
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan it' });
    release = null;
    service.requestPrime({ key: KEY, runTurn });
    const first = service.runNow();
    const second = service.runNow();
    for (let i = 0; i < 100 && turns.length === 0; i++) await Bun.sleep(2);
    expect(turns).toHaveLength(1);
    expect(service.freshHead(KEY)).toBeNull();
    const unblock = release as unknown as () => void;
    release = () => {};
    unblock();
    await Promise.all([first, second]);
    expect(turns).toHaveLength(1);
    expect(service.freshHead(KEY)?.sessionId).toBe('session-1');
  });

  it('waits out the debounce after a write before it syncs', async () => {
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan it' });
    service.noteWrite();
    expect(service.current().entries).toHaveLength(0);
    for (let i = 0; i < 100 && service.current().entries.length === 0; i++) await Bun.sleep(5);
    expect(service.current().entries).toHaveLength(1);
  });

  it('runs no turn while top of mind may not run, or with an empty corpus', async () => {
    service.requestPrime({ key: KEY, runTurn });
    await service.runNow();
    expect(turns).toHaveLength(0);
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan it' });
    mayRun = false;
    await service.runNow();
    expect(turns).toHaveLength(0);
    expect(service.current().entries).toHaveLength(1);
  });

  it('primes no head while its provider is held, and primes it once the hold ends', async () => {
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan it' });
    let held = true;
    service.requestPrime({ key: KEY, runTurn, mayRun: () => !held });
    await service.runNow();
    expect(turns).toHaveLength(0);
    expect(service.freshHead(KEY)).toBeNull();
    held = false;
    await service.runNow();
    expect(turns).toHaveLength(1);
  });

  it('keeps one head per key: another config folder or cwd has none', async () => {
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan it' });
    service.requestPrime({ key: KEY, runTurn });
    await service.runNow();
    expect(service.freshHead(KEY)).not.toBeNull();
    expect(service.freshHead({ ...KEY, configDir: '/cfg/b' })).toBeNull();
    expect(service.freshHead({ ...KEY, cwd: '/elsewhere' })).toBeNull();
    expect(corpusSessionKeyId(KEY)).not.toBe(corpusSessionKeyId({ ...KEY, model: 'sonnet' }));
  });

  it('primes a live corpus past 25,000 tokens once, not again on every later job', async () => {
    for (let n = 0; n < 16; n++) {
      markTopOfMind(store, { kind: 'how', node: `job-${n}`, text: `job ${n}`, narrative: `${'step '.repeat(1_590)}${n}` });
    }
    service.requestPrime({ key: KEY, runTurn });
    await service.runNow();
    expect(corpusTokens(service.current()).total).toBeGreaterThan(TOP_OF_MIND_CORPUS_MAX_TOKENS);
    expect(corpusTokens(service.current()).dead).toBe(0);
    await service.runNow();
    service.requestPrime({ key: KEY, runTurn });
    await service.runNow();
    expect(turns).toHaveLength(1);
    expect(service.freshHead(KEY)?.sessionId).toBe('session-1');
  });

  it('waits after a failed turn, doubling to an hour, and clears the wait on success', async () => {
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan it' });
    let clock = 1_000_000;
    let fail = true;
    let calls = 0;
    const timed = new TopOfMindCorpusService({
      db: () => store.db, localDeviceId: () => 'device-a', path: join(dir, 'timed.json'), now: () => clock,
    });
    const flaky = async () => {
      calls++;
      if (fail) throw new Error('provider refused');
      return { sessionId: `ok-${calls}` };
    };
    timed.requestPrime({ key: KEY, runTurn: flaky });
    await timed.runNow();
    expect(calls).toBe(1);
    timed.requestPrime({ key: KEY, runTurn: flaky });
    await timed.runNow();
    expect(calls).toBe(1);
    clock += TOP_OF_MIND_CORPUS_BACKOFF_MIN_MS;
    await timed.runNow();
    expect(calls).toBe(2);
    // Second failure in a row: twice the wait.
    clock += TOP_OF_MIND_CORPUS_BACKOFF_MIN_MS;
    await timed.runNow();
    expect(calls).toBe(2);
    clock += TOP_OF_MIND_CORPUS_BACKOFF_MIN_MS;
    await timed.runNow();
    expect(calls).toBe(3);
    // Many failures never wait past the cap.
    for (let n = 0; n < 10; n++) {
      clock += TOP_OF_MIND_CORPUS_BACKOFF_MAX_MS;
      await timed.runNow();
    }
    expect(calls).toBe(13);
    fail = false;
    clock += TOP_OF_MIND_CORPUS_BACKOFF_MAX_MS;
    await timed.runNow();
    expect(calls).toBe(14);
    expect(timed.freshHead(KEY)?.sessionId).toBe('ok-14');
    // A success clears the wait: the next failure waits one minute again.
    fail = true;
    timed.markStale(KEY);
    await timed.runNow();
    expect(calls).toBe(15);
    clock += TOP_OF_MIND_CORPUS_BACKOFF_MIN_MS;
    await timed.runNow();
    expect(calls).toBe(16);
    timed.stop();
  });

  it('primes again after a head could not be resumed', async () => {
    markTopOfMind(store, { kind: 'how', node: 'plan', text: 'plan it' });
    service.requestPrime({ key: KEY, runTurn });
    await service.runNow();
    service.markStale(KEY);
    expect(service.freshHead(KEY)).toBeNull();
    await service.runNow();
    expect(turns.map(turn => turn.resume)).toEqual([undefined, undefined]);
    expect(service.freshHead(KEY)?.sessionId).toBe('session-2');
  });
});
