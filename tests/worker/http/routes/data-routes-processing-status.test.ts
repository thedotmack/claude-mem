import { describe, it, expect, mock, beforeEach, afterEach, spyOn } from 'bun:test';
import type { Request, Response } from 'express';
import { logger } from '../../../../src/utils/logger.js';
import { DataRoutes } from '../../../../src/services/worker/http/routes/DataRoutes.js';
import * as processRegistry from '../../../../src/supervisor/process-registry.js';
import * as observerHealth from '../../../../src/shared/observer-health.js';
import * as observerLoss from '../../../../src/shared/observer-loss.js';

let loggerSpies: ReturnType<typeof spyOn>[] = [];
// The observer health ledger lives under DATA_DIR, which is fixed when
// src/shared/paths.ts loads, so an env redirect can't isolate it and other
// test files leave a lastSuccessAt behind. Stub the read instead (#5374).
let readHealthSpy: ReturnType<typeof spyOn>;
let readLossSpy: ReturnType<typeof spyOn>;
let parkedCountSpy: ReturnType<typeof spyOn>;

/**
 * BaseRouteHandler.wrapHandler returns a fire-and-forget `(req, res): void`
 * function — it does NOT await or return the inner async handler's promise.
 * So awaiting the wrapped handler's call resolves after only one microtask,
 * before the inner handler's own awaits (isAnySessionProcessing/
 * getTotalActiveWork) have run. `waitForJson()` instead resolves only once
 * `res.json(...)` is actually invoked, however many microtasks that takes.
 */
function createMockReqRes(): {
  req: Partial<Request>;
  res: Partial<Response>;
  jsonSpy: ReturnType<typeof mock>;
  waitForJson: () => Promise<unknown>;
} {
  let resolveJson!: (body: unknown) => void;
  const jsonCalled = new Promise<unknown>(resolve => { resolveJson = resolve; });
  const jsonSpy = mock((body: unknown) => { resolveJson(body); });
  return {
    req: { path: '/api/processing-status', query: {} } as Partial<Request>,
    res: { json: jsonSpy } as unknown as Partial<Response>,
    jsonSpy,
    waitForJson: () => jsonCalled,
  };
}

describe('DataRoutes GET /api/processing-status — parkedSessions (#2756)', () => {
  beforeEach(() => {
    loggerSpies = [
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'failure').mockImplementation(() => {}),
    ];
    readHealthSpy = spyOn(observerHealth, 'readObserverHealth').mockReturnValue(null);
    readLossSpy = spyOn(observerLoss, 'readObserverLoss').mockReturnValue(null);
    parkedCountSpy = spyOn(processRegistry, 'getParkedSlotWaiterCount').mockReturnValue(0);
  });

  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    readHealthSpy.mockRestore();
    readLossSpy.mockRestore();
    parkedCountSpy.mockRestore();
  });

  it.each([
    { label: 'idle', lastSuccessAt: null, isProcessing: false, queueDepth: 0, abandoned: [], parked: 0, expired: 0, evicted: 0 },
    { label: 'successful store', lastSuccessAt: 1_793_895_791_087, isProcessing: false, queueDepth: 0, abandoned: [], parked: 0, expired: 0, evicted: 0 },
    { label: 'abandoned sessions', lastSuccessAt: null, isProcessing: true, queueDepth: 666, abandoned: [{ sessionDbId: 7, pendingCount: 666 }], parked: 0, expired: 0, evicted: 0 },
    { label: 'parked session', lastSuccessAt: null, isProcessing: true, queueDepth: 5, abandoned: [], parked: 1, expired: 0, evicted: 0 },
    // Expired live inputs get no replay, so the running total is the only
    // signal that a parallel-session burst outran the observer (#6391).
    { label: 'expired live inputs', lastSuccessAt: null, isProcessing: true, queueDepth: 3, abandoned: [], parked: 0, expired: 12, evicted: 0 },
    // Parked inputs are never resent; evicting them to keep the hard caps is
    // counted so it stays visible.
    { label: 'evicted parked inputs', lastSuccessAt: null, isProcessing: true, queueDepth: 3, abandoned: [], parked: 1, expired: 0, evicted: 4 },
  ])('reports $label alongside the processing fields', async ({ lastSuccessAt, isProcessing, queueDepth, abandoned, parked, expired, evicted }) => {
    if (lastSuccessAt !== null) {
      readHealthSpy.mockReturnValue({
        consecutiveFailures: 0,
        failingSinceAt: null,
        lastErrorAt: null,
        lastErrorMessage: null,
        lastErrorProvider: null,
        lastSuccessAt,
        quotaCooldown: null,
      });
    }
    parkedCountSpy.mockReturnValue(parked);
    const mockSessionManager = {
      isAnySessionProcessing: mock(() => Promise.resolve(isProcessing)),
      getTotalActiveWork: mock(() => Promise.resolve(queueDepth)),
      getAbandonedStallSessions: mock(() => abandoned),
      getExpiredObserverInputCount: mock(() => expired),
      getEvictedParkedObserverInputCount: mock(() => evicted),
      getSkippedFullBufferObserverInputCount: mock(() => 0),
      getTriageStats: () => ({ received: 10, ruleSkipped: 2, modelSkipped: 3, summarized: 5 }),
      getDiscardedObserverInputCount: mock(() => 0),
    };
    const routes = new DataRoutes(
      {} as any,
      {} as any,
      mockSessionManager as any,
      {} as any,
      {} as any,
      Date.now(),
    );
    const { req, res, waitForJson } = createMockReqRes();
    (routes as any).handleGetProcessingStatus(req as Request, res as Response);

    expect(await waitForJson()).toEqual({
      isProcessing,
      queueDepth,
      parkedSessions: parked,
      lastSuccessfulStoreAt: lastSuccessAt,
      abandonedStallSessions: abandoned,
      triageStats: { received: 10, ruleSkipped: 2, modelSkipped: 3, summarized: 5 },
      expiredObserverInputs: expired,
      evictedParkedObserverInputs: evicted,
      skippedFullBufferObserverInputs: 0,
      discardedObserverInputs: 0,
      expiredObserverInputsTotal: 0,
      evictedParkedObserverInputsTotal: 0,
      skippedFullBufferObserverInputsTotal: 0,
      discardedObserverInputsTotal: 0,
      skippedHandoffObserverInputsTotal: 0,
      lastInputLossAt: null,
      lastInputLossKind: null,
    });
  });

  it('reports cumulative loss totals and per-worker counters', async () => {
    readHealthSpy.mockReturnValue({
      consecutiveFailures: 0,
      failingSinceAt: null,
      lastErrorAt: null,
      lastErrorMessage: null,
      lastErrorProvider: null,
      lastSuccessAt: null,
      quotaCooldown: null,
    });
    readLossSpy.mockReturnValue({
      expiredObserverInputsTotal: 12,
      evictedParkedObserverInputsTotal: 3,
      skippedFullBufferObserverInputsTotal: 7,
      discardedObserverInputsTotal: 4,
      skippedHandoffObserverInputsTotal: 23,
      lastInputLossAt: 1_793_895_791_087,
      lastInputLossKind: 'discarded',
    });
    const mockSessionManager = {
      isAnySessionProcessing: mock(() => Promise.resolve(false)),
      getTotalActiveWork: mock(() => Promise.resolve(0)),
      getAbandonedStallSessions: mock(() => []),
      getExpiredObserverInputCount: mock(() => 1),
      getEvictedParkedObserverInputCount: mock(() => 2),
      getSkippedFullBufferObserverInputCount: mock(() => 3),
      getTriageStats: () => ({ received: 10, ruleSkipped: 2, modelSkipped: 3, summarized: 5 }),
      getDiscardedObserverInputCount: mock(() => 4),
    };
    const routes = new DataRoutes({} as any, {} as any, mockSessionManager as any, {} as any, {} as any, Date.now());
    const { req, res, waitForJson } = createMockReqRes();
    (routes as any).handleGetProcessingStatus(req as Request, res as Response);

    expect(await waitForJson()).toMatchObject({
      expiredObserverInputs: 1,
      evictedParkedObserverInputs: 2,
      skippedFullBufferObserverInputs: 3,
      discardedObserverInputs: 4,
      expiredObserverInputsTotal: 12,
      evictedParkedObserverInputsTotal: 3,
      skippedFullBufferObserverInputsTotal: 7,
      discardedObserverInputsTotal: 4,
      skippedHandoffObserverInputsTotal: 23,
      lastInputLossAt: 1_793_895_791_087,
      lastInputLossKind: 'discarded',
    });
  });
});
