// SPDX-License-Identifier: Apache-2.0

import pg, { type Notification } from 'pg';
import type { PostgresPool } from '../../storage/postgres/pool.js';

interface Scope { teamId: string; projectId: string | null }
interface Subscriber { scope: Scope; changed: () => void; disconnected: () => void }
const CHANNEL = 'cmem_server_processing_status';

// One dedicated LISTEN connection per viewer router, not per browser and
// not a borrowed query-pool slot. The last viewer releases it. On listener
// failure end the streams: reconnect subscribes before taking a fresh snapshot.
export class ServerProcessingStatusEvents {
  private current: {
    client: pg.Client;
    subscribers: Set<Subscriber>;
    ready: Promise<void>;
  } | null = null;

  constructor(private readonly pool: PostgresPool) {}

  subscribe(subscriber: Subscriber): { ready: Promise<void>; unsubscribe: () => void } {
    if (!this.current) {
      const client = new pg.Client(this.pool.options);
      const subscribers = new Set<Subscriber>();
      let schema: string | undefined;
      const entry = { client, subscribers, ready: Promise.resolve() };
      this.current = entry;

      const disconnect = () => {
        if (this.current !== entry) return;
        this.current = null;
        for (const sub of subscribers) sub.disconnected();
        subscribers.clear();
        void client.end().catch(() => {});
      };
      client.on('error', disconnect);
      client.on('end', disconnect);
      client.on('notification', (notice: Notification) => {
        if (notice.channel !== CHANNEL || this.current !== entry) return;
        try {
          const event = JSON.parse(notice.payload ?? '');
          if (!schema || event.schema !== schema) return;
          for (const sub of subscribers) {
            if (sub.scope.teamId === event.teamId &&
                (sub.scope.projectId === null || sub.scope.projectId === event.projectId)) {
              sub.changed();
            }
          }
        } catch { /* Ignore malformed notifications, never publish their payload. */ }
      });
      entry.ready = (async () => {
        // The pool's schema is authoritative (including a configured search path).
        const result = await this.pool.query<{ schema: string }>('SELECT current_schema() AS schema');
        schema = result.rows[0]?.schema;
        if (!schema || this.current !== entry) throw new Error('Processing status subscription closed');
        await client.connect();
        if (this.current !== entry) throw new Error('Processing status subscription closed');
        await client.query('LISTEN ' + CHANNEL);
      })().catch(error => {
        disconnect();
        throw error;
      });
    }
    const entry = this.current;
    entry.subscribers.add(subscriber);
    return {
      ready: entry.ready,
      unsubscribe: () => {
        entry.subscribers.delete(subscriber);
        if (entry.subscribers.size || this.current !== entry) return;
        this.current = null;
        // Wait for a pending connect to settle; the entry checks cancellation
        // before connecting and before issuing LISTEN.
        void entry.ready.catch(() => {}).then(() => entry.client.end()).catch(() => {});
      },
    };
  }
}
