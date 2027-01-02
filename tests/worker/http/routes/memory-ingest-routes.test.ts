// POST /api/memory/ingest reads only Claude Code's projects directory: a
// caller-supplied source anywhere else is refused with 400 before any file is
// read, and a missing source is a 400, not a 500.
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { MemoryIngestRoutes } from '../../../../src/services/worker/http/routes/MemoryIngestRoutes.js';
import { claudeProjectsDir } from '../../../../src/services/memory/ingest.js';
import { cwdToDashed } from '../../../../src/services/context/ObservationCompiler.js';
import { logger } from '../../../../src/utils/logger.js';

let server: Server | undefined;
let port = 0;
let outside: string;
let storedProjects: string[] = [];
let loggerSpies: Array<ReturnType<typeof spyOn>> = [];

beforeEach(async () => {
  loggerSpies = [
    spyOn(logger, 'info').mockImplementation(() => {}),
    spyOn(logger, 'warn').mockImplementation(() => {}),
    spyOn(logger, 'error').mockImplementation(() => {}),
  ];
  storedProjects = [];
  outside = mkdtempSync(join(tmpdir(), 'memory-ingest-outside-'));
  writeFileSync(join(outside, 'notes.md'), '# private\n\nnot a Claude Code memory');

  const dbManager = {
    getSessionStore: () => ({
      getOrCreateManualSession: (project: string) => { storedProjects.push(project); return `manual-${project}`; },
      db: { prepare: () => ({ all: () => [] }) },
      storeObservation: () => ({ id: 1, mergedIntoExisting: false }),
    }),
    getCloudSync: () => null,
  };
  const app = express();
  app.use(express.json());
  new MemoryIngestRoutes(dbManager as any).setupRoutes(app);
  await new Promise<void>((resolve, reject) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server!.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('memory-ingest test server did not bind a port'));
        return;
      }
      port = addr.port;
      resolve();
    });
  });
});

afterEach(async () => {
  loggerSpies.forEach(spy => spy.mockRestore());
  await new Promise<void>((resolve, reject) => {
    if (!server) {
      resolve();
      return;
    }
    server.close(err => (err ? reject(err) : resolve()));
    server = undefined;
  });
  rmSync(outside, { recursive: true, force: true });
});

async function postIngest(body: Record<string, unknown>): Promise<Response> {
  return fetch(`http://127.0.0.1:${port}/api/memory/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/memory/ingest source restriction', () => {
  it('refuses a source outside Claude Code\'s projects directory with 400', async () => {
    const response = await postIngest({ source: outside });

    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).toContain('projects directory');
  });

  it('answers a missing source with 400, not 500', async () => {
    const response = await postIngest({ source: join(outside, 'does-not-exist') });

    expect(response.status).toBe(400);
  });

  it('stores notes under the checkout the CLI names when no transcript is left', async () => {
    const checkout = join(outside, 'my-app');
    const projectDir = join(claudeProjectsDir(), cwdToDashed(checkout));
    mkdirSync(join(projectDir, 'memory'), { recursive: true });
    writeFileSync(join(projectDir, 'memory', 'decisions.md'), 'Tests run under bun.');
    try {
      const response = await postIngest({ source: join(projectDir, 'memory'), cwd: checkout });
      expect(await response.json()).toMatchObject({ stored: 1, cwdUnresolvedDirs: 0 });
      expect(storedProjects).toEqual(['my-app']);
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});
