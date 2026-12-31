import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import { gzipSync } from 'zlib';
import {
  assertDownloadCanFinish,
  bunInstallEnv,
  bunPackageRegistries,
  downloadRuntimeAsset,
  installRuntimeRelease,
  runtimeFailureStage,
  type RuntimeReleaseAssetDownload,
} from '../../src/npx-cli/install/setup-runtime.js';
import { tarOf } from '../helpers/fake-conda-package.js';

const executable = Buffer.from('MZ a program');
const runs = { probeExecutable: () => true, isRosettaTranslated: () => false };
const sha512 = (bytes: Buffer) => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
const NPM = 'https://registry.npmjs.org';

let root: string;
let registry: string | undefined;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'runtime-backup-'));
  registry = process.env.npm_config_registry;
  delete process.env.npm_config_registry;
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  if (registry === undefined) delete process.env.npm_config_registry;
  else process.env.npm_config_registry = registry;
});

/** Answers from `pages`; every other address fails the way a blocked host does. */
function reachable(pages: Record<string, Buffer | string>) {
  const asked: string[] = [];
  const download: RuntimeReleaseAssetDownload = async url => {
    asked.push(url);
    if (url in pages) return Buffer.from(pages[url]);
    throw new TypeError('fetch failed');
  };
  return { asked, download };
}

function bunPackage(name: string, from = NPM, integrity?: string) {
  const archive = gzipSync(tarOf({ 'package/bin/bun.exe': executable, 'package/package.json': Buffer.from('{}') }));
  const tarball = `${from}/@oven/${name}/-/${name}-1.5.0.tgz`;
  return {
    [`${from}/@oven%2f${name}/latest`]: JSON.stringify({ dist: { tarball, integrity: integrity ?? sha512(archive) } }),
    [tarball]: archive,
  };
}

const install = (tool: 'bun' | 'uv', download: RuntimeReleaseAssetDownload, probes: Parameters<typeof installRuntimeRelease>[6] = runs) =>
  installRuntimeRelease(tool, join(root, `${tool}.exe`), download, 'win32', 'x64', 'glibc', probes);

describe('when GitHub cannot be reached', () => {
  it("installs Bun from its own npm package", async () => {
    const { asked, download } = reachable(bunPackage('bun-windows-x64'));
    await install('bun', download);
    expect(readFileSync(join(root, 'bun.exe'))).toEqual(executable);
    expect(readdirSync(root)).toEqual(['bun.exe']);
    expect(asked[0]).toStartWith('https://github.com/oven-sh/bun/');
    expect(asked).toHaveLength(3);
  });

  it('has no second source for uv, which an install does not need', async () => {
    const { asked, download } = reachable({});
    await expect(install('uv', download)).rejects.toThrow('fetch failed');
    expect(asked).toHaveLength(1);
  });

  it('switches when only the big file fails, not just the checksum', async () => {
    const pages = {
      ...bunPackage('bun-windows-x64'),
      'https://github.com/oven-sh/bun/releases/latest/download/SHASUMS256.txt': `${'0'.repeat(64)}  bun-windows-x64.zip\n`,
    };
    await install('bun', reachable(pages).download);
    expect(readFileSync(join(root, 'bun.exe'))).toEqual(executable);
  });

  it('uses the registry npm is set to, then the public one', async () => {
    process.env.npm_config_registry = 'https://mirror.example/npm/';
    const mirrored = reachable(bunPackage('bun-windows-x64', 'https://mirror.example/npm'));
    await install('bun', mirrored.download);
    expect(mirrored.asked.some(url => url.startsWith(NPM))).toBe(false);
    rmSync(join(root, 'bun.exe'));
    const publicOnly = reachable(bunPackage('bun-windows-x64'));
    await install('bun', publicOnly.download);
    expect(publicOnly.asked[1]).toStartWith('https://mirror.example/npm/');
    expect(readFileSync(join(root, 'bun.exe'))).toEqual(executable);
  });

  it('never asks a registry address that carries a sign-in or is not https', () => {
    for (const npm_config_registry of ['https://me:secret@npm.example/', 'http://npm.example/', 'not a url', '']) {
      expect(bunPackageRegistries({ npm_config_registry })).toEqual([NPM]);
    }
    expect(bunPackageRegistries({ npm_config_registry: `${NPM}/` })).toEqual([NPM]);
  });

  it('gets the older-CPU build the same way, without asking GitHub again', async () => {
    const { asked, download } = reachable({ ...bunPackage('bun-windows-x64'), ...bunPackage('bun-windows-x64-baseline') });
    let probes = 0;
    await install('bun', download, { ...runs, probeExecutable: () => ++probes > 1 });
    expect(readFileSync(join(root, 'bun.exe'))).toEqual(executable);
    expect(asked.filter(url => url.includes('github.com'))).toHaveLength(1);
  });

  it('installs nothing when the backup bytes are not the published ones', async () => {
    const pages = bunPackage('bun-windows-x64', NPM, sha512(Buffer.from('other')));
    const failure = await install('bun', reachable(pages).download).catch(error => error);
    expect(runtimeFailureStage(failure)).toBe('runtime_integrity');
    expect(failure.message).toContain('it was not opened');
    expect(readdirSync(root)).toEqual([]);
  });

  it('refuses a package page with no usable digest or a plain http download', async () => {
    const page = `${NPM}/@oven%2fbun-windows-x64/latest`;
    const integrity = sha512(executable);
    for (const dist of [{ tarball: `${NPM}/bun.tgz`, integrity: 'sha1-abc' }, { tarball: 'http://npm.example/bun.tgz', integrity }]) {
      const { asked, download } = reachable({ [page]: JSON.stringify({ dist }) });
      await expect(install('bun', download)).rejects.toThrow('the backup download failed too');
      expect(asked.at(-1)).toBe(page);
      expect(readdirSync(root)).toEqual([]);
    }
  });

  it('reports the GitHub step and both reasons when nothing can be reached', async () => {
    const failure = await install('bun', reachable({}).download).catch(error => error);
    expect(runtimeFailureStage(failure)).toBe('runtime_checksum_download');
    expect(failure.message).toBe('fetch failed; the backup download failed too: fetch failed');
  });

  it('keeps wrong bytes from GitHub an error, with no second source', async () => {
    const github = 'https://github.com/oven-sh/bun/releases/latest/download/';
    const { asked, download } = reachable({
      ...bunPackage('bun-windows-x64'),
      [`${github}SHASUMS256.txt`]: `${'0'.repeat(64)}  bun-windows-x64.zip\n`,
      [`${github}bun-windows-x64.zip`]: 'changed on the way',
    });
    await expect(install('bun', download)).rejects.toThrow('it was not opened');
    expect(asked.every(url => url.startsWith(github))).toBe(true);
  });
});

describe("Bun's package through the person's own npm", () => {
  const archive = gzipSync(tarOf({ 'package/bin/bun.exe': executable, 'package/package.json': Buffer.from('{}') }));
  /** Answers `npm view` and `npm pack` as npm does, and writes the archive where npm would. */
<<<<<<< HEAD
  function npm({ integrity = sha512(archive), version = '1.5.0', fails = {} as Record<string, string> } = {}) {
=======
  function npm({ integrity = sha512(archive), version = '1.5.0', fails = {} as Record<string, string>, listed = false } = {}) {
>>>>>>> fix/bun-through-npm
    const calls: string[][] = [];
    const folders: string[] = [];
    const runNpm = async (cwd: string, args: string[]) => {
      calls.push(args);
      folders.push(cwd);
      const stderr = fails[args[0]] ?? '';
      if (stderr) return { code: 1, stdout: '', stderr, timedOut: false };
      if (args[0] === 'pack') writeFileSync(join(cwd, 'oven-bun-windows-x64-1.5.0.tgz'), archive);
<<<<<<< HEAD
      return { code: 0, stdout: args[0] === 'view' ? JSON.stringify({ version, 'dist.integrity': integrity }) : '[]', stderr: '', timedOut: false };
=======
      const entry = { version, 'dist.integrity': integrity };
      return { code: 0, stdout: args[0] === 'view' ? JSON.stringify(listed ? [entry] : entry) : '[]', stderr: '', timedOut: false };
>>>>>>> fix/bun-through-npm
    };
    return { calls, folders, probes: { ...runs, runNpm } };
  }

  it('is what an install behind an http mirror or an npm proxy gets, with no direct download', async () => {
    const { asked, download } = reachable({});
    const { calls, folders, probes } = npm();
    await install('bun', download, probes);
    expect(readFileSync(join(root, 'bun.exe'))).toEqual(executable);
    expect(asked).toHaveLength(1);
    expect(calls.map(args => args.slice(0, 2))).toEqual([['view', '@oven/bun-windows-x64@latest'], ['pack', '@oven/bun-windows-x64@1.5.0']]);
    expect(folders.some(existsSync)).toBe(false);
  });

<<<<<<< HEAD
=======
  it('is read from the list npm 12 answers with, and packed where we look for it', async () => {
    const { calls, probes } = npm({ listed: true });
    await install('bun', reachable({}).download, probes);
    expect(readFileSync(join(root, 'bun.exe'))).toEqual(executable);
    expect(calls[1]).toEqual(expect.arrayContaining(['--pack-destination=.', '--dry-run=false']));
  });

>>>>>>> fix/bun-through-npm
  it('is not asked while GitHub works', async () => {
    const github = 'https://github.com/oven-sh/bun/releases/latest/download/';
    const { calls, probes } = npm();
    await install('bun', reachable({ [`${github}SHASUMS256.txt`]: 'no line for it' }).download, probes).catch(() => {});
    expect(calls).toEqual([]);
  });

  it('gives way to a direct download when npm fails, and says both reasons when that fails too', async () => {
    const broken = { fails: { view: 'npm error code ENOTFOUND' } };
    await install('bun', reachable(bunPackage('bun-windows-x64')).download, npm(broken).probes);
    expect(readFileSync(join(root, 'bun.exe'))).toEqual(executable);
    rmSync(join(root, 'bun.exe'));
    const failure = await install('bun', reachable({}).download, npm(broken).probes).catch(error => error);
    expect(runtimeFailureStage(failure)).toBe('runtime_checksum_download');
    expect(failure.message).toBe('fetch failed; the backup download failed too: npm could not download @oven/bun-windows-x64 (ENOTFOUND); fetch failed');
  });

  it('installs nothing when the bytes are not the published ones, and tries nothing else', async () => {
    for (const wrong of [{ integrity: sha512(Buffer.from('other')) }, { fails: { pack: 'npm error code EINTEGRITY' } }]) {
      const { asked, download } = reachable(bunPackage('bun-windows-x64'));
      const failure = await install('bun', download, npm(wrong).probes).catch(error => error);
      expect(runtimeFailureStage(failure)).toBe('runtime_integrity');
      expect(asked).toHaveLength(1);
      expect(readdirSync(root)).toEqual([]);
    }
  });

  it('never puts an unexpected version into a command', async () => {
    const { calls, probes } = npm({ version: '1.5.0 & calc' });
    await expect(install('bun', reachable({}).download, probes)).rejects.toThrow('No usable version is published');
    expect(calls).toHaveLength(1);
  });
});

describe("Bun's own install step", () => {
  it('gets the proxy npm is set to, unless the environment has one', () => {
    const proxy = 'http://proxy.example:8080/';
    expect(bunInstallEnv({ PATH: 'p', npm_config_https_proxy: proxy, npm_config_noproxy: 'localhost' }))
      .toEqual({ PATH: 'p', npm_config_https_proxy: proxy, npm_config_noproxy: 'localhost', HTTPS_PROXY: proxy, HTTP_PROXY: proxy, NO_PROXY: 'localhost' });
<<<<<<< HEAD
    expect(bunInstallEnv({ npm_config_proxy: proxy })).toMatchObject({ HTTPS_PROXY: proxy, HTTP_PROXY: proxy });
    for (const env of [{ PATH: 'p' }, { npm_config_https_proxy: proxy, https_proxy: 'http://other.example/' }]) expect(bunInstallEnv(env)).toBe(env);
=======
    for (const env of [{ npm_config_proxy: proxy }, { npm_config_proxy: proxy, npm_config_https_proxy: '' }]) expect(bunInstallEnv(env)).toMatchObject({ HTTPS_PROXY: proxy, HTTP_PROXY: proxy });
    for (const env of [{ PATH: 'p' }, { npm_config_https_proxy: proxy, https_proxy: 'http://other.example/' }, { npm_config_https_proxy: proxy, ALL_PROXY: 'socks5://other.example/' }]) expect(bunInstallEnv(env)).toBe(env);
>>>>>>> fix/bun-through-npm
  });
});

describe('a slow or stuck download', () => {
  it('is given up only when the rest cannot arrive in time', () => {
    expect(() => assertDownloadCanFinish(1, 100, 29_000, 1000)).not.toThrow();
    expect(() => assertDownloadCanFinish(20, 100, 60_000, 240_000)).not.toThrow();
    expect(() => assertDownloadCanFinish(10, 100, 60_000, 240_000)).toThrow('too slow to finish');
    expect(() => assertDownloadCanFinish(1, 0, 60_000, 1000)).not.toThrow();
  });

  it('is given up when nothing arrives, before or after the first byte', async () => {
    const realSetTimeout = globalThis.setTimeout;
    const timer = spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms: number) => realSetTimeout(run, ms === 30_000 ? 20 : ms)) as typeof setTimeout);
    const waiting = (signal: AbortSignal) => new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
    const fetch = spyOn(globalThis, 'fetch');
    try {
      fetch.mockImplementationOnce(((_: string, { signal }: { signal: AbortSignal }) => waiting(signal)) as typeof globalThis.fetch);
      await expect(downloadRuntimeAsset('https://example.invalid/a', 5000, { abandonIfStuck: true })).rejects.toThrow('stalled');
      fetch.mockImplementationOnce((async (_: string, { signal }: { signal: AbortSignal }) => new Response(new ReadableStream({
        start: controller => {
          controller.enqueue(new Uint8Array([1]));
          signal.addEventListener('abort', () => controller.error(signal.reason));
        },
      }))) as unknown as typeof globalThis.fetch);
      await expect(downloadRuntimeAsset('https://example.invalid/b', 5000, { abandonIfStuck: true })).rejects.toThrow('stalled');
      expect(fetch).toHaveBeenCalledTimes(2);
      fetch.mockResolvedValueOnce(new Response('all of it'));
      expect((await downloadRuntimeAsset('https://example.invalid/c', 5000, { abandonIfStuck: true })).toString()).toBe('all of it');
    } finally { fetch.mockRestore(); timer.mockRestore(); }
  });
});

describe('a Windows security program that keeps the new file open', () => {
  const locked = () => spyOn(fs, 'renameSync').mockImplementation(() => { throw Object.assign(new Error('in use'), { code: 'EPERM' }); });

  it('no longer stops the install: the verified bytes are written instead', async () => {
    const rename = locked();
    try {
      await install('bun', reachable(bunPackage('bun-windows-x64')).download);
      expect(readFileSync(join(root, 'bun.exe'))).toEqual(executable);
      expect(readdirSync(root)).toEqual(['bun.exe']);
    } finally { rename.mockRestore(); }
  });

  it('leaves nothing behind when the written copy does not run', async () => {
    const rename = locked();
    let probes = 0;
    try {
      const failure = await install('bun', reachable(bunPackage('bun-windows-x64')).download, { ...runs, probeExecutable: () => ++probes === 1 }).catch(error => error);
      expect(runtimeFailureStage(failure)).toBe('runtime_filesystem');
      expect(failure.message).toBe('in use');
      expect(existsSync(join(root, 'bun.exe'))).toBe(false);
    } finally { rename.mockRestore(); }
  });

  it('never writes over a program that is already there', async () => {
    writeFileSync(join(root, 'bun.exe'), 'already here');
    const rename = locked();
    try {
      const failure = await install('bun', reachable(bunPackage('bun-windows-x64')).download).catch(error => error);
      expect(runtimeFailureStage(failure)).toBe('runtime_filesystem');
      expect(readFileSync(join(root, 'bun.exe'), 'utf8')).toBe('already here');
    } finally { rename.mockRestore(); }
  });
});
