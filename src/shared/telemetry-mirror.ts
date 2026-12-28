import { randomUUID } from 'node:crypto';

// A controlled pilot only. The relay credential is provisioned on participating
// machines. Tinybird credentials and the choice of datasource stay on cmem.ai.
const RELAY = 'https://cmem.ai/api/analytics/telemetry-mirror';
const BATCH_SIZE = 20;
const MAX_PENDING = 200;
const INSTALL = /^(?:setup:)?[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

type Source = 'worker' | 'cli' | 'viewer';
interface Capture {
  event: string;
  distinctId?: string;
  timestamp?: Date;
  uuid?: string;
  properties?: Record<string, unknown>;
}

export function mirrorToken(env: NodeJS.ProcessEnv): string | undefined {
  const token = env.CLAUDE_MEM_TELEMETRY_MIRROR_TOKEN?.trim();
  if ((env.DO_NOT_TRACK && !['0', 'false'].includes(env.DO_NOT_TRACK)) || /^(0|false|off)$/i.test(env.CLAUDE_MEM_TELEMETRY ?? '')) return;
  return env.CLAUDE_MEM_TELEMETRY_DEBUG !== '1' && token && token.length >= 32 ? token : undefined;
}

// Copy a fixed projection only. No SDK properties, exception details, alias
// edges, URLs, or person profiles go to the relay.
export function mirrorRow(source: Source, capture: Capture) {
  if (!capture.distinctId || !INSTALL.test(capture.distinctId)
    || !/^(?:[a-zA-Z][a-zA-Z0-9_]{0,95}|\$pageview|\$exception)$/.test(capture.event)) return;
  const version = capture.properties?.version;
  return {
    source, event_name: capture.event, distinct_id: capture.distinctId,
    fact_id: capture.uuid ?? randomUUID(),
    occurred_at: (capture.timestamp ?? new Date()).toISOString(),
    app_version: typeof version === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version) ? version : null,
  };
}

type Row = NonNullable<ReturnType<typeof mirrorRow>>;

// Relay delivery never changes PostHog's result. A timeout may mean the rows
// landed, so do not retry. Compare the two exports by fact_id instead.
export async function sendMirror(
  rows: Row[], token: string, fetchImpl: typeof fetch, signal = AbortSignal.timeout(1200),
): Promise<boolean> {
  try {
    const response = await fetchImpl(RELAY, {
      method: 'POST', redirect: 'error', signal,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(rows),
    });
    return response.status === 204;
  } catch {
    return false;
  }
}

/** One in-flight batch, bounded memory and one drain promise shared with shutdown. */
export class WorkerMirror {
  private readonly pending: Row[] = [];
  private readonly stop = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private draining?: Promise<void>;

  constructor(
    private readonly token: string,
    private readonly permitted: (error: boolean) => boolean,
    private readonly reportLoss: (count: number) => void,
    private readonly fetchImpl = fetch,
  ) {}

  capture<T extends Capture>(event: T): T {
    try {
      if (this.stop.signal.aborted) return event;
      const row = mirrorRow('worker', event);
      if (!row) return event;
      // Tag eligible captures even when a full queue drops the copy. The
      // comparison must count those as missing, too.
      const primary = {
        ...event, uuid: row.fact_id, timestamp: new Date(row.occurred_at),
        properties: { ...event.properties, cmem_mirror_source: row.source },
      };
      if (this.pending.length >= MAX_PENDING) {
        this.reportLoss(1);
        return primary;
      }
      this.pending.push(row);
      if (this.pending.length >= BATCH_SIZE) void this.flush();
      else if (!this.timer && !this.draining) {
        this.timer = setTimeout(() => { void this.flush(); }, 1000);
        this.timer.unref?.();
      }
      return primary;
    } catch {
      return event;
    }
  }

  close(): void {
    clearTimeout(this.timer);
    this.stop.abort();
    this.pending.length = 0;
  }

  flush(): Promise<void> {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.draining) {
      this.draining = this.drain();
    }
    return this.draining;
  }

  private async drain(): Promise<void> {
    // Let flush publish the promise before any early return.
    await Promise.resolve();
    try {
      while (this.pending.length) {
        const batch = this.pending.splice(0, BATCH_SIZE);
        if (!this.permitted(false)) { this.pending.length = 0; return; }
        const allowErrors = this.permitted(true);
        const rows = allowErrors ? batch : batch.filter(row => row.event_name !== '$exception');
        if (!rows.length) continue;
        const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(1200)]);
        if (!await sendMirror(rows, this.token, this.fetchImpl, signal)) this.reportLoss(rows.length);
      }
    } catch {
      this.pending.length = 0;
    } finally {
      this.draining = undefined;
    }
  }
}
