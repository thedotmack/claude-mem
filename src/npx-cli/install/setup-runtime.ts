import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs';
import { execFile, spawn, spawnSync } from 'child_process';
import { commandInvocation, type CommandInvocation } from '../../shared/spawn.js';
import { createHash } from 'crypto';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import type { Dispatcher } from 'undici';
import { gunzipSync, inflateRawSync } from 'zlib';
import { classifyError, ErrorSeverity } from './error-taxonomy.js';
import { installerError, type InstallSummary } from './error-reporter.js';
import { npmErrorCode, runNpmStrict } from './npm-install-helper.js';
import { USER_SETTINGS_PATH } from '../../shared/paths.js';
import { bunCommonPaths, findBunExecutablePath, getToolPath, spawnVersionProbe } from './tool-path.js';
import { IS_WINDOWS } from '../utils/paths.js';
import { readJsonFileWithBom, renameWithWindowsRetry, WINDOWS_RENAME_RETRY_CODES } from '../../shared/atomic-json.js';
import { findMissingPluginDependencies } from '../../shared/plugin-dependency-closure.js';
import { startAwakeTimeDeadline } from '../../shared/awake-deadline.js';
import { settingsTarget } from '../../shared/settings-document.js';
import { getUvxBinDirs } from '../../shared/uvx-bin-dirs.js';
import { MINIMUM_BUN_VERSION_FOR_BUN_BE_BUN, bunVersionHonoursBunBeBun } from '../../launcher/bun-be-bun-support.js';
import {
  ensureTreeSitterCliBinary,
  type TreeSitterReleaseAssetDownload,
} from '../../services/smart-file-read/tree-sitter-cli-provision.js';

/** Each slow install step's budget when CLAUDE_MEM_INSTALL_TIMEOUT_MS is not set. */
export const DEFAULT_INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * Each slow install step's budget. Exported for the auto-updater, whose
 * deadlines are built from it (src/services/auto-update/auto-update-deadlines.ts).
 */
export const INSTALL_TIMEOUT_MS = (() => {
  const override = process.env.CLAUDE_MEM_INSTALL_TIMEOUT_MS;
  if (override && Number.isFinite(Number(override))) return Number(override);
  return DEFAULT_INSTALL_TIMEOUT_MS;
})();

/**
 * Platform-specific manual-install instructions, surfaced as the PRIMARY ABORT
 * message when auto-install fails or the binary can't be found afterward.
 */
export function platformBunRemediation(): string {
  return IS_WINDOWS
    ? 'Install Bun manually: `winget install Oven-sh.Bun` (or `powershell -c "irm https://bun.sh/install.ps1 | iex"`), then re-run `npx claude-mem install`.'
    : 'Install Bun manually: `curl -fsSL https://bun.sh/install | bash` (or `brew install oven-sh/bun/bun`), then re-run `npx claude-mem install`.';
}

export function platformUvRemediation(): string {
  return IS_WINDOWS
    ? 'Install uv manually: `winget install astral-sh.uv` (or `powershell -c "irm https://astral.sh/uv/install.ps1 | iex"`), then re-run `npx claude-mem install`.'
    : 'Install uv manually: `curl -LsSf https://astral.sh/uv/install.sh | sh` (or `brew install uv`), then re-run `npx claude-mem install`.';
}

function userHasOptedOutOfVectorSearch(): boolean {
  // Read the settings file directly (the value is not in the typed defaults).
  // Honors both a top-level key and an `env`-nested key.
  let raw: unknown;
  try {
    if (!existsSync(USER_SETTINGS_PATH)) return false;
    raw = readJsonFileWithBom(USER_SETTINGS_PATH);
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.warn(`claude-mem: could not read ${USER_SETTINGS_PATH} while checking vector-search opt-out:`, err);
    return false;
  }
  if (!raw || typeof raw !== 'object') return false;
  if (Array.isArray(raw)) return false;
  const value = settingsTarget(raw as Record<string, unknown>).CLAUDE_MEM_DISABLE_VECTOR_SEARCH;
  return value === true || value === 'true' || value === '1';
}

export { bunCommonPaths };

/** Absolute paths uv's installer can write to (getUvxBinDirs already dedupes). */
export function uvCommonPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const binName = IS_WINDOWS ? 'uv.exe' : 'uv';
  return getUvxBinDirs({ env }).map(dir => join(dir, binName));
}

interface MarkerSchema {
  version: string;
  bun?: string;
  uv?: string;
  installedAt?: string;
}

const LEGACY_VERSION_MARKER_RE =
  /^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function markerPath(targetDir: string): string {
  return join(targetDir, '.install-version');
}

export function getBunPath(): string | null {
  return findBunExecutablePath();
}

function isBunInstalled(): boolean {
  return getBunPath() !== null;
}

export function getBunVersion(bunPath = getBunPath()): string | null {
  if (!bunPath) return null;

  try {
    const result = spawnVersionProbe(bunPath, ['--version']);
    return result.status === 0 ? result.stdout.trim() : null;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.warn('claude-mem: bun --version probe failed:', err);
    return null;
  }
}

function getUvPath(): string | null {
  return getToolPath('uv', uvCommonPaths());
}

function isUvInstalled(): boolean {
  return getUvPath() !== null;
}

export function getUvVersion(uvPath = getUvPath()): string | null {
  if (!uvPath) return null;

  try {
    const result = spawnVersionProbe(uvPath, ['--version']);
    return result.status === 0 ? result.stdout.trim() : null;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    console.warn('claude-mem: uv --version probe failed:', err);
    return null;
  }
}

function describeExecError(error: unknown, includeStdoutWithStderr = false): string {
  if (error && typeof error === 'object') {
    const e = error as { message?: string; stdout?: Buffer | string; stderr?: Buffer | string };
    const parts: string[] = [];
    if (e.message) parts.push(e.message);
    const stderr = e.stderr ? e.stderr.toString().trim() : '';
    if (stderr) parts.push(`stderr: ${stderr}`);
    const stdout = e.stdout ? e.stdout.toString().trim() : '';
    if (stdout && (!stderr || includeStdoutWithStderr)) parts.push(`stdout: ${stdout}`);
    return parts.join('\n');
  }
  return String(error);
}

type RuntimeTool = 'bun' | 'uv';
type RuntimeLibc = 'glibc' | 'musl';

/** Probe only when selecting an install asset; unavailable ldd keeps the glibc default. */
export function detectRuntimeLibc(platform: NodeJS.Platform = process.platform): RuntimeLibc {
  if (platform === 'linux') {
    try {
      const { stdout, stderr } = spawnSync('ldd', ['--version'], {
        encoding: 'utf8',
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 1_000,
      });
      // musl can report its version on stderr with a nonzero exit status.
      if (/musl/i.test(`${stdout ?? ''}\n${stderr ?? ''}`)) return 'musl';
    } catch {
      // A missing or unreadable ldd must never prevent installation.
    }
  }
  return 'glibc';
}

/** Fetches vendor release assets; tests replace it so they never use the network. */
export type RuntimeReleaseAssetDownload = (
  url: string,
  timeoutMs: number,
  options?: RuntimeDownloadOptions,
) => Promise<Buffer>;

export interface RuntimeDownloadOptions {
  /** Stop early when nothing arrives, or when the rest can't arrive in time, so a backup source gets its turn. */
  abandonIfStuck?: boolean;
}

/**
 * Runs `<staged binary> --version` before it is installed; tests replace it,
 * since their fixture binaries are not real executables.
 */
export type RuntimeExecutableProbe = (executablePath: string) => boolean | Promise<boolean>;

export interface RuntimeInstallProbes {
  probeExecutable?: RuntimeExecutableProbe;
  /** Whether this x64 process runs under Rosetta 2 on Apple silicon. */
  isRosettaTranslated?: () => boolean;
  /** Runs this person's own npm, for Bun's second source. Without it, only direct downloads are tried. */
  runNpm?: typeof runNpmStrict;
}

/** Same probe and one-second retry ensureBun applies to an installed binary. */
async function stagedExecutableRuns(executablePath: string): Promise<boolean> {
  const runs = (): boolean => {
    try {
      return spawnVersionProbe(executablePath, ['--version']).status === 0;
    } catch {
      return false;
    }
  };
  if (runs()) return true;
  await new Promise((r) => setTimeout(r, 1000));
  return runs();
}

/** Bun's install.sh check: an x64 shell on Apple silicon still gets the native build. */
export function isRosettaTranslated(): boolean {
  try {
    const { stdout } = spawnSync('sysctl', ['-n', 'sysctl.proc_translated'], {
      encoding: 'utf8',
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
      // The same budget as the ldd probe: sysctl answers from the kernel.
      timeout: 1_000,
    });
    return (stdout ?? '').trim() === '1';
  } catch {
    // Without sysctl, keep the architecture the process reports.
    return false;
  }
}

/** `baseline` selects Bun's build for x64 CPUs without AVX2. */
export function runtimeReleaseAsset(
  tool: RuntimeTool,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  libc: RuntimeLibc = detectRuntimeLibc(platform),
  baseline = false,
): string {
  if (!['linux', 'darwin', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch)) {
    throw new Error(`No ${tool} release asset is known for ${platform}-${arch}`);
  }
  if (baseline && (tool !== 'bun' || arch !== 'x64')) {
    throw new Error(`No baseline ${tool} release asset exists for ${platform}-${arch}`);
  }
  if (tool === 'bun') {
    const suffix = (platform === 'linux' && libc === 'musl' ? '-musl' : '') + (baseline ? '-baseline' : '');
    return `bun-${platform === 'win32' ? 'windows' : platform}-${arch === 'arm64' ? 'aarch64' : 'x64'}${suffix}.zip`;
  }
  const target = platform === 'win32' ? 'pc-windows-msvc' : platform === 'darwin' ? 'apple-darwin' : `unknown-linux-${libc === 'musl' ? 'musl' : 'gnu'}`;
  return `uv-${arch === 'arm64' ? 'aarch64' : 'x86_64'}-${target}.${platform === 'win32' ? 'zip' : 'tar.gz'}`;
}

/** Both vendors publish sha256sum lines. Only the exact asset name can authorize it. */
export function parseRuntimeChecksum(checksums: string, assetName: string): string {
  const matches = checksums.split(/\r?\n/).flatMap(line => {
    const match = /^([0-9a-f]{64})[ \t]+\*?([^\r\n]+)$/i.exec(line);
    return match && match[2] === assetName ? [match[1].toLowerCase()] : [];
  });
  if (matches.length !== 1) throw new Error(`Expected one SHA-256 entry for ${assetName}, found ${matches.length}`);
  return matches[0];
}

type RuntimeFailureStage =
  | 'runtime_checksum_download'
  | 'runtime_asset_download'
  | 'runtime_checksum_invalid'
  | 'runtime_integrity'
  | 'runtime_archive'
  | 'runtime_filesystem'
  | 'runtime_unrunnable'
  | 'runtime_discovery';

class RuntimeProvisionError extends Error {
  constructor(readonly stage: RuntimeFailureStage, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'RuntimeProvisionError';
  }
}

/** Only return installer-owned bounded labels; never forward paths or stderr. */
export function runtimeFailureStage(error: unknown): RuntimeFailureStage | undefined {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (current instanceof RuntimeProvisionError) return current.stage;
    current = current.cause;
  }
  return undefined;
}

function runtimeStage<T>(stage: RuntimeFailureStage, action: () => T): T {
  try { return action(); }
  catch (error) {
    if (error instanceof RuntimeProvisionError) throw error;
    throw new RuntimeProvisionError(stage, error);
  }
}

// Bun already handles the proxy environment. npx runs on Node, where fetch
// otherwise tries a direct connection even when npm used a corporate proxy.
export async function downloadRuntimeAsset(
  url: string,
  timeoutMs: number,
  options: RuntimeDownloadOptions = {},
): Promise<Buffer> {
  const deadline = timeoutMs === 0 ? undefined : Date.now() + timeoutMs;
  const { http_proxy, HTTP_PROXY, https_proxy, HTTPS_PROXY } = process.env;
  if (process.versions.bun || !(https_proxy || HTTPS_PROXY || http_proxy || HTTP_PROXY)) {
    return fetchRuntimeAsset(url, deadline, options);
  }

  const { EnvHttpProxyAgent } = await import('undici');
  let dispatcher: Dispatcher;
  try {
    dispatcher = new EnvHttpProxyAgent();
  } catch {
    // An invalid proxy URL may contain credentials. Never echo it or fall back to direct access.
    throw new Error('Invalid HTTP_PROXY or HTTPS_PROXY configuration for runtime downloads');
  }
  try {
    return await fetchRuntimeAsset(url, deadline, options, dispatcher);
  } finally {
    await dispatcher.destroy();
  }
}

/** How long a download with a backup source may go without a single new byte. */
export const RUNTIME_DOWNLOAD_STALL_MS = 30_000;

/** Throws once the bytes still missing can't arrive before the deadline at the speed seen so far. */
export function assertDownloadCanFinish(received: number, total: number, elapsedMs: number, remainingMs: number): void {
  if (elapsedMs < RUNTIME_DOWNLOAD_STALL_MS || total <= 0) return;
  if ((received / elapsedMs) * remainingMs < total - received) {
    throw new Error(`Runtime asset download is too slow to finish (${received} of ${total} bytes in ${Math.round(elapsedMs / 1000)}s)`);
  }
}

async function unlessStalled<T>(stall: AbortController, next: Promise<T>): Promise<T> {
  const timer = setTimeout(() => stall.abort(new Error('Runtime asset download stalled')), RUNTIME_DOWNLOAD_STALL_MS);
  try { return await next; } finally { clearTimeout(timer); }
}

async function readRuntimeBody(response: Response, deadline: number | undefined, stall: AbortController): Promise<Buffer> {
  if (!response.body) return Buffer.from(await response.arrayBuffer());
  // Content-Length counts compressed bytes, so it says nothing about a body the server encoded.
  const total = response.headers.has('content-encoding') ? 0 : Number(response.headers.get('content-length')) || 0;
  const startedAt = Date.now();
  const chunks: Uint8Array[] = [];
  let received = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await unlessStalled(stall, reader.read());
      if (done) return Buffer.concat(chunks);
      chunks.push(value);
      received += value.byteLength;
      if (deadline !== undefined) assertDownloadCanFinish(received, total, Date.now() - startedAt, deadline - Date.now());
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
}

/** One retry on transient server/network failures, within one shared deadline.
 * Never retry or bypass integrity verification, permanent HTTP or TLS errors. */
async function fetchRuntimeAsset(
  url: string,
  deadline: number | undefined,
  { abandonIfStuck = false }: RuntimeDownloadOptions,
  dispatcher?: Dispatcher,
): Promise<Buffer> {
  for (let attempt = 0; ; attempt++) {
    const remaining = deadline === undefined ? 0 : deadline - Date.now();
    if (deadline !== undefined && remaining <= 0) throw new Error('Runtime asset download timed out');
    const timeout = deadline === undefined ? undefined : AbortSignal.timeout(remaining);
    // Setting the install timeout to 0 turns off every download limit, this one included.
    const stall = abandonIfStuck && timeout ? new AbortController() : undefined;
    const signal = stall && timeout ? AbortSignal.any([stall.signal, timeout]) : timeout;
    try {
      const options: RequestInit & { dispatcher?: Dispatcher } = { signal, redirect: 'follow' };
      if (dispatcher) options.dispatcher = dispatcher;
      const response = await (stall ? unlessStalled(stall, fetch(url, options)) : fetch(url, options));
      if (!response.ok) {
        const transient = [500, 502, 503, 504].includes(response.status);
        await response.body?.cancel().catch(() => {});
        if (attempt === 0 && transient && !response.headers.has('retry-after') && !signal?.aborted) continue;
        throw new Error(`GET ${url} answered HTTP ${response.status}`);
      }
      return stall ? await readRuntimeBody(response, deadline, stall) : Buffer.from(await response.arrayBuffer());
    } catch (error) {
      const code = (error as { cause?: { code?: string } })?.cause?.code;
      if (attempt === 0 && ['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'].includes(code ?? '') && !signal?.aborted) continue;
      throw error;
    }
  }
}

/** Read selected regular files only; archive paths are never used as disk paths. */
function runtimeExecutables(archive: Buffer, assetName: string, binaries: string[], folders: string[]): Map<string, Buffer> {
  const extracted = new Map<string, Buffer>();
  const select = (name: string): string | undefined => binaries.find(binary => folders.some(folder => name === `${folder}${binary}`));
  const add = (binary: string, bytes: Buffer): void => {
    if (extracted.has(binary)) throw new Error(`Duplicate ${binary} in ${assetName}`);
    if (!bytes.length) throw new Error(`Empty ${binary} in ${assetName}`);
    extracted.set(binary, bytes);
  };
  if (assetName.endsWith('.zip')) {
    // Follow tree-sitter-cli-conda's central-directory reader, also accepting
    // deflated entries. No external extraction tool or runtime package is needed.
    let eocd = -1;
    for (let offset = archive.length - 22; offset >= Math.max(0, archive.length - 22 - 0xffff); offset--) {
      if (archive.readUInt32LE(offset) === 0x06054b50 && offset + 22 + archive.readUInt16LE(offset + 20) === archive.length) {
        eocd = offset;
        break;
      }
    }
    if (eocd < 0) throw new Error(`No ZIP central directory in ${assetName}`);
    const entries = archive.readUInt16LE(eocd + 10);
    const centralStart = archive.readUInt32LE(eocd + 16);
    const centralEnd = centralStart + archive.readUInt32LE(eocd + 12);
    if (archive.readUInt32LE(eocd + 4) !== 0 || archive.readUInt16LE(eocd + 8) !== entries || centralEnd > eocd) {
      throw new Error(`Unsupported ZIP central directory in ${assetName}`);
    }
    let offset = centralStart;
    for (let entry = 0; entry < entries; entry++) {
      if (offset + 46 > centralEnd || archive.readUInt32LE(offset) !== 0x02014b50) {
        throw new Error(`Corrupt ZIP central directory in ${assetName}`);
      }
      const method = archive.readUInt16LE(offset + 10);
      const compressedSize = archive.readUInt32LE(offset + 20);
      const size = archive.readUInt32LE(offset + 24);
      const nameLength = archive.readUInt16LE(offset + 28);
      const next = offset + 46 + nameLength + archive.readUInt16LE(offset + 30) + archive.readUInt16LE(offset + 32);
      if (next > centralEnd) throw new Error(`Truncated ZIP entry in ${assetName}`);
      const name = archive.toString('utf8', offset + 46, offset + 46 + nameLength);
      const binary = select(name);
      if (binary) {
        const fileType = (archive.readUInt32LE(offset + 38) >>> 16) & 0o170000;
        if (fileType !== 0 && fileType !== 0o100000) throw new Error(`${name} is not a regular file`);
        if ((archive.readUInt16LE(offset + 8) & 1) || ![0, 8].includes(method)) {
          throw new Error(`Unsupported ZIP compression for ${name}`);
        }
        const local = archive.readUInt32LE(offset + 42);
        if (local + 30 > centralStart || archive.readUInt32LE(local) !== 0x04034b50) {
          throw new Error(`Corrupt ZIP local header for ${name}`);
        }
        const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
        if (start + compressedSize > centralStart) throw new Error(`Truncated ZIP data for ${name}`);
        const compressed = archive.subarray(start, start + compressedSize);
        const bytes = method === 0 ? compressed : inflateRawSync(compressed);
        if (bytes.length !== size) throw new Error(`Incorrect ZIP entry size for ${name}`);
        add(binary, bytes);
      }
      offset = next;
    }
  } else {
    // Like tree-sitter-cli-conda's tar reader, but for gzip archives (uv's own and npm's).
    const tar = gunzipSync(archive);
    const field = (header: Buffer, start: number, length: number): string =>
      header.subarray(start, start + length).toString('utf8').split('\0')[0];
    for (let offset = 0; offset < tar.length;) {
      if (offset + 512 > tar.length) throw new Error(`Truncated tar header in ${assetName}`);
      const header = tar.subarray(offset, offset + 512);
      if (header.every(byte => byte === 0)) break;
      const prefix = field(header, 345, 155);
      const name = (prefix ? `${prefix}/` : '') + field(header, 0, 100);
      const sizeField = field(header, 124, 12).trim();
      if (!/^[0-7]+$/.test(sizeField)) throw new Error(`Invalid tar entry size in ${assetName}`);
      const size = parseInt(sizeField, 8);
      const start = offset + 512;
      const end = start + Math.ceil(size / 512) * 512;
      if (!Number.isSafeInteger(end) || end > tar.length) throw new Error(`Truncated tar entry in ${assetName}`);
      const binary = select(name.replace(/^\.\//, ''));
      if (binary) {
        if (header[156] !== 0 && header[156] !== 0x30) throw new Error(`${name} is not a regular file`);
        add(binary, tar.subarray(start, start + size));
      }
      offset = end;
    }
  }
  if (!extracted.has(binaries[0])) throw new Error(`No ${binaries[0]} executable in ${assetName}`);
  return extracted;
}

/** A verified archive and the folders inside it that may hold the executables. */
interface RuntimeArchive {
  bytes: Buffer;
  fileName: string;
  folders: string[];
}

const PUBLIC_NPM_REGISTRY = 'https://registry.npmjs.org';

/** npx passes on the registry this person's npm uses, often a nearby mirror. Only a plain https one can be fetched without npm. */
export function bunPackageRegistries(env: NodeJS.ProcessEnv = process.env): string[] {
  const registries: string[] = [];
  try {
    const configured = new URL(env.npm_config_registry ?? '');
    if (configured.protocol === 'https:' && !configured.username && !configured.password) {
      registries.push(`${configured.origin}${configured.pathname}`.replace(/\/+$/, ''));
    }
  } catch {
    // No registry configured, or not a URL.
  }
  return [...new Set([...registries, PUBLIC_NPM_REGISTRY])];
}

/** The one SHA-512 a registry publishes for a package, in base64. */
function publishedSha512(name: string, integrity: unknown): string {
  const digest = /(?:^|\s)sha512-([A-Za-z0-9+/]{86}==)(?:\s|$)/.exec(String(integrity))?.[1];
  if (!digest) throw new Error(`No SHA-512 is published for @oven/${name}`);
  return digest;
}

function verifiedBunPackage(name: string, bytes: Buffer, expected: string): RuntimeArchive {
  const actual = createHash('sha512').update(bytes).digest('base64');
  if (actual !== expected) {
    throw new RuntimeProvisionError('runtime_integrity', new Error(
      `@oven/${name} has SHA-512 ${actual}, not the published ${expected}; it was not opened`,
    ));
  }
  return { bytes, fileName: `${name}.tgz`, folders: ['package/bin/'] };
}

/**
 * npm fetches Bun's package the way it fetched this installer: same registry,
 * proxy, certificates and sign-in. A direct download knows none of the proxy
 * settings in .npmrc, and can't use a mirror reached over plain http.
 */
async function bunArchiveThroughNpm(name: string, runNpm: typeof runNpmStrict, remainingMs: () => number): Promise<RuntimeArchive> {
  const folder = mkdtempSync(join(tmpdir(), 'claude-mem-bun-'));
  const npm = async (stage: RuntimeFailureStage, args: string[]): Promise<string> => {
    const timeoutMs = remainingMs();
    if (timeoutMs <= 0) throw new RuntimeProvisionError(stage, new Error('npm had no time left to download Bun'));
    const { code, stdout, stderr, timedOut } = await runNpm(folder, args, timeoutMs);
    if (code === 0) return stdout;
    const reason = npmErrorCode(stderr);
    throw new RuntimeProvisionError(
      reason === 'EINTEGRITY' ? 'runtime_integrity' : stage,
      new Error(`npm could not download @oven/${name} (${timedOut ? 'timed out' : reason ?? `exit ${code}`})`),
    );
  };
  try {
    const page = await npm('runtime_checksum_download', ['view', `@oven/${name}@latest`, 'version', 'dist.integrity', '--json']);
    const { version, expected } = runtimeStage('runtime_checksum_invalid', () => {
<<<<<<< HEAD
      const published = JSON.parse(page) as { version: string; 'dist.integrity': string };
=======
      // npm 12 answers with a list of one, older versions with the entry itself.
      const [published] = [JSON.parse(page)].flat() as Array<{ version: string; 'dist.integrity': string }>;
>>>>>>> fix/bun-through-npm
      // It goes into a command line next.
      if (!/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?$/.test(published.version)) throw new Error(`No usable version is published for @oven/${name}`);
      return { version: published.version, expected: publishedSha512(name, published['dist.integrity']) };
    });
<<<<<<< HEAD
    await npm('runtime_asset_download', ['pack', `@oven/${name}@${version}`, '--ignore-scripts', '--json']);
=======
    await npm('runtime_asset_download', ['pack', `@oven/${name}@${version}`, '--ignore-scripts', '--json', '--pack-destination=.', '--dry-run=false']);
>>>>>>> fix/bun-through-npm
    const bytes = runtimeStage('runtime_asset_download', () => {
      const archives = readdirSync(folder).filter(file => file.endsWith('.tgz'));
      if (archives.length !== 1) throw new Error(`npm left ${archives.length} archives for @oven/${name}`);
      return readFileSync(join(folder, archives[0]));
    });
    return verifiedBunPackage(name, bytes, expected);
  } finally {
    // A locked temporary folder must not decide how the install ends.
    try { rmSync(folder, { recursive: true, force: true, maxRetries: 3 }); } catch { /* The system clears its temporary folder. */ }
  }
}

/**
 * The same build from Bun's own npm package, named like its GitHub archive.
 * GitHub's download servers can't be reached from everywhere (China above all),
 * while npm answered moments ago, or this installer would not be running. So
 * npm is asked first, and the registries directly only when npm can't be run.
 * The archive is checked against the digest the registry publishes for it.
 */
async function bunArchiveFromNpm(
  assetName: string,
  download: (url: string, stage: RuntimeFailureStage) => Promise<Buffer>,
  runNpm: typeof runNpmStrict | undefined,
  remainingMs: () => number,
): Promise<RuntimeArchive> {
  const name = assetName.replace(/\.zip$/, '');
  let npmError: unknown;
  if (runNpm) {
    try { return await bunArchiveThroughNpm(name, runNpm, remainingMs); }
    catch (error) {
      if (runtimeFailureStage(error) === 'runtime_integrity') throw error;
      npmError = error;
    }
  }
  let lastError: unknown;
  for (const registry of bunPackageRegistries()) {
    try {
      const manifest = await download(`${registry}/@oven%2f${name}/latest`, 'runtime_checksum_download');
      const { tarball, expected } = runtimeStage('runtime_checksum_invalid', () => {
        const { dist } = JSON.parse(manifest.toString('utf8')) as { dist: { tarball: string; integrity: string } };
        const digest = publishedSha512(name, dist.integrity);
        if (!dist.tarball.startsWith('https://')) throw new Error(`No https download is published for @oven/${name}`);
        return { tarball: dist.tarball, expected: digest };
      });
      return verifiedBunPackage(name, await download(tarball, 'runtime_asset_download'), expected);
    } catch (error) {
      // Bytes that fail verification end the install. Nothing else is tried after them.
      if (runtimeFailureStage(error) === 'runtime_integrity') throw error;
      lastError = error;
    }
  }
  throw npmError === undefined ? lastError : new Error(`${(npmError as Error).message}; ${lastError instanceof Error ? lastError.message : String(lastError)}`, { cause: lastError });
}

/**
 * Move a staged executable into place. Security programs on some Windows PCs
 * keep a new program open for longer than the rename waits. They still let the
 * same verified bytes be written, so with nothing there to lose, write them.
 */
async function placeRuntimeExecutable(
  staged: string,
  target: string,
  bytes: Buffer,
  platform: NodeJS.Platform,
  runs: RuntimeExecutableProbe | null,
): Promise<void> {
  try {
    renameWithWindowsRetry(staged, target, renameSync, platform === 'win32');
    return;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (platform !== 'win32' || !WINDOWS_RENAME_RETRY_CODES.has(code) || existsSync(target)) throw error;
    let created = false;
    try {
      const file = openSync(target, 'wx');
      created = true;
      try { writeFileSync(file, bytes); } finally { closeSync(file); }
      if (!runs || await runs(target)) return;
    } catch {
      // Report why the move failed, not why the second try did.
    }
    if (created) {
      try { rmSync(target, { force: true, maxRetries: 3 }); } catch { /* The next install repairs a file that doesn't run. */ }
    }
    throw error;
  }
}

/**
 * Verify before opening the archive; stage complete binaries beside their
 * destination and install them only after the staged primary runs.
 */
export async function installRuntimeRelease(
  tool: RuntimeTool,
  executablePath: string,
  downloadReleaseAsset: RuntimeReleaseAssetDownload = downloadRuntimeAsset,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  libc: RuntimeLibc = detectRuntimeLibc(platform),
  probes: RuntimeInstallProbes = {},
): Promise<void> {
  const probeExecutable = probes.probeExecutable ?? stagedExecutableRuns;
  const translated = platform === 'darwin' && arch === 'x64' && (probes.isRosettaTranslated ?? isRosettaTranslated)();
  const assetArch = translated ? 'arm64' : arch;
  const assetName = runtimeReleaseAsset(tool, platform, assetArch, libc);
  // Bun's installers pick the baseline build on x64 CPUs without AVX2 (old
  // CPUs, many VMs). Rather than read CPU flags, try the baseline when the
  // regular build doesn't run here.
  const assetNames = tool === 'bun' && assetArch === 'x64'
    ? [assetName, runtimeReleaseAsset(tool, platform, assetArch, libc, true)]
    : [assetName];
  const baseUrl = `https://github.com/${tool === 'bun' ? 'oven-sh/bun' : 'astral-sh/uv'}/releases/latest/download`;
  const deadline = INSTALL_TIMEOUT_MS === 0 ? undefined : Date.now() + INSTALL_TIMEOUT_MS;
  const download = async (url: string, stage: RuntimeFailureStage, options?: RuntimeDownloadOptions): Promise<Buffer> => {
    try {
      const remainingMs = deadline === undefined ? 0 : deadline - Date.now();
      if (deadline !== undefined && remainingMs <= 0) throw new Error(`${tool} release download timed out`);
      return await downloadReleaseAsset(url, remainingMs, options);
    } catch (error) { throw new RuntimeProvisionError(stage, error); }
  };
  let checksums: string | undefined;
  // Only Bun has a second source, and only Bun is required to install.
  const hasBackup = tool === 'bun';
  const archiveFromGitHub = async (name: string): Promise<RuntimeArchive> => {
    checksums ??= (await download(`${baseUrl}/${tool === 'bun' ? 'SHASUMS256.txt' : `${assetName}.sha256`}`, 'runtime_checksum_download', { abandonIfStuck: hasBackup })).toString('utf8');
    const published = checksums;
    const expected = runtimeStage('runtime_checksum_invalid', () => parseRuntimeChecksum(published, name));
    // Downloads stay in memory, so a failed request or verification leaves no partial file.
    const bytes = await download(`${baseUrl}/${name}`, 'runtime_asset_download', { abandonIfStuck: hasBackup });
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== expected) {
      throw new RuntimeProvisionError('runtime_integrity', new Error(`${name} has SHA-256 ${actual}, not the vendor's ${expected}; it was not opened`));
    }
    return { bytes, fileName: name, folders: ['', `${name.replace(/\.(zip|tar\.gz)$/, '')}/`] };
  };
  let gitHubError: unknown;
  const verifiedArchive = async (name: string): Promise<RuntimeArchive> => {
    if (gitHubError === undefined) {
      try { return await archiveFromGitHub(name); }
      catch (error) {
        // Only a download that never arrived has a backup. Bytes or checksums that are wrong still stop the install.
        if (!hasBackup || !['runtime_checksum_download', 'runtime_asset_download'].includes(runtimeFailureStage(error) ?? '')) throw error;
        gitHubError = error;
      }
    }
    try { return await bunArchiveFromNpm(name, download, probes.runNpm, () => deadline === undefined ? Infinity : deadline - Date.now()); }
    catch (error) {
      const stage = runtimeFailureStage(error);
      if (stage === 'runtime_integrity') throw error;
      throw new RuntimeProvisionError(runtimeFailureStage(gitHubError)!, new Error(
        `${(gitHubError as Error).message}; the backup download failed too: ${error instanceof Error ? error.message : String(error)}`,
        { cause: gitHubError },
      ));
    }
  };
  const suffix = platform === 'win32' ? '.exe' : '';
  const binaries = tool === 'bun' ? [`bun${suffix}`] : [`uv${suffix}`, `uvx${suffix}`];
  const notRunnable: string[] = [];
  for (const name of assetNames) {
    const archive = await verifiedArchive(name);
    const extracted = runtimeStage('runtime_archive', () => runtimeExecutables(archive.bytes, archive.fileName, binaries, archive.folders));
    const binDir = dirname(executablePath);
    const stagingDir = runtimeStage('runtime_filesystem', () => {
      mkdirSync(binDir, { recursive: true });
      return mkdtempSync(join(binDir, '.runtime-'));
    });
    try {
      for (const [binary, bytes] of extracted) {
        const staged = join(stagingDir, binary);
        runtimeStage('runtime_filesystem', () => {
          writeFileSync(staged, bytes);
          if (platform !== 'win32') chmodSync(staged, 0o755);
        });
      }
      // A build this CPU can't run must never replace a working binary.
      let runnable: boolean;
      try { runnable = await probeExecutable(join(stagingDir, binaries[0])); }
      catch (error) { throw new RuntimeProvisionError('runtime_unrunnable', error); }
      if (!runnable) {
        notRunnable.push(name);
        continue;
      }
      // Install the primary executable last, after its optional companion.
      for (const binary of [...binaries].reverse()) {
        const bytes = extracted.get(binary);
        if (bytes) {
          const primary = binary === binaries[0];
          try {
            await placeRuntimeExecutable(join(stagingDir, binary), primary ? executablePath : join(binDir, binary), bytes, platform, primary ? probeExecutable : null);
          } catch (error) { throw new RuntimeProvisionError('runtime_filesystem', error); }
        }
      }
      return;
    } finally {
      // A Windows handle can outlive the probe. A locked temporary directory
      // must neither undo a successful install nor mask the original failure.
      try {
        rmSync(stagingDir, { recursive: true, force: true, maxRetries: platform === 'win32' ? 3 : 0 });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code ?? '';
        if (platform !== 'win32' || !(WINDOWS_RENAME_RETRY_CODES.has(code) || code === 'ENOTEMPTY')) throw error;
        console.warn(`claude-mem: temporary ${tool} directory still busy after cleanup retries (${code})`);
      }
    }
  }
  throw new RuntimeProvisionError('runtime_unrunnable', new Error(
    `${notRunnable.join(' and ')} verified but \`${binaries[0]} --version\` did not run on this machine; nothing was installed`,
  ));
}

/** Install verified Bun binaries, then confirm the binary is resolvable. */
async function runBunInstaller(): Promise<void> {
  await installRuntimeRelease('bun', bunCommonPaths()[0], undefined, undefined, undefined, undefined, { runNpm: runNpmStrict });

  if (!isBunInstalled()) {
    throw new RuntimeProvisionError('runtime_discovery', new Error(
      'Bun installation completed but binary not found. Please restart your terminal and try again.',
    ));
  }
}

async function installBun(): Promise<void> {
  try {
    await runBunInstaller();
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    const manualInstructions = IS_WINDOWS
      ? '  - winget install Oven-sh.Bun\n  - Or: powershell -c "irm https://bun.sh/install.ps1 | iex"'
      : '  - curl -fsSL https://bun.sh/install | bash\n  - Or: brew install oven-sh/bun/bun';
    throw new Error(
      `Failed to install Bun. Please install manually:\n${manualInstructions}\nThen restart your terminal and try again.\n` +
        `Underlying error: ${describeExecError(err)}`,
      { cause: err },
    );
  }
}

/** Install verified uv binaries, then confirm the binary is resolvable. */
async function runUvInstaller(): Promise<void> {
  await installRuntimeRelease('uv', uvCommonPaths()[0]);

  if (!isUvInstalled()) {
    throw new RuntimeProvisionError('runtime_discovery', new Error(
      'uv installation completed but binary not found. Please restart your terminal and try again.',
    ));
  }
}

async function installUv(): Promise<void> {
  try {
    await runUvInstaller();
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    const manualInstructions = IS_WINDOWS
      ? '  - winget install astral-sh.uv\n  - Or: powershell -c "irm https://astral.sh/uv/install.ps1 | iex"'
      : '  - curl -LsSf https://astral.sh/uv/install.sh | sh\n  - Or: brew install uv (macOS)';
    throw new Error(
      `Failed to install uv. Please install manually:\n${manualInstructions}\nThen restart your terminal and try again.\n` +
        `Underlying error: ${describeExecError(err)}`,
      { cause: err },
    );
  }
}

/**
 * Subpath imports the bundled worker requires transitively (via
 * @modelcontextprotocol/sdk / @anthropic-ai/claude-agent-sdk). A stale/partial
 * install can leave the `zod` directory present while these subpath exports fail
 * to resolve — surfacing later as a runtime `Cannot find module 'zod/v3'`. We
 * assert them at install time so a broken closure fails LOUD here. Version-agnostic:
 * we resolve subpaths, never a pinned version.
 */
const ZOD_REQUIRED_SUBPATHS = ['zod/v3', 'zod/v4', 'zod/v4-mini'] as const;

export function verifyCriticalModules(targetDir: string, options: { staged?: boolean; assertStage?: () => void } = {}): void {
  // A dependency process ran asynchronously. Verify that we still own
  // its working directory before even reading the package manifest.
  options.assertStage?.();
  const pkg = JSON.parse(readFileSync(join(targetDir, 'package.json'), 'utf-8'));
  const dependencies = Object.keys(pkg.dependencies || {});
  // Never load a native module from a parent folder during preparation.
  if (options.staged) {
    const missing = findMissingPluginDependencies(targetDir);
    if (missing.length) throw new Error('Prepared plugin is missing dependencies: ' + missing.join(', '));
  }

  const nodeModulesPath = join(targetDir, 'node_modules');
  // A require anchored inside the install tree so require.resolve honors the
  // installed package.json `exports` map for subpath resolution.
  const requireFromTarget = createRequire(join(nodeModulesPath, 'noop.js'));
  const resolvePaths = [nodeModulesPath];

  const unresolvable: string[] = [];

  // Each declared dependency must be installed, not merely a directory on disk.
  for (const dep of dependencies) {
    try {
      requireFromTarget.resolve(dep, { paths: resolvePaths });
    } catch {
      // [ANTI-PATTERN IGNORED]: bare-name resolve failure is the probed signal here
      // (expected for bin-only packages); genuinely missing deps are collected in
      // `unresolvable` and surfaced as a loud install failure after the loop.
      // Bare-name resolution can fail for a perfectly-installed package that has
      // no importable entry point — e.g. bin-only packages like `tree-sitter-cli`
      // (package.json has `bin` but no `main`/`module`/`exports`/`index.js`).
      // Fall back to resolving its package.json to distinguish "installed but
      // bin-only" from "genuinely missing": a truly absent package fails both.
      // This preserves the original "is it installed" guarantee while still
      // upgrading from directory-existence to real module resolution (#2730).
      try {
        requireFromTarget.resolve(`${dep}/package.json`, { paths: resolvePaths });
      } catch {
        unresolvable.push(dep);
      }
    }
  }

  // zod ships its public API behind subpath exports the worker bundle requires.
  // The package dir existing does NOT imply these subpaths resolve (#2730).
  if (dependencies.includes('zod')) {
    for (const subpath of ZOD_REQUIRED_SUBPATHS) {
      try {
        requireFromTarget.resolve(subpath, { paths: resolvePaths });
      } catch {
        // [ANTI-PATTERN IGNORED]: subpath resolve failure is the condition being
        // probed; it is collected in `unresolvable` and surfaced as a loud
        // install failure below.
        unresolvable.push(subpath);
      }
    }
  }

  // Resolving sharp's JavaScript entry does not load its platform-specific
  // optional package. A missing native decoder must fail install/repair here,
  // rather than silently disabling image capture in an otherwise healthy worker.
  if (dependencies.includes('sharp')) {
    options.assertStage?.();
    try {
      if (options.staged) {
        // A native module loaded into this installer can keep a DLL open
        // on Windows. Let the verifier exit before moving the staged cache.
        const probe = spawnSync(process.execPath, ['-e', 'require(process.argv[1])', requireFromTarget.resolve('sharp')], {
          cwd: targetDir, stdio: 'ignore', windowsHide: true, timeout: 30_000, killSignal: 'SIGKILL',
        });
        if (probe.status !== 0) unresolvable.push('sharp (native decoder)');
      } else {
        requireFromTarget('sharp');
      }
    } catch {
      unresolvable.push('sharp (native decoder)');
    }
  }

  if (unresolvable.length > 0) {
    throw new Error(
      `Post-install check failed: unresolvable modules: ${unresolvable.join(', ')}`,
    );
  }
}

/** Build an ephemeral summary so callers (e.g. repair) may omit it. */
function summaryOrEphemeral(summary?: InstallSummary): InstallSummary {
  return summary ?? { warnings: [], failedIDEs: [] };
}

export async function ensureBun(summary?: InstallSummary): Promise<{ bunPath: string; version: string }> {
  const sum = summaryOrEphemeral(summary);
  if (!isBunInstalled()) {
    // installBun throws a platform-specific Error on failure; route it through
    // the central decision point so it becomes a loud ABORT (bun is mandatory
    // for hooks — there is no opt-out).
    try {
      await installBun();
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      // installerError(ABORT) reports the cause loudly and always throws.
      installerError(ErrorSeverity.ABORT, {
        component: 'bun-install',
        phase: 'setup-runtime',
        cause: err,
        remediation: platformBunRemediation(),
      }, sum);
    }
  }

  let bunPath = getBunPath();
  if (!bunPath && !IS_WINDOWS) {
    bunPath = bunCommonPaths().find(existsSync) ?? null;
  }
  if (!bunPath) {
    installerError(ErrorSeverity.ABORT, {
      component: 'bun-install',
      phase: 'setup-runtime',
      cause: new RuntimeProvisionError('runtime_discovery', new Error('Bun executable not found after auto-install attempt')),
      remediation: platformBunRemediation(),
    }, sum);
    throw new Error('unreachable'); // installerError(ABORT) always throws
  }

  let version = getBunVersion(bunPath);
  if (!version) {
    // A fresh binary sometimes needs a moment before --version responds.
    await new Promise((r) => setTimeout(r, 1000));
    version = getBunVersion(bunPath);
  }
  if (!version) {
    installerError(ErrorSeverity.WARN_CONTINUE, {
      component: 'bun-version-probe',
      phase: 'setup-runtime',
      cause: new Error(`Bun at ${bunPath} did not respond to --version after retry`),
    }, sum);
    return { bunPath, version: 'unknown' };
  }
  // The launcher's existing minimum also supports filtered workspace installs
  // and the shipped text lockfile. Reject older runtimes before installing.
  if (!bunVersionHonoursBunBeBun(version)) {
    installerError(ErrorSeverity.ABORT, {
      component: 'bun-version-probe',
      phase: 'setup-runtime',
      cause: new Error(`Bun ${version} at ${bunPath} is older than ${MINIMUM_BUN_VERSION_FOR_BUN_BE_BUN}, which the claude-mem installer and launcher need`),
      remediation: 'Run `bun upgrade` (or update Bun with your version manager), then re-run `npx claude-mem install`.',
    }, sum);
  }
  return { bunPath, version };
}

export async function ensureUv(
  summary?: InstallSummary,
  options: { allowVectorSearchOptOut?: boolean } = {},
): Promise<{ uvPath: string; version: string }> {
  const sum = summaryOrEphemeral(summary);
  if (!isUvInstalled()) {
    try {
      await installUv();
    } catch (error: unknown) {
      const err = error instanceof Error ? error : new Error(String(error));
      if (options.allowVectorSearchOptOut && userHasOptedOutOfVectorSearch()) {
        installerError(ErrorSeverity.WARN_CONTINUE, {
          component: 'uv-install',
          phase: 'setup-runtime',
          cause: err,
        }, sum);
        return { uvPath: '', version: 'unknown' };
      }
      // installerError(ABORT) reports the cause loudly and always throws.
      installerError(ErrorSeverity.ABORT, {
        component: 'uv-install',
        phase: 'setup-runtime',
        cause: err,
        remediation: platformUvRemediation(),
      }, sum);
    }
  }

  let uvPath = getUvPath();
  if (!uvPath && !IS_WINDOWS) {
    // Re-probe the known uv bin dirs directly — PATH may not yet include
    // ~/.local/bin in the current shell even though the install just wrote the
    // binary there.
    uvPath = uvCommonPaths().find(existsSync) ?? null;
  }
  if (!uvPath) {
    if (options.allowVectorSearchOptOut && userHasOptedOutOfVectorSearch()) {
      installerError(ErrorSeverity.WARN_CONTINUE, {
        component: 'uv-install',
        phase: 'setup-runtime',
        cause: new Error('uv binary not found after install; vector search disabled — continuing.'),
      }, sum);
      return { uvPath: '', version: 'unknown' };
    }
    installerError(ErrorSeverity.ABORT, {
      component: 'uv-install',
      phase: 'setup-runtime',
      cause: new RuntimeProvisionError('runtime_discovery', new Error('uv binary not found after auto-install attempt')),
      remediation: platformUvRemediation(),
    }, sum);
    throw new Error('unreachable'); // installerError(ABORT) always throws
  }

  let version = getUvVersion(uvPath);
  if (!version) {
    await new Promise((r) => setTimeout(r, 1000));
    version = getUvVersion(uvPath);
  }
  if (!version) {
    installerError(ErrorSeverity.WARN_CONTINUE, {
      component: 'uv-version-probe',
      phase: 'setup-runtime',
      cause: new Error(`uv at ${uvPath} did not respond to --version after retry`),
    }, sum);
    return { uvPath, version: 'unknown' };
  }
  return { uvPath, version };
}

const BUN_INSTALL_MAX_BUFFER = 16 * 1024 * 1024;

/**
 * Bun takes a proxy from the environment only, and npm often has it in .npmrc.
 * npx passes that on as npm_config_*, so hand it to Bun under the names it reads.
 * A proxy already in the environment wins.
 */
export function bunInstallEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
<<<<<<< HEAD
  const { npm_config_proxy: proxy, npm_config_https_proxy: httpsProxy = proxy, npm_config_noproxy: noProxy } = env;
  if (!httpsProxy || env.https_proxy || env.HTTPS_PROXY || env.http_proxy || env.HTTP_PROXY) return env;
=======
  const { npm_config_proxy: proxy, npm_config_noproxy: noProxy } = env;
  // npm uses `proxy` for https too when `https-proxy` is unset or empty.
  const httpsProxy = env.npm_config_https_proxy || proxy;
  if (!httpsProxy || ['https_proxy', 'http_proxy', 'all_proxy'].some(name => env[name] || env[name.toUpperCase()])) return env;
>>>>>>> fix/bun-through-npm
  return {
    ...env,
    HTTPS_PROXY: httpsProxy,
    HTTP_PROXY: proxy || httpsProxy,
    ...(noProxy && !env.no_proxy && !env.NO_PROXY ? { NO_PROXY: noProxy } : {}),
  };
}

/**
 * A Windows batch shim is a cmd.exe parent of Bun, not Bun itself. Do not
 * let execFile's timeout or maxBuffer kill that parent before taskkill can
 * enumerate its descendants. Wait for the tree kill before reporting failure.
 */
function runBunShimInstall(invocation: CommandInvocation, cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(invocation.command, invocation.args, {
      cwd,
      env: bunInstallEnv(),
      windowsVerbatimArguments: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let settled = false;
    let stopping = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(Object.assign(error, {
        stdout: Buffer.concat(stdout).toString(),
        stderr: Buffer.concat(stderr).toString(),
      }));
      else resolve();
    };

    const stop = (reason: string) => {
      if (settled || stopping) return;
      stopping = true;
      clearTimeout(timer);
      const cleanup = (error?: Error | null) => {
        // Only fall back to terminating the wrapper AFTER taskkill completed
        // or failed. Do not leave inherited output pipes keeping Node alive.
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(new Error(error ? reason + '; Windows process-tree cleanup failed: ' + error.message : reason));
      };
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
        cleanup(new Error('Windows shim exited before its process tree could be terminated'));
        return;
      }
      const systemRoot = process.env.SystemRoot || process.env.SYSTEMROOT || process.env.windir || 'C:\\Windows';
      execFile(join(systemRoot, 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], {
        timeout: 5000,
        windowsHide: true,
        shell: false,
      }, cleanup);
    };

    const collect = (chunks: Buffer[], bytes: number, chunk: Buffer, stream: string): number => {
      const remaining = BUN_INSTALL_MAX_BUFFER - bytes;
      if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
      if (chunk.length > remaining) stop(stream + ' exceeded Bun install maxBuffer');
      return Math.min(bytes + chunk.length, BUN_INSTALL_MAX_BUFFER);
    };
    child.stdout?.on('data', (chunk: Buffer) => { stdoutBytes = collect(stdout, stdoutBytes, chunk, 'stdout'); });
    child.stderr?.on('data', (chunk: Buffer) => { stderrBytes = collect(stderr, stderrBytes, chunk, 'stderr'); });
    child.on('error', error => { if (!stopping) finish(error); });
    child.on('close', (code, signal) => {
      if (!stopping) finish(code === 0 ? undefined : new Error('Bun install exited with ' + (signal ?? code)));
    });
    if (INSTALL_TIMEOUT_MS > 0) {
      timer = setTimeout(() => stop('Bun install timed out after ' + INSTALL_TIMEOUT_MS + ' ms'), INSTALL_TIMEOUT_MS);
    }
  });
}

/**
 * `optional` also installs the server-runtime workspace's embedder, about
 * 300 MB. Plugin installs select only the root workspace, preserving native
 * optional dependencies such as sharp's platform packages.
 */
export async function installPluginDependencies(
  targetDir: string,
  bunPath: string,
  options: { optional?: boolean; staged?: boolean; assertStage?: () => void } = {},
): Promise<void> {
  if (!existsSync(join(targetDir, 'package.json'))) {
    throw new Error(`installPluginDependencies: no package.json at ${targetDir}`);
  }

  // Per CHANGELOG v12.6.1 -> v12.6.2: tree-sitter-swift's nested
  // tree-sitter-cli postinstall downloads a Rust binary and can hang the
  // install. Bun honors trustedDependencies; npm does not. We additionally
  // pass --ignore-scripts as belt-and-suspenders and bound it with a timeout.
  // Async execFile (not execFileSync): a blocked event loop freezes the
  // installer's clack spinner for the duration of the install, which reads as a
  // stall. Native executables still use execFile without a shell; Windows
  // .cmd/.bat shims need the same cmd-aware invocation as the version probe.
  const invocation = commandInvocation(bunPath, ['install', '--frozen-lockfile', '--ignore-scripts', ...(options.optional ? [] : ['--filter', 'claude-mem-plugin'])]);
  const runBunInstall = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      let stopDeadline = (): void => {};
      const child = execFile(invocation.command, invocation.args, {
        windowsVerbatimArguments: invocation.windowsVerbatimArguments,
        cwd: targetDir,
        env: bunInstallEnv(),
        maxBuffer: BUN_INSTALL_MAX_BUFFER,
        ...(IS_WINDOWS ? { windowsHide: true } : {}),
      }, (error, stdout, stderr) => {
        stopDeadline();
        // execFile errors don't carry stdio; attach so describeExecError can report it.
        if (error) reject(Object.assign(error, { stdout, stderr }));
        else resolve();
      });
      // Not execFile's own timeout, which would count a Mac's sleep.
      if (INSTALL_TIMEOUT_MS > 0) stopDeadline = startAwakeTimeDeadline({ deadlineMs: INSTALL_TIMEOUT_MS }, () => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.kill();
      });
    });

  try {
    await (invocation.windowsVerbatimArguments ? runBunShimInstall(invocation, targetDir) : runBunInstall());
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    throw new Error(`bun install failed in ${targetDir}\n${describeExecError(err)}`);
  }

  verifyCriticalModules(targetDir, options);
}

export function hasServerEmbedder(pluginRoot: string): boolean {
  return existsSync(join(pluginRoot, 'node_modules', '@huggingface', 'transformers', 'package.json'));
}

/** Install the server's embedder into a plugin root that lacks it. */
export async function ensureServerEmbedder(pluginRoot: string, bunPath: string): Promise<void> {
  if (hasServerEmbedder(pluginRoot)) return;
  await installPluginDependencies(pluginRoot, bunPath, { optional: true });
}

/**
 * Provision the tree-sitter CLI in `targetDir` and report a failure at
 * `severity`. `install` passes WARN_CONTINUE: it runs before the sign-in/trial
 * step, and smart_search is not worth an aborted install. `repair` passes
 * ABORT. Returns whether the CLI is usable. `downloadReleaseAsset` exists for
 * tests; callers pass none.
 */
export async function provisionTreeSitterCli(
  targetDir: string,
  severity: ErrorSeverity.ABORT | ErrorSeverity.WARN_CONTINUE,
  summary: InstallSummary,
  installTimeoutMs: number = INSTALL_TIMEOUT_MS,
  downloadReleaseAsset?: TreeSitterReleaseAssetDownload,
): Promise<boolean> {
  try {
    await ensureTreeSitterCliBinary(targetDir, installTimeoutMs, undefined, undefined, downloadReleaseAsset, true);
    return true;
  } catch (error) {
    const err = error instanceof Error ? error : new Error(String(error));
    const processError = err as Error & { code?: number | string; killed?: boolean };
    const failure = processError.killed
      ? 'timed out'
      : typeof processError.code === 'number'
        ? `exited with code ${processError.code}`
        : err.message;
    const matchContext = { component: 'tree-sitter-cli-cache', phase: 'dependency-install' };
    const cause = Object.assign(new Error(`tree-sitter-cli provisioning failed in ${targetDir}: ${failure}`), {
      code: processError.code,
      killed: processError.killed,
    });
    installerError(severity, {
      ...matchContext,
      cause,
      details: describeExecError(err, true).slice(0, 4000),
      ...(severity === ErrorSeverity.WARN_CONTINUE && classifyError(cause, matchContext).id !== 'tree-sitter-cli-cannot-run'
        ? { remediation: 'smart_search and smart_outline stay disabled until the tree-sitter CLI is provisioned: run `npx claude-mem repair`.' }
        : {}),
    }, summary);
    return false;
  }
}

export function readInstallMarker(targetDir: string): MarkerSchema | null {
  const path = markerPath(targetDir);
  if (!existsSync(path)) return null;
  const content = readFileSync(path, 'utf-8');
  try {
    const marker = JSON.parse(content);
    if (marker && typeof marker === 'object' && typeof marker.version === 'string') {
      return marker as MarkerSchema;
    }
  } catch {
    // Legacy installs wrote only the version string as plain text.
  }

  const legacyVersion = content.trim();
  if (LEGACY_VERSION_MARKER_RE.test(legacyVersion)) {
    return { version: legacyVersion.replace(/^v/i, '') };
  }

  return null;
}

export function writeInstallMarker(
  targetDir: string,
  version: string,
  bunVersion: string,
  uvVersion: string,
): void {
  const payload: MarkerSchema = {
    version,
    bun: bunVersion,
    uv: uvVersion,
    installedAt: new Date().toISOString(),
  };
  writeFileSync(markerPath(targetDir), JSON.stringify(payload));
}

export function isInstallCurrent(targetDir: string, expectedVersion: string): boolean {
  if (!existsSync(join(targetDir, 'node_modules'))) return false;
  const marker = readInstallMarker(targetDir);
  if (!marker) return false;
  if (marker.version !== expectedVersion) return false;
  const currentBun = getBunVersion();
  if (currentBun && !marker.bun) return false;
  if (!currentBun && marker.bun) return false;
  if (currentBun && marker.bun && currentBun !== marker.bun) return false;
  return true;
}
