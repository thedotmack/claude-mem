import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { ParsedObservation } from '../../sdk/parser.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { DATA_DIR, USER_SETTINGS_PATH, ensureDir } from '../../shared/paths.js';
import { commandInvocation, lookupWindowsCommand, spawnHidden, type CommandInvocation } from '../../shared/spawn.js';
import { shouldEmitProjectRow } from '../../shared/should-track-project.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { logger } from '../../utils/logger.js';

/**
 * Per-write timeout. `gbrain put` starts a process, opens the local brain,
 * and commits one page. A hung process must not stall the queue. A timeout
 * is retried with the same request id, so a write that landed is replayed.
 */
export const GBRAIN_REQUEST_TIMEOUT_MS = 30_000;
/**
 * Retries per page for timeouts, locks, and retryable gbrain errors. Same
 * schedule as the Hindsight export: 5 retries wait 1+2+4+8+16 = 31s in total,
 * enough to outlast a short lock. Past that the page is logged as skipped so
 * one page can't hold up the queue.
 */
export const GBRAIN_MAX_RETRIES = 5;
/** First retry wait, doubled each attempt. */
export const GBRAIN_BASE_BACKOFF_MS = 1_000;
/** Ceiling on one backoff wait, so the queue never sleeps more than a minute between tries. */
export const GBRAIN_MAX_BACKOFF_MS = 60_000;
/** A retry_after_ms hint is honored up to this, then clamped, so a bogus hint can't park the queue for hours. */
export const GBRAIN_MAX_RETRY_AFTER_MS = 5 * 60_000;
/** Memory bound while gbrain is stuck or slow. Past this the oldest queued observation is dropped and the drop is logged. */
export const GBRAIN_MAX_QUEUE = 1_000;
/** One huge observation must not crowd out the rest of the queue, so a page is cut here, as in the Hindsight export. The cut is logged. */
export const GBRAIN_MAX_CONTENT_CHARS = 100_000;

const SLUG_SEGMENT = /^[\p{L}\p{N}_][\p{L}\p{N}._-]*$/u;
const ALREADY_PRESENT_CODES = new Set(['revision_required', 'idempotency_conflict', 'slug_conflict']);
const DISABLE_SPAWN_CODES = new Set(['ENOENT', 'ENOTDIR', 'EACCES']);

export interface GbrainRunRequest {
  bin: string;
  args: string[];
  stdin: string;
}

export interface GbrainRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut?: boolean;
  /** Set when the process could not be started (`ENOENT` and friends). */
  spawnCode?: string;
  /** Set when stdout passed the run's output cap and the rest was dropped. */
  stdoutTruncated?: boolean;
}

export type GbrainRunner = (request: GbrainRunRequest) => Promise<GbrainRunResult>;

export type GbrainPutOutcome =
  | { kind: 'committed' }
  | { kind: 'already_present'; reason: string }
  | { kind: 'strip_flags'; reason: string }
  | { kind: 'retry'; reason: string; retryAfterMs?: number }
  | { kind: 'skip'; reason: string }
  | { kind: 'disable'; reason: string };

export interface GbrainObservationRecord {
  observationId: number;
  observation: ParsedObservation;
  project: string;
  memorySessionId: string;
  createdAtEpoch: number;
}

export interface GbrainPageWrite {
  slug: string;
  requestId: string;
  markdown: string;
  reason: string;
}

export interface GbrainExporterOptions {
  bin: string;
  slugPrefix: string;
  /**
   * Identifies this install in observation slugs. A function is resolved on
   * the first write, so nothing is written to disk until gbrain is called.
   */
  sourceId: string | (() => string);
  run?: GbrainRunner;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxQueue?: number;
  requestTimeoutMs?: number;
  maxContentChars?: number;
}

class GbrainRetryableError extends Error {
  constructor(message: string, readonly retryAfterMs?: number) {
    super(message);
    this.name = 'GbrainRetryableError';
  }
}

class GbrainSkipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GbrainSkipError';
  }
}

class GbrainDisabledError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GbrainDisabledError';
  }
}

/** A command name (`gbrain`) or an absolute path. Rejects shell syntax and relative paths. */
export function normalizeGbrainBin(value: string): string | null {
  const raw = value.trim();
  if (!raw || raw.length > 4096) return null;
  if (/[|&;<>`$"'\n\r]/.test(raw)) return null;
  if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(raw)) return raw;
  const absolute = raw.startsWith('/') || /^[A-Za-z]:[\\/]/.test(raw) || raw.startsWith('\\\\');
  if (!absolute) return null;
  if (raw.split(/[\\/]/).includes('..')) return null;
  return raw;
}

/** A gbrain slug prefix: one or more slug segments, no leading or trailing slash. */
export function normalizeGbrainSlugPrefix(value: string): string | null {
  const raw = value.trim().replace(/^\/+|\/+$/g, '');
  if (!raw || raw.length > 80) return null;
  return raw.split('/').every(part => SLUG_SEGMENT.test(part)) ? raw : null;
}

/** Cut by Unicode code point so a character outside the basic plane is not split in half. */
function sliceCodePoints(value: string, max: number): string {
  const points = Array.from(value);
  return points.length <= max ? value : points.slice(0, max).join('');
}

/** One slug segment. Letters and digits from any script; empty input uses `fallback`. */
export function gbrainSlugSegment(value: string, fallback = 'unknown'): string {
  const parts = value.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}._-]+/u).filter(Boolean);
  let segment = sliceCodePoints(parts.join('-').replace(/^[-._]+/, '').replace(/[-._]+$/, ''), 80);
  if (!SLUG_SEGMENT.test(segment)) segment = '';
  return segment || fallback;
}

export function isGbrainPageSlug(slug: string): boolean {
  return slug.length > 0 && slug.length <= 255 && slug.split('/').every(part => SLUG_SEGMENT.test(part));
}

/** Stable UUID for a gbrain `request_id`. The same key always yields the same id. */
export function gbrainRequestId(key: string): string {
  const bytes = Uint8Array.from(createHash('sha256').update(key).digest().subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Buffer.from(bytes).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function oneLine(value: string, max = 400): string {
  return retainTextHeadTail(value.replace(/[\r\n]+/g, ' ').trim(), max, 0).head;
}

function yamlQuoted(value: string): string {
  return `"${oneLine(value, 500).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function headingText(title: string): string {
  return title.replace(/^#+\s*/, '') || 'Observation';
}

function reasonLine(value: string): string {
  return oneLine(value, 500) || 'claude-mem export';
}

function sourceSegment(sourceId: string): string {
  const segment = gbrainSlugSegment(sourceId, '');
  if (segment && segment.length <= 80) return segment;
  return gbrainRequestId(sourceId).replace(/-/g, '');
}

/**
 * Project page segment. A short hash of the original name keeps two names
 * that sanitize to the same text (`org/repo` and `org-repo`) on different pages.
 */
export function gbrainProjectSegment(project: string): string {
  const readable = sliceCodePoints(gbrainSlugSegment(project, 'project'), 71);
  const suffix = createHash('sha256').update(`gbrain-project\0${project.normalize('NFKC')}`).digest('hex').slice(0, 8);
  return `${readable}-${suffix}`;
}

/** The project page observations link to. Its body is stable, so a retry replays it. */
export function buildGbrainProjectWrite(project: string, prefix: string): GbrainPageWrite {
  const segment = gbrainProjectSegment(project);
  const slug = `${prefix}/projects/${segment}`;
  const title = oneLine(project, 200) || segment;
  const markdown = [
    '---',
    'type: note',
    `title: ${yamlQuoted(`claude-mem: ${title}`)}`,
    '---',
    '',
    `# ${headingText(title)}`,
    '',
    'Observations exported from claude-mem for this project.',
    '',
  ].join('\n');
  return {
    slug,
    requestId: gbrainRequestId(`gbrain-hub\0${prefix}\0${segment}`),
    markdown,
    reason: 'claude-mem project page',
  };
}

/**
 * One markdown page per observation. The wikilink points at the project page
 * so gbrain records a mentions edge once that page exists. Frontmatter stays
 * limited to `type` and `title`: a `source` field would become its own edge.
 */
export function buildGbrainObservationWrite(
  record: GbrainObservationRecord,
  sourceId: string,
  prefix: string,
  maxChars = GBRAIN_MAX_CONTENT_CHARS,
): GbrainPageWrite {
  const projectSlug = buildGbrainProjectWrite(record.project, prefix).slug;
  const slug = `${prefix}/obs/${sourceSegment(sourceId)}/${record.observationId}`;
  const title = oneLine(record.observation.title || '')
    || oneLine(record.observation.subtitle || '')
    || `Observation #${record.observationId}`;
  const lines: string[] = [
    '---',
    'type: note',
    `title: ${yamlQuoted(title)}`,
    '---',
    '',
    `# ${headingText(title)}`,
    '',
  ];
  const subtitle = oneLine(record.observation.subtitle || '');
  if (subtitle && subtitle !== title) lines.push(subtitle, '');
  const narrative = record.observation.narrative?.trim();
  if (narrative) lines.push(narrative, '');
  const facts = record.observation.facts.map(fact => oneLine(fact, Infinity)).filter(Boolean);
  if (facts.length > 0) {
    lines.push('## Facts', '');
    for (const fact of facts) lines.push(`- ${fact}`);
    lines.push('');
  }
  const filesRead = record.observation.files_read.map(file => oneLine(file, Infinity)).filter(Boolean);
  if (filesRead.length > 0) lines.push(`Files read: ${filesRead.join(', ')}`, '');
  const filesModified = record.observation.files_modified.map(file => oneLine(file, Infinity)).filter(Boolean);
  if (filesModified.length > 0) lines.push(`Files modified: ${filesModified.join(', ')}`, '');
  const concepts = record.observation.concepts.map(concept => oneLine(concept, 80)).filter(Boolean);
  if (concepts.length > 0) lines.push(`Concepts: ${concepts.join(', ')}`, '');
  const stored = Number.isFinite(record.createdAtEpoch) ? new Date(record.createdAtEpoch).toISOString() : '';
  const citation = [
    `Observation ${record.observationId}`,
    oneLine(record.observation.type || 'observation', 40),
    oneLine(record.project, 120),
    oneLine(record.memorySessionId, 80),
    stored,
  ].filter(Boolean).join(' · ');
  lines.push(citation, '', `[[${projectSlug}]]`, '');

  const link = `[[${projectSlug}]]`;
  let markdown = lines.join('\n');
  if (markdown.length > maxChars) {
    const fullLength = markdown.length;
    const suffix = `\n\n${link}\n`;
    markdown = suffix.length >= maxChars
      ? retainTextHeadTail(link, maxChars, 0).head
      : retainTextHeadTail(markdown, maxChars - suffix.length, 0).head + suffix;
    logger.warn('GBRAIN', 'Observation page exceeds the export cap, truncating it', {
      observationId: record.observationId,
      characters: fullLength,
      keptCharacters: markdown.length,
    });
  }
  return {
    slug,
    requestId: gbrainRequestId(`gbrain-obs\0${sourceId}\0${record.observationId}`),
    markdown,
    reason: reasonLine(`claude-mem observation ${record.observationId}`),
  };
}

/** `gbrain put` arguments. Content stays on stdin. `--force` is never set. */
export function gbrainPutArgs(write: GbrainPageWrite, extendedFlags: boolean): string[] {
  const args = ['put', write.slug, '--request-id', write.requestId];
  if (extendedFlags) args.push('--content-origin', 'inferred', '--reason', write.reason);
  return args;
}

function parseGbrainJson(stdout: string): Record<string, unknown> | null {
  const start = stdout.indexOf('{');
  if (start < 0) return null;
  try {
    const value = JSON.parse(stdout.slice(start)) as unknown;
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? value as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

function stderrFailure(stderr: string): { code?: string; detail?: string } {
  const match = stderr.match(/Error \[([A-Za-z0-9_]+)\](?::\s*([^\n]+))?/);
  if (!match) return {};
  return { code: match[1], detail: match[2]?.trim() };
}

function jsonCode(doc: Record<string, unknown> | null): string | undefined {
  const code = doc?.code ?? doc?.error;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

function retryAfterMs(doc: Record<string, unknown> | null): number | undefined {
  const nested = doc?.write_request;
  const nestedValue = nested !== null && typeof nested === 'object'
    ? (nested as { retry_after_ms?: unknown }).retry_after_ms
    : undefined;
  const value = typeof doc?.retry_after_ms === 'number' ? doc.retry_after_ms
    : typeof nestedValue === 'number' ? nestedValue
      : undefined;
  return value !== undefined && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * Turn one `gbrain put` result into the next step. `revision_required` and
 * `idempotency_conflict` mean the page or the request is already recorded,
 * so the export stops without `--force` and without a new request id.
 */
export function classifyGbrainPut(result: GbrainRunResult): GbrainPutOutcome {
  if (result.spawnCode && DISABLE_SPAWN_CODES.has(result.spawnCode)) {
    return { kind: 'disable', reason: `gbrain command failed to start (${result.spawnCode})` };
  }
  if (result.timedOut) return { kind: 'retry', reason: `timed out after ${GBRAIN_REQUEST_TIMEOUT_MS}ms` };
  if (result.spawnCode) return { kind: 'retry', reason: `gbrain command failed to start (${result.spawnCode})` };

  const doc = parseGbrainJson(result.stdout);
  const fromStderr = stderrFailure(result.stderr);
  const code = jsonCode(doc) ?? fromStderr.code;
  const message = (typeof doc?.message === 'string' ? doc.message : fromStderr.detail ?? '').slice(0, 200);
  const reason = code ? (message ? `${code}: ${message}` : code) : (message || `gbrain exited ${result.exitCode ?? 'unknown'}`);
  const wait = retryAfterMs(doc);

  if (code && ALREADY_PRESENT_CODES.has(code)) return { kind: 'already_present', reason };
  if (code === 'unknown_flag' && /--(?:content-origin|reason)\b/.test(`${message}\n${result.stderr}`)) {
    return { kind: 'strip_flags', reason };
  }
  if (result.exitCode === 0) return { kind: 'committed' };
  if (doc?.retryable === true || doc?.class === 'transient' || result.exitCode === null) {
    return { kind: 'retry', reason, retryAfterMs: wait };
  }
  if (/locked|busy|timeout|ECONNRESET|EAGAIN/i.test(`${message}\n${result.stderr}`)) {
    return { kind: 'retry', reason, retryAfterMs: wait };
  }
  return { kind: 'skip', reason };
}

/** How to start gbrain. A Windows `.cmd`/`.bat` launcher goes through `cmd.exe`. */
export function gbrainCommandPlan(
  bin: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  lookup: (command: string) => string | null = lookupWindowsCommand,
): CommandInvocation {
  const absoluteWindows = /^[A-Za-z]:[\\/]/.test(bin) || bin.startsWith('\\\\') || bin.includes('/') || bin.includes('\\');
  const resolved = platform === 'win32' && !absoluteWindows ? (lookup(bin) ?? bin) : bin;
  return commandInvocation(resolved, args, platform);
}

/**
 * Stop a timed-out gbrain. On Windows the child may be cmd.exe, so taskkill
 * /T stops that launcher and gbrain under it. The kill is a separate process
 * and returns immediately: the worker does not wait on process-identity checks.
 */
export function stopTimedOutGbrain(
  child: ChildProcess,
  platform: NodeJS.Platform = process.platform,
  spawnKill: typeof spawnHidden = spawnHidden,
): void {
  const pid = child.pid;
  if (platform === 'win32' && pid !== undefined) {
    const killer = spawnKill('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
      detached: true,
    });
    // Without a listener, a taskkill that cannot start would be an uncaught error in the worker.
    killer.on('error', error => {
      logger.error('GBRAIN', 'could not stop a timed-out gbrain', { pid }, error);
    });
    killer.unref();
    return;
  }
  child.kill('SIGKILL');
}

/** Output kept from one gbrain run when the caller names no cap. A put answer is one short JSON document. */
export const GBRAIN_DEFAULT_OUTPUT_BYTES = 1_000_000;

/**
 * Run one gbrain command without a shell. Inherit the caller's environment
 * (PATH, HOME, an existing GBRAIN_HOME) and pass no `env` block. Any body goes
 * on stdin, never on the command line. stdout and stderr are each kept up to
 * `maxOutputBytes`; `stdoutTruncated` says the cap cut stdout.
 */
export function runGbrainCommand(
  request: GbrainRunRequest,
  timeoutMs: number,
  maxOutputBytes: number = GBRAIN_DEFAULT_OUTPUT_BYTES,
): Promise<GbrainRunResult> {
  return new Promise(resolve => {
    let child: ChildProcess;
    try {
      const plan = gbrainCommandPlan(request.bin, request.args);
      child = spawnHidden(plan.command, plan.args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      resolve({ exitCode: null, stdout: '', stderr: '', spawnCode: typeof code === 'string' ? code : 'spawn' });
      return;
    }

    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let stdoutTruncated = false;
    // Memory bound on a command that floods its output.
    const capture = (chunks: Buffer[], used: number, chunk: Buffer): number => {
      if (used >= maxOutputBytes) return used;
      const slice = chunk.subarray(0, maxOutputBytes - used);
      chunks.push(slice);
      return used + slice.length;
    };
    const truncatedFlag = (): { stdoutTruncated?: true } => (stdoutTruncated ? { stdoutTruncated: true } : {});
    let settled = false;
    const finish = (result: GbrainRunResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      // cmd.exe is only the launcher. Kill its tree so a timed-out gbrain
      // does not keep the local brain open.
      stopTimedOutGbrain(child);
      finish({
        exitCode: null,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        timedOut: true,
        ...truncatedFlag(),
      });
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdoutBytes + chunk.length > maxOutputBytes) stdoutTruncated = true;
      stdoutBytes = capture(stdout, stdoutBytes, chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => { stderrBytes = capture(stderr, stderrBytes, chunk); });
    child.on('error', error => {
      const code = (error as NodeJS.ErrnoException).code;
      finish({
        exitCode: null,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        spawnCode: typeof code === 'string' ? code : 'spawn',
        ...truncatedFlag(),
      });
    });
    child.on('close', code => {
      finish({
        exitCode: code,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        ...truncatedFlag(),
      });
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(request.stdin);
  });
}

/**
 * Writes new observations into the gbrain brain the `gbrain` command already
 * uses (`gbrain put`, the CLI for `put_page`). One background loop, an
 * in-memory queue, and a stable request id per page. A missing command
 * disables the export until the process restarts or the settings change.
 * Capture never waits on gbrain.
 */
export class GbrainExporter {
  readonly bin: string;
  readonly slugPrefix: string;
  private sourceId: string | (() => string);
  private readonly run: GbrainRunner;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxQueue: number;
  private readonly requestTimeoutMs: number;
  private readonly maxContentChars: number;

  private readonly queue: GbrainObservationRecord[] = [];
  private readonly readyHubs = new Set<string>();
  private draining: Promise<void> | null = null;
  private disabledReason: string | null = null;
  /** Older gbrain builds reject these documented flags. Later writes omit them. */
  private omitExtendedFlags = false;

  constructor(options: GbrainExporterOptions) {
    this.bin = options.bin;
    this.slugPrefix = options.slugPrefix;
    this.sourceId = options.sourceId;
    this.requestTimeoutMs = options.requestTimeoutMs ?? GBRAIN_REQUEST_TIMEOUT_MS;
    this.run = options.run ?? (request => runGbrainCommand(request, this.requestTimeoutMs));
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.maxRetries = options.maxRetries ?? GBRAIN_MAX_RETRIES;
    this.baseBackoffMs = options.baseBackoffMs ?? GBRAIN_BASE_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? GBRAIN_MAX_BACKOFF_MS;
    this.maxQueue = options.maxQueue ?? GBRAIN_MAX_QUEUE;
    this.maxContentChars = options.maxContentChars ?? GBRAIN_MAX_CONTENT_CHARS;
  }

  get pending(): number {
    return this.queue.length;
  }

  enqueue(record: GbrainObservationRecord): void {
    if (this.disabledReason) {
      logger.warn('GBRAIN', 'gbrain export is disabled because the gbrain command could not be started, observation not exported', {
        observationId: record.observationId,
        reason: this.disabledReason,
      });
      return;
    }
    this.queue.push(record);
    if (this.queue.length > this.maxQueue) {
      const dropped = this.queue.shift();
      logger.error('GBRAIN', 'gbrain export queue full, dropping oldest observation', {
        observationId: dropped?.observationId,
        maxQueue: this.maxQueue,
      });
    }
    if (!this.draining && this.queue.length > 0) this.draining = this.drain();
  }

  /** Resolves once the queue is empty. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.draining) await this.draining;
  }

  private async drain(): Promise<void> {
    try {
      let record: GbrainObservationRecord | undefined;
      while ((record = this.queue.shift())) {
        if (this.disabledReason) {
          this.queue.length = 0;
          return;
        }
        try {
          await this.exportRecord(record);
        } catch (error) {
          if (error instanceof GbrainDisabledError) {
            this.disabledReason = error.message;
            const droppedObservationIds = [record.observationId, ...this.queue.map(queued => queued.observationId)];
            this.queue.length = 0;
            logger.error('GBRAIN', 'gbrain export disabled until the worker restarts or the settings change: the gbrain command could not be started', {
              bin: this.bin,
              reason: error.message,
              droppedObservationIds,
            });
            return;
          }
          logger.error('GBRAIN', 'gbrain export failed, observation skipped', {
            observationId: record.observationId,
            project: record.project,
            reason: error instanceof Error ? error.message : 'unknown error',
          });
        }
      }
    } finally {
      this.draining = null;
    }
  }

  private resolveSourceId(): string {
    if (typeof this.sourceId === 'function') this.sourceId = this.sourceId();
    return this.sourceId;
  }

  /**
   * The project page goes first so the observation's wikilink resolves.
   * A later observation in the same project reuses that page. The observation
   * page is still written when the project page cannot be written.
   */
  private async exportRecord(record: GbrainObservationRecord): Promise<void> {
    const project = buildGbrainProjectWrite(record.project, this.slugPrefix);
    if (!this.readyHubs.has(project.slug)) {
      try {
        await this.putWithRetry(project);
        this.readyHubs.add(project.slug);
      } catch (error) {
        if (error instanceof GbrainDisabledError) throw error;
        logger.error('GBRAIN', 'gbrain project page was not written; exporting the observation anyway', {
          observationId: record.observationId,
          project: record.project,
          slug: project.slug,
          reason: error instanceof Error ? error.message : 'unknown error',
        });
      }
    }
    const page = buildGbrainObservationWrite(record, this.resolveSourceId(), this.slugPrefix, this.maxContentChars);
    await this.putWithRetry(page);
  }

  private async putWithRetry(write: GbrainPageWrite): Promise<void> {
    if (!isGbrainPageSlug(write.slug)) throw new GbrainSkipError(`invalid gbrain slug: ${write.slug}`);
    for (let attempt = 0; ; attempt++) {
      try {
        await this.putOnce(write);
        return;
      } catch (error) {
        if (!(error instanceof GbrainRetryableError)) throw error;
        if (attempt >= this.maxRetries) throw new GbrainSkipError(error.message);
        const backoffMs = Math.min(this.baseBackoffMs * 2 ** attempt, this.maxBackoffMs);
        const retryAfter = error.retryAfterMs;
        await this.sleep(retryAfter !== undefined ? Math.min(retryAfter, GBRAIN_MAX_RETRY_AFTER_MS) : backoffMs);
      }
    }
  }

  private async putOnce(write: GbrainPageWrite): Promise<void> {
    let outcome = await this.invoke(write);
    if (outcome.kind === 'strip_flags' && !this.omitExtendedFlags) {
      this.omitExtendedFlags = true;
      logger.warn('GBRAIN', 'This gbrain build rejected --content-origin or --reason; later writes omit them', {
        reason: outcome.reason,
      });
      outcome = await this.invoke(write);
    }
    if (outcome.kind === 'committed' || outcome.kind === 'already_present') return;
    if (outcome.kind === 'disable') throw new GbrainDisabledError(outcome.reason);
    if (outcome.kind === 'retry') throw new GbrainRetryableError(outcome.reason, outcome.retryAfterMs);
    throw new GbrainSkipError(outcome.reason);
  }

  private async invoke(write: GbrainPageWrite): Promise<GbrainPutOutcome> {
    const result = await this.run({
      bin: this.bin,
      args: gbrainPutArgs(write, !this.omitExtendedFlags),
      stdin: write.markdown,
    });
    return classifyGbrainPut(result);
  }
}

/**
 * A random id for this install, kept in the data dir so observation slugs
 * survive restarts. It keeps two computers that export into one brain from
 * sharing a slug. It is not a secret.
 */
export function loadOrCreateGbrainSourceId(path = join(DATA_DIR, 'gbrain-export-source-id')): string {
  try {
    const existing = readFileSync(path, 'utf8').trim();
    if (!existing) throw new Error(`gbrain export source ID file is empty: ${path}`);
    return existing;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const created = randomUUID();
  ensureDir(dirname(path));
  try {
    writeFileSync(path, `${created}\n`, { flag: 'wx' });
    return created;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const winner = readFileSync(path, 'utf8').trim();
      if (!winner) throw new Error(`gbrain export source ID file is empty: ${path}`);
      return winner;
    }
    throw error;
  }
}

let shared: { key: string; exporter: GbrainExporter } | null = null;
let runnerOverride: GbrainRunner | null = null;
let misconfigWarned = false;

/** Test hook: the next exporter uses this runner instead of spawning gbrain. */
export function setGbrainRunnerForTests(runner: GbrainRunner | null): void {
  runnerOverride = runner;
  shared = null;
}

/** Test hook: forget the cached exporter and the misconfiguration warning. */
export function resetGbrainExporterForTests(): void {
  shared = null;
  runnerOverride = null;
  misconfigWarned = false;
}

/** The exporter for the current settings, or null when disabled or misconfigured. */
export function getGbrainExporter(settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)): GbrainExporter | null {
  if (settings.CLAUDE_MEM_GBRAIN_ENABLED !== 'true') return null;
  const bin = normalizeGbrainBin(settings.CLAUDE_MEM_GBRAIN_BIN ?? '');
  const slugPrefix = normalizeGbrainSlugPrefix(settings.CLAUDE_MEM_GBRAIN_SLUG_PREFIX ?? '');
  if (!bin || !slugPrefix) {
    if (!misconfigWarned) {
      misconfigWarned = true;
      logger.warn('GBRAIN', 'gbrain export is enabled but the command or slug prefix is invalid, so nothing will be exported', {});
    }
    return null;
  }
  const key = JSON.stringify([bin, slugPrefix]);
  if (shared?.key !== key) {
    shared = {
      key,
      exporter: new GbrainExporter({
        bin,
        slugPrefix,
        sourceId: () => loadOrCreateGbrainSourceId(),
        run: runnerOverride ?? undefined,
      }),
    };
  }
  return shared.exporter;
}

export interface GbrainNotifyInput {
  observations: ParsedObservation[];
  observationIds: number[];
  project: string;
  memorySessionId: string;
  createdAtEpoch: number;
}

/**
 * Queue freshly stored observations for gbrain. Off unless
 * CLAUDE_MEM_GBRAIN_ENABLED is true and the command and slug prefix are
 * valid. Returns immediately; never throws. Callers pass only observations
 * that were just stored. Existing history is not read and not exported.
 */
export function notifyGbrain(input: GbrainNotifyInput): void {
  try {
    if (!shouldEmitProjectRow(input.project)) return;
    const exporter = getGbrainExporter();
    if (!exporter) return;
    input.observations.forEach((observation, index) => {
      const observationId = input.observationIds[index];
      if (observationId === undefined) return;
      exporter.enqueue({
        observationId,
        observation,
        project: input.project,
        memorySessionId: input.memorySessionId,
        createdAtEpoch: input.createdAtEpoch,
      });
    });
  } catch (error) {
    logger.error('GBRAIN', 'gbrain export could not be queued', { project: input.project }, error as Error);
  }
}
