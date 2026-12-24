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
  const state: { queueDepth: number; catalogOptions?: { foldMerged?: boolean } } = { queueDepth: 0 };
  const routes = new ViewerRoutes(broadcaster, {
    getSessionStore: () => ({
      getProjectCatalog: (_includeCheckoutPaths: boolean, options?: { foldMerged?: boolean }) => {
        state.catalogOptions = options;
        return catalog;
      },
    }),
  } as unknown as DatabaseManager, {
    getTotalQueueDepth: () => state.queueDepth,
    isAnySessionProcessing: async () => state.queueDepth > 0,
    getTotalActiveWork: async () => state.queueDepth,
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

// Let any pending stream work settle, with no wall-clock sleep.
const settled = () => new Promise<void>(resolve => setImmediate(resolve));

describe('viewer connection snapshots', () => {
  it('opens with merged projects listed under their target', async () => {
    const h = harness();
    try {
      const viewer = h.connect();
      await settled();
      expect(viewer.frames[1]).toMatchObject({ type: 'initial_load', projects: ['project'] });
      expect(h.state.catalogOptions).toEqual({ foldMerged: true });
    } finally {
      h.close();
    }
  });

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
      expect(viewer.frames[1].capabilities).toEqual({ memorySearch: true });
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

  it('sends the initial depth synchronously before subsequent live updates', async () => {
    const h = harness();
    try {
      h.state.queueDepth = 3;
      const first = h.connect();
      expect(first.frames.at(-1)).toMatchObject({ type: 'processing_status', queueDepth: 3, isProcessing: true });
      h.state.queueDepth = 0;
      h.broadcaster.broadcast({ type: 'processing_status', isProcessing: false, queueDepth: 0 });
      await settled();
      expect(first.frames.at(-1)?.queueDepth).toBe(0);
      expect(first.frames.map(frame => frame.type)).toEqual(['connected', 'initial_load', 'processing_status', 'processing_status']);
      first.destroy();
      h.broadcaster.broadcast({ type: 'processing_status', isProcessing: true, queueDepth: 9 });
      expect(first.frames.at(-1)?.queueDepth).toBe(0);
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
