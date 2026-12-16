import { execFile } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { Database } from 'bun:sqlite';
import {
  bunVersionHonoursBunBeBun,
  bunVersionReadsSearchRuntimeLockfile,
  MINIMUM_BUN_VERSION_FOR_SEARCH_RUNTIME_LOCKFILE,
} from '../../launcher/bun-be-bun-support.js';
import { ensurePrivateDir, resolveDataDir } from '../../shared/paths.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { getSupervisor } from '../../supervisor/index.js';
import { VECTOR_RUNTIME_LOCKFILE } from './runtime-lockfile.js';

// These are the resolved versions in the root lockfile. Keep the same ONNX
// overrides as the server runtime so the transformer cannot pull in 1.30.
const DEPENDENCIES = {
  '@huggingface/transformers': '4.3.2',
  'onnxruntime-node': '1.23.2',
};
const RUNTIME_MANIFEST = {
  name: 'claude-mem-vector-runtime',
  private: true,
  dependencies: DEPENDENCIES,
  overrides: {
    'onnxruntime-node': DEPENDENCIES['onnxruntime-node'],
    'onnxruntime-web': 'npm:onnxruntime-common@1.23.2',
  },
};

type RuntimeResult = { ok: true; dir: string } | { ok: false; reason: string };
type RuntimeInstaller = (dir: string) => Promise<void>;
const attempts = new Map<string, Promise<RuntimeResult>>();

export function vectorRuntimeDir(): string {
  // The original unversioned directory may contain an interrupted install.
  // Bump this directory version when the pinned runtime dependencies change.
  return join(resolveDataDir(), 'runtime', 'vector-v1');
}

function publishVectorRuntime(dir: string, staging: string, displaced: string): void {
  // Keep the lock file so every process locks the same inode. SQLite releases
  // its lock on close or process exit. Installation runs outside this lock.
  using lock = new Database(`${dir}.publish.lock`);
  lock.exec('PRAGMA busy_timeout = 5000; BEGIN EXCLUSIVE');
  if (vectorRuntimeInstalled(dir)) return;
  if (lstatSync(dir, { throwIfNoEntry: false })) renameSync(dir, displaced);
  renameSync(staging, dir);
}

function vectorRuntimeInstalled(dir: string): boolean {
  const resolver = createRequire(join(dir, 'package.json'));
  try {
    return Object.entries(DEPENDENCIES).every(([name, version]) => {
      const installed = JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'), 'utf8'));
      return installed.version === version && Boolean(resolver.resolve(name));
    });
  } catch {
    return false;
  }
}

/** `bunVersion` is the Bun that runs the install: this process's own. Tests name an older one. */
export async function installVectorRuntime(dir: string, bunVersion = process.versions.bun): Promise<void> {
  if (!bunVersion) throw new Error('Bun is required to install the search runtime');
  const compiled = isStandaloneVectorRuntime();
  if (compiled && !bunVersionHonoursBunBeBun(bunVersion)) {
    throw new Error('The embedded Bun cannot install the search runtime');
  }
  // An older Bun cannot read the lockfile, and its "exit 1" names no cause (#7342).
  if (!bunVersionReadsSearchRuntimeLockfile(bunVersion)) {
    throw new Error(`Bun ${bunVersion} is too old to install the search runtime: it needs Bun ${MINIMUM_BUN_VERSION_FOR_SEARCH_RUNTIME_LOCKFILE} or newer${compiled ? '' : ' (run `bun upgrade`, then `npx claude-mem restart`)'}`);
  }
  const supervisor = getSupervisor();
  supervisor.assertCanSpawn('search runtime installer');
  const install = promisify(execFile)(process.execPath, ['install', '--frozen-lockfile', '--ignore-scripts'], {
    cwd: dir,
    // The packages are 109 MB to download, 97 MB of it one file that a stopped
    // install starts again from zero. Half an hour lets a 0.5 Mbit/s connection
    // finish. Searches answer by keyword meanwhile, so this only ends a stuck install.
    timeout: 30 * 60_000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
    env: sanitizeEnv(compiled ? { ...process.env, BUN_BE_BUN: '1' } : process.env),
  });
  const pid = install.child.pid;
  const id = `vector-runtime-install:${pid}`;
  if (pid) supervisor.registerProcess(id, { pid, type: 'vector-runtime-install', startedAt: new Date().toISOString() }, install.child);
  try {
    await install;
  } catch (error) {
    // npm registries and proxy configuration can put credentials in stdio.
    const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
    throw new Error(`Bun could not install the search runtime${code == null ? '' : ` (exit ${code})`}`);
  } finally {
    if (pid) supervisor.unregisterProcess(id, pid);
  }
}

export function isStandaloneVectorRuntime(): boolean {
  return /^(?:\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(Bun.main);
}

export function ensureVectorRuntime(options: {
  dir?: string;
  install?: RuntimeInstaller;
} = {}): Promise<RuntimeResult> {
  const dir = options.dir ?? vectorRuntimeDir();
  const existing = attempts.get(dir);
  if (existing) return existing;
  const attempt = Promise.resolve().then(async (): Promise<RuntimeResult> => {
    try {
      if (!vectorRuntimeInstalled(dir)) {
        ensurePrivateDir(dirname(dir));
        const workspace = mkdtempSync(`${dir}.install-`);
        try {
          const staging = join(workspace, 'runtime');
          mkdirSync(staging);
          writeFileSync(join(staging, 'package.json'), JSON.stringify(RUNTIME_MANIFEST, null, 2));
          writeFileSync(join(staging, 'bun.lock'), VECTOR_RUNTIME_LOCKFILE);
          await (options.install ?? installVectorRuntime)(staging);
          if (!vectorRuntimeInstalled(staging)) throw new Error('Search runtime install is incomplete');
          publishVectorRuntime(dir, staging, join(workspace, 'displaced'));
        } finally {
          rmSync(workspace, { recursive: true, force: true });
        }
      }
      return { ok: true, dir };
    } catch (error) {
      // A new service can explicitly ask for another installation attempt.
      // Callers sharing this attempt still all receive its original failure.
      attempts.delete(dir);
      return { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
  });
  attempts.set(dir, attempt);
  return attempt;
}
