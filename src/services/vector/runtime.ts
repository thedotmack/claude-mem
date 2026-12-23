import { execFile } from 'node:child_process';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { Database } from 'bun:sqlite';
import { bunVersionHonoursBunBeBun, bunVersionIsAtLeast } from '../../launcher/bun-be-bun-support.js';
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

// bun.lock's text formats are not backward-compatible: lockfileVersion 2 only
// parses from Bun 1.4.0 — 1.3.x answers `Unknown lockfile version` and, frozen,
// fails with `lockfile had changes` (#7342). The shipped lockfile is stamped v1
// for that reason; this check keeps a regeneration to a newer format from
// failing as a bare exit code again. Versions without a floor here are left to
// the install itself, which reports the real failure.
const MINIMUM_BUN_VERSION_FOR_LOCKFILE_VERSION: { [version: number]: string | undefined } = {
  2: '1.4.0',
};

/** The reason this Bun cannot install the shipped lockfile, or null if it can. */
export function searchRuntimeLockfileError(bunVersion: string | undefined, lockfile: string = VECTOR_RUNTIME_LOCKFILE): string | null {
  // bun.lock is not strict JSON — bun's own parser allows trailing commas — so
  // the stamp is read off the head of the file instead of JSON.parse.
  const stamp = /^\{\s*"lockfileVersion":\s*(\d+)/.exec(lockfile);
  const lockfileVersion = stamp == null ? undefined : Number(stamp[1]);
  const minimum = lockfileVersion == null ? undefined : MINIMUM_BUN_VERSION_FOR_LOCKFILE_VERSION[lockfileVersion];
  if (minimum == null || bunVersionIsAtLeast(bunVersion, minimum)) return null;
  return `Bun ${bunVersion ?? 'unknown'} cannot install the search runtime: bun.lock lockfileVersion ${lockfileVersion} requires Bun ${minimum} or newer. Run \`bun upgrade\`, then retry.`;
}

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

async function installVectorRuntime(dir: string): Promise<void> {
  if (!process.versions.bun) throw new Error('Bun is required to install the search runtime');
  const compiled = isStandaloneVectorRuntime();
  if (compiled && !bunVersionHonoursBunBeBun(process.versions.bun)) {
    throw new Error('The embedded Bun cannot install the search runtime');
  }
  const lockfileError = searchRuntimeLockfileError(process.versions.bun);
  if (lockfileError) throw new Error(lockfileError);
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
