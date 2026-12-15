// The verified, platform-specific release archives are too large to put all
// five into every npm install. The publisher binds their digests into the
// universal npm package. Only the installer downloads a matching archive.
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createReadStream, createWriteStream, existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Readable, Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { promisify } from 'node:util';
import {
  installedLibraryRuntime, LIBRARY_DISTRIBUTION_TARGET, LIBRARY_DISTRIBUTION_VERSION, LIBRARY_NATIVE_TOOLS, packagedToolPath,
} from '../../services/media/library-native-tools.js';
import { npmPackagePluginDirectory } from '../utils/paths.js';

const MiB = 1024 * 1024;
const MAX_DOWNLOAD = 800 * MiB;
const MAX_EXPANDED = 3 * 1024 * MiB;
type Asset = { sha256: string; size: number };

class BoundedBytes extends Transform {
  size = 0;
  constructor(private limit: number) { super(); }
  _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    this.size += chunk.length;
    if (this.size > this.limit) done(new Error('Native distribution exceeds its size limit'));
    else done(null, chunk);
  }
}

export async function unpackVerifiedArchive(archive: string, scratch: string, signal: AbortSignal): Promise<void> {
  // npm and platform releases have the same package/ prefix. The trusted
  // publisher materializes every runtime symlink before computing the digest.
  const systemTar = process.platform === 'win32'
    ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
    : '/usr/bin/tar';
  const child = spawn(systemTar, ['-xf', '-', '-C', scratch, 'package/plugin/library-runtime'], {
    stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true, signal,
  });
  const closed = new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error('Native distribution extraction failed')));
  });
  // tar can exit successfully at the end-of-archive marker while gunzip is
  // still emitting record padding. Drain and validate the full gzip stream.
  const expanded = new BoundedBytes(MAX_EXPANDED);
  expanded.pipe(child.stdin);
  child.stdin.on('error', (error: NodeJS.ErrnoException) => {
    // Windows libuv can report EOF on a pending write to the closed pipe.
    if (error.code !== 'EPIPE' && error.code !== 'EOF') expanded.destroy(error);
  });
  child.stdin.once('close', () => expanded.resume());
  const decoded = pipeline(createReadStream(archive), createGunzip(), expanded, { signal });
  try {
    await Promise.all([closed, decoded]);
  } finally {
    expanded.destroy();
    if (child.exitCode === null) child.kill('SIGKILL');
    await Promise.allSettled([closed, decoded]);
  }
}

async function fetchArchive(spec: Asset, scratch: string): Promise<string> {
  const archive = join(scratch, 'release.tgz');
  const version = LIBRARY_DISTRIBUTION_VERSION;
  const signal = AbortSignal.timeout(600_000);
  const local = process.env.CLAUDE_MEM_LIBRARY_ARCHIVE;
  let input: Readable;
  if (local) {
    input = createReadStream(local);
  } else {
    const url = 'https://github.com/thedotmack/claude-mem/releases/download/v' + version +
      '/claude-mem-' + version + '-' + LIBRARY_DISTRIBUTION_TARGET + '.tgz';
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) throw new Error('Native distribution download returned ' + response.status);
    input = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
  }
  const hash = createHash('sha256');
  const bounded = new BoundedBytes(spec.size);
  bounded.on('data', (chunk: Buffer) => hash.update(chunk));
  await pipeline(input, bounded, createWriteStream(archive, { flags: 'wx', mode: 0o600 }), { signal });
  if (bounded.size !== spec.size || hash.digest('hex') !== spec.sha256) throw new Error('Native distribution checksum mismatch');
  await unpackVerifiedArchive(archive, scratch, signal);
  return join(scratch, 'package', 'plugin', 'library-runtime');
}

/** Publish a complete tree with a same-filesystem rename. Concurrent installs
 * converge on one version and a failed download never becomes executable. */
export async function installLibraryDistribution(message: (text: string) => void, runnable: (runtime: string) => Promise<boolean>): Promise<void> {
  const destination = installedLibraryRuntime();
  const complete = async (root: string) =>
    LIBRARY_NATIVE_TOOLS.every(tool => existsSync(packagedToolPath(root, tool))) &&
    existsSync(join(root, 'node_modules/sharp/package.json')) &&
    (process.platform !== 'win32' || ['cMap/Adobe-Japan1/90ms-RKSJ-H', 'cidToUnicode/Adobe-Japan1']
      .every(file => existsSync(join(root, 'poppler/share/poppler', file)))) &&
    (process.platform !== 'linux' || existsSync(join(root, 'tools/library-office-render')) || existsSync(join(root, 'tools/library-office-cli'))) &&
    await runnable(root);
  if (await complete(destination)) return;
  const plugin = npmPackagePluginDirectory();
  const packaged = join(plugin, 'library-runtime');
  const manifest = join(plugin, 'library-distributions.json');
  if (!existsSync(packaged) && !existsSync(manifest)) return; // source or older generic package
  let spec: Asset | undefined;
  if (!existsSync(packaged)) {
    const catalog = JSON.parse(await readFile(manifest, 'utf8'));
    if (catalog.version !== LIBRARY_DISTRIBUTION_VERSION) throw new Error('Library release version mismatch');
    spec = catalog.targets[LIBRARY_DISTRIBUTION_TARGET];
    if (!spec) return;
    if (process.platform === 'linux') {
      // The release artifacts compile and link on the two Ubuntu 24.04
      // runners. Older glibc and musl installations use their distro's tools.
      const { glibcVersionRuntime } = (process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header;
      const [major, minor] = (glibcVersionRuntime ?? '').split('.').map(Number);
      if (!(major > 2 || (major === 2 && minor >= 39))) return;
    }
    if (!/^[a-f0-9]{64}$/.test(spec.sha256) || !Number.isSafeInteger(spec.size) || spec.size <= 0 || spec.size > MAX_DOWNLOAD)
      throw new Error('Invalid Library release manifest');
  }
  const parent = dirname(destination);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(join(parent, '.install-'));
  try {
    message('Installing the ' + LIBRARY_DISTRIBUTION_TARGET + ' Library converters…');
    const staged = spec ? await fetchArchive(spec, scratch) : join(scratch, 'runtime');
    if (!spec) await cp(packaged, staged, { recursive: true, mode: constants.COPYFILE_FICLONE });
    if (process.platform === 'darwin' && existsSync(join(staged, 'LibreOffice.app.tar'))) {
      const run = promisify(execFile);
      await run('/usr/bin/tar', ['-xf', 'LibreOffice.app.tar'], { cwd: staged });
      await run('/usr/bin/codesign', ['--verify', '--deep', join(staged, 'LibreOffice.app')]);
      await rm(join(staged, 'LibreOffice.app.tar'));
    }
    if (!await complete(staged)) throw new Error('Incomplete Library distribution');
    if (await complete(destination)) return;
    const previous = join(scratch, 'previous');
    if (existsSync(destination)) {
      try { await rename(destination, previous); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    try { await rename(staged, destination); }
    catch (error) {
      if (await complete(destination)) return;
      if (existsSync(previous) && !existsSync(destination)) await rename(previous, destination);
      throw error;
    }
  } finally { await rm(scratch, { recursive: true, force: true }); }
}
