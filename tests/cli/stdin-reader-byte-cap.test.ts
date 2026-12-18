import { describe, it, expect } from 'bun:test';

import { readJsonFromStdin } from '../../src/cli/stdin-reader.js';
import { PassThrough } from 'node:stream';

describe('readJsonFromStdin — byte cap', () => {
  const cap = 1024;

  it('rejects a stream that exceeds the byte cap before EOF', async () => {
    const input = new PassThrough();
    const pending = readJsonFromStdin({ stdin: input, safetyTimeoutMs: 5000, maxStdinBytes: cap });
    input.write('{'.repeat(cap + 1));
    input.end();
    await expect(pending).rejects.toThrow(/exceeds the/);
  });

  it('accepts a stream at or below the byte cap', async () => {
    const input = new PassThrough();
    const pending = readJsonFromStdin({ stdin: input, safetyTimeoutMs: 5000, maxStdinBytes: cap });
    const payload = JSON.stringify({ ok: true });
    input.write(payload);
    input.end();
    expect(await pending).toEqual({ ok: true });
  });

  it('defaults to no cap when maxStdinBytes is unset', async () => {
    const input = new PassThrough();
    const pending = readJsonFromStdin({ stdin: input, safetyTimeoutMs: 5000 });
    const payload = JSON.stringify({ data: 'x'.repeat(cap + 1) });
    input.write(payload);
    input.end();
    expect(await pending).toEqual({ data: 'x'.repeat(cap + 1) });
  });
});
