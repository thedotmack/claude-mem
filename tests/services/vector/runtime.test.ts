import { afterEach, beforeEach, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ensureVectorRuntime, searchRuntimeLockfileError, vectorRuntimeDir } from '../../../src/services/vector/runtime.js';
import { VECTOR_RUNTIME_LOCKFILE } from '../../../src/services/vector/runtime-lockfile.js';

const TRANSFORMERS_VERSION = VECTOR_RUNTIME_LOCKFILE.match(/"@huggingface\/transformers@([^"]+)"/)![1];

let dir: string;
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'claude-mem-vector-runtime-')); dir = join(root, 'runtime'); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('places the runtime under the worker data directory', () => {
  expect(vectorRuntimeDir()).toBe(join(process.env.CLAUDE_MEM_DATA_DIR!, 'runtime', 'vector-v1'));
});

it('ships a lockfile format every Bun the plugin declares can install', () => {
  // A v2 stamp only parses from Bun 1.4.0, so regenerating to it would strand
  // the declared `engines.bun >= 1.2.16` floor with `Unknown lockfile version` (#7342).
  for (const bunVersion of ['1.2.16', '1.3.14', '1.4.5', '2.0.0']) {
    expect(searchRuntimeLockfileError(bunVersion)).toBeNull();
  }
});

it('names the bun upgrade for a lockfile format the running Bun cannot parse', () => {
  const v2 = VECTOR_RUNTIME_LOCKFILE.replace('"lockfileVersion": 1', '"lockfileVersion": 2');
  expect(searchRuntimeLockfileError('1.3.14', v2)).toBe(
    'Bun 1.3.14 cannot install the search runtime: bun.lock lockfileVersion 2 requires Bun 1.4.0 or newer. Run `bun upgrade`, then retry.',
  );
  expect(searchRuntimeLockfileError('1.2.16', v2)).not.toBeNull();
  expect(searchRuntimeLockfileError('1.4.0', v2)).toBeNull();
  expect(searchRuntimeLockfileError(undefined, v2)).toBe(
    'Bun unknown cannot install the search runtime: bun.lock lockfileVersion 2 requires Bun 1.4.0 or newer. Run `bun upgrade`, then retry.',
  );
});

it('leaves lockfile formats without a known floor to the install itself', () => {
  const v9 = VECTOR_RUNTIME_LOCKFILE.replace('"lockfileVersion": 1', '"lockfileVersion": 9');
  expect(searchRuntimeLockfileError('1.2.16', v9)).toBeNull();
  expect(searchRuntimeLockfileError('1.3.14', 'not json at all')).toBeNull();
});

function installTopLevelPackages(target: string) {
  const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'));
  expect(manifest.dependencies['@huggingface/transformers'])
    .toBe(TRANSFORMERS_VERSION);
  expect(manifest.dependencies['onnxruntime-node']).toBe('1.23.2');
  for (const [name, version] of Object.entries(manifest.dependencies)) {
    const pkg = join(target, 'node_modules', name);
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, version, main: 'index.js' }));
    writeFileSync(join(pkg, 'index.js'), '');
  }
}

it('shares installation across calls and reuses an existing complete install', async () => {
  let installs = 0;
  const install = async (target: string) => {
    installs++;
    expect(readFileSync(join(target, 'bun.lock'), 'utf8')).toBe(VECTOR_RUNTIME_LOCKFILE);
    installTopLevelPackages(target);
  };
  const first = ensureVectorRuntime({ dir, install });
  const second = ensureVectorRuntime({ dir, install });
  expect(await Promise.all([first, second])).toEqual([{ ok: true, dir }, { ok: true, dir }]);
  expect(await ensureVectorRuntime({ dir, install })).toEqual({ ok: true, dir });
  expect(installs).toBe(1);
});

it('does not publish a partial runtime even if its top-level packages resolve', async () => {
  const result = await ensureVectorRuntime({ dir, install: async staging => {
    installTopLevelPackages(staging);
    expect(existsSync(dir)).toBe(false);
    throw new Error('install interrupted while linking transitive dependencies');
  } });
  expect(result).toEqual({ ok: false, reason: 'install interrupted while linking transitive dependencies' });
  expect(existsSync(dir)).toBe(false);
  expect(await ensureVectorRuntime({ dir, install: async staging => installTopLevelPackages(staging) }))
    .toEqual({ ok: true, dir });
});

it.each(['missing packages', 'outdated packages'])('replaces an existing runtime with %s', async damage => {
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), '{}');
  if (damage === 'outdated packages') {
    const pkg = join(dir, 'node_modules', 'onnxruntime-node');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), '{"version":"0.0.0"}');
  }
  expect(await ensureVectorRuntime({ dir, install: async staging => installTopLevelPackages(staging) }))
    .toEqual({ ok: true, dir });
  expect(JSON.parse(readFileSync(join(dir, 'node_modules', 'onnxruntime-node', 'package.json'), 'utf8')).version)
    .toBe('1.23.2');
});

it('keeps a complete runtime published by another installer during staging', async () => {
  expect(await ensureVectorRuntime({ dir, install: async staging => {
    installTopLevelPackages(staging);
    mkdirSync(dir);
    const manifest = readFileSync(join(staging, 'package.json'));
    writeFileSync(join(dir, 'package.json'), manifest);
    installTopLevelPackages(dir);
    writeFileSync(join(dir, 'other-installer'), '');
  } })).toEqual({ ok: true, dir });
  expect(existsSync(join(dir, 'other-installer'))).toBe(true);
});

it('keeps the runtime from the process that already holds the publication lock', async () => {
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), '{}');
  const winner = join(root, 'winner');
  mkdirSync(winner);
  writeFileSync(join(winner, 'package.json'), JSON.stringify({
    dependencies: { '@huggingface/transformers': TRANSFORMERS_VERSION, 'onnxruntime-node': '1.23.2' },
  }));
  installTopLevelPackages(winner);
  writeFileSync(join(winner, 'other-installer'), '');
  const ready = join(root, 'staging-ready');
  const publisher = Bun.spawn([process.execPath, '-e', `
    import { Database } from 'bun:sqlite';
    import { existsSync, renameSync } from 'node:fs';
    const [dir, winner, ready] = process.argv.slice(1);
    using lock = new Database(dir + '.publish.lock');
    lock.exec('BEGIN EXCLUSIVE');
    console.log('locked');
    while (!existsSync(ready)) await Bun.sleep(5);
    await Bun.sleep(100);
    renameSync(dir, winner + '.old');
    renameSync(winner, dir);
  `, dir, winner, ready], { stdout: 'pipe', stderr: 'inherit' });
  try {
    const reader = publisher.stdout.getReader();
    const { value } = await reader.read();
    reader.releaseLock();
    expect(new TextDecoder().decode(value).trim()).toBe('locked');
    expect(await ensureVectorRuntime({ dir, install: async staging => {
      installTopLevelPackages(staging);
      writeFileSync(ready, '');
    } })).toEqual({ ok: true, dir });
    expect(await publisher.exited).toBe(0);
    expect(existsSync(join(dir, 'other-installer'))).toBe(true);
  } finally {
    publisher.kill();
    await publisher.exited;
  }
});

it('shares a failed installation and permits a later explicit request without retrying in the background', async () => {
  let attempts = 0;
  const install = async () => { throw new Error(`offline attempt ${++attempts}`); };
  const first = ensureVectorRuntime({ dir, install });
  expect(ensureVectorRuntime({ dir, install })).toBe(first);
  expect(await first).toEqual({ ok: false, reason: 'offline attempt 1' });
  expect(attempts).toBe(1);
  expect(await ensureVectorRuntime({ dir, install })).toEqual({ ok: false, reason: 'offline attempt 2' });
});
