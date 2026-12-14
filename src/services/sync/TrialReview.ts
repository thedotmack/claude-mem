import type { Database } from 'bun:sqlite';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { assertCanonicalDecimal } from './CanonicalContent.js';
import { readSyncJson } from './http-body.js';

// Only the opaque version goes to the local viewer. Include the epoch so a
// tab left open across a hub reset cannot attest a different copy of the row.
export const REVIEW_COLUMNS = `
  o.origin_device_id, o.origin_local_id, CAST(o.sync_rev AS TEXT) AS sync_rev, o.synced_at,
  CASE WHEN o.origin_device_id IS NOT NULL THEN (SELECT v FROM sync_state WHERE k = 'epoch') END AS review_epoch`;
export interface ReviewColumns {
  origin_device_id: string | null;
  origin_local_id: string | null;
  sync_rev: string;
  synced_at: number | null;
  review_epoch: string | null;
}
type Replica = ReviewColumns & { id: number; created_at_epoch: number };
const key = randomBytes(32);

export function reviewVersion(row: Replica): string | undefined {
  if (!row.origin_device_id || !row.origin_local_id || !row.synced_at || !row.review_epoch) return;
  return createHmac('sha256', key).update(JSON.stringify([row.id, row.created_at_epoch, row.origin_device_id,
    row.origin_local_id, row.sync_rev, row.synced_at, row.review_epoch])).digest('hex');
}

interface Connection {
  account: string;
  device: string;
  token: string;
}

function deviceId(value: string): boolean {
  return !!value && value.trim() === value && !value.includes('\0') && Buffer.byteLength(value) <= 128;
}

/**
 * Opening a synced row only prepares a short-lived, one-use confirmation on
 * this worker. No polling, background retries, persisted tickets or sync work.
 * A separate click rechecks the exact row, settings and account before sending.
 */
export class TrialReview {
  private submitting = false;
  private readonly tickets = new Map<string, { id: number; version: string; account: string; device: string; expires: number }>();

  constructor(private db: Database, private connection: () => Connection | null, private send: typeof fetch) {}

  private current(id: number, version: string) {
    try {
      const auth = this.connection();
      if (!auth || !deviceId(auth.device)) return;
      const row = this.db.query<Replica & { cursor: string }, [number]>(`
        SELECT o.id, o.created_at_epoch, ${REVIEW_COLUMNS}, (SELECT v FROM sync_state WHERE k = 'cursor') AS cursor
        FROM observations o WHERE o.id = ? AND o.synced_at > 0 AND o.created_at_epoch > 0`).get(id);
      if (!row?.origin_device_id || !deviceId(row.origin_device_id) || row.origin_device_id === auth.device
        || reviewVersion(row) !== version) return;
      const positive = { positive: true };
      assertCanonicalDecimal(row.cursor, positive);
      const payload = {
        kind: 'observation', sourceDeviceId: row.origin_device_id, destinationDeviceId: auth.device,
        originLocalId: assertCanonicalDecimal(row.origin_local_id, positive),
        revision: assertCanonicalDecimal(row.sync_rev, positive),
        epoch: assertCanonicalDecimal(row.review_epoch, positive),
      };
      return { auth, payload };
    } catch {
      // A partially upgraded or inconsistent replica never qualifies.
      return;
    }
  }

  prepare(id: number, version: string): string | null {
    const copy = this.current(id, version);
    if (!copy) return null;
    const { account, device } = copy.auth;
    const now = Date.now();
    for (const [key, ticket] of this.tickets) {
      if (ticket.expires <= now || this.tickets.size >= 64) this.tickets.delete(key);
    }
    const confirmation = randomUUID();
    this.tickets.set(confirmation, { id, version, account, device, expires: now + 5 * 60_000 });
    return confirmation;
  }

  async record(id: number, version: string, confirmation: string,
    acknowledge: () => Promise<boolean>, isCurrent: () => boolean): Promise<number> {
    const ticket = this.tickets.get(confirmation);
    this.tickets.delete(confirmation);
    if (!ticket || ticket.id !== id || ticket.version !== version) return 412;
    const opened = () => {
      if (ticket.expires <= Date.now() || !isCurrent()) return;
      const copy = this.current(id, version);
      if (copy && ticket.account === copy.auth.account && ticket.device === copy.auth.device) return copy;
    };
    if (!opened()) return 412;
    if (this.submitting) return 409;
    this.submitting = true;
    try {
      // Only a matching confirmation can trigger a pull. It may replace or
      // delete this observation, or the account can change while we wait.
      const ready = await acknowledge();
      const copy = opened();
      if (!copy) return 412;
      if (!ready) return 409;
      const response = await this.send('https://cmem.ai/api/cloud-sync/trial-review', {
        method: 'POST', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(8_000),
        headers: {
          'Content-Type': 'application/json', Authorization: 'Bearer ' + copy.auth.token, 'X-User-Id': copy.auth.account,
        },
        body: JSON.stringify({ consent: true, ...copy.payload }),
      });
      if (response.status !== 200) {
        await response.body?.cancel();
        return [401, 403, 409, 429].includes(response.status) ? response.status : 503;
      }
      return (await readSyncJson<{ recorded: boolean }>(response, 1024)).recorded === true ? 200 : 503;
    } catch {
      // Never expose or log request credentials, upstream response text or row identifiers.
      return 503;
    } finally {
      this.submitting = false;
    }
  }
}
