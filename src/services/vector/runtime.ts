import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { bunVersionHonoursBunBeBun } from '../../launcher/bun-be-bun-support.js';
import { ensurePrivateDir, resolveDataDir } from '../../shared/paths.js';
import { sanitizeEnv } from '../../supervisor/env-sanitizer.js';
import { getSupervisor } from '../../supervisor/index.js';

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
  return join(resolveDataDir(), 'runtime', 'vector-v1');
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
  const supervisor = getSupervisor();
  supervisor.assertCanSpawn('search runtime installer');
  const install = promisify(execFile)(process.execPath, ['install', '--ignore-scripts'], {
    cwd: dir,
    timeout: 120_000,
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
        const staging = mkdtempSync(`${dir}.install-`);
        try {
          writeFileSync(join(staging, 'package.json'), JSON.stringify(RUNTIME_MANIFEST, null, 2));
          await (options.install ?? installVectorRuntime)(staging);
          if (!vectorRuntimeInstalled(staging)) throw new Error('Search runtime install is incomplete');
          try {
            // An incomplete destination would otherwise block the rename permanently.
            if (existsSync(dir) && !vectorRuntimeInstalled(dir)) {
              rmSync(dir, { recursive: true, force: true });
            }
            renameSync(staging, dir);
          } catch (error) {
            // A second worker may have published a complete install first.
            if (!vectorRuntimeInstalled(dir)) throw error;
          }
        } finally {
          rmSync(staging, { recursive: true, force: true });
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
