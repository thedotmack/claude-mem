import { afterAll, expect, it, mock, spyOn } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { zstdCompressSync } from 'node:zlib';
import * as sessionInit from '../../src/cli/handlers/session-init.js';
import type { NormalizedHookInput } from '../../src/cli/types.js';
import type { TranscriptSchema } from '../../src/services/transcripts/types.js';

const snapshot = { ...sessionInit };
const prompts: unknown[] = [];
const receive = async (input: NormalizedHookInput) => { prompts.push(input.prompt); return { continue: true, suppressOutput: true }; };
mock.module('../../src/cli/handlers/session-init.js', () => ({ sessionInitHandler: { execute: receive }, recordSessionPrompt: receive }));
// Braces matter: when the hook returns what mock.module returns, the stub stays for later test files.
afterAll(() => { mock.module('../../src/cli/handlers/session-init.js', () => snapshot); });
import { TranscriptWatcher } from '../../src/services/transcripts/watcher.js';

const schema: TranscriptSchema = { name: 'skippable', sessionIdPath: 'session', events: [
  { name: 'prompt', action: 'session_init', fields: { prompt: 'text', cwd: 'cwd' } },
] };

const recordFrame = (text: string): Buffer =>
  zstdCompressSync(Buffer.from(JSON.stringify({ session: 'fixture', cwd: '/fixture', text }) + '\n'));

function skippableFrame(payloadBytes: number): Buffer {
  const frame = Buffer.alloc(8 + payloadBytes);
  frame.writeUInt32LE(0x184d2a50, 0);
  frame.writeUInt32LE(payloadBytes, 4);
  return frame;
}

// Twice what the watcher reads in one pass (MAX_BYTES_PER_PASS).
const MAX_BYTES_PER_PASS = 4 * 1024 * 1024;
const LARGE_PAYLOAD_BYTES = 2 * MAX_BYTES_PER_PASS;

it('tails past skippable frames without reading their payloads into memory', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cmem-zstd-skippable-watcher-'));
  const file = join(root, 'session.jsonl.zstd');
  const watch = { name: 'skippable', path: file, schema };
  const watcher = new TranscriptWatcher({ version: 1, watches: [watch] }, join(root, 'state.json'));
  const large = skippableFrame(LARGE_PAYLOAD_BYTES);
  writeFileSync(file, Buffer.concat([large, recordFrame('First'), large, recordFrame('Second'), skippableFrame(16)]));
  const allocate = spyOn(Buffer, 'alloc');
  try {
    await (watcher as any).addTailer(file, watch, schema);
    const tailer = (watcher as any).tailers.get(file);
    await tailer.readTask;
    expect(prompts).toEqual(['First', 'Second']);

    // The trailing skippable frame holds no record, so the next append is read past it.
    appendFileSync(file, recordFrame('Third'));
    tailer.requestRead();
    await tailer.readTask;
    expect(prompts).toEqual(['First', 'Second', 'Third']);

    const largestRead = Math.max(...allocate.mock.calls.map(([size]) => size));
    expect(largestRead).toBeLessThanOrEqual(MAX_BYTES_PER_PASS);
  } finally {
    allocate.mockRestore();
    watcher.stop();
    rmSync(root, { recursive: true, force: true });
  }
});
