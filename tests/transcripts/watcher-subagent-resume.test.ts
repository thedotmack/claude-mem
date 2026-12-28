import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { zstdCompressSync } from 'node:zlib';
import type { TranscriptSchema, WatchTarget } from '../../src/services/transcripts/types.js';
import { CODEX_SUBAGENT_SOURCE } from '../../src/services/transcripts/config.js';
import { loadWatchState } from '../../src/services/transcripts/state.js';
import * as realSessionInit from '../../src/cli/handlers/session-init.js';
import * as realIngest from '../../src/services/worker/http/shared.js';
import * as realProjectName from '../../src/utils/project-name.js';
import * as realWorkerUtils from '../../src/shared/worker-utils.js';

// R4-12: Codex marks a subagent rollout only on its first (session_meta) line.
// A tail that resumes past it (a worker restart, or startAtEnd on a rollout
// already running at startup) never read the marker, so the subagent-only
// watch dropped the rest of the rollout.

const realSessionInitSnapshot = { ...realSessionInit };
const realIngestSnapshot = { ...realIngest };
const realProjectNameSnapshot = { ...realProjectName };
const realWorkerUtilsSnapshot = { ...realWorkerUtils };

afterAll(() => {
  mock.module('../../src/cli/handlers/session-init.js', () => realSessionInitSnapshot);
  mock.module('../../src/services/worker/http/shared.js', () => realIngestSnapshot);
  mock.module('../../src/utils/project-name.js', () => realProjectNameSnapshot);
  mock.module('../../src/shared/worker-utils.js', () => realWorkerUtilsSnapshot);
});

const prompts: string[] = [];
const commands: unknown[] = [];
const cwds: string[] = [];
const observations: { toolUseId?: string; cwd: string }[] = [];

const fakeSessionInit = async (input: { prompt: string; cwd: string }) => {
  prompts.push(input.prompt);
  cwds.push(input.cwd);
  return { continue: true, suppressOutput: true };
};
mock.module('../../src/cli/handlers/session-init.js', () => ({
  sessionInitHandler: { execute: fakeSessionInit },
  recordSessionPrompt: fakeSessionInit,
}));
mock.module('../../src/services/worker/http/shared.js', () => ({
  ingestObservation: async (payload: { toolInput: unknown; toolUseId?: string; cwd: string }) => {
    commands.push(payload.toolInput);
    observations.push({ toolUseId: payload.toolUseId, cwd: payload.cwd });
    return { ok: true };
  },
}));
mock.module('../../src/utils/project-name.js', () => ({
  getProjectContext: () => ({ primary: 'repo', parent: null, isWorktree: false, allProjects: ['repo'] }),
}));
mock.module('../../src/shared/worker-utils.js', () => ({
  ...realWorkerUtilsSnapshot,
  ensureWorkerRunning: async () => false,
}));

import { logger } from '../../src/utils/logger.js';
import { TranscriptWatcher } from '../../src/services/transcripts/watcher.js';

const SESSION_ID = '01a0f592-bd36-7311-9d49-62ebfe754e30';

const schema: TranscriptSchema = JSON.parse(readFileSync(join(import.meta.dir, '../../docs/transcript-watch.example.json'), 'utf8')).schemas.codex;

const line = (entry: object) => `${JSON.stringify({ timestamp: new Date().toISOString(), ...entry })}\n`;
const meta = (source: unknown, cwd?: string) => line({ type: 'session_meta', payload: { id: SESSION_ID, cwd, source } });
const user = (text: string) => line({ type: 'response_item', payload: { type: 'message', role: 'user', content: [{ text }] } });
const exec = (command: string) => line({ type: 'event_msg', payload: { type: 'exec_command_end', command, aggregated_output: 'ok' } });
const turn = (cwd: string) => line({ type: 'turn_context', payload: { cwd } });
const call = (id: string, cmd = 'pwd') => line({ type: 'response_item', payload: {
  type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd }), call_id: id,
} });
const result = (id: string) => line({ type: 'response_item', payload: { type: 'function_call_output', call_id: id, output: 'ok' } });

const SUBAGENT = { subagent: { thread_spawn: { parent_thread_id: 'parent', depth: 1 } } };

describe('a resumed subagent-only tail learns the marker from the first line', () => {
  let tmpRoot: string;
  let rolloutCwd: string;
  let filePath: string;
  let statePath: string;
  let watcher: TranscriptWatcher;
  let loggerSpies: ReturnType<typeof spyOn>[] = [];

  beforeEach(() => {
    prompts.length = 0;
    commands.length = 0;
    cwds.length = 0;
    observations.length = 0;
    tmpRoot = join(tmpdir(), `claude-mem-subagent-resume-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    rolloutCwd = join(tmpRoot, 'repo');
    mkdirSync(rolloutCwd, { recursive: true });
    filePath = join(tmpRoot, `rollout-2026-09-30T20-47-09-${SESSION_ID}.jsonl`);
    statePath = join(tmpRoot, 'state.json');
    loggerSpies = (['info', 'debug', 'warn', 'error'] as const)
      .map(level => spyOn(logger, level).mockImplementation(() => {}));
  });

  afterEach(() => {
    watcher?.stop();
    loggerSpies.forEach(spy => spy.mockRestore());
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  async function startWatcher(startAtEnd = true) {
    const watch: WatchTarget = {
      name: 'codex',
      path: filePath,
      schema,
      startAtEnd,
      subagentOnly: true,
      subagentSource: CODEX_SUBAGENT_SOURCE,
    };
    watcher = new TranscriptWatcher({ version: 1, watches: [watch] }, statePath);
    await watcher.start();
  }

  async function checkpoint() {
    const size = statSync(filePath).size;
    const deadline = Date.now() + 3000;
    let saved = loadWatchState(statePath);
    while (saved.offsets[filePath] !== size && Date.now() < deadline) {
      // A file-change event can arrive late or not at all; read without waiting for one.
      (watcher as any).tailers.get(filePath)?.poke();
      await Bun.sleep(10);
      saved = loadWatchState(statePath);
    }
    expect(saved.offsets[filePath]).toBe(size);
    return saved;
  }

  for (const mode of ['continuous', 'restart', 'zstd restart']) {
    it(`keeps a delayed result in the directory of its call after a turn changes directory (${mode})`, async () => {
      const alpha = join(tmpRoot, 'alpha');
      const beta = join(tmpRoot, 'beta');
      const compressed = mode === 'zstd restart';
      if (compressed) filePath += '.zstd';
      const encode = (text: string) => compressed ? zstdCompressSync(Buffer.from(text)) : text;
      await startWatcher();
      const large = call('large', 'x'.repeat(70 * 1024));
      writeFileSync(filePath, encode(meta(SUBAGENT, alpha) + call('old') + large + turn(beta) + call('current')));
      const saved = await checkpoint();
      expect(saved.cwds?.[filePath]).toBe(beta);
      expect(saved.pendingTools?.[filePath]?.[`codex:${SESSION_ID}`]?.large?.toolInput).toBeUndefined();
      if (mode !== 'continuous') {
        watcher.stop();
        await startWatcher();
      }
      appendFileSync(filePath, encode(result('current') + result('old') + result('large') + call('next') + result('next')));
      expect((await checkpoint()).cwds?.[filePath]).toBe(beta);
      expect(observations).toEqual([
        { toolUseId: 'current', cwd: beta },
        { toolUseId: 'old', cwd: alpha },
        { toolUseId: 'large', cwd: alpha },
        { toolUseId: 'next', cwd: beta },
      ]);
    });

    it(`keeps the latest turn directory for pending and new tool calls (${mode})`, async () => {
      const alpha = join(tmpRoot, 'alpha');
      const beta = join(tmpRoot, 'beta');
      const gamma = join(tmpRoot, 'gamma');
      const compressed = mode === 'zstd restart';
      if (compressed) filePath += '.zstd';
      const encode = (text: string) => compressed ? zstdCompressSync(Buffer.from(text)) : text;
      await startWatcher();
      writeFileSync(filePath, encode(meta(SUBAGENT, alpha) + turn(beta) + call('before')));
      const saved = await checkpoint();
      expect(saved.cwds?.[filePath]).toBe(beta);
      expect(saved.pendingTools?.[filePath]?.[`codex:${SESSION_ID}`]?.before?.toolName).toBe('exec_command');
      expect(observations).toEqual([]);

      if (mode !== 'continuous') {
        watcher.stop();
        await startWatcher();
      }
      appendFileSync(filePath, encode(result('before') + call('after') + result('after')));
      const resumed = await checkpoint();
      const expected = [{ toolUseId: 'before', cwd: beta }, { toolUseId: 'after', cwd: beta }];
      expect(observations).toEqual(expected);
      expect(resumed.cwds?.[filePath]).toBe(beta);

      appendFileSync(filePath, encode(turn(gamma) + call('later') + result('later')));
      expect((await checkpoint()).cwds?.[filePath]).toBe(gamma);
      expect(observations).toEqual([...expected, { toolUseId: 'later', cwd: gamma }]);
    });
  }

  for (const reset of ['replacement', 'truncation']) {
    it(`forgets the old directory and pending call after ${reset} during downtime`, async () => {
      await startWatcher();
      writeFileSync(filePath, meta(SUBAGENT, rolloutCwd) + turn(join(tmpRoot, 'beta')) + call('before'));
      const saved = await checkpoint();
      expect(saved.cwds?.[filePath]).toBe(join(tmpRoot, 'beta'));
      expect(saved.pendingTools?.[filePath]?.[`codex:${SESSION_ID}`]?.before?.toolName).toBe('exec_command');
      watcher.stop();

      if (reset === 'replacement') {
        const replacement = join(tmpRoot, 'replacement');
        writeFileSync(replacement, meta(SUBAGENT) + exec('x'.repeat(saved.offsets[filePath])));
        expect(statSync(replacement).size).toBeGreaterThan(saved.offsets[filePath]);
        renameSync(replacement, filePath);
      } else {
        writeFileSync(filePath, meta(SUBAGENT));
        expect(statSync(filePath).size).toBeLessThan(saved.offsets[filePath]);
      }
      await startWatcher();
      expect((await checkpoint()).cwds?.[filePath]).toBeUndefined();
      appendFileSync(filePath, turn(rolloutCwd) + result('before') + call('fresh') + result('fresh'));
      expect((await checkpoint()).cwds?.[filePath]).toBe(rolloutCwd);
      expect(observations).toEqual([{ toolUseId: 'fresh', cwd: rolloutCwd }]);
    });
  }

  it.each(['current', 'legacy'])('uses a changed header without replaying the unchanged tail (%s state)', async version => {
    const original = meta(SUBAGENT, '/first') + exec('x'.repeat(4096));
    await startWatcher();
    writeFileSync(filePath, original);
    const saved = await checkpoint();
    expect(saved.cwds?.[filePath]).toBe('/first');
    expect(observations).toHaveLength(1);
    watcher.stop();
    if (version === 'legacy') {
      delete saved.headerFingerprints;
      delete saved.checkpointFingerprints;
      writeFileSync(statePath, JSON.stringify(saved));
    }

    const replacement = join(tmpRoot, 'replacement');
    writeFileSync(replacement, original.replace('/first', '/other'));
    renameSync(replacement, filePath);
    await startWatcher();
    appendFileSync(filePath, call('fresh') + result('fresh'));
    expect((await checkpoint()).cwds?.[filePath]).toBe('/other');
    expect(observations).toEqual([{ toolUseId: undefined, cwd: '/first' }, { toolUseId: 'fresh', cwd: '/other' }]);
  });

  async function resumeAndAppend(startAtEnd = true): Promise<void> {
    await startWatcher(startAtEnd);
    appendFileSync(filePath, user('live follow-up') + exec('live-cmd'), 'utf8');
    await checkpoint();
  }

  it('captures the live turns of a subagent rollout already running at startup', async () => {
    writeFileSync(filePath, meta(SUBAGENT, rolloutCwd) + user('historical task') + exec('historical-cmd'), 'utf8');
    await resumeAndAppend();

    expect(prompts).toEqual(['live follow-up']);
    expect(commands).toEqual(['live-cmd']);
    // The first line also restores the rollout's cwd, so the turn is filed
    // under its own project rather than the watcher's working directory.
    expect(cwds).toEqual([rolloutCwd]);
  });

  it('captures a subagent rollout resumed from a saved offset after a restart', async () => {
    writeFileSync(filePath, meta(SUBAGENT, rolloutCwd) + user('first task') + exec('first-cmd'), 'utf8');
    writeFileSync(statePath, JSON.stringify({ offsets: { [filePath]: statSync(filePath).size } }), 'utf8');
    await resumeAndAppend(false);

    expect(prompts).toEqual(['live follow-up']);
    expect(commands).toEqual(['live-cmd']);
    expect(cwds).toEqual([rolloutCwd]);
  });

  it('uses the header directory when startAtEnd discards an invalid offset', async () => {
    writeFileSync(filePath, meta(SUBAGENT, rolloutCwd) + exec('historical-cmd'));
    writeFileSync(statePath, JSON.stringify({ offsets: { [filePath]: -1 }, cwds: { [filePath]: '/stale' } }));
    await resumeAndAppend();

    expect(commands).toEqual(['live-cmd']);
    expect(cwds).toEqual([rolloutCwd]);
  });

  it('uses the header directory when the session differs from the filename', async () => {
    filePath = join(tmpRoot, 'rollout-01a0f592-bd36-7311-9d49-62ebfe754e31.jsonl');
    writeFileSync(filePath, meta(SUBAGENT, rolloutCwd) + exec('historical-cmd'));
    writeFileSync(statePath, JSON.stringify({ offsets: { [filePath]: statSync(filePath).size }, cwds: { [filePath]: '/stale' } }));
    await resumeAndAppend();

    expect(commands).toEqual(['live-cmd']);
    expect(cwds).toEqual([rolloutCwd]);
  });

  it('still suppresses a resumed top-level rollout', async () => {
    writeFileSync(filePath, meta('cli', rolloutCwd) + user('historical task'), 'utf8');
    writeFileSync(statePath, JSON.stringify({ offsets: { [filePath]: statSync(filePath).size }, cwds: { [filePath]: rolloutCwd } }));
    await resumeAndAppend();

    expect(prompts).toEqual([]);
    expect(commands).toEqual([]);
  });
});
