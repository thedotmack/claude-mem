import { afterEach, beforeEach, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { runNpmStrict } from '../../src/npx-cli/install/npm-install-helper.js';
import { installPluginDependencies } from '../../src/npx-cli/install/setup-runtime.js';
import { AWAKE_TIME_TICK_MS, startAwakeTimeDeadline } from '../../src/shared/awake-deadline.js';

// On a Mac a timer that came due while the machine slept fires on waking. The
// timers of a real run are held here, and `wake` fires each pending one once.
const FIVE_MINUTES = 5 * 60_000;
const native = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
let held: Map<object, () => void>, root: string, path: string | undefined;
const wake = () => { const due = [...held.values()]; held.clear(); for (const run of due) run(); };
beforeEach(() => {
  held = new Map();
  root = mkdtempSync(join(tmpdir(), 'cmem-asleep-'));
  path = process.env.PATH;
  globalThis.setTimeout = ((run: () => void, ms = 0) => {
    if (ms < AWAKE_TIME_TICK_MS) return native.setTimeout(run, ms);
    const timer = { ref() {}, unref() {} };
    held.set(timer, run);
    return timer;
  }) as never;
  globalThis.clearTimeout = ((timer: never) => { if (!held.delete(timer)) native.clearTimeout(timer); }) as never;
});
afterEach(() => {
  Object.assign(globalThis, native);
  process.env.PATH = path;
  rmSync(root, { recursive: true, force: true });
});

/** A fake bun or npm that says it started, then finishes when told. */
function fakeTool(name: string): { file: string; started: () => Promise<void>; finish: () => void } {
  const file = join(root, name), started = join(root, 'started'), go = join(root, 'go');
  writeFileSync(file, `#!/bin/sh\n: > '${started}'\nwhile [ ! -e '${go}' ]; do sleep 0.02; done\n`);
  chmodSync(file, 0o755);
  return {
    file,
    started: async () => { while (!existsSync(started)) await new Promise(r => native.setTimeout(r, 10)); },
    finish: () => writeFileSync(go, ''),
  };
}

it('counts a sleep as one tick at most', () => {
  let passed = 0;
  startAwakeTimeDeadline({ deadlineMs: FIVE_MINUTES }, () => { passed += 1; });
  for (let i = 1; i < FIVE_MINUTES / AWAKE_TIME_TICK_MS; i++) wake();
  expect(passed).toBe(0);
  wake();
  expect(passed).toBe(1);
  expect(held.size).toBe(0);
});

if (process.platform !== 'win32') {
  it('lets npm install finish after the machine slept through its budget', async () => {
    const npm = fakeTool('npm');
    process.env.PATH = root + delimiter + path;
    const result = runNpmStrict(root, ['install']);
    await npm.started();
    wake();
    npm.finish();
    expect(await result).toMatchObject({ code: 0, timedOut: false });
    expect(held.size).toBe(0);
  });

  it('lets bun install finish after the machine slept through its budget, and still stops one that hangs', async () => {
    const bun = fakeTool('bun'), target = join(root, 'plugin');
    mkdirSync(target);
    writeFileSync(join(target, 'package.json'), '{}');
    const slept = installPluginDependencies(target, bun.file);
    await bun.started();
    wake();
    bun.finish();
    await slept;
    expect(held.size).toBe(0);

    rmSync(join(root, 'go'));
    const hung = installPluginDependencies(target, bun.file);
    hung.catch(() => {});
    for (let i = 0; i < FIVE_MINUTES / AWAKE_TIME_TICK_MS; i++) wake();
    await expect(hung).rejects.toThrow('bun install failed');
  });
}
