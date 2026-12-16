/**
 * Tinybird Events API transport for telemetry (replaces posthog-node).
 *
 * Wire format (Tinybird docs, "Send events" / Events API reference,
 * verified 2026-12-15): POST {host}/v0/events?name=<datasource> with
 * `Authorization: Bearer <append token>` and an NDJSON body — one JSON
 * object per line. `wait=true` waits for the database write acknowledgement.
 * The Events API is NOT idempotent: sending the same row twice inserts it
 * twice, so batches are never retried automatically.
 *
 * Each event becomes one row:
 *   { event, distinct_id, timestamp, uuid?, properties }
 * where `properties` is the scrubbed property object JSON-encoded as a
 * string, matching the suggested datasource schema in the PR description.
 * Event names and properties are preserved exactly as the PostHog transport
 * sent them (including $set / $process_person_profile / $exception fields),
 * so analysis continuity is a query-side concern, not a client change.
 *
 * No token configured => every capture is a silent no-op. Telemetry must
 * never crash or block the worker/CLI.
 */

export interface TelemetryEventMessage {
  distinctId: string;
  event: string;
  properties?: Record<string, unknown>;
  timestamp?: Date;
  uuid?: string;
}

export type BeforeSendFn = (event: TelemetryEventMessage | null) => TelemetryEventMessage | null;

export interface TinybirdClientOptions {
  host: string;
  datasource: string;
  flushAt?: number;
  flushInterval?: number;
  maxBatchSize?: number;
  maxQueueSize?: number;
  before_send?: BeforeSendFn;
  /** Historical backfill: one acknowledged batch at shutdown. */
  historicalMigration?: boolean;
  fetchImpl?: typeof fetch;
}

/**
 * Test recorder. Active only when CLAUDE_MEM_TELEMETRY_TEST_RECORDER=1
 * (set by tests/preload.ts before any src module loads): captures are
 * recorded synchronously and NO network request is made, so the suite can
 * never flush fabricated events into production analytics. Production
 * processes never set the variable and never record.
 */
export const telemetryTestRecorder = {
  constructorCalls: [] as Array<{ token: string; options: Record<string, unknown> }>,
  captureCalls: [] as Array<Record<string, unknown>>,
  exceptionCalls: [] as Array<{
    error: unknown;
    distinctId?: string;
    additionalProperties?: Record<string | number, unknown>;
  }>,
  behavior: { emitErrorOnShutdown: null as unknown | null },
};

function recorderEnabled(): boolean {
  return process.env.CLAUDE_MEM_TELEMETRY_TEST_RECORDER === '1';
}

const DEFAULT_FLUSH_AT = 20;
const DEFAULT_FLUSH_INTERVAL_MS = 10_000;
const DEFAULT_MAX_QUEUE_SIZE = 1_000;

export class TinybirdClient {
  private readonly token: string;
  private readonly host: string;
  private readonly datasource: string;
  private readonly flushAt: number;
  private readonly flushInterval: number;
  private readonly maxBatchSize: number;
  private readonly maxQueueSize: number;
  private readonly beforeSend?: BeforeSendFn;
  private readonly fetchImpl: typeof fetch;
  private queue: TelemetryEventMessage[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private errorHandlers: Array<(err: unknown) => void> = [];
  private inFlight: Promise<void> | null = null;
  private stopped = false;

  constructor(token: string, options: TinybirdClientOptions) {
    this.token = token;
    this.host = options.host.replace(/\/+$/, '');
    this.datasource = options.datasource;
    this.flushAt = options.flushAt ?? DEFAULT_FLUSH_AT;
    this.flushInterval = options.flushInterval ?? DEFAULT_FLUSH_INTERVAL_MS;
    this.maxBatchSize = options.maxBatchSize ?? this.flushAt;
    this.maxQueueSize = options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE;
    this.beforeSend = options.before_send;
    this.fetchImpl = options.fetchImpl ?? fetch;
    if (recorderEnabled()) {
      telemetryTestRecorder.constructorCalls.push({
        token,
        options: { ...options, fetchImpl: undefined, before_send: undefined },
      });
    }
  }

  on(event: 'error', handler: (err: unknown) => void): void {
    if (event === 'error') this.errorHandlers.push(handler);
  }

  private emitError(err: unknown): void {
    for (const handler of this.errorHandlers) {
      try { handler(err); } catch { /* handler errors never propagate */ }
    }
  }

  capture(message: TelemetryEventMessage): void {
    try {
      const event = this.beforeSend ? this.beforeSend({ ...message }) : message;
      if (!event) return;
      if (recorderEnabled()) {
        telemetryTestRecorder.captureCalls.push({ ...event });
        return;
      }
      if (!this.token || this.stopped) return;
      if (this.queue.length >= this.maxQueueSize) return; // bounded; drop newest
      this.queue.push(event);
      this.ensureTimer();
      if (this.queue.length >= this.flushAt) void this.flush();
    } catch {
      // Telemetry must never break its caller.
    }
  }

  captureException(
    error: unknown,
    distinctId?: string,
    additionalProperties?: Record<string | number, unknown>,
  ): void {
    try {
      if (recorderEnabled()) {
        telemetryTestRecorder.exceptionCalls.push({ error, distinctId, additionalProperties });
      }
      const properties: Record<string, unknown> = { ...(additionalProperties ?? {}) };
      // before_send (errorBeforeSend in telemetry.ts) governs $exception:
      // it strips the private sentinel and drops chdir noise / rate-limited
      // duplicates. In recorder mode capture() would double-record, so only
      // run the hook there and record the exception once (above).
      const event: TelemetryEventMessage = {
        distinctId: distinctId ?? 'anonymous',
        event: '$exception',
        properties,
      };
      if (recorderEnabled()) {
        if (this.beforeSend) this.beforeSend(event);
        return;
      }
      this.capture(event);
    } catch {
      // Never propagate.
    }
  }

  private ensureTimer(): void {
    if (this.timer || this.flushInterval <= 0) return;
    this.timer = setInterval(() => { void this.flush(); }, this.flushInterval);
    // Never keep a process alive for telemetry.
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** POST one NDJSON batch. Never throws; failures emit 'error' and drop. */
  async flush(): Promise<void> {
    if (recorderEnabled() || !this.token) return;
    if (this.inFlight) return this.inFlight;
    if (this.queue.length === 0) return;
    const batch = this.queue.splice(0, this.maxBatchSize);
    this.inFlight = (async () => {
      try {
        const body = batch.map(event => JSON.stringify({
          event: event.event,
          distinct_id: event.distinctId,
          timestamp: (event.timestamp ?? new Date()).toISOString(),
          ...(event.uuid ? { uuid: event.uuid } : {}),
          properties: JSON.stringify(event.properties ?? {}),
        })).join('\n');
        const url = `${this.host}/v0/events?name=${encodeURIComponent(this.datasource)}&wait=true`;
        const response = await this.fetchImpl(url, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.token}`,
            'Content-Type': 'application/x-ndjson',
          },
          body,
        });
        if (!response.ok) {
          this.emitError(new Error(`Tinybird Events API HTTP ${response.status}`));
        }
      } catch (error) {
        // No retry: the Events API is not idempotent, and a retry after an
        // ambiguous failure would double-insert. Drop and report.
        this.emitError(error);
      } finally {
        this.inFlight = null;
      }
    })();
    await this.inFlight;
    if (this.queue.length > 0) await this.flush();
  }

  async shutdown(): Promise<void> {
    try {
      if (recorderEnabled()) {
        if (telemetryTestRecorder.behavior.emitErrorOnShutdown !== null) {
          this.emitError(telemetryTestRecorder.behavior.emitErrorOnShutdown);
        }
        return;
      }
      this.stopped = true;
      if (this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
      // flush() checks `stopped` only in capture(); queued events still send.
      await this.flush();
    } catch (error) {
      this.emitError(error);
    }
  }
}
