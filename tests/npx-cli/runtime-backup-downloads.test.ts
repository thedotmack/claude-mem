import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fs from 'node:fs';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { createHash } from 'crypto';
import { tmpdir } from 'os';
import { join } from 'path';
import { gzipSync } from 'zlib';
import {
  assertDownloadCanFinish,
  bunPackageRegistries,
  downloadRuntimeAsset,
  installRuntimeRelease,
  runtimeFailureStage,
  runtimeReleaseAsset,
  selectUvWheel,
  type RuntimeReleaseAssetDownload,
} from '../../src/npx-cli/install/setup-runtime.js';
import { tarOf, zipOf } from '../helpers/fake-conda-package.js';

const executable = Buffer.from('MZ a program');
const runs = { probeExecutable: () => true, isRosettaTranslated: () => false };
const digest = (algorithm: string, bytes: Buffer, encoding: 'hex' | 'base64') => createHash(algorithm).update(bytes).digest(encoding);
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

function bunPackage(name: string, from = NPM, binary = 'bun.exe', integrity?: string) {
  const archive = gzipSync(tarOf({ [`package/bin/${binary}`]: executable, 'package/package.json': Buffer.from('{}') }));
  const tarball = `${from}/@oven/${name}/-/${name}-1.5.0.tgz`;
  return {
    [`${from}/@oven%2f${name}/latest`]: JSON.stringify({ dist: { tarball, integrity: integrity ?? `sha512-${digest('sha512', archive, 'base64')}` } }),
    [tarball]: archive,
  };
}

function uvPackage(filename: string, suffix = '.exe', sha256?: string) {
  const archive = zipOf({
    [`uv-0.14.0.data/scripts/uv${suffix}`]: executable,
    [`uv-0.14.0.data/scripts/uvx${suffix}`]: executable,
    'uv/__init__.py': Buffer.from(''),
  });
  const url = `https://files.pythonhosted.org/packages/${filename}`;
  return {
    'https://pypi.org/pypi/uv/json': JSON.stringify({
      info: { version: '0.14.0' },
      urls: [{ filename: 'uv-0.14.0.tar.gz', url: 'https://files.pythonhosted.org/source', digests: { sha256: '0'.repeat(64) } }, { filename, url, digests: { sha256: sha256 ?? digest('sha256', archive, 'hex') } }],
    }),
    [url]: archive,
  };
}

const install = (tool: 'bun' | 'uv', download: RuntimeReleaseAssetDownload, probes = runs) =>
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

  it('installs uv and uvx from its own PyPI package', async () => {
    await install('uv', reachable(uvPackage('uv-0.14.0-py3-none-win_amd64.whl')).download);
    expect(readdirSync(root).sort()).toEqual(['uv.exe', 'uvx.exe']);
    expect(readFileSync(join(root, 'uv.exe'))).toEqual(executable);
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

  it.each(['bun', 'uv'] as const)('%s installs nothing when the backup bytes are not the published ones', async tool => {
    const pages = tool === 'bun'
      ? bunPackage('bun-windows-x64', NPM, 'bun.exe', `sha512-${digest('sha512', Buffer.from('other'), 'base64')}`)
      : uvPackage('uv-0.14.0-py3-none-win_amd64.whl', '.exe', '0'.repeat(64));
    const failure = await install(tool, reachable(pages).download).catch(error => error);
    expect(runtimeFailureStage(failure)).toBe('runtime_integrity');
    expect(failure.message).toContain('it was not opened');
    expect(readdirSync(root)).toEqual([]);
  });

  it('refuses a package page with no usable digest or a plain http download', async () => {
    const page = `${NPM}/@oven%2fbun-windows-x64/latest`;
    const integrity = `sha512-${digest('sha512', executable, 'base64')}`;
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

describe('uv wheels', () => {
  const files = [
    'uv-0.14.0-py3-none-linux_armv6l.whl', 'uv-0.14.0-py3-none-macosx_10_12_x86_64.whl', 'uv-0.14.0-py3-none-macosx_11_0_arm64.whl',
    'uv-0.14.0-py3-none-manylinux_2_28_aarch64.whl', 'uv-0.14.0-py3-none-manylinux2014_aarch64.manylinux_2_17_aarch64.musllinux_1_1_aarch64.whl',
    'uv-0.14.0-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl', 'uv-0.14.0-py3-none-musllinux_1_1_x86_64.whl',
    'uv-0.14.0-py3-none-win32.whl', 'uv-0.14.0-py3-none-win_amd64.whl', 'uv-0.14.0-py3-none-win_arm64.whl', 'uv-0.14.0.tar.gz',
  ].map(filename => ({ filename }));
  it.each([
    ['win32', 'x64', 'glibc', 8], ['win32', 'arm64', 'glibc', 9], ['darwin', 'x64', 'glibc', 1], ['darwin', 'arm64', 'glibc', 2],
    ['linux', 'x64', 'glibc', 5], ['linux', 'arm64', 'glibc', 4], ['linux', 'x64', 'musl', 6], ['linux', 'arm64', 'musl', 4],
  ] as const)('picks the one for %s-%s (%s)', (platform, arch, libc, index) => {
    expect(selectUvWheel(files, platform, arch, libc)).toBe(files[index]);
    // The npm package has the name of the GitHub file, so every build Bun ships is covered.
    expect(runtimeReleaseAsset('bun', platform, arch, libc)).toMatch(/^bun-[a-z0-9-]+\.zip$/);
  });
  it('says so when none fits', () => {
    expect(() => selectUvWheel(files.slice(0, 1), 'win32', 'x64', 'glibc')).toThrow('No uv wheel is published for win32-x64');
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
      await install('uv', reachable(uvPackage('uv-0.14.0-py3-none-win_amd64.whl')).download);
      expect(readFileSync(join(root, 'uv.exe'))).toEqual(executable);
      expect(readdirSync(root).sort()).toEqual(['uv.exe', 'uvx.exe']);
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
