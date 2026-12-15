
import { describe, it, expect, afterEach } from 'bun:test';

import { readJsonFromStdin } from '../../src/cli/stdin-reader.js';
import { installFakeStdin, restoreStdin } from '../fake-stdin.js';
import { PassThrough } from 'node:stream';

afterEach(() => {
  restoreStdin();
});

describe('readJsonFromStdin — onEnd contract (#2089)', () => {
  it('accepts an injected open stream with fragmented UTF-8 without removing other listeners', async () => {
    const input = new PassThrough();
    const owner = () => {};
    input.on('data', owner);
    try {
      const pending = readJsonFromStdin({ stdin: input, safetyTimeoutMs: 1000 });
      const data = Buffer.from('{"text":"Grüße 🙂"}');
      input.write(data.subarray(0, data.length - 4));
      input.write(data.subarray(data.length - 4));
      expect(await pending).toEqual({ text: 'Grüße 🙂' });
      expect(input.listeners('data')).toContain(owner);
    } finally { input.destroy(); }
  });

  it('resolves with parsed JSON when stdin yields a complete object', async () => {
    installFakeStdin('{"hello":"world"}');
    const result = await readJsonFromStdin();
    expect(result).toEqual({ hello: 'world' });
  });

  it('resolves with undefined when stdin closes empty', async () => {
    installFakeStdin('');
    const result = await readJsonFromStdin();
    expect(result).toBeUndefined();
  });

  it('rejects when stdin closes with non-empty but unparseable bytes', async () => {
    installFakeStdin('{"truncated":');
    await expect(readJsonFromStdin()).rejects.toThrow(/Malformed JSON at stdin EOF/);
  });

  it('rejects when stdin closes with junk that is clearly not JSON', async () => {
    installFakeStdin('not json at all');
    await expect(readJsonFromStdin()).rejects.toThrow(/Malformed JSON at stdin EOF/);
  });
});

describe('readJsonFromStdin — byte cap', () => {
  // A hook payload larger than the worker will parse can never be ingested;
  // buffering it unbounded lets one runaway host payload OOM the hook process.
  it('rejects once accumulated input passes the cap instead of buffering it all', async () => {
    const input = new PassThrough();
    try {
      const pending = readJsonFromStdin({ stdin: input, safetyTimeoutMs: 5000, maxBytes: 1024 });
      input.write('{"data":"' + 'x'.repeat(4096));
      await expect(pending).rejects.toThrow(/exceeds the 1024 byte cap/);
    } finally { input.destroy(); }
  });

  it('still parses a payload that stays under the cap', async () => {
    const input = new PassThrough();
    try {
      const pending = readJsonFromStdin({ stdin: input, safetyTimeoutMs: 5000, maxBytes: 4096 });
      input.write('{"ok":true}');
      expect(await pending).toEqual({ ok: true });
    } finally { input.destroy(); }
  });
});

describe('readJsonFromStdin — chunked large payloads', () => {
  it('does not re-parse the whole buffer on every chunk', async () => {
    const input = new PassThrough();
    const realParse = JSON.parse;
    let parses = 0;
    JSON.parse = ((...args: Parameters<typeof JSON.parse>) => { parses++; return realParse(...args); }) as typeof JSON.parse;
    try {
      const pending = readJsonFromStdin({ stdin: input, safetyTimeoutMs: 5000 });
      const payload = JSON.stringify({ tool_name: 'Read', tool_response: { content: 'x'.repeat(2 * 1024 * 1024) } });
      for (let i = 0; i < payload.length; i += 64 * 1024) input.write(payload.slice(i, i + 64 * 1024));
      const result = await pending as { tool_name: string };
      expect(result.tool_name).toBe('Read');
      // 33 chunks; only the one that ends the object is worth parsing.
      expect(parses).toBe(1);
    } finally {
      JSON.parse = realParse;
      input.destroy();
    }
  });

  it('still resolves early when trailing whitespace arrives in its own chunk', async () => {
    const input = new PassThrough();
    try {
      const pending = readJsonFromStdin({ stdin: input, safetyTimeoutMs: 5000 });
      input.write('{"a":');
      input.write('1}');
      input.write('\n');
      expect(await pending).toEqual({ a: 1 });
    } finally { input.destroy(); }
  });

  it('keeps reading when a chunk ends on a brace inside a string', async () => {
    const input = new PassThrough();
    try {
      const pending = readJsonFromStdin({ stdin: input, safetyTimeoutMs: 5000 });
      input.write('{"code":"function f() {}');
      input.write('","n":2}');
      expect(await pending).toEqual({ code: 'function f() {}', n: 2 });
    } finally { input.destroy(); }
  });
});
