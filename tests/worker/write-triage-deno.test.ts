import { describe, expect, it } from 'bun:test';
import { isProtectedMutatingShellCommand as protect } from '../../src/shared/write-triage-rules.js';

describe('deno package writes', () => {
  it.each([
    'deno install',
    'deno install -g -n serve jsr:@std/serve',
    'deno add jsr:@std/path',
    'deno remove @std/path',
    'deno uninstall jsr:@std/path',
    'deno update',
    'deno update jsr:@std/path',
    'sudo deno install -g jsr:@std/serve',
  ])('sees the write in %s', command => {
    expect(protect('Bash', { command })).toBe(true);
  });

  it.each([
    'deno run -A main.ts',
    'deno test',
    'deno task dev',
    'deno lint',
    'deno fmt --check',
    'deno check main.ts',
    'deno info jsr:@std/path',
    'deno outdated',
    'deno doc',
    'deno eval "console.log(1)"',
  ])('does not flag the read in %s', command => {
    expect(protect('Bash', { command })).toBe(false);
  });
});
