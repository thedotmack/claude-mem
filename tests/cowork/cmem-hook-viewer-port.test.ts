// The Cowork shim's viewer hint (cowork/scripts/cmem-hook.mjs viewerPort) keeps
// its own copy of the worker's default-port rule because it must stay
// dependency-free. The worker moved its Windows default from 37700 + uid to a
// hash of the data folder (src/shared/install-port.ts, #5415), and the shim's
// copy fell behind: on Windows the printed "Watch the live memory stream" link
// named a port where nothing listens (#6477). The OMP hook got the same parity
// fix in #6481; this test holds the shim's copy to the worker's rule the same
// way, on both branches of the rule.
import { describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, win32 } from 'node:path';
import { getDefaultWorkerPort, getInstallPortOffset } from '../../src/shared/install-port.js';

const HOOK = join(import.meta.dir, '../../cowork/scripts/cmem-hook.mjs');

/** Slice the `viewerPort` function out of the shim and rebuild it as a callable. */
function loadViewerPort(): () => number {
  const source = readFileSync(HOOK, 'utf8');
  const start = source.indexOf('function viewerPort()');
  if (start === -1) throw new Error('viewerPort not found in the shim');
  let depth = 0;
  let end = -1;
  for (let index = source.indexOf('{', start); index < source.length; index++) {
    if (source[index] === '{') depth++;
    else if (source[index] === '}') {
      depth--;
      if (depth === 0) { end = index + 1; break; }
    }
  }
  if (end === -1) throw new Error('viewerPort body not balanced');
  // The function body references the shim's imports as bare identifiers; the
  // test passes the same node built-ins in under the same names.
  const imports = { readFileSync, join, resolve, win32, createHash, homedir };
  const build = new Function(...Object.keys(imports), `${source.slice(start, end)}\nreturn viewerPort;`);
  return build(...Object.values(imports)) as () => number;
}

/**
 * A temp data folder whose Windows hash does not put the default back on 37700. The offset is
 * sha256(path) % 100, so a folder straight from mkdtemp lands on 0 — and so on the legacy port —
 * about once in a hundred runs; this branch needs one that does not.
 */
function dataDirAwayFromLegacyPort(): string {
  for (let attempt = 0; attempt < 50; attempt++) {
    const home = mkdtempSync(join(tmpdir(), 'cowork-port-'));
    if (getInstallPortOffset(home, { platform: 'win32', uid: null }) !== 0) return home;
    rmSync(home, { recursive: true, force: true });
  }
  throw new Error('no temp data folder moved the Windows default off 37700');
}

describe('cowork shim viewerPort parity with the worker default', () => {
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const realGetuid = Object.getOwnPropertyDescriptor(process, 'getuid');
  const realDataDir = process.env.CLAUDE_MEM_DATA_DIR;
  const realHome = process.env.HOME;

  it('matches the worker on the user-id branch', () => {
    const home = mkdtempSync(join(tmpdir(), 'cowork-port-'));
    try {
      process.env.CLAUDE_MEM_DATA_DIR = home;
      process.env.HOME = home;
      const viewerPort = loadViewerPort();
      expect(viewerPort()).toBe(getDefaultWorkerPort(home));
    } finally {
      cleanup(home);
    }
  });

  it('matches the worker on the Windows no-user-id branch instead of 37700 (#6477)', () => {
    const home = dataDirAwayFromLegacyPort();
    try {
      process.env.CLAUDE_MEM_DATA_DIR = home;
      process.env.HOME = home;
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      Object.defineProperty(process, 'getuid', { value: undefined, configurable: true, writable: true });
      const viewerPort = loadViewerPort();
      const expected = getDefaultWorkerPort(home, { platform: 'win32', uid: null });
      expect(expected).not.toBe(37700); // the hash must actually move the port
      expect(viewerPort()).toBe(expected);
    } finally {
      cleanup(home);
    }
  });

  it('still reads the port saved in settings.json before either formula', () => {
    const home = mkdtempSync(join(tmpdir(), 'cowork-port-'));
    try {
      process.env.CLAUDE_MEM_DATA_DIR = home;
      process.env.HOME = home;
      // The shim reads settings.json from the data folder, as the worker does.
      writeFileSync(join(home, 'settings.json'), JSON.stringify({ CLAUDE_MEM_WORKER_PORT: '45679' }));
      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      Object.defineProperty(process, 'getuid', { value: undefined, configurable: true, writable: true });
      const viewerPort = loadViewerPort();
      expect(viewerPort()).toBe(45679);
    } finally {
      cleanup(home);
    }
  });

  function cleanup(home: string): void {
    Object.defineProperty(process, 'platform', realPlatform);
    if (realGetuid) Object.defineProperty(process, 'getuid', realGetuid);
    if (realDataDir === undefined) delete process.env.CLAUDE_MEM_DATA_DIR;
    else process.env.CLAUDE_MEM_DATA_DIR = realDataDir;
    if (realHome === undefined) delete process.env.HOME;
    else process.env.HOME = realHome;
    if (existsSync(home)) rmSync(home, { recursive: true, force: true });
  }
});
