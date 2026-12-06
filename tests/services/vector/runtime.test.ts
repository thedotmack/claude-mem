import { afterEach, beforeEach, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ensureVectorRuntime, vectorRuntimeDir } from '../../../src/services/vector/runtime.js';
import lock from '../../../package-lock.json';

let dir: string;
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'claude-mem-vector-runtime-')); dir = join(root, 'runtime'); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('places the runtime under the worker data directory', () => {
  expect(vectorRuntimeDir()).toBe(join(process.env.CLAUDE_MEM_DATA_DIR!, 'runtime', 'vector-v1'));
});

function installTopLevelPackages(target: string) {
  const manifest = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8'));
  expect(manifest.dependencies['@huggingface/transformers'])
    .toBe(lock.packages['node_modules/@huggingface/transformers'].version);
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

it('shares a failed installation and permits a later explicit request without retrying in the background', async () => {
  let attempts = 0;
  const install = async () => { throw new Error(`offline attempt ${++attempts}`); };
  const first = ensureVectorRuntime({ dir, install });
  expect(ensureVectorRuntime({ dir, install })).toBe(first);
  expect(await first).toEqual({ ok: false, reason: 'offline attempt 1' });
  expect(attempts).toBe(1);
  expect(await ensureVectorRuntime({ dir, install })).toEqual({ ok: false, reason: 'offline attempt 2' });
});
