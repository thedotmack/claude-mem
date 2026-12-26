import { afterEach, beforeEach, expect, it, spyOn } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import * as sessionInit from '../../src/cli/handlers/session-init.js';
import * as ingest from '../../src/services/worker/http/shared.js';
import { TranscriptWatcher } from '../../src/services/transcripts/watcher.js';
import { loadWatchState, saveWatchState } from '../../src/services/transcripts/state.js';
import type { TranscriptSchema } from '../../src/services/transcripts/types.js';

const schema: TranscriptSchema = JSON.parse(readFileSync(join(import.meta.dir, '../../docs/transcript-watch.example.json'), 'utf8')).schemas.codex;
const child = '00000000-0000-4000-8000-000000000001';
const parent = '00000000-0000-4000-8000-000000000002';
const line = (type: string, payload: object) => JSON.stringify({ type, payload }) + '\n';
const header = line('session_meta', { id: child, cwd: '/child', forked_from_id: parent });
const settings = (thread_id: string) => line('event_msg', { type: 'thread_settings_applied', thread_id });
const prompt = (text: string) => line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const call = (call_id: string) => line('response_item', { type: 'function_call', name: 'exec_command', arguments: '{"cmd":"pwd"}', call_id });
const result = (call_id: string) => line('response_item', { type: 'function_call_output', call_id, output: 'ok' });
const tool = (id: string) => call(id) + result(id);
const end = line('event_msg', { type: 'task_complete' });
const copy = line('session_meta', { id: parent, cwd: '/parent' }) + line('turn_context', { cwd: '/parent' })
  + settings(parent) + prompt('old') + tool('before') + end;
const fresh = line('event_msg', { type: 'task_started', turn_id: 'next' }) + prompt('new') + tool('after') + end;

let root: string;
let file: string;
let watcher: TranscriptWatcher;
const events: unknown[] = [];
let spies: Array<ReturnType<typeof spyOn>>;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'codex-fork-'));
  file = join(root, `rollout-${child}.jsonl`);
  events.length = 0;
  spies = [
    spyOn(sessionInit, 'recordSessionPrompt').mockImplementation(async input => {
      events.push([input.sessionId, input.cwd, input.prompt]);
      return { continue: true };
    }),
    spyOn(ingest, 'ingestObservation').mockImplementation(async input => {
      events.push([input.contentSessionId, input.cwd, input.toolUseId]);
      return { ok: true, sessionDbId: 1 };
    }),
    spyOn(ingest, 'ingestSummarize').mockImplementation(async input => {
      events.push([input.contentSessionId, input.cwd, 'summary']);
      return { status: 'accepted' };
    }),
  ];
});

afterEach(() => {
  watcher?.stop();
  for (const spy of spies) spy.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

async function start(contents?: string | Buffer, startAtEnd = false, target = schema, path = file) {
  if (contents !== undefined) writeFileSync(file, contents);
  watcher = new TranscriptWatcher({
    version: 1, watches: [{ name: target.name, path, schema: target, startAtEnd }],
  }, join(root, 'state.json'));
  await watcher.start();
  await drain();
}

async function drain(append: string | Buffer = '', path = file) {
  if (append) appendFileSync(path, append);
  const tailer = (watcher as any).tailers.get(path);
  tailer.poke();
  await tailer.readTask;
  expect(loadWatchState(join(root, 'state.json')).offsets[path]).toBe(statSync(path).size);
}

const childEvents = [[child, '/child', 'new'], [child, '/child', 'after'], [child, '/child', 'summary']];

it('keeps the outer Codex session and skips every event in the legacy fork copy', async () => {
  await start(header + copy + settings(child) + fresh);
  expect(events).toEqual(childEvents);
});

it('ignores a nested fork header and its settings without suppressing a separate parent file', async () => {
  const other = join(root, `rollout-${parent}.jsonl`);
  writeFileSync(other, line('session_meta', { id: parent, cwd: '/parent' }));
  await start(header + line('session_meta', { id: parent, forked_from_id: 'ancestor' }) + copy, false, schema, root);
  await drain(tool('one') + tool('two'), other);
  await drain(settings(child) + fresh);
  expect(events).toEqual([[parent, '/parent', 'one'], [parent, '/parent', 'two'], ...childEvents]);
});

it('keeps new work when the child settings immediately follow the header', async () => {
  await start(header + settings(child) + fresh);
  expect(events).toEqual(childEvents);
});

for (const restart of [false, true]) {
  it(`waits for the child settings across ${restart ? 'a restart' : 'appends'} inside a copy`, async () => {
    await start(header + copy);
    expect(events).toEqual([]);
    if (restart) {
      watcher.stop();
      await start();
    }
    await drain(line('response_item', { type: 'thread_settings_applied', thread_id: child }) + tool('still-old') + call('orphan'));
    expect(events).toEqual([]);
    await drain(settings(child) + result('orphan') + fresh);
    expect(events).toEqual(childEvents);
  });
}

it('resumes after the boundary without replaying the prefix or losing a pending child call', async () => {
  await start(header + copy + settings(child) + line('turn_context', { cwd: '/next' }) + call('after'));
  watcher.stop();
  await start();
  await drain(result('after'));
  expect(events).toEqual([[child, '/next', 'after']]);
});

it('discards the copied cwd and pending call from a legacy checkpoint inside the copy', async () => {
  const prefix = header + call('orphan');
  saveWatchState(join(root, 'state.json'), {
    offsets: { [file]: Buffer.byteLength(prefix) },
    cwds: { [file]: '/parent' },
    pendingTools: { [file]: { [`codex:${child}`]: { orphan: { toolName: 'exec_command' } } } },
  });
  await start(prefix + tool('old') + settings(child) + result('orphan') + fresh);
  expect(events).toEqual(childEvents);
});

it('recovers the latest child directory when upgrading a checkpoint past the settings', async () => {
  const prefix = header + call('orphan') + settings(child) + line('turn_context', { cwd: '/next' }) + call('new');
  saveWatchState(join(root, 'state.json'), {
    offsets: { [file]: Buffer.byteLength(prefix) },
    cwds: { [file]: '/next' },
    pendingTools: { [file]: { [`codex:${child}`]: {
      orphan: { toolName: 'exec_command' }, new: { toolName: 'exec_command' },
    } } },
  });
  await start(prefix + result('orphan') + result('new') + end);
  expect(events).toEqual([[child, '/next', 'new'], [child, '/next', 'summary']]);
});

it('recognizes child settings split by startup at EOF', async () => {
  const marker = settings(child);
  await start(header + copy + marker.slice(0, -8), true);
  await drain(marker.slice(-8) + fresh);
  expect(events).toEqual(childEvents);
});

it('reads a skipped compressed fork prefix for context without dispatching it', async () => {
  file += '.zstd';
  await start(zstdCompressSync(Buffer.from(header + copy + settings(child) + tool('already-written'))), true);
  await drain(zstdCompressSync(Buffer.from(fresh)));
  expect(events).toEqual(childEvents);
});

for (const pastBoundary of [false, true]) {
  it(`starts at EOF ${pastBoundary ? 'after' : 'inside'} the fork copy and captures only new work`, async () => {
    await start(header + copy + (pastBoundary ? settings(child) + tool('already-written') : ''), true);
    if (!pastBoundary) await drain(tool('more-history') + settings(child));
    await drain(fresh);
    expect(events).toEqual(childEvents);
  });
}

it('forgets the unfinished fork when the same path is replaced', async () => {
  await start(header);
  const replacement = join(root, 'replacement');
  writeFileSync(replacement, line('session_meta', { id: parent, cwd: '/other' }) + tool('one'));
  renameSync(replacement, file);
  await drain();
  expect(events).toEqual([[parent, '/other', 'one']]);
});

it('rechecks the header when a replacement preserves the last 4 KiB of the checkpoint', async () => {
  const padding = line('ignored', { text: 'x'.repeat(5000) });
  await start(header + padding);
  const replacement = join(root, 'replacement');
  const other = line('session_meta', { id: parent, cwd: '/other' }).padStart(header.length);
  writeFileSync(replacement, other + padding + tool('new'));
  renameSync(replacement, file);
  await drain();
  expect(events).toEqual([[parent, '/other', 'new']]);
});

it('leaves fork-shaped metadata in other schemas alone', async () => {
  await start(header + tool('one'), false, { ...schema, name: 'other' });
  expect(events).toEqual([[child, '/child', 'one']]);
});
