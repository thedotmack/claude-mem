import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ParsedObservation } from '../../sdk/parser.js';
import { SettingsDefaultsManager } from '../../shared/SettingsDefaultsManager.js';
import { DATA_DIR, USER_SETTINGS_PATH, ensureDir } from '../../shared/paths.js';
import { shouldEmitProjectRow } from '../../shared/should-track-project.js';
import { retainTextHeadTail } from '../../shared/text-truncation.js';
import { parseRetryAfterMs } from '../worker/retry.js';
import { logger } from '../../utils/logger.js';

export const HINDSIGHT_DEFAULT_BASE_URL = 'http://localhost:8888';
/**
 * Per-request timeout. Hindsight documents no response-time bound; with
 * `async: true` the server accepts the document and extracts facts in the
 * background, so a healthy server answers quickly. The timeout only keeps
 * one hung socket from stalling the queue forever. A timeout is retried like
 * a network error. A stable `operation_id` across retain attempts prevents
 * a slow-but-landed request from queuing another extraction operation.
 */
export const HINDSIGHT_REQUEST_TIMEOUT_MS = 15_000;
/**
 * Retries per observation for 409/429/5xx/network errors. With the backoff
 * below, 5 retries wait 1+2+4+8+16 = 31s in total, enough to ride out a short
 * outage; past that the item is logged as skipped so one observation can't
 * hold up the queue.
 */
export const HINDSIGHT_MAX_RETRIES = 5;
/** First retry wait, doubled each attempt. */
export const HINDSIGHT_BASE_BACKOFF_MS = 1_000;
/** Ceiling on a single backoff wait, so the queue never sleeps more than a minute between tries. */
export const HINDSIGHT_MAX_BACKOFF_MS = 60_000;
/**
 * A 429's Retry-After is honored up to this and clamped past it, so a bogus or
 * huge header can't park the single drain loop (and every queued item) for hours.
 */
export const HINDSIGHT_MAX_RETRY_AFTER_MS = 5 * 60_000;
/**
 * Memory bound while the server is down or slow. Past it the oldest
 * observation is dropped and each drop is logged as an error.
 */
export const HINDSIGHT_MAX_QUEUE = 1_000;
/**
 * Hindsight documents no hard content limit, but an unbounded observation
 * (a huge pasted transcript) could crowd out the rest of the queue, so very
 * long narratives are truncated before sending and the cut is logged.
 */
export const HINDSIGHT_MAX_CONTENT_CHARS = 100_000;
/** Epimetheus derives contexts at a similar length; keep extraction context short. */
const HINDSIGHT_MAX_CONTEXT_CHARS = 100;

export type HindsightFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface HindsightObservationRecord {
  observationId: number;
  observation: ParsedObservation;
  project: string;
  memorySessionId: string;
  createdAtEpoch: number;
}

export interface HindsightExporterOptions {
  baseUrl: string;
  bankId: string;
  /** Optional: self-hosted servers usually need none; the cloud and proxies do. */
  apiKey?: string;
  /**
   * Identifies this install in the document id. A function is resolved on the
   * first retain, so nothing is written to disk until Hindsight is actually called.
   */
  sourceId: string | (() => string);
  fetchImpl?: HindsightFetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxRetries?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxQueue?: number;
  requestTimeoutMs?: number;
  maxContentChars?: number;
}

export class HindsightHttpError extends Error {
  constructor(
    readonly status: number,
    readonly hindsightDetail: string | undefined,
    readonly retryAfterMs?: number,
  ) {
    super(`Hindsight API responded ${status}${hindsightDetail ? `: ${hindsightDetail.slice(0, 200)}` : ''}`);
    this.name = 'HindsightHttpError';
  }
}

/** Accepts an http(s) base URL with no path, query, fragment, or userinfo; returns it normalized without a trailing slash, or null. */
export function normalizeHindsightBaseUrl(value: string): string | null {
  const raw = value.trim().replace(/\/+$/, '');
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || /[?#]/.test(url.href)) return null;
  return url.origin === raw || `${url.protocol}//${url.host}` === raw
    ? raw
    : url.pathname === '' || url.pathname === '/'
      ? `${url.protocol}//${url.host}`
      : null;
}

/**
 * Bank ids become a URL path segment shared with Epimetheus banks, so keep
 * them conservative: letters, digits, dots, underscores, hyphens.
 */
export function normalizeHindsightBankId(value: string): string | null {
  const raw = value.trim();
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(raw) ? raw : null;
}

/**
 * Tags travel in the JSON body, not the URL path, so letters of any script are
 * kept: dropping them would give every project with a non-Latin name one tag.
 */
function tagValue(value: string): string {
  const cleaned = value.normalize('NFC').trim().replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-').replace(/^[-.]+/, '');
  return retainTextHeadTail(cleaned, 100, 0).head || 'unknown';
}

export function hindsightDocumentId(sourceId: string, observationId: number): string {
  return `claude-mem-${sourceId}-obs-${observationId}`;
}

/**
 * One readable text document per observation: title, subtitle, narrative,
 * then the facts as bullets and the file/concept lists. Hindsight chunks and
 * extracts facts from this text server-side; nothing here is search-tuned.
 */
export function buildHindsightContent(observation: ParsedObservation, observationId: number, maxChars = HINDSIGHT_MAX_CONTENT_CHARS): string {
  const lines: string[] = [];
  const title = observation.title?.trim() || observation.subtitle?.trim() || `Observation #${observationId}`;
  lines.push(title);
  const subtitle = observation.subtitle?.trim();
  if (subtitle && subtitle !== title) lines.push(subtitle);
  const narrative = observation.narrative?.trim();
  if (narrative) lines.push(narrative);
  const facts = observation.facts.map(fact => fact.trim()).filter(Boolean);
  if (facts.length > 0) {
    lines.push('Facts:');
    for (const fact of facts) lines.push(`- ${fact}`);
  }
  const filesRead = observation.files_read.map(file => file.trim()).filter(Boolean);
  if (filesRead.length > 0) lines.push(`Files read: ${filesRead.join(', ')}`);
  const filesModified = observation.files_modified.map(file => file.trim()).filter(Boolean);
  if (filesModified.length > 0) lines.push(`Files modified: ${filesModified.join(', ')}`);
  const concepts = observation.concepts.map(concept => concept.trim()).filter(Boolean);
  if (concepts.length > 0) lines.push(`Concepts: ${concepts.join(', ')}`);

  const content = lines.join('\n');
  if (content.length > maxChars) {
    const { head } = retainTextHeadTail(content, maxChars, 0);
    logger.warn('HINDSIGHT', 'Observation content exceeds the export cap, truncating it', {
      observationId,
      characters: content.length,
      keptCharacters: head.length,
    });
    return head;
  }
  return content;
}

/** The documents the exporter sends. Kept together so tests can assert the whole wire shape. */
export function buildHindsightItem(record: HindsightObservationRecord, sourceId: string, maxContentChars = HINDSIGHT_MAX_CONTENT_CHARS): Record<string, unknown> {
  const { observation, observationId, project } = record;
  return {
    content: buildHindsightContent(observation, observationId, maxContentChars),
    document_id: hindsightDocumentId(sourceId, observationId),
    timestamp: new Date(record.createdAtEpoch).toISOString(),
    context: retainTextHeadTail(`claude-mem observation in ${project}`, HINDSIGHT_MAX_CONTEXT_CHARS, 0).head,
    // Visibility-scoping tags (Hindsight convention `key:value`): an
    // Epimetheus recall without tag filters sees everything in the bank;
    // with filters, these keep Claude Code memories separable by origin
    // and project.
    tags: ['source:claude-mem', `project:${tagValue(project)}`],
    // Hindsight metadata values are strings; they ride along on every
    // recalled memory for client-side filtering.
    metadata: {
      source: 'claude-mem',
      project,
      session_id: record.memorySessionId,
      observation_id: String(observationId),
      type: observation.type ?? '',
    },
  };
}

/**
 * The reason in an error response. Hindsight's validation errors carry a list in
 * `detail`. Only each entry's place and message are kept: its `input` is the
 * memory content we sent, which must not reach the logs.
 */
function hindsightErrorDetail(body: unknown): string | undefined {
  const { detail, message, error } = (body ?? {}) as Record<string, unknown>;
  if (Array.isArray(detail)) {
    return detail
      .filter(entry => typeof entry?.msg === 'string')
      .map(entry => Array.isArray(entry.loc) ? `${entry.loc.join('.')}: ${entry.msg}` : entry.msg)
      .join('; ');
  }
  return [detail, message, error].find(value => typeof value === 'string');
}

function isRetryableStatus(status: number): boolean {
  // Each retain retry keeps the original async operation identity.
  return status === 409 || status === 429 || status >= 500;
}

/** A log-safe reason: HTTP status and server detail, never the request (it carries memory content). */
export function hindsightFailureReason(error: unknown): string {
  if (error instanceof HindsightHttpError) {
    const detail = error.hindsightDetail ? `: ${error.hindsightDetail.slice(0, 200)}` : '';
    return `HTTP ${error.status}${detail}`;
  }
  if (!(error instanceof Error)) return 'unknown error';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return `timed out after ${HINDSIGHT_REQUEST_TIMEOUT_MS}ms`;
  const code = (error as { code?: unknown }).code ?? (error.cause as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' && /^[A-Za-z0-9_]+$/.test(code) ? `${error.name} (${code})` : error.name;
}

/**
 * Pushes observations to one Hindsight memory bank (the backend Epimetheus,
 * the pi coding agent's memory extension, reads). `enqueue` never blocks and
 * never throws; a single drain loop works the queue in order, retrying
 * 409/429/5xx/network failures with exponential backoff (a 429's Retry-After
 * wins over the backoff). Each observation keeps one `operation_id` through
 * retries, and its stable `document_id` replaces an earlier document copy.
 * A missing bank is created once with the default profile; a 404 after that
 * skips the item, and a 401/403 disables
 * the export until settings change. Failures are logged and the item dropped;
 * capture never waits on Hindsight.
 */
export class HindsightExporter {
  readonly baseUrl: string;
  readonly bankId: string;
  private readonly apiKey: string;
  private sourceId: string | (() => string);
  private readonly fetchImpl: HindsightFetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxQueue: number;
  private readonly requestTimeoutMs: number;
  private readonly maxContentChars: number;

  private readonly queue: HindsightObservationRecord[] = [];
  private draining: Promise<void> | null = null;
  /** Set on 401/403: the API key or server is wrong, so stop calling until settings change. */
  private disabledReason: string | null = null;

  constructor(options: HindsightExporterOptions) {
    this.baseUrl = options.baseUrl;
    this.bankId = options.bankId;
    this.apiKey = (options.apiKey ?? '').trim();
    this.sourceId = options.sourceId;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    this.now = options.now ?? Date.now;
    this.maxRetries = options.maxRetries ?? HINDSIGHT_MAX_RETRIES;
    this.baseBackoffMs = options.baseBackoffMs ?? HINDSIGHT_BASE_BACKOFF_MS;
    this.maxBackoffMs = options.maxBackoffMs ?? HINDSIGHT_MAX_BACKOFF_MS;
    this.maxQueue = options.maxQueue ?? HINDSIGHT_MAX_QUEUE;
    this.requestTimeoutMs = options.requestTimeoutMs ?? HINDSIGHT_REQUEST_TIMEOUT_MS;
    this.maxContentChars = options.maxContentChars ?? HINDSIGHT_MAX_CONTENT_CHARS;
  }

  get pending(): number {
    return this.queue.length;
  }

  enqueue(record: HindsightObservationRecord): void {
    if (this.disabledReason) {
      logger.warn('HINDSIGHT', 'Hindsight export is disabled after an auth error (401/403), observation not exported', {
        observationId: record.observationId,
        reason: this.disabledReason,
      });
      return;
    }
    this.queue.push(record);
    if (this.queue.length > this.maxQueue) {
      const dropped = this.queue.shift();
      logger.error('HINDSIGHT', 'Hindsight export queue full, dropping oldest observation', {
        observationId: dropped?.observationId,
        maxQueue: this.maxQueue,
      });
    }
    if (!this.draining && this.queue.length > 0) {
      this.draining = this.drain();
    }
  }

  /** Resolves once the queue is empty. For tests and shutdown. */
  async idle(): Promise<void> {
    while (this.draining) await this.draining;
  }

  private async drain(): Promise<void> {
    try {
      let record: HindsightObservationRecord | undefined;
      while ((record = this.queue.shift())) {
        if (this.disabledReason) {
          this.queue.length = 0;
          return;
        }
        try {
          await this.retainWithRetry(record);
        } catch (error) {
          const reason = hindsightFailureReason(error);
          const status = error instanceof HindsightHttpError ? error.status : undefined;
          if (status !== undefined && [401, 403].includes(status)) {
            this.disabledReason = reason;
            const droppedObservationIds = [record.observationId, ...this.queue.map(queued => queued.observationId)];
            this.queue.length = 0;
            logger.error('HINDSIGHT', 'Hindsight export disabled until settings change: check the API key and server URL', {
              baseUrl: this.baseUrl,
              bankId: this.bankId,
              reason,
              droppedObservationIds,
            });
            return;
          }
          logger.error('HINDSIGHT', 'Hindsight export failed, observation skipped', {
            observationId: record.observationId,
            project: record.project,
            reason,
          });
        }
      }
    } finally {
      // Release ownership in the same turn that observes the empty queue.
      // A separate Promise.finally leaves a gap where enqueue sees a stale owner.
      this.draining = null;
    }
  }

  private resolveSourceId(): string {
    if (typeof this.sourceId === 'function') this.sourceId = this.sourceId();
    return this.sourceId;
  }

  private retainPath(): string {
    return `/v1/default/banks/${encodeURIComponent(this.bankId)}/memories`;
  }

  /**
   * Retain one observation as its own document, retrying 409/429/5xx/network
   * failures with backoff. Hindsight reuses the original async operation
   * when a retry carries the same operation_id, without repeating extraction.
   *
   * On the first 404, creates the bank (`PUT /v1/default/banks/{bank_id}`,
   * the SDK's createOrUpdateBank route — some servers don't auto-create) and
   * retries the retain within this same attempt. Retryable bank-creation
   * failures share the same budget and backoff. A 401/403 rethrows into the
   * drain's disable path;
   * a 404 after the create attempt is not retryable and lands in the skip
   * path with a logged reason.
   */
  private async retainWithRetry(record: HindsightObservationRecord): Promise<void> {
    const operationId = randomUUID();
    let bankCreated = false;
    for (let attempt = 0; ; attempt++) {
      try {
        try {
          await this.retainOnce(record, operationId);
        } catch (error) {
          if (!(error instanceof HindsightHttpError && error.status === 404 && !bankCreated)) throw error;
          // Bank creation shares the observation's bounded retry budget.
          await this.request('PUT', `/v1/default/banks/${encodeURIComponent(this.bankId)}`, {});
          bankCreated = true;
          await this.retainOnce(record, operationId);
        }
        return;
      } catch (error) {
        if (error instanceof HindsightHttpError && !isRetryableStatus(error.status)) throw error;
        if (attempt >= this.maxRetries) throw error;
        const backoffMs = Math.min(this.baseBackoffMs * 2 ** attempt, this.maxBackoffMs);
        const retryAfterMs = error instanceof HindsightHttpError ? error.retryAfterMs : undefined;
        await this.sleep(retryAfterMs !== undefined ? Math.min(retryAfterMs, HINDSIGHT_MAX_RETRY_AFTER_MS) : backoffMs);
      }
    }
  }

  private async retainOnce(record: HindsightObservationRecord, operationId: string): Promise<void> {
    const item = buildHindsightItem(record, this.resolveSourceId(), this.maxContentChars);
    await this.request('POST', this.retainPath(), { items: [item], async: true, operation_id: operationId });
  }

  /** One API call. Returns the parsed JSON body; throws HindsightHttpError on a non-2xx. */
  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.apiKey) headers.authorization = `Bearer ${this.apiKey}`;

    const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    if (response.ok) return await response.json().catch(() => ({}));

    const errorBody: unknown = await response.json().catch(() => ({}));
    const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response.headers.get('retry-after')) : undefined;
    throw new HindsightHttpError(response.status, hindsightErrorDetail(errorBody), retryAfterMs);
  }
}

/**
 * A random id for this install, kept in the data dir so it survives restarts.
 * It only tells this computer's documents apart from another's in a shared
 * bank; it is not a secret and is not tied to any account.
 */
export function loadOrCreateHindsightSourceId(path = join(DATA_DIR, 'hindsight-export-source-id')): string {
  try {
    const existing = readFileSync(path, 'utf8').trim();
    if (!existing) throw new Error(`Hindsight export source ID file is empty: ${path}`);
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
    // Another worker created it first: use that one.
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      const winner = readFileSync(path, 'utf8').trim();
      if (!winner) throw new Error(`Hindsight export source ID file is empty: ${path}`);
      return winner;
    }
    throw error;
  }
}

let shared: { key: string; exporter: HindsightExporter } | null = null;

/** The exporter for the current settings, or null when disabled or misconfigured. */
export function getHindsightExporter(settings = SettingsDefaultsManager.loadFromFile(USER_SETTINGS_PATH)): HindsightExporter | null {
  if (settings.CLAUDE_MEM_HINDSIGHT_ENABLED !== 'true') return null;
  const baseUrl = normalizeHindsightBaseUrl(settings.CLAUDE_MEM_HINDSIGHT_URL ?? '');
  const bankId = normalizeHindsightBankId(settings.CLAUDE_MEM_HINDSIGHT_BANK_ID ?? '');
  if (!baseUrl || !bankId) return null;
  const apiKey = (settings.CLAUDE_MEM_HINDSIGHT_API_KEY ?? '').trim();

  const key = JSON.stringify([baseUrl, apiKey, bankId]);
  if (shared?.key !== key) {
    shared = {
      key,
      exporter: new HindsightExporter({ baseUrl, apiKey, bankId, sourceId: () => loadOrCreateHindsightSourceId() }),
    };
  }
  return shared.exporter;
}

/** Test hook: forget the cached exporter. */
export function resetHindsightExporterForTests(): void {
  shared = null;
}

export interface HindsightNotifyInput {
  observations: ParsedObservation[];
  observationIds: number[];
  project: string;
  memorySessionId: string;
  createdAtEpoch: number;
}

/**
 * Queue freshly stored observations for Hindsight (the memory backend the
 * Epimetheus pi extension recalls from). Off unless
 * CLAUDE_MEM_HINDSIGHT_ENABLED is true and the server URL and bank id are
 * valid. Returns immediately; never throws.
 */
export function notifyHindsight(input: HindsightNotifyInput): void {
  try {
    if (!shouldEmitProjectRow(input.project)) return;
    const exporter = getHindsightExporter();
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
    logger.error('HINDSIGHT', 'Hindsight export could not be queued', { project: input.project }, error as Error);
  }
}
