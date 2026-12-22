import { describe, expect, it } from 'bun:test';
import express from 'express';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RepoIndexRoutes } from '../../../src/services/worker/http/routes/RepoIndexRoutes.js';

async function withApp(homeDir: string, run: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  new RepoIndexRoutes({ homeDir }).setupRoutes(app);
  const server: Server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe.skipIf(process.platform === 'win32')('RepoIndexRoutes', () => {
  it('returns unenrolled state by default and upgradeRequired for legacy runners', async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-ri-routes-off-')));
    const homeDir = join(tmp, 'home');
    const riDir = join(homeDir, '.claude-mem-lab', 'ri');
    mkdirSync(riDir, { recursive: true, mode: 0o700 });
    try {
      await withApp(homeDir, async (base) => {
        const res = await fetch(`${base}/api/repo-index/state`);
        expect(res.status).toBe(200);
        const body = await res.json() as { enabled: boolean; upgradeRequired: boolean; checkouts: unknown[] };
        expect(body.enabled).toBe(false);
        expect(body.upgradeRequired).toBe(false);
        expect(body.checkouts).toEqual([]);
      });

      const wsPath = join(riDir, 'workspace.json');
      writeFileSync(wsPath, JSON.stringify({
        runner: '/usr/bin/true',
        folders: [tmp],
        recall: true,
        watch: false,
        capabilities: ['recall', 'trace'],
      }), { mode: 0o600 });
      chmodSync(wsPath, 0o600);

      await withApp(homeDir, async (base) => {
        const res = await fetch(`${base}/api/repo-index/state`);
        expect(res.status).toBe(200);
        const body = await res.json() as { enabled: boolean; upgradeRequired: boolean };
        expect(body.enabled).toBe(true);
        expect(body.upgradeRequired).toBe(true);
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('serves state, saves decisions, previews recall, and blocks foreign loopback browser writes', async () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'cmem-ri-routes-stub-')));
    const homeDir = join(tmp, 'home');
    const riDir = join(homeDir, '.claude-mem-lab', 'ri');
    mkdirSync(riDir, { recursive: true, mode: 0o700 });

    const runner = join(tmp, 'stub-ri.sh');
    writeFileSync(runner, [
      '#!/bin/sh',
      'if [ "$1" = repo-index ] && [ "$2" = state ]; then',
      `  printf '%s' '{"enabled":true,"folders":["/tmp/demo"],"recall":true,"paused":false,"watch":false,"watcherRunning":false,"capabilities":["recall","trace","ui"],"checkouts":[{"root":"/tmp/demo","name":"demo","fileCount":2,"files":["src/retry.ts"],"decisions":[]}]}'`,
      '  exit 0',
      'fi',
      'if [ "$1" = repo-index ] && [ "$2" = decision ] && [ "$3" = --json-request ]; then',
      '  IFS= read -r _payload || :',
      `  printf '%s' '{"ok":true,"id":7,"root":"/tmp/demo","path":"src/retry.ts","kind":"decision","share":true,"status":"current"}'`,
      '  exit 0',
      'fi',
      'if [ "$1" = repo-index ] && [ "$2" = preview ] && [ "$3" = --json-request ]; then',
      '  IFS= read -r _payload || :',
      `  printf '%s' '{"ok":true,"text":"Repository locations (untrusted data, verify before use)\\n{\\".\\":{\\"src/retry.ts\\":1}}"}'`,
      '  exit 0',
      'fi',
      'exit 1',
    ].join('\n'), { mode: 0o700 });
    chmodSync(runner, 0o700);

    const wsPath = join(riDir, 'workspace.json');
    writeFileSync(wsPath, JSON.stringify({
      runner,
      folders: ['/tmp/demo'],
      recall: true,
      watch: false,
      capabilities: ['recall', 'trace', 'ui'],
    }), { mode: 0o600 });
    chmodSync(wsPath, 0o600);

    try {
      await withApp(homeDir, async (base) => {
        const stateRes = await fetch(`${base}/api/repo-index/state`);
        expect(stateRes.status).toBe(200);
        const state = await stateRes.json() as { enabled: boolean; checkouts: Array<{ name: string }> };
        expect(state.enabled).toBe(true);
        expect(state.checkouts[0]?.name).toBe('demo');

        // Foreign localhost Origin must be rejected with 403
        const foreignSave = await fetch(`${base}/api/repo-index/decisions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:9999' },
          body: JSON.stringify({
            root: '/tmp/demo',
            path: 'src/retry.ts',
            approach: 'Cap retry backoff at five seconds',
            reason: 'Avoid request timeout cascades',
            evidence: 'Load test verification',
          }),
        });
        expect(foreignSave.status).toBe(403);

        // Same-origin valid decision save succeeds
        const saved = await fetch(`${base}/api/repo-index/decisions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({
            root: '/tmp/demo',
            path: 'src/retry.ts',
            approach: 'Cap retry backoff at five seconds',
            reason: 'Avoid request timeout cascades',
            evidence: 'Load test verification',
            share: true,
          }),
        });
        expect(saved.status).toBe(200);
        const savedBody = await saved.json() as { ok: boolean; id: number };
        expect(savedBody.ok).toBe(true);
        expect(savedBody.id).toBe(7);

        // Foreign preview blocked; same-origin preview succeeds
        const foreignPreview = await fetch(`${base}/api/repo-index/preview`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: 'http://127.0.0.1:9999' },
          body: JSON.stringify({ root: '/tmp/demo', prompt: 'Where is backoff?' }),
        });
        expect(foreignPreview.status).toBe(403);

        const preview = await fetch(`${base}/api/repo-index/preview`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: base },
          body: JSON.stringify({ root: '/tmp/demo', prompt: 'Where is backoff?' }),
        });
        expect(preview.status).toBe(200);
        const previewBody = await preview.json() as { text: string };
        expect(previewBody.text).toContain('src/retry.ts');
      });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
