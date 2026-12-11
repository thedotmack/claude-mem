import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { Application, Request, Response } from 'express';
import { SSEBroadcaster } from '../../../../src/services/worker/SSEBroadcaster.js';
import { ViewerRoutes } from '../../../../src/services/worker/http/routes/ViewerRoutes.js';
import type { DatabaseManager } from '../../../../src/services/worker/DatabaseManager.js';
import type { SessionManager } from '../../../../src/services/worker/SessionManager.js';
import { composeViewerSyncStatus, type ViewerSyncStatus } from '../../../../src/shared/viewer-sync-status.js';

class Viewer extends EventEmitter {
  readonly frames: Array<{ type: string; queueDepth?: number; projects?: string[]; sync?: ViewerSyncStatus; capabilities?: unknown }> = [];
  destroyed = false;
  writableEnded = false;
  setHeader() { return this; }
  write(frame: string): boolean {
    this.frames.push(JSON.parse(frame.slice(6)));
    return true;
  }
  destroy() { this.destroyed = true; this.emit('close'); return this; }
  asResponse(): Response { return this as unknown as Response; }
}

function harness(getSyncStatus?: () => ViewerSyncStatus) {
  const broadcaster = new SSEBroadcaster();
  let stream!: (req: Request, res: Response) => void;
  const catalog = { projects: ['project'], sources: ['claude-code'], projectsBySource: {} };
  const state = { depth: 0, fail: false };
  const routes = new ViewerRoutes(broadcaster, {
    getSessionStore: () => ({ getProjectCatalog: () => catalog }),
  } as unknown as DatabaseManager, {
    getTotalQueueDepth: () => { if (state.fail) throw new Error('queue unavailable'); return state.depth; },
  } as unknown as SessionManager, getSyncStatus);
  routes.setupRoutes({
    use() {},
    get(path: string, handler: typeof stream) { if (path === '/stream') stream = handler; },
  } as unknown as Application);
  const viewers: Viewer[] = [];
  return {
    broadcaster, state,
    connect() {
      const viewer = new Viewer(); viewers.push(viewer);
      stream({ path: '/stream' } as Request, viewer.asResponse());
      return viewer;
    },
    close() { for (const viewer of viewers) viewer.destroy(); },
  };
}

// Allow queued handler work to settle without a wall-clock sleep.
const settled = () => new Promise<void>(resolve => setImmediate(resolve));

describe('viewer connection snapshots', () => {
  it('sends unchanged sync eligibility on every cold load and reconnect', async () => {
    const unconfigured = composeViewerSyncStatus(null, null, null);
    const connected: ViewerSyncStatus = { ...unconfigured, configured: true, state: 'offline' };
    for (const snapshot of [unconfigured, connected]) {
      const h = harness(() => snapshot);
      try {
        const first = h.connect(); await settled();
        expect(first.frames[1].sync).toEqual(snapshot);
        first.destroy();
        const second = h.connect(); await settled();
        expect(second.frames[1].sync).toEqual(snapshot);
        expect(second.frames.map(frame => frame.type)).toEqual(['connected', 'initial_load', 'processing_status']);
      } finally { h.close(); }
    }
  });

  it('preserves the initial catalog if sync status is unavailable', async () => {
    const h = harness(() => { throw new Error('sync unavailable'); });
    try {
      const viewer = h.connect(); await settled();
      expect(viewer.frames[1].projects).toEqual(['project']);
      expect(viewer.frames[1].sync).toBeUndefined();
    } finally { h.close(); }
  });

  it('advertises whole-memory search in the initial stream snapshot', async () => {
    const h = harness();
    try {
      const viewer = h.connect(); await settled();
      expect(viewer.frames[1].capabilities).toEqual({ memorySearch: true, processingStatusPush: true });
    } finally { h.close(); }
  });

  it('does not advertise push without a successful opening status snapshot', () => {
    const h = harness();
    try {
      h.state.fail = true;
      const viewer = h.connect();
      expect(viewer.frames[1].capabilities).toEqual({ memorySearch: true, processingStatusPush: false });
      expect(viewer.frames.map(frame => frame.type)).toEqual(['connected', 'initial_load']);
    } finally { h.close(); }
  });

  it('sends the catalog and initial status only to the joining viewer', async () => {
    const h = harness();
    try {
      const first = h.connect(); await settled();
      const second = h.connect(); await settled();
      for (const viewer of [first, second]) {
        expect(viewer.frames.map(frame => frame.type)).toEqual(['connected', 'initial_load', 'processing_status']);
        expect(viewer.frames[1].projects).toEqual(['project']);
      }
    } finally { h.close(); }
  });

  it('keeps initial snapshot delivery linear across twenty sequential connections', async () => {
    const h = harness();
    try {
      const viewers: Viewer[] = [];
      for (let index = 0; index < 20; index++) { viewers.push(h.connect()); await settled(); }
      expect(viewers.reduce((count, viewer) => count + viewer.frames.length, 0)).toBe(60);
      expect(h.broadcaster.getClientCount()).toBe(20);
    } finally { h.close(); }
  });

  it('reads one consistent queue snapshot per connection without awaiting stale status', async () => {
    const h = harness();
    try {
      h.state.depth = 3;
      const first = h.connect();
      expect(first.frames.at(-1)).toEqual({ type: 'processing_status', isProcessing: true, queueDepth: 3 });
      h.state.depth = 0;
      const second = h.connect();
      expect(second.frames.at(-1)).toEqual({ type: 'processing_status', isProcessing: false, queueDepth: 0 });
      expect(first.frames.at(-1)?.queueDepth).toBe(3);
    } finally { h.close(); }
  });

  it('still broadcasts actual live updates to every connected viewer', async () => {
    const h = harness();
    try {
      const first = h.connect(); const second = h.connect(); await settled();
      h.broadcaster.broadcast({ type: 'processing_status', isProcessing: true, queueDepth: 5 });
      expect(first.frames.at(-1)?.queueDepth).toBe(5);
      expect(second.frames.at(-1)?.queueDepth).toBe(5);
    } finally { h.close(); }
  });
});
