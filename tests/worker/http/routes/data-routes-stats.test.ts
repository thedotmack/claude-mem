import { afterAll, afterEach, describe, it, expect, mock, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request, Response } from 'express';
import { logger } from '../../../../src/utils/logger.js';
import * as realPaths from '../../../../src/shared/paths.js';

// handleGetStats reads package.json under getPackageRoot(). Point that at a
// throwaway package root so the test never depends on the checkout layout.
const packageRoot = mkdtempSync(join(tmpdir(), 'cm-stats-root-'));
writeFileSync(join(packageRoot, 'package.json'), JSON.stringify({ version: '0.0.0-test' }));
const realPathsSnapshot = { ...realPaths };
mock.module('../../../../src/shared/paths.js', () => ({ ...realPathsSnapshot, getPackageRoot: () => packageRoot }));

const { DataRoutes } = await import('../../../../src/services/worker/http/routes/DataRoutes.js');

afterAll(() => {
  mock.module('../../../../src/shared/paths.js', () => realPathsSnapshot);
  rmSync(packageRoot, { recursive: true, force: true });
});

// /api/stats is reachable by any caller that can reach the worker (it is the
// health check the import CLI probes). The route must not publish the
// absolute database path - an OS-level detail (home dir / username) that no
// consumer needs: the viewer and CLI only read counts, size and uptime.
describe('handleGetStats — database path is not published', () => {
  const loggerSpies: ReturnType<typeof spyOn>[] = [];

  // Restore even when an assertion fails, so later tests keep a working logger.
  afterEach(() => {
    loggerSpies.forEach(spy => spy.mockRestore());
    loggerSpies.length = 0;
  });

  function callStats(): { statusSpy: ReturnType<typeof mock>; jsonSpy: ReturnType<typeof mock> } {
    loggerSpies.push(
      spyOn(logger, 'info').mockImplementation(() => {}),
      spyOn(logger, 'debug').mockImplementation(() => {}),
      spyOn(logger, 'warn').mockImplementation(() => {}),
      spyOn(logger, 'error').mockImplementation(() => {}),
      spyOn(logger, 'failure').mockImplementation(() => {}),
    );

    const mockDb = {
      prepare: mock((sql: string) => ({
        get: () => (sql.includes('COUNT(*)') ? { count: 7 } : { created_at: '2026-01-01T00:00:00.000Z' }),
      })),
    };
    const routes = new DataRoutes(
      {} as any,
      { getSessionStore: () => ({ db: mockDb }) } as any,
      { getActiveSessionCount: () => 2 } as any,
      { getClientCount: () => 1 } as any,
      {} as any,
      Date.now(),
    );

    let handler: (req: Request, res: Response) => void;
    const mockApp: any = {
      get: mock((routePath: string, routeHandler: any) => {
        if (routePath === '/api/stats') handler = routeHandler;
      }),
      post: mock(() => {}),
      delete: mock(() => {}),
      use: mock(() => {}),
    };
    routes.setupRoutes(mockApp as any);

    const jsonSpy = mock(() => {});
    const statusSpy = mock((_code: number) => ({ json: jsonSpy }));
    const res = { json: jsonSpy, status: statusSpy } as unknown as Partial<Response>;
    handler({} as Request, res as Response);
    return { statusSpy, jsonSpy };
  }

  it('omits database.path while keeping size and counts', () => {
    const { statusSpy, jsonSpy } = callStats();

    expect(statusSpy).not.toHaveBeenCalled();
    expect(jsonSpy).toHaveBeenCalled();
    const payload = (jsonSpy.mock.calls as any[])[0][0];
    expect(payload.database).toBeDefined();
    expect(payload.database.path).toBeUndefined();
    expect(payload.database.size).toBeGreaterThanOrEqual(0);
    expect(payload.database.observations).toBe(7);
    expect(payload.database.sessions).toBe(7);
    expect(payload.database.summaries).toBe(7);
  });
});
